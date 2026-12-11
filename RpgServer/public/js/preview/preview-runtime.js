/**
 * 预览运行时（独立于编辑器 UI）
 * ------------------------------------------------------------
 * 在编辑器的“预览”模式里加载当前草稿：
 *  - 渲染视觉地图与角色
 *  - 方向键按格移动，物理碰撞即时生效
 *  - 每次移动/转向计算感知快照并绘制叠加层
 *  - 展示可交互内容菜单，执行触发器并显示结果
 *
 * 这个模块只依赖共享渲染器、共享运行时、scene-engine 和 perception-engine，
 * 不依赖编辑器的任何面板或命令代码，方便后续拆成独立的玩家预览页。
 */

import { TilemapRenderer } from '../shared/tilemap-renderer.js';
import { SceneRuntime, AgentSpriteLoader } from '../shared/scene-runtime.js';

const DIRECTIONS = {
  north: { dx: 0, dy: -1, label: '北' },
  east: { dx: 1, dy: 0, label: '东' },
  south: { dx: 0, dy: 1, label: '南' },
  west: { dx: -1, dy: 0, label: '西' },
};

const KEY_DIRECTIONS = {
  ArrowUp: 'north',
  ArrowDown: 'south',
  ArrowLeft: 'west',
  ArrowRight: 'east',
  w: 'north',
  W: 'north',
  s: 'south',
  S: 'south',
  a: 'west',
  A: 'west',
  d: 'east',
  D: 'east',
};

const PLV_COLORS = {
  0: 'rgba(255, 209, 102, 0.14)',
  1: 'rgba(142, 242, 166, 0.10)',
  2: 'rgba(99, 216, 255, 0.10)',
  3: 'rgba(157, 140, 255, 0.10)',
  4: 'rgba(123, 138, 153, 0.10)',
  max: 'rgba(255, 143, 171, 0.11)',
};

function el(id) {
  return document.getElementById(id);
}

function escapeHtml(value) {
  const api = window.SceneModel;
  if (api && api.escapeHtml) return api.escapeHtml(value);
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function timestamp() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

export class PreviewRuntime {
  constructor(options = {}) {
    this.canvas = options.canvas || el('preview-canvas');
    this.stage = options.stage || el('preview-stage');
    this.onBack = typeof options.onBack === 'function' ? options.onBack : () => {};
    this.onToast = typeof options.onToast === 'function' ? options.onToast : () => {};
    this.active = false;
    this.project = null;
    this.runtime = null;
    this.renderer = null;
    this.sprites = null;
    this.selectedAgent = null;
    this.radius = 7;
    this.overlay = true;
    this.perception = null;
    this.menu = [];
    this.speed = 4; // 格/秒
    this.heldDirections = new Set();
    this.lastHeldDir = null;
    this.turnLocks = new Map();
    this.lastTick = 0;
    this.zoom = 1;
    this.offset = { x: 0, y: 0 };
    this.drag = null;
    this.lastFrame = 0;
    this.animationFrame = 0;
    this.logs = [];
    this.lastResult = null;
    this.moduleUrl = null;
    this.resizeObserver = null;
    this.boundKeydown = (event) => this.handleKeydown(event);
    this.boundKeyup = (event) => this.handleKeyup(event);
    this.boundBlur = () => {
      this.heldDirections.clear();
      this.lastHeldDir = null;
      this.turnLocks.clear();
    };
    this.dom = {
      title: el('preview-title'),
      subtitle: el('preview-subtitle'),
      agentSelect: el('preview-agent'),
      radius: el('preview-radius'),
      radiusValue: el('preview-radius-value'),
      speed: el('preview-speed'),
      speedValue: el('preview-speed-value'),
      perceptionToggle: el('preview-perception-toggle'),
      refresh: el('preview-refresh'),
      back: el('preview-back'),
      hud: el('preview-hud'),
      menu: el('preview-interaction'),
      text: el('preview-text'),
      stats: el('preview-stats'),
      visible: el('preview-visible-list'),
      filtered: el('preview-filtered-list'),
      log: el('preview-log'),
      status: el('preview-status'),
      toast: el('preview-toast'),
      legend: el('preview-legend'),
    };
    this.bindUi();
  }

  bindUi() {
    if (this.dom.back) this.dom.back.addEventListener('click', () => this.onBack());
    if (this.dom.agentSelect) {
      this.dom.agentSelect.addEventListener('change', () => {
        this.selectAgent(this.dom.agentSelect.value);
      });
    }
    if (this.dom.radius) {
      this.dom.radius.addEventListener('input', () => {
        this.radius = Number(this.dom.radius.value) || 7;
        if (this.dom.radiusValue) this.dom.radiusValue.textContent = String(this.radius);
        this.updatePerception();
      });
    }
    if (this.dom.speed) {
      this.dom.speed.addEventListener('input', () => {
        this.speed = Math.min(8, Math.max(1, Number(this.dom.speed.value) || 4));
        if (this.dom.speedValue) this.dom.speedValue.textContent = String(this.speed);
      });
    }
    if (this.dom.perceptionToggle) {
      this.dom.perceptionToggle.addEventListener('click', () => {
        this.overlay = !this.overlay;
        this.dom.perceptionToggle.classList.toggle('is-active', this.overlay);
        this.dom.perceptionToggle.textContent = `感知叠加：${this.overlay ? '开' : '关'}`;
      });
    }
    if (this.dom.refresh) {
      this.dom.refresh.addEventListener('click', () => {
        this.updatePerception();
        this.renderMenu();
      });
    }
    if (this.canvas) {
      this.canvas.addEventListener('wheel', (event) => {
        event.preventDefault();
        const factor = event.deltaY > 0 ? 0.9 : 1.1;
        this.zoom = Math.min(6, Math.max(0.4, this.zoom * factor));
        this.fitCanvas();
      }, { passive: false });
      this.canvas.addEventListener('pointerdown', (event) => {
        if (event.button === 1 || event.button === 2 || event.altKey) {
          this.drag = {
            x: event.clientX,
            y: event.clientY,
            offsetX: this.offset.x,
            offsetY: this.offset.y,
          };
          this.canvas.setPointerCapture(event.pointerId);
          return;
        }
        this.handleCanvasClick(event);
      });
      this.canvas.addEventListener('pointermove', (event) => {
        if (!this.drag) return;
        this.offset.x = this.drag.offsetX + (event.clientX - this.drag.x);
        this.offset.y = this.drag.offsetY + (event.clientY - this.drag.y);
      });
      const endDrag = () => { this.drag = null; };
      this.canvas.addEventListener('pointerup', endDrag);
      this.canvas.addEventListener('pointercancel', endDrag);
      this.canvas.addEventListener('contextmenu', (event) => event.preventDefault());
    }
  }

  async load(project) {
    this.project = project;
    if (!project.agents || project.agents.length === 0) {
      // 没有角色的场景在预览里给一个临时探索者，方便检查碰撞、感知和交互；
      // 这个角色只存在于预览运行时，不会写回场景文件。
      project.agents = [{
        id: '__preview__',
        name: '预览者',
        coord: [Math.floor(project.scene.grid_meta.w / 2), Math.floor(project.scene.grid_meta.h / 2)],
        facing: 'south',
        currently: '预览模式临时角色，不会保存到场景。',
      }];
    }
    this.active = true;
    this.logs = [];
    this.lastResult = null;
    this.heldDirections.clear();
    this.lastHeldDir = null;
    this.turnLocks.clear();
    this.lastTick = performance.now();
    this.zoom = 1;
    this.offset = { x: 0, y: 0 };
    if (this.moduleUrl) {
      URL.revokeObjectURL(this.moduleUrl);
      this.moduleUrl = null;
    }
    this.setStatus('正在编译交互脚本…');
    if (this.dom.title) this.dom.title.textContent = project.config.name || project.config.id;
    if (this.dom.subtitle) {
      this.dom.subtitle.textContent = `${project.scene.grid_meta.w}×${project.scene.grid_meta.h} · ${project.agents.length} 位角色 · ${project.config.status === 'published' ? '已发布' : '草稿'}`;
    }
    if (this.dom.legend) {
      this.dom.legend.innerHTML = '方向键/WASD：方向与朝向不一致时先转向，再按同向键才会移动 · 移动为平滑速度，松手停到格子中心 · 点击角色切换 · 滚轮缩放 · 右键拖拽平移 · 蓝色高亮=可交互';
    }

    let scriptModule = null;
    try {
      this.moduleUrl = URL.createObjectURL(new Blob([project.script || ''], { type: 'text/javascript' }));
      scriptModule = await import(this.moduleUrl);
    } catch (err) {
      this.setStatus(`交互脚本编译失败：${err.message}`);
      this.showToast(`交互脚本编译失败：${err.message}`, 'error');
      scriptModule = { default: {} };
    }

    this.radius = Number(project.config.perception && project.config.perception.radius) || 7;
    if (this.dom.radius) {
      this.radius = Math.min(20, Math.max(1, this.radius));
      this.dom.radius.value = String(this.radius);
      if (this.dom.radiusValue) this.dom.radiusValue.textContent = String(this.radius);
    }
    if (this.dom.speed) {
      this.dom.speed.value = String(this.speed);
      if (this.dom.speedValue) this.dom.speedValue.textContent = String(this.speed);
    }

    this.runtime = new SceneRuntime({
      scene: project.scene,
      schema: project.schema,
      physics: project.physics,
      agents: project.agents,
      radius: this.radius,
      perceptionConfig: project.perceptionConfig,
      onEvent: (name, payload) => {
        if (name === 'feedback' && payload && payload.text) {
          this.showToast(payload.text, 'feedback');
        }
      },
    });
    try {
      await this.runtime.load(scriptModule);
    } catch (err) {
      this.setStatus(`场景运行时载入失败：${err.message}`);
      this.showToast(`场景运行时载入失败：${err.message}`, 'error');
      return;
    }
    for (const agent of this.runtime.agents) {
      agent.visualX = Number(agent.coord[0]) + 0.5;
      agent.visualY = Number(agent.coord[1]) + 0.5;
      agent.moveState = null;
      agent.pendingDir = null;
    }

    this.renderer = new TilemapRenderer({
      tilemap: project.tilemap,
      configTilesets: project.config.tilesets,
      onError: (err) => console.warn(err),
    });
    await this.renderer.load();

    this.sprites = await new AgentSpriteLoader(project.agents, project.config.spriteFrames)
      .load()
      .catch((err) => {
        console.warn(err);
        return null;
      });

    this.renderAgentOptions();
    this.selectedAgent = project.agents[0] ? project.agents[0].name : null;
    if (this.dom.agentSelect && this.selectedAgent) this.dom.agentSelect.value = this.selectedAgent;

    this.fitCanvas();
    this.setStatus(`已载入 ${timestamp()}`);
    this.updatePerception();
    this.renderMenu();
    this.startLoop();

    if (!this._keydownBound) {
      window.addEventListener('keydown', this.boundKeydown);
      window.addEventListener('keyup', this.boundKeyup);
      window.addEventListener('blur', this.boundBlur);
      this._keydownBound = true;
    }
    if (!this.resizeObserver && this.stage && window.ResizeObserver) {
      this.resizeObserver = new ResizeObserver(() => this.fitCanvas());
      this.resizeObserver.observe(this.stage);
    }
  }

  destroy() {
    this.active = false;
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
    if (this._keydownBound) {
      window.removeEventListener('keydown', this.boundKeydown);
      window.removeEventListener('keyup', this.boundKeyup);
      window.removeEventListener('blur', this.boundBlur);
      this._keydownBound = false;
    }
    this.heldDirections.clear();
    this.lastHeldDir = null;
    this.turnLocks.clear();
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.moduleUrl) {
      URL.revokeObjectURL(this.moduleUrl);
      this.moduleUrl = null;
    }
    this.runtime = null;
  }

  renderAgentOptions() {
    if (!this.dom.agentSelect) return;
    this.dom.agentSelect.replaceChildren();
    for (const agent of this.project.agents) {
      const option = document.createElement('option');
      option.value = agent.name;
      option.textContent = `${agent.name} · (${agent.coord[0]}, ${agent.coord[1]})`;
      this.dom.agentSelect.append(option);
    }
    this.dom.agentSelect.disabled = this.project.agents.length <= 1;
  }

  selectAgent(name) {
    if (!this.runtime || !name) return;
    const agent = this.runtime.agent(name);
    if (!agent) return;
    this.selectedAgent = agent.name;
    if (this.dom.agentSelect) this.dom.agentSelect.value = agent.name;
    this.updatePerception();
    this.renderMenu();
    this.draw();
  }

  fitCanvas() {
    if (!this.canvas || !this.stage || !this.project) return;
    const rect = this.stage.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.canvas.style.width = `${rect.width}px`;
    this.canvas.style.height = `${rect.height}px`;
    const mapW = this.project.scene.grid_meta.w * this.project.config.tileSize;
    const mapH = this.project.scene.grid_meta.h * this.project.config.tileSize;
    const fit = Math.min(rect.width / mapW, rect.height / mapH) * 0.92;
    this.baseScale = Math.max(0.2, fit) * dpr;
    this.offset = {
      x: (rect.width - mapW * fit) / 2,
      y: (rect.height - mapH * fit) / 2,
    };
    this.viewScale = fit;
    this.draw();
  }

  directionFromEvent(event) {
    return KEY_DIRECTIONS[event.key] || null;
  }

  handleKeydown(event) {
    if (!this.active || !this.runtime) return;
    const tag = (event.target && event.target.tagName) || '';
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
    const dir = this.directionFromEvent(event);
    if (dir) {
      event.preventDefault();
      if (event.repeat || this.heldDirections.has(dir)) return;
      this.heldDirections.add(dir);
      this.lastHeldDir = dir;
      const agent = this.runtime.agent(this.selectedAgent);
      if (!agent) return;
      if (agent.moveState) {
        // 移动途中按下新方向：先完成当前这一格，到达中心后再决定转向。
        agent.pendingDir = dir;
        this.setStatus(`移动中，到达格子中心后处理 ${DIRECTIONS[dir].label} 方向`);
        return;
      }
      this.requestStep(agent, dir);
      return;
    }
    if (event.key === 'Tab') {
      if (this.project.agents.length > 1) {
        event.preventDefault();
        const index = this.project.agents.findIndex((agent) => agent.name === this.selectedAgent);
        const next = this.project.agents[(index + 1) % this.project.agents.length];
        this.selectAgent(next.name);
      }
      return;
    }
    if (event.key === 'p' || event.key === 'P') {
      this.overlay = !this.overlay;
      if (this.dom.perceptionToggle) {
        this.dom.perceptionToggle.classList.toggle('is-active', this.overlay);
        this.dom.perceptionToggle.textContent = `感知叠加：${this.overlay ? '开' : '关'}`;
      }
    }
  }

  handleKeyup(event) {
    if (!this.active || !this.runtime) return;
    const dir = this.directionFromEvent(event);
    if (!dir) return;
    this.heldDirections.delete(dir);
    const agent = this.runtime.agent(this.selectedAgent);
    if (agent) {
      if (agent.pendingDir === dir) agent.pendingDir = null;
      if (this.turnLocks.get(agent.name) === dir) this.turnLocks.delete(agent.name);
    }
    if (this.lastHeldDir === dir) {
      this.lastHeldDir = [...this.heldDirections].pop() || null;
    }
  }

  /**
   * 方向键的核心规则：
   * - 朝向不一致：只改变朝向，不移动；
   * - 朝向一致：开始/继续平滑移动；
   * - 停下时由 tick 保证角色停在格子中心。
   */
  requestStep(agent, dir) {
    if (!agent || !DIRECTIONS[dir]) return false;
    if (agent.moveState) {
      agent.pendingDir = dir;
      return false;
    }
    if (agent.facing !== dir) {
      agent.facing = dir;
      this.turnLocks.set(agent.name, dir);
      this.setStatus(`已转向${DIRECTIONS[dir].label}；再按一次同方向键才会移动`);
      this.updatePerception();
      this.renderMenu();
      this.draw();
      return false;
    }
    if (this.turnLocks.get(agent.name) === dir) {
      this.setStatus(`已转向${DIRECTIONS[dir].label}；松开后再按同方向键才会移动`);
      return false;
    }
    this.turnLocks.delete(agent.name);
    return this.startStep(agent, dir);
  }

  startStep(agent, dir) {
    const vector = DIRECTIONS[dir];
    if (!vector) return false;
    const targetX = Number(agent.coord[0]) + vector.dx;
    const targetY = Number(agent.coord[1]) + vector.dy;
    if (!this.runtime.canMoveTo(targetX, targetY)) {
      this.setStatus(`前方 (${targetX}, ${targetY}) 有碰撞区域，无法移动`);
      return false;
    }
    if (!Number.isFinite(agent.visualX) || !Number.isFinite(agent.visualY)) {
      agent.visualX = Number(agent.coord[0]) + 0.5;
      agent.visualY = Number(agent.coord[1]) + 0.5;
    }
    agent.moveState = {
      fromX: agent.visualX,
      fromY: agent.visualY,
      toX: targetX + 0.5,
      toY: targetY + 0.5,
      targetX,
      targetY,
      elapsed: 0,
      duration: 1 / Math.max(1, this.speed),
      dir,
    };
    this.setStatus(`移动 → (${targetX}, ${targetY}) · ${this.speed} 格/s`);
    return true;
  }

  /** 每帧推进角色平滑移动；到达中心后才更新逻辑坐标。 */
  tick(dt) {
    if (!this.runtime) return;
    let changed = false;
    for (const agent of this.runtime.agents) {
      const state = agent.moveState;
      if (!state) continue;
      state.elapsed += dt;
      const progress = Math.min(1, state.elapsed / state.duration);
      agent.visualX = state.fromX + (state.toX - state.fromX) * progress;
      agent.visualY = state.fromY + (state.toY - state.fromY) * progress;
      if (progress < 1) continue;

      agent.visualX = state.toX;
      agent.visualY = state.toY;
      agent.coord = [state.targetX, state.targetY];
      agent.moveState = null;
      changed = true;

      const pending = agent.pendingDir;
      agent.pendingDir = null;
      if (pending && this.heldDirections.has(pending)) {
        if (pending !== agent.facing) {
          agent.facing = pending;
          this.turnLocks.set(agent.name, pending);
          this.setStatus(`到达 (${agent.coord[0]}, ${agent.coord[1]})，转向${DIRECTIONS[pending].label}；松开再按同方向键继续移动`);
        } else {
          this.startStep(agent, pending);
        }
      } else {
        const held = this.lastHeldDir;
        if (held && this.heldDirections.has(held) && held === agent.facing &&
            this.turnLocks.get(agent.name) !== held) {
          this.startStep(agent, held);
        }
      }
    }
    if (changed) {
      this.updatePerception();
      this.renderMenu();
      this.draw();
    }
  }

  handleCanvasClick(event) {
    if (!this.runtime || !this.project) return;
    const point = this.eventToCell(event);
    if (!point) return;
    const agents = this.runtime && Array.isArray(this.runtime.agents) ? this.runtime.agents : this.project.agents;
    const agentHere = agents.find(
      (agent) => agent.coord[0] === point.x && agent.coord[1] === point.y,
    );
    if (agentHere) {
      this.selectAgent(agentHere.name);
      return;
    }
    // 点击相邻格移动一步（或点击同一格刷新感知）。
    const agent = this.runtime.agent(this.selectedAgent);
    if (!agent) return;
    const dx = point.x - agent.coord[0];
    const dy = point.y - agent.coord[1];
    if (Math.max(Math.abs(dx), Math.abs(dy)) !== 1) {
      this.setStatus(`(${point.x}, ${point.y}) · ${this.cellDescription(point.x, point.y)}`);
      return;
    }
    if (dx !== 0 && dy !== 0) {
      // 斜向点击不移动，避免穿过墙角。
      this.setStatus('预览使用四方向按格移动，请点击上下左右相邻格。');
      return;
    }
    const dir = dx < 0 ? 'west' : dx > 0 ? 'east' : dy < 0 ? 'north' : 'south';
    this.requestStep(agent, dir);
  }

  cellDescription(x, y) {
    const cell = this.runtime.world.getCell(x, y);
    if (!cell) return '越界';
    const names = cell.instances.slice(-3).map((tile) => tile.name).join(' / ');
    return `${cell.area_path.join('·')} · ${names || '空'}`;
  }

  eventToCell(event) {
    const rect = this.canvas.getBoundingClientRect();
    const scale = this.viewScale || 1;
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const x = Math.floor((px - this.offset.x) / (this.project.config.tileSize * scale));
    const y = Math.floor((py - this.offset.y) / (this.project.config.tileSize * scale));
    if (x < 0 || y < 0 || x >= this.project.scene.grid_meta.w || y >= this.project.scene.grid_meta.h) {
      return null;
    }
    return { x, y };
  }

  startLoop() {
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    this.lastTick = performance.now();
    const loop = (time) => {
      if (!this.active) return;
      const dt = Math.min(0.05, Math.max(0, (time - this.lastTick) / 1000));
      this.lastTick = time;
      this.tick(dt);
      this.draw(time);
      this.animationFrame = requestAnimationFrame(loop);
    };
    this.animationFrame = requestAnimationFrame(loop);
  }

  draw(time = 0) {
    if (!this.canvas || !this.runtime || !this.renderer) return;
    const ctx = this.canvas.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const tileSize = this.project.config.tileSize;
    const scale = this.viewScale || 1;
    this.renderer.draw(ctx, {
      offsetX: this.offset.x,
      offsetY: this.offset.y,
      scale,
      tileSize,
    });

    const width = this.project.scene.grid_meta.w;
    const height = this.project.scene.grid_meta.h;
    const gridOrigin = { x: this.offset.x, y: this.offset.y, size: tileSize * scale };

    // 网格
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.055)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= width; x += 1) {
      ctx.beginPath();
      ctx.moveTo(gridOrigin.x + x * gridOrigin.size, gridOrigin.y);
      ctx.lineTo(gridOrigin.x + x * gridOrigin.size, gridOrigin.y + height * gridOrigin.size);
      ctx.stroke();
    }
    for (let y = 0; y <= height; y += 1) {
      ctx.beginPath();
      ctx.moveTo(gridOrigin.x, gridOrigin.y + y * gridOrigin.size);
      ctx.lineTo(gridOrigin.x + width * gridOrigin.size, gridOrigin.y + y * gridOrigin.size);
      ctx.stroke();
    }
    ctx.restore();

    // 可交互格高亮
    ctx.save();
    ctx.strokeStyle = 'rgba(99, 216, 255, 0.9)';
    ctx.fillStyle = 'rgba(99, 216, 255, 0.09)';
    ctx.lineWidth = 1.5;
    const highlighted = new Set();
    for (const item of this.menu) {
      const key = `${item.pos.x},${item.pos.y}`;
      if (highlighted.has(key)) continue;
      highlighted.add(key);
      const px = gridOrigin.x + item.pos.x * gridOrigin.size;
      const py = gridOrigin.y + item.pos.y * gridOrigin.size;
      ctx.fillRect(px, py, gridOrigin.size, gridOrigin.size);
      ctx.strokeRect(px + 1, py + 1, gridOrigin.size - 2, gridOrigin.size - 2);
    }
    ctx.restore();

    // 感知叠加
    if (this.overlay && this.perception) {
      ctx.save();
      const seen = new Set();
      for (const tile of this.perception.visible_tiles) {
        const key = `${tile.pos.x},${tile.pos.y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const px = gridOrigin.x + tile.pos.x * gridOrigin.size;
        const py = gridOrigin.y + tile.pos.y * gridOrigin.size;
        ctx.fillStyle = PLV_COLORS[String(tile.plv)] || PLV_COLORS[1];
        ctx.fillRect(px, py, gridOrigin.size, gridOrigin.size);
      }
      const filteredSeen = new Set();
      for (const tile of this.perception.debug_filtered) {
        const key = `${tile.pos.x},${tile.pos.y}`;
        if (filteredSeen.has(key)) continue;
        filteredSeen.add(key);
        const px = gridOrigin.x + tile.pos.x * gridOrigin.size;
        const py = gridOrigin.y + tile.pos.y * gridOrigin.size;
        ctx.fillStyle = 'rgba(255, 77, 77, 0.10)';
        ctx.fillRect(px, py, gridOrigin.size, gridOrigin.size);
      }
      const origin = this.perception.origin.pos;
      ctx.strokeStyle = 'rgba(142, 242, 166, 0.4)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(
        gridOrigin.x + (origin.x - this.perception.radius) * gridOrigin.size,
        gridOrigin.y + (origin.y - this.perception.radius) * gridOrigin.size,
        (this.perception.radius * 2 + 1) * gridOrigin.size,
        (this.perception.radius * 2 + 1) * gridOrigin.size,
      );
      for (const landmark of this.perception.landmarks) {
        const cx = gridOrigin.x + (landmark.pos.x + 0.5) * gridOrigin.size;
        const cy = gridOrigin.y + (landmark.pos.y + 0.5) * gridOrigin.size;
        ctx.fillStyle = '#ffd166';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(3, gridOrigin.size * 0.13), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 角色使用 visualX / visualY（格子中心坐标）绘制，moving 状态用于播放走路帧。
    const agents = this.runtime && Array.isArray(this.runtime.agents) ? this.runtime.agents : this.project.agents;
    for (const agent of agents) {
      const visualX = Number.isFinite(agent.visualX) ? agent.visualX : Number(agent.coord[0]) + 0.5;
      const visualY = Number.isFinite(agent.visualY) ? agent.visualY : Number(agent.coord[1]) + 0.5;
      const px = gridOrigin.x + (visualX - 0.5) * gridOrigin.size;
      const py = gridOrigin.y + (visualY - 0.5) * gridOrigin.size;
      const moving = Boolean(agent.moveState);
      if (agent.name === this.selectedAgent) {
        ctx.save();
        ctx.fillStyle = 'rgba(142, 242, 166, 0.16)';
        ctx.strokeStyle = 'rgba(142, 242, 166, 0.9)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(px + gridOrigin.size / 2, py + gridOrigin.size * 0.86, gridOrigin.size * 0.34, gridOrigin.size * 0.16, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      if (this.sprites) {
        const dir = agent.facing === 'east' ? 'right'
          : agent.facing === 'west' ? 'left'
            : agent.facing === 'north' ? 'up' : 'down';
        this.sprites.draw(ctx, agent, px, py, gridOrigin.size, {
          direction: dir,
          moving,
          time: performance.now(),
        });
      }
      ctx.save();
      ctx.font = `600 ${Math.max(9, Math.round(10 * Math.min(1.4, gridOrigin.size / 32)))}px "PingFang SC", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const label = agent.name;
      const textWidth = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(7, 15, 10, 0.7)';
      ctx.fillRect(px + gridOrigin.size / 2 - textWidth / 2 - 4, py - 14, textWidth + 8, 13);
      ctx.fillStyle = agent.name === this.selectedAgent ? '#d6ffdf' : 'rgba(240,250,242,0.8)';
      ctx.fillText(label, px + gridOrigin.size / 2, py - 3);
      ctx.restore();
    }
  }

  updatePerception() {
    if (!this.runtime || !this.selectedAgent) return;
    try {
      this.perception = this.runtime.perceive(this.selectedAgent, { radius: this.radius });
    } catch (err) {
      this.setStatus(`感知计算失败：${err.message}`);
      return;
    }
    const agent = this.runtime.agent(this.selectedAgent);
    this.radius = this.perception.radius;
    if (this.dom.hud) {
      const area = this.perception.origin.area_path.join(' · ');
      const moveText = agent.moveState
        ? ` · 移动中 → (${agent.moveState.targetX}, ${agent.moveState.targetY})`
        : '';
      this.dom.hud.innerHTML = `
        <div class="preview-hud-name">${escapeHtml(agent.name)}</div>
        <div class="preview-hud-meta">(${agent.coord[0]}, ${agent.coord[1]}) · ${escapeHtml(area)} · 朝向 ${escapeHtml(agent.facing)}${moveText}</div>
        <div class="preview-hud-currently">${escapeHtml(agent.currently || '')}</div>`;
    }
    if (this.dom.stats) {
      const stats = this.perception.stats || {};
      this.dom.stats.innerHTML = [
        ['可见格', `${stats.visible_cells || 0}/${stats.cells_total || 0}`],
        ['被遮挡', String(stats.occluded_cells || 0)],
        ['可见 tile', String(stats.visible_tiles || 0)],
        ['可定位', String(stats.landmarks || 0)],
        ['半径', String(this.perception.radius)],
      ].map(([label, value]) => `<span class="preview-stat"><b>${escapeHtml(label)}</b>${escapeHtml(value)}</span>`).join('');
    }
    if (this.dom.text) this.dom.text.textContent = this.perception.text;
    if (this.dom.visible) {
      const unique = [];
      const seen = new Set();
      for (const tile of this.perception.visible_tiles) {
        const key = `${tile.tile_id}:${tile.area}`;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(tile);
      }
      this.dom.visible.innerHTML = unique.slice(0, 24).map((tile) => `
        <li><span class="preview-pill">P${escapeHtml(tile.plv)}</span>
        <span>${escapeHtml(tile.name)}</span>
        <em>${escapeHtml(tile.rel_dir)} ${tile.dist}格 · ${escapeHtml(tile.layer)}</em></li>`).join('') || '<li class="preview-empty">视野内没有可见 tile</li>';
    }
    if (this.dom.filtered) {
      this.dom.filtered.innerHTML = this.perception.debug_filtered.slice(0, 24).map((tile) => `
        <li><span class="preview-pill is-filtered">×</span>
        <span>${escapeHtml(tile.name || tile.tile_id)}</span>
        <em>${escapeHtml(tile.reason)} · (${tile.pos.x}, ${tile.pos.y})</em></li>`).join('') || '<li class="preview-empty">没有被过滤的 tile</li>';
    }
    if (this.dom.status) this.dom.status.textContent = `${timestamp()} · 感知已更新`;
  }

  renderMenu() {
    if (!this.runtime || !this.selectedAgent) return;
    this.menu = this.runtime.menuFor(this.selectedAgent);
    if (this.dom.menu) {
      if (this.menu.length === 0) {
        this.dom.menu.innerHTML = '<div class="preview-menu-empty">附近没有可交互内容，走近带有交互触发器的物体再试。</div>';
      } else {
        this.dom.menu.innerHTML = `
          <div class="preview-menu-title">可交互内容 <span>${this.menu.length}</span></div>
          ${this.menu.map((item) => `
            <div class="preview-menu-group">
              <div class="preview-menu-head">
                <strong>${escapeHtml(item.label)}</strong>
                <em>${item.isHere ? '脚下' : `${item.distance} 格`} · (${item.pos.x}, ${item.pos.y})</em>
              </div>
              ${item.desc ? `<p>${escapeHtml(item.desc)}</p>` : ''}
              <div class="preview-menu-actions">
                ${item.actions.map((action) => `
                  <button type="button" data-trigger="${escapeHtml(item.triggerKey)}" data-tile="${escapeHtml(item.tile.id)}" data-action="${escapeHtml(action.action)}">
                    ${escapeHtml(action.label || action.action)}
                  </button>`).join('')}
              </div>
            </div>`).join('')}`;
        for (const button of this.dom.menu.querySelectorAll('button[data-trigger]')) {
          button.addEventListener('click', () => {
            const item = this.menu.find((entry) =>
              entry.triggerKey === button.dataset.trigger && entry.tile.id === button.dataset.tile);
            if (item) this.invoke(item, button.dataset.action);
          });
        }
      }
    }
    this.renderLog();
    this.draw();
  }

  async invoke(item, action) {
    if (!this.runtime) return;
    const actionMeta = (item.actions || []).find((entry) => entry.action === action) || {};
    this.setStatus(`执行 ${item.label} / ${actionMeta.label || action} …`);
    try {
      const outcome = await this.runtime.invoke(item, action, this.selectedAgent);
      this.lastResult = {
        item,
        action,
        label: actionMeta.label || action,
        result: outcome.result,
        changed: outcome.changed,
        events: outcome.events,
        at: timestamp(),
      };
      const feedback = [...outcome.events].reverse().find((event) => event.name === 'feedback' && event.payload && event.payload.text);
      const text = (outcome.result && outcome.result.text) || (feedback && feedback.payload.text) || '交互已执行';
      this.showToast(text, 'feedback');
      this.logs.unshift(this.lastResult);
      this.logs = this.logs.slice(0, 30);
      this.renderLog();
      this.updatePerception();
      this.renderMenu();
    } catch (err) {
      this.showToast(`交互失败：${err.message}`, 'error');
      this.logs.unshift({ error: err.message, at: timestamp(), item, action });
      this.renderLog();
    }
  }

  renderLog() {
    if (!this.dom.log) return;
    if (this.logs.length === 0) {
      this.dom.log.innerHTML = '<p class="preview-empty">选择交互项后，这里会显示返回值、状态变化和反馈文本。</p>';
      return;
    }
    this.dom.log.innerHTML = this.logs.slice(0, 8).map((entry) => {
      if (entry.error) {
        return `<article class="preview-log-item is-error"><header><strong>执行失败</strong><em>${escapeHtml(entry.at)}</em></header><p>${escapeHtml(entry.error)}</p></article>`;
      }
      const events = (entry.events || []).slice(-4);
      return `<article class="preview-log-item">
        <header><strong>${escapeHtml(entry.item.label)} · ${escapeHtml(entry.label)}</strong><em>${escapeHtml(entry.at)}</em></header>
        <p>${escapeHtml(entry.result && entry.result.text ? entry.result.text : JSON.stringify(entry.result || {}))}</p>
        ${entry.changed ? '<span class="preview-log-badge">状态已改变</span>' : ''}
        ${events.map((event) => `<p class="preview-log-event"><b>${escapeHtml(event.name)}</b> ${escapeHtml(event.payload && event.payload.text ? event.payload.text : JSON.stringify(event.payload || {}))}</p>`).join('')}
      </article>`;
    }).join('');
  }

  showToast(text, kind = 'info') {
    const message = String(text || '').trim();
    if (!message) return;
    this.onToast(message, kind);
    if (!this.dom.toast) return;
    this.dom.toast.textContent = message;
    this.dom.toast.className = `preview-toast is-visible is-${kind}`;
    window.clearTimeout(this._toastTimer);
    this._toastTimer = window.setTimeout(() => {
      this.dom.toast.classList.remove('is-visible');
    }, 2400);
  }

  setStatus(text) {
    if (this.dom.status) this.dom.status.textContent = `${timestamp()} · ${text}`;
  }
}
