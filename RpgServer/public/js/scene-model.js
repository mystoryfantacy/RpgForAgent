/* global globalThis */
/**
 * Reverie Scene Model
 * ------------------------------------------------------------
 * 纯数据层：不依赖 DOM、Phaser 或任何编辑器 UI。
 * 浏览器里挂到 window.SceneModel；Node 里 module.exports。
 *
 * 一个场景项目由四份数据组成：
 *   scene.json      语义地图（space / objects / tiles / grid / semantic_layers / triggers）
 *   tilemap.json    视觉地图（Tiled 兼容的 tilelayer + tilesets）
 *   physics.json    物理地图（分层的 rect / polygon / circle 碰撞区域）
 *   interactions.mjs 交互脚本
 *
 * 这个模块负责读取、编辑、校验和序列化这四份数据。编辑器和预览器都可以使用，
 * 玩家的游玩页面不会加载它。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SceneModel = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MODEL_VERSION = '1.0.0';
  const LAYER_MODES = ['slice', 'map', 'enum', 'flat'];
  const LAYER_MODE_LABELS = {
    slice: '区域填充 slice',
    map: '逐格放置 map',
    enum: '坐标枚举 enum',
    flat: '整图展开 flat',
  };
  const MODE_TO_CHINESE = {
    slice: '区域填充',
    map: '逐格放置',
    enum: '坐标枚举',
    flat: '整图展开',
  };
  const DEFAULT_COLORS = [
    '#ff7b72',
    '#ffd166',
    '#8ef2a6',
    '#63d8ff',
    '#c792ea',
    '#ff9f43',
    '#4dd0e1',
    '#f78fb3',
  ];
  const DEFAULT_SCRIPT = `// 场景交互脚本。
// 契约：fn(context, tile, agent, payload?)。
// 场景 JSON 的 triggers 只声明 "trg0": "f0" 这样的映射。

export default {
  async f0(context, tile, agent, payload = {}) {
    context.emit('feedback', {
      agentId: agent.id,
      pos: tile.pos,
      tileId: tile.id,
      text: \`\${agent.name} 打量了一下\${tile.name}。\`,
    });
    return { ok: true, tileId: tile.id };
  },
};
`;

  const DEFAULT_SCHEMA = {
    cln: { type: 'bool', default: false },
    plv: { type: 'int|max', default: 1 },
    mv: { type: 'bool', default: false },
    blk: { type: 'enum', values: ['none', 'h', 'v', 'hv'], default: 'none' },
    rlayer: { type: 'int', values: [1, 2, 3], default: 1 },
    trg: { type: 'string[]', default: [] },
    ctn: { type: 'bool', default: false },
    col: { type: 'string', default: '' },
  };

  function clone(value) {
    if (value === undefined) return undefined;
    if (typeof structuredClone === 'function') return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
  }

  function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function coordKey(x, y) {
    return `${Number(x)},${Number(y)}`;
  }

  function parseKey(key) {
    const match = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(String(key));
    if (!match) return null;
    return { x: Number(match[1]), y: Number(match[2]) };
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function deepEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // -------------------------------------------------------------------------
  // 几何与物理区域
  // -------------------------------------------------------------------------

  function pointInPolygon(px, py, points) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const xi = Number(points[i][0]);
      const yi = Number(points[i][1]);
      const xj = Number(points[j][0]);
      const yj = Number(points[j][1]);
      const intersects = (yi > py) !== (yj > py) &&
        px < ((xj - xi) * (py - yi)) / (yj - yi || Number.EPSILON) + xi;
      if (intersects) inside = !inside;
    }
    return inside;
  }

  function segmentIntersects(a, b, c, d) {
    const cross = (p, q, r) =>
      (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = cross(c, d, a);
    const d2 = cross(c, d, b);
    const d3 = cross(a, b, c);
    const d4 = cross(a, b, d);
    return (
      ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
      ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
    );
  }

  function polygonCellIntersects(points, x, y) {
    const x0 = x;
    const y0 = y;
    const x1 = x + 1;
    const y1 = y + 1;
    const corners = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    for (const point of points) {
      const px = Number(point[0]);
      const py = Number(point[1]);
      if (px >= x0 && px <= x1 && py >= y0 && py <= y1) return true;
    }
    for (const corner of corners) {
      if (pointInPolygon(corner[0], corner[1], points)) return true;
    }
    const cellEdges = [
      [[x0, y0], [x1, y0]],
      [[x1, y0], [x1, y1]],
      [[x1, y1], [x0, y1]],
      [[x0, y1], [x0, y0]],
    ];
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      for (const edge of cellEdges) {
        if (segmentIntersects(a, b, edge[0], edge[1])) return true;
      }
    }
    return false;
  }

  function circleCellIntersects(shape, x, y) {
    const cx = Number(shape.x);
    const cy = Number(shape.y);
    const radius = Math.max(0, Number(shape.radius));
    const nearestX = clamp(cx, x, x + 1);
    const nearestY = clamp(cy, y, y + 1);
    const dx = cx - nearestX;
    const dy = cy - nearestY;
    return dx * dx + dy * dy <= radius * radius;
  }

  function shapeBounds(shape) {
    if (!shape) return null;
    if (shape.type === 'rect') {
      const x = Math.min(Number(shape.x), Number(shape.x) + Number(shape.w));
      const y = Math.min(Number(shape.y), Number(shape.y) + Number(shape.h));
      return {
        x,
        y,
        w: Math.abs(Number(shape.w)),
        h: Math.abs(Number(shape.h)),
      };
    }
    if (shape.type === 'circle') {
      const r = Math.max(0, Number(shape.radius));
      return { x: Number(shape.x) - r, y: Number(shape.y) - r, w: r * 2, h: r * 2 };
    }
    if (shape.type === 'polygon' && Array.isArray(shape.points) && shape.points.length >= 3) {
      const xs = shape.points.map((p) => Number(p[0]));
      const ys = shape.points.map((p) => Number(p[1]));
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      return { x: minX, y: minY, w: Math.max(...xs) - minX, h: Math.max(...ys) - minY };
    }
    return null;
  }

  function shapeCells(shape, gridWidth, gridHeight) {
    const cells = new Set();
    const bounds = shapeBounds(shape);
    if (!bounds) return cells;
    const startX = Math.max(0, Math.floor(bounds.x));
    const startY = Math.max(0, Math.floor(bounds.y));
    const endX = Math.min(gridWidth - 1, Math.ceil(bounds.x + bounds.w) - 1);
    const endY = Math.min(gridHeight - 1, Math.ceil(bounds.y + bounds.h) - 1);
    for (let y = startY; y <= endY; y += 1) {
      for (let x = startX; x <= endX; x += 1) {
        let hit = false;
        if (shape.type === 'rect') {
          const rx0 = Math.min(Number(shape.x), Number(shape.x) + Number(shape.w));
          const ry0 = Math.min(Number(shape.y), Number(shape.y) + Number(shape.h));
          const rx1 = rx0 + Math.abs(Number(shape.w));
          const ry1 = ry0 + Math.abs(Number(shape.h));
          hit = rx0 < x + 1 && rx1 > x && ry0 < y + 1 && ry1 > y;
        } else if (shape.type === 'circle') {
          hit = circleCellIntersects(shape, x, y);
        } else if (shape.type === 'polygon') {
          hit = polygonCellIntersects(shape.points, x, y);
        }
        if (hit) cells.add(coordKey(x, y));
      }
    }
    return cells;
  }

  /** 把 physics.json 里的形状展开成被覆盖的格子集合。 */
  function physicsBlockedCells(physics, gridWidth, gridHeight, layerFilter) {
    const blocked = new Map(); // key -> Set(layerId)
    const shapes = (physics && Array.isArray(physics.shapes)) ? physics.shapes : [];
    for (const shape of shapes) {
      if (!shape || shape.enabled === false) continue;
      if (layerFilter && !layerFilter(shape.layer)) continue;
      const cells = shapeCells(shape, gridWidth, gridHeight);
      for (const key of cells) {
        if (!blocked.has(key)) blocked.set(key, new Set());
        blocked.get(key).add(shape.layer);
      }
    }
    return blocked;
  }

  // -------------------------------------------------------------------------
  // 项目规范化
  // -------------------------------------------------------------------------

  function normalizeTileset(tileset, index) {
    const tilewidth = Number(tileset.tilewidth) || 32;
    const tileheight = Number(tileset.tileheight) || tilewidth;
    const imagewidth = Number(tileset.imagewidth) || 0;
    const imageheight = Number(tileset.imageheight) || 0;
    const margin = Number(tileset.margin) || 0;
    const spacing = Number(tileset.spacing) || 0;
    const columns = Number(tileset.columns) ||
      Math.max(1, Math.floor((imagewidth - margin * 2 + spacing) / (tilewidth + spacing)));
    const rows = Number(tileset.rows) ||
      Math.max(1, Math.floor((imageheight - margin * 2 + spacing) / (tileheight + spacing)));
    const tilecount = Number(tileset.tilecount) || columns * rows;
    return {
      firstgid: Number(tileset.firstgid) || 1,
      name: String(tileset.name || `tileset_${index}`),
      image: String(tileset.image || ''),
      url: String(tileset.url || ''),
      imagewidth,
      imageheight,
      tilewidth,
      tileheight,
      columns,
      rows,
      tilecount,
      margin,
      spacing,
    };
  }

  function normalizeTilemap(tilemap, width, height) {
    const next = isObject(tilemap) ? clone(tilemap) : {};
    next.width = Number(next.width) || width;
    next.height = Number(next.height) || height;
    next.tilewidth = Number(next.tilewidth) || 32;
    next.tileheight = Number(next.tileheight) || 32;
    next.orientation = next.orientation || 'orthogonal';
    next.renderorder = next.renderorder || 'right-down';
    next.infinite = false;
    next.type = 'map';
    next.version = next.version || '1.9';
    next.tiledversion = next.tiledversion || '1.9.2';
    next.layers = Array.isArray(next.layers) ? next.layers : [];
    next.tilesets = (Array.isArray(next.tilesets) ? next.tilesets : [])
      .map(normalizeTileset)
      .sort((a, b) => a.firstgid - b.firstgid);
    next.nextlayerid = Math.max(
      Number(next.nextlayerid) || 1,
      ...next.layers.map((layer) => (Number(layer.id) || 0) + 1),
    );
    next.nextobjectid = Number(next.nextobjectid) || 1;
    next.compressionlevel = -1;
    let id = 1;
    for (const layer of next.layers) {
      layer.id = Number(layer.id) || id;
      id = Math.max(id, layer.id + 1);
      layer.type = layer.type || 'tilelayer';
      layer.x = 0;
      layer.y = 0;
      layer.width = next.width;
      layer.height = next.height;
      layer.opacity = layer.opacity === undefined ? 1 : Number(layer.opacity);
      layer.visible = layer.visible !== false;
      if (!Array.isArray(layer.data) || layer.data.length !== next.width * next.height) {
        const data = new Array(next.width * next.height).fill(0);
        if (Array.isArray(layer.data)) {
          for (let i = 0; i < Math.min(layer.data.length, data.length); i += 1) {
            data[i] = Number(layer.data[i]) || 0;
          }
        }
        layer.data = data;
      }
    }
    return next;
  }

  function normalizePhysics(physics) {
    const next = isObject(physics) ? clone(physics) : {};
    next.schema_version = next.schema_version || '1.0.0';
    next.layers = (Array.isArray(next.layers) && next.layers.length
      ? next.layers
      : [{ id: 'solid', name: '实体碰撞', order: 0, visible: true, color: DEFAULT_COLORS[0], collides_with: ['solid'] }]
    ).map((layer, index) => ({
      id: String(layer.id || `psl${index}`),
      name: String(layer.name || layer.id || `物理层 ${index + 1}`),
      order: Number.isInteger(layer.order) ? layer.order : index,
      visible: layer.visible !== false,
      color: layer.color || DEFAULT_COLORS[index % DEFAULT_COLORS.length],
      collides_with: Array.isArray(layer.collides_with) ? layer.collides_with.map(String) : [String(layer.id || `psl${index}`)],
    })).sort((a, b) => a.order - b.order);
    const ids = new Set(next.layers.map((layer) => layer.id));
    for (const layer of next.layers) {
      layer.collides_with = layer.collides_with.filter((id) => ids.has(id));
      if (!layer.collides_with.includes(layer.id)) layer.collides_with.push(layer.id);
    }
    next.default_layer = ids.has(next.default_layer) ? next.default_layer : next.layers[0].id;
    next.shapes = (Array.isArray(next.shapes) ? next.shapes : []).map((shape, index) => ({
      id: String(shape.id || `ps${index}`),
      layer: ids.has(shape.layer) ? shape.layer : next.default_layer,
      type: ['rect', 'polygon', 'circle'].includes(shape.type) ? shape.type : 'rect',
      name: String(shape.name || ''),
      enabled: shape.enabled !== false,
      color: shape.color || '',
      x: Number(shape.x) || 0,
      y: Number(shape.y) || 0,
      w: Number(shape.w) || 0,
      h: Number(shape.h) || 0,
      radius: Number(shape.radius) || 0,
      points: Array.isArray(shape.points)
        ? shape.points.map((point) => [Number(point[0]) || 0, Number(point[1]) || 0])
        : [],
    }));
    return next;
  }

  function synthesizeSemanticLayers(scene) {
    if (Array.isArray(scene.semantic_layers) && scene.semantic_layers.length > 0) {
      scene.semantic_layers = scene.semantic_layers
        .map((layer, index) => ({
          id: String(layer.id || `sl${index}`),
          name: String(layer.name || `语义层 ${index + 1}`),
          mode: LAYER_MODES.includes(layer.mode) ? layer.mode : 'map',
          order: Number.isInteger(layer.order) ? layer.order : index,
          visible: layer.visible !== false,
          overrides: isObject(layer.overrides) ? clone(layer.overrides) : {},
        }))
        .sort((a, b) => a.order - b.order);
      scene.semantic_layers.forEach((layer, index) => { layer.order = index; });
      return;
    }
    const layers = [];
    let current = null;
    let lastMode = null;
    let counter = 0;
    for (const [key, op] of Object.entries(scene.grid || {})) {
      const mode = LAYER_MODES.includes(op.type) ? op.type : 'map';
      if (!current || mode !== lastMode) {
        current = {
          id: `sl${counter}`,
          name: `${MODE_TO_CHINESE[mode] || mode} ${counter + 1}`,
          mode,
          order: layers.length,
          visible: true,
          overrides: {},
        };
        counter += 1;
        layers.push(current);
        lastMode = mode;
      }
      op.layer = current.id;
    }
    scene.semantic_layers = layers;
  }

  const ACTION_LABELS = {
    inspect: '查看',
    look: '观察',
    open: '打开',
    close: '关闭',
    sit: '坐下',
    stand: '起身',
    take: '拿取',
    put: '放下',
    use: '使用',
    rest: '休息',
    sleep: '睡觉',
    eat: '吃',
    drink: '喝',
    read: '阅读',
    push: '推',
    pull: '拉',
    turn: '转动',
    toggle: '切换',
    knock: '敲门',
    wash: '清洗',
    cook: '烹饪',
    search: '搜索',
    listen: '听',
    talk: '交谈',
    give: '给予',
    buy: '购买',
    pay: '付款',
  };

  function actionLabel(action) {
    return ACTION_LABELS[action] || action;
  }

  function findFunctionBody(source, fnName) {
    const pattern = new RegExp(`(?:^|[^\\w$])${fnName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\([^)]*\\)\\s*\\{`, 'm');
    const match = pattern.exec(source);
    if (!match) return '';
    let index = match.index + match[0].length;
    let depth = 1;
    const start = index;
    while (index < source.length && depth > 0) {
      const char = source[index];
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      index += 1;
    }
    return source.slice(start, index - 1);
  }

  /**
   * 从交互脚本里提取 action 字符串，补全预览菜单项。
   * 例如脚本里出现 actionOf(payload) === 'open'，菜单就会自动多一个“打开”。
   * 只对自动生成的 interaction_meta 生效，不覆盖用户在编辑器里手写的菜单。
   */
  function enrichInteractionMeta(scene, script) {
    if (!script || typeof script !== 'string') return scene;
    for (const [key, fnName] of Object.entries(scene.triggers || {})) {
      const meta = scene.interaction_meta[key];
      if (!meta) continue;
      const auto = meta.auto === true ||
        !meta.actions ||
        meta.actions.length === 0 ||
        String(meta.desc || '').startsWith('脚本函数 ');
      if (!auto) continue;
      const body = findFunctionBody(script, fnName);
      if (!body) continue;
      const actions = [];
      const seen = new Set();
      const add = (action) => {
        if (!action || seen.has(action)) return;
        seen.add(action);
        actions.push({ action, label: actionLabel(action) });
      };
      const actionRegex = /(?:actionOf\s*\(\s*payload\s*\)|payload\s*\.\s*action)\s*===\s*['"]([^'"]+)['"]/g;
      let match;
      while ((match = actionRegex.exec(body))) add(match[1]);
      const directRegex = /action\s*===\s*['"]([^'"]+)['"]/g;
      while ((match = directRegex.exec(body))) add(match[1]);
      add('inspect');
      if (actions.length > 1 || (meta.actions || []).length <= 1) {
        meta.actions = actions;
      }
      delete meta.auto;
    }
    return scene;
  }

  function normalizeScene(scene, width, height, projectName) {
    const next = isObject(scene) ? clone(scene) : {};
    next.scene_id = next.scene_id || 'scene_01';
    next.version = next.version || '0.1.0';
    next.attribute_schema = next.attribute_schema || 'default_attrs_v1';
    next.grid_meta = {
      w: Number(next.grid_meta && next.grid_meta.w) || width || 20,
      h: Number(next.grid_meta && next.grid_meta.h) || height || 15,
    };
    next.space = isObject(next.space) ? next.space : { zone0: [projectName || '新场景'] };
    if (Object.keys(next.space).length === 0) next.space = { zone0: [projectName || '新场景'] };
    next.objects = isObject(next.objects) ? next.objects : {};
    next.tiles = isObject(next.tiles) ? next.tiles : {};
    next.items = isObject(next.items) ? next.items : {};
    next.triggers = isObject(next.triggers) ? next.triggers : {};
    next.interaction_meta = isObject(next.interaction_meta) ? next.interaction_meta : {};
    next.cell_areas = isObject(next.cell_areas) ? next.cell_areas : {};
    next.grid = isObject(next.grid) ? next.grid : {};
    for (const object of Object.values(next.objects)) {
      if (!isObject(object)) continue;
      object.attributes = isObject(object.attributes) ? object.attributes : {};
      object.notes = Array.isArray(object.notes) ? object.notes : [];
    }
    for (const tile of Object.values(next.tiles)) {
      if (!isObject(tile)) continue;
      tile.attributes = isObject(tile.attributes) ? tile.attributes : {};
      tile.affordances = Array.isArray(tile.affordances) ? tile.affordances : [];
    }
    synthesizeSemanticLayers(next);
    // 为已存在但没写 meta 的触发器补一条默认交互项，方便预览菜单直接使用。
    const triggerLabels = new Map();
    const triggerNotes = new Map();
    for (const object of Object.values(next.objects)) {
      if (!object || !isObject(object.attributes)) continue;
      for (const key of object.attributes.trg || []) {
        if (!triggerLabels.has(key)) triggerLabels.set(key, object.name);
        if (!triggerNotes.has(key) && Array.isArray(object.notes) && object.notes[0]) triggerNotes.set(key, object.notes[0]);
      }
    }
    for (const [tileId, tile] of Object.entries(next.tiles)) {
      if (!tile || !isObject(tile.attributes)) continue;
      const object = next.objects[tile.obj_id];
      for (const key of tile.attributes.trg || []) {
        if (!triggerLabels.has(key)) triggerLabels.set(key, object ? object.name : tileId);
        if (!triggerNotes.has(key) && object && Array.isArray(object.notes) && object.notes[0]) triggerNotes.set(key, object.notes[0]);
      }
    }
    for (const [key, fnName] of Object.entries(next.triggers)) {
      const label = triggerLabels.get(key) || key;
      if (!next.interaction_meta[key]) {
        next.interaction_meta[key] = {
          label,
          desc: triggerNotes.get(key) || '',
          actions: [{ action: 'inspect', label: '查看' }],
          auto: true,
        };
      } else if (!next.interaction_meta[key].label || next.interaction_meta[key].label === key) {
        next.interaction_meta[key].label = label;
      }
    }
    return next;
  }

  function normalizeConfig(config, scene, width, height) {
    const next = isObject(config) ? clone(config) : {};
    const id = String(next.id || 'scene');
    next.id = id;
    next.name = String(next.name || id);
    next.subtitle = String(next.subtitle || '');
    next.description = String(next.description || '');
    next.assetsDir = String(next.assetsDir || id);
    next.semantic = next.semantic || 'scene.json';
    next.attributeSchema = next.attributeSchema || '/schemas/default_attrs_v1.json';
    next.perceptionConfig = next.perceptionConfig || '/schemas/perception_config.json';
    next.interactions = next.interactions || 'interactions.mjs';
    next.tilemap = next.tilemap || 'tilemap/tilemap.json';
    next.physics = next.physics || 'physics.json';
    next.agentsDir = next.agentsDir || 'agents';
    next.spriteFrames = next.spriteFrames || '/assets/village/agents/sprite.json';
    next.renderLayers = Array.isArray(next.renderLayers) ? next.renderLayers : [];
    next.tilesets = Array.isArray(next.tilesets) ? next.tilesets : [];
    next.agentOrder = Array.isArray(next.agentOrder) ? next.agentOrder : [];
    next.autoZoom = next.autoZoom !== false;
    next.cameraBackground = next.cameraBackground || '#101a14';
    next.isDefault = Boolean(next.isDefault);
    next.status = next.status === 'published' ? 'published' : 'draft';
    next.published = next.status === 'published';
    next.perception = { radius: Number(next.perception && next.perception.radius) || 7 };
    next.tileSize = Number(next.tileSize) || 32;
    return next;
  }

  function normalizeProject(project) {
    const input = isObject(project) ? clone(project) : {};
    const width = Number(input.width) || Number(input.scene && input.scene.grid_meta && input.scene.grid_meta.w) || 20;
    const height = Number(input.height) || Number(input.scene && input.scene.grid_meta && input.scene.grid_meta.h) || 15;
    const scene = normalizeScene(input.scene, width, height, input.config && input.config.name);
    const script = String(input.script === undefined ? input.scriptText || DEFAULT_SCRIPT : input.script);
    enrichInteractionMeta(scene, script);
    const tilemap = normalizeTilemap(input.tilemap, scene.grid_meta.w, scene.grid_meta.h);
    const physics = normalizePhysics(input.physics);
    const config = normalizeConfig(input.config, scene, scene.grid_meta.w, scene.grid_meta.h);
    if (!config.renderLayers.length) {
      config.renderLayers = tilemap.layers.map((layer) => layer.name);
    }
    // config.tilesets 与 tilemap.tilesets 同步；config 里存 URL，tilemap 里存截图元数据。
    const urlByName = new Map();
    for (const tileset of config.tilesets) {
      if (tileset && tileset.name) urlByName.set(tileset.name, tileset.url || tileset.image || '');
    }
    for (const tileset of tilemap.tilesets) {
      if (!tileset.url && urlByName.has(tileset.name)) tileset.url = urlByName.get(tileset.name);
    }
    config.tilesets = tilemap.tilesets.map((tileset) => ({
      name: tileset.name,
      url: tileset.url || '',
    })).filter((tileset) => tileset.url);
    return {
      config,
      scene,
      tilemap,
      physics,
      script,
      agents: Array.isArray(input.agents) ? clone(input.agents) : [],
      schema: isObject(input.schema) && Object.keys(input.schema).length ? clone(input.schema) : clone(DEFAULT_SCHEMA),
      perceptionConfig: isObject(input.perceptionConfig) ? clone(input.perceptionConfig) : null,
      assets: isObject(input.assets) ? clone(input.assets) : {},
      capabilities: isObject(input.capabilities) ? clone(input.capabilities) : {},
      meta: isObject(input.meta) ? clone(input.meta) : {},
    };
  }

  function createEmptyProject(options = {}) {
    const id = String(options.id || 'new_scene');
    const name = String(options.name || '新场景');
    const width = clamp(Number(options.width) || 20, 1, 200);
    const height = clamp(Number(options.height) || 15, 1, 200);
    const tileSize = Number(options.tileSize) || 32;
    const tilemap = normalizeTilemap({
      width,
      height,
      tilewidth: tileSize,
      tileheight: tileSize,
      layers: [
        { id: 1, name: 'Ground', data: new Array(width * height).fill(0) },
        { id: 2, name: 'Objects', data: new Array(width * height).fill(0) },
        { id: 3, name: 'Foreground', data: new Array(width * height).fill(0) },
      ],
      tilesets: [],
    }, width, height);
    const scene = normalizeScene({
      scene_id: `${id}_01`,
      version: '0.1.0',
      attribute_schema: 'default_attrs_v1',
      space: { zone0: [name] },
      objects: {
        obj0: { name: '地面', attributes: {}, notes: [] },
      },
      tiles: {
        tl0: { obj_id: 'obj0', area: 'zone0', attributes: {}, affordances: [] },
      },
      items: {},
      triggers: {},
      interaction_meta: {},
      cell_areas: {},
      grid: {
        g0: { type: 'slice', layer: 'sl0', idx: { x: [0, width], y: [0, height] }, fill: ['tl0'] },
      },
      semantic_layers: [
        { id: 'sl0', name: '地面', mode: 'slice', order: 0, visible: true, overrides: {} },
        { id: 'sl1', name: '物体', mode: 'map', order: 1, visible: true, overrides: {} },
      ],
      grid_meta: { w: width, h: height },
    }, width, height, name);
    const physics = normalizePhysics({
      layers: [
        { id: 'solid', name: '实体碰撞', order: 0, visible: true, color: '#ff7b72', collides_with: ['solid', 'furniture'] },
        { id: 'furniture', name: '家具碰撞', order: 1, visible: true, color: '#ffd166', collides_with: ['solid', 'furniture'] },
        { id: 'trigger', name: '交互触发区', order: 2, visible: true, color: '#63d8ff', collides_with: [] },
      ],
      shapes: [],
    });
    const config = normalizeConfig({
      id,
      name,
      subtitle: '',
      description: '在编辑器中创建的新场景。',
      assetsDir: id,
      renderLayers: ['Ground', 'Objects', 'Foreground'],
      tilesets: [],
      autoZoom: true,
      status: 'draft',
      published: false,
      tileSize,
      perception: { radius: 7 },
    }, scene, width, height);
    return normalizeProject({
      config,
      scene,
      tilemap,
      physics,
      script: DEFAULT_SCRIPT,
      agents: options.agents || [],
      schema: clone(DEFAULT_SCHEMA),
    });
  }

  // -------------------------------------------------------------------------
  // SceneDocument
  // -------------------------------------------------------------------------

  class SceneDocument {
    constructor(project) {
      this.project = normalizeProject(project);
      this.schema = this.project.schema;
      this.attributes = Object.keys(this.schema || DEFAULT_SCHEMA);
      this.counters = { obj: 0, tl: 0, trg: 0, g: 0, sl: 0, ps: 0, psl: 0, action: 0 };
      this._refreshCounters();
    }

    _refreshCounters() {
      const scan = (prefix, ids) => {
        let max = -1;
        for (const id of ids) {
          const match = new RegExp(`^${prefix}(\\d+)$`).exec(id);
          if (match) max = Math.max(max, Number(match[1]));
        }
        this.counters[prefix] = max + 1;
      };
      scan('obj', Object.keys(this.scene.objects));
      scan('tl', Object.keys(this.scene.tiles));
      scan('trg', Object.keys(this.scene.triggers));
      scan('g', Object.keys(this.scene.grid));
      scan('sl', this.scene.semantic_layers.map((layer) => layer.id));
      scan('ps', this.physics.shapes.map((shape) => shape.id));
      scan('psl', this.physics.layers.map((layer) => layer.id));
    }

    nextId(prefix) {
      const base = prefix;
      let value = this.counters[base] || 0;
      const exists = () => {
        if (base === 'obj') return this.scene.objects[`${prefix}${value}`];
        if (base === 'tl') return this.scene.tiles[`${prefix}${value}`];
        if (base === 'trg') return this.scene.triggers[`${prefix}${value}`];
        if (base === 'g') return this.scene.grid[`${prefix}${value}`];
        if (base === 'sl') return this.scene.semantic_layers.find((layer) => layer.id === `${prefix}${value}`);
        if (base === 'ps') return this.physics.shapes.find((shape) => shape.id === `${prefix}${value}`);
        if (base === 'psl') return this.physics.layers.find((layer) => layer.id === `${prefix}${value}`);
        return null;
      };
      while (exists()) value += 1;
      this.counters[base] = value + 1;
      return `${prefix}${value}`;
    }

    // ---- 基本访问 --------------------------------------------------------

    get config() { return this.project.config; }
    get scene() { return this.project.scene; }
    get tilemap() { return this.project.tilemap; }
    get physics() { return this.project.physics; }
    get agents() { return this.project.agents; }
    get width() { return this.scene.grid_meta.w; }
    get height() { return this.scene.grid_meta.h; }
    get tileSize() { return Number(this.tilemap.tilewidth) || this.config.tileSize || 32; }
    get script() { return this.project.script; }
    setScript(text) { this.project.script = String(text); }
    get schemaDefaults() {
      const defaults = {};
      for (const [key, def] of Object.entries(this.schema || {})) {
        defaults[key] = def && Object.prototype.hasOwnProperty.call(def, 'default') ? clone(def.default) : undefined;
      }
      return defaults;
    }

    inBounds(x, y) {
      return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < this.width && y < this.height;
    }

    getObject(objId) {
      return this.scene.objects[objId] || null;
    }

    getTile(tileId) {
      return this.scene.tiles[tileId] || null;
    }

    tileAttributes(tileId) {
      const tile = this.getTile(tileId);
      if (!tile) return null;
      const object = this.getObject(tile.obj_id);
      return {
        ...this.schemaDefaults,
        ...(object && object.attributes ? clone(object.attributes) : {}),
        ...(tile.attributes ? clone(tile.attributes) : {}),
      };
    }

    tileName(tileId) {
      const tile = this.getTile(tileId);
      if (!tile) return tileId;
      const object = this.getObject(tile.obj_id);
      return object && object.name ? object.name : tileId;
    }

    listObjects() {
      return Object.entries(this.scene.objects).map(([id, object]) => ({ id, ...object }));
    }

    listTiles() {
      return Object.entries(this.scene.tiles).map(([id, tile]) => ({
        id,
        ...tile,
        name: this.tileName(id),
        attributes: this.tileAttributes(id),
      }));
    }

    // ---- 语义图层 --------------------------------------------------------

    get semanticLayers() {
      return this.scene.semantic_layers;
    }

    /** 展示顺序：上层在前。 */
    topDownSemanticLayers() {
      return [...this.semanticLayers].sort((a, b) => b.order - a.order);
    }

    /** 渲染/写入顺序：下层在前。 */
    bottomUpSemanticLayers() {
      return [...this.semanticLayers].sort((a, b) => a.order - b.order);
    }

    getSemanticLayer(layerId) {
      return this.semanticLayers.find((layer) => layer.id === layerId) || null;
    }

    addSemanticLayer(options = {}) {
      const mode = LAYER_MODES.includes(options.mode) ? options.mode : 'map';
      const layer = {
        id: this.nextId('sl'),
        name: String(options.name || MODE_TO_CHINESE[mode] || '语义层'),
        mode,
        order: 0,
        visible: true,
        overrides: {},
      };
      const sorted = this.bottomUpSemanticLayers();
      if (options.at === 'bottom') {
        this.semanticLayers.push(layer);
        sorted.unshift(layer);
      } else {
        this.semanticLayers.push(layer);
        sorted.push(layer);
      }
      sorted.forEach((item, index) => { item.order = index; });
      return layer;
    }

    deleteSemanticLayer(layerId) {
      const layer = this.getSemanticLayer(layerId);
      if (!layer) return false;
      this.scene.semantic_layers = this.semanticLayers.filter((item) => item.id !== layerId);
      for (const [key, op] of Object.entries(this.scene.grid)) {
        if (op.layer === layerId) delete this.scene.grid[key];
      }
      this.semanticLayers
        .sort((a, b) => a.order - b.order)
        .forEach((item, index) => { item.order = index; });
      return true;
    }

    moveSemanticLayer(layerId, delta) {
      const list = this.bottomUpSemanticLayers();
      const index = list.findIndex((layer) => layer.id === layerId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= list.length) return false;
      const [item] = list.splice(index, 1);
      list.splice(target, 0, item);
      list.forEach((layer, order) => { layer.order = order; });
      this.scene.semantic_layers = list;
      return true;
    }

    setSemanticLayer(layerId, patch) {
      const layer = this.getSemanticLayer(layerId);
      if (!layer) return false;
      if (patch.name !== undefined) layer.name = String(patch.name);
      if (patch.visible !== undefined) layer.visible = Boolean(patch.visible);
      return true;
    }

    getLayerOps(layerId) {
      return Object.entries(this.scene.grid)
        .filter(([, op]) => op.layer === layerId)
        .map(([id, op]) => ({ id, ...clone(op) }));
    }

    addGridOp(layerId, op) {
      const layer = this.getSemanticLayer(layerId);
      if (!layer) throw new Error(`不存在语义图层 ${layerId}`);
      const id = this.nextId('g');
      const entry = clone(op);
      entry.layer = layerId;
      entry.type = LAYER_MODES.includes(entry.type) ? entry.type : layer.mode;
      this.scene.grid[id] = entry;
      layer.mode = entry.type;
      return id;
    }

    deleteGridOp(opId) {
      if (!this.scene.grid[opId]) return false;
      delete this.scene.grid[opId];
      return true;
    }

    static opFillsCell(op, x, y) {
      if (!op) return false;
      if (op.type === 'slice') {
        const [x0, x1] = op.idx.x;
        const [y0, y1] = op.idx.y;
        return x >= x0 && x < x1 && y >= y0 && y < y1;
      }
      if (op.type === 'enum') {
        return op.idx.some((pair) => pair[0] === x && pair[1] === y);
      }
      if (op.type === 'map') {
        return Array.isArray(op.map && op.map[coordKey(x, y)]);
      }
      if (op.type === 'flat') {
        if (op.order === 'row_major_yx') {
          return Boolean(op.fill[y] && op.fill[y][x]);
        }
        return Boolean(op.fill[x] && op.fill[x][y]);
      }
      return false;
    }

    /** 返回某个语义图层在 (x,y) 的 tileId 列表（不含 override）。 */
    baseStackAt(layerId, x, y) {
      const result = [];
      for (const [opId, op] of Object.entries(this.scene.grid)) {
        if (op.layer !== layerId) continue;
        if (!SceneDocument.opFillsCell(op, x, y)) continue;
        let fill = null;
        if (op.type === 'map') fill = op.map[coordKey(x, y)];
        else fill = op.fill;
        if (Array.isArray(fill)) result.push(...fill);
      }
      return result;
    }

    layerStackAt(layerId, x, y) {
      const layer = this.getSemanticLayer(layerId);
      if (!layer) return [];
      const key = coordKey(x, y);
      if (Object.prototype.hasOwnProperty.call(layer.overrides || {}, key)) {
        return (layer.overrides[key] || []).slice();
      }
      return this.baseStackAt(layerId, x, y);
    }

    hasOverride(layerId, x, y) {
      const layer = this.getSemanticLayer(layerId);
      return Boolean(layer && Object.prototype.hasOwnProperty.call(layer.overrides || {}, coordKey(x, y)));
    }

    setLayerStack(layerId, x, y, fill) {
      const layer = this.getSemanticLayer(layerId);
      if (!layer) return false;
      if (!layer.overrides) layer.overrides = {};
      layer.overrides[coordKey(x, y)] = fill.slice();
      return true;
    }

    clearLayerOverride(layerId, x, y) {
      const layer = this.getSemanticLayer(layerId);
      if (!layer || !layer.overrides) return false;
      delete layer.overrides[coordKey(x, y)];
      return true;
    }

    /**
     * 在某个语义图层的 (x,y) 放置一个 tile。
     * position='top' 放到该图层栈顶，'bottom' 放到底部，数字则插入指定下标。
     * 默认会做碰撞检查：cln=true 的 tile 会与相撞物理层上的区域/物体冲突。
     */
    paintSemanticTile(x, y, tileId, layerId, options = {}) {
      if (!this.inBounds(x, y)) return { ok: false, error: '坐标越界' };
      if (!this.getTile(tileId)) return { ok: false, error: `不存在的 tile: ${tileId}` };
      const layer = this.getSemanticLayer(layerId);
      if (!layer) return { ok: false, error: `不存在的语义图层: ${layerId}` };
      const stack = this.layerStackAt(layerId, x, y);
      const position = options.position === undefined ? 'top' : options.position;
      let index;
      if (position === 'bottom') index = 0;
      else if (position === 'top' || position === undefined) index = stack.length;
      else index = clamp(Number(position) || 0, 0, stack.length);
      if (options.checkCollision !== false) {
        const collision = this.wouldTileCollide(x, y, tileId, { ignore: options.ignore });
        if (collision.blocked) {
          return { ok: false, error: '碰撞冲突', reasons: collision.reasons };
        }
      }
      const fill = stack.slice();
      fill.splice(index, 0, tileId);
      this.setLayerStack(layerId, x, y, fill);
      return { ok: true, fill, layerId, index };
    }

    removeSemanticTile(layerId, x, y, index) {
      const stack = this.layerStackAt(layerId, x, y);
      if (index < 0 || index >= stack.length) return false;
      const fill = stack.slice();
      fill.splice(index, 1);
      this.setLayerStack(layerId, x, y, fill);
      return true;
    }

    reorderSemanticTile(layerId, x, y, fromIndex, toIndex) {
      const stack = this.layerStackAt(layerId, x, y);
      if (fromIndex < 0 || fromIndex >= stack.length) return false;
      const fill = stack.slice();
      const [item] = fill.splice(fromIndex, 1);
      fill.splice(clamp(toIndex, 0, fill.length), 0, item);
      this.setLayerStack(layerId, x, y, fill);
      return true;
    }

    moveSemanticTile(from, to) {
      if (!from || !to) return false;
      const tileId = this.layerStackAt(from.layerId, from.x, from.y)[from.index];
      if (!tileId) return false;
      const collision = this.wouldTileCollide(to.x, to.y, tileId);
      if (collision.blocked) return { ok: false, reasons: collision.reasons };
      this.removeSemanticTile(from.layerId, from.x, from.y, from.index);
      const targetStack = this.layerStackAt(to.layerId, to.x, to.y);
      const fill = targetStack.slice();
      fill.push(tileId);
      this.setLayerStack(to.layerId, to.x, to.y, fill);
      return true;
    }

    /** 用 slice 语义图层批量铺一块矩形。 */
    paintSemanticRect(layerId, x0, y0, x1, y1, tileIds) {
      const layer = this.getSemanticLayer(layerId);
      if (!layer) return { ok: false, error: '图层不存在' };
      const fill = Array.isArray(tileIds) ? tileIds : [tileIds].filter(Boolean);
      for (const tileId of fill) {
        if (!this.getTile(tileId)) return { ok: false, error: `不存在的 tile: ${tileId}` };
      }
      const minX = clamp(Math.min(x0, x1), 0, this.width - 1);
      const maxX = clamp(Math.max(x0, x1), 0, this.width - 1);
      const minY = clamp(Math.min(y0, y1), 0, this.height - 1);
      const maxY = clamp(Math.max(y0, y1), 0, this.height - 1);
      const collisions = [];
      for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
          for (const tileId of fill) {
            const result = this.paintSemanticTile(x, y, tileId, layerId);
            if (!result.ok) collisions.push({ x, y, tileId, reasons: result.reasons });
          }
        }
      }
      return { ok: collisions.length === 0, collisions, cells: (maxX - minX + 1) * (maxY - minY + 1) };
    }

    /** 某格从下到上的完整语义栈。 */
    getCellStack(x, y) {
      const result = [];
      for (const layer of this.bottomUpSemanticLayers()) {
        const fill = this.layerStackAt(layer.id, x, y);
        fill.forEach((tileId, index) => {
          const tile = this.getTile(tileId);
          result.push({
            layerId: layer.id,
            layerName: layer.name,
            layerMode: layer.mode,
            tileId,
            index,
            name: this.tileName(tileId),
            area: tile ? tile.area : null,
            areaPath: tile ? this.spacePath(tile.area) : [],
            attributes: this.tileAttributes(tileId),
          });
        });
      }
      return result;
    }

    spacePath(areaId) {
      const space = this.listSpaces().find((item) => item.id === areaId);
      return space ? space.path.slice() : (areaId ? [areaId] : []);
    }

    getCellStackTopDown(x, y) {
      return this.getCellStack(x, y).reverse();
    }

    // ---- 视觉图层 / 图集 ------------------------------------------------

    get visualLayers() {
      return this.tilemap.layers;
    }

    topDownVisualLayers() {
      return [...this.visualLayers].reverse();
    }

    getVisualLayer(layerId) {
      return this.visualLayers.find((layer) => String(layer.id) === String(layerId)) || null;
    }

    addVisualLayer(name, options = {}) {
      const maxId = this.visualLayers.reduce((max, layer) => Math.max(max, Number(layer.id) || 0), 0);
      const layer = {
        id: maxId + 1,
        name: String(name || `视觉层 ${this.visualLayers.length + 1}`),
        type: 'tilelayer',
        x: 0,
        y: 0,
        width: this.width,
        height: this.height,
        visible: true,
        opacity: 1,
        data: new Array(this.width * this.height).fill(0),
      };
      this.tilemap.nextlayerid = Math.max(Number(this.tilemap.nextlayerid) || 1, layer.id + 1);
      if (options.at === 'bottom') this.visualLayers.unshift(layer);
      else this.visualLayers.push(layer);
      this.syncRenderLayers();
      return layer;
    }

    deleteVisualLayer(layerId) {
      const index = this.visualLayers.findIndex((layer) => String(layer.id) === String(layerId));
      if (index < 0) return false;
      this.visualLayers.splice(index, 1);
      this.syncRenderLayers();
      return true;
    }

    moveVisualLayer(layerId, delta) {
      const index = this.visualLayers.findIndex((layer) => String(layer.id) === String(layerId));
      const target = index + delta;
      if (index < 0 || target < 0 || target >= this.visualLayers.length) return false;
      const [layer] = this.visualLayers.splice(index, 1);
      this.visualLayers.splice(target, 0, layer);
      this.syncRenderLayers();
      return true;
    }

    setVisualLayer(layerId, patch) {
      const layer = this.getVisualLayer(layerId);
      if (!layer) return false;
      if (patch.name !== undefined) layer.name = String(patch.name);
      if (patch.visible !== undefined) layer.visible = Boolean(patch.visible);
      if (patch.opacity !== undefined) layer.opacity = clamp(Number(patch.opacity), 0, 1);
      this.syncRenderLayers();
      return true;
    }

    syncRenderLayers() {
      this.config.renderLayers = this.visualLayers.map((layer) => layer.name);
    }

    setVisualTile(layerId, x, y, gid) {
      const layer = this.getVisualLayer(layerId);
      if (!layer || !this.inBounds(x, y)) return false;
      layer.data[y * this.width + x] = Number(gid) || 0;
      return true;
    }

    getVisualTile(layerId, x, y) {
      const layer = this.getVisualLayer(layerId);
      if (!layer || !this.inBounds(x, y)) return 0;
      return layer.data[y * this.width + x] || 0;
    }

    fillVisualRect(layerId, x0, y0, x1, y1, gid) {
      const layer = this.getVisualLayer(layerId);
      if (!layer) return 0;
      const minX = clamp(Math.min(x0, x1), 0, this.width - 1);
      const maxX = clamp(Math.max(x0, x1), 0, this.width - 1);
      const minY = clamp(Math.min(y0, y1), 0, this.height - 1);
      const maxY = clamp(Math.max(y0, y1), 0, this.height - 1);
      let changed = 0;
      for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
          const index = y * this.width + x;
          if (layer.data[index] !== gid) {
            layer.data[index] = Number(gid) || 0;
            changed += 1;
          }
        }
      }
      return changed;
    }

    floodFillVisual(layerId, x, y, gid) {
      const layer = this.getVisualLayer(layerId);
      if (!layer || !this.inBounds(x, y)) return 0;
      const target = layer.data[y * this.width + x] || 0;
      if (target === gid) return 0;
      const stack = [[x, y]];
      const seen = new Set();
      let changed = 0;
      while (stack.length) {
        const [cx, cy] = stack.pop();
        if (!this.inBounds(cx, cy)) continue;
        const index = cy * this.width + cx;
        if (seen.has(index)) continue;
        if ((layer.data[index] || 0) !== target) continue;
        seen.add(index);
        layer.data[index] = Number(gid) || 0;
        changed += 1;
        stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
      }
      return changed;
    }

    clearVisualLayer(layerId) {
      const layer = this.getVisualLayer(layerId);
      if (!layer) return false;
      layer.data.fill(0);
      return true;
    }

    tilesets() {
      return this.tilemap.tilesets;
    }

    tilesetSourceByName() {
      const map = new Map();
      for (const tileset of this.config.tilesets) {
        if (tileset && tileset.name) map.set(tileset.name, tileset.url || tileset.image || '');
      }
      for (const tileset of this.tilemap.tilesets) {
        if (!map.has(tileset.name)) map.set(tileset.name, tileset.url || tileset.image || '');
      }
      return map;
    }

    tileInfo(gid) {
      const value = Number(gid) || 0;
      if (!value) return null;
      const tilesets = [...this.tilemap.tilesets].sort((a, b) => a.firstgid - b.firstgid);
      let tileset = null;
      for (const candidate of tilesets) {
        if (candidate.firstgid <= value) tileset = candidate;
        else break;
      }
      if (!tileset) return null;
      const local = value - tileset.firstgid;
      if (local < 0 || local >= tileset.tilecount) return null;
      const columns = Math.max(1, tileset.columns);
      return {
        tileset,
        local,
        column: local % columns,
        row: Math.floor(local / columns),
        sx: tileset.margin + (local % columns) * (tileset.tilewidth + tileset.spacing),
        sy: tileset.margin + Math.floor(local / columns) * (tileset.tileheight + tileset.spacing),
        url: tileset.url || this.tilesetSourceByName().get(tileset.name) || '',
      };
    }

    addTileset(input) {
      const existing = this.tilemap.tilesets;
      const maxFirst = existing.reduce((max, tileset) => Math.max(max, tileset.firstgid + tileset.tilecount - 1), 0);
      const tileset = normalizeTileset({
        ...input,
        firstgid: Number(input.firstgid) || maxFirst + 1,
      }, existing.length);
      if (!tileset.name) throw new Error('tileset 需要 name');
      if (existing.some((item) => item.name === tileset.name)) {
        throw new Error(`tileset 已存在: ${tileset.name}`);
      }
      this.tilemap.tilesets.push(tileset);
      this.tilemap.tilesets.sort((a, b) => a.firstgid - b.firstgid);
      if (!this.config.tilesets.some((item) => item.name === tileset.name)) {
        this.config.tilesets.push({ name: tileset.name, url: tileset.url || tileset.image });
      }
      return tileset;
    }

    updateTileset(name, patch) {
      const tileset = this.tilemap.tilesets.find((item) => item.name === name);
      if (!tileset) return null;
      const previousName = tileset.name;
      Object.assign(tileset, patch);
      const next = normalizeTileset({ ...tileset, name: tileset.name }, 0);
      Object.assign(tileset, next);
      const configuration = this.config.tilesets.find((item) => item.name === previousName);
      if (configuration) {
        configuration.name = tileset.name;
        configuration.url = tileset.url || tileset.image || configuration.url;
      }
      return tileset;
    }

    removeTileset(name) {
      const index = this.tilemap.tilesets.findIndex((item) => item.name === name);
      if (index < 0) return false;
      this.tilemap.tilesets.splice(index, 1);
      this.config.tilesets = this.config.tilesets.filter((item) => item.name !== name);
      return true;
    }

    maxGid() {
      return this.tilemap.tilesets.reduce((max, tileset) => Math.max(max, tileset.firstgid + tileset.tilecount - 1), 0);
    }

    // ---- 物理层 ----------------------------------------------------------

    get physicsLayers() {
      return this.physics.layers;
    }

    topDownPhysicsLayers() {
      return [...this.physicsLayers].sort((a, b) => b.order - a.order);
    }

    bottomUpPhysicsLayers() {
      return [...this.physicsLayers].sort((a, b) => a.order - b.order);
    }

    getPhysicsLayer(layerId) {
      return this.physicsLayers.find((layer) => layer.id === layerId) || null;
    }

    addPhysicsLayer(input = {}) {
      const id = String(input.id || this.nextId('psl'));
      if (this.getPhysicsLayer(id)) throw new Error(`物理层已存在: ${id}`);
      const layer = {
        id,
        name: String(input.name || `物理层 ${this.physicsLayers.length + 1}`),
        order: this.physicsLayers.length,
        visible: input.visible !== false,
        color: input.color || DEFAULT_COLORS[this.physicsLayers.length % DEFAULT_COLORS.length],
        collides_with: Array.isArray(input.collides_with) ? input.collides_with.slice() : [id],
      };
      this.physicsLayers.push(layer);
      if (!layer.collides_with.includes(id)) layer.collides_with.push(id);
      return layer;
    }

    updatePhysicsLayer(layerId, patch) {
      const layer = this.getPhysicsLayer(layerId);
      if (!layer) return false;
      if (patch.name !== undefined) layer.name = String(patch.name);
      if (patch.color !== undefined) layer.color = String(patch.color);
      if (patch.visible !== undefined) layer.visible = Boolean(patch.visible);
      if (Array.isArray(patch.collides_with)) layer.collides_with = patch.collides_with.filter((id) => this.getPhysicsLayer(id));
      if (!layer.collides_with.includes(layerId)) layer.collides_with.push(layerId);
      return true;
    }

    deletePhysicsLayer(layerId) {
      if (this.physicsLayers.length <= 1) return false;
      this.physics.layers = this.physicsLayers.filter((layer) => layer.id !== layerId);
      this.physics.shapes = this.physics.shapes.filter((shape) => shape.layer !== layerId);
      for (const layer of this.physics.layers) {
        layer.collides_with = layer.collides_with.filter((id) => id !== layerId);
        if (!layer.collides_with.includes(layer.id)) layer.collides_with.push(layer.id);
      }
      if (this.physics.default_layer === layerId) this.physics.default_layer = this.physics.layers[0].id;
      this.physics.layers.forEach((layer, index) => { layer.order = index; });
      return true;
    }

    movePhysicsLayer(layerId, delta) {
      const list = this.bottomUpPhysicsLayers();
      const index = list.findIndex((layer) => layer.id === layerId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= list.length) return false;
      const [layer] = list.splice(index, 1);
      list.splice(target, 0, layer);
      list.forEach((item, order) => { item.order = order; });
      this.physics.layers = list;
      return true;
    }

    collidesWith(a, b) {
      if (a === b) return true;
      const layerA = this.getPhysicsLayer(a);
      const layerB = this.getPhysicsLayer(b);
      if (!layerA || !layerB) return a === b;
      return layerA.collides_with.includes(b) || layerB.collides_with.includes(a);
    }

    tileCollisionLayer(tileId) {
      const attrs = this.tileAttributes(tileId) || {};
      const col = attrs.col;
      if (col && this.getPhysicsLayer(col)) return col;
      return this.physics.default_layer;
    }

    isCollisionTile(tileId) {
      const attrs = this.tileAttributes(tileId);
      return Boolean(attrs && attrs.cln);
    }

    physicsShapeCells(shape) {
      return shapeCells(shape, this.width, this.height);
    }

    physicsBlockedCells(layerIds) {
      const wanted = layerIds ? new Set(layerIds) : null;
      const blocked = new Map();
      for (const shape of this.physics.shapes) {
        if (!shape || shape.enabled === false) continue;
        if (wanted && !wanted.has(shape.layer)) continue;
        const cells = this.physicsShapeCells(shape);
        for (const key of cells) {
          if (!blocked.has(key)) blocked.set(key, new Set());
          blocked.get(key).add(shape.layer);
        }
      }
      return blocked;
    }

    /**
     * 放置带碰撞的 tile 时检查：目标格是否与物理形状或其它碰撞 tile 重叠。
     * 碰撞关系由物理层的 collides_with 双向决定。
     */
    wouldTileCollide(x, y, tileId, options = {}) {
      if (!this.isCollisionTile(tileId)) return { blocked: false, reasons: [] };
      const layerId = this.tileCollisionLayer(tileId);
      const collidingLayers = new Set(
        this.physicsLayers.filter((layer) => this.collidesWith(layer.id, layerId)).map((layer) => layer.id),
      );
      const reasons = [];
      const key = coordKey(x, y);
      for (const [cellKey, layers] of this.physicsBlockedCells([...collidingLayers])) {
        if (cellKey !== key) continue;
        for (const shapeLayer of layers) {
          reasons.push({
            type: 'physics',
            layer: shapeLayer,
            message: `物理层 "${this.getPhysicsLayer(shapeLayer).name}" 的碰撞区域已经覆盖 (${x}, ${y})`,
          });
        }
      }
      for (const item of this.getCellStack(x, y)) {
        if (options.ignore && options.ignore.layerId === item.layerId &&
            options.ignore.tileId === item.tileId && options.ignore.index === item.index) continue;
        if (!this.isCollisionTile(item.tileId)) continue;
        const existingLayer = this.tileCollisionLayer(item.tileId);
        if (collidingLayers.has(existingLayer)) {
          reasons.push({
            type: 'tile',
            layer: existingLayer,
            tileId: item.tileId,
            message: `(${x}, ${y}) 已有碰撞 tile "${this.tileName(item.tileId)}"（碰撞层 ${existingLayer}）`,
          });
        }
      }
      return { blocked: reasons.length > 0, reasons, layerId };
    }

    wouldShapeCollide(shape, options = {}) {
      const layerId = shape.layer || this.physics.default_layer;
      const collidingLayers = new Set(
        this.physicsLayers.filter((layer) => this.collidesWith(layer.id, layerId)).map((layer) => layer.id),
      );
      const cells = this.physicsShapeCells(shape);
      const reasons = [];
      for (const other of this.physics.shapes) {
        if (!other || other.enabled === false) continue;
        if (options.ignoreShapeId && other.id === options.ignoreShapeId) continue;
        if (other.id === shape.id) continue;
        if (!collidingLayers.has(other.layer)) continue;
        const otherCells = this.physicsShapeCells(other);
        for (const key of cells) {
          if (otherCells.has(key)) {
            reasons.push({
              type: 'shape',
              shapeId: other.id,
              layer: other.layer,
              message: `与物理层 "${this.getPhysicsLayer(other.layer).name}" 的碰撞形状 ${other.id} 重叠于 (${key})`,
            });
            break;
          }
        }
        if (reasons.length >= 8) break;
      }
      const radius = 1;
      for (const key of cells) {
        const point = parseKey(key);
        if (!point) continue;
        const stack = this.getCellStack(point.x, point.y);
        for (const item of stack) {
          if (!this.isCollisionTile(item.tileId)) continue;
          const tileLayer = this.tileCollisionLayer(item.tileId);
          if (collidingLayers.has(tileLayer)) {
            reasons.push({
              type: 'tile',
              layer: tileLayer,
              message: `与 (${point.x}, ${point.y}) 的碰撞 tile "${this.tileName(item.tileId)}" 重叠`,
            });
            break;
          }
        }
        if (reasons.length >= 8) break;
      }
      return { blocked: reasons.length > 0, reasons, layerId };
    }

    addShape(input) {
      const shape = {
        id: String(input.id || this.nextId('ps')),
        layer: input.layer || this.physics.default_layer,
        type: ['rect', 'polygon', 'circle'].includes(input.type) ? input.type : 'rect',
        name: String(input.name || ''),
        enabled: input.enabled !== false,
        color: input.color || '',
        x: Number(input.x) || 0,
        y: Number(input.y) || 0,
        w: Number(input.w) || 0,
        h: Number(input.h) || 0,
        radius: Number(input.radius) || 0,
        points: Array.isArray(input.points)
          ? input.points.map((point) => [Number(point[0]) || 0, Number(point[1]) || 0])
          : [],
      };
      this.physics.shapes.push(shape);
      return shape;
    }

    updateShape(shapeId, patch) {
      const shape = this.physics.shapes.find((item) => item.id === shapeId);
      if (!shape) return false;
      for (const key of ['layer', 'type', 'name', 'enabled', 'color', 'x', 'y', 'w', 'h', 'radius']) {
        if (patch[key] !== undefined) shape[key] = patch[key];
      }
      if (Array.isArray(patch.points)) {
        shape.points = patch.points.map((point) => [Number(point[0]) || 0, Number(point[1]) || 0]);
      }
      return true;
    }

    deleteShape(shapeId) {
      const before = this.physics.shapes.length;
      this.physics.shapes = this.physics.shapes.filter((shape) => shape.id !== shapeId);
      return this.physics.shapes.length !== before;
    }

    // ---- 空间 ------------------------------------------------------------

    listSpaces() {
      const result = [];
      const resolve = (id, visited = new Set()) => {
        if (visited.has(id)) return [id];
        visited.add(id);
        const raw = this.scene.space[id];
        if (!raw) return [id];
        if (raw.length === 2 && String(raw[0]).startsWith('$')) {
          return [...resolve(raw[0].slice(1), visited), raw[1]];
        }
        return [raw[raw.length - 1]];
      };
      for (const id of Object.keys(this.scene.space)) {
        const path = resolve(id);
        result.push({
          id,
          name: path[path.length - 1],
          path,
          parent: this.scene.space[id].length === 2 ? this.scene.space[id][0].slice(1) : null,
        });
      }
      return result;
    }

    addSpace(name, parentId) {
      const id = (() => {
        let index = 0;
        while (this.scene.space[`zone${index}`]) index += 1;
        return `zone${index}`;
      })();
      const label = String(name || '新空间');
      this.scene.space[id] = parentId && this.scene.space[parentId] ? [`$${parentId}`, label] : [label];
      return id;
    }

    updateSpace(spaceId, patch) {
      const raw = this.scene.space[spaceId];
      if (!raw) return false;
      if (patch.name !== undefined) {
        raw[raw.length - 1] = String(patch.name);
      }
      if (patch.parentId !== undefined) {
        if (!this.scene.space[patch.parentId] || patch.parentId === spaceId) return false;
        const name = raw[raw.length - 1];
        this.scene.space[spaceId] = patch.parentId ? [`$${patch.parentId}`, name] : [name];
      }
      return true;
    }

    deleteSpace(spaceId) {
      if (Object.keys(this.scene.space).length <= 1) return false;
      const children = Object.entries(this.scene.space).filter(([, raw]) => raw[0] === `$${spaceId}`);
      if (children.length > 0) return false;
      if (Object.values(this.scene.tiles).some((tile) => tile.area === spaceId)) return false;
      if (Object.values(this.scene.cell_areas).includes(spaceId)) return false;
      delete this.scene.space[spaceId];
      return true;
    }

    setCellArea(x, y, areaId) {
      if (!this.inBounds(x, y) || !this.scene.space[areaId]) return false;
      this.scene.cell_areas[coordKey(x, y)] = areaId;
      return true;
    }

    clearCellArea(x, y) {
      delete this.scene.cell_areas[coordKey(x, y)];
    }

    cellArea(x, y) {
      return this.scene.cell_areas[coordKey(x, y)] || null;
    }

    // ---- 物体 / tile / 触发器 -------------------------------------------

    addObject(input = {}) {
      const id = this.nextId('obj');
      const object = {
        name: String(input.name || '新物体'),
        attributes: clone(input.attributes || {}),
        notes: Array.isArray(input.notes) ? input.notes.slice() : [],
      };
      this.scene.objects[id] = object;
      return id;
    }

    updateObject(objId, patch) {
      const object = this.getObject(objId);
      if (!object) return false;
      if (patch.name !== undefined) object.name = String(patch.name);
      if (patch.notes !== undefined) object.notes = Array.isArray(patch.notes) ? patch.notes.map(String) : [];
      if (patch.attributes !== undefined) object.attributes = clone(patch.attributes || {});
      return true;
    }

    deleteObject(objId, options = {}) {
      if (Object.values(this.scene.tiles).some((tile) => tile.obj_id === objId)) {
        if (!options.cascade) return false;
        const tileIds = Object.entries(this.scene.tiles)
          .filter(([, tile]) => tile.obj_id === objId)
          .map(([tileId]) => tileId);
        for (const tileId of tileIds) this.deleteTile(tileId);
      }
      delete this.scene.objects[objId];
      return true;
    }

    addTile(input = {}) {
      const id = this.nextId('tl');
      const objId = input.obj_id || this.addObject({ name: input.name || '新物体' });
      const tile = {
        obj_id: objId,
        area: input.area || Object.keys(this.scene.space)[0],
        attributes: clone(input.attributes || {}),
        affordances: Array.isArray(input.affordances) ? input.affordances.slice() : [],
      };
      this.scene.tiles[id] = tile;
      return id;
    }

    updateTile(tileId, patch) {
      const tile = this.getTile(tileId);
      if (!tile) return false;
      if (patch.obj_id !== undefined) {
        if (!this.getObject(patch.obj_id)) return false;
        tile.obj_id = patch.obj_id;
      }
      if (patch.area !== undefined) {
        if (!this.scene.space[patch.area]) return false;
        tile.area = patch.area;
      }
      if (patch.attributes !== undefined) tile.attributes = clone(patch.attributes || {});
      if (patch.affordances !== undefined) tile.affordances = Array.isArray(patch.affordances) ? patch.affordances.map(String) : [];
      return true;
    }

    deleteTile(tileId) {
      if (!this.scene.tiles[tileId]) return false;
      delete this.scene.tiles[tileId];
      for (const [opId, op] of Object.entries(this.scene.grid)) {
        if (Array.isArray(op.fill)) op.fill = op.fill.filter((id) => id !== tileId);
        if (op.type === 'map' && op.map) {
          for (const key of Object.keys(op.map)) {
            op.map[key] = (op.map[key] || []).filter((id) => id !== tileId);
            if (op.map[key].length === 0) delete op.map[key];
          }
        }
      }
      for (const layer of this.semanticLayers) {
        if (!layer.overrides) continue;
        for (const key of Object.keys(layer.overrides)) {
          layer.overrides[key] = layer.overrides[key].filter((id) => id !== tileId);
        }
      }
      return true;
    }

    addTrigger(fnName, meta = {}) {
      const key = this.nextId('trg');
      this.scene.triggers[key] = String(fnName || 'f0');
      this.scene.interaction_meta[key] = {
        label: String(meta.label || fnName || key),
        desc: String(meta.desc || ''),
        actions: Array.isArray(meta.actions) && meta.actions.length
          ? meta.actions
          : [{ action: 'inspect', label: '查看' }],
      };
      return key;
    }

    updateTrigger(triggerKey, patch) {
      if (!this.scene.triggers[triggerKey]) return false;
      if (patch.fnName !== undefined) this.scene.triggers[triggerKey] = String(patch.fnName);
      const meta = this.scene.interaction_meta[triggerKey] || { actions: [{ action: 'inspect', label: '查看' }] };
      if (patch.label !== undefined) meta.label = String(patch.label);
      if (patch.desc !== undefined) meta.desc = String(patch.desc);
      if (patch.actions !== undefined) meta.actions = clone(patch.actions);
      this.scene.interaction_meta[triggerKey] = meta;
      return true;
    }

    deleteTrigger(triggerKey) {
      if (!this.scene.triggers[triggerKey]) return false;
      delete this.scene.triggers[triggerKey];
      delete this.scene.interaction_meta[triggerKey];
      for (const object of Object.values(this.scene.objects)) {
        if (Array.isArray(object.attributes && object.attributes.trg)) {
          object.attributes.trg = object.attributes.trg.filter((key) => key !== triggerKey);
        }
      }
      for (const tile of Object.values(this.scene.tiles)) {
        if (Array.isArray(tile.attributes && tile.attributes.trg)) {
          tile.attributes.trg = tile.attributes.trg.filter((key) => key !== triggerKey);
        }
      }
      return true;
    }

    bindTrigger(targetType, targetId, triggerKey) {
      const target = targetType === 'object' ? this.getObject(targetId) : this.getTile(targetId);
      if (!target || !this.scene.triggers[triggerKey]) return false;
      target.attributes = target.attributes || {};
      const list = Array.isArray(target.attributes.trg) ? target.attributes.trg.slice() : [];
      if (!list.includes(triggerKey)) list.push(triggerKey);
      target.attributes.trg = list;
      return true;
    }

    unbindTrigger(targetType, targetId, triggerKey) {
      const target = targetType === 'object' ? this.getObject(targetId) : this.getTile(targetId);
      if (!target || !target.attributes) return false;
      target.attributes.trg = (target.attributes.trg || []).filter((key) => key !== triggerKey);
      return true;
    }

    // ---- 脚本函数列表 ----------------------------------------------------

    listScriptFunctions() {
      const source = this.script;
      const names = new Set();
      const defaultMatch = /export\s+default\s*\{([\s\S]*)\}\s*;?\s*$/.exec(source);
      const body = defaultMatch ? defaultMatch[1] : source;
      const regex = /(?:^|\n)\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/g;
      let match;
      while ((match = regex.exec(body))) {
        const name = match[1];
        if (['if', 'for', 'while', 'switch', 'catch', 'function', 'return'].includes(name)) continue;
        names.add(name);
      }
      return [...names];
    }

    // ---- 序列化 ----------------------------------------------------------

    toSceneJson() {
      const scene = clone(this.scene);
      const layers = this.bottomUpSemanticLayers().map((layer, index) => ({
        id: layer.id,
        name: layer.name,
        mode: layer.mode,
        order: index,
        visible: layer.visible !== false,
        overrides: clone(layer.overrides || {}),
      }));
      scene.semantic_layers = layers;
      for (const [key, op] of Object.entries(scene.grid)) {
        if (!op.layer) op.layer = layers[0] ? layers[0].id : undefined;
      }
      for (const meta of Object.values(scene.interaction_meta || {})) {
        if (meta && meta.auto) delete meta.auto;
      }
      scene.grid_meta = { w: this.width, h: this.height };
      return scene;
    }

    toTilemapJson() {
      const tilemap = clone(this.tilemap);
      tilemap.width = this.width;
      tilemap.height = this.height;
      tilemap.layers = this.visualLayers.map((layer, index) => ({
        ...clone(layer),
        id: Number(layer.id) || index + 1,
        x: 0,
        y: 0,
        width: this.width,
        height: this.height,
        data: layer.data.slice(0, this.width * this.height),
      }));
      tilemap.tilesets = clone(this.tilemap.tilesets);
      tilemap.nextlayerid = Math.max(...tilemap.layers.map((layer) => layer.id + 1), 1);
      return tilemap;
    }

    toPhysicsJson() {
      const physics = clone(this.physics);
      physics.layers = this.bottomUpPhysicsLayers().map((layer, index) => ({ ...clone(layer), order: index }));
      physics.default_layer = this.physics.default_layer;
      return physics;
    }

    toConfig() {
      const config = clone(this.config);
      config.renderLayers = this.visualLayers.map((layer) => layer.name);
      config.tilesets = this.tilemap.tilesets.map((tileset) => ({
        name: tileset.name,
        url: tileset.url || tileset.image,
      }));
      config.status = config.published ? 'published' : 'draft';
      return config;
    }

    toBundle() {
      return {
        sceneId: this.config.id,
        config: this.toConfig(),
        scene: this.toSceneJson(),
        tilemap: this.toTilemapJson(),
        physics: this.toPhysicsJson(),
        script: this.script,
        agents: clone(this.agents),
        schema: clone(this.schema),
        perceptionConfig: this.project.perceptionConfig ? clone(this.project.perceptionConfig) : null,
        meta: {
          model: MODEL_VERSION,
          savedAt: new Date().toISOString(),
        },
      };
    }

    snapshot() {
      return {
        project: clone(this.project),
        counters: clone(this.counters),
      };
    }

    restore(snapshot) {
      if (!snapshot) return false;
      this.project = clone(snapshot.project);
      this.counters = clone(snapshot.counters || this.counters);
      return true;
    }

    // ---- 校验 ------------------------------------------------------------

    validate(options = {}) {
      const errors = [];
      const warnings = [];
      const scene = this.toSceneJson();
      const tilemap = this.toTilemapJson();
      if (options.validateScene && typeof options.validateScene === 'function') {
        try {
          options.validateScene(scene, this.schema);
        } catch (err) {
          if (Array.isArray(err.errors)) errors.push(...err.errors);
          else errors.push(err.message);
        }
      }
      if (!this.config.id || !/^[a-z0-9][a-z0-9_-]*$/i.test(this.config.id)) {
        errors.push('场景 id 必须由字母、数字、下划线或短横线组成');
      }
      if (tilemap.width !== this.width || tilemap.height !== this.height) {
        errors.push(`视觉地图尺寸 ${tilemap.width}×${tilemap.height} 与语义网格 ${this.width}×${this.height} 不一致`);
      }
      if (!this.visualLayers.length) warnings.push('视觉地图还没有图层');
      if (!this.semanticLayers.length) errors.push('语义地图至少需要一个图层');
      if (this.semanticLayers.length !== new Set(this.semanticLayers.map((layer) => layer.id)).size) {
        errors.push('语义图层 id 重复');
      }
      for (const layer of this.semanticLayers) {
        if (!LAYER_MODES.includes(layer.mode)) errors.push(`语义图层 ${layer.id} 的 mode 不合法`);
        if (!isObject(layer.overrides)) errors.push(`语义图层 ${layer.id} 的 overrides 必须是对象`);
      }
      const tileIds = new Set(Object.keys(this.scene.tiles));
      const spaceIds = new Set(Object.keys(this.scene.space));
      for (const [key, op] of Object.entries(this.scene.grid)) {
        if (!op.layer || !this.getSemanticLayer(op.layer)) {
          errors.push(`grid.${key} 未归属到有效语义图层`);
        }
        if (!LAYER_MODES.includes(op.type)) errors.push(`grid.${key} 的填充方式不合法`);
        const fills = op.type === 'map'
          ? Object.values(op.map || {}).flat()
          : op.type === 'flat'
            ? (op.order === 'row_major_yx' ? (op.fill || []).flat() : (op.fill || []).flat())
            : (op.fill || []);
        for (const tileId of fills) {
          if (!tileIds.has(tileId)) errors.push(`grid.${key} 引用了不存在的 tile ${tileId}`);
        }
      }
      for (const layer of this.semanticLayers) {
        for (const [key, fill] of Object.entries(layer.overrides || {})) {
          const point = parseKey(key);
          if (!point || !this.inBounds(point.x, point.y)) {
            errors.push(`语义图层 ${layer.id} 的 override 坐标非法: ${key}`);
          }
          for (const tileId of fill) {
            if (!tileIds.has(tileId)) errors.push(`语义图层 ${layer.id} 的 override 引用了不存在的 tile ${tileId}`);
          }
        }
      }
      for (const [key, areaId] of Object.entries(this.scene.cell_areas || {})) {
        const point = parseKey(key);
        if (!point || !this.inBounds(point.x, point.y)) errors.push(`cell_areas 坐标非法: ${key}`);
        if (!spaceIds.has(areaId)) errors.push(`cell_areas["${key}"] 引用了不存在的空间 ${areaId}`);
      }
      for (const [tileId, tile] of Object.entries(this.scene.tiles)) {
        if (!this.getObject(tile.obj_id)) errors.push(`tile ${tileId} 引用了不存在的 object`);
        if (!spaceIds.has(tile.area)) errors.push(`tile ${tileId} 引用了不存在的空间`);
        const attrs = this.tileAttributes(tileId) || {};
        if (attrs.col && !this.getPhysicsLayer(attrs.col)) {
          errors.push(`tile ${tileId} 的 col="${attrs.col}" 不是有效物理层`);
        }
        for (const triggerKey of attrs.trg || []) {
          if (!this.scene.triggers[triggerKey]) errors.push(`tile ${tileId} 引用了不存在的触发器 ${triggerKey}`);
        }
      }
      for (const [objectId, object] of Object.entries(this.scene.objects)) {
        const attrs = object.attributes || {};
        if (attrs.col && !this.getPhysicsLayer(attrs.col)) {
          errors.push(`object ${objectId} 的 col="${attrs.col}" 不是有效物理层`);
        }
        for (const triggerKey of attrs.trg || []) {
          if (!this.scene.triggers[triggerKey]) errors.push(`object ${objectId} 引用了不存在的触发器 ${triggerKey}`);
        }
      }
      const physicsIds = new Set(this.physicsLayers.map((layer) => layer.id));
      if (!physicsIds.has(this.physics.default_layer)) errors.push('physics.default_layer 不存在');
      for (const layer of this.physicsLayers) {
        for (const other of layer.collides_with) {
          if (!physicsIds.has(other)) errors.push(`物理层 ${layer.id} 的 collides_with 引用了不存在的层 ${other}`);
        }
      }
      for (const shape of this.physics.shapes) {
        if (!physicsIds.has(shape.layer)) errors.push(`物理形状 ${shape.id} 引用了不存在的层 ${shape.layer}`);
        if (shape.type === 'polygon' && shape.points.length < 3) errors.push(`物理形状 ${shape.id} 的多边形至少需要 3 个点`);
      }
      for (const [triggerKey, fnName] of Object.entries(this.scene.triggers)) {
        if (!fnName) errors.push(`触发器 ${triggerKey} 没有函数名`);
      }
      if (!this.agents.length) warnings.push('场景还没有角色，预览模式将无法移动角色');
      for (const agent of this.agents) {
        if (!Array.isArray(agent.coord) || !this.inBounds(Number(agent.coord[0]), Number(agent.coord[1]))) {
          warnings.push(`角色 ${agent.name || agent.id} 的初始坐标不在网格内`);
        }
      }
      const usedGids = new Set();
      for (const layer of this.visualLayers) {
        for (const gid of layer.data) if (gid) usedGids.add(gid);
      }
      const maxGid = this.maxGid();
      for (const gid of usedGids) {
        if (gid > maxGid) warnings.push(`视觉地图使用了超出图集范围的 gid ${gid}`);
      }
      return { errors, warnings, ok: errors.length === 0 };
    }
  }

  return {
    MODEL_VERSION,
    LAYER_MODES,
    LAYER_MODE_LABELS,
    MODE_TO_CHINESE,
    DEFAULT_SCHEMA,
    DEFAULT_SCRIPT,
    DEFAULT_COLORS,
    SceneDocument,
    normalizeProject,
    normalizeScene,
    normalizeTilemap,
    normalizePhysics,
    normalizeConfig,
    createEmptyProject,
    synthesizeSemanticLayers,
    enrichInteractionMeta,
    physicsBlockedCells,
    shapeCells,
    shapeBounds,
    pointInPolygon,
    coordKey,
    parseKey,
    clone,
    escapeHtml,
    deepEqual,
  };
});
