#!/usr/bin/env node
'use strict';

/**
 * 独立的小镇场景服务
 *
 * - 提供 Phaser 场景所需的静态资源（地图、角色贴图、Phaser 运行时）
 * - 提供 /api/scene 场景数据（角色初始位置、可通行区域、地点名称）
 * - 无第三方依赖，直接使用 Node.js 内置 http/fs/zlib 模块
 */

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { URL } = require('node:url');
const { PerceptionEngine } = require(path.join(
  __dirname,
  'public',
  'js',
  'perception-engine.js',
));

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const VILLAGE_DIR = path.join(PUBLIC_DIR, 'assets', 'village');
const AGENTS_DIR = path.join(VILLAGE_DIR, 'agents');
const MAZE_FILE = path.join(VILLAGE_DIR, 'maze.json');

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '127.0.0.1';

/** 与原项目 start.py 中一致的角色顺序，用于头像栏排序。 */
const PERSONA_ORDER = [
  '阿伊莎', '克劳斯', '玛丽亚', '沃尔夫冈',
  '梅', '约翰', '埃迪',
  '简', '汤姆',
  '卡门', '塔玛拉',
  '亚瑟', '伊莎贝拉',
  '山姆', '詹妮弗',
  '弗朗西斯科', '海莉', '拉吉夫', '拉托亚',
  '阿比盖尔', '卡洛斯', '乔治', '瑞恩', '山本百合子', '亚当',
];

const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
  '.txt': 'text/plain',
};

const TEXT_EXTENSIONS = new Set(['.html', '.css', '.js', '.json', '.svg', '.txt']);

function log(...args) {
  const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  console.log(`[${stamp}]`, ...args);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/** 将碰撞格（逐格）合并成尽可能少的横向矩形，减少物理体数量。 */
function mergeCollisionTiles(tileCoords) {
  const rows = new Map();
  for (const [x, y] of tileCoords) {
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y).push(x);
  }

  const rects = [];
  for (const [y, xs] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
    xs.sort((a, b) => a - b);
    let runStart = xs[0];
    let prev = xs[0];

    for (let i = 1; i <= xs.length; i += 1) {
      const current = xs[i];
      if (i === xs.length || current !== prev + 1) {
        rects.push({ x: runStart, y, w: prev - runStart + 1, h: 1 });
        if (i < xs.length) runStart = current;
      }
      prev = current;
    }
  }
  return rects;
}

/** 读取 maze.json 与 25 个角色档案，生成一次并缓存在内存中。 */
async function buildScene() {
  const maze = JSON.parse(await fsp.readFile(MAZE_FILE, 'utf8'));
  const tileSize = Number(maze.tile_size) || 32;
  const mapHeight = Number(maze.size[0]);
  const mapWidth = Number(maze.size[1]);

  const addresses = Object.create(null);
  const collisionTiles = [];

  for (const tile of maze.tiles || []) {
    const [x, y] = tile.coord;
    if (Array.isArray(tile.address) && tile.address.length > 0) {
      addresses[`${x},${y}`] = tile.address;
    }
    if (tile.collision) collisionTiles.push([x, y]);
  }

  const collisions = mergeCollisionTiles(collisionTiles);
  const perception = new PerceptionEngine(maze, {
    radius: Number(maze.semantic?.perception?.radius) || 7,
  });

  const directoryEntries = await fsp.readdir(AGENTS_DIR, { withFileTypes: true });
  const agentDirectories = directoryEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  const agents = [];
  for (const dirName of agentDirectories) {
    const configPath = path.join(AGENTS_DIR, dirName, 'agent.json');
    let raw;
    try {
      raw = JSON.parse(await fsp.readFile(configPath, 'utf8'));
    } catch (err) {
      log(`跳过无法读取的角色档案: ${configPath} (${err.message})`);
      continue;
    }

    const coord = Array.isArray(raw.coord) ? raw.coord.map(Number) : [0, 0];
    const name = raw.name || dirName;
    const encodedDir = encodeURIComponent(dirName);
    const scratch = raw.scratch || {};
    const spatial = raw.spatial || {};

    agents.push({
      name,
      coord,
      portrait: `/assets/village/agents/${encodedDir}/portrait.png`,
      texture: `/assets/village/agents/${encodedDir}/texture.png`,
      currently: raw.currently || '',
      home: (spatial.address && spatial.address.living_area) || null,
      profile: {
        age: scratch.age ?? null,
        innate: scratch.innate || '',
        learned: scratch.learned || '',
        lifestyle: scratch.lifestyle || '',
        dailyPlan: scratch.daily_plan || '',
      },
    });
  }

  const orderIndex = new Map(PERSONA_ORDER.map((name, index) => [name, index]));
  agents.sort((a, b) => {
    const ai = orderIndex.has(a.name) ? orderIndex.get(a.name) : Number.MAX_SAFE_INTEGER;
    const bi = orderIndex.has(b.name) ? orderIndex.get(b.name) : Number.MAX_SAFE_INTEGER;
    if (ai !== bi) return ai - bi;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  const scene = {
    generatedAt: new Date().toISOString(),
    tileSize,
    mapWidth,
    mapHeight,
    agents,
    collisions,
    addresses,
    stats: {
      agents: agents.length,
      collisionTiles: collisionTiles.length,
      collisionRects: collisions.length,
      addressedTiles: Object.keys(addresses).length,
      semanticCells: maze.semantic?.stats?.cells || 0,
      semanticLayers: maze.semantic?.stats?.layers || 0,
      semanticObjects: maze.semantic?.stats?.objects || 0,
      keyCells: maze.semantic?.stats?.key_cells || 0,
      blockingCells: maze.semantic?.stats?.blocking_cells || 0,
    },
    perception: {
      radius: perception.defaultRadius,
      environmentCap: perception.environmentCap,
      characterDepth: maze.semantic?.perception?.character_depth ?? 0,
      levels: maze.semantic?.perception?.levels || null,
    },
  };

  return { scene, perception };
}

function acceptsGzip(req) {
  return /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
}

function sendJson(req, res, data, statusCode = 200) {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Accept-Encoding');

  if (statusCode === 204 || req.method === 'HEAD') {
    res.end();
    return;
  }

  if (acceptsGzip(req)) {
    zlib.gzip(body, (err, compressed) => {
      if (err) {
        res.setHeader('Content-Length', body.length);
        res.end(body);
        return;
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', compressed.length);
      res.end(compressed);
    });
    return;
  }

  res.setHeader('Content-Length', body.length);
  res.end(body);
}

function sendText(res, statusCode, message) {
  const body = Buffer.from(message, 'utf8');
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.end(body);
}

async function serveStatic(req, res, pathname) {
  if (pathname.includes('\0')) {
    sendText(res, 400, 'Bad Request');
    return;
  }

  // 将 URL 路径安全地映射到 public/ 下，阻止路径穿越。
  const relativePath = pathname.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relativePath);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    sendText(res, 404, `Not Found: ${pathname}`);
    return;
  }
  if (!stat.isFile()) {
    sendText(res, 404, `Not Found: ${pathname}`);
    return;
  }

  const extension = path.extname(filePath).toLowerCase();
  const isText = TEXT_EXTENSIONS.has(extension);
  const contentType = MIME_TYPES[extension] || 'application/octet-stream';

  res.setHeader('Content-Type', isText ? `${contentType}; charset=utf-8` : contentType);
  res.setHeader('Last-Modified', stat.mtime.toUTCString());
  res.setHeader(
    'Cache-Control',
    filePath.startsWith(path.join(PUBLIC_DIR, 'assets'))
      ? 'public, max-age=3600'
      : 'no-cache',
  );

  const etag = `"${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`;
  res.setHeader('ETag', etag);
  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304;
    res.end();
    return;
  }

  if (req.method === 'HEAD') {
    res.setHeader('Content-Length', stat.size);
    res.end();
    return;
  }

  res.statusCode = 200;
  if (isText && acceptsGzip(req)) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    stream.pipe(zlib.createGzip({ level: 6 })).pipe(res);
    return;
  }

  res.setHeader('Content-Length', stat.size);
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function parseInteger(value) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) ? number : null;
}

function createRequestHandler(scene, perception) {
  return async function handleRequest(req, res) {
    const startedAt = Date.now();
    res.on('finish', () => {
      if (req.url !== '/favicon.ico') {
        log(`${req.method} ${req.url} ${res.statusCode} ${Date.now() - startedAt}ms`);
      }
    });

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendText(res, 405, 'Method Not Allowed');
      return;
    }

    let pathname;
    try {
      const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      pathname = decodeURIComponent(parsed.pathname);
    } catch {
      sendText(res, 400, 'Bad Request');
      return;
    }

    try {
      if (pathname === '/api/health') {
        sendJson(req, res, { ok: true, uptime: process.uptime() });
        return;
      }

      if (pathname === '/api/scene') {
        sendJson(req, res, scene);
        return;
      }

      if (pathname === '/api/perception' || pathname === '/api/perception/') {
        const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        const agentName = parsed.searchParams.get('agent');
        if (req.url.length > 2000) {
          sendJson(req, res, { error: 'query too long' }, 414);
          return;
        }

        let centerX = parseInteger(parsed.searchParams.get('x'));
        let centerY = parseInteger(parsed.searchParams.get('y'));
        let agent = null;
        if (agentName) {
          agent = scene.agents.find((item) => item.name === agentName) || null;
          if (!agent) {
            sendJson(req, res, { error: `unknown agent: ${agentName}` }, 404);
            return;
          }
          if (centerX === null || centerY === null) {
            [centerX, centerY] = agent.coord;
          }
        }
        if (centerX === null || centerY === null) {
          sendJson(
            res,
            { error: 'perception requires x,y or agent' },
            400,
          );
          return;
        }

        const radius = parseInteger(parsed.searchParams.get('radius'));
        const characterDepth = parseInteger(parsed.searchParams.get('depth'));
        const includeAgents =
          parsed.searchParams.get('includeAgents') === '1' ||
          parsed.searchParams.get('includeAgents') === 'true';
        const debugLayers =
          parsed.searchParams.get('debug') === '1' ||
          parsed.searchParams.get('debugLayers') === '1';

        const entities = includeAgents || agentName
          ? scene.agents
              .filter((item) => item.name !== agentName)
              .map((item) => ({
                id: item.name,
                name: item.name,
                x: item.coord[0],
                y: item.coord[1],
                currently: item.currently,
              }))
          : [];

        let result;
        try {
          result = perception.perceive(
            { x: centerX, y: centerY },
            {
              radius: radius === null ? undefined : radius,
              characterDepth:
                characterDepth === null ? undefined : characterDepth,
              entities,
              selfName: agentName || undefined,
              agentName: agentName || undefined,
              debugLayers,
            },
          );
        } catch (err) {
          sendJson(req, res, { error: err.message }, 400);
          return;
        }

        const format = parsed.searchParams.get('format');
        if (format === 'text' || format === 'prompt') {
          sendText(res, 200, result.text);
          return;
        }
        sendJson(req, res, result);
        return;
      }

      if (pathname === '/api/tile' || pathname === '/api/tile/') {
        const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        const x = parseInteger(parsed.searchParams.get('x'));
        const y = parseInteger(parsed.searchParams.get('y'));
        if (x === null || y === null) {
          sendJson(req, res, { error: 'tile requires x,y' }, 400);
          return;
        }
        const fromX = parseInteger(parsed.searchParams.get('fromX'));
        const fromY = parseInteger(parsed.searchParams.get('fromY'));
        try {
          const tile = perception.inspectCell(x, y, {
            traceFrom:
              fromX !== null && fromY !== null
                ? { x: fromX, y: fromY }
                : undefined,
          });
          sendJson(req, res, tile);
        } catch (err) {
          sendJson(req, res, { error: err.message }, 400);
        }
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        await serveStatic(req, res, '/index.html');
        return;
      }

      if (
        pathname.startsWith('/assets/') ||
        pathname.startsWith('/css/') ||
        pathname.startsWith('/js/') ||
        pathname.startsWith('/vendor/')
      ) {
        await serveStatic(req, res, pathname);
        return;
      }

      sendText(res, 404, `Not Found: ${pathname}`);
    } catch (err) {
      console.error('请求处理失败:', err);
      if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
      else res.destroy();
    }
  };
}

async function main() {
  const { scene, perception } = await buildScene();
  log(
    `场景数据已就绪: ${scene.stats.agents} 个角色, ${scene.stats.collisionRects} 个碰撞矩形, ` +
      `${scene.mapWidth}x${scene.mapHeight} 格, ` +
      `语义层 ${scene.stats.semanticLayers} / 关键格 ${scene.stats.keyCells}`,
  );
  log(
    `感知引擎: 半径 ${perception.defaultRadius}, 已标注 ${scene.stats.semanticCells} 格, ` +
      `环境物上限 ${perception.environmentCap}`,
  );

  const server = http.createServer(createRequestHandler(scene, perception));
  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  server.listen(PORT, HOST, () => {
    const displayHost = HOST === '0.0.0.0' ? '127.0.0.1' : HOST;
    log(`小镇场景服务已启动: http://${displayHost}:${PORT}`);
    log('按 Ctrl+C 停止服务');
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`端口 ${PORT} 已被占用，可尝试: PORT=3001 npm start`);
    } else {
      console.error('服务启动失败:', err);
    }
    process.exitCode = 1;
  });

  const shutdown = (signal) => {
    log(`收到 ${signal}，正在关闭服务…`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('启动失败:', err);
  process.exit(1);
});
