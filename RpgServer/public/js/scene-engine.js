/* global globalThis */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.SceneAPI = api;
    root.SceneTriggerEngine = api.SceneTriggerEngine;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '1.1.0';
  const ATTRIBUTE_KEYS = ['cln', 'plv', 'mv', 'blk', 'rlayer', 'trg', 'ctn', 'col'];
  const BLOCK_VALUES = new Set(['none', 'h', 'v', 'hv']);
  const PLV_VALUES = new Set(['0', '1', '2', '3', '4', 'max']);
  const SEMANTIC_LAYER_MODES = new Set(['slice', 'map', 'enum', 'flat']);

  function clone(value) {
    if (value === undefined) return undefined;
    if (typeof structuredClone === 'function') return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
  }

  function coordKey(x, y) {
    return `${x},${y}`;
  }

  function normalizeAttributeSchema(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('缺少共享 attribute_schema');
    }
    return input.attribute_schema && typeof input.attribute_schema === 'object'
      ? input.attribute_schema
      : input;
  }

  function buildDefaults(attributeSchema) {
    const defaults = {};
    for (const [key, definition] of Object.entries(attributeSchema)) {
      defaults[key] = definition && Object.prototype.hasOwnProperty.call(definition, 'default')
        ? clone(definition.default)
        : undefined;
    }
    return defaults;
  }

  function isPatchValue(value) {
    return (
      typeof value === 'boolean' ||
      typeof value === 'string' ||
      (typeof value === 'number' && Number.isInteger(value)) ||
      (Array.isArray(value) && value.every((item) => typeof item === 'string'))
    );
  }

  function validatePatchMap(patch, schema, where, errors) {
    if (patch === undefined) return;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      errors.push(`${where} 必须是对象`);
      return;
    }
    for (const [key, value] of Object.entries(patch)) {
      if (!ATTRIBUTE_KEYS.includes(key)) {
        errors.push(`${where}.${key} 不是共享 schema 里的属性`);
        continue;
      }
      if (!isPatchValue(value)) {
        errors.push(`${where}.${key} 的值类型不合法`);
        continue;
      }
      if (key === 'plv' && !PLV_VALUES.has(String(value))) {
        errors.push(`${where}.plv 必须是 0-4 或 max`);
      }
      if (key === 'blk' && !BLOCK_VALUES.has(String(value))) {
        errors.push(`${where}.blk 必须是 none/h/v/hv`);
      }
      if (key === 'rlayer' && ![1, 2, 3].includes(Number(value))) {
        errors.push(`${where}.rlayer 必须是 1/2/3`);
      }
      if ((key === 'cln' || key === 'mv' || key === 'ctn') && typeof value !== 'boolean') {
        errors.push(`${where}.${key} 必须是布尔值`);
      }
      if (key === 'trg' && !Array.isArray(value)) {
        errors.push(`${where}.trg 必须是 string[]`);
      }
      if (key === 'col' && typeof value !== 'string') {
        errors.push(`${where}.col 必须是碰撞层 id 字符串`);
      }
    }
  }

  /**
   * 读取场景声明的语义图层。图层数组按“从下到上”的顺序存储：
   * 数组越靠后，离观察者越近；感知时从后往前扫描。
   */
  function normalizeSemanticLayers(scene) {
    const raw = scene && scene.semantic_layers;
    if (!Array.isArray(raw) || raw.length === 0) return null;
    return raw
      .map((layer, index) => ({
        id: String(layer.id || `sl${index}`),
        name: String(layer.name || layer.id || `图层 ${index + 1}`),
        mode: SEMANTIC_LAYER_MODES.has(layer.mode) ? layer.mode : 'map',
        order: Number.isInteger(layer.order) ? layer.order : index,
        visible: layer.visible !== false,
        overrides: layer.overrides && typeof layer.overrides === 'object' && !Array.isArray(layer.overrides)
          ? layer.overrides
          : {},
      }))
      .sort((a, b) => a.order - b.order);
  }

  function validateScene(scene, rawAttributeSchema) {
    const errors = [];
    if (!scene || typeof scene !== 'object') {
      throw new Error('场景必须是对象');
    }
    const attributeSchema = normalizeAttributeSchema(rawAttributeSchema);
    const required = ['scene_id', 'version', 'attribute_schema', 'objects', 'tiles', 'grid_meta', 'grid'];
    for (const key of required) {
      if (scene[key] === undefined) errors.push(`缺少字段: ${key}`);
    }
    if (typeof scene.scene_id !== 'string' || scene.scene_id.length === 0) {
      errors.push('scene_id 必须是非空字符串');
    }
    if (typeof scene.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(scene.version)) {
      errors.push('version 必须形如 0.0.0');
    }
    if (typeof scene.attribute_schema !== 'string' || scene.attribute_schema.length === 0) {
      errors.push('attribute_schema 必须是共享 schema 名称');
    }
    if (!scene.grid_meta || !Number.isInteger(scene.grid_meta.w) || !Number.isInteger(scene.grid_meta.h)) {
      errors.push('grid_meta 需要整数 w/h');
      return { errors, stats: null };
    }
    const width = scene.grid_meta.w;
    const height = scene.grid_meta.h;
    if (width <= 0 || height <= 0) errors.push('grid_meta.w/h 必须大于 0');

    const spaceIds = new Set();
    if (scene.space !== undefined) {
      if (!scene.space || typeof scene.space !== 'object' || Array.isArray(scene.space)) {
        errors.push('space 必须是对象');
      } else {
        for (const [zoneId, value] of Object.entries(scene.space)) {
          spaceIds.add(zoneId);
          if (!Array.isArray(value) || value.length < 1 || value.length > 2) {
            errors.push(`space.${zoneId} 必须是长度 1-2 的数组`);
            continue;
          }
          if (!value.every((item) => typeof item === 'string' && item.length > 0)) {
            errors.push(`space.${zoneId} 的项必须是非空字符串`);
          }
          if (value.length === 2 && !value[0].startsWith('$')) {
            errors.push(`space.${zoneId} 的父引用必须以 $ 开头`);
          }
        }
      }
    }
    for (const [zoneId, value] of Object.entries(scene.space || {})) {
      if (value.length === 2) {
        const parentId = value[0].slice(1);
        if (!scene.space[parentId]) {
          errors.push(`space.${zoneId} 引用了不存在的父区域 ${parentId}`);
        }
        const seen = new Set([zoneId]);
        let current = parentId;
        while (current) {
          if (seen.has(current)) {
            errors.push(`space.${zoneId} 存在父子循环`);
            break;
          }
          seen.add(current);
          const parent = scene.space[current];
          current = parent && parent.length === 2 ? parent[0].slice(1) : null;
        }
      }
    }

    const triggerNames = new Set(Object.keys(scene.triggers || {}));
    for (const [key, value] of Object.entries(scene.triggers || {})) {
      if (typeof value !== 'string' || value.length === 0) {
        errors.push(`triggers.${key} 必须是函数名`);
      }
    }

    const semanticLayers = normalizeSemanticLayers(scene);
    const semanticLayerIds = new Set();
    if (scene.semantic_layers !== undefined) {
      if (!Array.isArray(scene.semantic_layers) || scene.semantic_layers.length === 0) {
        errors.push('semantic_layers 必须是非空数组');
      } else {
        scene.semantic_layers.forEach((layer, index) => {
          if (!layer || typeof layer !== 'object' || Array.isArray(layer)) {
            errors.push(`semantic_layers[${index}] 必须是对象`);
            return;
          }
          const id = String(layer.id || '');
          if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
            errors.push(`semantic_layers[${index}].id 不合法`);
          } else if (semanticLayerIds.has(id)) {
            errors.push(`semantic_layers.${id} id 重复`);
          } else {
            semanticLayerIds.add(id);
          }
          if (layer.mode !== undefined && !SEMANTIC_LAYER_MODES.has(layer.mode)) {
            errors.push(`semantic_layers.${id || index}.mode 必须是 slice/map/enum/flat`);
          }
          if (layer.overrides !== undefined &&
              (!layer.overrides || typeof layer.overrides !== 'object' || Array.isArray(layer.overrides))) {
            errors.push(`semantic_layers.${id || index}.overrides 必须是对象`);
          }
        });
        const orders = scene.semantic_layers
          .filter((layer) => layer && Number.isInteger(layer.order))
          .map((layer) => layer.order);
        if (new Set(orders).size !== orders.length) {
          errors.push('semantic_layers.order 不能重复');
        }
      }
    }

    if (scene.cell_areas !== undefined) {
      if (!scene.cell_areas || typeof scene.cell_areas !== 'object' || Array.isArray(scene.cell_areas)) {
        errors.push('cell_areas 必须是对象');
      } else {
        for (const [key, areaId] of Object.entries(scene.cell_areas)) {
          if (!/^(-?\d+),(-?\d+)$/.test(key)) {
            errors.push(`cell_areas 坐标不合法: ${key}`);
            continue;
          }
          if (typeof areaId !== 'string' || !scene.space || !scene.space[areaId]) {
            errors.push(`cell_areas["${key}"] 引用了不存在的空间`);
          }
        }
      }
    }

    if (scene.interaction_meta !== undefined) {
      if (!scene.interaction_meta || typeof scene.interaction_meta !== 'object' || Array.isArray(scene.interaction_meta)) {
        errors.push('interaction_meta 必须是对象');
      } else {
        for (const [key, meta] of Object.entries(scene.interaction_meta)) {
          if (!triggerNames.has(key)) {
            errors.push(`interaction_meta.${key} 引用了不存在的触发器`);
            continue;
          }
          if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
            errors.push(`interaction_meta.${key} 必须是对象`);
            continue;
          }
          if (meta.actions !== undefined) {
            if (!Array.isArray(meta.actions)) {
              errors.push(`interaction_meta.${key}.actions 必须是数组`);
            } else {
              meta.actions.forEach((action, index) => {
                if (!action || typeof action !== 'object') {
                  errors.push(`interaction_meta.${key}.actions[${index}] 必须是对象`);
                  return;
                }
                if (typeof action.action !== 'string' || action.action.length === 0) {
                  errors.push(`interaction_meta.${key}.actions[${index}].action 必须是非空字符串`);
                }
                if (action.label !== undefined && typeof action.label !== 'string') {
                  errors.push(`interaction_meta.${key}.actions[${index}].label 必须是字符串`);
                }
              });
            }
          }
        }
      }
    }

    const objects = scene.objects;
    if (!objects || typeof objects !== 'object' || Array.isArray(objects)) {
      errors.push('objects 必须是对象');
    } else {
      for (const [objId, object] of Object.entries(objects)) {
        if (!object || typeof object !== 'object') {
          errors.push(`objects.${objId} 必须是对象`);
          continue;
        }
        if (typeof object.name !== 'string' || object.name.length === 0) {
          errors.push(`objects.${objId}.name 必须是非空字符串`);
        }
        validatePatchMap(object.attributes, attributeSchema, `objects.${objId}.attributes`, errors);
        if (object.notes !== undefined) {
          if (!Array.isArray(object.notes) || !object.notes.every((item) => typeof item === 'string')) {
            errors.push(`objects.${objId}.notes 必须是 string[]`);
          }
        }
        const attrs = object.attributes || {};
        if (Array.isArray(attrs.trg)) {
          for (const trigger of attrs.trg) {
            if (!triggerNames.has(trigger)) {
              errors.push(`objects.${objId}.attributes.trg 引用了不存在的触发器 ${trigger}`);
            }
          }
        }
      }
    }

    const tiles = scene.tiles;
    const tileIds = new Set();
    if (!tiles || typeof tiles !== 'object' || Array.isArray(tiles)) {
      errors.push('tiles 必须是对象');
    } else {
      for (const [tileId, tile] of Object.entries(tiles)) {
        tileIds.add(tileId);
        if (!tile || typeof tile !== 'object') {
          errors.push(`tiles.${tileId} 必须是对象`);
          continue;
        }
        if (typeof tile.obj_id !== 'string' || !objects || !objects[tile.obj_id]) {
          errors.push(`tiles.${tileId}.obj_id 引用了不存在的 object`);
        }
        if (typeof tile.area !== 'string' || !spaceIds.has(tile.area)) {
          errors.push(`tiles.${tileId}.area 引用了不存在的区域`);
        }
        validatePatchMap(tile.attributes, attributeSchema, `tiles.${tileId}.attributes`, errors);
        if (tile.affordances !== undefined) {
          if (!Array.isArray(tile.affordances) || !tile.affordances.every((item) => typeof item === 'string')) {
            errors.push(`tiles.${tileId}.affordances 必须是 string[]`);
          }
        }
        const objectAttrs = objects && objects[tile.obj_id] ? objects[tile.obj_id].attributes || {} : {};
        const triggers = (tile.attributes && tile.attributes.trg) || objectAttrs.trg || [];
        for (const trigger of triggers) {
          if (!triggerNames.has(trigger)) {
            errors.push(`tiles.${tileId} 引用了不存在的触发器 ${trigger}`);
          }
        }
      }
    }

    if (semanticLayers) {
      for (const layer of semanticLayers) {
        const overrides = layer.overrides || {};
        for (const [key, fill] of Object.entries(overrides)) {
          const match = /^(-?\d+),(-?\d+)$/.exec(key);
          if (!match) {
            errors.push(`semantic_layers.${layer.id}.overrides 坐标不合法: ${key}`);
            continue;
          }
          const x = Number(match[1]);
          const y = Number(match[2]);
          if (x < 0 || y < 0 || x >= width || y >= height) {
            errors.push(`semantic_layers.${layer.id}.overrides 坐标越界: ${key}`);
          }
          if (!Array.isArray(fill)) {
            errors.push(`semantic_layers.${layer.id}.overrides["${key}"] 必须是 tile id 数组`);
            continue;
          }
          for (const tileId of fill) {
            if (!tileIds.has(tileId)) {
              errors.push(`semantic_layers.${layer.id}.overrides 引用了不存在的 tile ${tileId}`);
            }
          }
        }
      }
    }

    const grid = scene.grid;
    let instanceCount = 0;
    const placedTiles = new Set();
    const markCells = new Set();
    const collisionCells = new Set();
    if (!grid || typeof grid !== 'object' || Array.isArray(grid) || Object.keys(grid).length === 0) {
      errors.push('grid 至少需要一个填充层');
    } else {
      for (const [layerKey, layer] of Object.entries(grid)) {
        if (!layer || typeof layer !== 'object') {
          errors.push(`grid.${layerKey} 必须是对象`);
          continue;
        }
        if (layer.layer !== undefined) {
          if (typeof layer.layer !== 'string' || (semanticLayerIds.size > 0 && !semanticLayerIds.has(layer.layer))) {
            errors.push(`grid.${layerKey}.layer 引用了不存在的语义图层`);
          }
        } else if (semanticLayers) {
          errors.push(`grid.${layerKey} 缺少 layer，无法确定所属语义图层`);
        }
        const place = (x, y, fill) => {
          if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= width || y < 0 || y >= height) {
            errors.push(`grid.${layerKey} 坐标越界: ${x},${y}`);
            return;
          }
          if (!Array.isArray(fill)) {
            errors.push(`grid.${layerKey} 的 fill 必须是 tile id 数组`);
            return;
          }
          for (const tileId of fill) {
            if (!tileIds.has(tileId)) {
              errors.push(`grid.${layerKey} 引用了不存在的 tile ${tileId}`);
              continue;
            }
            instanceCount += 1;
            placedTiles.add(tileId);
          }
        };

        if (layer.type === 'slice') {
          const x = layer.idx && layer.idx.x;
          const y = layer.idx && layer.idx.y;
          if (
            !Array.isArray(x) || !Array.isArray(y) ||
            x.length !== 2 || y.length !== 2 ||
            !Number.isInteger(x[0]) || !Number.isInteger(x[1]) ||
            !Number.isInteger(y[0]) || !Number.isInteger(y[1]) ||
            x[0] < 0 || y[0] < 0 || x[1] > width || y[1] > height || x[0] >= x[1] || y[0] >= y[1]
          ) {
            errors.push(`grid.${layerKey} 的 slice idx 不合法`);
            continue;
          }
          for (let py = y[0]; py < y[1]; py += 1) {
            for (let px = x[0]; px < x[1]; px += 1) place(px, py, layer.fill);
          }
        } else if (layer.type === 'enum') {
          if (!Array.isArray(layer.idx)) {
            errors.push(`grid.${layerKey} 的 enum idx 必须是数组`);
            continue;
          }
          for (const pair of layer.idx) {
            if (!Array.isArray(pair) || pair.length !== 2) {
              errors.push(`grid.${layerKey} 的 enum 坐标不合法`);
              continue;
            }
            place(pair[0], pair[1], layer.fill);
          }
        } else if (layer.type === 'map') {
          if (!layer.map || typeof layer.map !== 'object' || Array.isArray(layer.map)) {
            errors.push(`grid.${layerKey} 的 map 必须是对象`);
            continue;
          }
          for (const [key, fill] of Object.entries(layer.map)) {
            const match = /^(-?\d+),(-?\d+)$/.exec(key);
            if (!match) {
              errors.push(`grid.${layerKey} 的 map key 不合法: ${key}`);
              continue;
            }
            place(Number(match[1]), Number(match[2]), fill);
          }
        } else if (layer.type === 'flat') {
          if (!Array.isArray(layer.fill) || (layer.order !== 'row_major_yx' && layer.order !== 'col_major_xy')) {
            errors.push(`grid.${layerKey} 的 flat 定义不合法`);
            continue;
          }
          if (layer.order === 'row_major_yx') {
            if (layer.fill.length !== height) errors.push(`grid.${layerKey} 的行数应为 ${height}`);
            layer.fill.forEach((row, y) => {
              if (!Array.isArray(row) || row.length !== width) {
                errors.push(`grid.${layerKey} 第 ${y} 行列数应为 ${width}`);
                return;
              }
              row.forEach((fill, x) => place(x, y, fill));
            });
          } else {
            if (layer.fill.length !== width) errors.push(`grid.${layerKey} 的列数应为 ${width}`);
            layer.fill.forEach((column, x) => {
              if (!Array.isArray(column) || column.length !== height) {
                errors.push(`grid.${layerKey} 第 ${x} 列行数应为 ${height}`);
                return;
              }
              column.forEach((fill, y) => place(x, y, fill));
            });
          }
        } else {
          errors.push(`grid.${layerKey} 的 type 不合法: ${layer.type}`);
        }
      }

      // 统计碰撞/标记格时需要展开一次；这里只做轻量扫描。
      for (const [layerKey, layer] of Object.entries(grid)) {
        if (layer.type !== 'slice' && layer.type !== 'map') continue;
        const visit = (x, y, fill) => {
          if (!Array.isArray(fill)) return;
          const key = coordKey(x, y);
          for (const tileId of fill) {
            const tile = tiles[tileId];
            if (!tile) continue;
            const object = objects[tile.obj_id] || {};
            const attrs = {
              ...(object.attributes || {}),
              ...(tile.attributes || {}),
            };
            if (attrs.cln) collisionCells.add(key);
            if ((tile.affordances || []).includes('mark')) markCells.add(key);
          }
        };
        if (layer.type === 'slice') {
          const [x0, x1] = layer.idx.x;
          const [y0, y1] = layer.idx.y;
          for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) visit(x, y, layer.fill);
        } else {
          for (const [key, fill] of Object.entries(layer.map)) {
            const [x, y] = key.split(',').map(Number);
            visit(x, y, fill);
          }
        }
      }
    }

    if (errors.length > 0) {
      const error = new Error(`场景校验失败:\n- ${errors.join('\n- ')}`);
      error.errors = errors;
      throw error;
    }

    return {
      stats: {
        width,
        height,
        objects: objects ? Object.keys(objects).length : 0,
        tiles: tiles ? Object.keys(tiles).length : 0,
        gridLayers: grid ? Object.keys(grid).length : 0,
        instances: instanceCount,
        placedTiles: placedTiles.size,
        collisionCells: collisionCells.size,
        markCells: markCells.size,
        spaceZones: spaceIds.size,
        semanticLayers: semanticLayers ? semanticLayers.length : Object.keys(grid || {}).length,
      },
    };
  }

  function hydrateScene(scene, rawAttributeSchema, options = {}) {
    validateScene(scene, rawAttributeSchema);
    const attributeSchema = normalizeAttributeSchema(rawAttributeSchema);
    const baseDefaults = buildDefaults(attributeSchema);
    const width = scene.grid_meta.w;
    const height = scene.grid_meta.h;

    const space = new Map();
    const resolvePath = (zoneId, visited = new Set()) => {
      if (visited.has(zoneId)) throw new Error(`space 存在循环: ${zoneId}`);
      visited.add(zoneId);
      const raw = scene.space && scene.space[zoneId];
      if (!raw) return [zoneId];
      if (raw.length === 2 && raw[0].startsWith('$')) {
        return [...resolvePath(raw[0].slice(1), visited), raw[1]];
      }
      return [raw[raw.length - 1]];
    };
    for (const zoneId of Object.keys(scene.space || {})) {
      const path = resolvePath(zoneId);
      space.set(zoneId, {
        id: zoneId,
        name: path[path.length - 1],
        path,
      });
    }

    const objects = new Map();
    for (const [objId, object] of Object.entries(scene.objects)) {
      objects.set(objId, {
        id: objId,
        name: object.name,
        attributes: {
          ...clone(baseDefaults),
          ...clone(object.attributes || {}),
        },
        notes: Array.isArray(object.notes) ? object.notes.slice() : [],
      });
    }

    const tileDefs = new Map();
    for (const [tileId, tile] of Object.entries(scene.tiles)) {
      const object = objects.get(tile.obj_id);
      const attributes = {
        ...clone(baseDefaults),
        ...clone(object ? object.attributes : {}),
        ...clone(tile.attributes || {}),
      };
      tileDefs.set(tileId, {
        id: tileId,
        objId: tile.obj_id,
        name: object ? object.name : tileId,
        area: tile.area,
        areaPath: space.has(tile.area) ? space.get(tile.area).path.slice() : [tile.area],
        attributes,
        affordances: Array.isArray(tile.affordances) ? tile.affordances.slice() : [],
        notes: object ? object.notes.slice() : [],
      });
    }

    const cells = Array.from({ length: height }, () => Array.from({ length: width }, () => []));
    const instances = new Map();
    const semanticLayers = normalizeSemanticLayers(scene);

    const addInstance = (x, y, tileId, layerKey) => {
      if (!tileDefs.has(tileId)) throw new Error(`grid 引用了不存在的 tile: ${tileId}`);
      let id = `${tileId}@${x},${y}`;
      if (instances.has(id)) {
        let suffix = 2;
        while (instances.has(`${tileId}@${x},${y}#${suffix}`)) suffix += 1;
        id = `${tileId}@${x},${y}#${suffix}`;
      }
      const definition = tileDefs.get(tileId);
      const instance = {
        id,
        tileId,
        objId: definition.objId,
        name: definition.name,
        area: definition.area,
        areaPath: definition.areaPath.slice(),
        pos: { x, y },
        layer: layerKey,
        attributes: clone(definition.attributes),
        affordances: definition.affordances.slice(),
        notes: definition.notes.slice(),
        state: 'default',
      };
      instances.set(id, instance);
      cells[y][x].push(id);
    };

    const applyFill = (x, y, fill, layerKey) => {
      if (!Array.isArray(fill)) return;
      for (const tileId of fill) addInstance(x, y, tileId, layerKey);
    };

    /** 把一个 grid 填充操作展开到临时的 cell -> tileId[] 映射。 */
    const collectOp = (target, layer) => {
      const append = (x, y, fill) => {
        if (!Array.isArray(fill)) return;
        const key = coordKey(x, y);
        if (!target.has(key)) target.set(key, []);
        target.get(key).push(...fill);
      };
      if (layer.type === 'slice') {
        const [x0, x1] = layer.idx.x;
        const [y0, y1] = layer.idx.y;
        for (let y = y0; y < y1; y += 1) {
          for (let x = x0; x < x1; x += 1) append(x, y, layer.fill);
        }
      } else if (layer.type === 'enum') {
        for (const [x, y] of layer.idx) append(x, y, layer.fill);
      } else if (layer.type === 'map') {
        for (const [key, fill] of Object.entries(layer.map)) {
          const [x, y] = key.split(',').map(Number);
          append(x, y, fill);
        }
      } else if (layer.type === 'flat') {
        if (layer.order === 'row_major_yx') {
          layer.fill.forEach((row, y) => row.forEach((fill, x) => append(x, y, fill)));
        } else {
          layer.fill.forEach((column, x) => column.forEach((fill, y) => append(x, y, fill)));
        }
      }
    };

    if (semanticLayers) {
      // 语义图层从下到上依次写入 cells，因此 cells[y][x] 的顺序就是
      // “底层 → 顶层”。感知引擎会反向扫描，实现从上到下遮挡。
      for (const semanticLayer of semanticLayers) {
        const layerCells = new Map();
        for (const [opKey, op] of Object.entries(scene.grid)) {
          if (op.layer !== semanticLayer.id) continue;
          collectOp(layerCells, op);
        }
        for (const [key, fill] of Object.entries(semanticLayer.overrides || {})) {
          layerCells.set(key, Array.isArray(fill) ? fill.slice() : []);
        }
        const orderedKeys = [...layerCells.keys()].sort((a, b) => {
          const [ax, ay] = a.split(',').map(Number);
          const [bx, by] = b.split(',').map(Number);
          return ay - by || ax - bx;
        });
        for (const key of orderedKeys) {
          const [x, y] = key.split(',').map(Number);
          applyFill(x, y, layerCells.get(key), semanticLayer.id);
        }
      }
      // 兼容：显式声明了 semantic_layers，但仍有没挂到图层上的旧 grid 操作。
      const unassigned = Object.entries(scene.grid).filter(([, op]) => !op.layer);
      for (const [opKey, op] of unassigned) {
        const legacyCells = new Map();
        collectOp(legacyCells, op);
        for (const [key, fill] of legacyCells) {
          const [x, y] = key.split(',').map(Number);
          applyFill(x, y, fill, opKey);
        }
      }
    } else {
      for (const [layerKey, layer] of Object.entries(scene.grid)) {
        const legacyCells = new Map();
        collectOp(legacyCells, layer);
        for (const [key, fill] of legacyCells) {
          const [x, y] = key.split(',').map(Number);
          applyFill(x, y, fill, layerKey);
        }
      }
    }

    const items = new Map();
    for (const [itemId, item] of Object.entries(scene.items || {})) {
      items.set(itemId, { id: itemId, ...clone(item) });
    }

    const world = {
      sceneId: scene.scene_id,
      version: scene.version,
      attributeSchema,
      baseDefaults,
      scene,
      semanticLayers: semanticLayers || Object.keys(scene.grid).map((key, index) => ({
        id: key,
        name: key,
        mode: scene.grid[key].type,
        order: index,
        visible: true,
        overrides: {},
      })),
      interactionMeta: clone(scene.interaction_meta || {}),
      cellAreas: clone(scene.cell_areas || {}),
      space,
      objects,
      tileDefs,
      instances,
      cells,
      items,
      seq: 1,
      eventLog: [],
      width,
      height,
      getTileById(id) {
        return getTileView(this, id);
      },
      getTilesAt(x, y) {
        if (!inBounds(this, x, y)) return [];
        return this.cells[y][x].map((instanceId) => getTileView(this, instanceId)).filter(Boolean);
      },
      getCell(x, y) {
        return getCellView(this, x, y);
      },
      getSpacePath(areaId) {
        return this.space.has(areaId) ? this.space.get(areaId).path.slice() : [areaId];
      },
      areaAt(x, y) {
        return areaAt(this, x, y);
      },
    };

    return world;
  }

  function inBounds(world, x, y) {
    return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < world.width && y < world.height;
  }

  function areaAt(world, x, y) {
    if (!inBounds(world, x, y)) return 'zone0';
    const override = world.cellAreas && world.cellAreas[coordKey(x, y)];
    if (override && world.space.has(override)) return override;
    const ids = world.cells[y][x];
    for (const id of ids) {
      const instance = world.instances.get(id);
      if (instance && instance.area) return instance.area;
    }
    return 'zone0';
  }

  function getRuntime(world, instanceId) {
    if (!world.runtime) world.runtime = new Map();
    if (!world.runtime.has(instanceId)) {
      world.runtime.set(instanceId, { state: 'default', attrsOverride: {}, notes: [] });
    }
    return world.runtime.get(instanceId);
  }

  function getTileView(world, id) {
    if (!id) return null;
    let instance = world.instances.get(id);
    if (!instance) {
      // 允许用原型 id（tlN）查询第一个实例，便于调试；触发器请使用实例 id。
      for (const candidate of world.instances.values()) {
        if (candidate.tileId === id) {
          instance = candidate;
          break;
        }
      }
    }
    if (!instance) return null;
    const runtime = getRuntime(world, instance.id);
    return {
      ...instance,
      pos: { ...instance.pos },
      attributes: { ...instance.attributes, ...runtime.attrsOverride },
      notes: [...instance.notes, ...runtime.notes],
      state: runtime.state,
    };
  }

  function getCellView(world, x, y) {
    if (!inBounds(world, x, y)) return null;
    const instances = world.cells[y][x]
      .map((instanceId) => getTileView(world, instanceId))
      .filter(Boolean);
    const area = areaAt(world, x, y);
    return {
      x,
      y,
      area,
      area_path: world.getSpacePath(area),
      instances,
      blocks_h: instances.some((tile) => String(tile.attributes.blk || '').includes('h')),
      blocks_v: instances.some((tile) => String(tile.attributes.blk || '').includes('v')),
    };
  }

  class SceneTriggerEngine {
    constructor(options = {}) {
      this.attributeSchema = options.attributeSchema || null;
      this.agentRegistry = options.agentRegistry || null;
      this.onEvent = typeof options.onEvent === 'function' ? options.onEvent : () => {};
      this.scene = null;
      this.world = null;
      this.scriptHandlers = new Map();
    }

    async loadScene(sceneJson, scriptModuleOrUrl) {
      this.scene = sceneJson;
      this.world = hydrateScene(sceneJson, this.attributeSchema);
      this.scriptHandlers.clear();
      this.world.seq = 1;
      this.world.eventLog = [];

      let exportedHandlers = null;
      if (scriptModuleOrUrl) {
        const module = typeof scriptModuleOrUrl === 'string'
          ? await import(scriptModuleOrUrl)
          : scriptModuleOrUrl;
        exportedHandlers = module && (module.default || module);
      }

      const triggers = sceneJson.triggers || {};
      for (const [triggerKey, fnName] of Object.entries(triggers)) {
        const handler = exportedHandlers ? exportedHandlers[fnName] : null;
        if (typeof handler !== 'function') {
          throw new Error(`触发器 "${triggerKey}" 引用了不存在的函数 "${fnName}"`);
        }
        this.scriptHandlers.set(triggerKey, handler);
      }

      this.world.triggers = new Map(Object.entries(triggers));
      return this;
    }

    get seq() {
      return this.world ? this.world.seq : 0;
    }

    bumpSeq(kind, detail) {
      if (!this.world) return;
      this.world.seq += 1;
      const entry = { seq: this.world.seq, kind, detail, ts: Date.now() };
      this.world.eventLog.push(entry);
      this.onEvent('state_changed', entry);
    }

    resolveTile(tileIdOrPos) {
      if (!this.world) return null;
      if (typeof tileIdOrPos === 'string') {
        return getTileView(this.world, tileIdOrPos);
      }
      if (tileIdOrPos && typeof tileIdOrPos.x === 'number' && typeof tileIdOrPos.y === 'number') {
        const ids = this.world.cells[tileIdOrPos.y] && this.world.cells[tileIdOrPos.y][tileIdOrPos.x];
        if (!ids || ids.length === 0) return null;
        return getTileView(this.world, ids[ids.length - 1]);
      }
      return null;
    }

    async invokeTrigger(triggerKey, tileIdOrPos, agentId, payload = {}) {
      const handler = this.scriptHandlers.get(triggerKey);
      if (!handler) throw new Error(`未知触发器: "${triggerKey}"`);
      const tile = this.resolveTile(tileIdOrPos);
      if (!tile) throw new Error(`找不到目标 tile: ${JSON.stringify(tileIdOrPos)}`);
      const agent = this.agentRegistry && this.agentRegistry.getAgent
        ? this.agentRegistry.getAgent(agentId)
        : null;
      if (!agent) throw new Error(`找不到触发 Agent: "${agentId}"`);
      const context = this.createContext(tile, agent);
      return handler(context, tile, agent, payload);
    }

    createContext(currentTile, currentAgent) {
      const engine = this;
      const world = this.world;
      const getTile = (tileId) => getTileView(world, tileId);

      return {
        sceneId: world.sceneId,
        get seq() {
          return world.seq;
        },
        tile: currentTile,
        agent: currentAgent,
        world: {
          getTileById(tileId) {
            return getTile(tileId);
          },
          getTilesAt(x, y) {
            return world.getTilesAt(x, y);
          },
          getSpacePath(areaId) {
            return world.getSpacePath(areaId);
          },
          getCell(x, y) {
            return getCellView(world, x, y);
          },
          setTileState(tileId, nextState) {
            const tile = getTile(tileId);
            if (!tile) return false;
            getRuntime(world, tile.id).state = nextState;
            engine.bumpSeq('tile_state', { tileId: tile.id, state: nextState });
            return true;
          },
          setTileAttr(tileId, attrKey, value) {
            const tile = getTile(tileId);
            if (!tile) return false;
            getRuntime(world, tile.id).attrsOverride[attrKey] = value;
            engine.bumpSeq('tile_attr', { tileId: tile.id, attrKey, value });
            return true;
          },
          setTileNote(tileId, noteText) {
            const tile = getTile(tileId);
            if (!tile) return false;
            getRuntime(world, tile.id).notes.push(String(noteText));
            engine.bumpSeq('tile_note', { tileId: tile.id, note: String(noteText) });
            return true;
          },
          moveTile(tileId, toX, toY) {
            const tile = getTile(tileId);
            if (!tile) return false;
            if (!inBounds(world, toX, toY)) return false;
            const from = tile.pos;
            const fromList = world.cells[from.y][from.x];
            const index = fromList.indexOf(tile.id);
            if (index !== -1) fromList.splice(index, 1);
            world.cells[toY][toX].push(tile.id);
            world.instances.get(tile.id).pos = { x: toX, y: toY };
            engine.bumpSeq('tile_move', {
              tileId: tile.id,
              from: [from.x, from.y],
              to: [toX, toY],
            });
            return true;
          },
        },
        agents: {
          get(id) {
            return engine.agentRegistry && engine.agentRegistry.getAgent
              ? engine.agentRegistry.getAgent(id)
              : null;
          },
          getAll() {
            return engine.agentRegistry && engine.agentRegistry.getAllAgents
              ? engine.agentRegistry.getAllAgents()
              : [];
          },
          hasItem(id, itemId) {
            return engine.agentRegistry && engine.agentRegistry.hasItem
              ? engine.agentRegistry.hasItem(id, itemId)
              : false;
          },
          consumeItem(id, itemId) {
            const ok = engine.agentRegistry && engine.agentRegistry.consumeItem
              ? engine.agentRegistry.consumeItem(id, itemId)
              : false;
            if (ok) engine.bumpSeq('agent_consume_item', { agentId: id, itemId });
            return ok;
          },
          giveItem(id, itemId) {
            const ok = engine.agentRegistry && engine.agentRegistry.giveItem
              ? engine.agentRegistry.giveItem(id, itemId)
              : false;
            if (ok) engine.bumpSeq('agent_give_item', { agentId: id, itemId });
            return ok;
          },
        },
        emit(eventName, payload) {
          engine.onEvent(eventName, {
            ...(payload || {}),
            seq: world.seq,
          });
        },
      };
    }
  }

  return {
    SceneTriggerEngine,
    hydrateScene,
    validateScene,
    normalizeAttributeSchema,
    normalizeSemanticLayers,
    buildDefaults,
    VERSION,
  };
});
