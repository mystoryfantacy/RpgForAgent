#!/usr/bin/env node
'use strict';

/**
 * SceneDocument / 编辑器数据模型测试。
 * 不依赖浏览器和 Phaser。
 *
 * 运行：node scripts/test-editor-model.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SceneModel = require(path.join(__dirname, '..', 'public', 'js', 'scene-model.js'));
const { validateScene, hydrateScene } = require(path.join(__dirname, '..', 'public', 'js', 'scene-engine.js'));
const { visibleStack } = require(path.join(__dirname, '..', 'public', 'js', 'perception-engine.js'));

const ROOT = path.join(__dirname, '..');
const HOME = path.join(ROOT, 'public', 'assets', 'home');

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function homeProject() {
  return SceneModel.normalizeProject({
    config: loadJson(path.join(ROOT, 'scenes', 'home.json')),
    scene: loadJson(path.join(HOME, 'scene.json')),
    tilemap: loadJson(path.join(HOME, 'tilemap', 'tilemap.json')),
    physics: null,
    script: fs.readFileSync(path.join(HOME, 'interactions.mjs'), 'utf8'),
    schema: loadJson(path.join(ROOT, 'public', 'schemas', 'default_attrs_v1.json')),
    perceptionConfig: loadJson(path.join(ROOT, 'public', 'schemas', 'perception_config.json')),
    agents: [
      { id: '林晚', name: '林晚', coord: [4, 6], facing: 'east' },
      { id: '江屿', name: '江屿', coord: [9, 9], facing: 'south' },
    ],
  });
}

function emptyProject() {
  return SceneModel.createEmptyProject({ id: 'unit', name: '单元测试场景', width: 10, height: 8 });
}

function testHomeNormalization() {
  const doc = new SceneModel.SceneDocument(homeProject());
  assert.equal(doc.width, 14);
  assert.equal(doc.height, 13);
  assert.equal(doc.semanticLayers.length, 2);
  assert.equal(doc.semanticLayers[0].mode, 'slice');
  assert.equal(doc.semanticLayers[1].mode, 'map');
  const stack = doc.getCellStack(2, 3);
  assert.equal(stack.length, 2);
  assert.equal(stack[0].tileId, 'tl0');
  assert.equal(stack[1].name, '餐桌');
  assert.equal(doc.getCellStackTopDown(2, 3)[0].tileId, 'tl18');
  assert.equal(doc.scene.interaction_meta.trg0.label, '餐桌');
  assert.deepEqual(
    doc.scene.interaction_meta.trg0.actions.map((action) => action.action),
    ['sit', 'inspect'],
  );
  assert.equal(doc.tileInfo(1).tileset.name, 'CuteRPG_Field_B');
  // Tiled/Phaser 会把 tilesets[].source 当作外部 tileset；嵌入图集不能带这个字段。
  assert.ok(doc.toTilemapJson().tilesets.every((tileset) => !('source' in tileset)));
  const validation = doc.validate({ validateScene });
  assert.equal(validation.errors.length, 0);
}

function testVisualEditing() {
  const doc = new SceneModel.SceneDocument(homeProject());
  const layer = doc.visualLayers[0];
  doc.setVisualTile(layer.id, 0, 0, 1);
  assert.equal(doc.getVisualTile(layer.id, 0, 0), 1);
  const changed = doc.fillVisualRect(layer.id, 1, 1, 3, 2, 1);
  assert.equal(changed, 6);
  const flood = doc.floodFillVisual(doc.visualLayers[1].id, 0, 0, 0, 2);
  assert.ok(flood >= 0);
  assert.equal(doc.toTilemapJson().width, 14);
  assert.equal(doc.toTilemapJson().layers[0].data.length, 14 * 13);
}

function testSemanticLayerEditing() {
  const doc = new SceneModel.SceneDocument(emptyProject());
  const layer = doc.semanticLayers[1];
  const tile = doc.addTile({ obj_id: 'obj0', area: 'zone0' });
  const result = doc.paintSemanticTile(2, 2, tile, layer.id);
  assert.equal(result.ok, true);
  assert.equal(doc.layerStackAt(layer.id, 2, 2).length, 1);
  assert.equal(doc.hasOverride(layer.id, 2, 2), true);
  doc.paintSemanticTile(2, 2, tile, layer.id);
  assert.equal(doc.layerStackAt(layer.id, 2, 2).length, 2);
  doc.reorderSemanticTile(layer.id, 2, 2, 0, 1);
  doc.removeSemanticTile(layer.id, 2, 2, 0);
  assert.equal(doc.layerStackAt(layer.id, 2, 2).length, 1);

  const top = doc.addSemanticLayer({ name: '顶层', mode: 'map' });
  assert.equal(top.order, doc.semanticLayers.length - 1);
  assert.ok(doc.moveSemanticLayer(top.id, -1));
  assert.equal(doc.getSemanticLayer(top.id).order, doc.semanticLayers.length - 2);
  doc.deleteSemanticLayer(top.id);
  assert.equal(doc.getSemanticLayer(top.id), null);
}

function testCollisionRules() {
  const project = emptyProject();
  const doc = new SceneModel.SceneDocument(project);
  // 空项目自带 solid / furniture / trigger 三个物理层；让 solid 与 furniture 互相碰撞。
  doc.updatePhysicsLayer('solid', { collides_with: ['solid', 'furniture'] });
  doc.updatePhysicsLayer('furniture', { collides_with: ['solid', 'furniture'] });
  doc.updatePhysicsLayer('trigger', { collides_with: [] });

  const wallObj = doc.addObject({ name: '墙', attributes: { cln: true, col: 'solid' } });
  const wallTile = doc.addTile({ obj_id: wallObj, area: 'zone0', attributes: { cln: true } });
  const chairObj = doc.addObject({ name: '椅子', attributes: { cln: true, col: 'furniture' } });
  const chairTile = doc.addTile({ obj_id: chairObj, area: 'zone0', attributes: { cln: true } });

  const ok = doc.paintSemanticTile(2, 2, wallTile, doc.semanticLayers[1].id);
  assert.equal(ok.ok, true);
  const overlap = doc.paintSemanticTile(2, 2, chairTile, doc.semanticLayers[1].id);
  assert.equal(overlap.ok, false);
  assert.ok(overlap.reasons[0].message.includes('碰撞'));

  // 物理矩形覆盖 (4,4)..(5,5)，solid 与 furniture 碰撞。
  const shape = doc.addShape({ layer: 'solid', type: 'rect', x: 4, y: 4, w: 1, h: 1 });
  assert.equal(doc.physicsShapeCells(shape).has('4,4'), true);
  const blocked = doc.wouldTileCollide(4, 4, wallTile);
  assert.equal(blocked.blocked, true);
  const chairAtShape = doc.wouldTileCollide(4, 4, chairTile);
  assert.equal(chairAtShape.blocked, true);

  // 不与 solid 碰撞的 ghost 层可以重叠。
  doc.addPhysicsLayer({ id: 'ghost', name: '幽灵', collides_with: ['ghost'] });
  const ghostObj = doc.addObject({ name: '幽灵', attributes: { cln: true, col: 'ghost' } });
  const ghostTile = doc.addTile({ obj_id: ghostObj, area: 'zone0', attributes: { cln: true } });
  assert.equal(doc.wouldTileCollide(4, 4, ghostTile).blocked, false);

  // 形状与形状的碰撞矩阵。
  const overlapping = doc.wouldShapeCollide({ id: 'new', layer: 'solid', type: 'rect', x: 4, y: 4, w: 2, h: 2 });
  assert.equal(overlapping.blocked, true);
  const ghostShape = doc.wouldShapeCollide({ id: 'new', layer: 'ghost', type: 'rect', x: 4, y: 4, w: 2, h: 2 });
  assert.equal(ghostShape.blocked, false);
  // 移动已有形状时，与自己原来的格子重叠不算冲突。
  const moved = doc.wouldShapeCollide(
    { id: 'ps0', layer: 'solid', type: 'rect', x: 4, y: 4, w: 1, h: 1 },
    { ignoreShapeId: 'ps0' },
  );
  assert.equal(moved.blocked, false);
}

function testShapeTypes() {
  const doc = new SceneModel.SceneDocument(emptyProject());
  const rect = doc.addShape({ layer: 'solid', type: 'rect', x: 1.5, y: 2, w: 2, h: 1 });
  assert.equal(doc.physicsShapeCells(rect).size, 3);
  const circle = doc.addShape({ layer: 'solid', type: 'circle', x: 5.5, y: 5.5, radius: 0.6 });
  assert.ok(doc.physicsShapeCells(circle).size >= 1);
  const polygon = doc.addShape({
    layer: 'solid',
    type: 'polygon',
    points: [[7, 1], [9, 1], [9, 3], [7, 3]],
  });
  const cells = doc.physicsShapeCells(polygon);
  assert.equal(cells.has('7,1'), true);
  assert.equal(cells.has('8,2'), true);
  assert.equal(cells.has('9,1'), false); // 右边界不包含在 x=9 格内
}

function testSpaceAndTileset() {
  const doc = new SceneModel.SceneDocument(emptyProject());
  const room = doc.addSpace('书房', 'zone0');
  assert.equal(doc.scene.space[room][0], '$zone0');
  assert.ok(doc.listSpaces().find((space) => space.id === room).path.join('·').includes('书房'));
  assert.equal(doc.setCellArea(3, 3, room), true);
  assert.equal(doc.cellArea(3, 3), room);
  doc.clearCellArea(3, 3);
  assert.equal(doc.cellArea(3, 3), null);

  const tileset = doc.addTileset({
    name: 'test_set',
    url: '/assets/village/tilemap/CuteRPG_Field_B.png',
    imagewidth: 512,
    imageheight: 512,
    tilewidth: 32,
    tileheight: 32,
    columns: 16,
    rows: 16,
    tilecount: 256,
  });
  assert.ok(tileset.firstgid >= 1);
  assert.equal(doc.tileInfo(tileset.firstgid).tileset.name, 'test_set');
  doc.updateTileset('test_set', { columns: 8, tilewidth: 64, tileheight: 64, tilecount: 64 });
  assert.equal(doc.tileInfo(tileset.firstgid).column, 0);
  assert.equal(doc.tileInfo(tileset.firstgid + 1).column, 1);
  doc.removeTileset('test_set');
  assert.equal(doc.tilemap.tilesets.some((item) => item.name === 'test_set'), false);
}

function testTriggersAndScriptFunctions() {
  const doc = new SceneModel.SceneDocument(homeProject());
  const key = doc.addTrigger('f0', {
    label: '测试交互',
    actions: [{ action: 'test', label: '测试' }],
  });
  assert.ok(doc.scene.triggers[key]);
  const tileId = Object.keys(doc.scene.tiles)[0];
  assert.equal(doc.bindTrigger('tile', tileId, key), true);
  assert.ok(doc.tileAttributes(tileId).trg.includes(key));
  assert.ok(doc.listScriptFunctions().includes('f0'));
  doc.deleteTrigger(key);
  assert.equal(doc.scene.triggers[key], undefined);
  assert.ok(!(doc.tileAttributes(tileId).trg || []).includes(key));
}

function testSemanticLayerPerceptionOrder() {
  const doc = new SceneModel.SceneDocument(emptyProject());
  const bottom = doc.semanticLayers[0];
  const top = doc.semanticLayers[1];
  const occluderObject = doc.addObject({
    name: '遮挡物',
    attributes: { blk: 'v', plv: 2 },
  });
  const occluder = doc.addTile({ obj_id: occluderObject, area: 'zone0' });
  // 底层地面：sl0 的 slice 默认已经铺满 tl0；在 sl1 放入垂直遮挡 tile。
  assert.equal(doc.paintSemanticTile(3, 3, occluder, top.id).ok, true);
  const world = hydrateScene(doc.toSceneJson(), doc.schema);
  const ids = world.cells[3][3];
  assert.equal(ids.length, 2);
  assert.equal(world.getTileById(ids[0]).name, '地面');
  assert.equal(world.getTileById(ids[1]).name, '遮挡物');
  const stack = visibleStack(world, 3, 3, {
    blocking: { vertical_stack_code: 'v' },
  });
  assert.equal(stack.visible.length, 1);
  assert.equal(stack.visible[0].name, '遮挡物');
  assert.equal(stack.hidden.length, 1);
  assert.equal(stack.hidden[0].tile.name, '地面');
  // 清空顶层该格后，地面重新可见。
  doc.setLayerStack(top.id, 3, 3, []);
  const world2 = hydrateScene(doc.toSceneJson(), doc.schema);
  assert.equal(world2.cells[3][3].length, 1);
  assert.equal(world2.getTileById(world2.cells[3][3][0]).name, '地面');
}

function testSerializationRoundTrip() {
  const doc = new SceneModel.SceneDocument(homeProject());
  doc.setCellArea(1, 1, 'zone1');
  const bundle = doc.toBundle();
  const restored = new SceneModel.SceneDocument(SceneModel.normalizeProject(bundle));
  const validation = restored.validate({ validateScene });
  assert.equal(validation.errors.length, 0);
  assert.equal(restored.width, doc.width);
  assert.equal(restored.semanticLayers.length, doc.semanticLayers.length);
  assert.deepEqual(restored.getCellStack(2, 3).map((item) => item.tileId), doc.getCellStack(2, 3).map((item) => item.tileId));
  assert.equal(restored.cellArea(1, 1), 'zone1');
  const sceneJson = restored.toSceneJson();
  validateScene(sceneJson, restored.schema);
}

async function run() {
  const tests = [
    ['home 规范化 / 图层 / 交互元数据', testHomeNormalization],
    ['视觉地图编辑', testVisualEditing],
    ['语义图层与单格栈编辑', testSemanticLayerEditing],
    ['碰撞层与放置冲突', testCollisionRules],
    ['矩形/圆形/多边形物理区域', testShapeTypes],
    ['空间与图集切分', testSpaceAndTileset],
    ['触发器与脚本函数', testTriggersAndScriptFunctions],
    ['语义图层顺序与垂直遮挡', testSemanticLayerPerceptionOrder],
    ['序列化往返', testSerializationRoundTrip],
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
