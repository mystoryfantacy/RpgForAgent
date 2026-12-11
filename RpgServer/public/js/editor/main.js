import { EditorCanvas } from './canvas.js';
import {
  renderPanels,
  renderInspector,
} from './panels.js';
import { PreviewRuntime } from '../preview/preview-runtime.js';
import {
  $,
  $$,
  toast,
  showModal,
  closeModal,
  modalButton,
  confirmDialog,
  promptDialog,
  listModal,
  setStatusMessage,
  setStageHint,
  escapeHtml,
  clamp,
} from './ui.js';

const { SceneDocument } = window.SceneModel;

const TOOL_HINTS = {
  select: '点击格子查看语义栈；点击物理形状可选中。中键/右键/Alt 拖拽平移，滚轮缩放。',
  'visual-pen': '在选中的视觉图层上绘制当前图集 tile。按住拖动连续绘制。',
  'visual-rect': '从起点拖到终点，用当前 tile 填充矩形区域。',
  'visual-fill': '点击一个区域，用当前 tile 做四方向油漆桶填充。',
  'visual-erase': '在选中的视觉图层上擦除 tile。',
  'semantic-pen': '先在左侧“图层 → 语义画笔”里选择要填充的 tile，再点击格子放置。碰撞 tile 会按碰撞层规则拒绝重叠。',
  'semantic-move': '从一个格子拖到另一个格子，移动当前语义图层栈顶的 tile；碰撞 tile 会检查目标格碰撞关系。',
  'semantic-rect': '先在左侧“语义画笔”里选择 tile，再拖拽矩形铺满；每个格子都做碰撞检查。',
  'physics-rect': '在当前物理层拖出一个矩形碰撞区。',
  'physics-polygon': '单击添加顶点，双击/右键/Enter 完成多边形。Esc 取消。',
  'physics-circle': '从圆心拖出半径，创建圆形碰撞区。',
  'physics-select': '点击物理形状选中，拖动移动；Delete 删除。',
  probe: '点击格子放置感知探针，然后在右侧/感知面板查看感知结果。',
};

const TOOL_KEYS = {
  v: 'select',
  b: 'visual-pen',
  r: 'visual-rect',
  g: 'visual-fill',
  e: 'visual-erase',
  t: 'semantic-pen',
  m: 'semantic-move',
  1: 'physics-rect',
  2: 'physics-polygon',
  3: 'physics-circle',
  4: 'physics-select',
  p: 'probe',
};

function sameSnapshot(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class EditorApp {
  constructor() {
    this.project = null;
    this.doc = null;
    this.readOnly = false;
    this.mode = 'edit';
    this.tool = 'select';
    this.activePanel = 'layers';
    this.overlays = {
      visual: true,
      semantic: true,
      physics: true,
      collision: false,
      grid: true,
      labels: false,
      perception: false,
    };
    this.semanticLayerId = null;
    this.visualLayerId = null;
    this.physicsLayerId = null;
    this.tilesetName = null;
    this.tilesetDraft = null;
    this.brushGid = 0;
    this.brushTileId = null;
    this.selectedCell = null;
    this.selectedShapeId = null;
    this.selectedObjectId = null;
    this.selectedTileId = null;
    this.selectedSpaceId = null;
    this.probe = {
      x: 0,
      y: 0,
      facing: 'south',
      radius: 7,
      visible: true,
      result: null,
    };
    this.history = [];
    this.future = [];
    this.gestureSnapshot = null;
    this.gestureLabel = '';
    this.dirty = false;
    this.saving = false;
    this.validating = false;
    this.scriptTestSnapshot = null;
    this.previewRuntime = null;
    this.atlasView = null;
    const params = new URLSearchParams(window.location.search);
    this.editorToken = params.get('token') || '';
    this.bindDom();
    this.canvas = new EditorCanvas(this);
  }

  // ---------------------------------------------------------------------
  // 启动与项目载入
  // ---------------------------------------------------------------------

  editorHeaders(extra = {}) {
    const headers = { ...extra };
    if (this.editorToken) headers['X-Editor-Token'] = this.editorToken;
    return headers;
  }

  async init() {
    try {
      const params = new URLSearchParams(window.location.search);
      const listResponse = await fetch('/api/editor/scenes', { cache: 'no-store', headers: this.editorHeaders() });
      if (!listResponse.ok) throw new Error(`场景列表 HTTP ${listResponse.status}`);
      const list = await listResponse.json();
      this.sceneList = list.scenes || [];
      const sceneId = params.get('scene') || list.defaultScene || (this.sceneList[0] && this.sceneList[0].id);
      if (!sceneId) throw new Error('没有可编辑的场景');
      this.renderSceneSelect(sceneId);
      await this.loadScene(sceneId);
    } catch (err) {
      console.error(err);
      this.showLoadingError(err && err.stack ? err.stack : err.message);
    }
  }

  renderSceneSelect(selectedId) {
    const select = $('#scene-select');
    if (!select) return;
    select.replaceChildren();
    for (const scene of this.sceneList || []) {
      const option = document.createElement('option');
      option.value = scene.id;
      option.textContent = `${scene.name}${scene.status === 'published' ? ' · 已发布' : ' · 草稿'}`;
      option.selected = scene.id === selectedId;
      select.append(option);
    }
    select.onchange = () => {
      const id = select.value;
      if (!id || id === (this.doc && this.doc.config.id)) return;
      if (this.dirty && !window.confirm('当前修改尚未保存，切换场景会丢失修改。继续？')) {
        select.value = this.doc.config.id;
        return;
      }
      window.location.href = `/editor?scene=${encodeURIComponent(id)}${this.editorToken ? `&token=${encodeURIComponent(this.editorToken)}` : ''}`;
    };
  }

  async loadScene(sceneId) {
    const response = await fetch(`/api/editor/scene?scene=${encodeURIComponent(sceneId)}`, {
      cache: 'no-store',
      headers: this.editorHeaders(),
    });
    if (!response.ok) {
      let detail = '';
      try {
        const body = await response.json();
        detail = body.error || '';
      } catch {
        // ignore
      }
      throw new Error(detail || `场景载入 HTTP ${response.status}`);
    }
    const project = await response.json();
    this.project = project;
    this.doc = new SceneDocument(project);
    this.readOnly = !(project.capabilities && project.capabilities.canEdit);
    this.sceneList = project.sceneList || this.sceneList;
    this.history = [];
    this.future = [];
    this.dirty = false;
    this.selectedShapeId = null;
    this.selectedSpaceId = Object.keys(this.doc.scene.space)[0] || null;
    this.selectedObjectId = Object.keys(this.doc.scene.objects)[0] || null;

    const firstSemantic = this.doc.topDownSemanticLayers()[0];
    this.semanticLayerId = firstSemantic ? firstSemantic.id : null;
    this.physicsLayerId = this.doc.physics.default_layer;

    const firstVisual = this.pickInitialVisualLayer();
    this.visualLayerId = firstVisual ? firstVisual.id : (this.doc.visualLayers[0] && this.doc.visualLayers[0].id);
    const initialBrush = this.pickInitialBrush();
    this.brushGid = initialBrush.gid;
    this.tilesetName = initialBrush.tilesetName;

    const agent = this.doc.agents[0];
    const startX = agent && Array.isArray(agent.coord) ? clamp(Number(agent.coord[0]) || 0, 0, this.doc.width - 1) : Math.floor(this.doc.width / 2);
    const startY = agent && Array.isArray(agent.coord) ? clamp(Number(agent.coord[1]) || 0, 0, this.doc.height - 1) : Math.floor(this.doc.height / 2);
    this.selectedCell = { x: startX, y: startY };
    const cellStack = this.doc.getCellStackTopDown(startX, startY);
    // 默认语义画笔优先选一个非 mark 的 tile，避免一进来就选中“客厅”这类定位标记。
    const nonMark = cellStack.find((item) => {
      const tile = this.doc.getTile(item.tileId);
      return !(tile && Array.isArray(tile.affordances) && tile.affordances.includes('mark'));
    });
    this.brushTileId = (nonMark && nonMark.tileId) || (cellStack[0] && cellStack[0].tileId) || Object.keys(this.doc.scene.tiles)[0] || null;
    this.selectedTileId = this.brushTileId;
    this.probe = {
      x: startX,
      y: startY,
      facing: (agent && agent.facing) || 'south',
      radius: Number(this.doc.config.perception.radius) || 7,
      visible: true,
      result: null,
    };

    await this.canvas.setProject(project);
    this.canvas.fit();
    this.updateReadOnlyUi();
    this.renderAll();
    this.renderSceneSelect(sceneId);
    this.setDirty(false);
    this.updateStatus();
    this.markStatus(`已载入 ${this.doc.config.name}`, 'ok');
    const loading = $('#editor-loading');
    if (loading) loading.classList.add('is-hidden');
    if (!this.doc.agents.length) {
      toast('这个场景还没有角色，预览模式只能查看地图与感知探针。', 'info', 3200);
    }
  }

  pickInitialVisualLayer() {
    const layers = this.doc.topDownVisualLayers();
    return layers.find((layer) => layer.data.some(Boolean)) || layers[0] || null;
  }

  pickInitialBrush() {
    const layers = this.doc.topDownVisualLayers();
    for (const layer of layers) {
      const index = layer.data.findIndex(Boolean);
      if (index >= 0) {
        const gid = layer.data[index];
        const info = this.doc.tileInfo(gid);
        return { gid, tilesetName: info ? info.tileset.name : (this.doc.tilesets()[0] && this.doc.tilesets()[0].name) };
      }
    }
    return { gid: 0, tilesetName: this.doc.tilesets()[0] && this.doc.tilesets()[0].name };
  }

  showLoadingError(message) {
    const loading = $('#editor-loading');
    if (loading) {
      loading.innerHTML = `<div class="panel-empty" style="max-width:420px">场景载入失败：${escapeHtml(message)}<br><br>请确认服务已启动，或返回 <a href="/" style="color:var(--ed-accent)">玩家页面</a>。</div>`;
    }
    setStatusMessage(`载入失败：${message}`, 'error');
  }

  // ---------------------------------------------------------------------
  // DOM 绑定
  // ---------------------------------------------------------------------

  bindDom() {
    for (const tab of $$('[data-mode]')) {
      tab.addEventListener('click', () => this.setMode(tab.dataset.mode));
    }
    const sceneCreate = $('#scene-create');
    if (sceneCreate) sceneCreate.addEventListener('click', () => this.createSceneDialog());
    $('#save').addEventListener('click', () => this.save());
    $('#validate').addEventListener('click', () => this.validateRemote());
    $('#publish').addEventListener('click', () => this.togglePublish());
    $('#download').addEventListener('click', () => this.downloadBundle());
    $('#undo').addEventListener('click', () => this.undo());
    $('#redo').addEventListener('click', () => this.redo());
    for (const button of $$('[data-tool]')) {
      button.addEventListener('click', () => this.setTool(button.dataset.tool));
    }
    for (const tab of $$('[data-panel]')) {
      tab.addEventListener('click', () => this.setPanel(tab.dataset.panel));
    }
    for (const chip of $$('[data-overlay]')) {
      chip.addEventListener('click', () => this.toggleOverlay(chip.dataset.overlay));
    }
    $('#stage-toolbar').addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]');
      if (!action) return;
      if (action.dataset.action === 'zoom-in') this.zoomBy(1.2);
      else if (action.dataset.action === 'zoom-out') this.zoomBy(1 / 1.2);
      else if (action.dataset.action === 'fit') this.canvas.fit();
    });

    // 所有面板/检查器里的按钮动作统一委托。
    document.addEventListener('click', (event) => {
      const trigger = event.target.closest('[data-action]');
      if (!trigger || !this.doc) return;
      const action = trigger.dataset.action;
      if (['zoom-in', 'zoom-out', 'fit'].includes(action)) return;
      event.preventDefault();
      this.handleAction(action, trigger.dataset, trigger, event);
    });

    document.addEventListener('change', (event) => {
      const input = event.target;
      if (!input || !input.dataset || !input.dataset.scope) return;
      this.handleFieldChange(input, event);
    });

    document.addEventListener('input', (event) => {
      const input = event.target;
      if (!input || input.id !== 'script-text') return;
      if (!this.doc) return;
      if (this.scriptTestSnapshot === null) this.scriptTestSnapshot = this.doc.snapshot();
      this.doc.setScript(input.value);
      this.markDirty('脚本已修改');
    });
    document.addEventListener('blur', (event) => {
      if (event.target && event.target.id === 'script-text' && this.scriptTestSnapshot) {
        const before = this.scriptTestSnapshot;
        this.scriptTestSnapshot = null;
        if (!sameSnapshot(before.project, this.doc.snapshot().project)) {
          this.pushHistory('编辑交互脚本', before);
        }
      }
    }, true);

    const modal = $('#editor-modal');
    if (modal) {
      modal.addEventListener('click', (event) => {
        if (event.target === modal || event.target.closest('[data-modal-close]')) {
          const onClose = modal._onClose;
          closeModal();
          if (typeof onClose === 'function') onClose();
        }
      });
    }

    window.addEventListener('keydown', (event) => {
      const tag = (event.target && event.target.tagName) || '';
      const editing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        this.save();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        if (editing) return;
        event.preventDefault();
        if (event.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if (editing || this.mode !== 'edit') return;
      if (!event.ctrlKey && !event.metaKey && !event.altKey && TOOL_KEYS[event.key]) {
        event.preventDefault();
        this.setTool(TOOL_KEYS[event.key]);
      }
    });

    window.addEventListener('beforeunload', (event) => {
      if (!this.dirty) return;
      event.preventDefault();
      event.returnValue = '';
    });
  }

  // ---------------------------------------------------------------------
  // 基础状态与渲染
  // ---------------------------------------------------------------------

  setTool(tool) {
    if (!TOOL_HINTS[tool]) return;
    this.tool = tool;
    for (const button of $$('[data-tool]')) {
      button.classList.toggle('is-active', button.dataset.tool === tool);
    }
    setStageHint(TOOL_HINTS[tool], 3600);
    this.updateStatus();
    this.canvas.draw();
  }

  setPanel(panel) {
    this.activePanel = panel;
    for (const tab of $$('[data-panel]')) {
      tab.classList.toggle('is-active', tab.dataset.panel === panel);
    }
    for (const view of $$('[data-panel-view]')) {
      view.classList.toggle('is-active', view.dataset.panelView === panel);
    }
    this.renderAll();
  }

  toggleOverlay(key) {
    this.overlays[key] = !this.overlays[key];
    for (const chip of $$(`[data-overlay="${key}"]`)) {
      chip.classList.toggle('is-active', this.overlays[key]);
    }
    if (key === 'perception' && this.overlays.perception && !this.probe.result) {
      this.computeProbe();
    }
    this.canvas.draw();
  }

  selectCell(x, y) {
    if (!this.doc || !this.doc.inBounds(x, y)) return;
    this.selectedCell = { x, y };
    this.updateStatus();
    this.renderInspector();
    this.canvas.draw();
  }

  selectShape(shapeId) {
    this.selectedShapeId = shapeId || null;
    this.renderInspector();
    this.canvas.draw();
  }

  selectSemanticLayer(layerId) {
    this.semanticLayerId = layerId;
    this.renderLayersAndInspector();
  }

  selectVisualLayer(layerId) {
    this.visualLayerId = layerId;
    this.renderLayersAndInspector();
  }

  selectPhysicsLayer(layerId) {
    this.physicsLayerId = layerId;
    this.renderLayersAndInspector();
  }

  renderAll() {
    renderPanels(this);
    renderInspector(this);
    this.updateStatus();
    this.canvas.draw();
  }

  renderLayersAndInspector() {
    renderPanels(this);
    renderInspector(this);
    this.updateStatus();
    this.canvas.draw();
  }

  renderInspector() {
    renderInspector(this);
  }

  updateStatus() {
    if (!this.doc) return;
    const doc = this.doc;
    const sceneNode = $('#status-scene');
    if (sceneNode) {
      sceneNode.textContent = `${doc.config.name} · ${doc.config.id} · ${doc.width}×${doc.height}`;
    }
    const coord = $('#status-coord');
    if (coord) coord.textContent = this.selectedCell ? `格 (${this.selectedCell.x}, ${this.selectedCell.y})` : '格 —';
    const layer = $('#status-layer');
    if (layer) {
      const semantic = doc.getSemanticLayer(this.semanticLayerId);
      const visual = doc.getVisualLayer(this.visualLayerId);
      layer.textContent = `${visual ? `视觉:${visual.name}` : ''}${visual && semantic ? ' · ' : ''}${semantic ? `语义:${semantic.name}` : ''}` || '图层 —';
    }
    const brush = $('#status-brush');
    if (brush) {
      const semanticBrush = this.brushTileId ? `语义:${doc.tileName(this.brushTileId)}` : '语义:—';
      const visualBrush = this.brushGid ? `视觉:gid ${this.brushGid}` : '';
      brush.textContent = `${semanticBrush}${visualBrush ? ` · ${visualBrush}` : ''}`;
    }
    const stageBrush = $('#stage-brush');
    if (stageBrush) {
      stageBrush.textContent = this.brushTileId ? `语义画笔：${doc.tileName(this.brushTileId)}` : '语义画笔：—';
    }
    const counts = $('#status-counts');
    if (counts) {
      counts.textContent = `${doc.semanticLayers.length} 语义层 · ${doc.visualLayers.length} 视觉层 · ${doc.physics.shapes.length} 形状 · ${Object.keys(doc.scene.tiles).length} tile`;
    }
    this.updateZoomLabel();
  }

  updateZoomLabel() {
    const node = $('#zoom-label');
    if (node && this.canvas) node.textContent = `${Math.round(this.canvas.view.scale * 100)}%`;
  }

  zoomBy(factor) {
    if (!this.canvas) return;
    this.canvas.view.scale = clamp(this.canvas.view.scale * factor, 0.25, 8);
    this.updateZoomLabel();
    this.canvas.draw();
  }

  markStatus(text, kind = '') {
    setStatusMessage(text, kind);
  }

  markDirty(message = '已修改') {
    this.dirty = true;
    this.setDirty(true);
    if (message) this.markStatus(message);
  }

  setDirty(value) {
    this.dirty = Boolean(value);
    const node = $('#save-state');
    if (!node) return;
    if (this.readOnly) {
      node.textContent = '只读';
      node.className = 'editor-save-state';
    } else if (this.dirty) {
      node.textContent = '未保存';
      node.className = 'editor-save-state is-dirty';
    } else {
      node.textContent = '已保存';
      node.className = 'editor-save-state is-saved';
    }
  }

  updateReadOnlyUi() {
    const save = $('#save');
    const publish = $('#publish');
    if (save) save.disabled = this.readOnly;
    if (publish) publish.disabled = false;
    const badge = $('#scene-status');
    if (badge) {
      const published = this.doc && this.doc.config.published;
      badge.textContent = published ? '已发布' : '草稿';
      badge.className = `editor-status-badge${published ? ' is-published' : ''}${this.readOnly ? ' is-readonly' : ''}`;
    }
    if (this.readOnly) {
      this.markStatus('已发布场景为只读；通过 EDITOR_TOKEN 启动服务后可解锁编辑。', 'error');
    } else if (this.doc && this.doc.config.published) {
      this.markStatus('已发布场景：当前令牌允许继续编辑，修改后需重新保存并发布。');
    }
  }

  // ---------------------------------------------------------------------
  // 撤销 / 重做
  // ---------------------------------------------------------------------

  pushHistory(label, snapshot) {
    if (!this.doc) return;
    const before = snapshot || this.doc.snapshot();
    const current = this.doc.snapshot();
    if (sameSnapshot(before.project, current.project)) return;
    this.history.push({ label, snapshot: before, at: Date.now() });
    if (this.history.length > 80) this.history.shift();
    this.future = [];
    this.markDirty(label);
  }

  undo() {
    if (!this.doc || this.history.length === 0) {
      toast('没有可撤销的操作');
      return;
    }
    if (this.readOnly) {
      toast('只读场景不能撤销编辑', 'error');
      return;
    }
    const entry = this.history.pop();
    this.future.push({ label: entry.label, snapshot: this.doc.snapshot(), at: Date.now() });
    this.doc.restore(entry.snapshot);
    this.syncSelections();
    this.renderAll();
    this.markDirty(`已撤销：${entry.label}`);
    this.viewPreviewDirty();
  }

  redo() {
    if (!this.doc || this.future.length === 0) {
      toast('没有可重做的操作');
      return;
    }
    if (this.readOnly) {
      toast('只读场景不能重做编辑', 'error');
      return;
    }
    const entry = this.future.pop();
    this.history.push({ label: entry.label, snapshot: this.doc.snapshot(), at: Date.now() });
    this.doc.restore(entry.snapshot);
    this.syncSelections();
    this.renderAll();
    this.markDirty(`已重做：${entry.label}`);
  }

  syncSelections() {
    const doc = this.doc;
    if (!doc.getSemanticLayer(this.semanticLayerId)) {
      const layer = doc.topDownSemanticLayers()[0];
      this.semanticLayerId = layer ? layer.id : null;
    }
    if (!doc.getVisualLayer(this.visualLayerId)) {
      const layer = doc.topDownVisualLayers()[0];
      this.visualLayerId = layer ? layer.id : null;
    }
    if (!doc.getPhysicsLayer(this.physicsLayerId)) {
      this.physicsLayerId = doc.physics.default_layer;
    }
    if (!doc.getTile(this.brushTileId)) {
      this.brushTileId = Object.keys(doc.scene.tiles)[0] || null;
    }
    if (this.selectedCell && !doc.inBounds(this.selectedCell.x, this.selectedCell.y)) {
      this.selectedCell = { x: 0, y: 0 };
    }
    if (this.selectedShapeId && !doc.physics.shapes.some((shape) => shape.id === this.selectedShapeId)) {
      this.selectedShapeId = null;
    }
    if (!this.doc.getObject(this.selectedObjectId)) {
      this.selectedObjectId = Object.keys(doc.scene.objects)[0] || null;
    }
    if (!this.doc.getTile(this.selectedTileId)) {
      this.selectedTileId = Object.keys(doc.scene.tiles)[0] || null;
    }
    if (!this.doc.scene.space[this.selectedSpaceId]) {
      this.selectedSpaceId = Object.keys(doc.scene.space)[0] || null;
    }
  }

  viewPreviewDirty() {
    // 预览页不需要即时刷新；切换过去时会重新构建项目。
  }

  // ---------------------------------------------------------------------
  // 变更入口
  // ---------------------------------------------------------------------

  mutate(label, fn, options = {}) {
    if (!this.doc) return false;
    if (this.readOnly) {
      toast('只读场景不能修改', 'error');
      return false;
    }
    const before = this.doc.snapshot();
    let result;
    try {
      result = fn();
    } catch (err) {
      toast(err.message, 'error', 3000);
      return false;
    }
    if (result === false) return false;
    if (sameSnapshot(before.project, this.doc.snapshot().project)) {
      if (options.refresh !== false) this.renderAll();
      return result;
    }
    this.pushHistory(label, before);
    if (options.refresh !== false) this.renderAll();
    return result;
  }

  beginGesture(label) {
    if (this.readOnly) {
      toast('只读场景不能修改', 'error');
      return false;
    }
    this.gestureSnapshot = this.doc.snapshot();
    this.gestureLabel = label;
    return true;
  }

  endGesture() {
    if (!this.gestureSnapshot) return;
    const before = this.gestureSnapshot;
    this.gestureSnapshot = null;
    if (!sameSnapshot(before.project, this.doc.snapshot().project)) {
      this.pushHistory(this.gestureLabel || '编辑', before);
      this.renderAll();
    }
  }

  // ---------------------------------------------------------------------
  // 工具动作：视觉 / 语义 / 物理
  // ---------------------------------------------------------------------

  paintVisualAt(x, y, gid) {
    if (this.readOnly || !this.doc) return;
    const layer = this.doc.getVisualLayer(this.visualLayerId);
    if (!layer) {
      toast('请先选择视觉图层', 'error');
      return;
    }
    this.doc.setVisualTile(this.visualLayerId, x, y, gid);
    this.markDirty('绘制视觉 tile');
    this.canvas.draw();
  }

  fillVisualAt(x, y) {
    if (this.readOnly) return;
    this.beginGesture('油漆桶填充');
    const changed = this.doc.floodFillVisual(this.visualLayerId, x, y, this.brushGid);
    if (!changed) setStageHint('目标区域已经是当前 tile，未发生变化。');
    this.endGesture();
    this.markDirty(`填充 ${changed} 格`);
  }

  fillVisualRect(x0, y0, x1, y1) {
    if (this.readOnly) return;
    this.beginGesture('视觉矩形填充');
    const changed = this.doc.fillVisualRect(this.visualLayerId, x0, y0, x1, y1, this.brushGid);
    this.endGesture();
    this.markDirty(`填充 ${changed} 格`);
  }

  paintSemanticAt(x, y) {
    if (this.readOnly) return;
    if (!this.brushTileId) {
      toast('请先在“物体”面板选择一个 tile 作为语义画笔', 'error');
      return;
    }
    if (!this.semanticLayerId) {
      toast('请先选择语义图层', 'error');
      return;
    }
    const result = this.doc.paintSemanticTile(x, y, this.brushTileId, this.semanticLayerId, { position: 'top' });
    if (!result.ok) {
      const reason = result.reasons && result.reasons[0] ? result.reasons[0].message : result.error;
      setStageHint(`(${x}, ${y}) 放置失败：${reason}`, 2800);
      toast(`放置失败：${reason}`, 'error', 2400);
      return;
    }
    this.markDirty(`放置 ${this.doc.tileName(this.brushTileId)} @ (${x}, ${y})`);
    this.renderInspector();
    this.canvas.draw();
  }

  moveSemanticTile(from, to) {
    if (this.readOnly) return;
    if (!from || !to) return;
    const result = this.doc.moveSemanticTile(from, to);
    if (result && result.ok === false) {
      const reason = result.reasons && result.reasons[0] ? result.reasons[0].message : '目标格存在碰撞冲突';
      toast(`移动失败：${reason}`, 'error', 3000);
      return;
    }
    if (!result) {
      toast('移动失败：没有可移动的 tile', 'error');
      return;
    }
    this.markDirty(`移动 tile 到 (${to.x}, ${to.y})`);
    this.renderAll();
  }

  fillSemanticRect(x0, y0, x1, y1) {
    if (this.readOnly) return;
    if (!this.brushTileId) {
      toast('请先选择语义画笔 tile', 'error');
      return;
    }
    this.beginGesture('语义矩形填充');
    const result = this.doc.paintSemanticRect(this.semanticLayerId, x0, y0, x1, y1, [this.brushTileId]);
    this.endGesture();
    if (!result.ok) {
      toast(`有 ${result.collisions.length} 格因碰撞冲突被跳过`, 'error', 2800);
    } else {
      toast(`已填充 ${result.cells} 格`, 'ok', 1600);
    }
    this.renderAll();
  }

  createRectShape(start, end) {
    if (this.readOnly) return;
    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    const w = Math.abs(end.x - start.x);
    const h = Math.abs(end.y - start.y);
    if (w < 0.05 || h < 0.05) {
      toast('矩形太小，请拖出至少 0.1 格', 'error');
      return;
    }
    const shape = {
      layer: this.physicsLayerId,
      type: 'rect',
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      w: Math.round(w * 100) / 100,
      h: Math.round(h * 100) / 100,
      name: '',
      enabled: true,
    };
    const collision = this.doc.wouldShapeCollide(shape);
    if (collision.blocked) {
      toast(`无法创建：${collision.reasons[0].message}`, 'error', 3200);
      return;
    }
    const created = this.mutate('创建物理矩形', () => this.doc.addShape(shape));
    if (created) {
      this.selectShape(created.id);
      this.renderAll();
    }
  }

  createPolygonShape(points) {
    if (this.readOnly) return;
    const shape = {
      layer: this.physicsLayerId,
      type: 'polygon',
      points: points.map((point) => [Math.round(point[0] * 100) / 100, Math.round(point[1] * 100) / 100]),
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      radius: 0,
      name: '',
      enabled: true,
    };
    const collision = this.doc.wouldShapeCollide(shape);
    if (collision.blocked) {
      toast(`无法创建：${collision.reasons[0].message}`, 'error', 3200);
      return;
    }
    const created = this.mutate('创建物理多边形', () => this.doc.addShape(shape));
    if (created) {
      this.selectShape(created.id);
      this.renderAll();
    }
  }

  createCircleShape(center, radius) {
    if (this.readOnly) return;
    if (radius < 0.1) {
      toast('圆形半径太小', 'error');
      return;
    }
    const shape = {
      layer: this.physicsLayerId,
      type: 'circle',
      x: Math.round(center.x * 100) / 100,
      y: Math.round(center.y * 100) / 100,
      radius: Math.round(radius * 100) / 100,
      x: Math.round(center.x * 100) / 100,
      y: Math.round(center.y * 100) / 100,
      name: '',
      enabled: true,
    };
    const collision = this.doc.wouldShapeCollide(shape);
    if (collision.blocked) {
      toast(`无法创建：${collision.reasons[0].message}`, 'error', 3200);
      return;
    }
    const created = this.mutate('创建物理圆形', () => this.doc.addShape(shape));
    if (created) {
      this.selectShape(created.id);
      this.renderAll();
    }
  }

  finishMoveShape(drag) {
    if (this.readOnly || !drag) return;
    const shape = this.doc.physics.shapes.find((item) => item.id === drag.shapeId);
    if (!shape) return;
    let dx = drag.current.x - drag.startX;
    let dy = drag.current.y - drag.startY;
    if (!drag.freeform) {
      dx = Math.round(dx);
      dy = Math.round(dy);
    }
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return;
    const candidate = { ...shape };
    if (shape.type === 'polygon') {
      candidate.points = shape.points.map((point) => [point[0] + dx, point[1] + dy]);
    } else {
      candidate.x = shape.x + dx;
      candidate.y = shape.y + dy;
    }
    const collision = this.doc.wouldShapeCollide(candidate, { ignoreShapeId: shape.id });
    if (collision.blocked) {
      toast(`移动失败：${collision.reasons[0].message}`, 'error', 3200);
      this.renderAll();
      return;
    }
    this.mutate('移动物理形状', () => {
      if (shape.type === 'polygon') {
        this.doc.updateShape(shape.id, { points: candidate.points });
      } else {
        this.doc.updateShape(shape.id, { x: candidate.x, y: candidate.y });
      }
    });
  }

  deleteSelectedShape() {
    if (!this.selectedShapeId) return;
    this.handleAction('delete-shape', { id: this.selectedShapeId });
  }

  setProbe(x, y) {
    if (!this.doc || !this.doc.inBounds(x, y)) return;
    this.probe.x = x;
    this.probe.y = y;
    this.probe.visible = true;
    this.overlays.perception = true;
    const chip = $('[data-overlay="perception"]');
    if (chip) chip.classList.add('is-active');
    this.computeProbe();
    this.selectCell(x, y);
    if (this.activePanel === 'perception') this.renderAll();
  }

  computeProbe() {
    if (!this.doc) return null;
    try {
      const world = SceneAPI.hydrateScene(this.doc.toSceneJson(), this.doc.schema);
      const engine = new PerceptionAPI.PerceptionEngine(
        world,
        this.project.perceptionConfig || {},
        { radius: this.probe.radius },
      );
      this.probe.result = engine.perceive(
        { x: this.probe.x, y: this.probe.y },
        { radius: this.probe.radius, facing: this.probe.facing, agentId: 'probe' },
      );
      this.overlays.perception = true;
      this.markStatus(`感知已更新：${this.probe.result.stats.visible_cells}/${this.probe.result.stats.cells_total} 格可见`);
      if (this.activePanel === 'perception') this.renderAll();
      else {
        this.renderInspector();
        this.canvas.draw();
      }
      return this.probe.result;
    } catch (err) {
      toast(`感知失败：${err.message}`, 'error', 3200);
      this.probe.result = null;
      return null;
    }
  }

  // ---------------------------------------------------------------------
  // 图集
  // ---------------------------------------------------------------------

  bindAtlasCanvas() {
    const canvas = document.getElementById('atlas-canvas');
    const viewport = document.getElementById('atlas-viewport');
    if (!canvas || !this.doc || !this.canvas.renderer) return;
    const tileset = this.doc.tilemap.tilesets.find((item) => item.name === this.tilesetName);
    if (!tileset) return;
    const source = this.canvas.renderer.getTileset(tileset.name);
    if (!source || !source.image) return;
    const maxWidth = Math.max(200, (viewport && viewport.clientWidth) || 250);
    const scale = Math.min(1, maxWidth / source.image.width);
    const width = Math.max(1, Math.round(source.image.width * scale));
    const height = Math.max(1, Math.round(source.image.height * scale));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(source.image, 0, 0, width, height);
    // 网格
    const tileW = source.tilewidth * scale;
    const tileH = source.tileheight * scale;
    const margin = source.margin * scale;
    const spacing = source.spacing * scale;
    const columns = Math.max(1, source.columns);
    ctx.strokeStyle = 'rgba(142, 242, 166, 0.24)';
    ctx.lineWidth = 1;
    for (let column = 0; column <= columns; column += 1) {
      const x = margin + column * (tileW + spacing) - spacing / 2;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    const rows = Math.max(1, source.rows || Math.ceil(source.tilecount / columns));
    for (let row = 0; row <= rows; row += 1) {
      const y = margin + row * (tileH + spacing) - spacing / 2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    // 选中 tile
    const info = this.doc.tileInfo(this.brushGid);
    if (info && info.tileset.name === source.name) {
      ctx.strokeStyle = '#8ef2a6';
      ctx.lineWidth = 2;
      ctx.strokeRect(
        info.sx * scale,
        info.sy * scale,
        info.tileset.tilewidth * scale,
        info.tileset.tileheight * scale,
      );
    }
    this.atlasView = { scale, width, height, source };
    canvas.onclick = (event) => {
      if (!this.atlasView) return;
      const rect = canvas.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const view = this.atlasView;
      const sx = px / view.scale;
      const sy = py / view.scale;
      const tilewidth = view.source.tilewidth;
      const tileheight = view.source.tileheight;
      const margin = view.source.margin;
      const spacing = view.source.spacing;
      const column = Math.floor((sx - margin + spacing / 2) / (tilewidth + spacing));
      const row = Math.floor((sy - margin + spacing / 2) / (tileheight + spacing));
      if (column < 0 || row < 0 || column >= view.source.columns) return;
      const local = row * view.source.columns + column;
      if (local < 0 || local >= view.source.tilecount) return;
      const gid = view.source.firstgid + local;
      this.setBrushGid(gid);
    };
    this.updateBrushPreview();
  }

  setBrushGid(gid) {
    this.brushGid = Number(gid) || 0;
    const info = this.doc.tileInfo(this.brushGid);
    this.tilesetName = info ? info.tileset.name : this.tilesetName;
    this.updateStatus();
    this.markStatus(`视觉画笔：gid ${this.brushGid}${info ? ` · ${info.tileset.name}` : ''}`);
    this.updateBrushPreview();
    this.bindAtlasCanvas();
  }

  updateBrushPreview() {
    const canvas = document.getElementById('brush-preview-canvas');
    const infoNode = document.getElementById('brush-info');
    const visualInfo = this.brushGid ? this.doc.tileInfo(this.brushGid) : null;
    if (infoNode) {
      infoNode.textContent = visualInfo
        ? `视觉画笔 gid ${this.brushGid} · ${visualInfo.tileset.name} #${visualInfo.local}；语义画笔：${this.brushTileId ? this.doc.tileName(this.brushTileId) : '未选择'}`
        : `语义画笔：${this.brushTileId ? this.doc.tileName(this.brushTileId) : '未选择'}`;
    }
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const image = visualInfo ? (this.canvas.renderer && this.canvas.renderer.images.get(visualInfo.tileset.name)) : null;
    if (image && visualInfo) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(image, visualInfo.sx, visualInfo.sy, visualInfo.tileset.tilewidth, visualInfo.tileset.tileheight, 0, 0, canvas.width, canvas.height);
    } else {
      ctx.fillStyle = 'rgba(142, 242, 166, 0.15)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }

  // ---------------------------------------------------------------------
  // 动作分发
  // ---------------------------------------------------------------------

  async handleAction(action, data, element, event) {
    if (!this.doc) return;
    const doc = this.doc;
    switch (action) {
      case 'select-visual-layer':
        this.selectVisualLayer(Number(data.id));
        break;
      case 'toggle-visual-layer':
        this.mutate('切换视觉图层可见性', () => {
          doc.setVisualLayer(data.id, { visible: doc.getVisualLayer(data.id).visible === false });
        });
        break;
      case 'move-visual-layer':
        this.mutate('调整视觉图层顺序', () => {
          doc.moveVisualLayer(data.id, Number(data.delta) > 0 ? 1 : -1);
        });
        break;
      case 'add-visual-layer':
        await this.addVisualLayerDialog();
        break;
      case 'delete-visual-layer':
        if (await confirmDialog('删除视觉图层', `确定删除视觉图层“${doc.getVisualLayer(data.id).name}”？`, { danger: true, confirmLabel: '删除' })) {
          this.mutate('删除视觉图层', () => doc.deleteVisualLayer(data.id));
        }
        break;
      case 'select-semantic-layer':
        this.selectSemanticLayer(data.id);
        break;
      case 'toggle-semantic-layer':
        this.mutate('切换语义图层可见性', () => {
          doc.setSemanticLayer(data.id, { visible: doc.getSemanticLayer(data.id).visible === false });
        });
        break;
      case 'move-semantic-layer':
        this.mutate('调整语义图层顺序', () => doc.moveSemanticLayer(data.id, Number(data.delta) > 0 ? 1 : -1));
        break;
      case 'add-semantic-layer':
        await this.addSemanticLayerDialog();
        break;
      case 'delete-semantic-layer':
        if (await confirmDialog('删除语义图层', `删除“${doc.getSemanticLayer(data.id).name}”会同时删除它包含的填充操作。继续？`, { danger: true, confirmLabel: '删除' })) {
          this.mutate('删除语义图层', () => doc.deleteSemanticLayer(data.id));
        }
        break;
      case 'select-physics-layer':
        this.selectPhysicsLayer(data.id);
        break;
      case 'toggle-physics-layer':
        this.mutate('切换物理图层可见性', () => {
          doc.updatePhysicsLayer(data.id, { visible: doc.getPhysicsLayer(data.id).visible === false });
        });
        break;
      case 'move-physics-layer':
        this.mutate('调整物理图层顺序', () => doc.movePhysicsLayer(data.id, Number(data.delta) > 0 ? 1 : -1));
        break;
      case 'add-physics-layer':
        await this.addPhysicsLayerDialog();
        break;
      case 'delete-physics-layer':
        if (await confirmDialog('删除物理图层', `删除“${doc.getPhysicsLayer(data.id).name}”会删除该层所有形状。继续？`, { danger: true, confirmLabel: '删除' })) {
          this.mutate('删除物理图层', () => doc.deletePhysicsLayer(data.id));
        }
        break;
      case 'select-tileset':
        this.tilesetName = data.name;
        this.loadTilesetDraft();
        this.renderAll();
        break;
      case 'add-tileset':
        await this.addTilesetDialog();
        break;
      case 'apply-tileset':
        this.applyTilesetDraft();
        break;
      case 'remove-tileset':
        if (await confirmDialog('删除图集', `删除图集“${data.name}”？已使用的 gid 将失去图像。`, { danger: true, confirmLabel: '删除' })) {
          this.mutate('删除图集', () => doc.removeTileset(data.name));
          await this.reloadRenderer();
        }
        break;
      case 'fit-atlas':
        this.bindAtlasCanvas();
        break;
      case 'select-object':
        this.selectedObjectId = data.id;
        this.selectedTileId = Object.keys(doc.scene.tiles).find((tileId) => doc.getTile(tileId).obj_id === data.id) || this.selectedTileId;
        this.renderAll();
        break;
      case 'add-object':
        await this.addObjectDialog();
        break;
      case 'delete-object':
        if (await confirmDialog('删除物体原型', `删除“${doc.getObject(data.id).name}”？引用它的 tile 也会被级联删除。`, { danger: true, confirmLabel: '删除' })) {
          this.mutate('删除物体原型', () => doc.deleteObject(data.id, { cascade: true }));
        }
        break;
      case 'select-tile-def':
        this.selectedTileId = data.id;
        // 点击 tile 变体时直接把它设为语义画笔；这是放置/填充时最常用的动作。
        this.brushTileId = data.id;
        this.markStatus(`语义画笔：${doc.tileName(data.id)}（${data.id}）`);
        this.renderAll();
        break;
      case 'add-tile':
        await this.addTileDialog();
        break;
      case 'delete-tile-def':
        if (await confirmDialog('删除 tile 变体', `删除 tile 变体“${doc.tileName(data.id)}”？它会从所有网格中移除。`, { danger: true, confirmLabel: '删除' })) {
          this.mutate('删除 tile 变体', () => doc.deleteTile(data.id));
        }
        break;
      case 'use-tile-as-brush':
        this.brushTileId = data.id;
        this.selectedTileId = data.id;
        this.markStatus(`语义画笔：${doc.tileName(data.id)}`);
        this.renderAll();
        break;
      case 'select-space':
        this.selectedSpaceId = data.id;
        this.renderAll();
        break;
      case 'add-space':
        await this.addSpaceDialog();
        break;
      case 'delete-space':
        if (await confirmDialog('删除空间', `删除空间“${doc.listSpaces().find((space) => space.id === data.id).name}”？`, { danger: true, confirmLabel: '删除' })) {
          const ok = this.mutate('删除空间', () => doc.deleteSpace(data.id));
          if (ok === false) toast('空间仍有子空间或 tile 引用，无法删除', 'error');
        }
        break;
      case 'clear-cell-area':
        if (this.selectedCell) {
          this.mutate('清除单格空间覆盖', () => doc.clearCellArea(this.selectedCell.x, this.selectedCell.y));
        }
        break;
      case 'cell-tile-up':
      case 'cell-tile-down': {
        if (!this.selectedCell) break;
        const direction = action === 'cell-tile-up' ? 1 : -1;
        const index = Number(data.index);
        this.mutate('调整格内 tile 顺序', () => {
          doc.reorderSemanticTile(data.layer, this.selectedCell.x, this.selectedCell.y, index, index + direction);
        });
        break;
      }
      case 'cell-tile-remove':
        if (this.selectedCell) {
          this.mutate('移除格内 tile', () => {
            doc.removeSemanticTile(data.layer, this.selectedCell.x, this.selectedCell.y, Number(data.index));
          });
        }
        break;
      case 'paint-brush-here':
        if (this.selectedCell) this.paintSemanticAt(this.selectedCell.x, this.selectedCell.y);
        break;
      case 'probe-here':
        if (this.selectedCell) {
          this.setProbe(this.selectedCell.x, this.selectedCell.y);
          this.setPanel('perception');
        }
        break;
      case 'add-slice-op':
        await this.addSliceOpDialog();
        break;
      case 'add-map-op':
        this.mutate('新增 map 填充层', () => doc.addGridOp(this.semanticLayerId, { type: 'map', map: {} }));
        break;
      case 'clear-layer-overrides':
        if (await confirmDialog('清除覆盖', `清除语义图层“${doc.getSemanticLayer(this.semanticLayerId).name}”的所有单格覆盖？`, { danger: true, confirmLabel: '清除' })) {
          this.mutate('清除语义覆盖', () => {
            const layer = doc.getSemanticLayer(this.semanticLayerId);
            layer.overrides = {};
          });
        }
        break;
      case 'delete-shape':
        if (data.id) {
          const ok = this.mutate('删除物理形状', () => doc.deleteShape(data.id));
          if (ok && this.selectedShapeId === data.id) {
            this.selectedShapeId = null;
            this.renderAll();
          }
        }
        break;
      case 'add-trigger':
        await this.addTriggerDialog();
        break;
      case 'edit-trigger':
        await this.editTriggerDialog(data.id);
        break;
      case 'delete-trigger':
        if (await confirmDialog('删除触发器', `删除触发器“${data.id}”？绑定它的 tile/object 会解除引用。`, { danger: true, confirmLabel: '删除' })) {
          this.mutate('删除触发器', () => doc.deleteTrigger(data.id));
        }
        break;
      case 'validate-script':
        await this.validateScript();
        break;
      case 'format-script':
        toast(`检测到函数：${doc.listScriptFunctions().join(', ') || '无'}`, 'info', 3000);
        break;
      case 'run-script-test':
        await this.runScriptTest();
        break;
      case 'focus-brush':
        this.setPanel('layers');
        window.setTimeout(() => {
          const select = document.querySelector('.semantic-brush-select');
          if (select) {
            select.focus();
            select.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }
        }, 60);
        break;
      case 'run-probe':
        this.readProbeInputs();
        this.computeProbe();
        this.setPanel('perception');
        break;
      case 'toggle-probe-visible':
        this.probe.visible = !this.probe.visible;
        this.renderAll();
        break;
      default:
        break;
    }
  }

  // ---------------------------------------------------------------------
  // 字段变更
  // ---------------------------------------------------------------------

  handleFieldChange(input, event) {
    const scope = input.dataset.scope;
    const id = input.dataset.id;
    const field = input.dataset.field;
    if (!this.doc) return;
    if (scope === 'overlay') {
      this.overlays[field] = input.checked;
      const chip = $(`[data-overlay="${field}"]`);
      if (chip) chip.classList.toggle('is-active', this.overlays[field]);
      this.canvas.draw();
      return;
    }
    if (scope === 'script') return;
    if (scope === 'brush') {
      if (input.value && this.doc.getTile(input.value)) {
        this.brushTileId = input.value;
        this.selectedTileId = input.value;
        this.markStatus(`语义画笔：${this.doc.tileName(input.value)}（${input.value}）`);
        this.renderAll();
      }
      return;
    }
    if (scope === 'tileset') {
      if (!this.tilesetDraft) this.loadTilesetDraft();
      this.tilesetDraft[field] = input.type === 'number' ? Number(input.value) : input.value;
      if (field === 'url') {
        const image = ((this.project.assets && this.project.assets.images) || []).find((item) => item.url === input.value);
        if (image) {
          this.tilesetDraft.imagewidth = image.width;
          this.tilesetDraft.imageheight = image.height;
        }
      }
      return;
    }
    if (this.readOnly) {
      toast('只读场景不能修改', 'error');
      return;
    }
    switch (scope) {
      case 'semantic-layer':
        this.mutate('修改语义图层', () => {
          const patch = {};
          if (field === 'name') patch.name = input.value;
          if (field === 'visible') patch.visible = input.checked;
          doc.setSemanticLayer(id, patch);
        });
        break;
      case 'visual-layer':
        this.mutate('修改视觉图层', () => {
          const patch = {};
          if (field === 'name') patch.name = input.value;
          if (field === 'opacity') patch.opacity = Number(input.value);
          if (field === 'visible') patch.visible = input.checked;
          doc.setVisualLayer(id, patch);
        });
        break;
      case 'physics-layer':
        if (field === 'collides_with') {
          const layer = doc.getPhysicsLayer(id);
          const list = new Set(layer.collides_with);
          const other = input.dataset.other;
          if (input.checked) list.add(other);
          else list.delete(other);
          this.mutate('修改碰撞矩阵', () => doc.updatePhysicsLayer(id, { collides_with: [...list] }));
        } else {
          this.mutate('修改物理图层', () => {
            const patch = {};
            if (field === 'name') patch.name = input.value;
            if (field === 'color') patch.color = input.value;
            if (field === 'visible') patch.visible = input.checked;
            doc.updatePhysicsLayer(id, patch);
          });
        }
        break;
      case 'object':
        this.editObjectField(id, field, input);
        break;
      case 'tile':
        this.editTileField(id, field, input);
        break;
      case 'space':
        this.mutate('修改空间', () => {
          if (field === 'name') doc.updateSpace(id, { name: input.value });
          if (field === 'parentId') doc.updateSpace(id, { parentId: input.value });
        });
        break;
      case 'cell':
        if (this.selectedCell) {
          const area = input.value;
          this.mutate('设置单格空间', () => {
            if (area) doc.setCellArea(this.selectedCell.x, this.selectedCell.y, area);
            else doc.clearCellArea(this.selectedCell.x, this.selectedCell.y);
          });
        }
        break;
      case 'shape':
        this.editShapeField(id, field, input);
        break;
      case 'config':
        this.mutate('修改场景配置', () => {
          if (field === 'name') doc.config.name = input.value;
          if (field === 'subtitle') doc.config.subtitle = input.value;
          if (field === 'description') doc.config.description = input.value;
          if (field === 'perception.radius') doc.config.perception.radius = clamp(Number(input.value) || 7, 1, 20);
        });
        break;
      default:
        break;
    }
  }

  editObjectField(id, field, input) {
    const doc = this.doc;
    const object = doc.getObject(id);
    if (!object) return;
    if (field === 'name') {
      this.mutate('重命名物体', () => doc.updateObject(id, { name: input.value }));
      return;
    }
    if (field === 'notes') {
      this.mutate('修改物体备注', () => doc.updateObject(id, { notes: input.value.split('\n').map((line) => line.trim()).filter(Boolean) }));
      return;
    }
    if (field === 'trigger') {
      const triggerKey = input.dataset.trigger;
      this.mutate('绑定物体触发器', () => {
        if (input.checked) {
          doc.bindTrigger('object', id, triggerKey);
        } else {
          const attrs = { ...(object.attributes || {}) };
          attrs.trg = (attrs.trg || []).filter((key) => key !== triggerKey);
          doc.updateObject(id, { attributes: attrs });
        }
      });
      return;
    }
    const attrs = { ...(object.attributes || {}) };
    this.setAttributeValue(attrs, field, input);
    this.mutate('修改物体属性', () => doc.updateObject(id, { attributes: attrs }));
  }

  editTileField(id, field, input) {
    const doc = this.doc;
    const tile = doc.getTile(id);
    if (!tile) return;
    if (field === 'obj_id') {
      this.mutate('修改 tile 原型', () => doc.updateTile(id, { obj_id: input.value }));
      return;
    }
    if (field === 'area') {
      this.mutate('修改 tile 空间', () => doc.updateTile(id, { area: input.value }));
      return;
    }
    if (field === 'affordances') {
      const values = input.value.split(',').map((item) => item.trim()).filter(Boolean);
      this.mutate('修改 tile affordances', () => doc.updateTile(id, { affordances: values }));
      return;
    }
    if (field === 'mark') {
      const current = new Set(tile.affordances || []);
      if (input.checked) current.add('mark');
      else current.delete('mark');
      this.mutate('修改 mark 标记', () => doc.updateTile(id, { affordances: [...current] }));
      return;
    }
    if (field === 'trigger') {
      const triggerKey = input.dataset.trigger;
      this.mutate('绑定 tile 触发器', () => {
        if (input.checked) {
          doc.bindTrigger('tile', id, triggerKey);
        } else {
          const effective = doc.tileAttributes(id).trg || [];
          const attrs = { ...(tile.attributes || {}) };
          attrs.trg = effective.filter((key) => key !== triggerKey);
          doc.updateTile(id, { attributes: attrs });
        }
      });
      return;
    }
    const attrs = { ...(tile.attributes || {}) };
    this.setAttributeValue(attrs, field, input);
    this.mutate('修改 tile 属性', () => doc.updateTile(id, { attributes: attrs }));
  }

  setAttributeValue(attrs, field, input) {
    if (field === 'cln' || field === 'mv' || field === 'ctn') attrs[field] = input.checked;
    else if (field === 'plv') {
      const value = input.value;
      attrs.plv = value === 'max' ? 'max' : clamp(Number(value) || 0, 0, 4);
    } else if (field === 'blk') attrs.blk = input.value;
    else if (field === 'rlayer') attrs.rlayer = Number(input.value) || 1;
    else if (field === 'col') attrs.col = input.value;
    else attrs[field] = input.value;
  }

  editShapeField(id, field, input) {
    const doc = this.doc;
    const shape = doc.physics.shapes.find((item) => item.id === id);
    if (!shape) return;
    const patch = {};
    if (input.type === 'checkbox') patch[field] = input.checked;
    else if (input.type === 'number') patch[field] = Number(input.value);
    else patch[field] = input.value;
    const geometryFields = new Set(['x', 'y', 'w', 'h', 'radius', 'layer', 'points']);
    if (geometryFields.has(field)) {
      const candidate = { ...shape, ...patch };
      const collision = doc.wouldShapeCollide(candidate, { ignoreShapeId: id });
      if (collision.blocked) {
        toast(`修改失败：${collision.reasons[0].message}`, 'error', 3200);
        this.renderAll();
        return;
      }
    }
    this.mutate('修改物理形状', () => doc.updateShape(id, patch));
  }

  // ---------------------------------------------------------------------
  // 弹窗表单
  // ---------------------------------------------------------------------

  async addVisualLayerDialog() {
    const values = await promptDialog('添加视觉图层', [
      { key: 'name', label: '图层名称', value: `视觉层 ${this.doc.visualLayers.length + 1}`, width: 'full' },
      { key: 'at', label: '插入位置', type: 'select', options: [{ value: 'top', label: '最上层' }, { value: 'bottom', label: '最下层' }], value: 'top' },
    ]);
    if (!values) return;
    this.mutate('添加视觉图层', () => {
      const layer = this.doc.addVisualLayer(values.name, { at: values.at });
      this.visualLayerId = layer.id;
    });
  }

  async addSemanticLayerDialog() {
    const values = await promptDialog('添加语义图层', [
      { key: 'name', label: '图层名称', value: `语义层 ${this.doc.semanticLayers.length + 1}`, width: 'full' },
      { key: 'mode', label: '填充方式', type: 'select', options: [
        { value: 'map', label: 'map 逐格放置' },
        { value: 'slice', label: 'slice 矩形区域' },
        { value: 'enum', label: 'enum 坐标枚举' },
        { value: 'flat', label: 'flat 整图展开' },
      ], value: 'map' },
      { key: 'at', label: '插入位置', type: 'select', options: [{ value: 'top', label: '最上层' }, { value: 'bottom', label: '最下层' }], value: 'top' },
    ], { description: '不同填充方式应放在不同图层。新图层默认没有填充操作，可用语义笔或“添加 slice”补充。' });
    if (!values) return;
    this.mutate('添加语义图层', () => {
      const layer = this.doc.addSemanticLayer({ name: values.name, mode: values.mode, at: values.at });
      this.semanticLayerId = layer.id;
    });
  }

  async addPhysicsLayerDialog() {
    const values = await promptDialog('添加物理图层', [
      { key: 'name', label: '图层名称', value: `物理层 ${this.doc.physicsLayers.length + 1}`, width: 'full' },
      { key: 'collides', label: '碰撞关系', type: 'select', options: [
        { value: 'all', label: '与所有物理层碰撞' },
        { value: 'self', label: '只与自身碰撞' },
        { value: 'none', label: '暂不与任何层碰撞' },
      ], value: 'all' },
    ]);
    if (!values) return;
    this.mutate('添加物理图层', () => {
      const ids = this.doc.physicsLayers.map((layer) => layer.id);
      const layer = this.doc.addPhysicsLayer({ name: values.name });
      if (values.collides === 'all') layer.collides_with = [...ids, layer.id];
      else if (values.collides === 'self') layer.collides_with = [layer.id];
      else layer.collides_with = [];
      this.physicsLayerId = layer.id;
    });
  }

  async addObjectDialog() {
    const values = await promptDialog('添加物体原型', [
      { key: 'name', label: '物体名称', value: '新物体', width: 'full' },
      { key: 'cln', label: '碰撞 cln', type: 'checkbox', value: false },
      { key: 'plv', label: '感知距离 plv', type: 'number', value: 1, min: 0, max: 4 },
      { key: 'col', label: '碰撞层 col', type: 'select', options: this.doc.physicsLayers.map((layer) => ({ value: layer.id, label: layer.name })), value: this.doc.physics.default_layer },
    ]);
    if (!values) return;
    this.mutate('添加物体原型', () => {
      const attrs = { plv: values.plv };
      if (values.cln) {
        attrs.cln = true;
        attrs.col = values.col;
      }
      const id = this.doc.addObject({ name: values.name, attributes: attrs });
      this.selectedObjectId = id;
      if (!this.selectedTileId) this.selectedTileId = this.doc.addTile({ obj_id: id, area: Object.keys(this.doc.scene.space)[0] });
    });
  }

  async addTileDialog() {
    const values = await promptDialog('添加 tile 变体', [
      { key: 'obj_id', label: '原型 object', type: 'select', options: this.doc.listObjects().map((object) => ({ value: object.id, label: `${object.name} (${object.id})` })), value: this.selectedObjectId || (this.doc.listObjects()[0] && this.doc.listObjects()[0].id) },
      { key: 'area', label: '所属空间', type: 'select', options: this.doc.listSpaces().map((space) => ({ value: space.id, label: space.path.join(' · ') })), value: Object.keys(this.doc.scene.space)[0] },
    ]);
    if (!values) return;
    this.mutate('添加 tile 变体', () => {
      const id = this.doc.addTile({ obj_id: values.obj_id, area: values.area });
      this.selectedTileId = id;
      this.brushTileId = id;
    });
  }

  async addSpaceDialog() {
    const values = await promptDialog('添加空间', [
      { key: 'name', label: '空间名称', value: '新空间', width: 'full' },
      { key: 'parentId', label: '父级空间', type: 'select', options: this.doc.listSpaces().map((space) => ({ value: space.id, label: space.path.join(' · ') })), value: this.selectedSpaceId || Object.keys(this.doc.scene.space)[0], width: 'full' },
    ]);
    if (!values) return;
    this.mutate('添加空间', () => {
      const id = this.doc.addSpace(values.name, values.parentId);
      this.selectedSpaceId = id;
    });
  }

  async addTriggerDialog() {
    const functions = this.doc.listScriptFunctions();
    const values = await promptDialog('添加触发器', [
      { key: 'fnName', label: '脚本函数', value: functions[0] || 'f0', width: 'full' },
      { key: 'label', label: '菜单标题', value: '新交互', width: 'full' },
      { key: 'actions', label: '交互项（action:标签，每行一个）', type: 'textarea', value: 'inspect:查看', width: 'full' },
    ], { description: '脚本函数必须已在 interactions.mjs 的 default 导出中定义；保存时会校验。' });
    if (!values) return;
    const actions = parseActionLines(values.actions);
    this.mutate('添加触发器', () => {
      const key = this.doc.addTrigger(values.fnName, { label: values.label, actions });
      this.markStatus(`已创建 ${key} → ${values.fnName}`);
    });
  }

  async editTriggerDialog(key) {
    const meta = this.doc.scene.interaction_meta[key] || {};
    const values = await promptDialog(`编辑触发器 ${key}`, [
      { key: 'fnName', label: '脚本函数', value: this.doc.scene.triggers[key], width: 'full' },
      { key: 'label', label: '菜单标题', value: meta.label || key, width: 'full' },
      { key: 'desc', label: '描述', value: meta.desc || '', width: 'full' },
      { key: 'actions', label: '交互项（action:标签，每行一个）', type: 'textarea', value: (meta.actions || []).map((action) => `${action.action}:${action.label || action.action}`).join('\n'), width: 'full' },
    ]);
    if (!values) return;
    this.mutate('修改触发器', () => {
      this.doc.updateTrigger(key, {
        fnName: values.fnName,
        label: values.label,
        desc: values.desc,
        actions: parseActionLines(values.actions),
      });
    });
  }

  async addTilesetDialog() {
    const images = (this.project.assets && this.project.assets.images) || [];
    if (!images.length) {
      toast('素材库里没有可用图片', 'error');
      return;
    }
    const values = await promptDialog('添加图集', [
      { key: 'name', label: 'tileset 名称', value: `tileset_${this.doc.tilemap.tilesets.length + 1}`, width: 'full' },
      { key: 'url', label: '素材图片', type: 'select', options: images.map((image) => ({ value: image.url, label: `${image.path} (${image.width}×${image.height})` })), value: images[0].url, width: 'full' },
      { key: 'tilewidth', label: 'tile 宽', type: 'number', value: 32, min: 1 },
      { key: 'tileheight', label: 'tile 高', type: 'number', value: 32, min: 1 },
      { key: 'columns', label: '列数（留空自动）', type: 'number', value: null, min: 1 },
      { key: 'margin', label: 'margin', type: 'number', value: 0, min: 0 },
      { key: 'spacing', label: 'spacing', type: 'number', value: 0, min: 0 },
    ], { description: '添加后可继续在面板里调整切分参数，或直接使用“应用切分”。' });
    if (!values) return;
    const image = images.find((item) => item.url === values.url) || images[0];
    const tilewidth = Math.max(1, Number(values.tilewidth) || 32);
    const tileheight = Math.max(1, Number(values.tileheight) || 32);
    const columns = values.columns ? Number(values.columns) : Math.max(1, Math.floor((image.width - (Number(values.margin) || 0) * 2 + (Number(values.spacing) || 0)) / (tilewidth + (Number(values.spacing) || 0))));
    const rows = Math.max(1, Math.floor((image.height - (Number(values.margin) || 0) * 2 + (Number(values.spacing) || 0)) / (tileheight + (Number(values.spacing) || 0))));
    this.mutate('添加图集', () => {
      const tileset = this.doc.addTileset({
        name: values.name,
        image: image.path,
        url: image.url,
        imagewidth: image.width,
        imageheight: image.height,
        tilewidth,
        tileheight,
        columns,
        rows,
        tilecount: columns * rows,
        margin: Number(values.margin) || 0,
        spacing: Number(values.spacing) || 0,
      });
      this.tilesetName = tileset.name;
      this.loadTilesetDraft();
      this.brushGid = tileset.firstgid;
      this.markStatus(`已添加图集 ${tileset.name}，firstgid=${tileset.firstgid}`);
    });
    await this.reloadRenderer();
  }

  loadTilesetDraft() {
    const tileset = this.doc.tilemap.tilesets.find((item) => item.name === this.tilesetName);
    if (!tileset) {
      this.tilesetDraft = null;
      return;
    }
    this.tilesetDraft = { ...tileset };
  }

  async applyTilesetDraft() {
    if (!this.tilesetDraft) return;
    const draft = { ...this.tilesetDraft };
    const oldName = this.tilesetName;
    const image = ((this.project.assets && this.project.assets.images) || []).find((item) => item.url === draft.url);
    if (image) {
      draft.imagewidth = image.width;
      draft.imageheight = image.height;
    }
    const tilewidth = Math.max(1, Number(draft.tilewidth) || 32);
    const tileheight = Math.max(1, Number(draft.tileheight) || 32);
    const margin = Math.max(0, Number(draft.margin) || 0);
    const spacing = Math.max(0, Number(draft.spacing) || 0);
    const columns = Math.max(1, Number(draft.columns) || Math.floor((draft.imagewidth - margin * 2 + spacing) / (tilewidth + spacing)));
    const rows = Math.max(1, Math.floor((draft.imageheight - margin * 2 + spacing) / (tileheight + spacing)));
    this.mutate('重新切分图集', () => {
      this.doc.updateTileset(oldName, {
        name: draft.name,
        url: draft.url,
        image: draft.image || draft.url,
        tilewidth,
        tileheight,
        margin,
        spacing,
        columns,
        rows,
        tilecount: columns * rows,
        imagewidth: draft.imagewidth,
        imageheight: draft.imageheight,
      });
      this.tilesetName = draft.name;
      this.loadTilesetDraft();
    });
    await this.reloadRenderer();
  }

  async reloadRenderer() {
    if (!this.canvas || !this.canvas.renderer) return;
    this.canvas.renderer.configTilesets = this.doc.config.tilesets;
    this.canvas.renderer.tilemap = this.doc.tilemap;
    this.canvas.renderer.rebuildSources();
    await this.canvas.renderer.load();
    this.canvas.draw();
    this.bindAtlasCanvas();
  }

  async addSliceOpDialog() {
    const values = await promptDialog('添加 slice 填充', [
      { key: 'x0', label: '起始 X', type: 'number', value: this.selectedCell ? this.selectedCell.x : 0 },
      { key: 'y0', label: '起始 Y', type: 'number', value: this.selectedCell ? this.selectedCell.y : 0 },
      { key: 'x1', label: '结束 X（不含）', type: 'number', value: Math.min(this.doc.width, (this.selectedCell ? this.selectedCell.x : 0) + 2) },
      { key: 'y1', label: '结束 Y（不含）', type: 'number', value: Math.min(this.doc.height, (this.selectedCell ? this.selectedCell.y : 0) + 2) },
      { key: 'tileId', label: 'tile', type: 'select', options: this.doc.listTiles().map((tile) => ({ value: tile.id, label: `${tile.name} (${tile.id})` })), value: this.brushTileId || (Object.keys(this.doc.scene.tiles)[0] || '') , width: 'full' },
    ]);
    if (!values) return;
    this.mutate('添加 slice 填充', () => {
      const id = this.doc.addGridOp(this.semanticLayerId, {
        type: 'slice',
        idx: { x: [Math.min(values.x0, values.x1), Math.max(values.x0, values.x1)], y: [Math.min(values.y0, values.y1), Math.max(values.y0, values.y1)] },
        fill: [values.tileId],
      });
      this.markStatus(`已添加 ${id}`);
    });
  }

  readProbeInputs() {
    const x = document.getElementById('probe-x');
    const y = document.getElementById('probe-y');
    const facing = document.getElementById('probe-facing');
    const radius = document.getElementById('probe-radius');
    if (x) this.probe.x = clamp(Number(x.value) || 0, 0, this.doc.width - 1);
    if (y) this.probe.y = clamp(Number(y.value) || 0, 0, this.doc.height - 1);
    if (facing) this.probe.facing = facing.value;
    if (radius) this.probe.radius = clamp(Number(radius.value) || 7, 1, 20);
  }

  // ---------------------------------------------------------------------
  // 脚本校验 / 测试
  // ---------------------------------------------------------------------

  async compileScript() {
    const url = URL.createObjectURL(new Blob([this.doc.script], { type: 'text/javascript' }));
    try {
      const module = await import(url);
      return module;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async validateScript() {
    this.markStatus('正在编译脚本…');
    try {
      const module = await this.compileScript();
      const handlers = module.default || module;
      const missing = Object.entries(this.doc.scene.triggers)
        .filter(([, fnName]) => typeof handlers[fnName] !== 'function')
        .map(([key, fnName]) => `${key} → ${fnName}`);
      if (missing.length) {
        this.markStatus(`脚本缺少触发器函数：${missing.join(', ')}`, 'error');
        listModal({ title: '脚本校验失败', errors: missing.map((item) => `缺少函数：${item}`) });
        return false;
      }
      const functions = Object.keys(handlers).filter((name) => typeof handlers[name] === 'function');
      this.markStatus(`脚本通过：${functions.length} 个函数，${Object.keys(this.doc.scene.triggers).length} 个触发器`, 'ok');
      toast(`脚本校验通过：${functions.join(', ')}`, 'ok', 2400);
      const node = document.getElementById('script-functions');
      if (node) node.textContent = `检测到的函数：${functions.join(', ') || '（无）'}`;
      return true;
    } catch (err) {
      this.markStatus(`脚本编译失败：${err.message}`, 'error');
      listModal({ title: '脚本编译失败', errors: [err.message] });
      return false;
    }
  }

  async runScriptTest() {
    const triggerSelect = document.getElementById('test-trigger');
    const agentSelect = document.getElementById('test-agent');
    const actionInput = document.getElementById('test-action');
    const resultNode = document.getElementById('script-result');
    if (!triggerSelect || !resultNode) return;
    const triggerKey = triggerSelect.value;
    if (!triggerKey) {
      resultNode.textContent = '请先选择一个触发器。';
      return;
    }
    resultNode.textContent = '编译脚本并载入场景…';
    try {
      const module = await this.compileScript();
      const agents = this.doc.agents.length
        ? this.doc.agents
        : [{ id: '测试员', name: '测试员', coord: [this.probe.x, this.probe.y], facing: 'south' }];
      const registry = {
        getAgent(id) { return agents.find((agent) => agent.name === id || agent.id === id) || null; },
        getAllAgents() { return agents; },
        hasItem() { return false; },
        consumeItem() { return false; },
        giveItem() { return false; },
      };
      const engine = new SceneTriggerEngine({ attributeSchema: this.doc.schema, agentRegistry: registry });
      const events = [];
      engine.onEvent = (name, payload) => events.push({ name, payload });
      await engine.loadScene(this.doc.toSceneJson(), module);
      const sceneJson = this.doc.toSceneJson();
      let targetTile = null;
      for (const [tileId, tile] of Object.entries(sceneJson.tiles)) {
        const object = sceneJson.objects[tile.obj_id] || {};
        const triggers = (tile.attributes && tile.attributes.trg) || (object.attributes && object.attributes.trg) || [];
        if (triggers.includes(triggerKey)) {
          targetTile = { tileId, area: tile.area };
          break;
        }
      }
      if (!targetTile) {
        // 退化为当前选中格的顶层 tile，方便没有绑定触发器时也能测试脚本函数。
        const stack = this.selectedCell ? this.doc.getCellStack(this.selectedCell.x, this.selectedCell.y) : [];
        const fallback = stack[stack.length - 1];
        if (fallback) targetTile = { tileId: fallback.tileId, area: fallback.area };
      }
      if (!targetTile) {
        resultNode.textContent = '场景中没有可用的 tile 作为触发目标。';
        return;
      }
      const instances = [...engine.world.instances.values()].filter((tile) => tile.tileId === targetTile.tileId);
      const instance = instances[0];
      if (!instance) {
        resultNode.textContent = `tile ${targetTile.tileId} 没有网格实例，无法触发。`;
        return;
      }
      const agent = agents[0];
      const seqBefore = engine.seq;
      const result = await engine.invokeTrigger(triggerKey, instance.id, agent.name, {
        action: (actionInput && actionInput.value) || 'inspect',
      });
      const lines = [
        `触发器：${triggerKey} → ${this.doc.scene.triggers[triggerKey]}`,
        `目标：${instance.name} (${instance.id}) @ (${instance.pos.x}, ${instance.pos.y})`,
        `角色：${agent.name}`,
        `seq：${seqBefore} → ${engine.seq}${engine.seq !== seqBefore ? '（状态已改变）' : ''}`,
        '',
        '返回：',
        JSON.stringify(result, null, 2),
        '',
        '事件：',
        ...events.slice(-20).map((event) => `- ${event.name}: ${JSON.stringify(event.payload)}`),
      ];
      resultNode.textContent = lines.join('\n');
      this.markStatus(`测试完成：${triggerKey}，seq ${seqBefore} → ${engine.seq}`, 'ok');
      toast('触发器测试完成，结果已显示在脚本面板', 'ok', 2200);
    } catch (err) {
      resultNode.textContent = `测试失败：${err.message}`;
      this.markStatus(`测试失败：${err.message}`, 'error');
    }
  }

  // ---------------------------------------------------------------------
  // 保存 / 校验 / 发布 / 新建
  // ---------------------------------------------------------------------

  buildSaveBody() {
    return {
      sceneId: this.doc.config.id,
      config: this.doc.toConfig(),
      scene: this.doc.toSceneJson(),
      tilemap: this.doc.toTilemapJson(),
      physics: this.doc.toPhysicsJson(),
      script: this.doc.script,
    };
  }

  async save() {
    if (!this.doc || this.readOnly || this.saving) return;
    this.saving = true;
    const button = $('#save');
    if (button) button.disabled = true;
    this.markStatus('正在保存场景文件…');
    try {
      const response = await fetch('/api/editor/save', {
        method: 'POST',
        headers: this.editorHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(this.buildSaveBody()),
      });
      const body = await response.json();
      if (!response.ok || !body.ok) {
        const errors = body.errors || [body.error || `HTTP ${response.status}`];
        this.markStatus(`保存失败：${errors[0]}`, 'error');
        listModal({ title: '保存失败', errors, warnings: body.warnings || [] });
        return;
      }
      this.dirty = false;
      this.setDirty(false);
      if (body.capabilities) {
        this.project.capabilities = body.capabilities;
        this.readOnly = !body.capabilities.canEdit;
      }
      this.updateReadOnlyUi();
      this.markStatus(`已保存：${body.files.join(' · ')}`, 'ok');
      toast(`场景已保存（${body.files.length} 个文件）`, 'ok', 2600);
      if (body.warnings && body.warnings.length) {
        listModal({ title: '保存成功，但有警告', errors: [], warnings: body.warnings });
      }
    } catch (err) {
      this.markStatus(`保存失败：${err.message}`, 'error');
      toast(`保存失败：${err.message}`, 'error', 3200);
    } finally {
      this.saving = false;
      if (button) button.disabled = this.readOnly;
    }
  }

  async validateRemote() {
    if (!this.doc || this.validating) return;
    this.validating = true;
    this.markStatus('正在校验场景…');
    try {
      const local = this.doc.validate({ validateScene: window.SceneAPI.validateScene });
      const response = await fetch('/api/editor/validate', {
        method: 'POST',
        headers: this.editorHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(this.buildSaveBody()),
      });
      const body = await response.json();
      const errors = [...local.errors, ...(body.errors || [])];
      const warnings = [...new Set([...local.warnings, ...(body.warnings || [])])];
      if (body.script && body.script.error) errors.push(body.script.error);
      if (errors.length) this.markStatus(`校验失败：${errors.length} 个错误`, 'error');
      else if (warnings.length) this.markStatus(`校验通过，${warnings.length} 个警告`, 'ok');
      else this.markStatus('校验通过', 'ok');
      listModal({
        title: errors.length ? '场景校验未通过' : '场景校验通过',
        errors: [...new Set(errors)],
        warnings,
      });
    } catch (err) {
      this.markStatus(`校验失败：${err.message}`, 'error');
      listModal({ title: '校验失败', errors: [err.message] });
    } finally {
      this.validating = false;
    }
  }

  async togglePublish() {
    if (!this.doc) return;
    if (this.dirty) {
      toast('请先保存，再发布/取消发布', 'error', 2600);
      return;
    }
    const published = this.doc.config.published || this.doc.config.status === 'published';
    const next = !published;
    const confirmed = await confirmDialog(
      next ? '发布场景' : '取消发布',
      next
        ? '发布后，玩家页面可以正常游玩；普通玩家将无法编辑这个场景。编辑器访问需要 EDITOR_TOKEN。'
        : '取消发布后，场景回到草稿状态。',
      { confirmLabel: next ? '发布' : '取消发布', danger: next },
    );
    if (!confirmed) return;
    try {
      const response = await fetch('/api/editor/publish', {
        method: 'POST',
        headers: this.editorHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ sceneId: this.doc.config.id, published: next }),
      });
      const body = await response.json();
      if (!response.ok) {
        toast(body.error || `HTTP ${response.status}`, 'error', 3000);
        return;
      }
      this.doc.config.published = next;
      this.doc.config.status = next ? 'published' : 'draft';
      this.project.capabilities = body.capabilities;
      this.readOnly = !(body.capabilities && body.capabilities.canEdit);
      this.updateReadOnlyUi();
      this.renderAll();
      toast(next ? '场景已发布' : '已取消发布', 'ok', 2400);
    } catch (err) {
      toast(`发布失败：${err.message}`, 'error', 3000);
    }
  }

  downloadBundle() {
    if (!this.doc) return;
    const token = this.editorToken ? `&token=${encodeURIComponent(this.editorToken)}` : '';
    window.open(`/api/editor/bundle?scene=${encodeURIComponent(this.doc.config.id)}${token}`, '_blank');
  }

  async createSceneDialog() {
    const values = await promptDialog('新建场景', [
      { key: 'id', label: '场景 id', value: '', placeholder: '例如 forest_01', width: 'full' },
      { key: 'name', label: '显示名称', value: '新场景', width: 'full' },
      { key: 'width', label: '网格宽', type: 'number', value: 20, min: 1, max: 200 },
      { key: 'height', label: '网格高', type: 'number', value: 15, min: 1, max: 200 },
      { key: 'copyFrom', label: '复制现有场景（可选）', type: 'select', options: [{ value: '', label: '不复制，创建空白场景' }, ...this.sceneList.map((scene) => ({ value: scene.id, label: `${scene.name} (${scene.id})` }))], value: '', width: 'full' },
    ], { description: '新场景会写入 scenes/<id>.json 与 public/assets/<id>/。复制场景会连同图集引用、角色和交互脚本一起复制。' });
    if (!values) return;
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(values.id)) {
      toast('场景 id 只能包含字母、数字、下划线和短横线', 'error', 3000);
      return;
    }
    try {
      const response = await fetch('/api/editor/create', {
        method: 'POST',
        headers: this.editorHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(values),
      });
      const body = await response.json();
      if (!response.ok || !body.ok) {
        listModal({ title: '新建失败', errors: body.errors || [body.error || `HTTP ${response.status}`] });
        return;
      }
      window.location.href = `/editor?scene=${encodeURIComponent(values.id)}${this.editorToken ? `&token=${encodeURIComponent(this.editorToken)}` : ''}`;
    } catch (err) {
      toast(`新建失败：${err.message}`, 'error', 3000);
    }
  }

  // ---------------------------------------------------------------------
  // 预览
  // ---------------------------------------------------------------------

  async setMode(mode) {
    if (mode === this.mode) return;
    if (mode === 'preview') {
      this.mode = 'preview';
      for (const tab of $$('[data-mode]')) tab.classList.toggle('is-active', tab.dataset.mode === 'preview');
      const app = $('#editor-app');
      if (app) app.style.display = 'none';
      const shell = $('#preview-shell');
      if (shell) shell.hidden = false;
      if (!this.previewRuntime) {
        this.previewRuntime = new PreviewRuntime({
          onBack: () => this.setMode('edit'),
          onToast: (message, kind) => toast(message, kind === 'error' ? 'error' : 'info', 2200),
        });
      }
      const project = {
        config: this.doc.toConfig(),
        scene: this.doc.toSceneJson(),
        tilemap: this.doc.toTilemapJson(),
        physics: this.doc.toPhysicsJson(),
        script: this.doc.script,
        agents: this.doc.agents,
        schema: this.doc.schema,
        perceptionConfig: this.project.perceptionConfig,
        assets: this.project.assets,
      };
      try {
        await this.previewRuntime.load(project);
      } catch (err) {
        console.error(err);
        toast(`预览载入失败：${err.message}`, 'error', 3600);
        this.mode = 'edit';
        if (shell) shell.hidden = true;
        if (app) app.style.display = '';
        this.renderAll();
      }
      return;
    }
    this.mode = 'edit';
    if (this.previewRuntime) this.previewRuntime.destroy();
    for (const tab of $$('[data-mode]')) tab.classList.toggle('is-active', tab.dataset.mode === 'edit');
    const shell = $('#preview-shell');
    if (shell) shell.hidden = true;
    const app = $('#editor-app');
    if (app) app.style.display = '';
    this.canvas.fit();
    this.renderAll();
  }
}

function parseActionLines(text) {
  const actions = [];
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(':');
    const action = parts.shift().trim();
    const label = parts.join(':').trim() || action;
    if (action) actions.push({ action, label });
  }
  return actions.length ? actions : [{ action: 'inspect', label: '查看' }];
}

const editorApp = new EditorApp();
window.__editor = editorApp;
editorApp.init();
