#!/usr/bin/env node
'use strict';

/**
 * 为 maze.json 生成感知引擎所需的语义标签。
 *
 * 数据来源：
 *   - public/assets/village/tilemap/tilemap.json  Tiled 图层（真实图块与图层堆叠）
 *   - public/assets/village/maze.json            碰撞、地点（address）与格子清单
 *
 * 输出：
 *   - 就地更新 maze.json：每个 tile 增加 layers[] 与顶层语义字段
 *   - public/assets/village/tile_tags.json：去重后的图块标签词典（供人工复核）
 *
 * 运行：node scripts/tag-maze.js
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MAZE_FILE = path.join(ROOT, 'public', 'assets', 'village', 'maze.json');
const TILEMAP_FILE = path.join(
  ROOT,
  'public',
  'assets',
  'village',
  'tilemap',
  'tilemap.json',
);
const TILE_TAGS_FILE = path.join(
  ROOT,
  'public',
  'assets',
  'village',
  'tile_tags.json',
);

const MAP_WIDTH = 140;
const MAP_HEIGHT = 100;

const LAYER = {
  bottomGround: 'Bottom Ground',
  exteriorGround: 'Exterior Ground',
  exteriorDecorationL1: 'Exterior Decoration L1',
  exteriorDecorationL2: 'Exterior Decoration L2',
  interiorGround: 'Interior Ground',
  wall: 'Wall',
  furnitureL1: 'Interior Furniture L1',
  furnitureL2: 'Interior Furniture L2 ',
  foregroundL1: 'Foreground L1',
  foregroundL2: 'Foreground L2',
  interaction: 'Object Interaction Blocks',
};

/** 每个交互图块对应的可交互动作。键是 blocks_2 图集内的局部 id。 */
const INTERACTION_AFFORDANCES = {
  3: ['inspect', 'use', 'wash'],
  4: ['inspect', 'play'],
  5: ['inspect', 'play'],
  6: ['inspect', 'browse', 'trade'],
  7: ['inspect', 'browse', 'trade'],
  13: ['inspect', 'use'],
  14: ['inspect', 'speak'],
  15: ['inspect', 'use'],
  16: ['inspect', 'browse', 'trade'],
  17: ['inspect', 'tend', 'plant'],
  22: ['inspect', 'rest', 'lie'],
  23: ['inspect', 'use', 'wash'],
  24: ['inspect', 'sit'],
  25: ['inspect', 'use'],
  26: ['inspect', 'browse', 'take'],
  27: ['inspect', 'tend', 'plant'],
  32: ['inspect', 'use'],
  33: ['inspect', 'open', 'take'],
  34: ['inspect', 'browse', 'trade'],
  35: ['inspect', 'sit'],
  36: ['inspect', 'browse', 'take'],
  37: ['inspect', 'sit'],
  42: ['inspect', 'open', 'store'],
  43: ['inspect', 'use', 'cook'],
  44: ['inspect', 'browse', 'trade'],
  45: ['inspect', 'read', 'take'],
  46: ['inspect', 'browse', 'trade'],
  47: ['inspect', 'tend', 'plant'],
  52: ['inspect', 'browse', 'take'],
  53: ['inspect', 'use', 'cook'],
  54: ['inspect', 'sit'],
  55: ['inspect', 'read', 'sit'],
  56: ['inspect', 'browse', 'trade'],
  57: ['inspect', 'play'],
  62: ['inspect', 'paint'],
  63: ['inspect', 'use', 'sit'],
  64: ['inspect', 'play'],
  65: ['inspect', 'sit'],
  66: ['inspect', 'browse', 'take'],
  67: ['inspect', 'use', 'train'],
  72: ['inspect', 'use', 'wash'],
  73: ['inspect', 'sit'],
  74: ['inspect', 'read', 'write'],
  75: ['inspect', 'speak'],
  76: ['inspect', 'browse', 'trade'],
  77: ['inspect', 'play'],
};

const EXTERIOR_GROUND_NAMES = {
  CuteRPG_Field_B: '泥土小径',
  CuteRPG_Field_C: '草地小径',
  CuteRPG_Harbor_C: '木栈道',
  CuteRPG_Village_B: '石板路',
  CuteRPG_Forest_B: '林地',
  CuteRPG_Forest_C: '林地',
  CuteRPG_Desert_B: '沙土',
  CuteRPG_Desert_C: '沙土',
  CuteRPG_Mountains_B: '山岩',
};

const INDOOR_KEYWORDS = [
  '公寓',
  '房子',
  '家',
  '宿舍',
  '学院',
  '教室',
  '图书馆',
  '厨房',
  '浴室',
  '卧室',
  '房间',
  '主人房',
  '壁橱',
  '走廊',
  '休息室',
  '空间',
  '商店',
  '供应店',
  '药店',
  '咖啡馆',
  '酒吧',
  '柜台',
  '办公室',
  '实验室',
];

function looksIndoor(address, layerValues) {
  if (
    layerValues.interiorGround ||
    layerValues.wall ||
    layerValues.furnitureL1 ||
    layerValues.furnitureL2
  ) {
    return true;
  }
  if (!address || address.length === 0) return false;
  const text = address.join('·');
  if (text.includes('花园') || text.includes('公园') || text.includes('户外')) {
    return false;
  }
  return INDOOR_KEYWORDS.some((keyword) => text.includes(keyword));
}

function decorationName(tileset, collision) {
  if (tileset === 'CuteRPG_Forest_B' || tileset === 'CuteRPG_Forest_C') {
    return collision ? '树木' : '灌木丛';
  }
  if (tileset === 'CuteRPG_Field_B' || tileset === 'CuteRPG_Field_C') {
    return collision ? '灌木' : '草丛';
  }
  if (tileset === 'CuteRPG_Village_B') {
    return collision ? '建筑陈设' : '村庄装饰';
  }
  if (tileset === 'CuteRPG_Desert_B' || tileset === 'CuteRPG_Desert_C') {
    return collision ? '岩石' : '沙地植被';
  }
  if (tileset === 'CuteRPG_Mountains_B') {
    return collision ? '岩石' : '碎石';
  }
  if (tileset === 'CuteRPG_Harbor_C') {
    return collision ? '码头木箱' : '码头杂物';
  }
  if (tileset.startsWith('interiors_') || tileset === 'Room_Builder_32x32') {
    return '室内陈设';
  }
  return collision ? '环境障碍' : '环境装饰';
}

function foregroundName(tileset, collision) {
  if (tileset === 'Room_Builder_32x32') return collision ? '墙体上沿' : '墙沿';
  if (tileset.startsWith('interiors_')) return '家具饰面';
  if (tileset === 'CuteRPG_Forest_B' || tileset === 'CuteRPG_Forest_C') {
    return collision ? '树冠' : '枝叶';
  }
  return decorationName(tileset, collision);
}

function pickGround(layerValues, address) {
  if (layerValues.interiorGround) {
    return {
      sourceLayer: LAYER.interiorGround,
      ...layerValues.interiorGround,
      name: '室内地板',
    };
  }
  if (layerValues.exteriorGround) {
    return {
      sourceLayer: LAYER.exteriorGround,
      ...layerValues.exteriorGround,
      name: EXTERIOR_GROUND_NAMES[layerValues.exteriorGround.tileset] || '地面',
    };
  }
  if (layerValues.bottomGround) {
    return {
      sourceLayer: LAYER.bottomGround,
      ...layerValues.bottomGround,
      name: looksIndoor(address, layerValues) ? '室内地板' : '草地',
    };
  }
  return null;
}

function makeTag({
  tileId,
  name,
  category,
  opacity,
  blocksPerception,
  isKey,
  isEnvironment,
  affordances,
  semanticNote,
  sourceLayer,
  sourceLayers,
  renderDepth = 0,
  family,
}) {
  return {
    tile_id: tileId,
    object_id: null,
    name,
    category,
    opacity,
    blocks_perception: Boolean(blocksPerception),
    is_key: Boolean(isKey),
    is_environment: Boolean(isEnvironment),
    affordances: affordances || [],
    semantic_note: semanticNote || '',
    source_layer: sourceLayer,
    source_layers: sourceLayers && sourceLayers.length > 1 ? sourceLayers : undefined,
    render_depth: Number(renderDepth) || 0,
    family,
  };
}

function makeTerrainTag(ground, placeLabel) {
  return makeTag({
    tileId: `${ground.tileset}:${ground.local}`,
    name: ground.name,
    category: 'terrain',
    opacity: 'transparent',
    blocksPerception: false,
    isKey: false,
    isEnvironment: false,
    affordances: ['cross'],
    semanticNote: placeLabel ? `位于${placeLabel}的地面` : '小镇户外的地面',
    sourceLayer: ground.sourceLayer,
    family: 'terrain',
  });
}

function makeWallTag(info, collision, placeLabel, locationLabel) {
  const name = collision ? '墙壁' : '门洞';
  return makeTag({
    tileId: `${info.tileset}:${info.local}`,
    name,
    category: 'structure',
    opacity: collision ? 'opaque' : 'transparent',
    blocksPerception: collision,
    isKey: false,
    isEnvironment: false,
    affordances: collision ? [] : ['cross'],
    semanticNote: collision
      ? `位于${locationLabel || placeLabel || '小镇户外'}的墙体`
      : `位于${locationLabel || placeLabel || '小镇户外'}的可通行墙体开口`,
    sourceLayer: LAYER.wall,
    family: 'wall',
  });
}

function makeFurnitureTag(info, collision, placeLabel) {
  return makeTag({
    tileId: `${info.tileset}:${info.local}`,
    name: '家具',
    category: 'prop',
    opacity: 'opaque',
    // 室内家具通常是低矮的桌椅/床柜，会挡住同格地面，但不应挡住跨格视线。
    blocksPerception: false,
    isKey: false,
    isEnvironment: true,
    affordances: [],
    semanticNote: placeLabel ? `位于${placeLabel}的家具` : '室内家具',
    sourceLayer: info.sourceLayer,
    family: 'furniture',
  });
}

function makeDecorationTag(info, collision, placeLabel) {
  const name = decorationName(info.tileset, collision);
  return makeTag({
    tileId: `${info.tileset}:${info.local}`,
    name,
    category: collision ? 'structure' : 'prop',
    opacity: collision ? 'opaque' : 'transparent',
    blocksPerception: collision,
    isKey: false,
    isEnvironment: true,
    affordances: collision ? [] : ['inspect'],
    semanticNote: placeLabel ? `位于${placeLabel}的${name}` : name,
    sourceLayer: info.sourceLayer,
    family: 'decoration',
  });
}

function makeForegroundTag(info, collision, placeLabel) {
  const name = foregroundName(info.tileset, collision);
  const isWall = info.tileset === 'Room_Builder_32x32';
  const isInterior = info.tileset.startsWith('interiors_');
  return makeTag({
    tileId: `${info.tileset}:${info.local}`,
    name,
    category: isWall ? 'structure' : 'prop',
    opacity: collision ? 'opaque' : 'transparent',
    blocksPerception: isInterior ? false : collision,
    isKey: false,
    isEnvironment: !isWall,
    affordances: [],
    semanticNote: placeLabel ? `位于${placeLabel}的${name}` : name,
    sourceLayer: info.sourceLayer,
    renderDepth: 2,
    family: 'foreground',
  });
}

function makeInteractionTag(info, keyInfo, placeLabel) {
  return makeTag({
    tileId: `${info.tileset}:${info.local}`,
    name: keyInfo.name,
    category: 'interactive',
    opacity: 'transparent',
    blocksPerception: false,
    isKey: true,
    isEnvironment: false,
    affordances: keyInfo.affordances,
    semanticNote: placeLabel ? `位于${placeLabel}的可交互${keyInfo.name}` : `可交互${keyInfo.name}`,
    sourceLayer: LAYER.interaction,
    family: 'interaction',
  });
}

function makeObstacleTag(placeLabel) {
  return makeTag({
    tileId: 'synthetic:obstacle',
    name: '障碍物',
    category: 'structure',
    opacity: 'opaque',
    blocksPerception: true,
    isKey: false,
    isEnvironment: false,
    affordances: [],
    semanticNote: placeLabel ? `位于${placeLabel}的不可通行障碍` : '不可通行的障碍',
    sourceLayer: 'collision',
    family: 'obstacle',
  });
}

/**
 * 同一个格子可能由多个图层叠出同一个图块（例如家具在 Foreground 再画一遍），
 * 这里按 tile_id 合并，避免感知结果里出现重复物体。
 */
function mergeDuplicateTags(tags) {
  const merged = [];
  const byTileId = new Map();
  for (const tag of tags) {
    const existing = byTileId.get(tag.tile_id);
    if (!existing) {
      byTileId.set(tag.tile_id, tag);
      merged.push(tag);
      continue;
    }
    existing.source_layers = existing.source_layers || [existing.source_layer];
    if (!existing.source_layers.includes(tag.source_layer)) {
      existing.source_layers.push(tag.source_layer);
    }
    // 同一图块在更高图层出现时，以更高图层的可见性/遮挡属性为准。
    if (tag.opacity === 'opaque') existing.opacity = 'opaque';
    if (tag.blocks_perception) existing.blocks_perception = true;
    if (tag.is_key) existing.is_key = true;
    existing.render_depth = Math.max(
      existing.render_depth || 0,
      tag.render_depth || 0,
    );
  }
  return merged;
}

function buildCellTags({
  layerValues,
  collision,
  address,
  interaction,
}) {
  const placeLabel = address && address.length ? address.join('·') : '小镇户外';
  const leaf = address && address.length ? address[address.length - 1] : '';
  const locationLabel =
    address && address.length > 1 ? address.slice(0, -1).join('·') : placeLabel;

  const ground = pickGround(layerValues, address);
  const tags = [];

  if (ground) tags.push(makeTerrainTag(ground, placeLabel));

  // 垂直堆叠顺序（底 → 顶）：地面 → 墙 → 户外摆件 → 室内家具 → 前景 → 交互物。
  if (layerValues.wall) {
    tags.push(makeWallTag(layerValues.wall, collision, placeLabel, locationLabel));
  }
  if (layerValues.exteriorDecorationL1) {
    tags.push(
      makeDecorationTag(layerValues.exteriorDecorationL1, collision, placeLabel),
    );
  }
  if (layerValues.exteriorDecorationL2) {
    tags.push(
      makeDecorationTag(layerValues.exteriorDecorationL2, collision, placeLabel),
    );
  }
  if (layerValues.furnitureL1) {
    tags.push(makeFurnitureTag(layerValues.furnitureL1, collision, placeLabel));
  }
  if (layerValues.furnitureL2) {
    tags.push(makeFurnitureTag(layerValues.furnitureL2, collision, placeLabel));
  }
  if (layerValues.foregroundL1) {
    tags.push(makeForegroundTag(layerValues.foregroundL1, collision, placeLabel));
  }
  if (layerValues.foregroundL2) {
    tags.push(makeForegroundTag(layerValues.foregroundL2, collision, placeLabel));
  }

  const merged = mergeDuplicateTags(tags);

  let keyInfo = null;
  if (interaction) {
    const affordances =
      INTERACTION_AFFORDANCES[interaction.local] || ['inspect', 'use'];
    keyInfo = {
      name: leaf || '可交互物',
      affordances,
      leaf,
      local: interaction.local,
    };
    merged.push(makeInteractionTag(interaction, keyInfo, placeLabel));
  }

  // 交互格上的所有非地面图层都属于同一个关键物体（例如床的贴图 + 交互判定）。
  if (keyInfo) {
    const noteBase = leaf || keyInfo.name;
    for (const tag of merged) {
      if (tag.category === 'terrain') continue;
      tag.name = keyInfo.name;
      tag.category = 'interactive';
      tag.is_key = true;
      tag.is_environment = false;
      tag.affordances = keyInfo.affordances;
      tag.semantic_note = locationLabel
        ? `位于${locationLabel}`
        : `可交互${noteBase}`;
      tag.blocks_perception = false;
      // 关键物体本身是低矮的交互物，不应遮住更远处视线；但贴图仍可遮住本格地面。
      if (tag.source_layer !== LAYER.interaction) tag.opacity = 'opaque';
    }
  } else if (collision && !merged.some((tag) => tag.category !== 'terrain')) {
    merged.push(makeObstacleTag(placeLabel));
  }

  return { tags: merged, placeLabel, leaf, keyInfo, ground, interaction };
}

function decodeGid(gid, tilesets, layerName) {
  const id = gid & 0x1fffffff;
  if (!id) return null;
  let best = null;
  for (const tileset of tilesets) {
    if (id >= tileset.firstgid && (!best || tileset.firstgid > best.firstgid)) {
      best = tileset;
    }
  }
  if (!best) return null;
  return {
    tileset: best.name,
    local: id - best.firstgid,
    gid: id,
    sourceLayer: layerName,
  };
}

function sortCoordKey(a, b) {
  const [ax, ay] = a.split(',').map(Number);
  const [bx, by] = b.split(',').map(Number);
  return ay - by || ax - bx;
}

/**
 * 在同类条目上做 4 邻接连通分量，给同一个连续物体分配统一 object_id。
 */
function assignConnectedComponents(entries, prefix, onAssign) {
  const offsets = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const buckets = new Map();
  for (const entry of entries) {
    if (!buckets.has(entry.groupKey)) buckets.set(entry.groupKey, new Map());
    buckets.get(entry.groupKey).set(entry.coordKey, entry);
  }

  let counter = 1;
  const groupKeys = [...buckets.keys()].sort();
  for (const groupKey of groupKeys) {
    const coordMap = buckets.get(groupKey);
    const visited = new Set();
    const coordKeys = [...coordMap.keys()].sort(sortCoordKey);
    for (const start of coordKeys) {
      if (visited.has(start)) continue;
      const component = [];
      const queue = [start];
      visited.add(start);

      while (queue.length > 0) {
        const current = queue.pop();
        const entry = coordMap.get(current);
        if (!entry) continue;
        component.push(entry);
        const [x, y] = current.split(',').map(Number);
        for (const [dx, dy] of offsets) {
          const next = `${x + dx},${y + dy}`;
          if (!visited.has(next) && coordMap.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }

      const objectId = `${prefix}_${counter}`;
      counter += 1;
      for (const entry of component) onAssign(entry, objectId);
    }
  }
}

/**
 * 4 邻接会把“只有交互标记、没有贴图”的交互区与本体拆开（例如台球桌的
 * L 形交互范围与 3 格桌面只在斜角相接）。这里把这类松散交互区并入
 * 8 邻接的、带视觉图层的同组关键物体；带贴图的不同物体之间仍然保持分离。
 */
function mergeInteractionOnlyKeyGroups(records) {
  const keyRecords = records.filter(
    (record) => record.interaction && record.key_object_id,
  );
  const groups = new Map();
  for (const record of keyRecords) {
    const id = record.key_object_id;
    if (!groups.has(id)) {
      groups.set(id, {
        id,
        groupKey: `${record.interaction.local}|${record.leaf}|${record.placeLabel}`,
        records: [],
        hasVisual: false,
      });
    }
    const group = groups.get(id);
    group.records.push(record);
    if (
      record.tags.some(
        (tag) =>
          tag.family &&
          tag.family !== 'interaction' &&
          tag.family !== 'terrain',
      )
    ) {
      group.hasVisual = true;
    }
  }

  const coordMap = new Map(keyRecords.map((record) => [record.coordKey, record]));
  const offsets = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ];
  const looseGroups = [...groups.values()]
    .filter((group) => !group.hasVisual)
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const group of looseGroups) {
    const targetIds = new Set();
    for (const record of group.records) {
      const [x, y] = record.coordKey.split(',').map(Number);
      for (const [dx, dy] of offsets) {
        const neighbor = coordMap.get(`${x + dx},${y + dy}`);
        if (!neighbor) continue;
        const neighborGroup = groups.get(neighbor.key_object_id);
        if (
          !neighborGroup ||
          !neighborGroup.hasVisual ||
          neighborGroup.groupKey !== group.groupKey
        ) {
          continue;
        }
        targetIds.add(neighborGroup.id);
      }
    }

    if (targetIds.size === 0) continue;
    const targetId = [...targetIds].sort((a, b) =>
      a.localeCompare(b, 'en', { numeric: true }),
    )[0];
    const target = groups.get(targetId);
    if (!target) continue;

    for (const record of group.records) {
      record.key_object_id = targetId;
      for (const tag of record.tags) {
        if (tag.category !== 'terrain') tag.object_id = targetId;
      }
      target.records.push(record);
    }
    groups.delete(group.id);
  }
}

function assignObjectIds(records) {
  const byCoord = new Map(records.map((record) => [record.coordKey, record]));

  // 1) 关键交互物：按交互图块 id + 地点叶节点做连通分量（例如一张 2x2 的床）。
  const keyEntries = records
    .filter((record) => record.interaction)
    .map((record) => ({
      record,
      coordKey: record.coordKey,
      groupKey: `${record.interaction.local}|${record.leaf}|${record.placeLabel}`,
    }));
  assignConnectedComponents(keyEntries, 'key', (entry, objectId) => {
    entry.record.key_object_id = objectId;
    for (const tag of entry.record.tags) {
      if (tag.category !== 'terrain') tag.object_id = objectId;
    }
  });
  mergeInteractionOnlyKeyGroups(records);

  // 2) 墙体：按地点 + 是否碰撞做连通分量。
  const wallEntries = records
    .filter((record) => record.tags.some((tag) => tag.family === 'wall'))
    .map((record) => ({
      record,
      coordKey: record.coordKey,
      groupKey: `${record.placeLabel}|${record.collision ? 1 : 0}`,
    }));
  assignConnectedComponents(wallEntries, 'wall', (entry, objectId) => {
    for (const tag of entry.record.tags) {
      if (tag.family === 'wall') tag.object_id = objectId;
    }
  });

  // 3) 其余可去重图层：同图块 + 同地点 + 相邻 → 同一物体。
  const assignTagFamily = (family, prefix) => {
    const entries = [];
    for (const record of records) {
      for (const tag of record.tags) {
        if (tag.family === family && !tag.object_id) {
          entries.push({
            record,
            tag,
            coordKey: record.coordKey,
            groupKey: `${tag.tile_id}|${record.placeLabel}|${record.collision ? 1 : 0}`,
          });
        }
      }
    }
    assignConnectedComponents(entries, prefix, (entry, objectId) => {
      entry.tag.object_id = objectId;
    });
  };

  assignTagFamily('furniture', 'furn');
  assignTagFamily('decoration', 'deco');
  assignTagFamily('foreground', 'fg');
  assignTagFamily('obstacle', 'obstacle');

  // 4) 地面不参与物体去重，但保留稳定的地形 id。
  for (const record of records) {
    for (const tag of record.tags) {
      if (!tag.object_id) {
        tag.object_id =
          tag.category === 'terrain' ? `terrain:${tag.tile_id}` : `misc:${tag.tile_id}`;
      }
    }
  }

  // 清理内部字段，避免写入 maze.json。
  for (const record of records) {
    for (const tag of record.tags) delete tag.family;
  }
}

function finalizeRecords(records) {
  for (const record of records) {
    const topLayer =
      [...record.tags].reverse().find((tag) => tag.category !== 'terrain') ||
      record.tags[0];
    if (!topLayer) continue;

    record.tile_id = topLayer.tile_id;
    record.object_id = topLayer.object_id;
    record.name = topLayer.name;
    record.category = topLayer.category;
    record.opacity = topLayer.opacity;
    record.blocks_perception = record.tags.some((tag) => tag.blocks_perception);
    record.is_key = record.tags.some((tag) => tag.is_key);
    record.is_environment = record.tags.some((tag) => tag.is_environment);
    record.affordances = topLayer.affordances;
    record.semantic_note = topLayer.semantic_note;
    record.render_depth = Math.max(
      0,
      ...record.tags.map((tag) => Number(tag.render_depth) || 0),
    );
    record.layer_count = record.tags.length;
  }
}

function buildTileTagsDictionary(records) {
  const tags = new Map();
  for (const record of records) {
    for (const tag of record.tags) {
      const key = [
        tag.tile_id,
        tag.name,
        tag.category,
        tag.opacity,
        tag.blocks_perception ? 1 : 0,
        tag.is_key ? 1 : 0,
        tag.is_environment ? 1 : 0,
        tag.render_depth || 0,
      ].join('|');
      if (!tags.has(key)) {
        tags.set(key, {
          tile_id: tag.tile_id,
          name: tag.name,
          category: tag.category,
          opacity: tag.opacity,
          blocks_perception: tag.blocks_perception,
          is_key: tag.is_key,
          is_environment: tag.is_environment,
          render_depth: tag.render_depth || 0,
          affordances: tag.affordances,
          count: 0,
          sample_coords: [],
          source_layers: tag.source_layers || [tag.source_layer],
        });
      }
      const entry = tags.get(key);
      entry.count += 1;
      if (entry.sample_coords.length < 5) entry.sample_coords.push(record.coord);
    }
  }

  return {
    generated_at: new Date().toISOString(),
    note: '由 scripts/tag-maze.js 从 tilemap.json 与 maze.json 生成，供人工复核图块标签。',
    total_unique: tags.size,
    tags: [...tags.values()].sort((a, b) => b.count - a.count),
  };
}

function main() {
  const maze = JSON.parse(fs.readFileSync(MAZE_FILE, 'utf8'));
  const tilemap = JSON.parse(fs.readFileSync(TILEMAP_FILE, 'utf8'));

  const layerData = new Map();
  for (const layer of tilemap.layers) {
    if (layer.type === 'tilelayer') layerData.set(layer.name, layer.data);
  }

  const missingLayers = Object.values(LAYER).filter(
    (name) => !layerData.has(name) && name !== LAYER.interaction,
  );
  if (missingLayers.length > 0) {
    throw new Error(`tilemap.json 缺少图层: ${missingLayers.join(', ')}`);
  }

  const tilesets = [...tilemap.tilesets].sort((a, b) => a.firstgid - b.firstgid);
  const records = [];

  for (const tile of maze.tiles) {
    const [x, y] = tile.coord;
    if (x < 0 || y < 0 || x >= MAP_WIDTH || y >= MAP_HEIGHT) {
      throw new Error(`maze.json 中出现越界坐标: ${x},${y}`);
    }
    const index = y * MAP_WIDTH + x;
    const layerValues = {
      bottomGround: decodeGid(layerData.get(LAYER.bottomGround)[index], tilesets, LAYER.bottomGround),
      exteriorGround: decodeGid(layerData.get(LAYER.exteriorGround)[index], tilesets, LAYER.exteriorGround),
      exteriorDecorationL1: decodeGid(layerData.get(LAYER.exteriorDecorationL1)[index], tilesets, LAYER.exteriorDecorationL1),
      exteriorDecorationL2: decodeGid(layerData.get(LAYER.exteriorDecorationL2)[index], tilesets, LAYER.exteriorDecorationL2),
      interiorGround: decodeGid(layerData.get(LAYER.interiorGround)[index], tilesets, LAYER.interiorGround),
      wall: decodeGid(layerData.get(LAYER.wall)[index], tilesets, LAYER.wall),
      furnitureL1: decodeGid(layerData.get(LAYER.furnitureL1)[index], tilesets, LAYER.furnitureL1),
      furnitureL2: decodeGid(layerData.get(LAYER.furnitureL2)[index], tilesets, LAYER.furnitureL2),
      foregroundL1: decodeGid(layerData.get(LAYER.foregroundL1)[index], tilesets, LAYER.foregroundL1),
      foregroundL2: decodeGid(layerData.get(LAYER.foregroundL2)[index], tilesets, LAYER.foregroundL2),
    };

    const interactionRaw = layerData.has(LAYER.interaction)
      ? layerData.get(LAYER.interaction)[index]
      : 0;
    const interaction = decodeGid(interactionRaw, tilesets, LAYER.interaction);

    const built = buildCellTags({
      layerValues,
      collision: Boolean(tile.collision),
      address: Array.isArray(tile.address) ? tile.address : null,
      interaction,
    });

    const record = {
      coord: tile.coord,
      coordKey: `${x},${y}`,
      collision: Boolean(tile.collision),
      address: Array.isArray(tile.address) ? tile.address : undefined,
      place: built.placeLabel,
      placeLabel: built.placeLabel,
      leaf: built.leaf,
      interaction,
      keyInfo: built.keyInfo,
      tags: built.tags,
    };
    records.push(record);
  }

  assignObjectIds(records);
  finalizeRecords(records);

  const cleanTiles = records.map((record) => {
    const clean = {
      coord: record.coord,
      collision: record.collision || undefined,
      address: record.address,
      place: record.place,
      tile_id: record.tile_id,
      object_id: record.object_id,
      name: record.name,
      category: record.category,
      opacity: record.opacity,
      blocks_perception: record.blocks_perception,
      is_key: record.is_key,
      is_environment: record.is_environment,
      affordances: record.affordances,
      semantic_note: record.semantic_note,
      render_depth: record.render_depth,
      layer_count: record.layer_count,
      layers: record.tags,
    };
    // 保持原文件里没有字段就不写 null 的风格。
    for (const key of Object.keys(clean)) {
      if (clean[key] === undefined) delete clean[key];
    }
    return clean;
  });

  const categoryCounts = {};
  const objectIds = new Set();
  let layerTotal = 0;
  let blockingCells = 0;
  let keyCells = 0;
  let interactiveCells = 0;
  for (const tile of cleanTiles) {
    for (const tag of tile.layers) {
      categoryCounts[tag.category] = (categoryCounts[tag.category] || 0) + 1;
      layerTotal += 1;
      objectIds.add(tag.object_id);
    }
    if (tile.blocks_perception) blockingCells += 1;
    if (tile.is_key) keyCells += 1;
    if (tile.category === 'interactive') interactiveCells += 1;
  }

  maze.tiles = cleanTiles;
  maze.semantic = {
    version: 1,
    generated_at: new Date().toISOString(),
    source: {
      tilemap: 'tilemap/tilemap.json',
      maze: 'maze.json',
    },
    schema: {
      description:
        '每个格子带 layers[]（底→顶）；单个图层字段与 docs/semantic_map.md 一致，顶层字段取最上方非地面图层。',
      tile_fields: [
        'tile_id',
        'object_id',
        'name',
        'category',
        'opacity',
        'blocks_perception',
        'is_key',
        'is_environment',
        'affordances',
        'semantic_note',
        'render_depth',
        'layers',
      ],
      categories: ['terrain', 'structure', 'prop', 'interactive', 'hazard', 'entity'],
      opacity: ['opaque', 'transparent'],
      note:
        'is_environment=true 的非关键物参与“最多保留 3 个”的环境降噪；墙体/障碍物不参与抽样。render_depth 是渲染层级：Foreground=2，其余为 0；高于角色深度（0）的图层视作头顶/前景，不参与“脚下”判定。',
    },
    perception: {
      radius: 7,
      distance: 'chebyshev',
      levels: {
        L0: 'd = 0（脚下）',
        L1: 'd = 1（相邻一格）',
        L2: 'd = 2（两格内）',
        L3: 'd = 3（三格内）',
        L4: '3 < d <= radius',
      },
      vertical_scan: 'layers 从顶到底扫描，遇到 opacity=opaque 的层后停止',
      cross_cell: 'supercover 光线步进，路径中间存在 blocks_perception=true 的格子则不可见',
      dedupe: '同一 object_id 在视野内合并为一条记录，取最近层级',
      environment_cap: 3,
      stable_order: 'fnv1a(object_id)',
      character_depth: 0,
      depth_rule: '渲染深度高于角色（默认 0）的图层是前景/头顶层，不进入“脚下”判定。',
    },
    stats: {
      cells: cleanTiles.length,
      layers: layerTotal,
      objects: objectIds.size,
      blocking_cells: blockingCells,
      key_cells: keyCells,
      interactive_cells: interactiveCells,
      categories: categoryCounts,
    },
  };

  fs.writeFileSync(MAZE_FILE, `${JSON.stringify(maze, null, 4)}\n`, 'utf8');
  fs.writeFileSync(
    TILE_TAGS_FILE,
    `${JSON.stringify(buildTileTagsDictionary(records), null, 2)}\n`,
    'utf8',
  );

  console.log(
    `已标注 ${cleanTiles.length} 个格子、${layerTotal} 个语义图层、${objectIds.size} 个物体。`,
  );
  console.log(
    `分类统计: ${Object.entries(categoryCounts)
      .map(([key, value]) => `${key}=${value}`)
      .join(', ')}`,
  );
  console.log(`关键格: ${keyCells}，挡视线格: ${blockingCells}。`);
  console.log(`已写入 ${path.relative(ROOT, MAZE_FILE)} 与 ${path.relative(ROOT, TILE_TAGS_FILE)}`);
}

main();
