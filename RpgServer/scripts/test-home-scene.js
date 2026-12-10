#!/usr/bin/env node
'use strict';

/**
 * 小场景「云栖小屋」的数据与感知回归测试。
 *
 * 运行：node scripts/test-home-scene.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PerceptionEngine } = require(
  path.join(__dirname, '..', 'public', 'js', 'perception-engine.js'),
);

const ROOT = path.join(__dirname, '..');
const HOME_DIR = path.join(ROOT, 'public', 'assets', 'home');
const MAZE_FILE = path.join(HOME_DIR, 'maze.json');
const TILEMAP_FILE = path.join(HOME_DIR, 'tilemap', 'tilemap.json');
const AGENTS_DIR = path.join(HOME_DIR, 'agents');

const WIDTH = 14;
const HEIGHT = 13;
const EXPECTED_ROOMS = ['客厅', '厨房', '主卧', '次卧', '卫生间', '走廊'];

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function loadAgents() {
  return fs
    .readdirSync(AGENTS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => loadJson(path.join(AGENTS_DIR, entry.name, 'agent.json')));
}

function testSceneShape() {
  const maze = loadJson(MAZE_FILE);
  assert.deepEqual(maze.size, [HEIGHT, WIDTH]);
  assert.equal(maze.world, '云栖小屋');
  assert.equal(maze.tiles.length, WIDTH * HEIGHT);

  const seen = new Set();
  for (const tile of maze.tiles) {
    const [x, y] = tile.coord;
    assert.ok(x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT, `坐标越界: ${x},${y}`);
    assert.ok(!seen.has(`${x},${y}`), `重复坐标: ${x},${y}`);
    seen.add(`${x},${y}`);
    assert.ok(Array.isArray(tile.layers) && tile.layers.length > 0, `缺少图层: ${x},${y}`);
    assert.equal(tile.address[0], '云栖小屋');
    assert.equal(tile.place, tile.address.join('·'));
    assert.equal(typeof tile.collision, 'boolean');
  }
  assert.equal(seen.size, WIDTH * HEIGHT);

  const rooms = maze.semantic?.stats?.rooms || {};
  for (const room of EXPECTED_ROOMS) {
    assert.ok((rooms[room] || 0) > 0, `缺少房间语义: ${room}`);
  }
  assert.ok(maze.semantic.stats.objects > 30, '物体数量过少');
  assert.ok(maze.semantic.stats.collision_tiles > 60, '碰撞格数量异常');
}

function testNoVoidWalkableCells() {
  const maze = loadJson(MAZE_FILE);
  const byCoord = new Map(maze.tiles.map((tile) => [tile.coord.join(','), tile]));

  // 可行走格必须属于某个房间（address 至少是 [场景, 房间]），
  // 否则就是裁切带进来的室外草地或虚空。
  for (const tile of maze.tiles) {
    if (tile.collision) continue;
    assert.ok(
      tile.address.length > 1,
      `可行走格缺少房间语义: ${tile.coord.join(',')}`,
    );
  }

  // 四周边界只允许“墙”或“房间内的边缘地板”，不允许房间外的可走格。
  const edges = [];
  for (let x = 0; x < WIDTH; x += 1) {
    edges.push([x, 0], [x, HEIGHT - 1]);
  }
  for (let y = 0; y < HEIGHT; y += 1) {
    edges.push([0, y], [WIDTH - 1, y]);
  }
  for (const [x, y] of edges) {
    const tile = byCoord.get(`${x},${y}`);
    assert.ok(tile.collision || tile.address.length > 1, `边界出现虚空可走格: ${x},${y}`);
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

function testAgents() {
  const maze = loadJson(MAZE_FILE);
  const byCoord = new Map(maze.tiles.map((tile) => [tile.coord.join(','), tile]));
  const agents = loadAgents();
  assert.equal(agents.length, 2, '小屋应当只有两位居民');

  const names = agents.map((agent) => agent.name).sort();
  assert.deepEqual(names, ['江屿', '林晚'].sort());

  for (const agent of agents) {
    const [x, y] = agent.coord;
    const tile = byCoord.get(`${x},${y}`);
    assert.ok(tile, `${agent.name} 的坐标越界: ${x},${y}`);
    assert.equal(tile.collision, false, `${agent.name} 出生在碰撞格里`);
    assert.ok(agent.currently && agent.currently.length > 10, `${agent.name} 缺少当前活动`);
    assert.ok(agent.scratch?.learned, `${agent.name} 缺少人设`);
  }
}

function testPerception() {
  const maze = loadJson(MAZE_FILE);
  const engine = new PerceptionEngine(maze, { radius: 7 });
  assert.equal(engine.cells.size, WIDTH * HEIGHT);

  const living = engine.perceive({ x: 4, y: 6 }, { radius: 7, agentName: '林晚' });
  assert.equal(living.center.terrain, '室内地板');
  assert.match(living.center.place, /客厅/);
  const livingNames = living.key_objects.map((object) => object.name);
  for (const name of ['餐桌', '冰箱', '灶台', '水槽']) {
    assert.ok(livingNames.includes(name), `客厅感知缺少 ${name}`);
  }
  assert.equal(
    livingNames.filter((name) => name === '餐桌').length,
    1,
    '餐桌应按 object_id 合并为一条',
  );
  assert.ok(living.stats.visible_cells > 0);
  assert.ok(living.stats.occluded_cells > 0);
  assert.match(living.text, /云栖小屋·客厅/);

  const secondBedroom = engine.perceive({ x: 9, y: 9 }, { radius: 7, agentName: '江屿' });
  assert.match(secondBedroom.center.place, /次卧/);
  const bedroomNames = secondBedroom.key_objects.map((object) => object.name);
  for (const name of ['床', '书桌', '衣柜']) {
    assert.ok(bedroomNames.includes(name), `次卧感知缺少 ${name}`);
  }

  const withEntity = engine.perceive(
    { x: 4, y: 6 },
    {
      radius: 3,
      agentName: '林晚',
      entities: [{ id: '江屿', name: '江屿', x: 5, y: 6, currently: '正在客厅' }],
    },
  );
  assert.ok(
    withEntity.key_objects.some(
      (object) => object.category === 'entity' && object.name === '江屿',
    ),
    '客厅内的另一位 Agent 应进入感知',
  );

  const wall = maze.tiles.find((tile) => tile.name === '墙壁' && tile.blocks_perception);
  assert.ok(wall, '小屋应存在挡视线的墙壁');
  const inspect = engine.inspectCell(wall.coord[0], wall.coord[1]);
  assert.equal(inspect.tagged, true);
  assert.equal(inspect.category, 'structure');
}

function run() {
  const tests = [
    ['scene shape', testSceneShape],
    ['no void walkable cells', testNoVoidWalkableCells],
    ['tilemap', testTilemap],
    ['agents', testAgents],
    ['perception', testPerception],
  ];
  let failed = 0;
  for (const [name, test] of tests) {
    try {
      test();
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
