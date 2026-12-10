#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  PerceptionEngine,
  scanVisibleLayers,
  levelForDistance,
  bearingOf,
} = require(path.join(__dirname, '..', 'public', 'js', 'perception-engine.js'));

// village 场景当前未注册，但保留其 maze 作为感知引擎的“真实大图”回归素材。
const MAZE_FILE = path.join(
  __dirname,
  '..',
  'public',
  'assets',
  'village',
  'maze.json',
);

function layer(overrides) {
  return {
    tile_id: 'test:layer',
    object_id: 'test:object',
    name: '测试图层',
    category: 'prop',
    opacity: 'transparent',
    blocks_perception: false,
    is_key: false,
    is_environment: false,
    affordances: [],
    semantic_note: '',
    source_layer: 'test',
    render_depth: 0,
    ...overrides,
  };
}

function makeMap(width, height, cells) {
  const tiles = [];
  for (const [x, y, layers] of cells) {
    tiles.push({ coord: [x, y], layers });
  }
  return { size: [height, width], tiles };
}

function testHelpers() {
  assert.equal(levelForDistance(0), 'L0');
  assert.equal(levelForDistance(1), 'L1');
  assert.equal(levelForDistance(3), 'L3');
  assert.equal(levelForDistance(7), 'L4');
  assert.equal(bearingOf(0, -1), '北');
  assert.equal(bearingOf(1, -1), '东北');
  assert.equal(bearingOf(1, 1), '东南');
  assert.equal(bearingOf(-1, 1), '西南');
  assert.equal(bearingOf(0, 0), '脚下');
}

function testLayerScan() {
  const cell = {
    layers: [
      layer({ name: '地板', category: 'terrain', opacity: 'transparent' }),
      layer({ name: '墙', category: 'structure', opacity: 'opaque' }),
    ],
  };
  const visible = scanVisibleLayers(cell);
  assert.deepEqual(
    visible.map((item) => item.name),
    ['墙'],
    'opaque 层应阻断更下层',
  );

  const transparentWall = {
    layers: [
      layer({ name: '地板', category: 'terrain', opacity: 'transparent' }),
      layer({ name: '门洞', category: 'structure', opacity: 'transparent' }),
    ],
  };
  assert.deepEqual(
    scanVisibleLayers(transparentWall).map((item) => item.name),
    ['地板', '门洞'],
    'transparent 层应继续向下读取',
  );
}

function testOcclusion() {
  const floor = layer({ name: '地板', category: 'terrain', object_id: 'terrain' });
  const wall = layer({
    name: '墙',
    object_id: 'wall',
    category: 'structure',
    opacity: 'opaque',
    blocks_perception: true,
  });
  const cells = [];
  for (let y = 0; y < 5; y += 1) {
    for (let x = 0; x < 5; x += 1) {
      cells.push([x, y, [floor]]);
    }
  }
  const wallIndex = cells.findIndex(([x, y]) => x === 2 && y === 0);
  cells[wallIndex][2] = [floor, wall];

  const engine = new PerceptionEngine(makeMap(5, 5, cells));
  assert.equal(engine.trace(0, 0, 2, 0).visible, true, '墙本体应可见');
  assert.equal(engine.trace(0, 0, 4, 0).visible, false, '墙后的格子应被遮挡');
  assert.deepEqual(engine.trace(0, 0, 4, 0).blocked_by, { x: 2, y: 0 });

  const perception = engine.perceive({ x: 0, y: 0 }, { radius: 4 });
  assert.equal(perception.cells.find((cell) => cell.x === 4 && cell.y === 0).visible, false);
  assert.ok(perception.key_objects.length === 0);
  assert.ok(perception.structure_objects.some((object) => object.name === '墙'));
}

function testCornerOcclusion() {
  const floor = layer({ name: '地板', category: 'terrain', object_id: 'terrain' });
  const wall = layer({
    name: '墙',
    object_id: 'wall',
    category: 'structure',
    opacity: 'opaque',
    blocks_perception: true,
  });
  const cells = [];
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) cells.push([x, y, [floor]]);
  }
  cells.find(([x, y]) => x === 1 && y === 0)[2] = [floor, wall];
  cells.find(([x, y]) => x === 0 && y === 1)[2] = [floor, wall];
  const engine = new PerceptionEngine(makeMap(4, 4, cells));
  const trace = engine.trace(0, 0, 1, 1);
  assert.equal(trace.visible, false, '对角两翼都是墙时应挡住视线');
  assert.equal(trace.corner_blocked, true);
}

function testDepthAwareUnderfoot() {
  const floor = layer({
    name: '地板',
    category: 'terrain',
    object_id: 'terrain',
  });
  const canopy = layer({
    name: '树冠',
    object_id: 'tree',
    opacity: 'transparent',
    is_environment: true,
    render_depth: 2,
  });
  const engine = new PerceptionEngine(makeMap(3, 3, [[1, 1, [floor, canopy]]]));
  const perception = engine.perceive({ x: 1, y: 1 }, { radius: 2 });
  assert.equal(perception.center.terrain, '地板');
  assert.deepEqual(
    perception.center.underfoot,
    [],
    '高于角色深度的图层不应出现在脚下',
  );
  assert.deepEqual(
    perception.center.overhead.map((item) => item.name),
    ['树冠'],
  );
  assert.ok(
    !perception.environment_objects.some((object) => object.name === '树冠'),
    '头顶图层不应被当作脚下环境物',
  );
}

function testDedupeAndSampling() {
  const floor = layer({ name: '地板', category: 'terrain', object_id: 'terrain' });
  const bedA = layer({
    name: '床',
    object_id: 'bed_1',
    category: 'interactive',
    opacity: 'opaque',
    is_key: true,
    affordances: ['inspect', 'rest'],
  });
  const bedB = { ...bedA };
  const envLayers = [];
  for (let i = 0; i < 6; i += 1) {
    envLayers.push(
      layer({
        name: `装饰${i}`,
        object_id: `env_${i}`,
        opacity: 'opaque',
        is_environment: true,
      }),
    );
  }

  const cells = [
    [2, 2, [floor, bedA]],
    [3, 2, [floor, bedB]],
  ];
  for (let i = 0; i < envLayers.length; i += 1) {
    cells.push([2 + (i % 3), 3 + Math.floor(i / 3), [floor, envLayers[i]]]);
  }
  const engine = new PerceptionEngine(makeMap(6, 6, cells), {
    environmentCap: 3,
  });
  const perception = engine.perceive({ x: 2, y: 2 }, { radius: 4 });
  const beds = perception.key_objects.filter((object) => object.name === '床');
  assert.equal(beds.length, 1, '同 object_id 的多格物体应合并');
  assert.equal(beds[0].cell_count, 2);
  assert.equal(perception.environment_objects.length, 3);
  assert.equal(perception.background.total, 6);
  assert.equal(perception.background.omitted, 3);
}

function testEntities() {
  const floor = layer({ name: '地板', category: 'terrain', object_id: 'terrain' });
  const wall = layer({
    name: '墙',
    object_id: 'wall',
    category: 'structure',
    opacity: 'opaque',
    blocks_perception: true,
  });
  const cells = [];
  for (let y = 0; y < 7; y += 1) {
    for (let x = 0; x < 7; x += 1) cells.push([x, y, [floor]]);
  }
  cells.find(([x, y]) => x === 3 && y === 1)[2] = [floor, wall];
  const engine = new PerceptionEngine(makeMap(7, 7, cells));

  const visible = engine.perceive(
    { x: 1, y: 1 },
    {
      radius: 5,
      entities: [
        { id: 'a', name: '可见者', x: 1, y: 2 },
        { id: 'b', name: '墙后者', x: 5, y: 1 },
      ],
    },
  );
  assert.ok(
    visible.key_objects.some((object) => object.name === '可见者'),
    '视线内的 Agent 应进入感知',
  );
  assert.ok(
    !visible.key_objects.some((object) => object.name === '墙后者'),
    '墙后的 Agent 不应进入感知',
  );
}

function testRealMap() {
  const maze = JSON.parse(fs.readFileSync(MAZE_FILE, 'utf8'));
  const engine = new PerceptionEngine(maze);
  assert.ok(engine.cells.size >= 4000);

  const bedroom = engine.perceive({ x: 53, y: 15 }, { radius: 7 });
  assert.equal(bedroom.center.terrain, '室内地板');
  assert.ok(bedroom.key_objects.some((object) => object.name === '床'));
  const bed = bedroom.key_objects.find((object) => object.name === '床');
  assert.equal(bed.cell_count, 2, '现实地图中的床也应合并为 1 个物体');
  assert.ok(bedroom.stats.visible_cells > 0);
  assert.ok(bedroom.stats.occluded_cells > 0);
  assert.ok(bedroom.environment_objects.length <= 3);
  assert.match(bedroom.text, /关键感知/);

  const wallCell = maze.tiles.find(
    (tile) => tile.name === '墙壁' && tile.blocks_perception,
  );
  assert.ok(wallCell, '现实地图应存在墙体格');
  const [wx, wy] = wallCell.coord;
  const inspect = engine.inspectCell(wx, wy);
  assert.equal(inspect.category, 'structure');
  assert.ok(inspect.layers.length > 0);

  const john = engine.perceive(
    { x: 90, y: 74 },
    {
      radius: 7,
      entities: [
        {
          id: '约翰',
          name: '约翰',
          x: 91,
          y: 74,
          currently: '正在卧室里',
        },
      ],
    },
  );
  assert.ok(
    john.key_objects.some(
      (object) => object.category === 'entity' && object.name === '约翰',
    ),
  );

  // 台球桌的视觉格与 L 形交互区是斜向贴边的，应合并成同一个 object_id。
  const poolTable = engine.perceive({ x: 119, y: 51 }, { radius: 7 });
  const poolTables = poolTable.key_objects.filter(
    (object) => object.name === '台球桌',
  );
  assert.equal(poolTables.length, 1, '台球桌的视觉层与交互区应合并为 1 个物体');
  // 中心格本身被 Foreground 台球桌盖住，按深度规则不计入脚下，因此可见格为 5。
  assert.ok(poolTables[0].cell_count >= 5, '台球桌应覆盖周围可见交互格');
  assert.ok(
    poolTable.center.overhead.some((item) => item.name === '台球桌'),
    '台球桌的 Foreground 视觉层应标记为头顶/前景',
  );
  assert.equal(poolTable.center.terrain, '室内地板');
}

function run() {
  const tests = [
    ['helpers', testHelpers],
    ['layer scan', testLayerScan],
    ['occlusion', testOcclusion],
    ['corner occlusion', testCornerOcclusion],
    ['depth-aware underfoot', testDepthAwareUnderfoot],
    ['dedupe + sampling', testDedupeAndSampling],
    ['entities', testEntities],
    ['real map', testRealMap],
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
