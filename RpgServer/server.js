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
const {
  SceneTriggerEngine,
  validateScene,
} = require(path.join(
  __dirname,
  'public',
  'js',
  'scene-engine.js',
));
const SceneModel = require(path.join(
  __dirname,
  'public',
  'js',
  'scene-model.js',
));

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const SCENES_DIR = path.join(ROOT, 'scenes');

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '127.0.0.1';
const EDITOR_TOKEN = String(process.env.EDITOR_TOKEN || '').trim();
const MAX_JSON_BODY = 16 * 1024 * 1024;
const ASSET_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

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

function sceneAssetDir(config) {
  if (!assertSafeSceneId(config && config.assetsDir)) {
    throw new Error(`非法 assetsDir: ${config && config.assetsDir}`);
  }
  return path.join(PUBLIC_DIR, 'assets', config.assetsDir);
}

function sceneFiles(config) {
  const root = sceneAssetDir(config);
  return {
    root,
    semantic: path.join(root, config.semantic || 'scene.json'),
    tilemap: path.join(root, config.tilemap || 'tilemap/tilemap.json'),
    physics: path.join(root, config.physics || 'physics.json'),
    interactions: path.join(root, config.interactions || 'interactions.mjs'),
    agents: path.join(root, config.agentsDir || 'agents'),
    config: path.join(SCENES_DIR, `${config.id}.json`),
  };
}

function readJsonBody(req, limit = MAX_JSON_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch (err) {
        reject(Object.assign(new Error(`请求体不是合法 JSON: ${err.message}`), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

async function writeFileAtomic(file, content) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(temp, content, 'utf8');
  await fsp.rename(temp, file);
}

function editorTokenMatches(req) {
  if (!EDITOR_TOKEN) return false;
  const header = String(req.headers['x-editor-token'] || '');
  if (header === EDITOR_TOKEN) return true;
  try {
    const parsed = new URL(req.url, 'http://localhost');
    return parsed.searchParams.get('token') === EDITOR_TOKEN;
  } catch {
    return false;
  }
}

function editorCapabilities(config, req) {
  const published = config.status === 'published' || config.published === true;
  const tokenOk = editorTokenMatches(req);
  let canEdit;
  let reason = '';
  if (EDITOR_TOKEN) {
    canEdit = tokenOk;
    if (!canEdit) reason = '需要 EDITOR_TOKEN 才能修改场景';
  } else if (published) {
    canEdit = false;
    reason = '已发布场景为只读；设置 EDITOR_TOKEN 环境变量后可用令牌解锁编辑';
  } else {
    canEdit = true;
  }
  return {
    canEdit,
    published,
    tokenRequired: Boolean(EDITOR_TOKEN),
    tokenOk,
    reason,
  };
}

async function readTextIfExists(file) {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function readJsonIfExists(file) {
  const text = await readTextIfExists(file);
  if (text === null) return null;
  return JSON.parse(text);
}

async function loadImageSize(file) {
  try {
    const handle = await fsp.open(file, 'r');
    try {
      const buffer = Buffer.alloc(32);
      const { bytesRead } = await handle.read(buffer, 0, 32, 0);
      if (bytesRead >= 24 && buffer.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
        return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
      }
      if (bytesRead >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
        // JPEG：扫描 SOF 标记取尺寸。
        const data = await fsp.readFile(file);
        let offset = 2;
        while (offset + 9 < data.length) {
          if (data[offset] !== 0xff) break;
          const marker = data[offset + 1];
          const length = data.readUInt16BE(offset + 2);
          if (marker >= 0xc0 && marker <= 0xc3) {
            return { width: data.readUInt16BE(offset + 7), height: data.readUInt16BE(offset + 5) };
          }
          offset += 2 + length;
        }
      }
      return { width: 0, height: 0 };
    } finally {
      await handle.close();
    }
  } catch {
    return { width: 0, height: 0 };
  }
}

async function listAssetImages() {
  const assetsRoot = path.join(PUBLIC_DIR, 'assets');
  const results = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        await walk(file);
      } else if (entry.isFile() && ASSET_IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        const relative = path.relative(PUBLIC_DIR, file).split(path.sep).join('/');
        const stat = await fsp.stat(file);
        const size = await loadImageSize(file);
        results.push({
          url: `/${relative}`,
          name: entry.name,
          path: relative,
          bytes: stat.size,
          width: size.width,
          height: size.height,
        });
      }
    }
  }
  await walk(assetsRoot);
  results.sort((a, b) => a.path.localeCompare(b.path));
  return results;
}

/** 把编辑器提交的脚本编译一次，确认它导出触发器函数。 */
async function loadScriptModuleFromText(text, label = 'interactions') {
  if (typeof text !== 'string') throw new Error('脚本内容必须是字符串');
  if (text.length > 2 * 1024 * 1024) throw new Error('脚本超过 2MB 限制');
  const encoded = Buffer.from(text, 'utf8').toString('base64');
  const url = `data:text/javascript;base64,${encoded}#${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    return await import(url);
  } catch (err) {
    throw new Error(`${label} 编译失败: ${err.message}`);
  }
}

function moduleHandlers(module) {
  return (module && (module.default || module)) || {};
}

async function buildEditorProject(config, scene, req) {
  const files = sceneFiles(config);
  const [tilemap, physics, script] = await Promise.all([
    readJsonIfExists(files.tilemap),
    readJsonIfExists(files.physics),
    readTextIfExists(files.interactions),
  ]);
  const attributeSchema = JSON.parse(
    await fsp.readFile(resolvePublicPath(config.attributeSchema || '/schemas/default_attrs_v1.json'), 'utf8'),
  );
  const perceptionConfig = JSON.parse(
    await fsp.readFile(resolvePublicPath(config.perceptionConfig || '/schemas/perception_config.json'), 'utf8'),
  );
  const images = await listAssetImages();
  const capabilities = editorCapabilities(config, req);
  const project = SceneModel.normalizeProject({
    config,
    scene,
    tilemap,
    physics,
    script: script === null ? SceneModel.DEFAULT_SCRIPT : script,
    agents: [],
    schema: attributeSchema,
    perceptionConfig,
    capabilities,
    assets: { images },
  });
  return project;
}

function sceneListFor(scenes, defaultSceneId) {
  return [...scenes.values()].map(({ scene }) => ({
    id: scene.id,
    name: scene.name,
    subtitle: scene.subtitle,
    description: scene.description,
    published: Boolean(scene.published),
    status: scene.status || (scene.published ? 'published' : 'draft'),
    isDefault: scene.id === defaultSceneId,
  }));
}

function refreshAvailableScenes(scenes, defaultSceneId) {
  const list = sceneListFor(scenes, defaultSceneId);
  for (const { scene } of scenes.values()) {
    scene.availableScenes = list;
  }
  return list;
}

async function loadRawProject(config) {
  const files = sceneFiles(config);
  const [scene, tilemap, physics, script] = await Promise.all([
    readJsonIfExists(files.semantic),
    readJsonIfExists(files.tilemap),
    readJsonIfExists(files.physics),
    readTextIfExists(files.interactions),
  ]);
  if (!scene) throw new Error(`场景语义文件不存在: ${files.semantic}`);
  const attributeSchema = JSON.parse(
    await fsp.readFile(resolvePublicPath(config.attributeSchema || '/schemas/default_attrs_v1.json'), 'utf8'),
  );
  const perceptionConfig = JSON.parse(
    await fsp.readFile(resolvePublicPath(config.perceptionConfig || '/schemas/perception_config.json'), 'utf8'),
  );
  return { scene, tilemap, physics, script, attributeSchema, perceptionConfig };
}

async function validateScriptAgainstScene(script, scene) {
  const module = await loadScriptModuleFromText(script, 'interactions.mjs');
  const handlers = moduleHandlers(module);
  const missing = [];
  for (const [key, fnName] of Object.entries(scene.triggers || {})) {
    if (typeof handlers[fnName] !== 'function') {
      missing.push(`${key} -> ${fnName}`);
    }
  }
  if (missing.length > 0) {
    throw Object.assign(new Error(`触发器缺少脚本函数: ${missing.join(', ')}`), {
      statusCode: 422,
      missing,
    });
  }
  return { module, handlers };
}

async function writeProjectToDisk(doc, overrides = {}) {
  const config = { ...doc.toConfig(), ...overrides };
  const files = sceneFiles(config);
  const scene = doc.toSceneJson();
  const tilemap = doc.toTilemapJson();
  const physics = doc.toPhysicsJson();
  await writeFileAtomic(files.semantic, `${JSON.stringify(scene, null, 2)}\n`);
  await writeFileAtomic(files.tilemap, `${JSON.stringify(tilemap, null, 2)}\n`);
  await writeFileAtomic(files.physics, `${JSON.stringify(physics, null, 2)}\n`);
  await writeFileAtomic(files.interactions, doc.script);
  await writeFileAtomic(files.config, `${JSON.stringify(config, null, 2)}\n`);
  return {
    config,
    written: [
      path.relative(ROOT, files.semantic),
      path.relative(ROOT, files.tilemap),
      path.relative(ROOT, files.physics),
      path.relative(ROOT, files.interactions),
      path.relative(ROOT, files.config),
    ],
  };
}

function normalizeEditorConfig(config, existing, overrides = {}) {
  const published = existing.status === 'published' || existing.published === true;
  return SceneModel.normalizeConfig({
    ...config,
    ...overrides,
    id: existing.id,
    assetsDir: existing.assetsDir,
    isDefault: Boolean(existing.isDefault),
    status: published ? 'published' : 'draft',
    published,
    source: existing.source || null,
  }, null);
}

async function buildEditorDocument(sceneId, body, existing, raw) {
  const config = normalizeEditorConfig(body.config || existing.config, existing.config);
  const project = {
    config,
    scene: body.scene || raw.scene,
    tilemap: body.tilemap || raw.tilemap,
    physics: body.physics || raw.physics,
    script: body.script === undefined ? raw.script : body.script,
    agents: existing.scene ? existing.scene.agents : [],
    schema: raw.attributeSchema,
    perceptionConfig: raw.perceptionConfig,
    capabilities: editorCapabilities(existing.config, { headers: {} }),
  };
  if (project.script === null || project.script === undefined) {
    project.script = SceneModel.DEFAULT_SCRIPT;
  }
  if (!project.scene) throw new Error('缺少语义地图 scene.json');
  if (!project.tilemap) throw new Error('缺少视觉地图 tilemap.json');
  return new SceneModel.SceneDocument(project);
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
  const interactionFile = config.interactions
    ? path.join(sceneAssetsDir, config.interactions)
    : null;
  const agentsDir = path.join(sceneAssetsDir, config.agentsDir || 'agents');

  const rawSceneJson = JSON.parse(await fsp.readFile(semanticFile, 'utf8'));
  const interactionScriptText = interactionFile ? await readTextIfExists(interactionFile) : null;
  // 在内存里补齐语义图层与交互菜单元数据；落盘文件仍然保持紧凑格式。
  const sceneJson = SceneModel.normalizeScene(
    SceneModel.clone(rawSceneJson),
    rawSceneJson.grid_meta && rawSceneJson.grid_meta.w,
    rawSceneJson.grid_meta && rawSceneJson.grid_meta.h,
    config.name,
  );
  SceneModel.enrichInteractionMeta(sceneJson, interactionScriptText);
  const physicsFile = path.join(sceneAssetsDir, config.physics || 'physics.json');
  let physicsJson = null;
  try {
    physicsJson = JSON.parse(await fsp.readFile(physicsFile, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log(`场景 ${config.id} 的物理地图读取失败，将只使用语义碰撞: ${err.message}`);
    }
  }
  const physics = SceneModel.normalizePhysics(physicsJson);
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

  const interactionUrl = interactionFile
    ? `${pathToFileURL(interactionFile).href}?v=${Date.now()}`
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
  const collisionSet = new Set();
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
      if (cellCollision) collisionSet.add(`${x},${y}`);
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

  // 物理地图里的形状同样进入运行时碰撞；与语义 cln 格合并去重。
  const physicsCells = SceneModel.physicsBlockedCells(physics, world.width, world.height);
  for (const key of physicsCells.keys()) collisionSet.add(key);
  const collisionTiles = [...collisionSet].map((key) => key.split(',').map(Number));
  const collisions = mergeCollisionTiles(collisionTiles);
  const perception = new PerceptionEngine(world, perceptionConfig, {
    radius: Number(config.perception?.radius) || 7,
  });

  const assetsBase = `/assets/${config.assetsDir}`;
  // 场景 JSON（尤其 tilemap）不使用长缓存；启动时加版本号，避免浏览器
  // 继续使用旧的 Tiled 数据。
  const assetVersion = Date.now();
  const scene = {
    id: config.id,
    name: config.name || config.id,
    subtitle: config.subtitle || '',
    description: config.description || '',
    status: config.status === 'published' ? 'published' : 'draft',
    published: config.status === 'published' || config.published === true,
    generatedAt: new Date().toISOString(),
    tileSize,
    mapWidth,
    mapHeight,
    agents,
    collisions,
    addresses,
    assets: {
      tilemapUrl: `${assetsBase}/${config.tilemap || 'tilemap/tilemap.json'}?v=${assetVersion}`,
      semanticUrl: `${assetsBase}/${config.semantic || 'scene.json'}`,
      schemaUrl: config.attributeSchema || '/schemas/default_attrs_v1.json',
      perceptionConfigUrl:
        config.perceptionConfig || '/schemas/perception_config.json',
      scriptUrl: config.interactions
        ? `${assetsBase}/${config.interactions}`
        : null,
      physicsUrl: config.physics ? `${assetsBase}/${config.physics}?v=${assetVersion}` : null,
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
    interactionMeta: sceneJson.interaction_meta || {},
    physics: {
      blockedCells: collisionTiles.length,
      shapes: physics.shapes.length,
      layers: physics.layers.map((layer) => ({ id: layer.id, name: layer.name, color: layer.color })),
    },
  };

  return { config, scene, perception, engine, sceneJson, physics, world };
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
    published: Boolean(scene.published),
    status: scene.status || (scene.published ? 'published' : 'draft'),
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
  const isJsonAsset = extension === '.json';
  res.setHeader(
    'Cache-Control',
    filePath.startsWith(path.join(PUBLIC_DIR, 'assets')) && !isJsonAsset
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

async function createDefaultAgentFiles(targetDir, centerX, centerY) {
  const sourceDir = path.join(PUBLIC_DIR, 'assets', 'home', 'agents', '林晚');
  const agentDir = path.join(targetDir, 'agents', '探索者');
  await fsp.mkdir(agentDir, { recursive: true });
  for (const file of ['texture.png', 'portrait.png']) {
    try {
      await fsp.copyFile(path.join(sourceDir, file), path.join(agentDir, file));
    } catch {
      // 素材缺失时仍生成档案；玩家页会显示占位/报错，不影响编辑器。
    }
  }
  const profile = {
    name: '探索者',
    coord: [centerX, centerY],
    facing: 'south',
    currently: '刚刚进入这个新场景，准备四处看看。',
    scratch: {
      age: null,
      innate: '好奇、谨慎',
      learned: '一个被放进新场景里的探索者，用来快速测试移动、碰撞、感知和交互。',
      lifestyle: '白天探索，晚上整理见闻。',
      daily_plan: '先熟悉环境，再寻找可以互动的物体。',
    },
    spatial: {
      address: { living_area: [] },
      tree: {},
    },
  };
  await writeFileAtomic(path.join(agentDir, 'agent.json'), `${JSON.stringify(profile, null, 2)}\n`);
}

function createRequestHandler(scenes, defaultSceneId) {
  const sceneList = () => sceneListFor(scenes, defaultSceneId);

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

    let pathname;
    let parsed;
    try {
      parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      pathname = decodeURIComponent(parsed.pathname);
    } catch {
      sendText(res, 400, 'Bad Request');
      return;
    }

    const isEditorApi = pathname.startsWith('/api/editor/');
    if (req.method !== 'GET' && req.method !== 'HEAD' && !(req.method === 'POST' && isEditorApi)) {
      res.setHeader('Allow', 'GET, HEAD, POST');
      sendText(res, 405, 'Method Not Allowed');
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

      // ---------------------------------------------------------------
      // 场景编辑器 API
      // ---------------------------------------------------------------

      if (pathname === '/api/editor/scenes' && req.method !== 'POST') {
        sendJson(req, res, {
          defaultScene: defaultSceneId,
          tokenRequired: Boolean(EDITOR_TOKEN),
          scenes: sceneList().map((item) => {
            const entry = scenes.get(item.id);
            return {
              ...item,
              capabilities: entry ? editorCapabilities(entry.config, req) : { canEdit: false },
            };
          }),
        });
        return;
      }

      if (pathname === '/api/editor/scene' && req.method !== 'POST') {
        if (!sceneEntry) {
          sendJson(req, res, { error: 'no scene available' }, 503);
          return;
        }
        const project = await buildEditorProject(sceneEntry.config, sceneEntry.sceneJson, req);
        project.agents = sceneEntry.scene.agents;
        project.sceneList = sceneList();
        project.tokenRequired = Boolean(EDITOR_TOKEN);
        sendJson(req, res, project);
        return;
      }

      if (pathname === '/api/editor/assets' && req.method !== 'POST') {
        sendJson(req, res, { images: await listAssetImages() });
        return;
      }

      if (pathname === '/api/editor/bundle' && req.method !== 'POST') {
        if (!sceneEntry) {
          sendJson(req, res, { error: 'no scene available' }, 503);
          return;
        }
        const project = await buildEditorProject(sceneEntry.config, sceneEntry.sceneJson, req);
        project.agents = sceneEntry.scene.agents;
        const bundle = new SceneModel.SceneDocument(project).toBundle();
        res.setHeader('Content-Disposition', `attachment; filename="${sceneEntry.config.id}-scene-bundle.json"`);
        sendJson(req, res, bundle);
        return;
      }

      if (pathname === '/api/editor/validate' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const sceneId = String(body.sceneId || '');
        const entry = scenes.get(sceneId);
        if (!entry) {
          sendJson(req, res, { error: `unknown scene: ${sceneId}` }, 404);
          return;
        }
        let doc;
        try {
          const raw = await loadRawProject(entry.config);
          doc = await buildEditorDocument(sceneId, body, entry, raw);
        } catch (err) {
          sendJson(req, res, { ok: false, errors: [err.message], warnings: [] }, 422);
          return;
        }
        const validation = doc.validate({ validateScene });
        let script = null;
        if (validation.ok) {
          try {
            const checked = await validateScriptAgainstScene(doc.script, doc.toSceneJson());
            script = {
              ok: true,
              functions: Object.keys(checked.handlers).filter((name) => typeof checked.handlers[name] === 'function'),
            };
          } catch (err) {
            validation.errors.push(err.message);
            validation.ok = false;
            script = { ok: false, error: err.message };
          }
        }
        sendJson(req, res, {
          ok: validation.ok,
          errors: validation.errors,
          warnings: validation.warnings,
          script,
          stats: {
            semanticLayers: doc.semanticLayers.length,
            visualLayers: doc.visualLayers.length,
            physicsLayers: doc.physicsLayers.length,
            physicsShapes: doc.physics.shapes.length,
            tiles: Object.keys(doc.scene.tiles).length,
            objects: Object.keys(doc.scene.objects).length,
          },
        });
        return;
      }

      if (pathname === '/api/editor/save' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const sceneId = String(body.sceneId || '');
        const entry = scenes.get(sceneId);
        if (!entry) {
          sendJson(req, res, { error: `unknown scene: ${sceneId}` }, 404);
          return;
        }
        const capabilities = editorCapabilities(entry.config, req);
        if (!capabilities.canEdit) {
          sendJson(req, res, { error: capabilities.reason || '场景为只读', capabilities }, 403);
          return;
        }
        const raw = await loadRawProject(entry.config);
        let doc;
        try {
          doc = await buildEditorDocument(sceneId, body, entry, raw);
        } catch (err) {
          sendJson(req, res, { ok: false, errors: [err.message], warnings: [] }, 422);
          return;
        }
        const validation = doc.validate({ validateScene });
        if (!validation.ok) {
          sendJson(req, res, { ok: false, errors: validation.errors, warnings: validation.warnings }, 422);
          return;
        }
        try {
          await validateScriptAgainstScene(doc.script, doc.toSceneJson());
        } catch (err) {
          sendJson(req, res, { ok: false, errors: [err.message], warnings: validation.warnings }, 422);
          return;
        }

        const published = entry.config.status === 'published' || entry.config.published === true;
        const result = await writeProjectToDisk(doc, {
          id: entry.config.id,
          assetsDir: entry.config.assetsDir,
          isDefault: Boolean(entry.config.isDefault),
          status: published ? 'published' : 'draft',
          published,
          source: entry.config.source || null,
        });
        let built;
        try {
          built = await buildScene(result.config);
        } catch (err) {
          // 构建失败时把旧文件写回去，避免留下半坏的状态。
          await writeFileAtomic(path.join(sceneAssetDir(entry.config), entry.config.semantic || 'scene.json'), `${JSON.stringify(raw.scene, null, 2)}\n`);
          await writeFileAtomic(path.join(sceneAssetDir(entry.config), entry.config.tilemap || 'tilemap/tilemap.json'), `${JSON.stringify(raw.tilemap, null, 2)}\n`);
          if (raw.physics) {
            await writeFileAtomic(path.join(sceneAssetDir(entry.config), entry.config.physics || 'physics.json'), `${JSON.stringify(raw.physics, null, 2)}\n`);
          }
          if (raw.script !== null) {
            await writeFileAtomic(path.join(sceneAssetDir(entry.config), entry.config.interactions || 'interactions.mjs'), raw.script);
          }
          await writeFileAtomic(
            path.join(SCENES_DIR, `${entry.config.id}.json`),
            `${JSON.stringify(entry.config, null, 2)}\n`,
          );
          sendJson(req, res, { ok: false, errors: [`场景重建失败，已回滚: ${err.message}`], warnings: validation.warnings }, 500);
          return;
        }
        scenes.set(sceneId, built);
        refreshAvailableScenes(scenes, defaultSceneId);
        sendJson(req, res, {
          ok: true,
          sceneId,
          files: result.written,
          warnings: validation.warnings,
          capabilities: editorCapabilities(result.config, req),
          stats: built.scene.stats,
          savedAt: new Date().toISOString(),
        });
        return;
      }

      if (pathname === '/api/editor/publish' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const sceneId = String(body.sceneId || '');
        const entry = scenes.get(sceneId);
        if (!entry) {
          sendJson(req, res, { error: `unknown scene: ${sceneId}` }, 404);
          return;
        }
        const capabilities = editorCapabilities(entry.config, req);
        if (!capabilities.canEdit) {
          sendJson(req, res, { error: capabilities.reason || '场景为只读', capabilities }, 403);
          return;
        }
        const published = Boolean(body.published);
        const config = {
          ...entry.config,
          status: published ? 'published' : 'draft',
          published,
        };
        await writeFileAtomic(path.join(SCENES_DIR, `${sceneId}.json`), `${JSON.stringify(config, null, 2)}\n`);
        const built = await buildScene(config);
        scenes.set(sceneId, built);
        refreshAvailableScenes(scenes, defaultSceneId);
        sendJson(req, res, {
          ok: true,
          sceneId,
          published,
          capabilities: editorCapabilities(config, req),
        });
        return;
      }

      if (pathname === '/api/editor/create' && req.method === 'POST') {
        if (EDITOR_TOKEN && !editorTokenMatches(req)) {
          sendJson(req, res, { error: '需要 EDITOR_TOKEN 才能新建场景' }, 403);
          return;
        }
        const body = await readJsonBody(req);
        const id = String(body.id || '').trim();
        if (!assertSafeSceneId(id)) {
          sendJson(req, res, { error: '场景 id 只能包含字母、数字、下划线和短横线' }, 400);
          return;
        }
        if (scenes.has(id)) {
          sendJson(req, res, { error: `场景已存在: ${id}` }, 409);
          return;
        }
        const targetDir = path.join(PUBLIC_DIR, 'assets', id);
        try {
          await fsp.access(targetDir);
          sendJson(req, res, { error: `资源目录已存在: public/assets/${id}` }, 409);
          return;
        } catch {
          // 目录不存在，可以创建。
        }

        let project;
        try {
          if (body.copyFrom) {
            const source = scenes.get(String(body.copyFrom));
            if (!source) {
              sendJson(req, res, { error: `复制源场景不存在: ${body.copyFrom}` }, 404);
              return;
            }
            const sourceDir = sceneAssetDir(source.config);
            await fsp.cp(sourceDir, targetDir, { recursive: true, force: false, errorOnExist: true });
            const raw = await loadRawProject(source.config);
            project = SceneModel.normalizeProject({
              config: {
                ...source.config,
                id,
                name: String(body.name || source.config.name || id),
                assetsDir: id,
                status: 'draft',
                published: false,
                isDefault: false,
                source: null,
              },
              scene: { ...raw.scene, scene_id: `${id}_01` },
              tilemap: raw.tilemap,
              physics: raw.physics,
              script: raw.script,
              agents: [],
              schema: raw.attributeSchema,
              perceptionConfig: raw.perceptionConfig,
            });
          } else {
            project = SceneModel.createEmptyProject({
              id,
              name: String(body.name || id),
              width: Number(body.width) || 20,
              height: Number(body.height) || 15,
            });
            // 空白场景默认带一个探索者，方便直接进入玩家页/预览检查移动与感知。
            project.config.agentOrder = ['探索者'];
            const centerX = Math.floor(project.scene.grid_meta.w / 2);
            const centerY = Math.floor(project.scene.grid_meta.h / 2);
            project.agents = [{
              id: '探索者',
              name: '探索者',
              coord: [centerX, centerY],
              facing: 'south',
              currently: '刚刚进入这个新场景，准备四处看看。',
            }];
            await createDefaultAgentFiles(targetDir, centerX, centerY);
          }
          const doc = new SceneModel.SceneDocument(project);
          const validation = doc.validate({ validateScene });
          if (!validation.ok) {
            sendJson(req, res, { ok: false, errors: validation.errors, warnings: validation.warnings }, 422);
            return;
          }
          await validateScriptAgainstScene(doc.script, doc.toSceneJson());
          const result = await writeProjectToDisk(doc, {
            id,
            assetsDir: id,
            status: 'draft',
            published: false,
            isDefault: false,
            source: null,
          });
          const built = await buildScene(result.config);
          scenes.set(id, built);
          refreshAvailableScenes(scenes, defaultSceneId);
          sendJson(req, res, {
            ok: true,
            sceneId: id,
            files: result.written,
            sceneList: sceneList(),
            stats: built.scene.stats,
          }, 201);
        } catch (err) {
          try {
            await fsp.rm(targetDir, { recursive: true, force: true });
          } catch {
            // 清理失败不影响错误返回。
          }
          sendJson(req, res, { ok: false, errors: [err.message] }, 500);
        }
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

      if (pathname === '/editor' || pathname === '/editor/' || pathname === '/editor.html') {
        await serveStatic(req, res, '/editor.html');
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
