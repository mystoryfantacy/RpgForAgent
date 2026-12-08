# 小镇漫游 · Reverie Scene Server

这个项目是为了设计开发让agent能参与的rpg游戏；

从 `GenerativeAgentsCN/generative_agents/frontend` 中剥离出来的独立场景服务，用 Node.js 重写了原来的 Flask 页面。页面保留了小镇的 Tiled 地图与 25 位角色，并新增了**选中角色后用方向键自由行走**的交互。

![场景预览](docs/preview.png)

## 特性

- **独立运行**：Node.js 内置模块实现的 HTTP 服务，无需安装任何 npm 依赖。
- **完整场景**：16 张地图素材、140 × 100 格小镇地图、25 位角色的贴图与档案。
- **角色选择**：点击地图上的角色、点击底部头像，或使用 `Q` / `E` 切换。
- **方向键控制**：`↑ ↓ ← →` 或 `W A S D` 控制选中角色移动，`Shift` 加速。
- **镜头跟随**：镜头平滑跟随选中角色，支持滚轮 / 按钮缩放和“定位角色”。
- **地图碰撞**：根据 `maze.json` 的碰撞数据生成 848 个静态碰撞矩形，墙壁、树木和家具不可穿越。
- **位置信息**：信息卡实时显示角色当前所在区域、坐标和人物设定。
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
| 鼠标滚轮、`+` / `−` 按钮 | 缩放镜头 |
| `定位角色` 按钮 | 镜头回到选中角色 |
| `160%` 按钮 | 恢复默认缩放 |

## 目录结构

```
RpgServer/
├── server.js                 # Node HTTP 服务 + 场景数据 API
├── package.json
├── docs/preview.png          # 预览图
├── public/
│   ├── index.html            # 页面骨架与 HUD
│   ├── css/style.css         # 界面样式
│   ├── js/main.js            # Phaser 场景、选择与移动逻辑
│   ├── vendor/phaser.min.js  # Phaser 3.55.2
│   └── assets/village/
│       ├── agents/           # 25 位角色的 agent.json / portrait / texture
│       ├── maze.json         # 碰撞与地点数据
│       └── tilemap/          # Tiled 地图、tileset 图片
└── LICENSE
```

## 实现说明

### 1. 场景数据由服务端汇总

启动时 `server.js` 读取 `maze.json` 和每个角色的 `agent.json`，生成一份 `/api/scene` 数据：

- `agents`：角色名、初始格子坐标、头像/贴图地址、当前活动、人物设定；
- `collisions`：把 2064 个碰撞格按行合并成的 848 个矩形；
- `addresses`：格子坐标到地点名称的映射。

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

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/scene` | 场景数据（角色、碰撞矩形、地点映射） |
| `GET` | `/api/health` | 健康检查 |
| `GET` | `/` | 场景页面 |
| `GET` | `/assets/*`、`/css/*`、`/js/*`、`/vendor/*` | 静态资源 |

示例：

```bash
curl http://127.0.0.1:3000/api/scene | python3 -m json.tool | head -40
```

## 资源来源与许可

场景地图、角色贴图与档案来自 `GenerativeAgentsCN/generative_agents/frontend`（Apache License 2.0）。Phaser 3.55.2 由 [Phaser](https://phaser.io) 提供，遵循 MIT License。详见 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md)。
