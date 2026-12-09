# 小镇漫游 · Reverie Scene Server

这个项目是为了设计开发让agent能参与的rpg游戏；

从 `GenerativeAgentsCN/generative_agents/frontend` 中剥离出来的独立场景服务，用 Node.js 重写了原来的 Flask 页面。页面保留了小镇的 Tiled 地图与 25 位角色，并新增了**选中角色后用方向键自由行走**的交互。

![场景预览](docs/preview.png)

![感知面板](docs/perception_preview.png)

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
- **离线可用**：Phaser 3.55.2 已放入 `public/vendor/`，不依赖 CDN。

## 快速开始

要求 Node.js **18 或以上**（无需 `npm install`）：

```bash
cd RpgServer
npm start
# 或
node server.js
```

打开 <http://127.0.0.1:3000>。

可选命令：

```bash
npm test        # 运行感知引擎单元测试
npm run tag     # 从 tilemap.json 重新生成 maze.json 语义标签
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
| `Esc` | 关闭感知面板 |
| 鼠标滚轮、`+` / `−` 按钮 | 缩放镜头 |
| `定位角色` 按钮 | 镜头回到选中角色 |
| `160%` 按钮 | 恢复默认缩放 |

## 目录结构

```
RpgServer/
├── server.js                 # Node HTTP 服务 + 场景数据 API
├── package.json
├── scripts/
│   ├── tag-maze.js           # 从 tilemap.json 生成 maze.json 语义标签
│   └── test-perception.js    # 感知引擎单元测试
├── docs/
│   ├── preview.png           # 预览图
│   ├── perception_preview.png # 感知面板截图
│   ├── semantic_map.md       # 感知方案规格
│   └── perception_engine.md  # 感知引擎实现与 API 说明
├── public/
│   ├── index.html            # 页面骨架与 HUD
│   ├── css/style.css         # 界面样式
│   ├── js/main.js            # Phaser 场景、选择与移动逻辑
│   ├── js/perception-engine.js # UMD 感知引擎（Node + 浏览器共用）
│   ├── vendor/phaser.min.js  # Phaser 3.55.2
│   └── assets/village/
│       ├── agents/           # 25 位角色的 agent.json / portrait / texture
│       ├── maze.json         # 碰撞、地点与逐格语义标签
│       ├── tile_tags.json    # 去重后的图块标签词典（供人工复核）
│       └── tilemap/          # Tiled 地图、tileset 图片
└── LICENSE
```

## 实现说明

### 1. 场景数据由服务端汇总

启动时 `server.js` 读取 `maze.json` 和每个角色的 `agent.json`，生成一份 `/api/scene` 数据：

- `agents`：角色名、初始格子坐标、头像/贴图地址、当前活动、人物设定；
- `collisions`：把 2064 个碰撞格按行合并成的 848 个矩形；
- `addresses`：格子坐标到地点名称的映射。
- `perception`：感知半径、环境物上限与层级定义。

数据只在启动时生成一次并缓存在内存里。

### 2. 前端用 Phaser 绘制地图

`public/js/main.js` 复用了原 `main_script.html` 中的 Tiled 图层创建方式：

- 加载 16 个 tileset 与 `tilemap.json`；
- 依次创建 `Bottom Ground`、`Exterior Ground`、`Wall`、`Interior Furniture`、`Foreground` 等图层；
- 将 `Foreground` 图层置于角色之上，形成“走到树后/家具后会被遮挡”的层次感。

### 3. 选中与移动

- 角色是可点击的 Arcade Sprite，点击后设置镜头跟随并高亮底部地环；
- 方向键根据按压状态设置速度（默认 180 px/s，按住 Shift 为 300 px/s），斜向移动会归一化速度；
- 根据移动方向播放对应的 `left/right/up/down-walk` 动画，松开后恢复站立帧；
- 角色脚部有一个 18 × 12 的物理碰撞盒，与 `maze.json` 生成的静态墙体碰撞；
- 角色所在格发生变化时，信息卡会同步更新地点和坐标。

### 4. 与原 Flask 版本的差异

- 去掉了 Jinja 模板、jQuery、Bootstrap 和 ClustrMaps，改成手写的轻量 HUD；
- 不再依赖 `results/compressed/<name>/movement.json` 回放数据，场景直接以角色档案中的初始坐标开局；
- 原版本用方向键移动镜头，现在方向键移动的是**当前选中的角色**，镜头自动跟随；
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

当选中角色与 Foreground 图块重叠时，[main.js](/Users/liancaijiang/WorkSpace/github/RpgForAgent/RpgServer/public/js/main.js) 会在 depth 2.5 画一个半透明剪影，因此走到墙后/台球桌边缘仍能看到角色，同时保留前景遮挡的层次感。剪影只针对当前选中角色，避免 25 个 NPC 同时变成半透明。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/scene` | 场景数据（角色、碰撞矩形、地点映射） |
| `GET` | `/api/perception?x=112&y=21&radius=7` | 计算指定格子的感知结果；`agent=角色名` 可直接用角色初始位置，`format=text` 返回纯文本 |
| `GET` | `/api/perception?agent=梅&radius=7` | 以角色为中心感知，并自动把其他角色作为动态实体传入 |
| `GET` | `/api/tile?x=53&y=14` | 查看单个格子的完整语义标签；可加 `fromX`/`fromY` 同时返回视线检测 |
| `GET` | `/api/health` | 健康检查 |
| `GET` | `/` | 场景页面 |
| `GET` | `/assets/*`、`/css/*`、`/js/*`、`/vendor/*` | 静态资源 |

示例：

```bash
curl http://127.0.0.1:3000/api/scene | python3 -m json.tool | head -40
curl "http://127.0.0.1:3000/api/perception?x=112&y=21&radius=7" | python3 -m json.tool
curl "http://127.0.0.1:3000/api/perception?agent=梅&radius=7&format=text"
```

前端自动化调试可直接打开 <http://127.0.0.1:3000/?perception=1>，场景载入后会自动打开感知面板。

## 资源来源与许可

场景地图、角色贴图与档案来自 `GenerativeAgentsCN/generative_agents/frontend`（Apache License 2.0）。Phaser 3.55.2 由 [Phaser](https://phaser.io) 提供，遵循 MIT License。详见 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md)。
