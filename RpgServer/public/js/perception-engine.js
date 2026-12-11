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

  const VERSION = '2.0.0';
  const DEFAULT_RADIUS = 7;
  const MAX_RADIUS = 20;

  const DEFAULT_CONFIG = {
    debug: {
      enabled: true,
      log_filtered_reasons: true,
      attach_debug_meta: true,
    },
    distance: { metric: 'chebyshev' },
    plv_rules: {
      0: { max_dist: 1 },
      1: { max_dist: 1 },
      2: { max_dist: 2 },
      3: { max_dist: 5 },
      4: { max_dist: 10 },
      max: {},
    },
    blocking: {
      vertical_stack_code: 'v',
      horizontal_los_code: 'h',
      hv_treated_as_both: true,
      v_blocks_lower_layers_same_cell: true,
      h_blocks_line_of_sight_through_cell: true,
      target_cell_h_blocks_self: false,
    },
    orientation: {
      facings: ['north', 'east', 'south', 'west'],
      relative_labels: {
        front: '前',
        back: '后',
        left: '左',
        right: '右',
        front_left: '前左',
        front_right: '前右',
        back_left: '后左',
        back_right: '后右',
        self: '脚下',
      },
    },
    landmarks: {
      affordance_key: 'mark',
      expose_as_target_address: true,
    },
  };

  const FACING_BASIS = {
    north: { forward: [0, -1], right: [1, 0] },
    east: { forward: [1, 0], right: [0, 1] },
    south: { forward: [0, 1], right: [-1, 0] },
    west: { forward: [-1, 0], right: [0, -1] },
  };

  const FACING_ALIASES = {
    up: 'north',
    right: 'east',
    down: 'south',
    left: 'west',
    n: 'north',
    e: 'east',
    s: 'south',
    w: 'west',
  };

  function clone(value) {
    if (value === undefined) return undefined;
    if (typeof structuredClone === 'function') return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function toFiniteNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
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

  function normalizeFacing(value) {
    const text = String(value || '').toLowerCase();
    if (FACING_BASIS[text]) return text;
    return FACING_ALIASES[text] || 'south';
  }

  function distanceBetween(from, to, metric) {
    const dx = Math.abs(to.x - from.x);
    const dy = Math.abs(to.y - from.y);
    if (metric === 'manhattan') return dx + dy;
    if (metric === 'euclidean') return Math.sqrt(dx * dx + dy * dy);
    return Math.max(dx, dy);
  }

  function supercoverPath(x0, y0, x1, y1) {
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
      if (path.length > 256) break;
    }
    return path;
  }

  function mergeConfig(config) {
    const source = config || {};
    return {
      ...DEFAULT_CONFIG,
      ...source,
      debug: { ...DEFAULT_CONFIG.debug, ...(source.debug || {}) },
      distance: { ...DEFAULT_CONFIG.distance, ...(source.distance || {}) },
      plv_rules: { ...DEFAULT_CONFIG.plv_rules, ...(source.plv_rules || {}) },
      blocking: { ...DEFAULT_CONFIG.blocking, ...(source.blocking || {}) },
      orientation: {
        ...DEFAULT_CONFIG.orientation,
        ...(source.orientation || {}),
        relative_labels: {
          ...DEFAULT_CONFIG.orientation.relative_labels,
          ...((source.orientation && source.orientation.relative_labels) || {}),
        },
      },
      landmarks: { ...DEFAULT_CONFIG.landmarks, ...(source.landmarks || {}) },
    };
  }

  function blockCode(tile, code) {
    if (!tile || !tile.attributes) return false;
    return String(tile.attributes.blk || '').split('').includes(code);
  }

  function maxDistanceFor(plv, config) {
    if (String(plv) === 'max') return Infinity;
    const rule = config.plv_rules[String(plv)] || config.plv_rules[String(1)];
    if (!rule || rule.max_dist === undefined || rule.max_dist === null) return Infinity;
    const value = Number(rule.max_dist);
    return Number.isFinite(value) ? value : Infinity;
  }

  function relativeOf(dx, dy, facing, labels) {
    const basis = FACING_BASIS[facing] || FACING_BASIS.south;
    const forward = dx * basis.forward[0] + dy * basis.forward[1];
    const right = dx * basis.right[0] + dy * basis.right[1];
    let key = 'front';
    if (forward === 0 && right === 0) key = 'self';
    else if (forward > 0 && right === 0) key = 'front';
    else if (forward < 0 && right === 0) key = 'back';
    else if (forward === 0 && right > 0) key = 'right';
    else if (forward === 0 && right < 0) key = 'left';
    else if (forward > 0 && right > 0) key = 'front_right';
    else if (forward > 0 && right < 0) key = 'front_left';
    else if (forward < 0 && right > 0) key = 'back_right';
    else key = 'back_left';
    return {
      forward,
      right,
      key,
      label: labels[key] || key,
    };
  }

  function cellInstances(world, x, y) {
    if (!world || !Array.isArray(world.cells) || !world.cells[y] || !world.cells[y][x]) return [];
    return world.cells[y][x]
      .map((id) => (world.getTileById ? world.getTileById(id) : world.instances.get(id)))
      .filter(Boolean);
  }

  function firstBlocker(world, x, y, code) {
    for (const tile of cellInstances(world, x, y)) {
      if (blockCode(tile, code)) return tile;
    }
    return null;
  }

  /**
   * 同格从顶到底扫描：遇到 blk 含 v 的 tile 后，下面的图层被遮挡。
   * 返回的 visible 按底 → 顶排列，hidden 是每个被遮挡 tile 对应的 blocker。
   */
  function visibleStack(world, x, y, config) {
    const instances = cellInstances(world, x, y);
    const verticalCode = config.blocking.vertical_stack_code || 'v';
    const visible = [];
    const hidden = [];
    let blocker = null;

    for (let index = instances.length - 1; index >= 0; index -= 1) {
      const tile = instances[index];
      visible.push(tile);
      if (blockCode(tile, verticalCode)) {
        blocker = tile;
        for (let lower = index - 1; lower >= 0; lower -= 1) {
          hidden.push({ tile: instances[lower], blocker });
        }
        break;
      }
    }
    visible.reverse();
    return { visible, hidden };
  }

  class PerceptionEngine {
    constructor(world, config, options = {}) {
      if (!world || !Array.isArray(world.cells) || !(world.instances instanceof Map)) {
        throw new Error('PerceptionEngine 需要 scene-engine hydration 后的 world');
      }
      this.world = world;
      this.config = mergeConfig(config);
      this.defaultRadius = clamp(
        toFiniteNumber(options.radius, toFiniteNumber(world.defaultRadius, DEFAULT_RADIUS)),
        1,
        MAX_RADIUS,
      );
    }

    inBounds(x, y) {
      return (
        Number.isInteger(x) &&
        Number.isInteger(y) &&
        x >= 0 &&
        y >= 0 &&
        x < this.world.width &&
        y < this.world.height
      );
    }

    getCell(x, y) {
      return this.inBounds(x, y) ? this.world.getCell(x, y) : null;
    }

    getOriginalCell(x, y) {
      if (!this.inBounds(x, y)) return null;
      return this.world.getCell(x, y);
    }

    isBlocking(x, y, code = 'h') {
      return Boolean(firstBlocker(this.world, x, y, code));
    }

    /**
     * 从 (x0,y0) 到 (x1,y1) 的视线检测。
     * h 只检查路径中间格；target_cell_h_blocks_self=false 时目标墙本身可见。
     */
    trace(x0, y0, x1, y1) {
      const from = normalizePoint({ x: x0, y: y0 });
      const to = normalizePoint({ x: x1, y: y1 });
      if (!from || !to) throw new Error('trace 需要有效的起点和终点坐标');
      const metric = this.config.distance.metric;
      const distance = distanceBetween(from, to, metric);
      const result = {
        from: { x: from.x, y: from.y },
        to: { x: to.x, y: to.y },
        distance,
        visible: true,
        blocked_by: null,
        corner_blocked: false,
        path: [],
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

      if (this.config.blocking.target_cell_h_blocks_self) {
        const targetBlocker = firstBlocker(this.world, to.x, to.y, 'h');
        if (targetBlocker) {
          result.visible = false;
          result.reason = 'blocked';
          result.blocked_by = {
            x: to.x,
            y: to.y,
            tile_id: targetBlocker.tileId,
            instance_id: targetBlocker.id,
          };
          return result;
        }
      }

      // 目标格自身不参与“挡住后面”的判定；只检查起点与终点之间的格子。
      for (let index = 0; index < path.length - 1; index += 1) {
        const point = path[index];
        const blocker = firstBlocker(this.world, point.x, point.y, 'h');
        if (blocker) {
          result.visible = false;
          result.reason = 'blocked';
          result.blocked_by = {
            x: point.x,
            y: point.y,
            tile_id: blocker.tileId,
            instance_id: blocker.id,
          };
          return result;
        }
      }

      // 对角穿墙角：两翼都是 h 时也不可看穿。
      for (let index = 0; index < path.length; index += 1) {
        const previous = index === 0 ? from : path[index - 1];
        const current = path[index];
        const stepX = current.x - previous.x;
        const stepY = current.y - previous.y;
        if (stepX === 0 || stepY === 0) continue;
        const sideA = { x: previous.x + stepX, y: previous.y };
        const sideB = { x: previous.x, y: previous.y + stepY };
        const blockerA = firstBlocker(this.world, sideA.x, sideA.y, 'h');
        const blockerB = firstBlocker(this.world, sideB.x, sideB.y, 'h');
        if (blockerA || blockerB) {
          result.visible = false;
          result.corner_blocked = true;
          result.reason = 'corner_blocked';
          const blocker = blockerA || blockerB;
          result.blocked_by = {
            x: blockerA ? sideA.x : sideB.x,
            y: blockerA ? sideA.y : sideB.y,
            tile_id: blocker.tileId,
            instance_id: blocker.id,
          };
          return result;
        }
      }

      return result;
    }

    /**
     * 一次感知，输出设计文档里的 PerceptionSnapshot。
     */
    perceive(center, options = {}) {
      const origin = normalizePoint(center);
      if (!origin) throw new Error('perceive 需要有效的中心坐标');
      const cx = Math.round(origin.x);
      const cy = Math.round(origin.y);
      if (!this.inBounds(cx, cy)) throw new Error(`中心坐标超出地图范围: ${cx},${cy}`);

      const radius = clamp(
        toFiniteNumber(options.radius, this.defaultRadius),
        1,
        MAX_RADIUS,
      );
      const facing = normalizeFacing(options.facing || options.agent?.facing);
      const labels = this.config.orientation.relative_labels;
      const metric = this.config.distance.metric;
      const debugOn = this.config.debug.enabled !== false;
      const logFiltered = debugOn && this.config.debug.log_filtered_reasons !== false;
      const attachMeta = debugOn && this.config.debug.attach_debug_meta !== false;
      const markKey = this.config.landmarks.affordance_key || 'mark';

      const visibleTiles = [];
      const filtered = [];
      const landmarks = new Map();
      const visibleEntities = [];
      let visibleCells = 0;
      let occludedCells = 0;
      let cellsTotal = 0;

      const addFiltered = (tile, x, y, reason, blocker) => {
        if (!logFiltered) return;
        filtered.push({
          tile_id: tile ? tile.tileId : null,
          instance_id: tile ? tile.id : null,
          obj_id: tile ? tile.objId : null,
          name: tile ? tile.name : null,
          pos: { x, y },
          reason,
          blocker_tile_id: blocker ? blocker.tileId : null,
          blocker_instance_id: blocker ? blocker.id : null,
        });
      };

      for (let y = cy - radius; y <= cy + radius; y += 1) {
        for (let x = cx - radius; x <= cx + radius; x += 1) {
          const dist = distanceBetween({ x: cx, y: cy }, { x, y }, metric);
          if (dist > radius) continue;
          if (!this.inBounds(x, y)) continue;
          cellsTotal += 1;

          const sight = dist === 0 ? { visible: true, blocked_by: null } : this.trace(cx, cy, x, y);
          if (!sight.visible) {
            occludedCells += 1;
            for (const tile of cellInstances(this.world, x, y)) {
              addFiltered(tile, x, y, 'blocked_by_h', sight.blocked_by);
            }
            continue;
          }

          visibleCells += 1;
          const stack = visibleStack(this.world, x, y, this.config);
          for (const hidden of stack.hidden) {
            addFiltered(hidden.tile, x, y, 'blocked_by_v', hidden.blocker);
          }

          for (const tile of stack.visible) {
            const plv = tile.attributes.plv === undefined ? 1 : tile.attributes.plv;
            const maxDistance = maxDistanceFor(plv, this.config);
            if (dist > maxDistance) {
              addFiltered(tile, x, y, 'plv_too_far', null);
              continue;
            }

            const relative = relativeOf(x - cx, y - cy, facing, labels);
            const isLandmark = Array.isArray(tile.affordances) && tile.affordances.includes(markKey);
            const entry = {
              tile_id: tile.tileId,
              instance_id: tile.id,
              obj_id: tile.objId,
              name: tile.name,
              layer: tile.layer,
              area: tile.area,
              pos: { x, y },
              dist,
              plv,
              rel_dir: relative.label,
              local_vec: { forward: relative.forward, right: relative.right },
              affordances: tile.affordances.slice(),
              is_landmark: isLandmark,
              notes: tile.notes.slice(),
            };
            if (attachMeta) {
              entry.debug = {
                plv_matched: String(plv),
                los_blocked_by: null,
                vertical_blocked_by: null,
              };
            }
            visibleTiles.push(entry);

            if (isLandmark) {
              const previous = landmarks.get(tile.tileId);
              if (!previous || dist < previous.dist) {
                const landmark = {
                  tile_id: tile.tileId,
                  instance_id: tile.id,
                  obj_id: tile.objId,
                  name: tile.name,
                  area: tile.area,
                  pos: { x, y },
                  dist,
                  rel_dir: relative.label,
                  notes: tile.notes.slice(),
                };
                if (this.config.landmarks.expose_as_target_address !== false) {
                  landmark.target_address = `${this.world.sceneId}:${x},${y}:${tile.tileId}`;
                }
                landmarks.set(tile.tileId, landmark);
              }
            }
          }
        }
      }

      // 其他 Agent 作为动态实体：同样受 LOS 约束，但不进入 tile 规则。
      for (const rawEntity of Array.isArray(options.entities) ? options.entities : []) {
        const point = normalizePoint(rawEntity);
        if (!point) continue;
        const ex = Math.round(point.x);
        const ey = Math.round(point.y);
        const dist = distanceBetween({ x: cx, y: cy }, { x: ex, y: ey }, metric);
        if (dist > radius) continue;
        if (options.selfName && rawEntity.name === options.selfName) continue;
        if (options.agentName && rawEntity.name === options.agentName) continue;
        if (dist > 0 && !this.trace(cx, cy, ex, ey).visible) continue;
        const relative = relativeOf(ex - cx, ey - cy, facing, labels);
        visibleEntities.push({
          id: rawEntity.id || rawEntity.name || `entity:${ex},${ey}`,
          name: rawEntity.name || rawEntity.id || 'Agent',
          pos: { x: ex, y: ey },
          dist,
          rel_dir: relative.label,
          local_vec: { forward: relative.forward, right: relative.right },
          currently: rawEntity.currently || '',
        });
      }

      visibleTiles.sort((a, b) => {
        if (a.dist !== b.dist) return a.dist - b.dist;
        if (a.pos.y !== b.pos.y) return a.pos.y - b.pos.y;
        if (a.pos.x !== b.pos.x) return a.pos.x - b.pos.x;
        return String(a.tile_id).localeCompare(String(b.tile_id));
      });
      visibleEntities.sort((a, b) => a.dist - b.dist || a.name.localeCompare(b.name, 'zh-CN'));
      const landmarkList = [...landmarks.values()].sort(
        (a, b) => a.dist - b.dist || a.name.localeCompare(b.name, 'zh-CN'),
      );

      const area = this.world.areaAt(cx, cy);
      const areaPath = this.world.getSpacePath(area);
      const result = {
        engine_version: VERSION,
        generated_at: new Date().toISOString(),
        seq: this.world.seq,
        agent_id: options.agentId || options.agentName || options.agent?.id || null,
        origin: {
          pos: { x: cx, y: cy },
          area,
          area_path: areaPath,
          area_name: areaPath[areaPath.length - 1],
          facing,
        },
        radius,
        visible_tiles: visibleTiles,
        landmarks: landmarkList,
        debug_filtered: filtered,
        entities: visibleEntities,
        stats: {
          cells_total: cellsTotal,
          visible_cells: visibleCells,
          occluded_cells: occludedCells,
          visible_tiles: visibleTiles.length,
          landmarks: landmarkList.length,
          visible_entities: visibleEntities.length,
        },
      };
      result.text = this.renderText(result);
      return result;
    }

    renderText(result) {
      const origin = result.origin;
      const pathText = origin.area_path.join('·');
      const who = result.agent_id ? `${result.agent_id} ` : '';
      const lines = [
        `${who}位于「${pathText}」(${origin.pos.x}, ${origin.pos.y})，朝向 ${origin.facing}，半径 ${result.radius}。`,
      ];

      if (result.landmarks.length > 0) {
        lines.push(`可定位（${result.landmarks.length}）：`);
        for (const landmark of result.landmarks.slice(0, 12)) {
          lines.push(
            `- ${landmark.rel_dir} ${landmark.dist}格 ${landmark.name}` +
              (landmark.target_address ? ` → ${landmark.target_address}` : ''),
          );
        }
      } else {
        lines.push('可定位：视野内没有 mark 标记。');
      }

      const uniqueTiles = [];
      const seen = new Set();
      for (const tile of result.visible_tiles) {
        const key = `${tile.tile_id}:${tile.area}`;
        if (seen.has(key)) continue;
        seen.add(key);
        uniqueTiles.push(tile);
      }
      if (uniqueTiles.length > 0) {
        lines.push(
          `可见 tile（${result.visible_tiles.length}，去重 ${uniqueTiles.length}）：` +
            uniqueTiles
              .slice(0, 16)
              .map((tile) => `${tile.rel_dir}${tile.dist}格 ${tile.name}(plv${tile.plv})`)
              .join('、'),
        );
      } else {
        lines.push('可见 tile：视野内没有满足距离规则的 tile。');
      }

      if (result.entities.length > 0) {
        lines.push(
          `其他 Agent：${result.entities
            .map((entity) => `${entity.rel_dir}${entity.dist}格 ${entity.name}`)
            .join('、')}。`,
        );
      }
      lines.push(
        `视野：${result.stats.visible_cells}/${result.stats.cells_total} 格可见，` +
          `${result.stats.occluded_cells} 格被遮挡。`,
      );
      return lines.join('\n');
    }

    inspectCell(x, y, options = {}) {
      const px = Math.round(Number(x));
      const py = Math.round(Number(y));
      if (!Number.isFinite(px) || !Number.isFinite(py)) {
        throw new Error('inspectCell 需要有效的 x/y 坐标');
      }
      if (!this.inBounds(px, py)) throw new Error(`坐标超出地图范围: ${px},${py}`);
      const cell = this.world.getCell(px, py);
      const stack = visibleStack(this.world, px, py, this.config);
      const result = {
        x: px,
        y: py,
        area: cell.area,
        area_path: cell.area_path,
        instances: cell.instances,
        visible: stack.visible,
        hidden: stack.hidden,
        blocks_h: cell.instances.some((tile) => blockCode(tile, 'h')),
        blocks_v: cell.instances.some((tile) => blockCode(tile, 'v')),
      };
      if (options.traceFrom) {
        const from = normalizePoint(options.traceFrom);
        if (from) result.sight = this.trace(from.x, from.y, px, py);
      }
      return result;
    }

    getStats() {
      return {
        width: this.world.width,
        height: this.world.height,
        instances: this.world.instances.size,
        defaultRadius: this.defaultRadius,
      };
    }
  }

  return {
    PerceptionEngine,
    VERSION,
    DEFAULT_RADIUS,
    MAX_RADIUS,
    DEFAULT_CONFIG,
    normalizeFacing,
    relativeOf,
    maxDistanceFor,
    visibleStack,
    tracePath: supercoverPath,
  };
});
