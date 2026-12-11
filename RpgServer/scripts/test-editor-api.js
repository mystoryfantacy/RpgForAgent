#!/usr/bin/env node
'use strict';

/**
 * 编辑器 HTTP API 集成测试：
 *  - 读取项目
 *  - 远程校验
 *  - 新建空白场景
 *  - 保存全部场景文件
 *  - 发布后只读保护
 *  - 导出 bundle
 *
 * 运行：node scripts/test-editor-api.js
 */

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PORT = 3219;
const BASE = `http://127.0.0.1:${PORT}`;
const SCENE_ID = `editor_test_${process.pid}_${Date.now().toString(36)}`;

let server = null;
let serverLog = '';

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return;
    } catch {
      // 继续等
    }
    await wait(100);
  }
  throw new Error(`服务未在端口 ${PORT} 就绪\n${serverLog}`);
}

function saveBody(project) {
  return {
    sceneId: project.config.id,
    config: project.config,
    scene: project.scene,
    tilemap: project.tilemap,
    physics: project.physics,
    script: project.script,
  };
}

async function cleanup() {
  if (server) {
    server.kill('SIGTERM');
    await wait(300);
    if (!server.killed) server.kill('SIGKILL');
  }
  await fs.rm(path.join(ROOT, 'public', 'assets', SCENE_ID), { recursive: true, force: true });
  await fs.rm(path.join(ROOT, 'scenes', `${SCENE_ID}.json`), { force: true });
}

async function post(pathname, body) {
  const response = await fetch(`${BASE}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await response.json();
  return { status: response.status, json };
}

async function run() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', EDITOR_TOKEN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (chunk) => { serverLog += chunk.toString(); });
  server.stderr.on('data', (chunk) => { serverLog += chunk.toString(); });
  server.on('exit', (code) => {
    if (code !== 0 && !serverLog.includes('收到 SIGTERM')) {
      console.error(`服务异常退出: ${code}`);
    }
  });

  await waitForServer();

  // 1. 场景列表
  const listResponse = await fetch(`${BASE}/api/editor/scenes`);
  assert.equal(listResponse.status, 200);
  const list = await listResponse.json();
  assert.ok(list.scenes.some((scene) => scene.id === 'home'));
  assert.ok(list.scenes.find((scene) => scene.id === 'home').capabilities.canEdit);

  // 2. 读取 home 编辑器项目
  const projectResponse = await fetch(`${BASE}/api/editor/scene?scene=home`);
  assert.equal(projectResponse.status, 200);
  const home = await projectResponse.json();
  assert.equal(home.config.id, 'home');
  assert.equal(home.scene.grid_meta.w, 14);
  assert.ok(home.tilemap.layers.length >= 5);
  assert.ok(home.physics.layers.length >= 1);
  assert.ok(home.script.includes('export default'));
  assert.ok(home.agents.length >= 2);
  assert.ok(home.schema.cln);
  assert.ok(home.capabilities.canEdit);
  assert.ok(home.assets.images.length > 0);

  // 3. 远程校验
  const validation = await post('/api/editor/validate', saveBody(home));
  assert.equal(validation.status, 200);
  assert.equal(validation.json.ok, true, JSON.stringify(validation.json.errors));
  assert.ok(validation.json.script.ok);

  // 4. 新建空白场景
  const create = await post('/api/editor/create', {
    id: SCENE_ID,
    name: 'API 测试场景',
    width: 8,
    height: 6,
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.equal(create.json.ok, true);
  for (const file of ['public/assets/' + SCENE_ID + '/scene.json', 'public/assets/' + SCENE_ID + '/physics.json', 'scenes/' + SCENE_ID + '.json']) {
    const stat = await fs.stat(path.join(ROOT, file));
    assert.ok(stat.isFile(), `${file} 应存在`);
  }

  // 5. 修改并保存
  const createdResponse = await fetch(`${BASE}/api/editor/scene?scene=${SCENE_ID}`);
  const created = await createdResponse.json();
  assert.ok(created.agents.length >= 1, '新建空白场景应带默认探索者');
  assert.equal(created.agents[0].name, '探索者');
  created.config.name = 'API 测试场景（已保存）';
  created.config.subtitle = 'integration test';
  created.scene.cell_areas['1,1'] = 'zone0';
  // 物理地图：画一块 2×1 的矩形碰撞区，验证它会进入玩家场景碰撞数据。
  created.physics.shapes.push({
    id: 'ps_test',
    layer: created.physics.default_layer,
    type: 'rect',
    x: 2,
    y: 2,
    w: 2,
    h: 1,
    enabled: true,
  });
  const saved = await post('/api/editor/save', saveBody(created));
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.ok, true);
  assert.ok(saved.json.files.includes(`scenes/${SCENE_ID}.json`));

  const savedConfig = JSON.parse(await fs.readFile(path.join(ROOT, 'scenes', `${SCENE_ID}.json`), 'utf8'));
  assert.equal(savedConfig.name, 'API 测试场景（已保存）');
  const savedScene = JSON.parse(await fs.readFile(path.join(ROOT, 'public', 'assets', SCENE_ID, 'scene.json'), 'utf8'));
  assert.equal(savedScene.cell_areas['1,1'], 'zone0');
  const savedPhysics = JSON.parse(await fs.readFile(path.join(ROOT, 'public', 'assets', SCENE_ID, 'physics.json'), 'utf8'));
  assert.equal(savedPhysics.shapes.length, 1);
  const savedTilemap = JSON.parse(await fs.readFile(path.join(ROOT, 'public', 'assets', SCENE_ID, 'tilemap', 'tilemap.json'), 'utf8'));
  assert.ok(savedTilemap.tilesets.every((tileset) => !('source' in tileset)));

  // 6. 导出 bundle
  const bundleResponse = await fetch(`${BASE}/api/editor/bundle?scene=${SCENE_ID}`);
  assert.equal(bundleResponse.status, 200);
  assert.ok((bundleResponse.headers.get('content-disposition') || '').includes('scene-bundle.json'));
  const bundle = await bundleResponse.json();
  assert.equal(bundle.sceneId, SCENE_ID);
  assert.ok(bundle.scene && bundle.tilemap && bundle.physics && bundle.script);

  // 7. 发布后只读
  const publish = await post('/api/editor/publish', { sceneId: SCENE_ID, published: true });
  assert.equal(publish.status, 200);
  assert.equal(publish.json.capabilities.canEdit, false);
  const blocked = await post('/api/editor/save', saveBody(created));
  assert.equal(blocked.status, 403);
  assert.ok(blocked.json.error.includes('只读'));

  // 8. 发布后的场景仍可被玩家 API 读取
  const playerResponse = await fetch(`${BASE}/api/scene?scene=${SCENE_ID}`);
  assert.equal(playerResponse.status, 200);
  const player = await playerResponse.json();
  assert.equal(player.id, SCENE_ID);
  assert.equal(player.published, true);
  assert.ok(Array.isArray(player.collisions));
  assert.equal(player.stats.collisionTiles, 2, '物理矩形应贡献两个碰撞格');
  assert.ok(player.stats.collisionRects >= 1);

  console.log('✓ 编辑器 API：读取 / 校验 / 新建 / 保存 / 导出 / 发布只读 / 玩家读取');
}

run()
  .then(async () => {
    await cleanup();
    console.log('\n全部编辑器 API 测试通过');
  })
  .catch(async (err) => {
    console.error('✗ 编辑器 API 测试失败');
    console.error(err && err.stack ? err.stack : err);
    if (serverLog) {
      console.error('--- server log ---');
      console.error(serverLog.slice(-4000));
    }
    await cleanup();
    process.exitCode = 1;
  });
