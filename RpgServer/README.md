# 云栖小屋 · Reverie Scene Server

这个项目是为了设计开发让 Agent 能参与的 RPG 游戏。

当前服务只注册并启用一个可玩场景：**home · 云栖小屋**。它是一个 14×13 格、两室一厅一卫的室内小场景，住着插画师 **林晚** 和独立开发者 **江屿**，适合快速调试 Agent 的移动、语义感知与后续交互。

多场景框架仍然保留：`scenes/*.json` 注册表、`/api/scenes`、前端场景下拉框都可以继续使用；当注册的场景多于一个时，左上角会自动出现场景下拉框。village 不再作为可玩场景注册，但它的大地图、图集和角色贴图仍保留在 `public/assets/village/`，作为小屋的素材来源。

![云栖小屋](docs/scenes/home_preview.png)

## 特性

- **专注小场景**：14×13 格（448×416 像素），两室一厅一卫，含厨房与走廊，启动后可直接调试。
- **两位 Agent**：林晚（插画师，客厅）和江屿（独立开发者，次卧），有独立人设、当前活动和空间归属。
- **角色选择与移动**：点击角色、点击底部头像，或用 `Q` / `E` 切换；方向键 / `WASD` 自由行走，`Shift` 加速。
- **固定全屋镜头**：小场景自动计算缩放并固定居中展示整张地图，不跟随角色滚动；按 `H` 可隐藏 HUD，按 `P` 打开感知面板。
- **语义地图**：`maze.json` 的每个格子带多层语义标签（`layers[]`、`object_id`、`opacity`、`blocks_perception`、`is_key`、`affordances` 等），并保留家具级描述。
- **感知引擎**：以 Agent 为中心的分级感知，支持单格多层穿透、跨格视线遮挡、同物体去重、环境物降噪和动态 Agent 实体。
- **多场景框架**：`scenes/*.json` 声明地图、角色目录、图集与图层；当前只有 `home`，新增场景后左上角下拉框会自动出现。
- **独立运行**：Node.js 内置模块实现 HTTP 服务，无需安装任何 npm 依赖；Phaser 3.55.2 已放入 `public/vendor/`，不依赖 CDN。

## 快速开始

要求 Node.js **18 或以上**（无需 `npm install`）：

```bash
cd RpgServer
npm start
# 或
node server.js
```

打开 <http://127.0.0.1:3000> 即可进入云栖小屋；也可以使用短链接 <http://127.0.0.1:3000/home>。

可选命令：

```bash
npm test            # 感知引擎测试 + 云栖小屋场景测试
npm run build:home  # 从 village 素材重新裁切并生成小屋的 tilemap + maze
npm run tag         # 素材维护：重新生成 village 的语义标签词典（可选）
```

可选环境变量：

```bash
PORT=8080 npm start              # 更换端口
HOST=0.0.0.0 PORT=3000 npm start # 允许局域网访问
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
| `定位全屋` 按钮 | 镜头回到整张地图中心 |
| `155%` 按钮 | 恢复默认缩放 |

## 目录结构

```
RpgServer/
├── server.js                 # Node HTTP 服务 + 多场景数据 API
├── package.json
├── scenes/
│   └── home.json             # 云栖小屋场景注册表
├── scripts/
│   ├── build-home-scene.js   # 从 village 素材裁切生成 home 的 tilemap + maze
│   ├── tag-maze.js           # 素材维护：从 tilemap.json 生成 maze.json 语义标签
│   ├── test-perception.js    # 感知引擎单元测试（含大图回归）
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
│       ├── village/          # 素材库：大地图、图集、角色贴图与语义数据
│       └── home/             # 云栖小屋地图、语义数据与 2 位角色
└── LICENSE
```

> `public/assets/village/` 目前不作为可玩场景，但小屋的 6 个图集和角色 sprite atlas 仍从这里加载；`npm run build:home` 也会读取这里的 tilemap 与 maze。

## 实现说明

### 1. 多场景注册与数据汇总

启动时 `server.js` 读取 `scenes/*.json`，为每个场景加载对应的 maze、tilemap 与角色档案，生成 `/api/scene?scene=<id>` 数据：

- `agents`：角色名、初始格子坐标、头像/贴图地址、当前活动、人物设定；
- `collisions`：把碰撞格按行合并成的矩形；
- `addresses`：格子坐标到地点名称的映射；
- `assets`：tilemap URL、maze URL、图集列表、渲染图层与镜头配置；
- `perception`：感知半径、环境物上限与层级定义。

数据只在启动时生成一次并缓存在内存里。当前只有 `home` 一个场景，因此 `/api/scene` 直接返回小屋；前端在场景数量大于 1 时才会显示场景下拉框。

### 2. 前端用 Phaser 绘制地图

`public/js/main.js` 按场景的 `assets` 配置创建 Tiled 图层：

- 只加载该场景实际用到的 tileset；云栖小屋只加载 6 个；
- 按 `renderLayers` 依次创建 `Bottom Ground`、`Interior Ground`、`Wall`、`Interior Furniture`、`Foreground` 等图层；
- 将 `Foreground` 图层置于角色之上，形成“走到树后/家具后会被遮挡”的层次感；
- 小场景的 `autoZoom` 会让整张地图固定居中显示，方便同时观察两位 Agent。

### 3. 选中、移动与镜头

- 角色是可点击的 Arcade Sprite，点击后高亮底部地环；
- 方向键根据按压状态设置速度（默认 180 px/s，按住 Shift 为 300 px/s），斜向移动会归一化速度；
- 根据移动方向播放对应的 `left/right/up/down-walk` 动画，松开后恢复站立帧；
- 角色脚部有一个 18 × 12 的物理碰撞盒，与 `maze.json` 生成的静态墙体碰撞；
- 角色所在格发生变化时，信息卡会同步更新地点和坐标。

云栖小屋使用固定镜头：整张地图居中展示，不跟随角色滚动；`定位全屋` 按钮会把镜头复位到地图中心。

### 4. 语义地图标签

小屋的 `maze.json` 沿用原有的多层语义结构：

- `layers[]`：从底到顶的语义图层，每个图层都带 `tile_id`、`object_id`、`name`、`category`、`opacity`、`blocks_perception`、`is_key`、`is_environment`、`affordances`、`semantic_note`；
- `render_depth`：图层的渲染深度。地面/墙/家具/交互层为 0，`Foreground L1/L2` 为 2；
- 顶层同名字段：取最上方的非地面图层，方便直接读取；
- `object_id`：同一物体跨格、跨图层合并；小屋的关键物还会按“房间 + 物体名”重新分配稳定 id，例如 `home:living:dining_table`、`home:master:bed`；
- `semantic`：Schema、感知参数、生成时间与统计信息。

小屋共有 182 个语义格、354 个语义图层、83 个去重物体和 26 个关键格。生成结果由 `scripts/build-home-scene.js` 从 village 的林氏家族房子裁切而来。

### 5. 感知引擎

`public/js/perception-engine.js` 是同时支持 Node `require` 与浏览器 `<script>` 的 UMD 模块。一次感知会：

1. 以 Agent 所在格为中心，按切比雪夫距离取半径 7 的窗口，划分为 L0–L4；
2. 对每个目标格做 Bresenham 光线步进，路径中间有 `blocks_perception=true` 的格子则判为不可见，并处理对角穿墙角；
3. 对可见格从顶到底扫描 `layers[]`：透明层继续向下，遇到 `opacity=opaque` 的层后停止；
4. 按 `object_id` 合并跨格/跨层物体，整体取最近层级与方位；
5. 保留全部关键物；`is_environment=true` 的非关键物按 `fnv1a(object_id)` 稳定排序，最多保留 3 个，其余汇总为背景统计；
6. 支持传入其他 Agent 作为 `entity` 动态实体，同样受视线遮挡约束；
7. 对中心格按 `render_depth` 区分“脚下”和“头顶/前景”：深度高于角色的图层不进入脚下语义，单独汇总为 `center.overhead`。

前端感知面板会把这次结果渲染成文本、物体列表与地图覆盖层；角色每跨过一个格子就会自动重算。

### 6. 添加新场景

1. 在 `public/assets/<scene-id>/` 下放 `maze.json`、`tilemap/tilemap.json` 和 `agents/<角色名>/`；
2. 在 `scenes/<scene-id>.json` 里声明 `assetsDir`、`maze`、`tilemap`、`agentsDir`、`tilesets`、`renderLayers`；
3. 重启 `npm start`，新场景会出现在左上角下拉框和 `/api/scenes` 中。

`scenes/home.json` 可以作为最小示例；如果场景很小，建议把 `autoZoom` 设为 `true`，镜头会固定展示整张地图。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/scenes` | 场景列表与默认场景 |
| `GET` | `/api/scene` | 默认场景数据（角色、碰撞矩形、地点映射、资源 URL） |
| `GET` | `/api/scene?scene=home` | 指定场景数据；当前只有 `home` |
| `GET` | `/api/perception?x=4&y=6&radius=7` | 计算指定格子的感知结果 |
| `GET` | `/api/perception?agent=林晚&radius=7` | 以角色初始位置为中心感知，并把其他角色作为动态实体 |
| `GET` | `/api/perception?agent=林晚&radius=7&format=text` | 返回纯文本感知 |
| `GET` | `/api/tile?x=4&y=6` | 查看单个格子的完整语义标签；可加 `fromX`/`fromY` 返回视线检测 |
| `GET` | `/api/health` | 健康检查（包含场景列表） |
| `GET` | `/`、`/home` | 页面入口；`/home` 会 302 到 `/?scene=home` |
| `GET` | `/assets/*`、`/css/*`、`/js/*`、`/vendor/*` | 静态资源 |

示例：

```bash
curl http://127.0.0.1:3000/api/scenes | python3 -m json.tool
curl http://127.0.0.1:3000/api/scene | python3 -m json.tool | head -40
curl "http://127.0.0.1:3000/api/perception?agent=林晚&radius=7&format=text"
curl "http://127.0.0.1:3000/api/tile?x=4&y=6" | python3 -m json.tool
```

前端自动化调试可直接打开 <http://127.0.0.1:3000/?perception=1>，场景载入后会自动打开感知面板。

## 资源来源与许可

小屋地图由 village 素材裁切而来；原场景地图、角色贴图与档案来自 `GenerativeAgentsCN/generative_agents/frontend`（Apache License 2.0）。Phaser 3.55.2 由 [Phaser](https://phaser.io) 提供，遵循 MIT License。详见 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md)。
