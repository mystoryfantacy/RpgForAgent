#!/usr/bin/env node
'use strict';

/**
 * 新感知引擎（plv / blk / space / PerceptionSnapshot）回归测试。
 *
 * 运行：node scripts/test-perception.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { hydrateScene } = require(path.join(
  __dirname,
  '..',
  'public',
  'js',
  'scene-engine.js',
));
const {
  PerceptionEngine,
  maxDistanceFor,
  relativeOf,
} = require(path.join(__dirname, '..', 'public', 'js', 'perception-engine.js'));

const ROOT = path.join(__dirname, '..');
const HOME_DIR = path.join(ROOT, 'public', 'assets', 'home');

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function fixture() {
  const scene = loadJson(path.join(HOME_DIR, 'scene.json'));
  const schema = loadJson(path.join(ROOT, 'public', 'schemas', 'default_attrs_v1.json'));
  const config = loadJson(
    path.join(ROOT, 'public', 'schemas', 'perception_config.json'),
  );
  const world = hydrateScene(scene, schema);
  return { scene, schema, config, world, engine: new PerceptionEngine(world, config, { radius: 7 }) };
}

function testHelpers() {
  const { config } = fixture();
  assert.equal(maxDistanceFor(0, config), 1);
  assert.equal(maxDistanceFor(1, config), 1);
  assert.equal(maxDistanceFor(2, config), 2);
  assert.equal(maxDistanceFor(3, config), 5);
  assert.equal(maxDistanceFor(4, config), 10);
  assert.equal(maxDistanceFor('max', config), Infinity);

  const labels = config.orientation.relative_labels;
  assert.equal(relativeOf(0, 0, 'east', labels).label, '脚下');
  assert.equal(relativeOf(1, 0, 'east', labels).label, '前');
  assert.equal(relativeOf(-1, 0, 'east', labels).label, '后');
  assert.equal(relativeOf(0, 1, 'east', labels).label, '右');
  assert.equal(relativeOf(1, -1, 'east', labels).label, '前左');
  assert.equal(relativeOf(1, -1, 'north', labels).label, '前右');
  assert.equal(relativeOf(1, 0, 'east', labels).forward, 1);
}

function testSnapshotShape() {
  const { engine } = fixture();
  const result = engine.perceive(
    { x: 4, y: 6 },
    { facing: 'east', agentId: '林晚', agentName: '林晚', radius: 7 },
  );

  assert.equal(result.seq, 1);
  assert.equal(result.agent_id, '林晚');
  assert.deepEqual(result.origin.pos, { x: 4, y: 6 });
  assert.equal(result.origin.area, 'zone1');
  assert.deepEqual(result.origin.area_path, ['云栖小屋', '客厅']);
  assert.equal(result.origin.facing, 'east');
  assert.ok(Array.isArray(result.visible_tiles));
  assert.ok(Array.isArray(result.landmarks));
  assert.ok(Array.isArray(result.debug_filtered));
  assert.equal(result.key_objects, undefined);
  assert.equal(result.environment_objects, undefined);
  assert.equal(result.structure_objects, undefined);
  assert.equal(result.cells, undefined);

  const tile = result.visible_tiles[0];
  assert.ok(tile.tile_id);
  assert.ok(tile.instance_id);
  assert.ok(tile.obj_id);
  assert.ok(tile.layer);
  assert.ok(tile.pos);
  assert.equal(typeof tile.dist, 'number');
  assert.equal(typeof tile.plv, 'number');
  assert.ok(tile.rel_dir);
  assert.ok(tile.local_vec);
  assert.ok(Array.isArray(tile.affordances));
  assert.equal(typeof tile.is_landmark, 'boolean');
  assert.ok(tile.debug);
  assert.ok(result.stats.visible_cells > 0);
  assert.ok(result.stats.occluded_cells > 0);
}

function testLandmarksAndMarkOnly() {
  const { engine } = fixture();
  const result = engine.perceive(
    { x: 4, y: 6 },
    { facing: 'east', agentId: '林晚', radius: 7 },
  );
  const names = result.landmarks.map((landmark) => landmark.name);
  assert.ok(names.includes('客厅'), '客厅应有可定位标记');
  assert.ok(names.includes('餐桌'), '餐桌应可定位');

  for (const landmark of result.landmarks) {
    assert.match(landmark.target_address, /^home_01:\d+,\d+:tl\d+$/);
  }
  for (const tile of result.visible_tiles) {
    assert.ok(
      tile.affordances.every((affordance) => affordance === 'mark'),
      'home 的 affordances 目前只允许 mark',
    );
  }
  assert.match(result.text, /可定位/);
}

function testBlocking() {
  const { engine, world } = fixture();
  const config = engine.config;

  // 客厅到卫生间的直线被墙挡住。
  assert.equal(engine.trace(4, 6, 10, 1).visible, false);

  // 目标墙自身可见（target_cell_h_blocks_self=false）。
  assert.equal(engine.trace(8, 1, 9, 1).visible, true);
  assert.equal(engine.inspectCell(9, 1).blocks_h, true);

  // 同格 v：桌子下面的地板被遮挡。
  const tableCell = engine.inspectCell(5, 5);
  const table = tableCell.visible.find((tile) => tile.name === '餐桌');
  assert.ok(table, '桌子本身应可见');
  assert.ok(
    tableCell.hidden.some((item) => item.tile.name === '室内地板'),
    '桌子下面的地板应被 v 遮挡',
  );

  const result = engine.perceive(
    { x: 4, y: 6 },
    { facing: 'east', agentId: '林晚', radius: 7 },
  );
  assert.ok(
    result.debug_filtered.some(
      (entry) =>
        entry.reason === 'blocked_by_v' &&
        entry.tile_id &&
        world.getTileById(entry.blocker_instance_id),
    ),
    '应记录 blocked_by_v',
  );
  assert.ok(
    result.debug_filtered.some((entry) => entry.reason === 'blocked_by_h'),
    '应记录 blocked_by_h',
  );
  assert.ok(
    result.debug_filtered.some((entry) => entry.reason === 'plv_too_far'),
    '应记录 plv 距离过滤',
  );
  assert.equal(config.blocking.target_cell_h_blocks_self, false);
}

function testEntitiesAndFacing() {
  const { engine } = fixture();
  const result = engine.perceive(
    { x: 4, y: 6 },
    {
      facing: 'east',
      agentId: '林晚',
      radius: 7,
      entities: [
        { id: '江屿', name: '江屿', x: 5, y: 6, currently: '正在客厅' },
        { id: '墙后', name: '墙后', x: 10, y: 1, currently: '不可见' },
      ],
    },
  );
  assert.ok(result.entities.some((entity) => entity.name === '江屿'));
  assert.ok(!result.entities.some((entity) => entity.name === '墙后'));
  assert.equal(result.entities.find((entity) => entity.name === '江屿').rel_dir, '前');

  const north = engine.perceive(
    { x: 4, y: 6 },
    { facing: 'north', agentId: '林晚', radius: 1 },
  );
  assert.equal(north.origin.facing, 'north');
}

function testInspectCell() {
  const { engine } = fixture();
  const cell = engine.inspectCell(4, 6);
  assert.equal(cell.area, 'zone1');
  assert.deepEqual(cell.area_path, ['云栖小屋', '客厅']);
  assert.ok(cell.instances.length >= 2);
  assert.ok(cell.visible.some((tile) => tile.name === '室内地板'));
  assert.equal(cell.blocks_h, false);
}

function run() {
  const tests = [
    ['helpers', testHelpers],
    ['snapshot shape', testSnapshotShape],
    ['landmarks + mark only', testLandmarksAndMarkOnly],
    ['blocking', testBlocking],
    ['entities + facing', testEntitiesAndFacing],
    ['inspect cell', testInspectCell],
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
