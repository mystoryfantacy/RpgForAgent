下面把你定义的 Agent 感知规则整理为一套**可直接放入项目配置的 JSON 配置 + 感知输出结构**，并把模糊的边界条件（如 `plv=1`、`3-5` 与 `5-10` 的区间交界、距离度量方式）做了明确约定，方便开发和联调时直接打印调试。

---

### 一、 感知规则与调试配置 JSON（`perception_config.json`）

```json
{
  "schema_version": "0.1.0",
  "debug": {
    "enabled": true,
    "log_filtered_reasons": true,
    "attach_debug_meta": true,
    "dump_raw_candidates": false
  },
  "distance": {
    "metric": "chebyshev",
    "description": "chebyshev 为 8 方向网格距离 max(|dx|,|dy|)，manhattan 为 4 方向 |dx|+|dy|，euclidean 为欧氏距离"
  },
  "plv_rules": {
    "0": {
      "min_dist": 0,
      "max_dist": 1,
      "inclusive_min": true,
      "inclusive_max": true
    },
    "1": {
      "min_dist": 0,
      "max_dist": 1,
      "inclusive_min": true,
      "inclusive_max": true
    },
    "2": {
      "min_dist": 0,
      "max_dist": 2,
      "inclusive_min": true,
      "inclusive_max": true
    },
    "3": {
      "min_dist": 3,
      "max_dist": 5,
      "inclusive_min": false,
      "inclusive_max": true
    },
    "4": {
      "min_dist": 5,
      "max_dist": 10,
      "inclusive_min": false,
      "inclusive_max": true
    },
    "max": {
      "min_dist": 0,
      "max_dist": null,
      "inclusive_min": true,
      "inclusive_max": true
    }
  },
  "blocking": {
    "vertical_stack_code": "v",
    "horizontal_los_code": "h",
    "hv_treated_as_both": true,
    "v_blocks_lower_layers_same_cell": true,
    "h_blocks_line_of_sight_through_cell": true,
    "target_cell_h_blocks_self": false
  },
  "orientation": {
    "facings": ["north", "east", "south", "west"],
    "grid_axes": {
      "right_x": 1,
      "down_y": 1
    },
    "relative_labels": {
      "front": "前",
      "back": "后",
      "left": "左",
      "right": "右",
      "front_left": "前左",
      "front_right": "前右",
      "back_left": "后左",
      "back_right": "后右",
      "self": "脚下"
    }
  },
  "landmarks": {
    "affordance_key": "mark",
    "expose_as_target_address": true
  }
}

```

---

### 二、 核心判定逻辑说明（与配置对应）

1. **距离与 `plv` 区间**
* `inclusive_min: false` 且 `min_dist: 3` 表示距离 `> 3` 且 `<= 5`（即 `4, 5`）；`5` 到 `10` 同理为 `> 5` 且 `<= 10`（即 `6..10`），避免 `5` 落在两个桶里产生歧义。若希望闭区间 `[3, 5]` 和 `[5, 10]`，把 `inclusive_min` 设为 `true` 即可。
* `plv=1` 在配置里补了默认 `0..1` 兜底，防止共享 `attribute_schema` 默认 `plv: 1` 时查不到规则。


2. **遮挡判定（`block=v` 与 `block=h`）**
* **`block = "v"`（垂直层叠遮挡）**：在同一网格 `(x, y)` 内，若上方图层存在 `block` 含 `"v"` 的 tile，则该格子中**位于其下方的图层 tile** 被遮挡，不进入感知结果。
* **`block = "h"`（水平/路径视线遮挡）**：从 Agent 所在格 `(ax, ay)` 到目标格 `(tx, ty)` 的视线路径中间经过的格子，若存在 `block` 含 `"h"` 的 tile，则目标格及后方物体被遮挡（当 `target_cell_h_blocks_self: false` 时，挡住视线本身仍可感知该阻挡物本身，但无法看穿其后的物体）。
* 若存在 `"hv"`，同时生效上述两条规则。


3. **相对方位（前后左右）**
* 设 Agent 坐标 `(ax, ay)`、朝向 `facing`（如 `"north"` / `"east"` / `"south"` / `"west"`），目标格 `(tx, ty)` 的位移向量为 `dx = tx - ax`、`dy = ty - ay`。
* 先把 `(dx, dy)` 旋转/映射到以 Agent 朝向为 `+Y_forward`（前）、右侧为 `+X_right`（右）的局部坐标系 `(forward, right)`，再按主轴或象限映射为 `"前"` / `"后"` / `"左"` / `"右"`（斜向可选 `"前左"` / `"前右"` / `"后左"` / `"后右"`）。


4. **地标/记号（`affordance` 含 `"mark"`）**
* 凡是进入感知结果且 `affordances` 包含 `"mark"` 的 tile，额外提取到 `landmarks` 列表，带上 `tile_id`、`pos`、`rel_dir` 和 `target_address`（如 `"scene:home_01#tl_mark_01@3,2"`），供 Agent 规划和移动决策直接选作目标地址。



---

### 三、 感知输出与调试结构示例（`PerceptionSnapshot`）

开发期把这份结构直接打印到控制台或观战调试面板，就能一眼看出“为什么看到/没看到某个 tile”：

```json
{
  "seq": 12,
  "agent_id": "agent_a",
  "origin": {
    "pos": { "x": 2, "y": 2 },
    "area": "zone1",
    "facing": "east"
  },
  "visible_tiles": [
    {
      "tile_id": "tl_table_01",
      "obj_id": "obj2",
      "layer": "layer2",
      "pos": { "x": 4, "y": 2 },
      "dist": 2,
      "plv": 5,
      "rel_dir": "前",
      "local_vec": { "forward": 2, "right": 0 },
      "affordances": ["inspect", "mark"],
      "is_landmark": true,
      "debug": {
        "plv_matched": "2",
        "los_blocked_by": null,
        "vertical_blocked_by": null
      }
    }
  ],
  "landmarks": [
    {
      "tile_id": "tl_table_01",
      "name": "一张桌子",
      "pos": { "x": 4, "y": 2 },
      "dist": 2,
      "rel_dir": "前",
      "target_address": "home_01:4,2:tl_table_01"
    }
  ],
  "debug_filtered": [
    {
      "tile_id": "tl_floor_under_wall",
      "pos": { "x": 3, "y": 2 },
      "reason": "blocked_by_v",
      "blocker_tile_id": "tl_wall_01"
    },
    {
      "tile_id": "tl_pot_01",
      "pos": { "x": 6, "y": 2 },
      "reason": "blocked_by_h",
      "blocker_tile_id": "tl_cabinet_01"
    }
  ]
}

```

把 `debug.log_filtered_reasons` 和 `debug.attach_debug_meta` 设成 `true` 跑联调，正式发版或压测时关掉即可，不用改核心感知算法。