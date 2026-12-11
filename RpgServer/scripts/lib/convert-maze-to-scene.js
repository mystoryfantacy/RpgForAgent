'use strict';

/**
 * 把旧的 maze.json（逐格 layers[] 语义）转换为 docs/design 里的 compact scene。
 *
 * 输出严格使用短 id：zone0 / obj0 / tl0 / trg0 / g0，可读名称只放在
 * name / notes 里。转换规则见 docs/design/proto_schema.md。
 */

const ROOMS = ['客厅', '厨房', '主卧', '次卧', '卫生间', '走廊'];
const HOUSE_NAME = '云栖小屋';
const SCENE_ID = 'home_01';
const SCENE_VERSION = '0.1.0';
const ATTRIBUTE_SCHEMA_NAME = 'default_attrs_v1';

const KEY_OBJECTS = {
  餐桌: { plv: 3, blk: 'v', rlayer: 2, ctn: true, trg: ['trg0'] },
  置物架: { plv: 3, blk: 'v', rlayer: 2, ctn: true, trg: ['trg1'] },
  冰箱: { plv: 3, rlayer: 2, ctn: true, trg: ['trg2'] },
  水槽: { plv: 3, rlayer: 2, trg: ['trg3'] },
  灶台: { plv: 3, rlayer: 2, trg: ['trg4'] },
  床: { plv: 3, blk: 'v', rlayer: 2, trg: ['trg5'] },
  书桌: { plv: 3, blk: 'v', rlayer: 2, trg: ['trg6'] },
  衣柜: { plv: 3, blk: 'v', rlayer: 2, ctn: true, trg: ['trg7'] },
  马桶: { plv: 2, blk: 'v', rlayer: 2, trg: ['trg8'] },
  洗手池: { plv: 2, blk: 'v', rlayer: 2, trg: ['trg9'] },
  淋浴: { plv: 2, blk: 'v', rlayer: 2, trg: ['trg10'] },
};

/** 房间的可定位标记格：选在房间内一块空地/地板上。 */
const ROOM_ANCHORS = {
  客厅: [4, 6],
  厨房: [7, 3],
  主卧: [3, 9],
  次卧: [9, 9],
  卫生间: [11, 5],
  走廊: [10, 7],
};

/** 同格多物体时的层级顺序，数字越小越靠下。 */
const SOURCE_PRIORITY = {
  semantic: 0,
  'Bottom Ground': 1,
  'Exterior Ground': 2,
  'Exterior Decoration L1': 3,
  'Exterior Decoration L2': 4,
  'Interior Ground': 5,
  Wall: 6,
  'Interior Furniture L1': 7,
  'Interior Furniture L2 ': 8,
  'Foreground L1': 9,
  'Foreground L2': 10,
};

function addPatch(target, key, value) {
  target[key] = value;
}

function coordKey(x, y) {
  return `${x},${y}`;
}

function roomOf(tile) {
  const address = Array.isArray(tile.address) ? tile.address : [];
  return ROOMS.includes(address[1]) ? address[1] : null;
}

function findNote(maze, name) {
  for (const tile of maze.tiles || []) {
    for (const layer of tile.layers || []) {
      if (layer.name !== name || !layer.semantic_note) continue;
      const note = String(layer.semantic_note).trim();
      if (note && !note.startsWith('位于')) return note;
    }
  }
  return null;
}

function convertMazeToScene(maze, options = {}) {
  if (!maze || !Array.isArray(maze.tiles) || !Array.isArray(maze.size)) {
    throw new Error('convertMazeToScene 需要包含 tiles[] 与 size 的旧 maze');
  }

  const height = Number(maze.size[0]);
  const width = Number(maze.size[1]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`maze.size 无效: ${JSON.stringify(maze.size)}`);
  }

  const zoneByRoom = new Map(ROOMS.map((room, index) => [room, `zone${index + 1}`]));
  const roomByZone = new Map([...zoneByRoom].map(([room, zone]) => [zone, room]));

  const objects = {};
  const objIdByName = new Map();
  let nextObj = 0;

  function addObject(name, attributes, notes) {
    if (objIdByName.has(name)) return objIdByName.get(name);
    const id = `obj${nextObj++}`;
    const definition = { name, attributes: { ...attributes } };
    if (Array.isArray(notes) && notes.length > 0) definition.notes = notes.slice();
    objects[id] = definition;
    objIdByName.set(name, id);
    return id;
  }

  addObject('室内地板', {});
  addObject('墙壁', { cln: true, plv: 3, blk: 'hv', rlayer: 2 });
  addObject('门洞', { plv: 2, rlayer: 2 });
  addObject('家具', { plv: 2, blk: 'v', rlayer: 2 });

  for (const [name, attributes] of Object.entries(KEY_OBJECTS)) {
    const note = findNote(maze, name);
    addObject(name, attributes, note ? [note] : []);
  }

  addObject('草丛', { plv: 1, rlayer: 1 });
  for (const room of ROOMS) {
    addObject(room, { plv: 4, rlayer: 1 }, [`${room}的可定位标记`]);
  }

  const tiles = {};
  const tileIdByKey = new Map();
  let nextTile = 0;

  function addTile(objName, area, affordances, overrides) {
    const normalizedAffordances = Array.isArray(affordances) ? affordances.slice() : [];
    const normalizedOverrides = overrides && Object.keys(overrides).length > 0
      ? { ...overrides }
      : null;
    const signature = JSON.stringify([
      objName,
      area,
      normalizedAffordances,
      normalizedOverrides,
    ]);
    if (tileIdByKey.has(signature)) return tileIdByKey.get(signature);

    const id = `tl${nextTile++}`;
    const definition = { obj_id: objIdByName.get(objName), area };
    if (normalizedOverrides) definition.attributes = normalizedOverrides;
    if (normalizedAffordances.length > 0) definition.affordances = normalizedAffordances;
    tiles[id] = definition;
    tileIdByKey.set(signature, id);
    return id;
  }

  const floorTiles = new Map();
  for (const room of ROOMS) {
    floorTiles.set(room, addTile('室内地板', zoneByRoom.get(room), [], null));
  }

  const cellItems = [];
  let collisionCells = 0;

  for (const tile of maze.tiles) {
    const [x, y] = tile.coord;
    if (!Number.isInteger(x) || !Number.isInteger(y)) {
      throw new Error(`非法坐标: ${JSON.stringify(tile.coord)}`);
    }
    if (x < 0 || x >= width || y < 0 || y >= height) {
      throw new Error(`坐标越界: ${x},${y}`);
    }
    if (tile.collision) collisionCells += 1;

    const room = roomOf(tile);
    const area = room ? zoneByRoom.get(room) : 'zone0';
    const byObject = new Map();

    for (const layer of tile.layers || []) {
      if (!layer || layer.category === 'terrain') continue;
      const objectId = layer.object_id || layer.name;
      if (!byObject.has(objectId)) byObject.set(objectId, []);
      byObject.get(objectId).push(layer);
    }

    const items = [];
    for (const layers of byObject.values()) {
      const top = layers[layers.length - 1];
      const name = top.name || '家具';
      if (!objIdByName.has(name)) {
        const note = findNote(maze, name);
        addObject(name, { plv: 2, blk: 'v', rlayer: 2 }, note ? [note] : []);
      }

      const opaque = layers.some((layer) => layer.opacity === 'opaque');
      const blocks = layers.some((layer) => layer.blocks_perception);
      const renderDepth = Math.max(...layers.map((layer) => Number(layer.render_depth) || 0));
      const isGrass = name === '草丛';
      const itemArea =
        name === '墙壁' || name === '门洞' || isGrass ? 'zone0' : area;
      const rlayer = renderDepth > 0 ? 3 : isGrass ? 1 : 2;
      const blk = opaque && blocks ? 'hv' : opaque ? 'v' : blocks ? 'h' : 'none';
      const isMarkable = Boolean(KEY_OBJECTS[name]);

      items.push({
        name,
        area: itemArea,
        cln: false,
        blk,
        rlayer,
        affordances: isMarkable ? ['mark'] : [],
        source: top.source_layer || 'unknown',
        marker: false,
      });
    }

    const anchorRoom = Object.entries(ROOM_ANCHORS).find(
      ([, coord]) => coord[0] === x && coord[1] === y,
    );
    if (anchorRoom) {
      const [markerRoom] = anchorRoom;
      items.push({
        name: markerRoom,
        area: zoneByRoom.get(markerRoom),
        cln: false,
        blk: 'none',
        rlayer: 1,
        affordances: ['mark'],
        source: 'semantic',
        marker: true,
      });
    }

    // 旧 maze 的 collision 是格子级的；这里把 cln 挂到该格最合适的物体上，
    // 保证 hydration 后的“任一 cln=true 即碰撞”与旧数据完全一致。
    if (tile.collision) {
      const carrier =
        items.find((item) => item.name === '墙壁') ||
        items.find((item) => item.name === '门洞') ||
        items[items.length - 1];
      if (!carrier) throw new Error(`碰撞格没有可承载 cln 的物体: ${x},${y}`);
      carrier.cln = true;
    }

    for (const item of items) {
      const base = objects[objIdByName.get(item.name)].attributes || {};
      const overrides = {};
      if (Boolean(item.cln) !== Boolean(base.cln)) overrides.cln = item.cln;
      if (item.blk !== (base.blk || 'none')) overrides.blk = item.blk;
      if (item.rlayer !== (base.rlayer ?? 1)) overrides.rlayer = item.rlayer;
      item.tileId = addTile(item.name, item.area, item.affordances, overrides);
    }

    cellItems.push({ x, y, room, items });
  }

  // 地面用 slice 压缩：同一房间的连续矩形只写一次 idx + fill。
  const byCoord = new Map((maze.tiles || []).map((tile) => [coordKey(...tile.coord), tile]));
  const floorRects = [];
  for (const room of ROOMS) {
    const open = new Map();
    for (let y = 0; y < height; y += 1) {
      const current = new Map();
      let x = 0;
      while (x < width) {
        const tile = byCoord.get(coordKey(x, y));
        const tileRoom = tile && !tile.collision ? roomOf(tile) : null;
        if (tileRoom !== room) {
          x += 1;
          continue;
        }
        const x0 = x;
        while (x + 1 < width) {
          const next = byCoord.get(coordKey(x + 1, y));
          if (!next || next.collision || roomOf(next) !== room) break;
          x += 1;
        }
        const x1 = x + 1;
        current.set(`${x0},${x1}`, { x0, x1 });
        x += 1;
      }

      for (const [key, run] of current) {
        const existing = open.get(key);
        if (existing) {
          existing.y1 = y + 1;
        } else {
          const rect = { room, x0: run.x0, x1: run.x1, y0: y, y1: y + 1 };
          open.set(key, rect);
          floorRects.push(rect);
        }
      }
      for (const key of [...open.keys()]) {
        if (!current.has(key)) open.delete(key);
      }
    }
  }

  const grid = {};
  let nextGridLayer = 0;
  for (const rect of floorRects) {
    const key = `g${nextGridLayer++}`;
    grid[key] = {
      type: 'slice',
      idx: { x: [rect.x0, rect.x1], y: [rect.y0, rect.y1] },
      fill: [floorTiles.get(rect.room)],
    };
  }

  const objectMap = {};
  for (const cell of cellItems) {
    if (cell.items.length === 0) continue;
    const ordered = [...cell.items].sort((a, b) => {
      if (a.rlayer !== b.rlayer) return a.rlayer - b.rlayer;
      const aPriority = SOURCE_PRIORITY[a.source] ?? 0;
      const bPriority = SOURCE_PRIORITY[b.source] ?? 0;
      return aPriority - bPriority;
    });
    const ids = [];
    for (const item of ordered) {
      if (!ids.includes(item.tileId)) ids.push(item.tileId);
    }
    if (ids.length > 0) objectMap[coordKey(cell.x, cell.y)] = ids;
  }
  grid[`g${nextGridLayer++}`] = { type: 'map', map: objectMap };

  const triggers = {};
  for (let index = 0; index < 11; index += 1) {
    triggers[`trg${index}`] = `f${index}`;
  }

  const space = { zone0: [HOUSE_NAME] };
  for (const room of ROOMS) {
    space[zoneByRoom.get(room)] = ['$zone0', room];
  }

  const scene = {
    scene_id: options.sceneId || SCENE_ID,
    version: options.version || SCENE_VERSION,
    attribute_schema: options.attributeSchemaName || ATTRIBUTE_SCHEMA_NAME,
    triggers,
    space,
    objects,
    items: {},
    tiles,
    grid_meta: { w: width, h: height },
    grid,
  };

  // 转换后自检：每个旧碰撞格都必须有 cln=true 的 tile。
  const collisionByCoord = new Set();
  for (const [key, tileIds] of Object.entries(objectMap)) {
    for (const tileId of tileIds) {
      const definition = tiles[tileId];
      const base = objects[definition.obj_id].attributes || {};
      const attrs = { ...base, ...(definition.attributes || {}) };
      if (attrs.cln) {
        collisionByCoord.add(key);
        break;
      }
    }
  }
  for (const tile of maze.tiles) {
    if (!tile.collision) continue;
    if (!collisionByCoord.has(coordKey(...tile.coord))) {
      throw new Error(`转换后丢失碰撞: ${tile.coord.join(',')}`);
    }
  }

  return scene;
}

module.exports = {
  ROOMS,
  ROOM_ANCHORS,
  HOUSE_NAME,
  convertMazeToScene,
};
