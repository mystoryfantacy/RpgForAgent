/* global globalThis */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.PerceptionEngine = api.PerceptionEngine;
    root.PerceptionAPI = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '1.0.0';
  const DEFAULT_RADIUS = 7;
  const MAX_RADIUS = 12;
  const ENVIRONMENT_CAP = 3;
  const LEVELS = ['L0', 'L1', 'L2', 'L3', 'L4'];

  const FALLBACK_LAYER = Object.freeze({
    tile_id: 'fallback:ground',
    object_id: 'terrain:fallback',
    name: '未标注地面',
    category: 'terrain',
    opacity: 'transparent',
    blocks_perception: false,
    is_key: false,
    is_environment: false,
    affordances: ['cross'],
    semantic_note: '地图边缘或未标注区域',
    source_layer: 'fallback',
  });

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function toFiniteNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function hashString(value) {
    // FNV-1a，32 bit。用于环境物抽样时的稳定排序。
    let hash = 0x811c9dc5;
    const text = String(value);
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
  }

  function truncateText(value, maxLength) {
    const text = String(value || '');
    if (text.length <= maxLength) return text;
    return `${text.slice(0, maxLength)}…`;
  }

  function coordKey(x, y) {
    return `${x},${y}`;
  }

  function levelForDistance(distance) {
    if (distance <= 0) return 'L0';
    if (distance <= 3) return `L${distance}`;
    return 'L4';
  }

  function bearingOf(dx, dy) {
    if (dx === 0 && dy === 0) return '脚下';
    if (dx === 0) return dy < 0 ? '北' : '南';
    if (dy === 0) return dx < 0 ? '西' : '东';
    if (dy < 0) return dx < 0 ? '西北' : '东北';
    return dx < 0 ? '西南' : '东南';
  }

  function normalizePoint(point) {
    if (!point) return null;
    if (Array.isArray(point) && point.length >= 2) {
      const x = toFiniteNumber(point[0], NaN);
      const y = toFiniteNumber(point[1], NaN);
      return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    }
    if (typeof point === 'object') {
      const x = toFiniteNumber(point.x, NaN);
      const y = toFiniteNumber(point.y, NaN);
      if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
      if (Array.isArray(point.coord) && point.coord.length >= 2) {
        const cx = toFiniteNumber(point.coord[0], NaN);
        const cy = toFiniteNumber(point.coord[1], NaN);
        if (Number.isFinite(cx) && Number.isFinite(cy)) return { x: cx, y: cy };
      }
    }
    return null;
  }

  function normalizeLayer(layer, index) {
    const source = layer || {};
    const tileId = source.tile_id || `unknown:${index}`;
    return {
      tile_id: tileId,
      object_id: source.object_id || tileId,
      name: source.name || '未知物体',
      category: source.category || 'prop',
      opacity: source.opacity === 'opaque' ? 'opaque' : 'transparent',
      blocks_perception: Boolean(source.blocks_perception),
      is_key: Boolean(source.is_key),
      is_environment: Boolean(source.is_environment),
      affordances: Array.isArray(source.affordances)
        ? source.affordances.slice()
        : [],
      semantic_note: source.semantic_note || '',
      source_layer: source.source_layer || 'unknown',
      source_layers: Array.isArray(source.source_layers)
        ? source.source_layers.slice()
        : undefined,
      render_depth: Number.isFinite(Number(source.render_depth))
        ? Number(source.render_depth)
        : 0,
      stack_index: index,
    };
  }

  function makeFallbackCell(x, y) {
    const layer = normalizeLayer(
      {
        ...FALLBACK_LAYER,
        object_id: `terrain:fallback:${x}:${y}`,
      },
      0,
    );
    return {
      x,
      y,
      coord: [x, y],
      place: '未标注区域',
      address: null,
      layers: [layer],
      blocks_perception: false,
      is_key: false,
      is_environment: false,
      name: layer.name,
      category: layer.category,
      opacity: layer.opacity,
      affordances: layer.affordances.slice(),
      semantic_note: layer.semantic_note,
      tile_id: layer.tile_id,
      object_id: layer.object_id,
      fallback: true,
    };
  }

  function normalizeCell(cell) {
    const [x, y] = Array.isArray(cell.coord) ? cell.coord : [cell.x, cell.y];
    const layers = (Array.isArray(cell.layers) ? cell.layers : []).map(
      normalizeLayer,
    );
    if (layers.length === 0) {
      layers.push(normalizeLayer({ ...FALLBACK_LAYER }, 0));
    }
    const blocks = layers.some((layer) => layer.blocks_perception);
    const top = layers[layers.length - 1];
    return {
      x,
      y,
      coord: [x, y],
      place: cell.place || (cell.address && cell.address.join('·')) || '未知地点',
      address: Array.isArray(cell.address) ? cell.address.slice() : null,
      layers,
      blocks_perception: blocks,
      is_key: layers.some((layer) => layer.is_key),
      is_environment: layers.some((layer) => layer.is_environment),
      name: cell.name || top.name,
      category: cell.category || top.category,
      opacity: cell.opacity || top.opacity,
      affordances: Array.isArray(cell.affordances)
        ? cell.affordances.slice()
        : top.affordances.slice(),
      semantic_note: cell.semantic_note || top.semantic_note,
      tile_id: cell.tile_id || top.tile_id,
      object_id: cell.object_id || top.object_id,
      fallback: false,
    };
  }

  function scanLayers(layers) {
    const visible = [];
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      visible.push(layers[i]);
      if (layers[i].opacity === 'opaque') break;
    }
    // 返回“底 → 顶”，方便上层物体覆盖下层的显示信息。
    return visible.reverse();
  }

  function scanVisibleLayers(cell) {
    return scanLayers(cell.layers || []);
  }

  function supercoverPath(x0, y0, x1, y1) {
    // Bresenham 主线；对角经过墙角时由调用方追加“角落遮挡”判断。
    const path = [];
    let x = x0;
    let y = y0;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const nx = Math.abs(dx);
    const ny = Math.abs(dy);
    const signX = Math.sign(dx);
    const signY = Math.sign(dy);
    let ix = 0;
    let iy = 0;
    let error = nx - ny;

    while (ix < nx || iy < ny) {
      const e2 = 2 * error;
      let stepX = false;
      let stepY = false;
      if (e2 > -ny) {
        error -= ny;
        ix += 1;
        x += signX;
        stepX = true;
      }
      if (e2 < nx) {
        error += nx;
        iy += 1;
        y += signY;
        stepY = true;
      }
      path.push({ x, y, stepX, stepY });
      if (path.length > 64) break;
    }
    return path;
  }

  class PerceptionEngine {
    constructor(mapData, options) {
      if (!mapData || !Array.isArray(mapData.tiles)) {
        throw new Error('PerceptionEngine 需要包含 tiles[] 的地图数据');
      }
      this.mapData = mapData;
      this.options = options || {};
      this.width = toFiniteNumber(
        this.options.width ?? mapData.mapWidth ?? mapData.size?.[1],
        140,
      );
      this.height = toFiniteNumber(
        this.options.height ?? mapData.mapHeight ?? mapData.size?.[0],
        100,
      );
      this.defaultRadius = clamp(
        toFiniteNumber(
          this.options.radius ?? mapData.semantic?.perception?.radius,
          DEFAULT_RADIUS,
        ),
        1,
        MAX_RADIUS,
      );
      this.environmentCap = clamp(
        toFiniteNumber(
          this.options.environmentCap ??
            mapData.semantic?.perception?.environment_cap,
          ENVIRONMENT_CAP,
        ),
        0,
        20,
      );

      this.cells = new Map();
      this.fallbackCells = new Map();
      for (const raw of mapData.tiles) {
        const cell = normalizeCell(raw);
        this.cells.set(coordKey(cell.x, cell.y), cell);
      }

      this.stats = {
        taggedCells: this.cells.size,
        width: this.width,
        height: this.height,
        defaultRadius: this.defaultRadius,
      };
    }

    inBounds(x, y) {
      return x >= 0 && y >= 0 && x < this.width && y < this.height;
    }

    getCell(x, y) {
      if (!this.inBounds(x, y)) return null;
      const key = coordKey(x, y);
      const cell = this.cells.get(key);
      if (cell) return cell;
      if (!this.fallbackCells.has(key)) {
        this.fallbackCells.set(key, makeFallbackCell(x, y));
      }
      return this.fallbackCells.get(key);
    }

    getOriginalCell(x, y) {
      return this.cells.get(coordKey(x, y)) || null;
    }

    isBlocking(x, y) {
      const cell = this.getCell(x, y);
      return cell ? cell.blocks_perception : false;
    }

    /**
     * 从 (x0,y0) 到 (x1,y1) 的视线检测。
     * 返回主线、是否可见、以及第一个挡住视线的格子。
     */
    trace(x0, y0, x1, y1) {
      const from = normalizePoint({ x: x0, y: y0 });
      const to = normalizePoint({ x: x1, y: y1 });
      if (!from || !to) {
        throw new Error('trace 需要有效的起点和终点坐标');
      }
      const distance = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
      const result = {
        from: { x: from.x, y: from.y },
        to: { x: to.x, y: to.y },
        distance,
        level: levelForDistance(distance),
        bearing: bearingOf(to.x - from.x, to.y - from.y),
        visible: true,
        blocked_by: null,
        corner_blocked: false,
        path: [],
        target: this.getCell(to.x, to.y),
      };

      if (!this.inBounds(to.x, to.y)) {
        result.visible = false;
        result.reason = 'out_of_bounds';
        return result;
      }
      if (distance === 0) {
        result.path = [{ x: to.x, y: to.y }];
        return result;
      }

      const path = supercoverPath(from.x, from.y, to.x, to.y);
      result.path = path.map((point) => ({ x: point.x, y: point.y }));

      const targetIsBlocking = this.isBlocking(to.x, to.y);
      for (let i = 0; i < path.length - 1; i += 1) {
        const point = path[i];
        if (this.isBlocking(point.x, point.y)) {
          result.visible = false;
          result.blocked_by = { x: point.x, y: point.y };
          result.reason = 'blocked';
          return result;
        }
      }

      // 对角穿墙角：如果目标本身是实体墙，仍允许看到墙面；否则墙角会挡住视线。
      if (!targetIsBlocking) {
        for (let i = 0; i < path.length; i += 1) {
          const prev = i === 0 ? from : path[i - 1];
          const next = path[i];
          const stepX = next.x - prev.x;
          const stepY = next.y - prev.y;
          if (stepX !== 0 && stepY !== 0) {
            const sideA = { x: prev.x + stepX, y: prev.y };
            const sideB = { x: prev.x, y: prev.y + stepY };
            if (this.isBlocking(sideA.x, sideA.y) || this.isBlocking(sideB.x, sideB.y)) {
              result.visible = false;
              result.corner_blocked = true;
              result.blocked_by = this.isBlocking(sideA.x, sideA.y) ? sideA : sideB;
              result.reason = 'corner_blocked';
              return result;
            }
          }
        }
      }

      return result;
    }

    /**
     * 计算某个位置能感知到的内容。
     *
     * @param {{x:number,y:number}|number[]} center
     * @param {{radius?:number, entities?:Array, agentName?:string, debugLayers?:boolean}} options
     */
    perceive(center, options) {
      const origin = normalizePoint(center);
      if (!origin) throw new Error('perceive 需要有效的中心坐标');
      const settings = options || {};
      const radius = clamp(
        toFiniteNumber(settings.radius, this.defaultRadius),
        1,
        MAX_RADIUS,
      );
      const cx = Math.round(origin.x);
      const cy = Math.round(origin.y);
      const characterDepth = Math.max(
        0,
        toFiniteNumber(settings.characterDepth, 0),
      );
      const centerCell = this.getCell(cx, cy);
      if (!centerCell) {
        throw new Error(`中心坐标超出地图范围: ${cx},${cy}`);
      }

      // 渲染深度高于角色的图层（Foreground）是头顶/前景层：视觉上会盖住角色，
      // 语义上不能算作“脚下”。同一个 object_id 的视觉层在上方时，其交互层
      // 也一并从脚下排除，避免桌子既在头顶又在脚下。
      const centerOverheadLayers = centerCell.layers.filter(
        (layer) => (layer.render_depth || 0) > characterDepth,
      );
      const centerOverheadIds = new Set(
        centerOverheadLayers.map((layer) => layer.object_id),
      );
      const centerOverheadMap = new Map();
      for (const layer of centerOverheadLayers) {
        if (!centerOverheadMap.has(layer.object_id)) {
          centerOverheadMap.set(layer.object_id, {
            object_id: layer.object_id,
            name: layer.name,
            category: layer.category,
            render_depth: layer.render_depth || 0,
          });
        }
      }
      const centerOverhead = [...centerOverheadMap.values()];
      const centerUnderfootLayers = centerCell.layers.filter(
        (layer) =>
          (layer.render_depth || 0) <= characterDepth &&
          !centerOverheadIds.has(layer.object_id),
      );

      const cellReports = [];
      const objectMap = new Map();
      const terrainMap = new Map();
      const visibleCounts = { L0: 0, L1: 0, L2: 0, L3: 0, L4: 0 };
      let visibleCellCount = 0;
      let occludedCellCount = 0;
      let outOfBoundsCount = 0;
      let visibleLayerCount = 0;

      for (let y = cy - radius; y <= cy + radius; y += 1) {
        for (let x = cx - radius; x <= cx + radius; x += 1) {
          const distance = Math.max(Math.abs(x - cx), Math.abs(y - cy));
          if (distance > radius) continue;
          const level = levelForDistance(distance);
          if (!this.inBounds(x, y)) {
            outOfBoundsCount += 1;
            continue;
          }

          const cell = this.getCell(x, y);
          const sight =
            distance === 0
              ? {
                  visible: true,
                  blocked_by: null,
                  reason: null,
                  path: [{ x, y }],
                }
              : this.trace(cx, cy, x, y);

          const report = {
            x,
            y,
            d: distance,
            level,
            visible: sight.visible,
            blocked_by: sight.blocked_by,
            objects: [],
            terrain: [],
          };

          if (sight.visible) {
            visibleCellCount += 1;
            visibleCounts[level] += 1;
            const visibleLayers =
              distance === 0
                ? scanLayers(centerUnderfootLayers)
                : scanVisibleLayers(cell);
            visibleLayerCount += visibleLayers.length;
            if (distance === 0 && centerOverhead.length > 0) {
              report.overhead = centerOverhead.map((item) => item.name);
            }
            for (const layer of visibleLayers) {
              if (layer.category === 'terrain') {
                report.terrain.push(layer.name);
                if (!terrainMap.has(layer.name)) {
                  terrainMap.set(layer.name, {
                    name: layer.name,
                    count: 0,
                    nearest_cell: [x, y],
                    distance,
                    level,
                    bearing: bearingOf(x - cx, y - cy),
                  });
                }
                const terrain = terrainMap.get(layer.name);
                terrain.count += 1;
                if (distance < terrain.distance) {
                  terrain.nearest_cell = [x, y];
                  terrain.distance = distance;
                  terrain.level = level;
                  terrain.bearing = bearingOf(x - cx, y - cy);
                }
                continue;
              }

              const objectId = layer.object_id || `${layer.tile_id}@${x},${y}`;
              report.objects.push(objectId);
              let object = objectMap.get(objectId);
              if (!object) {
                object = {
                  object_id: objectId,
                  tile_id: layer.tile_id,
                  name: layer.name,
                  category: layer.category,
                  opacity: layer.opacity,
                  blocks_perception: Boolean(layer.blocks_perception),
                  is_key: Boolean(layer.is_key),
                  is_environment: Boolean(layer.is_environment),
                  affordances: [],
                  semantic_note: layer.semantic_note,
                  level,
                  distance,
                  bearing: bearingOf(x - cx, y - cy),
                  nearest_cell: [x, y],
                  cells: [],
                  cell_count: 0,
                  layer_count: 0,
                  source_layers: [],
                };
                objectMap.set(objectId, object);
              }

              // 同一物体跨多个格子时，整体归属最近层级。
              if (
                distance < object.distance ||
                (distance === object.distance &&
                  (y < object.nearest_cell[1] ||
                    (y === object.nearest_cell[1] && x < object.nearest_cell[0])))
              ) {
                object.distance = distance;
                object.level = level;
                object.bearing = bearingOf(x - cx, y - cy);
                object.nearest_cell = [x, y];
              }

              if (!object.cells.some(([ox, oy]) => ox === x && oy === y)) {
                object.cell_count += 1;
                if (object.cells.length < 24) object.cells.push([x, y]);
              }
              object.layer_count += 1;
              for (const affordance of layer.affordances || []) {
                if (!object.affordances.includes(affordance)) {
                  object.affordances.push(affordance);
                }
              }
              if (layer.source_layer && !object.source_layers.includes(layer.source_layer)) {
                object.source_layers.push(layer.source_layer);
              }
              if (layer.is_key) object.is_key = true;
              if (layer.is_environment) object.is_environment = true;
              // visibleLayers 是底→顶，后写入的顶层属性覆盖下层。
              object.tile_id = layer.tile_id;
              object.name = layer.name;
              object.category = layer.category;
              object.opacity = layer.opacity;
              object.blocks_perception = Boolean(
                object.blocks_perception || layer.blocks_perception,
              );
              object.semantic_note = layer.semantic_note || object.semantic_note;
            }
            if (settings.debugLayers) {
              report.layers = visibleLayers.map((layer) => layer.name);
            }
          } else {
            occludedCellCount += 1;
          }

          cellReports.push(report);
        }
      }

      // 动态实体：其他 Agent 等。实体不参与光线遮挡，但遵守所在格子的视线结果。
      const entities = Array.isArray(settings.entities) ? settings.entities : [];
      for (const rawEntity of entities) {
        if (!rawEntity) continue;
        const point = normalizePoint(rawEntity);
        if (!point) continue;
        const ex = Math.round(point.x);
        const ey = Math.round(point.y);
        const distance = Math.max(Math.abs(ex - cx), Math.abs(ey - cy));
        if (distance > radius) continue;
        if (settings.selfName && rawEntity.name === settings.selfName) continue;
        const entityId = rawEntity.id || rawEntity.name || `entity:${ex},${ey}`;
        if (objectMap.has(`entity:${entityId}`)) continue;

        const sight =
          distance === 0
            ? { visible: true, blocked_by: null }
            : this.trace(cx, cy, ex, ey);
        if (!sight.visible) continue;

        const object = {
          object_id: `entity:${entityId}`,
          tile_id: 'entity:agent',
          name: rawEntity.name || String(entityId),
          category: 'entity',
          opacity: 'transparent',
          blocks_perception: false,
          is_key: true,
          is_environment: false,
          affordances: ['talk', 'inspect'],
          semantic_note: truncateText(rawEntity.currently || rawEntity.note || '', 80),
          currently: rawEntity.currently || '',
          level: levelForDistance(distance),
          distance,
          bearing: bearingOf(ex - cx, ey - cy),
          nearest_cell: [ex, ey],
          cells: [[ex, ey]],
          cell_count: 1,
          layer_count: 1,
          source_layers: ['entity'],
          entity: true,
        };
        objectMap.set(object.object_id, object);
      }

      const objects = [...objectMap.values()].sort((a, b) => {
        if (a.distance !== b.distance) return a.distance - b.distance;
        return a.object_id.localeCompare(b.object_id, 'zh-CN');
      });

      const keyObjects = objects.filter((object) => object.is_key);
      const environmentObjects = objects.filter(
        (object) => !object.is_key && object.is_environment,
      );
      const structureObjects = objects.filter(
        (object) => !object.is_key && !object.is_environment,
      );

      environmentObjects.sort((a, b) => {
        const hashDiff = hashString(a.object_id) - hashString(b.object_id);
        if (hashDiff !== 0) return hashDiff;
        if (a.distance !== b.distance) return a.distance - b.distance;
        return a.object_id.localeCompare(b.object_id, 'zh-CN');
      });
      const keptEnvironment = environmentObjects.slice(0, this.environmentCap);
      const omittedEnvironment = environmentObjects.slice(this.environmentCap);

      const omittedNames = new Map();
      for (const object of omittedEnvironment) {
        omittedNames.set(object.name, (omittedNames.get(object.name) || 0) + 1);
      }

      const terrain = [...terrainMap.values()].sort((a, b) => {
        if (a.distance !== b.distance) return a.distance - b.distance;
        return a.name.localeCompare(b.name, 'zh-CN');
      });

      const centerVisible = scanLayers(centerUnderfootLayers);
      const centerTop = centerVisible[centerVisible.length - 1];
      // 脚下地面即使被床/桌子遮住，Agent 仍然知道自己在什么地面上。
      const centerTerrain =
        centerUnderfootLayers.find((layer) => layer.category === 'terrain') ||
        centerVisible.find((layer) => layer.category === 'terrain') ||
        centerCell.layers.find((layer) => layer.category === 'terrain');
      const centerObjectMap = new Map();
      for (const layer of centerVisible) {
        if (layer.category === 'terrain') continue;
        if (!centerObjectMap.has(layer.object_id)) {
          centerObjectMap.set(layer.object_id, layer.name);
        }
      }
      const centerObjects = [...centerObjectMap.values()];
      const centerUnderfootKey = centerUnderfootLayers.find(
        (layer) => layer.is_key,
      );

      const result = {
        engine_version: VERSION,
        generated_at: new Date().toISOString(),
        character_depth: characterDepth,
        center: {
          x: cx,
          y: cy,
          place: centerCell.place,
          address: centerCell.address,
          name: centerTop ? centerTop.name : centerTerrain?.name || centerCell.name,
          category: centerTop
            ? centerTop.category
            : centerTerrain?.category || centerCell.category,
          terrain: centerTerrain ? centerTerrain.name : null,
          underfoot: centerObjects,
          overhead: centerOverhead,
          key_object_id: centerUnderfootKey ? centerUnderfootKey.object_id : null,
        },
        radius,
        level_counts: visibleCounts,
        terrain,
        key_objects: keyObjects,
        environment_objects: keptEnvironment,
        background: {
          total: environmentObjects.length,
          kept: keptEnvironment.length,
          omitted: omittedEnvironment.length,
          omitted_names: [...omittedNames.entries()].map(([name, count]) => ({
            name,
            count,
          })),
        },
        structure_objects: structureObjects,
        stats: {
          sampled_cells: (2 * radius + 1) * (2 * radius + 1),
          cells_total: cellReports.length,
          visible_cells: visibleCellCount,
          occluded_cells: occludedCellCount,
          out_of_bounds_cells: outOfBoundsCount,
          visible_layers: visibleLayerCount,
          objects: objects.length,
          key_objects: keyObjects.length,
          environment_objects: environmentObjects.length,
          environment_kept: keptEnvironment.length,
          environment_omitted: omittedEnvironment.length,
          structure_objects: structureObjects.length,
        },
        cells: cellReports,
      };

      result.text = this.renderText(result, settings);
      return result;
    }

    renderText(result, options) {
      const settings = options || {};
      const lines = [];
      const who = settings.agentName ? `${settings.agentName} ` : '';
      lines.push(
        `${who}位于「${result.center.place}」(${result.center.x}, ${result.center.y})，感知半径 ${result.radius}。`,
      );
      const underfoot = result.center.underfoot.length
        ? `，脚下还有${result.center.underfoot.join('、')}`
        : '';
      lines.push(
        `L0 脚下：${result.center.terrain || '未知地面'}${underfoot}。`,
      );
      if (result.center.overhead && result.center.overhead.length > 0) {
        lines.push(
          `头顶/前景（不计入脚下）：${result.center.overhead
            .map((item) => `${item.name}(depth ${item.render_depth})`)
            .join('、')}。`,
        );
      }

      if (result.key_objects.length > 0) {
        lines.push(`关键感知（${result.key_objects.length}）：`);
        for (const object of result.key_objects.slice(0, 10)) {
          const affordances = object.affordances.length
            ? `（${object.affordances.join('/')}）`
            : '';
          const note =
            object.category !== 'entity' && object.semantic_note
              ? `，${object.semantic_note}`
              : '';
          lines.push(
            `- ${object.level} ${object.bearing} ${object.distance}格 ${object.name}${affordances}${note}`,
          );
        }
        if (result.key_objects.length > 10) {
          lines.push(`- …另有 ${result.key_objects.length - 10} 个关键物体`);
        }
      } else {
        lines.push('关键感知：视野内没有关键物体。');
      }

      if (result.environment_objects.length > 0) {
        lines.push(
          `环境物（保留 ${result.background.kept}/${result.background.total}）：${result.environment_objects
            .map(
              (object) =>
                `${object.level} ${object.bearing} ${object.name}`,
            )
            .join('、')}。`,
        );
      }
      if (result.background.omitted > 0) {
        const names = result.background.omitted_names
          .slice(0, 5)
          .map((item) => `${item.name}×${item.count}`)
          .join('、');
        lines.push(
          `另有 ${result.background.omitted} 个非关键环境物已降噪略去${names ? `（${names}）` : ''}。`,
        );
      }

      if (result.structure_objects.length > 0) {
        const structures = result.structure_objects
          .slice(0, 8)
          .map((object) => `${object.level} ${object.bearing} ${object.name}`)
          .join('、');
        lines.push(`结构/障碍：${structures}。`);
      }

      lines.push(
        `视野：${result.stats.visible_cells}/${result.stats.cells_total} 格可见，` +
          `${result.stats.occluded_cells} 格被遮挡。`,
      );
      return lines.join('\n');
    }

    /**
     * 给调试接口用：返回某个格子的完整标签。
     */
    inspectCell(x, y, options) {
      const settings = options || {};
      const px = Math.round(Number(x));
      const py = Math.round(Number(y));
      if (!Number.isFinite(px) || !Number.isFinite(py)) {
        throw new Error('inspectCell 需要有效的 x/y 坐标');
      }
      const cell = this.getCell(px, py);
      if (!cell) throw new Error(`坐标超出地图范围: ${px},${py}`);
      const result = {
        ...cell,
        in_bounds: true,
        tagged: !cell.fallback,
        visible_layers: scanVisibleLayers(cell),
      };
      if (settings.traceFrom) {
        const from = normalizePoint(settings.traceFrom);
        if (from) {
          result.sight = this.trace(from.x, from.y, px, py);
        }
      }
      return result;
    }

    getStats() {
      return { ...this.stats };
    }
  }

  return {
    PerceptionEngine,
    VERSION,
    DEFAULT_RADIUS,
    MAX_RADIUS,
    ENVIRONMENT_CAP,
    LEVELS,
    hashString,
    bearingOf,
    levelForDistance,
    scanVisibleLayers,
  };
});
