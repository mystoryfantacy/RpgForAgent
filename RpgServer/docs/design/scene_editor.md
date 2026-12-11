# 通用场景编辑器 · Scene Studio

> 入口：<http://127.0.0.1:3000/editor>（可用 `?scene=home` 指定场景）  
> 玩家入口：<http://127.0.0.1:3000/>  
![Scene Studio 编辑模式](../scenes/editor_preview.png)

![Scene Studio 预览模式](../scenes/editor_play_preview.png)

> 编辑器代码与玩家预览代码分离；已发布场景默认只读。

Scene Studio 是在现有 `home` 场景、compact scene、感知引擎和交互触发器之上扩展出来的通用场景编辑器。一个场景由四份核心文件组成：

| 文件 | 作用 |
| --- | --- |
| `scene.json` | 语义地图：`space`、`objects`、`tiles`、`semantic_layers`、`grid`、`triggers`、`interaction_meta` |
| `tilemap.json` | 视觉地图：Tiled 兼容的 tilelayer、tilesets、gid 数据 |
| `physics.json` | 物理地图：分层碰撞区域（矩形 / 多边形 / 圆形）与碰撞矩阵 |
| `interactions.mjs` | 交互脚本：`export default { fn(context, tile, agent, payload) }` |

`scenes/<id>.json` 仍然保存场景注册信息（名称、资源目录、图集、渲染图层、发布状态、感知半径等）。

---

## 1. 设计目标与代码边界

编辑器需要同时满足两类人：

- **作者**：编辑视觉、物理、语义、空间、物体和脚本，并测试感知与交互。
- **玩家**：只进入游玩/预览模式，不能修改已发布场景。

因此代码按以下边界拆分：

```
public/js/scene-model.js              共享纯数据模型（Node + 浏览器）
public/js/shared/tilemap-renderer.js  共享 Canvas 视觉地图渲染
public/js/shared/scene-runtime.js     共享轻量运行时（感知 / 碰撞 / 交互 / 角色贴图）
public/js/editor/*                    仅编辑器加载
public/js/preview/preview-runtime.js  编辑器内的草稿预览（独立模块）
public/js/play/player-interactions.js 玩家页交互菜单（不依赖编辑器）
public/js/main.js                     玩家页 Phaser 场景（保持原有玩法）
```

玩家页面不加载 `public/js/editor/`、`public/js/scene-model.js` 或编辑器 CSS；编辑器页面也不依赖 Phaser 玩家场景。两边只共享 scene-engine、perception-engine 和同一套数据格式。

---

## 2. 视觉地图

### 2.1 图层顺序

`tilemap.json` 使用 Tiled 标准的 `layers[]` 数组：

- 数组越靠前 = 越底层，先绘制；
- 数组越靠后 = 越上层，后绘制，会覆盖底层；
- 编辑器左侧“视觉图层”面板按**上层在前**展示，并提供上移/下移、可见性、透明度、增删。

这与 Tiled 的 painter's order 一致，也满足“上层盖住下层”的直觉。

### 2.2 图集切分

图集面板支持：

1. 从 `public/assets/` 的图片素材里添加 tileset；
2. 设置 `tilewidth / tileheight / columns / rows / margin / spacing / firstgid`；
3. 在放大的图集预览上点击任意 tile，把它设为视觉画笔；
4. 用画笔、矩形、油漆桶、橡皮在选中的视觉图层上填充网格。

`gid` 仍按 Tiled 规则计算：`firstgid + row * columns + column`。切换图集切分参数会改变 gid 与图像的映射，因此“应用切分”后会重新加载图集图像。

视觉画笔只在当前选中的视觉图层上绘制；编辑结果直接写入该图层的 `data[]`。

---

## 3. 物理地图

### 3.1 文件格式

```json
{
  "schema_version": "1.0.0",
  "default_layer": "solid",
  "layers": [
    {
      "id": "solid",
      "name": "实体碰撞",
      "order": 0,
      "visible": true,
      "color": "#ff7b72",
      "collides_with": ["solid", "furniture"]
    }
  ],
  "shapes": [
    { "id": "ps0", "layer": "solid", "type": "rect", "x": 2, "y": 3, "w": 2, "h": 1, "enabled": true },
    { "id": "ps1", "layer": "solid", "type": "polygon", "points": [[5, 5], [6, 5], [6, 7]], "enabled": true },
    { "id": "ps2", "layer": "solid", "type": "circle", "x": 8.5, "y": 4.5, "radius": 0.5, "enabled": true }
  ]
}
```

- 坐标为**格单位**，允许小数；
- 图层 `collides_with` 定义碰撞矩阵；只要 A 的矩阵包含 B，或 B 的矩阵包含 A，两边就会互相阻挡；
- 每个形状可以单独启用/禁用、改层、改颜色；
- `physicsBlockedCells()` 会把形状栅格化成格子集合，用于预览碰撞和放置检查。

### 3.2 碰撞规则

- 语义 tile 的 `attributes.cln === true` 表示它是碰撞物体；
- `attributes.col` 指定它属于哪个物理层；为空时使用 `physics.default_layer`；
- 放置或移动一个碰撞 tile 时，会检查：
  1. 目标格是否被**相撞层**的物理形状覆盖；
  2. 目标格是否已有**相撞层**的碰撞 tile；
  3. 如果冲突，拒绝放置并显示具体原因。
- 创建或移动物理形状时，同样会检查与相撞层的形状 / 碰撞 tile 是否重叠。

### 3.3 编辑器工具

| 工具 | 行为 |
| --- | --- |
| 物理矩形 | 拖拽画矩形 |
| 物理多边形 | 逐点单击，双击 / 右键 / Enter 完成，Esc 取消 |
| 物理圆形 | 从圆心拖出半径 |
| 选形状 | 点击选中、拖动移动、Delete 删除；右侧检查器可精确改坐标 |

---

## 4. 语义地图

### 4.1 语义图层

`scene.json` 新增 `semantic_layers[]`，按**从下到上**存储：

```json
{
  "semantic_layers": [
    { "id": "sl0", "name": "地面", "mode": "slice", "order": 0, "visible": true, "overrides": {} },
    { "id": "sl1", "name": "物体", "mode": "map", "order": 1, "visible": true, "overrides": {} }
  ]
}
```

`grid` 里的每个填充操作通过 `layer` 字段归属到语义图层：

```json
{
  "grid": {
    "g0": {
      "type": "slice",
      "layer": "sl0",
      "idx": { "x": [1, 7], "y": [1, 3] },
      "fill": ["tl0"]
    }
  }
}
```

支持四种填充方式：

- `slice`：矩形区域填充；
- `map`：`"x,y" → tileId[]` 逐格放置；
- `enum`：坐标数组 + 统一 fill；
- `flat`：整图 row-major / col-major 展开。

编辑器把不同填充方式放在不同语义图层里，避免一个图层里混用 slice 和 map。

### 4.2 单格 tile 栈与 override

`semantic_layers[].overrides` 用 `"x,y": [tileId...]` 覆盖该图层在某个格子里的 tile 栈：

```json
{
  "id": "sl1",
  "overrides": {
    "4,5": ["tl12", "tl18"]
  }
}
```

- 没写 override 时，格子内容由该层的填充操作计算；
- 写了 override（包括 `[]`）时，以 override 为准；
- 这样可以在不破坏 `slice` 规则的前提下编辑单个格子；
- 同一个格子的 tile 顺序按“图层从下到上 → 图层内 tile 从下到上”排列。

感知时从顶到底扫描：

1. 先看上层语义图层；
2. 同层内先看该格栈顶的 tile；
3. 遇到 `blk` 含 `v` 的 tile 后，它下方的 tile 都进入 `debug_filtered`，不再被感知；
4. 跨格 `blk` 含 `h` 的 tile 继续按 supercover 视线规则遮挡。

### 4.3 空间与单格空间覆盖

- `space` 仍然使用 `{ "zone0": ["云栖小屋"], "zone1": ["$zone0", "客厅"] }` 的嵌套格式；
- tile 通过 `area` 归属空间；
- 新增 `cell_areas: { "x,y": "zoneId" }`，可以让单个格子覆盖 tile 的默认空间；
- 编辑器“空间”面板支持新增/重命名/改父级/删除空间，以及给选中格设置空间覆盖。

### 4.4 语义画笔选择

语义笔/语义填充使用的是“语义画笔”，不是当前选中的 object，也不等同于视觉图集的 gid 画笔：

- 左侧“图层”面板顶部有“语义画笔”下拉框，按 object 分组列出全部 tile 变体；
- 在“物体”面板的“tile 变体”列表里点击任意一项，也会把它同时设为语义画笔；
- 画布顶部工具栏会显示“语义画笔：xxx”，点击它会跳到图层面板并聚焦选择器；
- 当前画笔会显示在底部状态栏和右侧检查器的“当前操作”里。

### 4.5 物体 / tile 原型

- `objects`：共享名称、属性、备注；
- `tiles`：引用 `obj_id`，可覆盖属性；
- 所有属性来自共享 schema（`public/schemas/default_attrs_v1.json`）：
  `cln / plv / mv / blk / rlayer / trg / ctn / col`；
- 编辑器“物体”面板可以编辑原型、tile 变体、触发器绑定、mark 标记等。

---

## 5. 交互脚本与预览

### 5.1 脚本约定

```js
export default {
  async f0(context, tile, agent, payload = {}) {
    context.emit('feedback', { agentId: agent.id, text: '……' });
    return { ok: true };
  },
};
```

`scene.json` 的 `triggers` 只保存 `trg0 → f0` 的映射。编辑器脚本面板提供：

- 脚本编辑区；
- 编译与触发器函数校验；
- 触发器列表、函数名、菜单标题、动作列表编辑；
- 单触发器测试：选择角色/动作，直接执行并显示返回值、`seq` 变化和 emit 事件。

### 5.2 interaction_meta

预览菜单需要可读的标题和动作：

```json
{
  "interaction_meta": {
    "trg0": {
      "label": "餐桌",
      "desc": "桌面上摊着手绘草图和两只杯子。",
      "actions": [
        { "action": "sit", "label": "坐下" },
        { "action": "inspect", "label": "查看" }
      ]
    }
  }
}
```

旧场景没有 `interaction_meta` 时，`scene-model` 会：

- 从绑定该触发器的 object/tile 名称推断标题；
- 从 object notes 推断描述；
- 扫描脚本函数体里的 `actionOf(payload) === 'open'` / `payload.action === 'sit'` 等常量，自动生成动作项和中文标签。

### 5.3 预览模式

编辑器顶部“预览”切换到独立预览运行时：

- 方向键 / WASD 的移动规则：
  1. 按键方向与角色当前朝向不一致：**只转向，不移动**；
  2. 松开后再次按同方向键（或方向本来就一致时按键）：开始移动；
  3. 按住同方向键会以“格/秒”的速度连续平滑移动；
  4. 松开方向键时会走完当前这一格，**停在格子中心**，不会停在两格之间；
  5. 顶部“速度”滑块可调 1–8 格/秒。
- 点击角色切换，点击相邻格也会按上述“转向 / 移动”规则处理；
- 每次到达格子中心或转向自动计算 `PerceptionSnapshot`，因此感知始终以角色所在的完整格子为中心；
- 绘制可见层、被遮挡格、感知半径、mark 地标；
- 底部显示“可交互内容”菜单，选择动作后执行触发器；
- 右侧显示感知文本、可见 tile、被过滤原因、交互结果与状态变化事件。

玩家页面也有独立的交互菜单（按 `F` 或点顶部“交互”按钮），但不会加载任何编辑器代码。

---

## 6. 保存、发布与权限

### 6.1 保存

编辑器“保存”会写回：

```
public/assets/<assetsDir>/scene.json
public/assets/<assetsDir>/tilemap/tilemap.json
public/assets/<assetsDir>/physics.json
public/assets/<assetsDir>/interactions.mjs
scenes/<id>.json
```

保存前会在浏览器和服务器各校验一次：

- compact scene schema / 网格边界 / 图层引用；
- 语义 override、空间、触发器引用；
- 物理层碰撞矩阵、形状层引用；
- 脚本能否编译、每个触发器函数是否存在；
- 保存后立即重新构建场景；如果构建失败，服务器会回滚旧文件。

“导出”会下载包含全部文件的 JSON bundle（`/api/editor/bundle`）。

### 6.2 发布与只读

- `scenes/<id>.json` 的 `status` 为 `draft` 或 `published`；
- 已发布场景默认 **只读**：普通玩家即使打开 `/editor` 也不能保存；
- 设置环境变量 `EDITOR_TOKEN` 后，所有写操作都需要请求头 `X-Editor-Token`（或 URL `?token=`）：

```bash
EDITOR_TOKEN=devtoken npm start
# 然后访问 http://127.0.0.1:3000/editor?token=devtoken
```

- 玩家页面 `/` 永远不显示编辑器入口，也不会加载编辑器资源；
- `/editor` 只是作者入口，真正的写保护由服务器能力检查负责。

> 注意：已发布且没有令牌时，发布/取消发布也会被拒绝。需要修改时用 `EDITOR_TOKEN` 启动服务。

---

## 7. HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/editor/scenes` | 场景列表 + 每个场景的 `canEdit` 能力 |
| `GET` | `/api/editor/scene?scene=home` | 编辑器项目：config / scene / tilemap / physics / script / agents / schema / assets |
| `GET` | `/api/editor/assets` | `public/assets/` 下可用图片列表（含尺寸） |
| `GET` | `/api/editor/bundle?scene=home` | 下载完整场景 bundle |
| `POST` | `/api/editor/validate` | 校验一个未保存的项目 |
| `POST` | `/api/editor/save` | 保存全部场景文件并重建缓存 |
| `POST` | `/api/editor/publish` | 发布 / 取消发布 |
| `POST` | `/api/editor/create` | 新建空白场景或复制现有场景 |

写接口在已发布场景 / 配置了 `EDITOR_TOKEN` 时会返回 403。

新建空白场景会自动生成一个“探索者”角色（复用小屋的贴图素材），并把初始位置放在地图中心，方便立即进入预览/玩家模式检查移动、碰撞和感知。复制场景则连同原场景的 agents 目录一起复制。

---

## 8. 测试

```bash
npm test                 # 原有测试 + 编辑器模型 + 编辑器 API
npm run test:editor      # 只跑编辑器相关测试
```

- `scripts/test-editor-model.js`：语义图层、override、碰撞规则、形状栅格化、空间、图集切分、序列化往返；
- `scripts/test-editor-api.js`：读取、校验、新建、保存、导出、发布只读、玩家读取。

---

## 9. 已知边界与后续方向

- 物理形状在玩家 Phaser 端会被栅格化成碰撞矩形；编辑器内保留精确几何，预览运行时也按格子碰撞。需要更精细的像素级碰撞时，可把预览改成 Matter.js 或自定义多边形碰撞。
- 动态物体（椅子、箱子）目前仍使用语义 tile 的 `mv` 标记和脚本 `moveTile`，没有独立的“可拖拽实体”编辑器；后续可以在 object 上增加 footprint / pivot。
- 脚本使用浏览器 `import(blob:)` 和 Node `import(data:)` 执行；暂不支持脚本里再 import 本地相对模块。
- 视觉图集切分支持常见等距网格；不支持 Tiled 的 collection-of-images / 动画 tile。
- 单格 override 对大地图可能产生较多键；当前场景规模下没有问题。
