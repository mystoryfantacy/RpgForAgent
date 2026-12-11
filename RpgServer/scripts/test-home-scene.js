#!/usr/bin/env node
'use strict';

/**
 * 云栖小屋 compact scene 的数据、hydration 与触发脚本回归测试。
 *
 * 运行：node scripts/test-home-scene.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  SceneTriggerEngine,
  hydrateScene,
  validateScene,
} = require(path.join(__dirname, '..', 'public', 'js', 'scene-engine.js'));

const ROOT = path.join(__dirname, '..');
const HOME_DIR = path.join(ROOT, 'public', 'assets', 'home');
const SCENE_FILE = path.join(HOME_DIR, 'scene.json');
const SCHEMA_FILE = path.join(ROOT, 'public', 'schemas', 'default_attrs_v1.json');
const PERCEPTION_CONFIG_FILE = path.join(
  ROOT,
  'public',
  'schemas',
  'perception_config.json',
);
const TILEMAP_FILE = path.join(HOME_DIR, 'tilemap', 'tilemap.json');
const INTERACTIONS_FILE = path.join(HOME_DIR, 'interactions.mjs');
const AGENTS_DIR = path.join(HOME_DIR, 'agents');

const WIDTH = 14;
const HEIGHT = 13;
const ROOMS = ['客厅', '厨房', '主卧', '次卧', '卫生间', '走廊'];

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function loadAgents() {
  return fs
    .readdirSync(AGENTS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => loadJson(path.join(AGENTS_DIR, entry.name, 'agent.json')));
}

function loadFixture() {
  return {
    scene: loadJson(SCENE_FILE),
    schema: loadJson(SCHEMA_FILE),
    perceptionConfig: loadJson(PERCEPTION_CONFIG_FILE),
  };
}

function testSceneShape() {
  const { scene, schema } = loadFixture();
  const validation = validateScene(scene, schema);
  assert.equal(validation.stats.width, WIDTH);
  assert.equal(validation.stats.height, HEIGHT);
  assert.ok(validation.stats.objects >= 15, 'object 原型数量过少');
  assert.ok(validation.stats.tiles >= 30, 'tile 变体数量过少');
  assert.ok(validation.stats.gridLayers >= 10, 'grid 层数量过少');
  assert.equal(validation.stats.collisionCells, 83, '碰撞格必须保持旧场景的 83 格');
  assert.ok(validation.stats.markCells >= 6, '每个房间至少应有一个 mark 格');

  assert.equal(scene.scene_id, 'home_01');
  assert.equal(scene.version, '0.1.0');
  assert.equal(scene.attribute_schema, 'default_attrs_v1');
  assert.equal(scene.grid_meta.w, WIDTH);
  assert.equal(scene.grid_meta.h, HEIGHT);
  assert.equal(Object.keys(scene.space).length, 7);

  for (const key of Object.keys(scene.objects)) {
    assert.match(key, /^obj\d+$/, `object id 不够紧凑: ${key}`);
  }
  for (const key of Object.keys(scene.tiles)) {
    assert.match(key, /^tl\d+$/, `tile id 不够紧凑: ${key}`);
  }
  for (const key of Object.keys(scene.space)) {
    assert.match(key, /^zone\d+$/, `zone id 不够紧凑: ${key}`);
  }
  for (const key of Object.keys(scene.grid)) {
    assert.match(key, /^g\d+$/, `grid layer id 不够紧凑: ${key}`);
  }
  for (const key of Object.keys(scene.triggers)) {
    assert.match(key, /^trg\d+$/, `trigger id 不够紧凑: ${key}`);
  }

  const raw = fs.readFileSync(SCENE_FILE, 'utf8');
  assert.ok(Buffer.byteLength(raw) < 30 * 1024, 'scene.json 体积应小于 30KB');
  for (const legacyField of [
    'opacity',
    'blocks_perception',
    'semantic_note',
    'is_environment',
    'is_key',
    'object_id',
    'render_depth',
  ]) {
    assert.ok(!raw.includes(`"${legacyField}"`), `scene.json 仍残留旧字段 ${legacyField}`);
  }

  const layerTypes = new Set(Object.values(scene.grid).map((layer) => layer.type));
  assert.ok(layerTypes.has('slice'), '整块地面应使用 slice');
  assert.ok(layerTypes.has('map'), '墙/家具应使用 map');
}

function testHydration() {
  const { scene, schema } = loadFixture();
  const world = hydrateScene(scene, schema);
  assert.equal(world.width, WIDTH);
  assert.equal(world.height, HEIGHT);
  assert.equal(world.instances.size, 256);
  assert.equal(world.cells.flat().filter((cell) => cell.length > 0).length, WIDTH * HEIGHT);

  const origin = world.getCell(4, 6);
  assert.equal(origin.area, 'zone1');
  assert.deepEqual(origin.area_path, ['云栖小屋', '客厅']);
  assert.ok(origin.instances.some((tile) => tile.name === '客厅'));
  assert.ok(origin.instances.some((tile) => tile.name === '室内地板'));

  let collisionCells = 0;
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const cell = world.getCell(x, y);
      if (cell.instances.some((tile) => Boolean(tile.attributes.cln))) collisionCells += 1;
    }
  }
  assert.equal(collisionCells, 83);

  const living = world.getTilesAt(4, 6);
  assert.ok(living.some((tile) => tile.affordances.includes('mark')));
  assert.ok(
    living.every((tile) => Object.prototype.hasOwnProperty.call(tile.attributes, 'plv')),
    'hydration 后每个 tile 都应有默认属性',
  );
}

function testAgents() {
  const { scene, schema } = loadFixture();
  const world = hydrateScene(scene, schema);
  const agents = loadAgents();
  assert.equal(agents.length, 2, '小屋应当只有两位居民');
  assert.deepEqual(agents.map((agent) => agent.name).sort(), ['江屿', '林晚'].sort());

  for (const agent of agents) {
    const [x, y] = agent.coord;
    const cell = world.getCell(x, y);
    assert.ok(cell.instances.length > 0, `${agent.name} 的坐标没有语义`);
    assert.ok(
      cell.instances.every((tile) => !tile.attributes.cln),
      `${agent.name} 出生在碰撞格里`,
    );
    assert.ok(['north', 'east', 'south', 'west'].includes(agent.facing));
    assert.ok(agent.currently && agent.currently.length > 10, `${agent.name} 缺少当前活动`);
    assert.ok(agent.scratch?.learned, `${agent.name} 缺少人设`);
  }
}

function testTilemap() {
  const tilemap = loadJson(TILEMAP_FILE);
  assert.equal(tilemap.width, WIDTH);
  assert.equal(tilemap.height, HEIGHT);
  assert.equal(tilemap.tilewidth, 32);
  assert.equal(tilemap.tileheight, 32);

  const layers = new Map(tilemap.layers.map((layer) => [layer.name, layer]));
  for (const name of ['Interior Ground', 'Wall', 'Interior Furniture L1', 'Foreground L1']) {
    assert.ok(layers.has(name), `缺少图层: ${name}`);
  }
  for (const layer of tilemap.layers) {
    assert.equal(layer.data.length, WIDTH * HEIGHT, `图层尺寸错误: ${layer.name}`);
  }
  const expectedTilesets = [
    'CuteRPG_Field_B',
    'CuteRPG_Field_C',
    'Room_Builder_32x32',
    'interiors_pt1',
    'interiors_pt2',
    'interiors_pt5',
  ];
  assert.deepEqual(
    tilemap.tilesets.map((tileset) => tileset.name).sort(),
    expectedTilesets.sort(),
  );
}

async function testTriggers() {
  const { scene, schema } = loadFixture();
  const agents = loadAgents();
  const registry = {
    agents: new Map(agents.map((agent) => [agent.name, { ...agent, id: agent.name }])),
    getAgent(id) {
      return this.agents.get(id) || null;
    },
    getAllAgents() {
      return [...this.agents.values()];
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
  const events = [];
  const engine = new SceneTriggerEngine({
    attributeSchema: schema,
    agentRegistry: registry,
    onEvent: (name, payload) => events.push({ name, payload }),
  });
  await engine.loadScene(scene, pathToFileURL(INTERACTIONS_FILE).href);
  assert.equal(engine.scriptHandlers.size, 11);

  const table = engine.world.getTilesAt(2, 3).find((tile) => tile.name === '餐桌');
  assert.ok(table, '餐桌应存在');
  assert.deepEqual(table.attributes.trg, ['trg0']);
  assert.deepEqual(table.affordances, ['mark']);

  const before = engine.seq;
  const result = await engine.invokeTrigger('trg0', table.id, '林晚', { action: 'sit' });
  assert.equal(result.ok, true);
  assert.ok(engine.seq > before, '触发后 seq 应推进');
  assert.equal(engine.world.getTileById(table.id).state, 'seated');
  assert.ok(events.some((event) => event.name === 'feedback'));
}

async function run() {
  const tests = [
    ['scene shape', testSceneShape],
    ['hydration', testHydration],
    ['agents', testAgents],
    ['tilemap', testTilemap],
    ['triggers', testTriggers],
  ];
  let failed = 0;
  for (const [name, test] of tests) {
    try {
      await test();
      console.log(`✓ ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`✗ ${name}`);
      console.error(err && err.stack ? err.stack : err);
    }
  }
  if (failed > 0) {
    console.error(`\n${failed} 项测试失败`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n全部 ${tests.length} 项测试通过`);
}

run();
