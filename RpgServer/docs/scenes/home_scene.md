# 云栖小屋 · 两室一厅一卫小场景

![云栖小屋](home_preview.png)

这是一个从 `village` 大场景里裁出来的独立室内小场景，用来替代 140×100 的小镇做快速调试。地图只有 **14×13 格（448×416 像素）**，住着两位 Agent：插画师 **林晚** 和独立开发者 **江屿**。

- 入口：<http://127.0.0.1:3000/?scene=home>（或 <http://127.0.0.1:3000/home>）
- 场景切换：左上角「场景」下拉框，或 URL 参数 `?scene=home` / `?scene=village`
- 地图数据：`public/assets/home/maze.json`
- 地图画面：`public/assets/home/tilemap/tilemap.json`
- 场景配置：`scenes/home.json`
- 角色档案：`public/assets/home/agents/<角色名>/agent.json`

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
2. `public/assets/home/maze.json`
   - 182 个语义格、354 个语义图层、83 个去重物体、26 个关键格；
   - 把 village 的房间名重写为：`客厅 / 厨房 / 卫生间 / 主卧 / 次卧 / 走廊`；
   - 把家具名本地化：`公共休息室桌子 → 餐桌`、`烹饪区 → 灶台`、`浴室洗手池 → 洗手池`、`壁橱 → 衣柜` 等；
   - 给关键物补充短描述，例如“床铺得整整齐齐，枕头边放着一本书”；
   - 关键物使用稳定的 `object_id`（如 `home:living:dining_table`、`home:master:bed`），保证跨格家具在感知里只出现一次；
   - 把裁切带进来的室外边缘封成碰撞，避免角色走到画面外的虚空里。

生成结果可以直接提交到仓库；需要调整裁切范围或房间重命名时再跑一次脚本。

## 4. 感知与 API

小屋沿用 village 的感知引擎，默认半径 7、环境物上限 3、角色深度 0：

```bash
# 文本感知
curl "http://127.0.0.1:3000/api/perception?scene=home&agent=林晚&format=text"

# JSON 感知
curl "http://127.0.0.1:3000/api/perception?scene=home&agent=江屿&radius=7"

# 单格语义
curl "http://127.0.0.1:3000/api/tile?scene=home&x=4&y=6"
```

示例输出：

```text
林晚 位于「云栖小屋·客厅」(4, 6)，感知半径 7。
L0 脚下：室内地板。
关键感知（5）：
- L1 东北 1格 餐桌（inspect/use/sit），桌面上摊着一张手绘草图，旁边放着两只杯子。
- L3 东北 3格 冰箱（inspect/open/take）……
- L4 东北 4格 灶台（inspect/use/cook）……
- L4 东北 5格 水槽（inspect/use/wash）……
- L4 西北 5格 置物架（inspect/browse/take）……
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

- 左上角「场景」下拉框切换 `home` / `village`；也可以用 `SCENE=home npm start` 把默认入口直接设为小屋；
- 小场景使用 `autoZoom`：根据窗口大小计算缩放，并把整张地图固定在画面中央，不跟随角色滚动；
- `H` 隐藏/显示 HUD，方便截图和全屏观察；
- `P` 打开感知面板，感知覆盖层会显示逐格可见性、关键物、环境物和结构物；
- `Q` / `E` 或底部头像切换角色；方向键移动选中的角色。

![感知面板](home_perception_preview.png)

## 6. 已知边界

- 这是裁切场景，不是重新绘制的独立 Tiled 工程；如果要改墙体布局，最好回到 village 地图编辑后再重新裁切，或直接维护 `public/assets/home/tilemap/tilemap.json`。
- 小屋暂时没有独立的交互脚本（`interactions.js`）。语义层已经带有 `affordances`（如 `sit`、`rest`、`open`、`cook`），后续可以直接接入 `docs/design/script_def.md` 里的触发器引擎。
- 顶部与底部的草地是裁切窗口带进来的室外像素；底部草地不可到达，顶部草地属于客厅边缘的视觉开口。
