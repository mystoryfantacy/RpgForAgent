#!/usr/bin/env node
'use strict';

/**
 * 从 village 大场景中裁出一间“两室一厅一卫”的小屋，生成独立的
 * tilemap + compact scene 语义数据，供 /?scene=home 使用。
 *
 * 来源：village 地图中的「林氏家族的房子」（x 86..99, y 64..76）。
 * 裁切后坐标整体平移为 (0,0)..(13,12)，并重写房间名与物体描述。
 *
 * 用法：
 *   node scripts/build-home-scene.js
 *   npm run build:home
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const VILLAGE_DIR = path.join(ROOT, 'public', 'assets', 'village');
const HOME_DIR = path.join(ROOT, 'public', 'assets', 'home');
const VILLAGE_TILEMAP = path.join(VILLAGE_DIR, 'tilemap', 'tilemap.json');
const VILLAGE_MAZE = path.join(VILLAGE_DIR, 'maze.json');
const { convertMazeToScene } = require('./lib/convert-maze-to-scene.js');
const SceneModel = require(path.join(__dirname, '..', 'public', 'js', 'scene-model.js'));

/** 裁切窗口（含四周边墙与底部入口墙）。 */
const CROP = Object.freeze({ x0: 86, y0: 64, w: 14, h: 13 });

const SCENE_ID = 'home';
const HOME_NAME = '云栖小屋';

/** 需要保留到小地图中的可见图层，顺序与原地图一致。 */
const VISUAL_LAYERS = [
  'Bottom Ground',
  'Exterior Ground',
  'Exterior Decoration L1',
  'Exterior Decoration L2',
  'Interior Ground',
  'Wall',
  'Interior Furniture L1',
  'Interior Furniture L2 ',
  'Foreground L1',
  'Foreground L2',
];

/** 房间重命名：village 地址叶子节点 -> 新房间名。 */
const ROOM_NAMES = new Map([
  ['公共休息室', '客厅'],
  ['厨房', '厨房'],
  ['浴室', '卫生间'],
  ['梅和约翰的卧室', '主卧'],
  ['埃迪的卧室', '次卧'],
]);

/**
 * 没有房间地址的可行走格，按下面的矩形兜底归属。
 * 顺序即优先级，后写的会覆盖先写的。
 */
const ROOM_FALLBACKS = [
  { name: '主卧', x0: 87, x1: 91, y0: 73, y1: 75 },
  { name: '次卧', x0: 93, x1: 98, y0: 73, y1: 75 },
  { name: '卫生间', x0: 96, x1: 98, y0: 65, y1: 69 },
  { name: '厨房', x0: 92, x1: 95, y0: 65, y1: 70 },
  { name: '客厅', x0: 87, x1: 94, y0: 64, y1: 70 },
];

/** 室内过道：没有房间地址、但确实可以走通的格子。 */
const HALL_RECTS = [
  { x0: 87, x1: 99, y0: 71, y1: 72 },
  { x0: 96, x1: 98, y0: 70, y1: 70 },
];

/** 物体名称本地化；键是 village 语义里的原始名称。 */
const OBJECT_RENAMES = new Map([
  ['公共休息室桌子', '餐桌'],
  ['公共休息室沙发', '沙发'],
  ['烹饪区', '灶台'],
  ['厨房水槽', '水槽'],
  ['浴室洗手池', '洗手池'],
  ['厕所', '马桶'],
  ['花洒', '淋浴'],
  ['壁橱', '衣柜'],
  ['架子', '置物架'],
]);

/** 给关键物补充一句可读的语义描述。 */
/** 稳定 object_id 用的英文 slug。 */
const OBJECT_SLUGS = {
  餐桌: 'dining_table',
  沙发: 'sofa',
  灶台: 'stove',
  水槽: 'sink',
  冰箱: 'fridge',
  洗手池: 'washbasin',
  马桶: 'toilet',
  淋浴: 'shower',
  衣柜: 'wardrobe',
  置物架: 'shelf',
  书桌: 'desk',
  床: 'bed',
  门洞: 'doorway',
  墙壁: 'wall',
  家具: 'furniture',
  草丛: 'grass',
};

const ROOM_SLUGS = {
  客厅: 'living',
  厨房: 'kitchen',
  主卧: 'master',
  次卧: 'second',
  卫生间: 'bath',
  走廊: 'hall',
};

const OBJECT_NOTES = {
  餐桌: '桌面上摊着一张手绘草图，旁边放着两只杯子。',
  沙发: '靠窗的旧沙发，坐垫上留着午后的阳光。',
  灶台: '灶台擦得很干净，旁边挂着两只锅。',
  水槽: '水槽里没有积碗，龙头还在滴水。',
  冰箱: '冰箱门上贴着几张便签和超市优惠券。',
  洗手池: '镜子前的洗手池摆着两个漱口杯。',
  马桶: '马桶盖合着，旁边放着清洁刷。',
  淋浴: '淋浴间的玻璃上蒙着一层水汽。',
  衣柜: '衣柜门半掩着，露出叠好的毛衣。',
  置物架: '置物架上排着书、颜料盒和一盆小绿植。',
  书桌: '书桌上摊着未完成的稿子和一支笔。',
  床: '床铺得整整齐齐，枕头边放着一本书。',
  门洞: '通往房间的门口。',
};

const TOP_LEVEL_FIELDS = [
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
];

function fail(message) {
  console.error(`[build-home-scene] ${message}`);
  process.exit(1);
}

function loadJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    fail(`无法读取 ${file}: ${err.message}`);
  }
}

function renameText(value) {
  let text = String(value || '');
  for (const [from, to] of [...ROOM_NAMES, ...OBJECT_RENAMES]) {
    text = text.split(from).join(to);
  }
  return text
    .split('林氏家族的房子')
    .join(HOME_NAME)
    .split('梅和约翰的卧室')
    .join('主卧')
    .split('埃迪的卧室')
    .join('次卧');
}

function localCoord(globalX, globalY) {
  return [globalX - CROP.x0, globalY - CROP.y0];
}

function isCropEdge(globalX, globalY) {
  return (
    globalX === CROP.x0 ||
    globalX === CROP.x0 + CROP.w - 1 ||
    globalY === CROP.y0 ||
    globalY === CROP.y0 + CROP.h - 1
  );
}

function roomForCell(cell) {
  const address = Array.isArray(cell?.address) ? cell.address : [];
  const leaf = address[address.length - 1];
  if (ROOM_NAMES.has(leaf)) return ROOM_NAMES.get(leaf);

  // 没有房间语义的格子通常是过道、门厅或裁切边缘，按位置归类。
  const [x, y] = cell.coord;
  if (cell.collision) return null;
  for (const hall of HALL_RECTS) {
    if (x >= hall.x0 && x <= hall.x1 && y >= hall.y0 && y <= hall.y1) {
      return '走廊';
    }
  }
  for (const room of ROOM_FALLBACKS) {
    if (x >= room.x0 && x <= room.x1 && y >= room.y0 && y <= room.y1) {
      return room.name;
    }
  }
  if (isCropEdge(x, y)) return null;
  return '走廊';
}

function buildAddress(roomName) {
  return roomName ? [HOME_NAME, roomName] : [HOME_NAME];
}

function buildPlace(address) {
  return address.join('·');
}

function renameLayer(layer, place, roomName) {
  const name = OBJECT_RENAMES.get(layer.name) || layer.name;
  const note =
    OBJECT_NOTES[name] ||
    (layer.semantic_note ? renameText(layer.semantic_note) : '');
  // village 的连通分量会把同一张桌子拆成多个 key_xx；小屋场景里按
  // “房间 + 物体名”重新分配稳定 id，让跨格家具在感知里合并成一条。
  const objectId =
    layer.is_key && ROOM_SLUGS[roomName] && OBJECT_SLUGS[name]
      ? `home:${ROOM_SLUGS[roomName]}:${OBJECT_SLUGS[name]}`
      : layer.object_id || `home:${name}`;
  return {
    ...layer,
    name,
    object_id: objectId,
    semantic_note: note || `位于${place}`,
    affordances: Array.isArray(layer.affordances)
      ? layer.affordances.slice()
      : [],
    source_layers: Array.isArray(layer.source_layers)
      ? layer.source_layers.slice()
      : undefined,
  };
}

function cropTilemap(tilemap) {
  if (tilemap.width < CROP.x0 + CROP.w || tilemap.height < CROP.y0 + CROP.h) {
    fail('裁切窗口超出 village tilemap 范围');
  }
  const layers = [];
  let layerId = 1;
  for (const source of tilemap.layers) {
    if (!VISUAL_LAYERS.includes(source.name)) continue;
    const data = new Array(CROP.w * CROP.h).fill(0);
    for (let y = 0; y < CROP.h; y += 1) {
      for (let x = 0; x < CROP.w; x += 1) {
        const gx = CROP.x0 + x;
        const gy = CROP.y0 + y;
        data[y * CROP.w + x] = source.data[gy * tilemap.width + gx] || 0;
      }
    }
    layers.push({
      id: layerId,
      name: source.name,
      type: 'tilelayer',
      x: 0,
      y: 0,
      width: CROP.w,
      height: CROP.h,
      visible: source.visible !== false,
      opacity: source.opacity ?? 1,
      data,
    });
    layerId += 1;
  }

  // 只保留小地图实际引用的图集，减少前端下载量。
  const usedGids = new Set();
  for (const layer of layers) {
    for (const gid of layer.data) if (gid) usedGids.add(gid);
  }
  const sourceTilesets = [...tilemap.tilesets].sort(
    (a, b) => a.firstgid - b.firstgid,
  );
  const usedTilesets = sourceTilesets.filter((tileset, index) => {
    const next = sourceTilesets[index + 1];
    const min = tileset.firstgid;
    const max = next ? next.firstgid : Number.POSITIVE_INFINITY;
    for (const gid of usedGids) {
      if (gid >= min && gid < max) return true;
    }
    return false;
  });

  return {
    compressionlevel: -1,
    height: CROP.h,
    width: CROP.w,
    infinite: false,
    layers,
    nextlayerid: layerId,
    nextobjectid: 1,
    orientation: 'orthogonal',
    renderorder: 'right-down',
    tiledversion: tilemap.tiledversion || '1.9.2',
    tileheight: tilemap.tileheight || 32,
    tilewidth: tilemap.tilewidth || 32,
    type: 'map',
    version: tilemap.version || '1.9',
    tilesets: usedTilesets,
    properties: [
      { name: 'scene_id', type: 'string', value: SCENE_ID },
      { name: 'source', type: 'string', value: 'village/林氏家族的房子' },
      { name: 'crop', type: 'string', value: `${CROP.x0},${CROP.y0},${CROP.w},${CROP.h}` },
    ],
  };
}

function buildMaze(villageMaze) {
  const villageByCoord = new Map(
    villageMaze.tiles.map((tile) => [tile.coord.join(','), tile]),
  );
  const floorLayer = {
    tile_id: 'fallback:floor',
    object_id: 'terrain:fallback',
    name: '室内地板',
    category: 'terrain',
    opacity: 'transparent',
    blocks_perception: false,
    is_key: false,
    is_environment: false,
    affordances: ['cross'],
    semantic_note: '一间安静的小屋',
    source_layer: 'fallback',
    render_depth: 0,
  };

  const tiles = [];
  const collisionTiles = [];
  const roomCounts = new Map();
  let objectCount = 0;

  for (let y = 0; y < CROP.h; y += 1) {
    for (let x = 0; x < CROP.w; x += 1) {
      const gx = CROP.x0 + x;
      const gy = CROP.y0 + y;
      const source = villageByCoord.get(`${gx},${gy}`);
      const roomName = roomForCell(
        source || { coord: [gx, gy], collision: false, address: [] },
      );
      const address = buildAddress(roomName);
      const place = buildPlace(address);
      const sourceLayers =
        source && Array.isArray(source.layers) && source.layers.length > 0
          ? source.layers
          : [floorLayer];
      const layers = sourceLayers.map((layer) => renameLayer(layer, place, roomName));
      const top = layers[layers.length - 1];
      // 裁切边缘偶尔会带进室外草地/门洞；小屋是封闭场景，统一封边，
      // 避免角色走到地图外或站在画面边缘的虚空里。
      const boundary = !roomName && !source?.collision && isCropEdge(gx, gy);
      const collision = Boolean(source?.collision) || boundary;

      const tile = {
        coord: [x, y],
        address,
        place,
        collision,
        layers,
        layer_count: layers.length,
      };
      for (const field of TOP_LEVEL_FIELDS) {
        tile[field] = top[field];
      }
      // 顶层字段以“最上面的非地面层”为准，保持与 village 数据一致。
      for (let index = layers.length - 1; index >= 0; index -= 1) {
        if (layers[index].category !== 'terrain') {
          for (const field of TOP_LEVEL_FIELDS) tile[field] = layers[index][field];
          break;
        }
      }
      tile.blocks_perception = layers.some((layer) => layer.blocks_perception);
      tile.is_key = layers.some((layer) => layer.is_key);
      tile.is_environment = layers.some((layer) => layer.is_environment);
      tile.name = renameText(tile.name);
      tile.semantic_note = renameText(tile.semantic_note);

      tiles.push(tile);
      if (collision) collisionTiles.push([x, y]);
      if (roomName) roomCounts.set(roomName, (roomCounts.get(roomName) || 0) + 1);
      for (const layer of layers) {
        if (layer.category !== 'terrain' && layer.object_id) objectCount += 1;
      }
    }
  }

  const layerCount = tiles.reduce((sum, tile) => sum + tile.layers.length, 0);
  const objectIds = new Set(
    tiles.flatMap((tile) =>
      tile.layers
        .filter((layer) => layer.category !== 'terrain')
        .map((layer) => layer.object_id),
    ),
  );
  const keyCells = tiles.filter((tile) => tile.is_key).length;
  const blockingCells = tiles.filter((tile) => tile.blocks_perception).length;

  return {
    world: HOME_NAME,
    tile_size: 32,
    size: [CROP.h, CROP.w],
    tiles,
    semantic: {
      version: 1,
      generated_at: new Date().toISOString(),
      source: {
        tilemap: 'tilemap/tilemap.json',
        derived_from: 'village/林氏家族的房子',
        crop: {
          x: CROP.x0,
          y: CROP.y0,
          w: CROP.w,
          h: CROP.h,
        },
      },
      schema: {
        description:
          '小场景沿用 village 的 layers[] 语义结构，坐标为裁切后的局部坐标。',
        tile_fields: ['layers', ...TOP_LEVEL_FIELDS],
        categories: ['terrain', 'structure', 'prop', 'interactive', 'hazard', 'entity'],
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
        cells: tiles.length,
        layers: layerCount,
        objects: objectIds.size,
        key_cells: keyCells,
        blocking_cells: blockingCells,
        collision_tiles: collisionTiles.length,
        rooms: Object.fromEntries(
          [...roomCounts.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN')),
        ),
      },
    },
  };
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function main() {
  const villageTilemap = loadJson(VILLAGE_TILEMAP);
  const villageMaze = loadJson(VILLAGE_MAZE);
  const homeTilemap = cropTilemap(villageTilemap);
  const homeMaze = buildMaze(villageMaze);
  let homeScene = convertMazeToScene(homeMaze, {
    sceneId: 'home_01',
    version: '0.1.0',
    attributeSchemaName: 'default_attrs_v1',
  });
  // 走一遍编辑器同一套规范化：补齐 semantic_layers / interaction_meta，
  // 保证 npm run build:home 与编辑器保存出来的格式一致。
  const homeConfig = loadJson(path.join(ROOT, 'scenes', 'home.json'));
  const schema = loadJson(path.join(ROOT, 'public', 'schemas', 'default_attrs_v1.json'));
  const perceptionConfig = loadJson(path.join(ROOT, 'public', 'schemas', 'perception_config.json'));
  const script = fs.readFileSync(path.join(HOME_DIR, 'interactions.mjs'), 'utf8');
  homeScene = SceneModel.normalizeProject({
    config: homeConfig,
    scene: homeScene,
    tilemap: homeTilemap,
    physics: null,
    script,
    schema,
    perceptionConfig,
    agents: [],
  }).scene;

  if (homeMaze.tiles.length !== CROP.w * CROP.h) {
    fail(`maze 格子数异常：${homeMaze.tiles.length}`);
  }
  if (homeTilemap.layers.length === 0) {
    fail('没有裁到任何可见图层');
  }

  const tilemapOut = path.join(HOME_DIR, 'tilemap', 'tilemap.json');
  const sceneOut = path.join(HOME_DIR, 'scene.json');
  writeJson(tilemapOut, homeTilemap);
  writeJson(sceneOut, homeScene);

  console.log(`[build-home-scene] 已生成 ${path.relative(ROOT, tilemapOut)}`);
  console.log(`[build-home-scene] 已生成 ${path.relative(ROOT, sceneOut)}`);
  console.log(
    `[build-home-scene] ${CROP.w}×${CROP.h} 格，` +
      `${Object.keys(homeScene.objects).length} 个 object，` +
      `${Object.keys(homeScene.tiles).length} 个 tile 变体，` +
      `${Object.keys(homeScene.grid).length} 个 grid 层`,
  );
  console.log(
    `[build-home-scene] 房间分布：${Object.entries(homeMaze.semantic.stats.rooms)
      .map(([name, count]) => `${name} ${count}`)
      .join('，')}`,
  );
}

main();
