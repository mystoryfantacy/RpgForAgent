把交互机关与互动行为拆成独立 JS 脚本后，核心设计目标是：**场景 JSON 只声明“事件键名 -> 脚本方法名”**，**引擎在加载场景时动态加载该脚本并解析全部 tile/object/item/space**，**运行时维护一份权威世界状态（`WorldState`）**，**触发时把 `context`、被触发的 `tile` 引用、触发的 `agent` 引用（以及可选附加参数）传给脚本方法**。

下面给出配套的 **场景脚本规范**、**`context` 结构与维护机制**，以及**加载与运行时调用的 JS 参考实现**。

---

### 一、 配套场景脚本的约定写法

每个场景可以配一个独立脚本（如 `scenes/home_01/interactions.js`），导出一个方法映射对象（或具名导出函数）：

```js
// scenes/home_01/interactions.js
// 约定签名：fn(context, tile, agent, payload?)
export default {
  // 示例1：用锈蚀钥匙打开上锁的门/柜，并修改场景状态
  async func1(context, tile, agent, payload = {}) {
    const hasKey = context.agents.hasItem(agent.id, "itm_rusty_key");
    if (!hasKey) {
      context.emit("feedback", {
        agentId: agent.id,
        pos: tile.pos,
        text: "门锁锈住了，需要一把钥匙。"
      });
      return { ok: false, reason: "missing_key" };
    }

    // 通过 context 修改权威状态（自动更新 tile 运行时状态、物品归属与版本号 seq）
    context.world.setTileState(tile.id, "unlocked");
    context.world.setTileAttr(tile.id, "cln", false);
    context.agents.consumeItem(agent.id, "itm_rusty_key");

    // 也可查询或影响其他 tile / 场景其他 agent
    const chair = context.world.getTileById("tl_chair_bloody");
    if (chair) {
      context.world.setTileNote(chair.id, "钥匙孔旁留有擦拭痕迹");
    }

    context.emit("anim", {
      type: "unlock_door",
      targetTileId: tile.id,
      pos: tile.pos,
      actorId: agent.id
    });

    return { ok: true };
  },

  // 示例2：检查带血椅子，根据 Agent 感知等级返回不同线索
  async func2(context, tile, agent) {
    const detail = agent.plv >= 3
      ? "椅面血迹已干涸，边缘有拖拽划痕。"
      : "椅子看起来有些旧，颜色偏暗。";

    context.emit("clue", {
      agentId: agent.id,
      pos: tile.pos,
      text: detail
    });

    return { ok: true, detail };
  }
};

```

> **设计要点**：脚本方法本身尽量保持纯业务编排，**不直接操作 Phaser/DOM 渲染节点**，而是通过 `context.world`、`context.agents`、`context.emit` 改状态和发演出事件。

---

### 二、 `context` 里放什么、加载时怎么放入、后续怎么维护

#### 1. 加载场景时：把解析后的 Tile 放进哪里？

在引擎加载场景（`loadScene(sceneJson, scriptModule)`）阶段，建议把解析结果拆成两层放进 `context.world`：

* **静态蓝图（只读元数据）**：
* `tilesById`：每个 `tile_id` 的合并属性（schema 默认 + object 原型 + tile 覆盖）、`obj_id`、`area`、`affordances`、`triggers` 映射。
* `gridCells`：`w × h` 二维格子，每个 `(x, y)` 格存该处叠放的 `tile_id` 列表。
* `spaceTree`：展开后的区域层级与路径名称。


* **运行时可变状态（权威状态，随交互和移动持续变化）**：
* `tileRuntimeState`：`Map<tileId, { state, attrsOverride, notes, items }>`，只存变化或初始动态态，避免每次改状态都深拷贝整张大地图。
* `seq`：全局状态版本号，每次状态变更递增，用于生成增量 CSV 快照与同步客户端演出。



#### 2. 后续怎么维护？（4 条规则防状态漂移）

1. **单一写入入口**：脚本和引擎不要直接改 `tile.attributes` 裸对象，统一走 `context.world.setTileState` / `setTileAttr` / `moveTile` 等方法。
2. **动态属性优先于静态属性**：读取某格或某 Tile 的当前快照时，按 `baseDefaults -> object.attrs -> tile.attrs -> tileRuntime.attrsOverride` 合成，保证修改后立刻生效且可追溯。
3. **网格与坐标同步**：如果某个可移动 Tile（如椅子、箱子）发生位移（`mv: true`），`context.world.moveTile(tileId, toX, toY)` 必须同时更新该 Tile 的当前坐标记录与原/新坐标格的 `tile_id` 列表，防止出现“格子和实体坐标不一致”。
4. **每次变更推进 `seq` 并记变更集**：状态一变就 `seq++` 并记录变更项，这样服务端既能为每个 Agent 算最新的可见 CSV，也能向客户端推送对应的演出指令。

---

### 三、 加载与运行时调用的完整实现示例

下面给出一个可直接参考的引擎核心类（`SceneTriggerEngine`），演示**加载脚本**、**解析 Tile 进 `context**`、**维护运行时状态**以及**传入 `(context, tile, agent, payload)` 调用触发器**：

```js
export class SceneTriggerEngine {
  constructor({ attributeSchema, agentRegistry, onEvent }) {
    this.attributeSchema = attributeSchema; // 共享 schema 的默认值映射
    this.agentRegistry = agentRegistry;     // 外部或引擎维护的 Agent 管理器
    this.onEvent = onEvent || (() => {});   // 向外部/客户端/快照层派发事件

    this.scene = null;
    this.scriptHandlers = new Map();
    this.worldState = {
      seq: 0,
      tilesById: new Map(),      // 解析后的 Tile 静态 + 运行时视图
      grid: [],                  // grid[y][x] -> tileId[]
      space: new Map(),
      items: new Map(),
      eventLog: []
    };
  }

  // 1. 加载场景定义 + 配套 JS 脚本模块
  async loadScene(sceneJson, scriptModuleOrUrl) {
    this.scene = sceneJson;
    this.scriptHandlers.clear();

    // 动态加载配套 JS 脚本（支持传入已导入模块对象或脚本路径/URL）
    const mod = typeof scriptModuleOrUrl === "string"
      ? await import(scriptModuleOrUrl)
      : scriptModuleOrUrl;
    const exportedHandlers = mod?.default ?? mod ?? {};

    // 校验并绑定场景声明的 triggers: { "trg01": "func1" }
    for (const [trgKey, fnName] of Object.entries(sceneJson.triggers || {})) {
      const fn = exportedHandlers[fnName];
      if (typeof fn !== "function") {
        throw new Error(`Trigger "${trgKey}" references missing function "${fnName}"`);
      }
      this.scriptHandlers.set(trgKey, fn);
    }

    // 展开空间层级
    this._hydrateSpace(sceneJson.space || {});

    // 合并默认属性 + object 原型 + tile 实例，生成解析后的 Tile 存入 worldState
    this._hydrateTiles(sceneJson);

    // 展开分层网格（slice / enum / map / flat）
    this._hydrateGrid(sceneJson.grid_meta, sceneJson.grid || {});

    // 初始化可拾取物品
    this._hydrateItems(sceneJson.items || {});

    this.worldState.seq = 1;
    return this;
  }

  // 2. 运行时触发某个 Tile 上的事件
  async invokeTrigger(triggerKey, tileIdOrPos, agentId, payload = {}) {
    const fn = this.scriptHandlers.get(triggerKey);
    if (!fn) {
      throw new Error(`Unknown trigger key: "${triggerKey}"`);
    }

    const tile = this._resolveTileRef(tileIdOrPos);
    if (!tile) {
      throw new Error(`Target tile not found: ${JSON.stringify(tileIdOrPos)}`);
    }

    const agent = this.agentRegistry.getAgent(agentId);
    if (!agent) {
      throw new Error(`Triggering agent not found: "${agentId}"`);
    }

    // 构造每次调用都新鲜对齐当前状态的 context
    const context = this._createContext(tile, agent);

    // 按约定传入 (context, tile, agent, payload)
    return await fn(context, tile, agent, payload);
  }

  // 3. 构造传入脚本的 context，封装受控的状态读写与查询能力
  _createContext(currentTile, currentAgent) {
    const self = this;

    const bumpSeq = (kind, detail) => {
      self.worldState.seq += 1;
      const entry = { seq: self.worldState.seq, kind, detail, ts: Date.now() };
      self.worldState.eventLog.push(entry);
      self.onEvent("state_changed", entry);
    };

    return {
      sceneId: self.scene.scene_id,
      get seq() {
        return self.worldState.seq;
      },
      tile: currentTile,
      agent: currentAgent,

      // 场景与 Tile 查询/维护接口
      world: {
        getTileById(tileId) {
          return self.worldState.tilesById.get(tileId) || null;
        },
        getTilesAt(x, y) {
          const ids = self.worldState.grid?.[y]?.[x] || [];
          return ids.map((id) => self.worldState.tilesById.get(id)).filter(Boolean);
        },
        getSpacePath(areaId) {
          return self.worldState.space.get(areaId)?.path || [];
        },
        setTileState(tileId, nextState) {
          const t = self.worldState.tilesById.get(tileId);
          if (!t) return false;
          t.state = nextState;
          bumpSeq("tile_state", { tileId, state: nextState });
          return true;
        },
        setTileAttr(tileId, attrKey, value) {
          const t = self.worldState.tilesById.get(tileId);
          if (!t) return false;
          t.attributes[attrKey] = value;
          bumpSeq("tile_attr", { tileId, attrKey, value });
          return true;
        },
        setTileNote(tileId, noteText) {
          const t = self.worldState.tilesById.get(tileId);
          if (!t) return false;
          t.notes.push(noteText);
          bumpSeq("tile_note", { tileId, note: noteText });
          return true;
        },
        moveTile(tileId, toX, toY) {
          const t = self.worldState.tilesById.get(tileId);
          const { w, h } = self.scene.grid_meta;
          if (!t || !t.pos || toX < 0 || toX >= w || toY < 0 || toY >= h) return false;

          const { x: fromX, y: fromY } = t.pos;
          const fromList = self.worldState.grid[fromY][fromX];
          const idx = fromList.indexOf(tileId);
          if (idx !== -1) fromList.splice(idx, 1);

          self.worldState.grid[toY][toX].push(tileId);
          t.pos = { x: toX, y: toY };
          bumpSeq("tile_move", { tileId, from: [fromX, fromY], to: [toX, toY] });
          return true;
        }
      },

      // Agent 查询与背包/状态接口
      agents: {
        get(id) {
          return self.agentRegistry.getAgent(id);
        },
        getAll() {
          return self.agentRegistry.getAllAgents();
        },
        hasItem(id, itemId) {
          return self.agentRegistry.hasItem(id, itemId);
        },
        consumeItem(id, itemId) {
          const ok = self.agentRegistry.consumeItem(id, itemId);
          if (ok) bumpSeq("agent_consume_item", { agentId: id, itemId });
          return ok;
        },
        giveItem(id, itemId) {
          const ok = self.agentRegistry.giveItem(id, itemId);
          if (ok) bumpSeq("agent_give_item", { agentId: id, itemId });
          return ok;
        }
      },

      // 派发演出/线索/提示事件（供客户端播放动画或写入 Agent 感知/日志）
      emit(eventName, payload) {
        self.onEvent(eventName, {
          ...payload,
          seq: self.worldState.seq
        });
      }
    };
  }

  _resolveTileRef(tileIdOrPos) {
    if (typeof tileIdOrPos === "string") {
      return this.worldState.tilesById.get(tileIdOrPos) || null;
    }
    if (tileIdOrPos && typeof tileIdOrPos.x === "number" && typeof tileIdOrPos.y === "number") {
      const ids = this.worldState.grid?.[tileIdOrPos.y]?.[tileIdOrPos.x] || [];
      const topId = ids[ids.length - 1];
      return topId ? this.worldState.tilesById.get(topId) || null : null;
    }
    return null;
  }

  _hydrateSpace(spaceDef) {
    this.worldState.space.clear();
    const resolvePath = (zoneId, visited = new Set()) => {
      if (visited.has(zoneId)) return [];
      visited.add(zoneId);
      const raw = spaceDef[zoneId];
      if (!raw) return [zoneId];
      if (raw.length === 2 && typeof raw[0] === "string" && raw[0].startsWith("$")) {
        const parentId = raw[0].slice(1);
        return [...resolvePath(parentId, visited), raw[1]];
      }
      return [raw[raw.length - 1]];
    };
    for (const zoneId of Object.keys(spaceDef)) {
      this.worldState.space.set(zoneId, {
        id: zoneId,
        path: resolvePath(zoneId)
      });
    }
  }

  _hydrateTiles(sceneJson) {
    this.worldState.tilesById.clear();
    const baseDefaults = {};
    for (const [k, def] of Object.entries(this.attributeSchema || {})) {
      baseDefaults[k] = structuredClone(def.default);
    }

    for (const [tileId, tileDef] of Object.entries(sceneJson.tiles || {})) {
      const objDef = sceneJson.objects?.[tileDef.obj_id] || { name: tileId, attributes: {}, notes: [] };
      const mergedAttrs = {
        ...structuredClone(baseDefaults),
        ...structuredClone(objDef.attributes || {}),
        ...structuredClone(tileDef.attributes || {})
      };

      this.worldState.tilesById.set(tileId, {
        id: tileId,
        objId: tileDef.obj_id,
        name: objDef.name,
        area: tileDef.area,
        state: "default",
        pos: null, // 展开 grid 时回填坐标
        attributes: mergedAttrs,
        affordances: [...(tileDef.affordances || [])],
        notes: [...(objDef.notes || [])]
      });
    }
  }

  _hydrateGrid({ w, h }, gridLayers) {
    this.worldState.grid = Array.from({ length: h }, () =>
      Array.from({ length: w }, () => [])
    );

    const pushTile = (x, y, tileIds) => {
      if (x < 0 || x >= w || y < 0 || y >= h) return;
      for (const tid of tileIds) {
        this.worldState.grid[y][x].push(tid);
        const tileObj = this.worldState.tilesById.get(tid);
        if (tileObj && !tileObj.pos) {
          tileObj.pos = { x, y };
        }
      }
    };

    for (const layer of Object.values(gridLayers)) {
      if (layer.type === "slice") {
        const [x0, x1] = layer.idx.x;
        const [y0, y1] = layer.idx.y;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            pushTile(x, y, layer.fill);
          }
        }
      } else if (layer.type === "enum") {
        for (const [x, y] of layer.idx) {
          pushTile(x, y, layer.fill);
        }
      } else if (layer.type === "map") {
        for (const [coordKey, tileIds] of Object.entries(layer.map)) {
          const [x, y] = coordKey.split(",").map(Number);
          pushTile(x, y, tileIds);
        }
      } else if (layer.type === "flat") {
        if (layer.order === "row_major_yx") {
          layer.fill.forEach((row, y) => {
            row.forEach((tileIds, x) => pushTile(x, y, tileIds));
          });
        } else if (layer.order === "col_major_xy") {
          layer.fill.forEach((col, x) => {
            col.forEach((tileIds, y) => pushTile(x, y, tileIds));
          });
        }
      }
    }
  }

  _hydrateItems(itemsDef) {
    this.worldState.items.clear();
    for (const [itemId, itemDef] of Object.entries(itemsDef)) {
      this.worldState.items.set(itemId, {
        id: itemId,
        ...structuredClone(itemDef)
      });
    }
  }
}

```

---

### 四、 与整体架构衔接的 3 个小建议

1. **多实例或复用同一 Tile 原型时**：如果多个格子共用同一个 `tl_id`（例如多块相同的地板或椅子），建议在 `_hydrateGrid` 里为每个网格实例生成独立实例对象（如 `tl1#1,2`）或维护坐标级运行时状态，避免改 `1,2` 的椅子状态时误改 `3,4` 的椅子。
2. **脚本执行边界**：如果场景脚本由可信开发者维护，直接 `import()` 即可；若未来允许外部/Agent 动态生成脚本，建议放在受限沙箱或白名单 API 下执行，防止越权访问全局对象。
3. **与快照/演出的联动**：当脚本通过 `context.world.*` 或 `context.emit(...)` 触发变更后，`onEvent` 拿到最新的 `seq` 和事件负载，即可同步刷新受影响 Agent 的 CSV 快照，并向客户端发送动画指令等待 `anim_done`。
