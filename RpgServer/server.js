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
const { URL, pathToFileURL } = require('node:url');
const { PerceptionEngine } = require(path.join(
  __dirname,
  'public',
  'js',
  'perception-engine.js',
));
const { SceneTriggerEngine } = require(path.join(
  __dirname,
  'public',
  'js',
  'scene-engine.js',
));

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const SCENES_DIR = path.join(ROOT, 'scenes');

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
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

const TEXT_EXTENSIONS = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.txt']);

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

function assertSafeSceneId(id) {
  return /^[a-z0-9][a-z0-9_-]*$/i.test(String(id || ''));
}

/** 读取 scenes/*.json，返回按 id 索引的配置。 */
async function loadSceneConfigs() {
  const entries = await fsp.readdir(SCENES_DIR, { withFileTypes: true });
  const configs = new Map();

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const configPath = path.join(SCENES_DIR, entry.name);
    let config;
    try {
      config = JSON.parse(await fsp.readFile(configPath, 'utf8'));
    } catch (err) {
      log(`跳过无法读取的场景配置: ${configPath} (${err.message})`);
      continue;
    }
    if (!config || !assertSafeSceneId(config.id)) {
      log(`跳过场景配置（缺少合法 id）: ${configPath}`);
      continue;
    }
    if (configs.has(config.id)) {
      log(`跳过重复的场景 id: ${config.id} (${configPath})`);
      continue;
    }
    configs.set(config.id, config);
  }

  if (configs.size === 0) throw new Error('scenes/ 下没有可用的场景配置');
  return configs;
}

function resolvePublicPath(urlPath) {
  const clean = String(urlPath || '').replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, clean);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    throw new Error(`资源路径越界: ${urlPath}`);
  }
  return filePath;
}

function createAgentRegistry() {
  const agents = new Map();
  return {
    setAgents(list) {
      agents.clear();
      for (const agent of list || []) agents.set(agent.id || agent.name, agent);
    },
    getAgent(id) {
      return agents.get(id) || agents.get(String(id)) || null;
    },
    getAllAgents() {
      return [...agents.values()];
    },
    hasItem() {
      return false;
    },
    consumeItem() {
      return false;
    },
    giveItem() {
      return false;
    },
  };
}

/** 读取 compact scene、共享 schema、交互脚本和角色档案，生成一次并缓存在内存中。 */
async function buildScene(config) {
  const sceneAssetsDir = path.join(PUBLIC_DIR, 'assets', config.assetsDir);
  const semanticFile = path.join(sceneAssetsDir, config.semantic || 'scene.json');
  const agentsDir = path.join(sceneAssetsDir, config.agentsDir || 'agents');

  const sceneJson = JSON.parse(await fsp.readFile(semanticFile, 'utf8'));
  const attributeSchemaFile = resolvePublicPath(
    config.attributeSchema || '/schemas/default_attrs_v1.json',
  );
  const attributeSchema = JSON.parse(await fsp.readFile(attributeSchemaFile, 'utf8'));
  const perceptionConfigFile = resolvePublicPath(
    config.perceptionConfig || '/schemas/perception_config.json',
  );
  const perceptionConfig = JSON.parse(await fsp.readFile(perceptionConfigFile, 'utf8'));

  const tileSize = Number(config.tileSize) || 32;
  const mapWidth = Number(sceneJson.grid_meta.w);
  const mapHeight = Number(sceneJson.grid_meta.h);

  let agentDirectories = [];
  try {
    const directoryEntries = await fsp.readdir(agentsDir, { withFileTypes: true });
    agentDirectories = directoryEntries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    log(`场景 ${config.id} 没有角色目录: ${agentsDir}`);
  }

  const agents = [];
  for (const dirName of agentDirectories) {
    const configPath = path.join(agentsDir, dirName, 'agent.json');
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
    const assetsBase = `/assets/${config.assetsDir}/${config.agentsDir || 'agents'}`;

    agents.push({
      id: name,
      name,
      coord,
      facing: raw.facing || 'south',
      portrait: `${assetsBase}/${encodedDir}/portrait.png`,
      texture: `${assetsBase}/${encodedDir}/texture.png`,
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

  const order = Array.isArray(config.agentOrder) ? config.agentOrder : [];
  const orderIndex = new Map(order.map((name, index) => [name, index]));
  agents.sort((a, b) => {
    const ai = orderIndex.has(a.name) ? orderIndex.get(a.name) : Number.MAX_SAFE_INTEGER;
    const bi = orderIndex.has(b.name) ? orderIndex.get(b.name) : Number.MAX_SAFE_INTEGER;
    if (ai !== bi) return ai - bi;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  const agentRegistry = createAgentRegistry();
  agentRegistry.setAgents(agents);

  const interactionUrl = config.interactions
    ? pathToFileURL(path.join(sceneAssetsDir, config.interactions)).href
    : null;
  const engine = new SceneTriggerEngine({
    attributeSchema,
    agentRegistry,
    onEvent: (eventName, payload) => {
      if (eventName === 'state_changed') {
        log(`场景 ${config.id} 状态推进: seq=${payload.seq} ${payload.kind}`);
      }
    },
  });
  await engine.loadScene(sceneJson, interactionUrl || undefined);

  const world = engine.world;
  const addresses = Object.create(null);
  const collisionTiles = [];
  const roomCounts = new Map();
  let markCells = 0;
  let blockingCells = 0;

  for (let y = 0; y < world.height; y += 1) {
    for (let x = 0; x < world.width; x += 1) {
      const cell = world.getCell(x, y);
      const cellMarked = cell.instances.some((tile) =>
        Array.isArray(tile.affordances) && tile.affordances.includes('mark'),
      );
      const cellBlocking = cell.instances.some((tile) =>
        /[hv]/.test(String(tile.attributes.blk || '')),
      );
      const cellCollision = cell.instances.some((tile) => Boolean(tile.attributes.cln));
      if (cellCollision) collisionTiles.push([x, y]);
      if (cellMarked) markCells += 1;
      if (cellBlocking) blockingCells += 1;

      const roomInstance = cell.instances.find(
        (tile) => Array.isArray(tile.areaPath) && tile.areaPath.length > 1,
      );
      const area = roomInstance ? roomInstance.area : world.areaAt(x, y);
      const path = world.getSpacePath(area);
      addresses[`${x},${y}`] = path;
      const room = path.length > 1 ? path[1] : null;
      if (room) roomCounts.set(room, (roomCounts.get(room) || 0) + 1);
    }
  }

  const collisions = mergeCollisionTiles(collisionTiles);
  const perception = new PerceptionEngine(world, perceptionConfig, {
    radius: Number(config.perception?.radius) || 7,
  });

  const assetsBase = `/assets/${config.assetsDir}`;
  const scene = {
    id: config.id,
    name: config.name || config.id,
    subtitle: config.subtitle || '',
    description: config.description || '',
    generatedAt: new Date().toISOString(),
    tileSize,
    mapWidth,
    mapHeight,
    agents,
    collisions,
    addresses,
    assets: {
      tilemapUrl: `${assetsBase}/${config.tilemap || 'tilemap/tilemap.json'}`,
      semanticUrl: `${assetsBase}/${config.semantic || 'scene.json'}`,
      schemaUrl: config.attributeSchema || '/schemas/default_attrs_v1.json',
      perceptionConfigUrl:
        config.perceptionConfig || '/schemas/perception_config.json',
      scriptUrl: config.interactions
        ? `${assetsBase}/${config.interactions}`
        : null,
      spriteFramesUrl: config.spriteFrames || `${assetsBase}/agents/sprite.json`,
      tilesets: Array.isArray(config.tilesets) ? config.tilesets : [],
      renderLayers: Array.isArray(config.renderLayers) ? config.renderLayers : [],
      autoZoom: Boolean(config.autoZoom),
      cameraBackground: config.cameraBackground || '#0b120e',
    },
    source: config.source || null,
    stats: {
      agents: agents.length,
      collisionTiles: collisionTiles.length,
      collisionRects: collisions.length,
      addressedTiles: Object.keys(addresses).length,
      semanticCells: world.width * world.height,
      semanticInstances: world.instances.size,
      semanticObjects: Object.keys(sceneJson.objects).length,
      semanticTiles: Object.keys(sceneJson.tiles).length,
      markCells,
      blockingCells,
      rooms: Object.fromEntries(
        [...roomCounts.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN')),
      ),
    },
    perception: {
      radius: perception.defaultRadius,
      facingDefault: 'south',
    },
  };

  return { config, scene, perception, engine, sceneJson, world };
}

/** 构建所有场景，并把场景列表附在每个 scene 数据上供前端切换。 */
async function buildAllScenes() {
  const configs = await loadSceneConfigs();
  const scenes = new Map();
  let defaultSceneId = null;

  for (const config of configs.values()) {
    try {
      const built = await buildScene(config);
      scenes.set(config.id, built);
      if (config.isDefault && !defaultSceneId) defaultSceneId = config.id;
    } catch (err) {
      log(`场景 ${config.id} 构建失败，已跳过: ${err.message}`);
    }
  }

  if (scenes.size === 0) {
    throw new Error('没有可用的场景（请检查 scenes/*.json 与对应的 scene.json）');
  }
  if (!defaultSceneId || !scenes.has(defaultSceneId)) {
    defaultSceneId = scenes.keys().next().value;
  }
  // 调试时可用 SCENE=home npm start 直接以小场景作为默认入口。
  const envDefault = (process.env.SCENE || process.env.DEFAULT_SCENE || '').trim();
  if (envDefault) {
    if (scenes.has(envDefault)) defaultSceneId = envDefault;
    else log(`环境变量指定的默认场景不存在: ${envDefault}`);
  }
  const list = [...scenes.values()].map(({ scene }) => ({
    id: scene.id,
    name: scene.name,
    subtitle: scene.subtitle,
    description: scene.description,
    isDefault: scene.id === defaultSceneId,
  }));
  for (const { scene } of scenes.values()) {
    scene.availableScenes = list;
  }

  return { scenes, defaultSceneId };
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

function createRequestHandler(scenes, defaultSceneId) {
  const sceneList = () =>
    [...scenes.values()].map(({ scene }) => ({
      id: scene.id,
      name: scene.name,
      subtitle: scene.subtitle,
      description: scene.description,
      isDefault: scene.id === defaultSceneId,
    }));

  const resolveScene = (parsed) => {
    const requested = parsed.searchParams.get('scene');
    return scenes.get(requested || defaultSceneId) || null;
  };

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
    let parsed;
    try {
      parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      pathname = decodeURIComponent(parsed.pathname);
    } catch {
      sendText(res, 400, 'Bad Request');
      return;
    }

    const requestedScene = parsed.searchParams.get('scene');
    const sceneEntry = resolveScene(parsed);
    const isApi = pathname.startsWith('/api/');

    if (isApi && requestedScene && !sceneEntry) {
      sendJson(req, res, {
        error: `unknown scene: ${requestedScene}`,
        availableScenes: sceneList(),
      }, 404);
      return;
    }

    try {
      if (pathname === '/api/health') {
        sendJson(req, res, {
          ok: true,
          uptime: process.uptime(),
          scenes: sceneList(),
          defaultScene: defaultSceneId,
        });
        return;
      }

      if (pathname === '/api/scenes') {
        sendJson(req, res, {
          defaultScene: defaultSceneId,
          scenes: sceneList(),
        });
        return;
      }

      if (pathname === '/api/scene') {
        if (!sceneEntry) {
          sendJson(req, res, { error: 'no scene available' }, 503);
          return;
        }
        sendJson(req, res, sceneEntry.scene);
        return;
      }

      if (pathname === '/api/perception' || pathname === '/api/perception/') {
        if (!sceneEntry) {
          sendJson(req, res, { error: 'no scene available' }, 503);
          return;
        }
        const { scene, perception } = sceneEntry;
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
            req,
            res,
            { error: 'perception requires x,y or agent' },
            400,
          );
          return;
        }

        const radius = parseInteger(parsed.searchParams.get('radius'));
        const facing =
          parsed.searchParams.get('facing') || (agent && agent.facing) || 'south';
        const includeAgents =
          parsed.searchParams.get('includeAgents') === '1' ||
          parsed.searchParams.get('includeAgents') === 'true';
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
              facing,
              entities,
              selfName: agentName || undefined,
              agentName: agentName || undefined,
              agentId: agentName || undefined,
            },
          );
        } catch (err) {
          sendJson(req, res, { error: err.message }, 400);
          return;
        }

        result.scene = scene.id;
        result.scene_name = scene.name;

        const format = parsed.searchParams.get('format');
        if (format === 'text' || format === 'prompt') {
          sendText(res, 200, result.text);
          return;
        }
        sendJson(req, res, result);
        return;
      }

      if (pathname === '/api/tile' || pathname === '/api/tile/') {
        if (!sceneEntry) {
          sendJson(req, res, { error: 'no scene available' }, 503);
          return;
        }
        const { perception } = sceneEntry;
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

      // 方便的短链接：/<scene-id> 直接进入对应场景（如 /home）。
      if (pathname.length > 1 && !pathname.slice(1).includes('/')) {
        const id = pathname.slice(1);
        if (scenes.has(id)) {
          res.statusCode = 302;
          res.setHeader('Location', `/?scene=${encodeURIComponent(id)}`);
          res.end();
          return;
        }
      }

      if (pathname === '/' || pathname === '/index.html') {
        await serveStatic(req, res, '/index.html');
        return;
      }

      if (
        pathname.startsWith('/assets/') ||
        pathname.startsWith('/css/') ||
        pathname.startsWith('/js/') ||
        pathname.startsWith('/schemas/') ||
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
  const { scenes, defaultSceneId } = await buildAllScenes();

  for (const { scene, perception } of scenes.values()) {
    const mark = scene.id === defaultSceneId ? ' [默认]' : '';
    log(
      `场景 ${scene.id}${mark} 已就绪: ${scene.name}, ${scene.stats.agents} 个角色, ` +
        `${scene.mapWidth}x${scene.mapHeight} 格, ${scene.stats.collisionRects} 个碰撞矩形, ` +
        `${scene.stats.semanticInstances} 个语义实例 / ${scene.stats.markCells} 个可定位格`,
    );
    log(
      `  └ 感知半径 ${perception.defaultRadius}, 已标注 ${scene.stats.semanticCells} 格, ` +
        `${scene.stats.blockingCells} 个遮挡格`,
    );
  }

  const server = http.createServer(createRequestHandler(scenes, defaultSceneId));
  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  server.listen(PORT, HOST, () => {
    const displayHost = HOST === '0.0.0.0' ? '127.0.0.1' : HOST;
    log(`场景服务已启动: http://${displayHost}:${PORT}/`);
    log(`小场景入口: http://${displayHost}:${PORT}/home`);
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
