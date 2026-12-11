/**
 * 共享运行时：把编辑器/预览器需要的世界状态、感知、碰撞、交互和角色贴图
 * 封装成不依赖 Phaser 的小运行时。仅编辑器预览和（可选）轻量页面使用；
 * 玩家主页面仍然使用 Phaser 的 main.js。
 */

/* global window */

const { SceneAPI } = window;
const { PerceptionAPI } = window;
const SceneModel = window.SceneModel;

export function createAgentRegistry(agents) {
  const map = new Map();
  for (const agent of agents || []) {
    map.set(agent.id || agent.name, agent);
    if (agent.name) map.set(agent.name, agent);
  }
  return {
    getAgent(id) {
      return map.get(id) || map.get(String(id)) || null;
    },
    getAllAgents() {
      return [...new Set(map.values())];
    },
    hasItem() {
      return false;
    },
    consumeItem() {
      return false;
    },
    giveItem() {
      return false;
    },
  };
}

export function buildBlockedCellSet(world, physics) {
  const blocked = new Set();
  for (let y = 0; y < world.height; y += 1) {
    for (let x = 0; x < world.width; x += 1) {
      const instances = world.cells[y][x] || [];
      for (const id of instances) {
        const tile = world.getTileById(id);
        if (tile && tile.attributes && tile.attributes.cln) {
          blocked.add(`${x},${y}`);
          break;
        }
      }
    }
  }
  if (physics && SceneModel) {
    const shapeCells = SceneModel.physicsBlockedCells(physics, world.width, world.height);
    for (const key of shapeCells.keys()) blocked.add(key);
  }
  return blocked;
}

export function isCellBlocked(blocked, x, y) {
  return blocked.has(`${x},${y}`);
}

/**
 * 收集角色附近（默认 1 格内）可交互的 tile。
 * 返回按距离、图层顺序排列的菜单项。
 */
export function collectInteractables(world, x, y, radius = 1) {
  const results = [];
  const seen = new Set();
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      const cx = x + dx;
      const cy = y + dy;
      if (cx < 0 || cy < 0 || cx >= world.width || cy >= world.height) continue;
      const distance = Math.max(Math.abs(dx), Math.abs(dy));
      const tiles = world.getTilesAt(cx, cy).slice().reverse();
      for (const tile of tiles) {
        const triggers = Array.isArray(tile.attributes && tile.attributes.trg)
          ? tile.attributes.trg
          : [];
        for (const triggerKey of triggers) {
          const key = `${tile.id}:${triggerKey}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const meta = (world.interactionMeta && world.interactionMeta[triggerKey]) || {};
          const actions = Array.isArray(meta.actions) && meta.actions.length
            ? meta.actions
            : [{ action: 'inspect', label: '查看' }];
          results.push({
            key,
            triggerKey,
            tile,
            pos: { x: cx, y: cy },
            distance,
            label: meta.label || tile.name || tile.tileId,
            desc: meta.desc || '',
            actions,
            isHere: distance === 0,
          });
        }
      }
    }
  }
  results.sort((a, b) => {
    if (a.isHere !== b.isHere) return a.isHere ? -1 : 1;
    if (a.distance !== b.distance) return a.distance - b.distance;
    return String(a.label).localeCompare(String(b.label), 'zh-CN');
  });
  return results;
}

export class SceneRuntime {
  constructor(options) {
    this.scene = options.scene;
    this.schema = options.schema;
    this.physics = SceneModel ? SceneModel.normalizePhysics(options.physics) : options.physics;
    this.agents = (options.agents || []).map((agent) => ({
      ...agent,
      id: agent.id || agent.name,
      coord: Array.isArray(agent.coord) ? agent.coord.slice(0, 2).map(Number) : [0, 0],
      facing: agent.facing || 'south',
    }));
    this.radius = Number(options.radius) || 7;
    this.perceptionConfig = options.perceptionConfig || {};
    this.events = [];
    this.onEvent = typeof options.onEvent === 'function' ? options.onEvent : () => {};
    this.engine = null;
    this.world = null;
    this.perception = null;
    this.blocked = new Set();
    this.ready = false;
  }

  async load(scriptModule) {
    this.engine = new SceneAPI.SceneTriggerEngine({
      attributeSchema: this.schema,
      agentRegistry: createAgentRegistry(this.agents),
      onEvent: (name, payload) => {
        this.events.push({ name, payload, at: Date.now() });
        if (this.events.length > 300) this.events.shift();
        this.onEvent(name, payload);
      },
    });
    await this.engine.loadScene(this.scene, scriptModule);
    this.world = this.engine.world;
    this.perception = new PerceptionAPI.PerceptionEngine(this.world, this.perceptionConfig, {
      radius: this.radius,
    });
    this.refreshCollisions();
    this.ready = true;
    return this;
  }

  refreshCollisions() {
    this.blocked = buildBlockedCellSet(this.world, this.physics);
    return this.blocked;
  }

  agent(nameOrId) {
    return this.agents.find((agent) => agent.name === nameOrId || agent.id === nameOrId) || null;
  }

  canMoveTo(x, y) {
    if (!this.world || !this.world.instances) return false;
    if (x < 0 || y < 0 || x >= this.world.width || y >= this.world.height) return false;
    return !this.blocked.has(`${x},${y}`);
  }

  moveAgent(name, dx, dy) {
    const agent = this.agent(name);
    if (!agent) return { ok: false, error: '找不到角色' };
    const x = Number(agent.coord[0]) + dx;
    const y = Number(agent.coord[1]) + dy;
    if (!this.canMoveTo(x, y)) return { ok: false, error: '前方被碰撞区域挡住', x, y };
    agent.coord = [x, y];
    if (dx > 0) agent.facing = 'east';
    else if (dx < 0) agent.facing = 'west';
    else if (dy > 0) agent.facing = 'south';
    else if (dy < 0) agent.facing = 'north';
    return { ok: true, x, y, facing: agent.facing };
  }

  menuFor(agentName) {
    const agent = this.agent(agentName);
    if (!agent || !this.world) return [];
    return collectInteractables(this.world, agent.coord[0], agent.coord[1], 1);
  }

  async invoke(item, action, agentName) {
    const agent = this.agent(agentName);
    if (!agent) throw new Error('找不到角色');
    if (!item || !item.triggerKey) throw new Error('交互项无效');
    const triggerKey = item.triggerKey;
    const beforeSeq = this.engine.seq;
    const result = await this.engine.invokeTrigger(triggerKey, item.tile.id, agent.name, {
      action: action || (item.actions[0] && item.actions[0].action) || 'inspect',
    });
    this.refreshCollisions();
    return {
      result,
      seq: this.engine.seq,
      changed: this.engine.seq !== beforeSeq,
      events: this.events.slice(-12),
    };
  }

  perceive(agentName, options = {}) {
    const agent = this.agent(agentName);
    if (!agent) return null;
    const entities = this.agents
      .filter((other) => other.name !== agent.name && other.id !== agent.id)
      .map((other) => ({
        id: other.id,
        name: other.name,
        x: other.coord[0],
        y: other.coord[1],
        currently: other.currently || '',
      }));
    return this.perception.perceive(
      { x: agent.coord[0], y: agent.coord[1] },
      {
        radius: options.radius || this.radius,
        facing: options.facing || agent.facing,
        entities,
        agentName: agent.name,
        agentId: agent.id,
        selfName: agent.name,
      },
    );
  }

  inspectCell(x, y) {
    return this.perception.inspectCell(x, y);
  }
}

/** 读取 atlas JSON + texture，按方向/帧绘制角色。 */
export class AgentSpriteLoader {
  constructor(agents, framesUrl) {
    this.agents = agents || [];
    this.framesUrl = framesUrl;
    this.atlas = null;
    this.images = new Map();
  }

  async load() {
    if (!this.framesUrl) return this;
    const response = await fetch(this.framesUrl, { cache: 'force-cache' });
    if (!response.ok) throw new Error(`角色 atlas 载入失败: HTTP ${response.status}`);
    this.atlas = await response.json();
    const frameMap = new Map();
    for (const frame of this.atlas.frames || []) {
      frameMap.set(frame.filename, frame.frame);
    }
    this.frameMap = frameMap;
    await Promise.all(this.agents.map(async (agent) => {
      if (!agent.texture) return;
      try {
        const image = await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error(`角色贴图载入失败: ${agent.texture}`));
          img.src = agent.texture;
        });
        this.images.set(agent.name || agent.id, image);
      } catch {
        // 单个角色贴图失败不阻塞预览。
      }
    }));
    return this;
  }

  frameRect(direction, moving, time) {
    const dir = direction || 'down';
    if (!this.frameMap) return null;
    let name;
    if (moving) {
      const index = Math.floor(time / 130) % 4;
      name = `${dir}-walk.${String(index).padStart(3, '0')}`;
    } else {
      name = dir;
    }
    const frame = this.frameMap.get(name) || this.frameMap.get(dir);
    return frame || null;
  }

  draw(ctx, agent, px, py, size, options = {}) {
    const image = this.images.get(agent.name || agent.id);
    if (!image) {
      // 没有贴图时画一个带名字的圆形占位。
      ctx.save();
      ctx.fillStyle = '#8ef2a6';
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.arc(px + size / 2, py + size / 2, size * 0.32, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#07110b';
      ctx.font = `600 ${Math.max(9, size * 0.3)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((agent.name || '?').slice(0, 1), px + size / 2, py + size / 2);
      ctx.restore();
      return;
    }
    const rect = this.frameRect(options.direction, options.moving, options.time || 0);
    if (!rect) return;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, rect.x, rect.y, rect.w, rect.h, px, py, size, size);
    ctx.restore();
  }
}
