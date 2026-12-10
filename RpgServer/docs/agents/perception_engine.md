# 感知引擎实现说明

本文对应 `docs/semantic_map.md` 的落地实现：给地图打语义标签，并基于 Agent 位置实时计算“它能感知到什么”。

> 当前项目包含两个场景：`village`（本文默认示例，140×100 格）和 `home`（云栖小屋，14×13 格）。多场景通过 `scenes/*.json` 注册，所有 API 都支持 `?scene=home`；小场景的数据位于 `public/assets/home/maze.json`，说明见 [docs/scenes/home_scene.md](../scenes/home_scene.md)。

![感知面板预览](perception_preview.png)

## 1. 数据：maze.json 的语义标签

`public/assets/village/maze.json` 保留原有 `coord`、`collision`、`address`，新增：

> 带标签的 `maze.json` 约 7.9 MB；服务端静态资源启用 gzip 后约 220 KB，浏览器首次打开感知面板时加载一次并缓存引擎实例。

```json
{
  "coord": [53, 14],
  "address": ["亚瑟的公寓", "主人房", "床"],
  "place": "亚瑟的公寓·主人房·床",
  "tile_id": "blocks_2:22",
  "object_id": "key_27",
  "name": "床",
  "category": "interactive",
  "opacity": "transparent",
  "blocks_perception": false,
  "is_key": true,
  "is_environment": false,
  "affordances": ["inspect", "rest", "lie"],
  "semantic_note": "位于亚瑟的公寓·主人房",
  "layer_count": 4,
  "layers": [
    {
      "tile_id": "Room_Builder_32x32:4353",
      "object_id": "terrain:Room_Builder_32x32:4353",
      "name": "室内地板",
      "category": "terrain",
      "opacity": "transparent",
      "blocks_perception": false,
      "is_key": false,
      "is_environment": false,
      "affordances": ["cross"],
      "render_depth": 0,
      "source_layer": "Interior Ground"
    },
    {
      "tile_id": "interiors_pt1:2728",
      "object_id": "key_27",
      "name": "床",
      "category": "interactive",
      "opacity": "opaque",
      "blocks_perception": false,
      "is_key": true,
      "is_environment": false,
      "affordances": ["inspect", "rest", "lie"],
      "render_depth": 0,
      "source_layer": "Interior Furniture L1"
    }
  ]
}
```

### 字段约定

| 字段 | 含义 |
| --- | --- |
| `layers[]` | 当前格子的语义图层，按**底 → 顶**排列；感知时从顶到底扫描 |
| `opacity` | `opaque` 会阻断同格更下层；`transparent` 继续向下 |
| `blocks_perception` | 是否阻断跨格视线/感知 |
| `is_key` | 关键物：交互物、Agent、危险物、任务物等，永远保留 |
| `is_environment` | 参与“最多 3 个”环境降噪的非关键物；墙体/障碍为 `false`，不参与抽样 |
| `affordances` | 可交互动作，例如 `inspect`、`open`、`sit`、`rest`、`browse` |
| `object_id` | 同一完整物体在跨格、跨图层时共享，用于去重 |
| `render_depth` | 渲染深度：普通图层为 0，`Foreground L1/L2` 为 2；用于区分“脚下”和“头顶/前景” |

顶层字段是 `layers[]` 中最高非地面图层的镜像，便于不熟悉多层结构的调用方直接读取。

### 打标签规则

`scripts/tag-maze.js` 从 `tilemap/tilemap.json` 读取 Tiled 图层的真实图块，然后：

1. 地面：优先 `Interior Ground` → `Exterior Ground` → `Bottom Ground`，统一为 `terrain`、`transparent`、不挡视线；
2. 墙体：`Wall` 图层，碰撞格为 `墙壁`（opaque + 挡视线），非碰撞格为 `门洞`（transparent + 不挡视线）；
3. 交互物：`Object Interaction Blocks` 图层 + `address` 叶节点命名，如床、花洒、壁橱、书架、钢琴、货架、柜台；
4. 家具/户外装饰/前景：按图集与碰撞状态分别归为 `prop` / `structure`；
5. 有碰撞但没有可见图层的格子补一个 `障碍物`；
6. 用 4 邻接连通分量合并同一 `object_id`；交互物还会用交互图块 id + 地点叶节点区分不同的床/桌子；
7. 输出 `tile_tags.json` 汇总词典，便于人工复核 AI/规则打标结果。

当前统计：4201 个带标签格子、8102 个语义图层、2019 个去重物体、680 个关键交互格、1720 个挡视线格。室内低矮家具会遮挡同格地面，但不阻断跨格视线；L 形/斜向相接的交互区会并入带贴图的本体。

## 2. 感知算法

入口：`new PerceptionEngine(mazeData)`，然后 `engine.perceive({ x, y }, options)`。

### 2.1 窗口与分级

以 `(x0, y0)` 为中心、半径 `R`（默认 7）取正方形窗口，使用切比雪夫距离：

```
d = max(|x - x0|, |y - y0|)
L0: d = 0
L1: d = 1
L2: d = 2
L3: d = 3
L4: 3 < d <= R
```

### 2.2 跨格视线

从中心到目标格做 Bresenham 光线步进：

- 路径中除目标格外的任意格子 `blocks_perception=true` → 目标不可见；
- 目标格本身是墙时仍可见（能看见墙面）；
- 对角穿墙角时，如果两个正交邻格都是实体，判定为被墙角遮挡；
- 越界格子不可见。

### 2.3 单格多层穿透

每个可见格从 `layers[]` 顶部向下扫描：

- `transparent` 层可见，继续向下；
- `opaque` 层可见，然后停止；
- 结果为“这个格子里实际能看到哪些图层”。

### 2.4 物体去重

同一个 `object_id` 在窗口内可能出现多次（多格床、整面墙、连排货架）。引擎合并为一条记录：

- 保留最近层级（最小 `d`）、最近格、方位；
- `cell_count` 记录覆盖格数；
- 图层属性取最上层可见图层；
- 关键物与 Agent 实体优先保留。

### 2.5 环境物降噪

- `is_key=true` 全部保留；
- `is_key=false && is_environment=true` 的环境物按 `fnv1a(object_id)` 稳定排序，最多保留 3 个；
- 其余汇总为 `background.omitted` 和 `background.omitted_names`；
- 墙体/障碍（`is_environment=false`）不参与抽样，避免把结构信息当成装饰丢掉。

### 2.6 动态实体

调用方可传入其他 Agent：

```js
engine.perceive(center, {
  radius: 7,
  entities: [
    { id: "约翰", name: "约翰", x: 91, y: 74, currently: "正在卧室里" }
  ]
});
```

实体同样受视线遮挡，但不会反过来遮挡其他格子。

### 2.7 深度与“脚下”判定

渲染和语义必须用同一套深度：

- 角色 Sprite 默认 `depth = 0`；
- `Foreground L1/L2` 的图块 `render_depth = 2`，视觉上会盖住角色；
- 中心格扫描时，`render_depth > characterDepth`（默认 0）的图层不进入“脚下”；
- 如果同一个 `object_id` 有高层视觉层，那么它的低层交互标记也一并从脚下排除，避免台球桌同时出现在“脚下”和“头顶”；
- 这些被排除的图层汇总到 `center.overhead`，感知文本会显示“头顶/前景（不计入脚下）”。

例如角色站在台球桌格：

```json
{
  "terrain": "室内地板",
  "underfoot": [],
  "overhead": [
    { "name": "台球桌", "render_depth": 2 }
  ]
}
```

判断角色脚底所在格仍然是 `floor(sprite.x / tileSize)` 与 `floor((body.bottom - 1) / tileSize)`；`render_depth` 只决定这个格子里哪些图层算“脚下语义”，不改变角色占据的逻辑格。

渲染上的半透明“剪影”是 depth 2.5 的视觉副本，只用于避免角色被前景完全盖住，不会改变逻辑 `characterDepth`（仍为 0），也不会影响感知语义。

## 3. 输出结构

```json
{
  "center": {
    "x": 112,
    "y": 21,
    "place": "奥克山学院·教室·教室学生座位",
    "terrain": "室内地板",
    "underfoot": ["教室学生座位"],
    "overhead": []
  },
  "radius": 7,
  "level_counts": { "L0": 1, "L1": 8, "L2": 16, "L3": 20, "L4": 30 },
  "terrain": [{ "name": "室内地板", "count": 30, "nearest_cell": [112, 21] }],
  "key_objects": [
    {
      "object_id": "key_237",
      "name": "教室学生座位",
      "category": "interactive",
      "level": "L0",
      "distance": 0,
      "bearing": "脚下",
      "nearest_cell": [112, 21],
      "cell_count": 1,
      "affordances": ["inspect", "sit"]
    }
  ],
  "environment_objects": [],
  "background": { "total": 0, "kept": 0, "omitted": 0 },
  "structure_objects": [],
  "stats": {
    "cells_total": 225,
    "visible_cells": 38,
    "occluded_cells": 187
  },
  "cells": [
    { "x": 112, "y": 21, "d": 0, "level": "L0", "visible": true, "objects": [] }
  ],
  "text": "……供 LLM 直接阅读的感知文本……"
}
```

`cells[]` 是逐格可见性，前端用它在 Phaser 里绘制感知覆盖层；`text` 是给 Agent/LLM 用的可读摘要。

## 4. 服务端 API

### `GET /api/perception`

参数：

| 参数 | 说明 |
| --- | --- |
| `x`, `y` | 中心格坐标；与 `agent` 二选一 |
| `agent` | 角色名，使用角色档案里的初始坐标，并把其他角色作为实体 |
| `scene` | 场景 id，`village` 或 `home`；省略时使用默认场景 |
| `radius` | 1–12，默认 7 |
| `includeAgents=1` | 即使没有 `agent` 也把其他角色作为实体 |
| `debug=1` | 给每个可见格附加图层名称 |
| `depth` | 角色渲染深度，默认 0；高于该深度的中心格图层归入 `center.overhead` |
| `format=text` | 返回纯文本而非 JSON |

示例：

```bash
curl "http://127.0.0.1:3000/api/perception?x=112&y=21&radius=7"
curl "http://127.0.0.1:3000/api/perception?agent=梅&radius=7&format=text"
curl "http://127.0.0.1:3000/api/perception?scene=home&agent=林晚&radius=7&format=text"
```

### `GET /api/tile`

查看单个格子的完整标签；可加 `fromX`/`fromY` 返回从该点到目标格的视线检测。

```bash
curl "http://127.0.0.1:3000/api/tile?x=53&y=14&fromX=53&fromY=15"
```

## 5. 前端可视化

- 按 `P` 或点击顶部“感知”按钮打开右侧“可见世界”面板；
- 角色每跨过一个格子，面板与地图覆盖层自动刷新；
- 覆盖层颜色：L0 金色、L1 绿色、L2 蓝色、L3 紫色、L4 灰蓝；不可见格为极淡红色；
- 圆点：金色 = 关键物/Agent，绿色 = 保留的环境物，蓝色 = 结构/障碍；
- 当选中角色与 Foreground 图块重叠时，会在前景之上绘制半透明角色剪影，避免走到墙后/台球桌下完全消失；剪影只针对选中角色，其他 NPC 仍遵循前景遮挡；
- 面板可切换半径 3/5/7/10、开关叠加层、复制完整 JSON；
- `/?perception=1` 会在场景载入后自动打开面板，便于自动化截图与调试。

## 6. 测试

```bash
npm test
```

覆盖：

- 单格透明/不透明穿透；
- 直线遮挡、目标墙可见、对角墙角遮挡；
- 多格同 `object_id` 去重；
- 环境物最多保留 3 个；
- 视线内/墙后 Agent 实体；
- 真实 `maze.json` 的卧室感知、墙体标签与实体。

## 7. 已知边界

- `maze.json` 的 `tiles[]` 只覆盖小镇可交互区域（4201 格）；窗口边缘或小镇外的未标注格会退化为一层“未标注地面”，但仍参与视线计算；
- 复杂家具的语义名来自 `address` 叶节点与图集规则，非交互家具统称“家具”；可继续在 `tile_tags.json` 上人工精修；
- 当前是“一次感知一个角色”的同步函数，单次计算在 225 格窗口内为毫秒级；多 Agent 大规模并发时可缓存视线结果或做分帧。
