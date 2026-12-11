#!/usr/bin/env node
'use strict';

/**
 * SceneTriggerEngine 的 hydration / runtime state / 触发器绑定测试。
 *
 * 运行：node scripts/test-scene-engine.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  SceneTriggerEngine,
  validateScene,
} = require(path.join(__dirname, '..', 'public', 'js', 'scene-engine.js'));

const ROOT = path.join(__dirname, '..');
const HOME_DIR = path.join(ROOT, 'public', 'assets', 'home');

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function fixture() {
  return {
    scene: loadJson(path.join(HOME_DIR, 'scene.json')),
    schema: loadJson(path.join(ROOT, 'public', 'schemas', 'default_attrs_v1.json')),
    interactions: pathToFileURL(path.join(HOME_DIR, 'interactions.mjs')).href,
  };
}

function registry() {
  const agents = new Map([
    ['林晚', { id: '林晚', name: '林晚', coord: [4, 6], facing: 'east' }],
    ['江屿', { id: '江屿', name: '江屿', coord: [9, 9], facing: 'south' }],
  ]);
  return {
    getAgent(id) {
      return agents.get(id) || null;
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

async function testLoadAndBind() {
  const { scene, schema, interactions } = fixture();
  const engine = new SceneTriggerEngine({
    attributeSchema: schema,
    agentRegistry: registry(),
  });
  await engine.loadScene(scene, interactions);
  assert.equal(engine.scriptHandlers.size, 11);
  assert.equal(engine.seq, 1);
  assert.equal(engine.world.cells.length, 13);
  assert.equal(engine.world.cells[0].length, 14);
}

async function testTriggerAndRuntimeState() {
  const { scene, schema, interactions } = fixture();
  const events = [];
  const engine = new SceneTriggerEngine({
    attributeSchema: schema,
    agentRegistry: registry(),
    onEvent: (name, payload) => events.push({ name, payload }),
  });
  await engine.loadScene(scene, interactions);

  const table = engine.world.getTilesAt(2, 3).find((tile) => tile.name === '餐桌');
  assert.ok(table);
  assert.deepEqual(table.attributes.trg, ['trg0']);
  assert.deepEqual(table.affordances, ['mark']);

  const seqBefore = engine.seq;
  const result = await engine.invokeTrigger('trg0', table.id, '林晚', { action: 'sit' });
  assert.equal(result.ok, true);
  assert.ok(engine.seq > seqBefore);
  assert.equal(engine.world.getTileById(table.id).state, 'seated');
  assert.ok(events.some((event) => event.name === 'state_changed'));
  assert.ok(events.some((event) => event.name === 'feedback'));

  const context = engine.createContext(
    engine.world.getTileById(table.id),
    registry().getAgent('林晚'),
  );
  assert.equal(context.world.setTileAttr(table.id, 'cln', true), true);
  assert.equal(engine.world.getTileById(table.id).attributes.cln, true);
  assert.equal(context.world.setTileNote(table.id, '测试备注'), true);
  assert.ok(engine.world.getTileById(table.id).notes.includes('测试备注'));
}

async function testMoveTile() {
  const { scene, schema, interactions } = fixture();
  const engine = new SceneTriggerEngine({
    attributeSchema: schema,
    agentRegistry: registry(),
  });
  await engine.loadScene(scene, interactions);

  const furniture = engine.world.getTilesAt(1, 0).find((tile) => tile.name === '家具');
  assert.ok(furniture);
  const from = { ...furniture.pos };
  const context = engine.createContext(furniture, registry().getAgent('林晚'));
  const ok = context.world.moveTile(furniture.id, 1, 5);
  assert.equal(ok, true);
  const moved = engine.world.getTileById(furniture.id);
  assert.deepEqual(moved.pos, { x: 1, y: 5 });
  assert.ok(!engine.world.cells[from.y][from.x].includes(furniture.id));
  assert.ok(engine.world.cells[5][1].includes(furniture.id));
  assert.ok(engine.world.getCell(1, 5).instances.some((tile) => tile.id === furniture.id));
}

async function testMissingTriggerFunction() {
  const { scene, schema, interactions } = fixture();
  const broken = structuredClone(scene);
  broken.triggers.trg99 = 'not_a_function';
  const engine = new SceneTriggerEngine({
    attributeSchema: schema,
    agentRegistry: registry(),
  });
  await assert.rejects(
    () => engine.loadScene(broken, interactions),
    /not_a_function/,
  );
}

function testValidationRejectsBadGrid() {
  const { scene, schema } = fixture();
  const broken = structuredClone(scene);
  broken.grid.g0.idx.x = [0, 999];
  assert.throws(() => validateScene(broken, schema), /slice idx/);
}

async function run() {
  const tests = [
    ['load + bind', testLoadAndBind],
    ['trigger + runtime state', testTriggerAndRuntimeState],
    ['move tile', testMoveTile],
    ['missing trigger function', testMissingTriggerFunction],
    ['validation rejects bad grid', testValidationRejectsBadGrid],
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
