# 云栖小屋 · 两室一厅一卫小场景

![云栖小屋](home_preview.png)

这是当前唯一启用的可玩场景，从 `village` 素材库中的「林氏家族的房子」裁切重制而来。地图只有 **14×13 格（448×416 像素）**，住着两位 Agent：插画师 **林晚** 和独立开发者 **江屿**。village 本身不再注册为可玩场景，但它的图集、贴图和原始地图仍作为小屋的素材来源保留。

- 入口：<http://127.0.0.1:3000/>（默认场景），或 <http://127.0.0.1:3000/home>
- 多场景框架保留：新增场景后左上角「场景」下拉框会自动出现；当前只有 `home`，下拉框自动隐藏
- 语义数据：`public/assets/home/scene.json`（compact scene + semantic_layers + interaction_meta）
- 物理数据：`public/assets/home/physics.json`（默认 solid 层，当前没有手绘形状）
- 交互脚本：`public/assets/home/interactions.mjs`
- 地图画面：`public/assets/home/tilemap/tilemap.json`
- 场景配置：`scenes/home.json`
- 角色档案：`public/assets/home/agents/<角色名>/agent.json`
- 编辑器：<http://127.0.0.1:3000/editor?scene=home>

![带 HUD 的云栖小屋](home_ui_preview.png)

## 1. 房间布局

坐标是裁切后的局部坐标 `(x, y)`，左上角为 `(0, 0)`。

```
    0 1 2 3 4 5 6 7 8 9 10 11 12 13
 0  # # # # # L L # L #  #  #  #  #
 1  # L L L L L L K # #  B  B  B  #
 2  # L L L L L L K # #  #  #  B  #
 3  # L L # # L L K # #  B  B  B  #
 4  # L L # # L L K # #  B  B  B  #
 5  # L L L L L L K K #  #  B  B  #
 6  # L L L L L L L L K  C  C  C  #
 7  # C C # # # # # # C  C  C  #  C
 8  # C C # # C C C # C  C  C  #  C
 9  # 1 1 1 1 # # # 2 2  2  2  #  #
10  # # # 1 1 1 # 2 2 2  #  2  2  #
11  # # 1 1 1 1 # 2 2 2  2  2  2  #
12  # # # # # # # # # #  #  #  #  #
```

| 图例 | 房间 | 大约位置 |
| --- | --- | --- |
| `L` | 客厅 | 左上，含餐桌、四把椅子、地毯、壁炉/书架 |
| `K` | 厨房 | 客厅右侧的窄条，含冰箱、水槽、灶台 |
| `B` | 卫生间 | 右上，含马桶、洗手池、淋浴 |
| `1` | 主卧（林晚） | 左下，含床、书桌、衣柜 |
| `2` | 次卧（江屿） | 右下，含床、书桌、衣柜 |
| `C` | 走廊 | 连接客厅、卧室、卫生间和厨房的过道 |
| `#` | 墙体/碰撞 | 裁切边界与室内隔墙 |

> 小屋是封闭场景：四周边界和室外草地都按碰撞处理，角色不会走出地图。底部中间保留了一小条草地视觉，作为“门口/院落”的提示。

## 2. 两位居民

| 角色 | 身份 | 初始位置 | 初始活动 |
| --- | --- | --- | --- |
| 林晚 | 28 岁，自由插画师 | 客厅 `(4, 6)` | 在餐桌旁挑速写稿，准备寄给杂志社 |
| 江屿 | 31 岁，独立开发者 | 次卧 `(9, 9)` | 在书桌前调试音乐生成代码，桌上有一杯凉茶 |

两位角色的贴图与头像复用自 `village` 素材库，但拥有独立的人设、当前活动和空间归属。选中角色后可以用方向键移动，镜头固定展示全屋，不跟随滚动，方便同时观察两个人。

## 3. 数据从哪来

`scripts/build-home-scene.js` 从 village 地图的 **林氏家族的房子** 裁出 `x=86..99, y=64..76` 的 14×13 区域：

```bash
npm run build:home
```

生成：

1. `public/assets/home/tilemap/tilemap.json`
   - 14×13 的 Tiled tilemap；
   - 只保留小地图实际用到的 6 个图集：`CuteRPG_Field_B/C`、`Room_Builder_32x32`、`interiors_pt1/pt2/pt5`；
   - 保留 `Bottom Ground`、`Interior Ground`、`Wall`、`Interior Furniture L1/L2`、`Foreground L1/L2` 等图层，前景层继续以 depth 2 盖住角色。
2. `public/assets/home/scene.json`
   - compact scene：短 id（`zone0 / obj0 / tl0 / trg0 / g0`）+ `space/objects/tiles/grid`；
   - 182 个格、256 个 tile 实例、22 个 object 原型、45 个 tile 变体、83 个碰撞格、32 个 `mark` 格；
   - 把 village 的房间名重写为：`客厅 / 厨房 / 卫生间 / 主卧 / 次卧 / 走廊`；
   - 把家具名本地化：`公共休息室桌子 → 餐桌`、`烹饪区 → 灶台`、`浴室洗手池 → 洗手池`、`壁橱 → 衣柜` 等；
   - 给关键物补充短描述，例如“床铺得整整齐齐，枕头边放着一本书”；
   - 地面用 `slice` 按房间矩形铺满，墙/门/家具用 `map` 放置；同一格多物体按 `rlayer` 堆叠；
   - `affordances` 只使用 `mark`：房间锚点和关键物都可作为 Agent 的定位寻址目标；
   - `semantic_layers` 把 28 个 grid 填充操作归为“区域填充 sl0（slice）”和“逐格放置 sl1（map）”两个语义图层；单格编辑会写入对应层的 `overrides`；
   - `interaction_meta` 为 trg0..trg10 提供菜单标题、描述和动作（如坐下/打开/休息/查看），可由编辑器脚本面板修改；
   - 把裁切带进来的室外边缘封成碰撞，避免角色走到画面外的虚空里。

生成结果可以直接提交到仓库；需要调整裁切范围或房间重命名时再跑一次脚本。

## 4. 感知与 API

小屋使用新的 `PerceptionSnapshot` 感知引擎，默认半径 7；`plv` 只设最大可见距离，`blk` 区分同格垂直遮挡与跨格视线遮挡，方向由 `facing` 决定：

```bash
# 文本感知
curl "http://127.0.0.1:3000/api/perception?scene=home&agent=林晚&format=text"

# JSON 感知（可指定朝向）
curl "http://127.0.0.1:3000/api/perception?scene=home&agent=江屿&facing=south&radius=7"

# 单格语义
curl "http://127.0.0.1:3000/api/tile?scene=home&x=4&y=6"
```

示例输出：

```text
林晚 位于「云栖小屋·客厅」(4, 6)，朝向 east，半径 7。
可定位（7）：
- 脚下 0格 客厅 → home_01:4,6:tl26
- 前左 1格 餐桌 → home_01:5,5:tl18
- 前左 3格 冰箱 → home_01:7,4:tl22
- 前左 3格 厨房 → home_01:7,3:tl20
可见 tile（27，去重 12）：脚下0格 室内地板(plv1)、前左1格 餐桌(plv3)、右1格 墙壁(plv3)……
视野：63/156 格可见，93 格被遮挡。
```

多场景 API：

| 路径 | 说明 |
| --- | --- |
| `GET /api/scenes` | 列出所有场景与默认场景 |
| `GET /api/scene?scene=home` | 小场景数据（角色、碰撞、地址、资源 URL） |
| `GET /api/perception?scene=home&agent=林晚` | 以角色为中心感知 |
| `GET /api/tile?scene=home&x=4&y=6` | 单格完整语义 |
| `GET /home` | 302 到 `/?scene=home` |

## 5. 前端行为

- 当前只有 `home` 一个场景，左上角「场景」下拉框会自动隐藏；新增场景后会自动出现；
- 小场景使用 `autoZoom`：根据窗口大小计算缩放，并把整张地图固定在画面中央，不跟随角色滚动；
- `H` 隐藏/显示 HUD，方便截图和全屏观察；
- `P` 打开感知面板，感知覆盖层会显示可见 tile、`mark` 可定位目标、被遮挡/被距离过滤的格子；
- `Q` / `E` 或底部头像切换角色；方向键移动选中的角色。

![感知面板](home_perception_preview.png)

## 6. 已知边界

- 这是裁切场景，不是重新绘制的独立 Tiled 工程；如果要改墙体布局，可以直接在编辑器里改视觉图层/语义图层/物理碰撞，或回到 village 地图编辑后重新裁切。
- 小屋的交互脚本是 `public/assets/home/interactions.mjs`，由 `scene-engine.js` 绑定到 `trg0..trg10`。`affordances` 目前只表示 `mark`（可定位寻址），交互行为由 `trg` + 脚本 + `interaction_meta` 处理。
- 物理地图当前只有默认 `solid` 层，没有手绘形状；小屋的碰撞主要来自语义 tile 的 `cln` 属性。可以在编辑器里新增物理层/形状来补充更精细的碰撞。
- 顶部与底部的草地是裁切窗口带进来的室外像素；底部草地不可到达，顶部草地属于客厅边缘的视觉开口。
