# 云栖小屋 · Reverie Scene Server

这个项目是为了设计开发让 Agent 能参与的 RPG 游戏。

当前服务注册一个可玩场景：**home · 云栖小屋**。它是一个 14×13 格、两室一厅一卫的室内小场景，住着插画师 **林晚** 和独立开发者 **江屿**，适合快速调试 Agent 的移动、语义感知与交互。

在此基础上新增了通用场景编辑器 **Scene Studio**：

- 视觉地图：图集切分、视觉图层、tile 画笔/矩形/油漆桶/擦除；
- 物理地图：分层碰撞区域，支持矩形、多边形、圆形和碰撞矩阵；
- 语义地图：分层的 `slice / map / enum / flat` 填充、单格多 tile 栈、垂直遮挡；
- 空间树、object / tile 原型、触发器绑定；
- 交互脚本编辑、编译校验和单触发器测试；
- 独立预览模式：按格移动、实时感知、可交互内容菜单与交互结果；
- 保存全部场景文件、导出 bundle、发布/只读保护。

编辑器入口：<http://127.0.0.1:3000/editor>。玩家入口仍然是 <http://127.0.0.1:3000/>，玩家页面不加载编辑器代码。设计细节见 [docs/design/scene_editor.md](docs/design/scene_editor.md)。

多场景框架仍然保留：`scenes/*.json` 注册表、`/api/scenes`、前端场景下拉框都可以继续使用；当注册的场景多于一个时，左上角会自动出现场景下拉框。village 不再作为可玩场景注册，但它的大地图、图集和角色贴图仍保留在 `public/assets/village/`，作为小屋的素材来源。

![云栖小屋](docs/scenes/home_preview.png)

## 特性

- **专注小场景**：14×13 格（448×416 像素），两室一厅一卫，含厨房与走廊，启动后可直接调试。
- **两位 Agent**：林晚（插画师，客厅）和江屿（独立开发者，次卧），有独立人设、当前活动和空间归属。
- **角色选择与移动**：点击角色、点击底部头像，或用 `Q` / `E` 切换；方向键 / `WASD` 自由行走，`Shift` 加速。
- **固定全屋镜头**：小场景自动计算缩放并固定居中展示整张地图，不跟随角色滚动；按 `H` 可隐藏 HUD，按 `P` 打开感知面板。
- **语义地图**：`scene.json` 使用 compact scene 格式（短 id + object/tile 原型 + `semantic_layers` + `grid`），只记录非默认属性；新增单格 `overrides`、`cell_areas` 与 `interaction_meta`。
- **物理地图**：`physics.json` 分层保存矩形/多边形/圆形碰撞区域与碰撞矩阵；带 `cln` 的语义 tile 通过 `col` 指定所属碰撞层。
- **感知引擎**：以 Agent 为中心，按 `plv` 最大可见距离、`blk` 垂直/水平遮挡、`facing` 相对方位输出 `PerceptionSnapshot`，并提取 `landmarks` 目标地址。
- **感知检查**：编辑器提供探针坐标、朝向、半径和感知结果面板；预览模式随角色移动实时刷新。
- **交互脚本**：独立 `interactions.mjs`，支持在编辑器内编译、校验、绑定触发器并直接测试；预览/玩家页面都能看到可交互菜单。
- **多场景框架**：`scenes/*.json` 声明地图、角色目录、图集与图层；可在编辑器里新建空白场景或复制现有场景。
- **编辑/游玩分离**：编辑器代码只由 `/editor` 加载；玩家页面 `/` 不包含任何编辑器模块。已发布场景默认只读。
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

打开 <http://127.0.0.1:3000/editor> 进入场景编辑器（草稿场景可直接编辑）。如果已经发布场景，需要令牌解锁编辑：

```bash
EDITOR_TOKEN=devtoken npm start
# 访问 http://127.0.0.1:3000/editor?token=devtoken
```

玩家页面不会显示编辑器入口，也不会加载编辑器资源。

可选命令：

```bash
npm test            # scene-engine / compact scene / 感知 / 编辑器模型 / 编辑器 API
npm run test:editor # 只跑编辑器模型与 API 测试
npm run build:home  # 从 village 素材重新裁切并生成小屋的 tilemap + scene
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
| `F` | 打开 / 关闭附近可交互内容菜单 |
| `H` | 隐藏 / 显示 HUD，方便全屏观察场景 |
| `Esc` | 关闭感知面板 |
| 鼠标滚轮、`+` / `−` 按钮 | 缩放镜头 |
| `定位全屋` 按钮 | 镜头回到整张地图中心 |
| `155%` 按钮 | 恢复默认缩放 |

## 场景编辑器

访问 <http://127.0.0.1:3000/editor>。编辑器分为“编辑”和“预览”两种模式，两者代码分离：

![Scene Studio 编辑模式](docs/scenes/editor_preview.png)

![Scene Studio 预览模式](docs/scenes/editor_play_preview.png)


- **编辑模式**
  - 视觉：选图层 → 切图集 → 选 tile → 画笔/矩形/油漆桶/擦除；
  - 物理：选物理层 → 画矩形/多边形/圆形，右侧检查器可精确修改；碰撞矩阵决定哪些层互相阻挡；
  - 语义：先在“图层”面板顶部的“语义画笔”下拉框选择要填充的 tile（也可在“物体”面板点击 tile 变体，会自动设为画笔），再选语义图层 → 语义笔/语义矩形放置；右侧检查器按“图层上→下、图层内 tile 上→下”显示每格栈，可增删/调序；
  - 物体/空间：编辑 object、tile 变体、触发器绑定、空间树和单格空间覆盖；
  - 脚本：编辑 `interactions.mjs`，编译校验，选择触发器和角色直接测试；
  - 感知：放置探针，按朝向/半径计算感知快照。
- **预览模式**
  - 方向键 / WASD：方向与角色朝向不一致时先转向，不移动；再按同方向键（或松开再按）才开始移动；
  - 移动按“格/秒”的速度平滑推进，不是一格格瞬移；松开方向键后会走完当前格，停在格子中心；
  - 物理碰撞生效，实时显示感知可见层、遮挡、mark 地标；
  - 显示附近可交互内容菜单，选择动作后查看返回值、状态变化和反馈；
  - 顶部速度滑块可调移动速度。

顶部按钮：撤销/重做、校验、导出 bundle、发布、保存。保存会写回 `scene.json`、`tilemap.json`、`physics.json`、`interactions.mjs` 和 `scenes/<id>.json`。

> 已发布场景对普通玩家只读；需要继续编辑时用 `EDITOR_TOKEN=devtoken npm start` 启动，并带 `?token=devtoken` 或 `X-Editor-Token` 请求头访问。

## 目录结构

```
RpgServer/
├── server.js                 # Node HTTP 服务 + 多场景数据 API
├── package.json
├── scenes/
│   └── home.json             # 云栖小屋场景注册表
├── scripts/
│   ├── build-home-scene.js   # 从 village 素材裁切生成 home 的 tilemap + scene
│   ├── lib/convert-maze-to-scene.js # 旧 maze -> compact scene 转换器
│   ├── tag-maze.js           # 素材维护：从 tilemap.json 生成 maze.json 语义标签
│   ├── test-perception.js    # 新感知引擎测试
│   ├── test-scene-engine.js  # hydration / runtime / 触发器测试
│   ├── test-home-scene.js    # 云栖小屋 compact scene 测试
│   ├── test-editor-model.js  # 语义图层/override/碰撞/形状/空间/图集测试
│   └── test-editor-api.js    # 编辑器读取/校验/保存/发布只读 API 测试
├── docs/
│   ├── design/               # compact scene / 感知 / 触发器设计文档
│   └── scenes/home_scene.md  # 云栖小屋场景说明
├── public/
│   ├── index.html            # 玩家页面骨架与 HUD
│   ├── editor.html           # 场景编辑器入口（Scene Studio）
│   ├── css/style.css         # 玩家界面样式
│   ├── css/play.css          # 玩家交互菜单样式
│   ├── css/editor.css        # 编辑器样式
│   ├── js/main.js            # Phaser 场景、选择、移动与场景切换
│   ├── js/scene-engine.js    # compact scene 校验、hydration、触发器与 runtime
│   ├── js/perception-engine.js # UMD 感知引擎（Node + 浏览器共用）
│   ├── js/scene-model.js     # 编辑器/预览共享的纯数据模型
│   ├── js/shared/            # 共享 Canvas 渲染与轻量运行时
│   ├── js/editor/            # 仅编辑器加载的 UI / 画布 / 面板
│   ├── js/preview/           # 编辑器草稿预览运行时
│   ├── js/play/              # 玩家页交互菜单（不依赖编辑器）
│   ├── schemas/              # default_attrs_v1 / perception_config
│   ├── vendor/phaser.min.js  # Phaser 3.55.2
│   └── assets/
│       ├── village/          # 素材库：大地图、图集、角色贴图与语义数据
│       └── home/             # 云栖小屋 tilemap、scene.json、physics.json、交互脚本与 2 位角色
└── LICENSE
```

> `public/assets/village/` 目前不作为可玩场景，但小屋的 6 个图集和角色 sprite atlas 仍从这里加载；`npm run build:home` 也会读取这里的 tilemap 与 maze 作为生成输入。

## 实现说明

### 1. 多场景注册与数据汇总

启动时 `server.js` 读取 `scenes/*.json`，为每个场景加载 compact `scene.json`、共享 schema、tilemap 与角色档案，生成 `/api/scene?scene=<id>` 数据：

- `agents`：角色名、初始格子坐标、头像/贴图地址、当前活动、人物设定；
- `collisions`：把 `cln=true` 的格子按行合并成的矩形；
- `addresses`：格子坐标到 `space` 路径的映射；
- `assets`：tilemap URL、scene/schema/perception config/脚本 URL、图集列表、渲染图层与镜头配置；
- `perception`：感知半径与默认朝向。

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
- 角色脚部有一个 18 × 12 的物理碰撞盒，与 server 从 `scene.json` 的 `cln` 属性生成的静态墙体碰撞；
- 角色所在格发生变化时，信息卡会同步更新地点和坐标。

云栖小屋使用固定镜头：整张地图居中展示，不跟随角色滚动；`定位全屋` 按钮会把镜头复位到地图中心。

### 4. 语义地图标签

小屋的 `public/assets/home/scene.json` 使用 `docs/design` 里的 compact 格式：

- 短 id：`zone0`、`obj0`、`tl0`、`trg0`、`g0`，可读名称只放在 `name` / `notes`；
- `objects` 是原型库，只记录非默认属性；`tiles` 通过 `obj_id + area + attributes + affordances` 覆盖；
- `grid` 用 `slice` 铺整块地面，用 `map` 放置墙/门/家具；同一格多物体按 `rlayer` 从下到上排列；
- 属性统一为 `cln / plv / mv / blk / rlayer / trg / ctn`；`affordances` 目前只用 `mark`，表示该格可作为定位寻址目标；
- 触发器通过 `triggers` 映射到 `interactions.mjs` 的 `f0..f10`。

小屋共有 182 个格、256 个 tile 实例、22 个 object 原型、45 个 tile 变体、83 个碰撞格和 32 个 `mark` 格。生成结果由 `scripts/build-home-scene.js` 从 village 的林氏家族房子裁切并转换而来。

### 5. 感知引擎

`public/js/scene-engine.js` 负责校验、`space/objects/tiles/grid` hydration、逐格实例、runtime state、`seq` 和触发器绑定；`public/js/perception-engine.js` 只消费 hydration 后的 world。一次感知会：

1. 以 Agent 所在格为中心，按 `perception_config.json` 的切比雪夫距离和 `plv.max_dist` 过滤；`plv=max` 不限制距离；
2. 对目标格做 supercover 光线步进，路径中间 `blk` 含 `h` 的格子挡住后面；`target_cell_h_blocks_self=false`，挡视线的墙自身仍可见；
3. 同格从顶到底扫描，遇到 `blk` 含 `v` 的 tile 后停止，下面的图层进入 `debug_filtered`；
4. 按 `facing` 计算 `前/后/左/右/前左…/脚下` 和 `local_vec`；
5. 输出 `visible_tiles`、`landmarks`、`debug_filtered`、`entities` 和 `stats`；`mark` tile 进入 `landmarks` 并带 `target_address`。

前端感知面板把这次结果渲染成文本、可定位标记、可见 tile、过滤原因和地图覆盖层；角色每跨过一个格子或转向就会自动重算。

### 6. 添加新场景

1. 在 `public/assets/<scene-id>/` 下放 `scene.json`、`tilemap/tilemap.json`、`interactions.mjs` 和 `agents/<角色名>/`；
2. 在 `scenes/<scene-id>.json` 里声明 `assetsDir`、`semantic`、`attributeSchema`、`perceptionConfig`、`interactions`、`tilemap`、`agentsDir`、`tilesets`、`renderLayers`；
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
| `GET` | `/api/editor/scenes` | 编辑器场景列表与 `canEdit` 能力 |
| `GET` | `/api/editor/scene?scene=home` | 编辑器项目（config/scene/tilemap/physics/script/agents） |
| `GET` | `/api/editor/bundle?scene=home` | 下载完整场景 bundle |
| `POST` | `/api/editor/validate` | 校验未保存的项目 |
| `POST` | `/api/editor/save` | 保存全部场景文件并重建缓存 |
| `POST` | `/api/editor/publish` | 发布 / 取消发布 |
| `POST` | `/api/editor/create` | 新建空白场景或复制现有场景 |
| `GET` | `/`、`/home` | 玩家页面入口；`/home` 会 302 到 `/?scene=home` |
| `GET` | `/editor` | 场景编辑器入口 |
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
