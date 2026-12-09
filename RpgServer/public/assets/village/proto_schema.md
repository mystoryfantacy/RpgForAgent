下面给出对应的 **JSON Schema（Draft 2020-12）**，用于校验这种“紧凑序列化 + 默认值省略 + 多模式网格填充 + 外部触发器键名”的场景存储格式，并在下方说明**反序列化（Hydration / Deserialization）与触发器上下文绑定**的具体步骤。

---

### 一、 场景存储格式 JSON Schema

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://example.local/schemas/compact-tile-scene.schema.json",
  "title": "Compact Tile Scene Storage Format (Shared Attribute Schema)",
  "type": "object",
  "required": [
    "scene_id",
    "version",
    "attribute_schema",
    "objects",
    "tiles",
    "grid_meta",
    "grid"
  ],
  "additionalProperties": false,
  "properties": {
    "scene_id": {
      "type": "string",
      "minLength": 1
    },
    "version": {
      "type": "string",
      "pattern": "^\\d+\\.\\d+\\.\\d+$"
    },
    "attribute_schema": {
      "type": "string",
      "minLength": 1,
      "description": "共享属性定义的名称或文件路径（如 'common_attr_v1' 或 './schemas/attr_schema.json'）"
    },
    "triggers": {
      "type": "object",
      "description": "事件键名到外部 JS 触发器函数名的映射表",
      "additionalProperties": {
        "type": "string",
        "minLength": 1
      }
    },
    "space": {
      "type": "object",
      "description": "紧凑空间层级定义；首项可为父区域引用（'$zoneX'），末项或唯一项为空间名称",
      "additionalProperties": {
        "type": "array",
        "minItems": 1,
        "maxItems": 2,
        "items": {
          "type": "string",
          "minLength": 1
        }
      }
    },
    "objects": {
      "type": "object",
      "description": "物体原型库（仅记录非默认属性差异）",
      "additionalProperties": {
        "type": "object",
        "required": ["name", "attributes"],
        "additionalProperties": false,
        "properties": {
          "name": {
            "type": "string",
            "minLength": 1
          },
          "attributes": {
            "$ref": "#/$defs/attributePatchMap"
          },
          "notes": {
            "type": "array",
            "items": { "type": "string" }
          }
        }
      }
    },
    "items": {
      "type": "object",
      "description": "可拾取/可转移物品实例",
      "additionalProperties": {
        "type": "object",
        "required": ["name", "container"],
        "additionalProperties": false,
        "properties": {
          "name": {
            "type": "string",
            "minLength": 1
          },
          "note": {
            "type": "string"
          },
          "container": {
            "type": "string",
            "minLength": 1
          }
        }
      }
    },
    "tiles": {
      "type": "object",
      "description": "Tile 实例定义，引用 object 原型并可覆盖属性或声明交互能力",
      "additionalProperties": {
        "type": "object",
        "required": ["obj_id", "area"],
        "additionalProperties": false,
        "properties": {
          "obj_id": {
            "type": "string",
            "minLength": 1
          },
          "area": {
            "type": "string",
            "minLength": 1
          },
          "attributes": {
            "$ref": "#/$defs/attributePatchMap"
          },
          "affordances": {
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          }
        }
      }
    },
    "grid_meta": {
      "type": "object",
      "required": ["w", "h"],
      "additionalProperties": false,
      "properties": {
        "w": {
          "type": "integer",
          "minimum": 1
        },
        "h": {
          "type": "integer",
          "minimum": 1
        }
      }
    },
    "grid": {
      "type": "object",
      "description": "分层网格填充指令集，支持 slice / enum / map / flat 四种压缩填充模式",
      "minProperties": 1,
      "additionalProperties": {
        "$ref": "#/$defs/gridLayerSpec"
      }
    }
  },
  "$defs": {
    "coordPair": {
      "type": "array",
      "prefixItems": [
        { "type": "integer", "minimum": 0 },
        { "type": "integer", "minimum": 0 }
      ],
      "minItems": 2,
      "maxItems": 2,
      "items": false
    },
    "tileIdList": {
      "type": "array",
      "items": {
        "type": "string",
        "minLength": 1
      }
    },
    "attributePatchMap": {
      "type": "object",
      "description": "非默认值属性补丁映射",
      "additionalProperties": {
        "oneOf": [
          { "type": "boolean" },
          { "type": "integer" },
          { "type": "string" },
          {
            "type": "array",
            "items": { "type": "string" }
          }
        ]
      }
    },
    "gridLayerSpec": {
      "oneOf": [
        { "$ref": "#/$defs/sliceLayer" },
        { "$ref": "#/$defs/enumLayer" },
        { "$ref": "#/$defs/mapLayer" },
        { "$ref": "#/$defs/flatLayer" }
      ]
    },
    "sliceLayer": {
      "type": "object",
      "required": ["type", "idx", "fill"],
      "additionalProperties": false,
      "properties": {
        "type": { "const": "slice" },
        "idx": {
          "type": "object",
          "required": ["x", "y"],
          "additionalProperties": false,
          "properties": {
            "x": {
              "type": "array",
              "prefixItems": [
                { "type": "integer", "minimum": 0 },
                { "type": "integer", "minimum": 1 }
              ],
              "minItems": 2,
              "maxItems": 2,
              "items": false
            },
            "y": {
              "type": "array",
              "prefixItems": [
                { "type": "integer", "minimum": 0 },
                { "type": "integer", "minimum": 1 }
              ],
              "minItems": 2,
              "maxItems": 2,
              "items": false
            }
          }
        },
        "fill": { "$ref": "#/$defs/tileIdList" }
      }
    },
    "enumLayer": {
      "type": "object",
      "required": ["type", "idx", "fill"],
      "additionalProperties": false,
      "properties": {
        "type": { "const": "enum" },
        "idx": {
          "type": "array",
          "items": { "$ref": "#/$defs/coordPair" }
        },
        "fill": { "$ref": "#/$defs/tileIdList" }
      }
    },
    "mapLayer": {
      "type": "object",
      "required": ["type", "map"],
      "additionalProperties": false,
      "properties": {
        "type": { "const": "map" },
        "map": {
          "type": "object",
          "propertyNames": {
            "pattern": "^\\d+,\\d+$"
          },
          "additionalProperties": { "$ref": "#/$defs/tileIdList" }
        }
      }
    },
    "flatLayer": {
      "type": "object",
      "required": ["type", "order", "fill"],
      "additionalProperties": false,
      "properties": {
        "type": { "const": "flat" },
        "order": {
          "type": "string",
          "enum": ["row_major_yx", "col_major_xy"]
        },
        "fill": {
          "type": "array",
          "items": {
            "type": "array",
            "items": { "$ref": "#/$defs/tileIdList" }
          }
        }
      }
    }
  }
}
```

---

### 二、 需要的反序列化方式（5 个阶段）

反序列化器在读取 JSON 后，按以下顺序将紧凑数据还原为运行时世界状态：

#### 1. Schema 校验与默认值基线构建

* 用上述 JSON Schema 校验输入 JSON 结构、字段类型及网格边界（`0 <= x < grid_meta.w`、`0 <= y < grid_meta.h`）。
* 遍历 `attribute_schema`，提取每个属性键（`cln`、`plv`、`mv`、`blk`、`rlayer`、`trg`、`ctn`）对应的 `default` 值，生成 `baseDefaults` 对象。

#### 2. 空间树（`space`）展开

* 扫描 `space` 各条目：
* 若数组长度为 `1`（如 `["小明家"]`）：`parentId = null`、`name = arr[0]`。
* 若数组长度为 `2` 且首项以 `"$"` 开头（如 `["$zone1", "阳台"]`）：去掉 `"$"` 得到 `parentId = "zone1"`，`name = arr[1]`。


* 还原出每个 `zone` 的完整路径链与父子引用，供后续空间归属查询和 Agent 视角快照输出。

#### 3. 物体原型与 Tile 实例属性合并（`objects` + `tiles`）

* 对每个 `object`：先用 `baseDefaults` 填充，再用 `object.attributes` 覆盖，得到原型完整属性。
* 对每个 `tile`：以对应 `objects[tile.obj_id]` 的完整属性为底，再用 `tile.attributes` 覆盖（若存在运行时动态覆盖状态，则在运行时层再叠一层），生成该 Tile 的静态完整属性与交互能力（`affordances`）。

#### 4. 分层网格（`grid`）展开为二维坐标格

初始化 `w × h` 的空网格 `cells[y][x]`（每格存叠加的 `tile_id` 列表），按 `grid` 中的图层顺序依次写入：

* **`slice`**：`for (let y = idx.y[0]; y < idx.y[1]; y++) for (let x = idx.x[0]; x < idx.x[1]; x++)` 将 `fill` 中的 `tile_id` 追加到 `cells[y][x]`。
* **`enum`**：遍历 `idx` 中的每个 `[x, y]` 坐标对，将 `fill` 追加到 `cells[y][x]`。
* **`map`**：将 `"x,y"` 拆分为整数 `x, y`，将 `map[key]` 追加到 `cells[y][x]`。
* **`flat`**：
* 当 `order === "row_major_yx"` 时，`fill[y][x]` 对应坐标 `(x, y)`。
* 当 `order === "col_major_xy"` 时，`fill[x][y]` 对应坐标 `(x, y)`。



#### 5. 外部 Trigger 函数绑定与 `context` 注入

* 建立外部触发器模块的函数注册表（例如 `triggerRegistry = { func1, func2, ... }`）。
* 将场景中的触发器键（如 `trg01`）通过 `triggers["trg01"] -> "func1"` 绑定到 `triggerRegistry["func1"]`；若找不到对应函数名，在加载阶段直接报错拦截，避免运行时才崩溃。
* 当某个 Tile 或动作触发 `triggerKey` 时，构造 `context` 对象传入对应函数：
* `context.scene`：场景只读/读写接口（查任意坐标格、查 `objects` / `items` / `space` 与当前场景状态）。
* `context.agents`：所有或指定 Agent 的状态查询与修改接口。
* `context.tile` 与 `context.pos`：当前被触发的 Tile 实例及 `(x, y)` 坐标。
* `context.agent`：当前执行触发动作的 Agent 实例。
* `context.mutate` / `context.emit`：触发器用于修改世界状态、记录变更日志并推进状态版本号（`seq`）的方法。
