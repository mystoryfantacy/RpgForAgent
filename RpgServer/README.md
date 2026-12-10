# 小镇漫游 · Reverie Scene Server

这个项目是为了设计开发让agent能参与的rpg游戏；

从 `GenerativeAgentsCN/generative_agents/frontend` 中剥离出来的独立场景服务，用 Node.js 重写了原来的 Flask 页面。页面保留了小镇的 Tiled 地图与 25 位角色，并新增了**选中角色后用方向键自由行走**的交互。

当前包含两个可切换的场景：完整小镇 **village**（140×100 格、25 位角色）和用于快速调试的 **home · 云栖小屋**（14×13 格、两室一厅一卫、2 位居民）。

![小镇场景](docs/scenes/village_preview.png)

![云栖小屋](docs/scenes/home_preview.png)

## 特性

- **独立运行**：Node.js 内置模块实现的 HTTP 服务，无需安装任何 npm 依赖。
- **完整场景**：16 张地图素材、140 × 100 格小镇地图、25 位角色的贴图与档案。
- **角色选择**：点击地图上的角色、点击底部头像，或使用 `Q` / `E` 切换。
- **方向键控制**：`↑ ↓ ← →` 或 `W A S D` 控制选中角色移动，`Shift` 加速。
- **镜头跟随**：镜头平滑跟随选中角色，支持滚轮 / 按钮缩放和“定位角色”。
- **地图碰撞**：根据 `maze.json` 的碰撞数据生成 848 个静态碰撞矩形，墙壁、树木和家具不可穿越。
- **位置信息**：信息卡实时显示角色当前所在区域、坐标和人物设定。
- **语义地图**：`maze.json` 的 4201 个格子带有多层语义标签（`layers[]`、`object_id`、`opacity`、`blocks_perception`、`is_key`、`affordances` 等），标记了 8102 个语义图层与 2019 个去重物体。
- **感知引擎**：以 Agent 为中心的 7 格感知窗口，按 L0–L4 分级；支持单格多层穿透、跨格视线遮挡、同物体去重、非关键环境物最多保留 3 个。
- **深度一致的脚下语义**：每个图层带 `render_depth`。Foreground 图层深度为 2，高于角色默认深度 0，因此被视为“头顶/前景”，不计入角色脚下；角色被前景盖住时会显示半透明剪影。
- **可视化验证**：按 `P` 打开感知面板，实时查看感知文本、关键物/环境物/结构物、逐格可见性和感知覆盖层。
- **小场景快速调试**：`/?scene=home` 进入 14×13 格的「云栖小屋」，两室一厅一卫，住着林晚和江屿两位 Agent；地图、语义和碰撞都独立于小镇。详细说明见 [docs/scenes/home_scene.md](docs/scenes/home_scene.md)。
- **多场景注册表**：`scenes/*.json` 声明地图、角色目录、图集与图层；服务端启动时统一构建，`/api/scenes` 返回场景列表。
- **固定全屋镜头**：小场景自动计算缩放并固定展示整张地图，方便同时观察两位 Agent；按 `H` 可以隐藏 HUD。
- **离线可用**：Phaser 3.55.2 已放入 `public/vendor/`，不依赖 CDN。

## 快速开始

要求 Node.js **18 或以上**（无需 `npm install`）：

```bash
cd RpgServer
npm start
# 或
node server.js
```

打开 <http://127.0.0.1:3000> 进入完整小镇；打开 <http://127.0.0.1:3000/?scene=home>（或 <http://127.0.0.1:3000/home>）进入小场景。

可选命令：

```bash
npm test        # 运行 village + home 的感知/场景测试
npm run tag     # 从 tilemap.json 重新生成 maze.json 语义标签
npm run build:home  # 从 village 重新裁切并生成云栖小屋的 tilemap + maze
```

可选环境变量：

```bash
PORT=8080 npm start              # 更换端口
HOST=0.0.0.0 PORT=3000 npm start # 允许局域网访问
SCENE=home npm start             # 默认打开小场景（等价于 /?scene=home）
```

## 操作方式

| 操作 | 效果 |
| --- | --- |
| `↑` `↓` `←` `→` / `W` `A` `S` `D` | 移动当前选中的角色 |
| `Shift` + 方向键 | 加速移动 |
| 点击地图中的角色 | 选中该角色 |
| 点击底部头像 | 选中该角色 |
| `Q` / `E` | 上一个 / 下一个角色 |
| `P` | 打开 / 关闭感知面板 |
| `H` | 隐藏 / 显示 HUD，方便全屏观察场景 |
| `Esc` | 关闭感知面板 |
| 鼠标滚轮、`+` / `−` 按钮 | 缩放镜头 |
| `定位角色` 按钮 | 镜头回到选中角色 |
| `160%` 按钮 | 恢复默认缩放 |

## 目录结构

```
RpgServer/
├── server.js                 # Node HTTP 服务 + 多场景数据 API
├── package.json
├── scenes/
│   ├── village.json          # 小镇场景注册表
│   └── home.json             # 云栖小屋场景注册表
├── scripts/
│   ├── tag-maze.js           # 从 tilemap.json 生成 maze.json 语义标签
│   ├── build-home-scene.js   # 从 village 裁切生成 home 的 tilemap + maze
│   ├── test-perception.js    # 感知引擎单元测试
│   └── test-home-scene.js    # 云栖小屋数据与感知测试
├── docs/
│   ├── semantic_map.md       # 感知方案规格
│   ├── perception_engine.md  # 感知引擎实现与 API 说明
│   ├── agents/               # 感知面板截图与实现说明
│   └── scenes/home_scene.md  # 云栖小屋场景说明
├── public/
│   ├── index.html            # 页面骨架与 HUD
│   ├── css/style.css         # 界面样式
│   ├── js/main.js            # Phaser 场景、选择、移动与场景切换
│   ├── js/perception-engine.js # UMD 感知引擎（Node + 浏览器共用）
│   ├── vendor/phaser.min.js  # Phaser 3.55.2
│   └── assets/
│       ├── village/          # 小镇地图、25 位角色与语义数据
│       └── home/             # 云栖小屋地图、语义数据与 2 位角色
└── LICENSE
```

## 实现说明

### 1. 多场景注册与数据汇总

启动时 `server.js` 读取 `scenes/*.json`，为每个场景加载对应的 maze、tilemap 与角色档案，生成 `/api/scene?scene=<id>` 数据：

- `agents`：角色名、初始格子坐标、头像/贴图地址、当前活动、人物设定；
- `collisions`：把碰撞格按行合并成的矩形（village 为 848 个，home 为 40 个）；
- `addresses`：格子坐标到地点名称的映射；
- `assets`：tilemap URL、maze URL、图集列表、渲染图层与镜头配置；
- `perception`：感知半径、环境物上限与层级定义。

数据只在启动时生成一次并缓存在内存里。`/api/scenes` 返回场景列表与默认场景，前端左上角的下拉框据此切换 `home` / `village`。

### 2. 前端用 Phaser 绘制地图

`public/js/main.js` 按场景的 `assets` 配置创建 Tiled 图层：

- 只加载该场景实际用到的 tileset；village 加载 16 个，home 只加载 6 个；
- 按 `renderLayers` 依次创建 `Bottom Ground`、`Interior Ground`、`Wall`、`Interior Furniture`、`Foreground` 等图层；
- 将 `Foreground` 图层置于角色之上，形成“走到树后/家具后会被遮挡”的层次感；
- 小场景的 `autoZoom` 会让整张地图固定居中显示，方便同时观察两位 Agent。

### 3. 选中与移动

- 角色是可点击的 Arcade Sprite，点击后设置镜头跟随并高亮底部地环；
- 方向键根据按压状态设置速度（默认 180 px/s，按住 Shift 为 300 px/s），斜向移动会归一化速度；
- 根据移动方向播放对应的 `left/right/up/down-walk` 动画，松开后恢复站立帧；
- 角色脚部有一个 18 × 12 的物理碰撞盒，与 `maze.json` 生成的静态墙体碰撞；
- 角色所在格发生变化时，信息卡会同步更新地点和坐标。

### 4. 与原 Flask 版本的差异

- 去掉了 Jinja 模板、jQuery、Bootstrap 和 ClustrMaps，改成手写的轻量 HUD；
- 不再依赖 `results/compressed/<name>/movement.json` 回放数据，场景直接以角色档案中的初始坐标开局；
- 原版本用方向键移动镜头，现在方向键移动的是**当前选中的角色**；village 镜头自动跟随，home 固定展示全屋；
- 资源请求支持 gzip、ETag 与静态缓存，中文路径按 URL 编码安全访问。

### 5. 语义地图标签

`npm run tag` 会读取 `tilemap/tilemap.json` 的真实图层堆叠，并结合 `maze.json` 的 `collision` 与 `address`，为每个格子生成：

- `layers[]`：从底到顶的语义图层，每个图层都带 `tile_id`、`object_id`、`name`、`category`、`opacity`、`blocks_perception`、`is_key`、`is_environment`、`affordances`、`semantic_note`；
- `render_depth`：图层的渲染深度。地面/墙/家具/交互层为 0，`Foreground L1/L2` 为 2；
- 顶层同名字段：取最上方的非地面图层，方便直接读取；
- `object_id`：同一物体跨格、跨图层合并；交互物、墙体、家具、装饰分别做连通分量；
- `semantic`：Schema、感知参数、生成时间与统计信息。

生成器还会输出 `public/assets/village/tile_tags.json`，按图块汇总标签、数量和样本地块，便于人工复核。

### 6. 感知引擎

`public/js/perception-engine.js` 是同时支持 Node `require` 与浏览器 `<script>` 的 UMD 模块。一次感知会：

1. 以 Agent 所在格为中心，按切比雪夫距离取半径 7 的窗口，划分为 L0–L4；
2. 对每个目标格做 Bresenham 光线步进，路径中间有 `blocks_perception=true` 的格子则判为不可见，并处理对角穿墙角；
3. 对可见格从顶到底扫描 `layers[]`：透明层继续向下，遇到 `opacity=opaque` 的层后停止；
4. 按 `object_id` 合并跨格/跨层物体，整体取最近层级与方位；
5. 保留全部关键物；`is_environment=true` 的非关键物按 `fnv1a(object_id)` 稳定排序，最多保留 3 个，其余汇总为背景统计；
6. 支持传入其他 Agent 作为 `entity` 动态实体，同样受视线遮挡约束。
7. 对中心格按 `render_depth` 区分“脚下”和“头顶/前景”：深度高于角色的图层（以及同 `object_id` 的低层交互标记）不进入脚下语义，单独汇总为 `center.overhead`。

前端感知面板会把这次结果渲染成文本、物体列表与地图覆盖层；角色每跨过一个格子就会自动重算。

当选中角色与 Foreground 图块重叠时，[main.js](public/js/main.js) 会在 depth 2.5 画一个半透明剪影，因此走到墙后/台球桌边缘仍能看到角色，同时保留前景遮挡的层次感。剪影只针对当前选中角色，避免 25 个 NPC 同时变成半透明。

小场景的语义数据由 `scripts/build-home-scene.js` 从 village 裁切生成，关键物会按“房间 + 物体名”重新分配稳定 `object_id`，例如 `home:living:dining_table`、`home:master:bed`，保证多格餐桌/床在感知结果里只出现一次。

### 7. 添加新场景

1. 在 `public/assets/<scene-id>/` 下放 `maze.json`、`tilemap/tilemap.json` 和 `agents/<角色名>/`；
2. 在 `scenes/<scene-id>.json` 里声明 `assetsDir`、`maze`、`tilemap`、`agentsDir`、`tilesets`、`renderLayers`；
3. 重启 `npm start`，新场景会出现在左上角下拉框和 `/api/scenes` 中。

`scenes/home.json` 与 `scripts/build-home-scene.js` 可以作为最小示例；如果场景很小，建议把 `autoZoom` 设为 `true`，镜头会固定展示整张地图。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/scenes` | 场景列表与默认场景 |
| `GET` | `/api/scene?scene=home` | 场景数据（角色、碰撞矩形、地点映射、资源 URL）；省略 `scene` 使用默认场景 |
| `GET` | `/api/perception?scene=home&agent=林晚&radius=7` | 计算指定格子的感知结果；`agent=角色名` 可直接用角色初始位置，`format=text` 返回纯文本 |
| `GET` | `/api/perception?scene=home&agent=林晚&radius=7&format=text` | 小场景纯文本感知 |
| `GET` | `/api/tile?scene=home&x=4&y=6` | 查看单个格子的完整语义标签；可加 `fromX`/`fromY` 同时返回视线检测 |
| `GET` | `/api/health` | 健康检查（包含场景列表） |
| `GET` | `/`、`/home`、`/village` | 页面入口；`/home` 与 `/village` 会 302 到 `?scene=` |
| `GET` | `/assets/*`、`/css/*`、`/js/*`、`/vendor/*` | 静态资源 |

示例：

```bash
curl http://127.0.0.1:3000/api/scenes | python3 -m json.tool
curl "http://127.0.0.1:3000/api/scene?scene=home" | python3 -m json.tool | head -40
curl "http://127.0.0.1:3000/api/perception?scene=home&agent=林晚&radius=7&format=text"
curl "http://127.0.0.1:3000/api/tile?scene=home&x=4&y=6" | python3 -m json.tool
```

前端自动化调试可直接打开 <http://127.0.0.1:3000/?scene=home&perception=1>，场景载入后会自动打开感知面板。

## 资源来源与许可

场景地图、角色贴图与档案来自 `GenerativeAgentsCN/generative_agents/frontend`（Apache License 2.0）。Phaser 3.55.2 由 [Phaser](https://phaser.io) 提供，遵循 MIT License。详见 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md)。
