/* global Phaser */
(function () {
  'use strict';

  const WALK_SPEED = 180;
  const RUN_SPEED = 300;

  const dom = {
    loading: document.getElementById('loading'),
    sceneTitle: document.getElementById('scene-title'),
    sceneSubtitle: document.getElementById('scene-subtitle'),
    sceneDescription: document.getElementById('scene-description'),
    sceneSelect: document.getElementById('scene-select'),
    sceneSwitcher: document.getElementById('scene-switcher'),
    loadingTitle: document.querySelector('.loading-title'),
    loadingDetail: document.getElementById('loading-detail'),
    progressBar: document.getElementById('progress-bar'),
    roster: document.getElementById('roster'),
    rosterCount: document.getElementById('roster-count'),
    infoPortrait: document.getElementById('info-portrait'),
    infoName: document.getElementById('info-name'),
    infoLocation: document.getElementById('info-location'),
    infoCurrently: document.getElementById('info-currently'),
    infoProfile: document.getElementById('info-profile'),
    infoCoord: document.getElementById('info-coord'),
    infoStatus: document.getElementById('info-status'),
    toast: document.getElementById('toast'),
    zoomIn: document.getElementById('zoom-in'),
    zoomOut: document.getElementById('zoom-out'),
    zoomReset: document.getElementById('zoom-reset'),
    recenter: document.getElementById('recenter'),
    prevAgent: document.getElementById('prev-agent'),
    nextAgent: document.getElementById('next-agent'),
    perceptionToggle: document.getElementById('perception-toggle'),
    perceptionPanel: document.getElementById('perception-panel'),
    perceptionClose: document.getElementById('perception-close'),
    perceptionCenter: document.getElementById('perception-center'),
    perceptionStatus: document.getElementById('perception-status'),
    perceptionStats: document.getElementById('perception-stats'),
    perceptionText: document.getElementById('perception-text'),
    perceptionKeyList: document.getElementById('perception-key-list'),
    perceptionKeyCount: document.getElementById('perception-key-count'),
    perceptionEnvList: document.getElementById('perception-env-list'),
    perceptionEnvCount: document.getElementById('perception-env-count'),
    perceptionBackground: document.getElementById('perception-background'),
    perceptionStructureList: document.getElementById('perception-structure-list'),
    perceptionJson: document.getElementById('perception-json'),
    perceptionCopy: document.getElementById('perception-copy'),
    perceptionRefresh: document.getElementById('perception-refresh'),
    perceptionOverlayToggle: document.getElementById('perception-overlay-toggle'),
    radiusButtons: Array.from(document.querySelectorAll('.radius-btn')),
  };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function computeDefaultZoom() {
    return clamp(window.innerWidth / 1000, 1.35, 2.4);
  }

  /** 小场景按“刚好装下整张地图”计算默认缩放，留一点 HUD 边距。 */
  function computeFitZoom(mapWidth, mapHeight, tileSize) {
    const fit = Math.min(
      window.innerWidth / (mapWidth * tileSize),
      window.innerHeight / (mapHeight * tileSize),
    );
    return clamp(fit * 0.85, 1.1, 3.4);
  }

  function updateSceneChrome(data) {
    if (dom.sceneTitle) dom.sceneTitle.textContent = data.name;
    if (dom.sceneSubtitle) dom.sceneSubtitle.textContent = data.subtitle || '';
    if (dom.sceneDescription) dom.sceneDescription.textContent = data.description || '';
    if (dom.loadingTitle) dom.loadingTitle.textContent = `正在载入${data.name}…`;
    if (dom.recenter) {
      dom.recenter.textContent = data.assets && data.assets.autoZoom ? '定位全屋' : '定位角色';
    }
    document.title = `${data.name}${data.subtitle ? ` · ${data.subtitle}` : ''}`;
  }

  function renderSceneSwitcher(data) {
    if (!dom.sceneSelect) return;
    const scenes = Array.isArray(data.availableScenes) ? data.availableScenes : [];
    // 多场景框架保留：只有一个场景时隐藏下拉框，新增场景后自动出现。
    if (dom.sceneSwitcher) dom.sceneSwitcher.hidden = scenes.length <= 1;
    dom.sceneSelect.replaceChildren();
    for (const scene of scenes) {
      const option = document.createElement('option');
      option.value = scene.id;
      option.textContent = scene.subtitle ? `${scene.name} · ${scene.subtitle}` : scene.name;
      option.selected = scene.id === data.id;
      dom.sceneSelect.append(option);
    }
    dom.sceneSelect.onchange = () => {
      const id = dom.sceneSelect.value;
      if (!id || id === data.id) return;
      const url = new URL(window.location.href);
      url.searchParams.set('scene', id);
      window.location.href = url.toString();
    };
  }

  const state = {
    data: null,
    sceneId: null,
    agentByName: new Map(),
    chips: new Map(),
    game: null,
    scene: null,
    ready: false,
    selectedName: null,
    zoom: computeDefaultZoom(),
    defaultZoom: computeDefaultZoom(),
    toastTimer: 0,
    perception: {
      open: false,
      engine: null,
      enginePromise: null,
      radius: 7,
      facing: 'south',
      overlay: true,
      result: null,
      lastJson: '',
      requestSeq: 0,
    },
  };

  function formatAddress(address) {
    if (!Array.isArray(address) || address.length === 0) return '';
    const parts = address[0] === 'the Ville' ? address.slice(1) : address;
    return parts.join(' · ');
  }

  function truncateText(value, maxLength) {
    const text = String(value || '');
    if (text.length <= maxLength) return text;
    return `${text.slice(0, maxLength)}…`;
  }

  function showToast(message) {
    dom.toast.textContent = message;
    dom.toast.classList.add('is-visible');
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => {
      dom.toast.classList.remove('is-visible');
    }, 1600);
  }

  function updateZoomLabel() {
    dom.zoomReset.textContent = `${Math.round(state.zoom * 100)}%`;
  }

  function setPerceptionStatus(text) {
    if (dom.perceptionStatus) dom.perceptionStatus.textContent = text;
  }

  function syncRadiusButtons() {
    for (const button of dom.radiusButtons) {
      const active = Number(button.dataset.radius) === state.perception.radius;
      button.classList.toggle('is-active', active);
    }
  }

  async function ensurePerceptionEngine() {
    const perception = state.perception;
    if (perception.engine) return perception.engine;
    if (perception.enginePromise) return perception.enginePromise;

    setPerceptionStatus('载入语义地图…');
    const promise = (async () => {
      const assets = (state.data && state.data.assets) || {};
      if (!assets.semanticUrl) throw new Error('场景数据缺少 semanticUrl');
      const api = window.PerceptionAPI;
      if (!api || typeof api.PerceptionEngine !== 'function') {
        throw new Error('感知引擎脚本未加载');
      }
      const sceneApi = window.SceneAPI;
      if (!sceneApi || typeof sceneApi.hydrateScene !== 'function') {
        throw new Error('场景引擎脚本未加载');
      }

      const [sceneResponse, schemaResponse, configResponse] = await Promise.all([
        fetch(assets.semanticUrl, { cache: 'no-store' }),
        fetch(assets.schemaUrl, { cache: 'no-store' }),
        fetch(assets.perceptionConfigUrl, { cache: 'no-store' }),
      ]);
      for (const response of [sceneResponse, schemaResponse, configResponse]) {
        if (!response.ok) {
          throw new Error(`语义资源 HTTP ${response.status}`);
        }
      }
      const [sceneJson, attributeSchema, perceptionConfig] = await Promise.all([
        sceneResponse.json(),
        schemaResponse.json(),
        configResponse.json(),
      ]);
      const world = sceneApi.hydrateScene(sceneJson, attributeSchema);
      const engine = new api.PerceptionEngine(world, perceptionConfig, {
        radius: perception.radius,
      });
      perception.engine = engine;
      return engine;
    })();

    perception.enginePromise = promise;
    try {
      return await promise;
    } finally {
      if (perception.enginePromise === promise) perception.enginePromise = null;
    }
  }

  function snapshotBadge(entry, variant) {
    if (variant === 'filtered') return '×';
    if (variant === 'entity') return 'A';
    if (variant === 'key') return 'mark';
    if (entry.is_landmark) return 'mark';
    return `P${entry.plv}`;
  }

  function createSnapshotItem(entry, variant) {
    const item = document.createElement('li');
    item.className = `perception-object perception-object--${variant}`;
    item.title = entry.target_address || entry.instance_id || entry.tile_id || entry.name || '';

    const row = document.createElement('div');
    row.className = 'perception-object-row';

    const badge = document.createElement('span');
    badge.className = 'level-badge';
    badge.textContent = snapshotBadge(entry, variant);

    const name = document.createElement('span');
    name.className = 'perception-object-name';
    name.textContent = entry.name || entry.tile_id || '未命名';

    const meta = document.createElement('span');
    meta.className = 'perception-object-meta';
    if (variant === 'filtered') {
      meta.textContent = `${entry.reason}${entry.blocker_tile_id ? ` · ${entry.blocker_tile_id}` : ''}`;
    } else if (variant === 'entity') {
      meta.textContent = `${entry.rel_dir} · ${entry.dist}格 · Agent`;
    } else {
      meta.textContent = `${entry.rel_dir} · ${entry.dist}格 · ${entry.layer || entry.area || ''}`;
    }

    row.append(badge, name, meta);
    item.append(row);

    if (variant !== 'filtered' && Array.isArray(entry.affordances) && entry.affordances.length > 0) {
      const actions = document.createElement('p');
      actions.className = 'perception-object-actions';
      actions.textContent = `affordances：${entry.affordances.join(' / ')}`;
      item.append(actions);
    }

    const noteText = variant === 'entity'
      ? (entry.currently ? `正在：${truncateText(entry.currently, 64)}` : '')
      : (entry.target_address || (Array.isArray(entry.notes) ? entry.notes[0] : ''));
    if (noteText) {
      const note = document.createElement('p');
      note.className = 'perception-object-note';
      note.textContent = noteText;
      note.title = noteText;
      item.append(note);
    }

    return item;
  }

  function emptyPerceptionItem(text) {
    const item = document.createElement('li');
    item.className = 'perception-note';
    item.textContent = text;
    return item;
  }

  function renderPerception(result) {
    const resultStats = result.stats || {};
    const stats = [
      ['可见格', `${resultStats.visible_cells || 0}/${resultStats.cells_total || 0}`],
      ['被遮挡', String(resultStats.occluded_cells || 0)],
      ['可见 tile', String(resultStats.visible_tiles || 0)],
      ['可定位', String(resultStats.landmarks || 0)],
      ['Agent', String(resultStats.visible_entities || 0)],
      ['半径', String(result.radius)],
    ];
    dom.perceptionStats.replaceChildren();
    for (const [label, value] of stats) {
      const chip = document.createElement('div');
      chip.className = 'perception-stat';
      const labelNode = document.createElement('span');
      labelNode.textContent = label;
      const valueNode = document.createElement('strong');
      valueNode.textContent = value;
      chip.append(labelNode, valueNode);
      dom.perceptionStats.append(chip);
    }

    dom.perceptionCenter.textContent =
      `${state.selectedName || '?'} @ (${result.origin.pos.x}, ${result.origin.pos.y}) · ` +
      `${result.origin.area_name || result.origin.area} · 朝向 ${result.origin.facing}`;
    dom.perceptionText.textContent = result.text;

    dom.perceptionKeyList.replaceChildren();
    for (const landmark of result.landmarks) {
      dom.perceptionKeyList.append(createSnapshotItem(landmark, 'key'));
    }
    if (result.landmarks.length === 0) {
      dom.perceptionKeyList.append(emptyPerceptionItem('视野内没有 mark 可定位目标。'));
    }
    dom.perceptionKeyCount.textContent = String(result.landmarks.length);

    dom.perceptionEnvList.replaceChildren();
    const uniqueTiles = [];
    const seenTiles = new Set();
    for (const tile of result.visible_tiles) {
      const key = `${tile.tile_id}:${tile.area}`;
      if (seenTiles.has(key)) continue;
      seenTiles.add(key);
      uniqueTiles.push(tile);
    }
    for (const tile of uniqueTiles.slice(0, 40)) {
      dom.perceptionEnvList.append(createSnapshotItem(tile, 'env'));
    }
    if (uniqueTiles.length === 0) {
      dom.perceptionEnvList.append(emptyPerceptionItem('视野内没有可见 tile。'));
    }
    dom.perceptionEnvCount.textContent = String(result.visible_tiles.length);
    dom.perceptionBackground.textContent =
      `${result.visible_tiles.length} 个可见 tile（去重 ${uniqueTiles.length}），` +
      `${result.debug_filtered.length} 个被距离规则或遮挡过滤。`;

    dom.perceptionStructureList.replaceChildren();
    for (const filtered of result.debug_filtered.slice(0, 40)) {
      dom.perceptionStructureList.append(createSnapshotItem(filtered, 'filtered'));
    }
    if (result.debug_filtered.length === 0) {
      dom.perceptionStructureList.append(
        emptyPerceptionItem('没有被过滤的 tile。'),
      );
    }

    dom.perceptionJson.textContent = JSON.stringify(result, null, 2);
    state.perception.lastJson = JSON.stringify(result, null, 2);
  }

  async function updatePerception() {
    const perception = state.perception;
    if (!perception.open) return;

    const scene = state.scene;
    if (!scene || !scene.isReady || !scene.isReady()) {
      setPerceptionStatus('等待场景载入');
      return;
    }
    const info = scene.getSelectedTileInfo();
    if (!info) {
      setPerceptionStatus('等待选择角色');
      return;
    }

    const seq = ++perception.requestSeq;
    try {
      const engine = await ensurePerceptionEngine();
      if (!perception.open || seq !== perception.requestSeq) return;

      const entities =
        typeof scene.getAgentEntities === 'function'
          ? scene.getAgentEntities(state.selectedName)
          : [];
      const result = engine.perceive(
        { x: info.tile.x, y: info.tile.y },
        {
          radius: perception.radius,
          facing: perception.facing,
          entities,
          agentName: state.selectedName,
          agentId: state.selectedName,
          selfName: state.selectedName,
        },
      );
      if (!perception.open || seq !== perception.requestSeq) return;

      perception.result = result;
      renderPerception(result);
      if (typeof scene.drawPerceptionOverlay === 'function') {
        scene.drawPerceptionOverlay(result);
      }
      const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      setPerceptionStatus(`已更新 ${stamp}`);
    } catch (err) {
      if (seq !== perception.requestSeq) return;
      console.error('感知计算失败:', err);
      setPerceptionStatus(`计算失败：${err.message}`);
      dom.perceptionText.textContent = `感知计算失败：${err.message}`;
      showToast(`感知计算失败：${err.message}`);
    }
  }

  function setPerceptionRadius(radius) {
    const value = Number.parseInt(radius, 10);
    if (!Number.isFinite(value)) return;
    state.perception.radius = clamp(value, 1, 12);
    syncRadiusButtons();
    if (state.perception.open) updatePerception();
  }

  function togglePerceptionOverlay() {
    const perception = state.perception;
    perception.overlay = !perception.overlay;
    dom.perceptionOverlayToggle.textContent = `叠加层：${perception.overlay ? '开' : '关'}`;
    dom.perceptionOverlayToggle.classList.toggle('is-active', perception.overlay);
    const scene = state.scene;
    if (!scene || !scene.isReady || !scene.isReady()) return;
    if (perception.overlay && perception.result) {
      scene.drawPerceptionOverlay(perception.result);
    } else {
      scene.clearPerceptionOverlay();
    }
  }

  async function copyPerceptionJson() {
    const text = state.perception.lastJson;
    if (!text) {
      showToast('还没有可复制的感知结果');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制完整感知 JSON');
      return;
    } catch {
      // 回退到 textarea + execCommand，兼容非安全上下文。
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
      showToast('已复制完整感知 JSON');
    } catch {
      showToast('复制失败，请展开调试 JSON 手动复制');
    } finally {
      textarea.remove();
    }
  }

  async function openPerception() {
    const perception = state.perception;
    if (perception.open) return;
    perception.open = true;
    document.body.classList.add('perception-open');
    dom.perceptionPanel.classList.add('is-open');
    dom.perceptionPanel.setAttribute('aria-hidden', 'false');
    dom.perceptionToggle.classList.add('is-active');
    await updatePerception();
  }

  function closePerception() {
    const perception = state.perception;
    if (!perception.open) return;
    perception.open = false;
    perception.requestSeq += 1;
    document.body.classList.remove('perception-open');
    dom.perceptionPanel.classList.remove('is-open');
    dom.perceptionPanel.setAttribute('aria-hidden', 'true');
    dom.perceptionToggle.classList.remove('is-active');
    if (state.scene && typeof state.scene.clearPerceptionOverlay === 'function') {
      state.scene.clearPerceptionOverlay();
    }
  }

  function togglePerception() {
    if (state.perception.open) closePerception();
    else openPerception();
  }

  function renderAgentInfo(agent) {
    dom.infoPortrait.src = agent.portrait;
    dom.infoPortrait.alt = `${agent.name} 的头像`;
    dom.infoName.textContent = agent.name;
    dom.infoCurrently.textContent = agent.currently || '（暂无当前活动描述）';
    dom.infoProfile.textContent =
      agent.profile.learned || agent.profile.lifestyle || '（暂无更多资料）';
    dom.infoProfile.title = [
      agent.profile.learned,
      agent.profile.lifestyle,
      agent.profile.dailyPlan,
    ]
      .filter(Boolean)
      .join('\n');
  }

  function renderAgentPosition(tile, address) {
    const location = formatAddress(address);
    dom.infoLocation.textContent = location || '小镇 · 户外';
    dom.infoCoord.textContent = `坐标 (${tile.x}, ${tile.y})`;
    dom.infoStatus.textContent = state.ready ? '方向键控制中' : '载入中';
  }

  function updateRosterSelection() {
    for (const [name, chip] of state.chips) {
      const selected = name === state.selectedName;
      chip.classList.toggle('is-selected', selected);
      chip.setAttribute('aria-selected', String(selected));
    }
  }

  function scrollRosterTo(name) {
    const chip = state.chips.get(name);
    if (chip) {
      chip.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    }
  }

  function renderRoster(agents) {
    dom.roster.innerHTML = '';
    state.chips.clear();

    for (const agent of agents) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'agent-chip';
      chip.dataset.name = agent.name;
      chip.setAttribute('role', 'option');
      chip.setAttribute('aria-selected', 'false');
      chip.title = agent.currently || agent.name;

      const portrait = document.createElement('img');
      portrait.src = agent.portrait;
      portrait.alt = '';
      portrait.width = 32;
      portrait.height = 32;
      portrait.draggable = false;
      portrait.loading = 'lazy';

      const label = document.createElement('span');
      label.textContent = agent.name;

      chip.append(portrait, label);
      chip.addEventListener('click', () => selectAgent(agent.name));
      state.chips.set(agent.name, chip);
      dom.roster.appendChild(chip);
    }

    dom.rosterCount.textContent = `${agents.length} 位`;
  }

  function selectAgent(name, options = {}) {
    const agent = state.agentByName.get(name);
    if (!agent) return;

    state.selectedName = name;
    state.perception.facing = agent.facing || 'south';

    let info = null;
    if (state.scene && state.scene.isReady()) {
      info = state.scene.applySelection(name, { center: Boolean(options.center) });
    }

    renderAgentInfo(agent);
    updateRosterSelection();

    if (info) {
      renderAgentPosition(info.tile, info.address);
    } else {
      const [x, y] = agent.coord;
      renderAgentPosition({ x, y }, agent.home);
    }

    if (!options.silent) showToast(`已选中 ${name}`);
    scrollRosterTo(name);
    if (state.perception.open) updatePerception();
  }

  function stepSelection(delta) {
    if (!state.data || state.data.agents.length === 0) return;
    const agents = state.data.agents;
    let index = agents.findIndex((agent) => agent.name === state.selectedName);
    if (index < 0) index = 0;
    const nextIndex = (index + delta + agents.length) % agents.length;
    selectAgent(agents[nextIndex].name);
  }

  function adjustZoom(delta) {
    state.zoom = clamp(state.zoom + delta, 0.9, 3.5);
    if (state.scene && state.scene.isReady()) {
      state.scene.setZoom(state.zoom);
    }
    updateZoomLabel();
  }

  function resetZoom() {
    state.zoom = state.defaultZoom;
    if (state.scene && state.scene.isReady()) {
      state.scene.setZoom(state.zoom);
    }
    updateZoomLabel();
  }

  function recenterCamera() {
    if (state.scene && state.scene.isReady()) {
      state.scene.recenter();
    }
  }

  function showLoadError(message) {
    dom.loading.classList.add('has-error');
    dom.loadingTitle.textContent = '场景载入失败';
    dom.loadingDetail.textContent = message;
    dom.progressBar.style.width = '100%';
  }

  function bindUi() {
    dom.zoomIn.addEventListener('click', () => adjustZoom(0.15));
    dom.zoomOut.addEventListener('click', () => adjustZoom(-0.15));
    dom.zoomReset.addEventListener('click', resetZoom);
    dom.recenter.addEventListener('click', recenterCamera);
    dom.prevAgent.addEventListener('click', () => stepSelection(-1));
    dom.nextAgent.addEventListener('click', () => stepSelection(1));
    dom.perceptionToggle.addEventListener('click', togglePerception);
    dom.perceptionClose.addEventListener('click', closePerception);
    dom.perceptionRefresh.addEventListener('click', () => updatePerception());
    dom.perceptionCopy.addEventListener('click', copyPerceptionJson);
    dom.perceptionOverlayToggle.addEventListener('click', togglePerceptionOverlay);
    for (const button of dom.radiusButtons) {
      button.addEventListener('click', () =>
        setPerceptionRadius(button.dataset.radius),
      );
    }
    updateZoomLabel();
  }

  function createScene(data) {
    const T = data.tileSize;

    return class ReverieScene extends Phaser.Scene {
      constructor() {
        super({ key: 'reverie' });
        this.sceneReady = false;
        this.selected = null;
        this.selectedName = null;
        this.moving = false;
        this.lastDir = new Map();
        this.agents = new Map();
        this.labels = new Map();
        this.lastRenderedTile = null;
      }

      isReady() {
        return this.sceneReady;
      }

      preload() {
        this.load.crossOrigin = 'anonymous';

        this.load.on('progress', (value) => {
          const percent = Math.round(value * 100);
          dom.progressBar.style.width = `${percent}%`;
          dom.loadingDetail.textContent = `正在载入场景资源… ${percent}%`;
        });

        this.load.on('loaderror', (file) => {
          const source = file && (file.src || file.key || '未知资源');
          console.error('资源载入失败:', source);
          showLoadError(`资源载入失败：${source}`);
        });

        const assets = data.assets || {};
        for (const tileset of assets.tilesets || []) {
          this.load.image(tileset.name, tileset.url);
        }
        this.load.tilemapTiledJSON('scene-map', assets.tilemapUrl);

        for (const agent of data.agents) {
          this.load.atlas(agent.name, agent.texture, assets.spriteFramesUrl);
        }
      }

      create() {
        const map = this.make.tilemap({ key: 'scene-map' });
        const assets = data.assets || {};
        this.map = map;
        this.staticCamera = Boolean(assets.autoZoom);

        const tilesetGroup = (assets.tilesets || [])
          .map((tileset) => map.addTilesetImage(tileset.name, tileset.name))
          .filter(Boolean);

        const renderLayers = Array.isArray(assets.renderLayers) && assets.renderLayers.length
          ? assets.renderLayers
          : map.layers.map((layer) => layer.name);

        this.foregroundLayers = [];
        for (const name of renderLayers) {
          const layer = map.createLayer(name, tilesetGroup, 0, 0);
          if (!layer) {
            console.warn(`地图图层未能创建: ${name}`);
            continue;
          }
          if (name.startsWith('Foreground')) {
            layer.setDepth(2);
            this.foregroundLayers.push(layer);
          }
        }

        // 原始场景中 Collisions 图层使用 blocks 贴图并置于底层，这里不再重复绘制，
        // 碰撞由 server 从 scene.json 的 cln 属性推导后下发。

        this.physics.world.setBounds(0, 0, map.widthInPixels, map.heightInPixels);

        // 用合并后的碰撞矩形生成不可见的静态物理体。
        this.walls = this.physics.add.staticGroup();
        for (const rect of data.collisions) {
          const zone = this.add.zone(
            rect.x * T + (rect.w * T) / 2,
            rect.y * T + (rect.h * T) / 2,
            rect.w * T,
            rect.h * T,
          );
          this.walls.add(zone);
        }

        this.agentGroup = this.physics.add.group({
          collideWorldBounds: true,
          allowGravity: false,
        });
        this.agents = new Map();
        this.labels = new Map();

        for (const agent of data.agents) {
          const [tileX, tileY] = agent.coord;
          const x = clamp(tileX, 0, data.mapWidth - 1) * T + T / 2;
          const y = clamp(tileY, 0, data.mapHeight - 1) * T + T / 2;

          const sprite = this.agentGroup.create(x, y, agent.name, 'down');
          sprite.setDisplaySize(T, T);
          sprite.body.setSize(18, 12);
          sprite.body.setOffset(7, 20);
          sprite.setCollideWorldBounds(true);
          sprite.setInteractive({ useHandCursor: true });
          sprite.setData('agentName', agent.name);

          sprite.on('pointerdown', (pointer) => {
            if (pointer && pointer.event && pointer.event.stopPropagation) {
              pointer.event.stopPropagation();
            }
            selectAgent(agent.name);
          });
          sprite.on('pointerover', () => {
            if (this.selected !== sprite) sprite.setTint(0xe6ffe9);
          });
          sprite.on('pointerout', () => {
            sprite.clearTint();
          });

          this.agents.set(agent.name, sprite);
          this.lastDir.set(agent.name, 'down');

          const label = this.add
            .text(x, y - T / 2 - 4, agent.name, {
              fontFamily:
                '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
              fontSize: '11px',
              color: 'rgba(240,250,242,0.86)',
              backgroundColor: 'rgba(8,14,10,0.55)',
              padding: { x: 5, y: 3 },
            })
            .setOrigin(0.5, 1)
            .setDepth(4);
          if (typeof label.setResolution === 'function') label.setResolution(2);
          // Text 在像素风渲染下会偏大，缩放后配合 2x 分辨率保持清晰。
          label.setScale(0.55);
          this.labels.set(agent.name, label);
        }

        this.physics.add.collider(this.agentGroup, this.walls);

        // 前景层（depth 2）会盖住角色；当选中角色与前景图块重叠时，
        // 用一层半透明“剪影”把角色画在前景之上，避免走到墙后完全消失。
        this.occlusionGhost = this.add
          .sprite(0, 0, data.agents[0].name, 'down')
          .setDisplaySize(T, T)
          .setDepth(2.5)
          .setAlpha(0.45)
          .setTint(0xc8ffd6)
          .setVisible(false);

        for (const agent of data.agents) {
          for (const dir of ['left', 'right', 'up', 'down']) {
            const key = `${agent.name}-${dir}-walk`;
            if (!this.anims.exists(key)) {
              this.anims.create({
                key,
                frames: this.anims.generateFrameNames(agent.name, {
                  prefix: `${dir}-walk.`,
                  start: 0,
                  end: 3,
                  zeroPad: 3,
                }),
                frameRate: 8,
                repeat: -1,
              });
            }
          }
        }

        this.cursors = this.input.keyboard.createCursorKeys();
        this.keys = this.input.keyboard.addKeys({
          w: Phaser.Input.Keyboard.KeyCodes.W,
          a: Phaser.Input.Keyboard.KeyCodes.A,
          s: Phaser.Input.Keyboard.KeyCodes.S,
          d: Phaser.Input.Keyboard.KeyCodes.D,
          shift: Phaser.Input.Keyboard.KeyCodes.SHIFT,
          q: Phaser.Input.Keyboard.KeyCodes.Q,
          e: Phaser.Input.Keyboard.KeyCodes.E,
          p: Phaser.Input.Keyboard.KeyCodes.P,
          h: Phaser.Input.Keyboard.KeyCodes.H,
          esc: Phaser.Input.Keyboard.KeyCodes.ESC,
        });
        this.input.keyboard.addCapture([
          Phaser.Input.Keyboard.KeyCodes.UP,
          Phaser.Input.Keyboard.KeyCodes.DOWN,
          Phaser.Input.Keyboard.KeyCodes.LEFT,
          Phaser.Input.Keyboard.KeyCodes.RIGHT,
          Phaser.Input.Keyboard.KeyCodes.W,
          Phaser.Input.Keyboard.KeyCodes.A,
          Phaser.Input.Keyboard.KeyCodes.S,
          Phaser.Input.Keyboard.KeyCodes.D,
          Phaser.Input.Keyboard.KeyCodes.Q,
          Phaser.Input.Keyboard.KeyCodes.E,
          Phaser.Input.Keyboard.KeyCodes.P,
          Phaser.Input.Keyboard.KeyCodes.H,
          Phaser.Input.Keyboard.KeyCodes.ESC,
          Phaser.Input.Keyboard.KeyCodes.SHIFT,
        ]);

        this.input.on('wheel', (pointer, currentlyOver, deltaX, deltaY) => {
          if (Math.abs(deltaY) < 1) return;
          adjustZoom(deltaY > 0 ? -0.1 : 0.1);
        });

        this.ring = this.add.graphics().setDepth(1);
        this.perceptionGfx = this.add.graphics().setDepth(3).setVisible(false);

        const camera = this.cameras.main;
        if (!this.staticCamera) {
          camera.setBounds(0, 0, map.widthInPixels, map.heightInPixels);
        }
        camera.setZoom(state.zoom);
        camera.setBackgroundColor(assets.cameraBackground || '#0b120e');
        if (this.staticCamera) {
          // 小场景整张地图都在视野里，固定展示全屋，不跟随角色滚动。
          camera.centerOn(map.widthInPixels / 2, map.heightInPixels / 2);
        }

        if (this.staticCamera) {
          this.scale.on('resize', () => {
            if (this.map) {
              this.cameras.main.centerOn(
                this.map.widthInPixels / 2,
                this.map.heightInPixels / 2,
              );
            }
          });
        }

        this.sceneReady = true;
        state.scene = this;
        state.ready = true;

        const initialName = state.selectedName || data.agents[0].name;
        selectAgent(initialName, { center: true, silent: true });

        dom.progressBar.style.width = '100%';
        dom.loadingDetail.textContent = '准备完成';
        window.setTimeout(() => {
          dom.loading.classList.add('is-hidden');
        }, 350);
      }

      applySelection(name, options = {}) {
        if (!this.sceneReady) return null;
        const sprite = this.agents.get(name);
        if (!sprite) return null;

        if (this.selected && this.selected !== sprite) {
          this.selected.body.setVelocity(0, 0);
          this.selected.anims.stop();
          this.selected.setTexture(
            this.selectedName,
            this.lastDir.get(this.selectedName) || 'down',
          );
          this.selected.clearTint();
        }

        this.selected = sprite;
        this.selectedName = name;
        this.moving = false;
        this.lastRenderedTile = null;

        sprite.body.setVelocity(0, 0);
        sprite.anims.stop();
        sprite.setTexture(name, this.lastDir.get(name) || 'down');
        sprite.clearTint();

        this.updateLabelStyles();

        const camera = this.cameras.main;
        if (this.staticCamera && this.map) {
          camera.centerOn(this.map.widthInPixels / 2, this.map.heightInPixels / 2);
        } else {
          if (options.center) camera.centerOn(sprite.x, sprite.y);
          camera.startFollow(sprite, true, 0.14, 0.14);
        }

        const info = this.getSelectedTileInfo();
        if (info) this.lastRenderedTile = info.tile;
        return info;
      }

      updateLabelStyles() {
        for (const [name, label] of this.labels) {
          const selected = name === this.selectedName;
          label.setBackgroundColor(
            selected ? 'rgba(24,84,50,0.92)' : 'rgba(8,14,10,0.55)',
          );
          label.setColor(selected ? '#d6ffdf' : 'rgba(240,250,242,0.86)');
        }
      }

      getSelectedTileInfo() {
        if (!this.selected) return null;
        const sprite = this.selected;
        const tileX = Math.floor(sprite.x / T);
        const tileY = Math.floor((sprite.body.bottom - 1) / T);
        const address = data.addresses[`${tileX},${tileY}`] || null;

        return {
          name: this.selectedName,
          tile: { x: tileX, y: tileY },
          address,
          pixel: { x: Math.round(sprite.x), y: Math.round(sprite.y) },
        };
      }

      refreshSelectedTile() {
        if (!this.selected) return;
        const tileX = Math.floor(this.selected.x / T);
        const tileY = Math.floor((this.selected.body.bottom - 1) / T);
        if (
          this.lastRenderedTile &&
          this.lastRenderedTile.x === tileX &&
          this.lastRenderedTile.y === tileY
        ) {
          return;
        }

        const info = this.getSelectedTileInfo();
        if (!info) return;
        this.lastRenderedTile = info.tile;
        if (info.name === state.selectedName) {
          renderAgentPosition(info.tile, info.address);
          if (state.perception.open) updatePerception();
        }
      }

      getAgentEntities(excludeName) {
        const entities = [];
        for (const [name, sprite] of this.agents) {
          if (name === excludeName) continue;
          const x = Math.floor(sprite.x / T);
          const y = Math.floor((sprite.body.bottom - 1) / T);
          const agent = state.agentByName.get(name);
          entities.push({
            id: name,
            name,
            x,
            y,
            currently: agent ? agent.currently : '',
          });
        }
        return entities;
      }

      drawPerceptionOverlay(result) {
        const graphics = this.perceptionGfx;
        if (!graphics) return;
        graphics.clear();
        if (!state.perception.overlay || !result) {
          graphics.setVisible(false);
          return;
        }
        graphics.setVisible(true);

        const colors = {
          0: 0xffd166,
          1: 0x8ef2a6,
          2: 0x63d8ff,
          3: 0x9d8cff,
          4: 0x7b8a99,
          max: 0xff8fab,
        };
        const seenVisible = new Set();
        for (const tile of result.visible_tiles) {
          const key = `${tile.pos.x},${tile.pos.y}`;
          if (seenVisible.has(key)) continue;
          seenVisible.add(key);
          const color = colors[tile.plv] || colors[String(tile.plv)] || 0x8ef2a6;
          const alpha = tile.dist === 0 ? 0.24 : tile.dist <= 2 ? 0.075 : 0.045;
          graphics.fillStyle(color, alpha);
          graphics.fillRect(tile.pos.x * T, tile.pos.y * T, T, T);
        }
        const seenFiltered = new Set();
        for (const tile of result.debug_filtered) {
          const key = `${tile.pos.x},${tile.pos.y}`;
          if (seenFiltered.has(key)) continue;
          seenFiltered.add(key);
          graphics.fillStyle(0xff4d4d, 0.035);
          graphics.fillRect(tile.pos.x * T, tile.pos.y * T, T, T);
        }

        const { x: centerX, y: centerY } = result.origin.pos;
        const radius = result.radius;
        graphics.lineStyle(2, 0x8ef2a6, 0.32);
        graphics.strokeRect(
          (centerX - radius) * T,
          (centerY - radius) * T,
          (2 * radius + 1) * T,
          (2 * radius + 1) * T,
        );

        const marker = (entry, color, size) => {
          if (!entry || !entry.pos) return;
          const { x: mx, y: my } = entry.pos;
          const px = mx * T + T / 2;
          const py = my * T + T / 2;
          graphics.fillStyle(color, 0.92);
          graphics.fillCircle(px, py, size);
          graphics.lineStyle(1.5, 0x07110b, 0.8);
          graphics.strokeCircle(px, py, size + 1);
        };

        for (const landmark of result.landmarks) {
          marker(landmark, 0xffd166, 4.5);
        }
        for (const entity of result.entities) {
          marker(entity, 0xff8fab, 4);
        }
      }

      clearPerceptionOverlay() {
        if (!this.perceptionGfx) return;
        this.perceptionGfx.clear();
        this.perceptionGfx.setVisible(false);
      }

      updateOcclusionGhost() {
        const ghost = this.occlusionGhost;
        const sprite = this.selected;
        if (!ghost || !sprite || !this.foregroundLayers) {
          if (ghost) ghost.setVisible(false);
          return;
        }

        const half = T / 2;
        const x0 = Math.floor((sprite.x - half) / T);
        const x1 = Math.floor((sprite.x + half - 1) / T);
        const y0 = Math.floor((sprite.y - half) / T);
        const y1 = Math.floor((sprite.y + half - 1) / T);

        let covered = false;
        for (const layer of this.foregroundLayers) {
          for (let y = y0; y <= y1 && !covered; y += 1) {
            for (let x = x0; x <= x1; x += 1) {
              const tile = layer.getTileAt(x, y);
              if (tile && tile.index !== -1) {
                covered = true;
                break;
              }
            }
          }
          if (covered) break;
        }

        if (!covered) {
          ghost.setVisible(false);
          return;
        }

        ghost.setTexture(sprite.texture.key, sprite.frame.name);
        ghost.setPosition(sprite.x, sprite.y);
        ghost.setDisplaySize(T, T);
        ghost.setFlipX(sprite.flipX);
        ghost.setFlipY(sprite.flipY);
        ghost.setVisible(true);
      }

      drawRing(time) {
        if (!this.ring) return;
        this.ring.clear();
        if (!this.selected) return;

        const pulse = 0.55 + 0.25 * Math.sin(time / 260);
        const x = this.selected.x;
        const y = this.selected.y + 14;

        this.ring.fillStyle(0x8ef2a6, 0.08);
        this.ring.fillEllipse(x, y, 36, 15);
        this.ring.lineStyle(2, 0x8ef2a6, pulse);
        this.ring.strokeEllipse(x, y, 36, 15);
      }

      update(time) {
        if (!this.sceneReady) return;

        for (const [name, label] of this.labels) {
          const sprite = this.agents.get(name);
          label.setPosition(sprite.x, sprite.y - T / 2 - 4);
        }

        this.drawRing(time);
        this.updateOcclusionGhost();

        if (Phaser.Input.Keyboard.JustDown(this.keys.p)) togglePerception();
        if (Phaser.Input.Keyboard.JustDown(this.keys.h)) {
          document.body.classList.toggle('hud-hidden');
        }
        if (state.perception.open && Phaser.Input.Keyboard.JustDown(this.keys.esc)) {
          closePerception();
        }

        if (!this.selected) return;

        if (Phaser.Input.Keyboard.JustDown(this.keys.q)) stepSelection(-1);
        if (Phaser.Input.Keyboard.JustDown(this.keys.e)) stepSelection(1);

        let dx = 0;
        let dy = 0;
        if (this.cursors.left.isDown || this.keys.a.isDown) dx -= 1;
        if (this.cursors.right.isDown || this.keys.d.isDown) dx += 1;
        if (this.cursors.up.isDown || this.keys.w.isDown) dy -= 1;
        if (this.cursors.down.isDown || this.keys.s.isDown) dy += 1;

        if (dx !== 0 || dy !== 0) {
          const speed = this.keys.shift.isDown ? RUN_SPEED : WALK_SPEED;
          const length = Math.hypot(dx, dy);
          this.selected.body.setVelocity((dx / length) * speed, (dy / length) * speed);

          let direction;
          if (Math.abs(dx) >= Math.abs(dy)) {
            direction = dx < 0 ? 'left' : 'right';
          } else {
            direction = dy < 0 ? 'up' : 'down';
          }
          this.lastDir.set(this.selectedName, direction);
          state.perception.facing =
            direction === 'left' ? 'west' :
            direction === 'right' ? 'east' :
            direction === 'up' ? 'north' : 'south';

          const animationKey = `${this.selectedName}-${direction}-walk`;
          if (this.anims.exists(animationKey)) {
            this.selected.anims.play(animationKey, true);
          }
          this.moving = true;
        } else {
          this.selected.body.setVelocity(0, 0);
          if (this.moving) {
            this.moving = false;
            this.selected.anims.stop();
            this.selected.setTexture(
              this.selectedName,
              this.lastDir.get(this.selectedName) || 'down',
            );
          }
        }

        this.refreshSelectedTile();
      }

      setZoom(value) {
        if (!this.sceneReady) return;
        this.cameras.main.setZoom(value);
      }

      recenter() {
        if (!this.sceneReady) return;
        const camera = this.cameras.main;
        if (this.staticCamera && this.map) {
          camera.stopFollow();
          camera.centerOn(this.map.widthInPixels / 2, this.map.heightInPixels / 2);
          return;
        }
        if (!this.selected) return;
        camera.centerOn(this.selected.x, this.selected.y);
        camera.startFollow(this.selected, true, 0.14, 0.14);
      }
    };
  }

  function startGame() {
    if (!window.Phaser) {
      showLoadError('Phaser 运行时未能加载，请确认 public/vendor/phaser.min.js 存在。');
      return;
    }

    const ReverieScene = createScene(state.data);

    try {
      state.game = new Phaser.Game({
        type: Phaser.AUTO,
        parent: 'game-container',
        backgroundColor: '#0b120e',
        pixelArt: true,
        roundPixels: true,
        width: window.innerWidth,
        height: window.innerHeight,
        scale: {
          mode: Phaser.Scale.RESIZE,
          autoCenter: Phaser.Scale.CENTER_BOTH,
        },
        physics: {
          default: 'arcade',
          arcade: {
            gravity: { y: 0 },
            debug: false,
          },
        },
        scene: [ReverieScene],
      });
    } catch (err) {
      console.error(err);
      showLoadError(`游戏初始化失败：${err.message}`);
    }
  }

  async function init() {
    bindUi();

    window.__village = {
      getState() {
        const scene = state.scene;
        const info = scene && scene.isReady() ? scene.getSelectedTileInfo() : null;
        return {
          ready: state.ready,
          sceneId: state.sceneId,
          sceneName: state.data ? state.data.name : null,
          selected: state.selectedName,
          tile: info ? info.tile : null,
          pixel: info ? info.pixel : null,
          zoom: scene && scene.isReady() ? scene.cameras.main.zoom : state.zoom,
          agents: state.data ? state.data.agents.length : 0,
          collisionRects: state.data ? state.data.collisions.length : 0,
          map: state.data ? [state.data.mapWidth, state.data.mapHeight] : null,
          perceptionOpen: state.perception.open,
          perceptionRadius: state.perception.radius,
        };
      },
      getData: () => state.data,
      getAgents: () => (state.data ? state.data.agents : []),
      selectAgent,
      stepSelection,
      getScene: () => state.scene,
      getPerception: () => state.perception.result,
      openPerception,
      closePerception,
      togglePerception,
      updatePerception,
      switchScene(id) {
        const url = new URL(window.location.href);
        url.searchParams.set('scene', id);
        window.location.href = url.toString();
      },
    };

    const params = new URLSearchParams(window.location.search);
    const requestedScene = params.get('scene');
    const query = requestedScene ? `?scene=${encodeURIComponent(requestedScene)}` : '';

    try {
      const response = await fetch(`/api/scene${query}`, { cache: 'no-store' });
      if (!response.ok) {
        let detail = '';
        try {
          const errorBody = await response.json();
          detail = errorBody && errorBody.error ? errorBody.error : '';
        } catch {
          // 响应不是 JSON 时使用 HTTP 状态即可。
        }
        throw new Error(detail || `HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!data || !Array.isArray(data.agents) || data.agents.length === 0) {
        throw new Error('场景数据中没有角色');
      }
      if (!data.assets || !data.assets.tilemapUrl) {
        throw new Error('场景数据缺少 tilemapUrl');
      }

      state.data = data;
      state.sceneId = data.id;
      state.agentByName = new Map(data.agents.map((agent) => [agent.name, agent]));
      state.perception.radius =
        Number(data.perception && data.perception.radius) || 7;
      state.perception.facing =
        (state.agentByName.get(state.selectedName) || {}).facing || 'south';
      state.defaultZoom = data.assets.autoZoom
        ? computeFitZoom(data.mapWidth, data.mapHeight, data.tileSize)
        : computeDefaultZoom();
      state.zoom = state.defaultZoom;
      updateZoomLabel();
      updateSceneChrome(data);
      renderSceneSwitcher(data);
      syncRadiusButtons();
      dom.loadingDetail.textContent = `已找到 ${data.agents.length} 位角色，开始载入贴图…`;

      renderRoster(data.agents);
      startGame();
      // 方便自动化/肉眼调试：/?perception=1 会在场景载入后自动打开感知面板。
      if (params.has('perception')) {
        window.setTimeout(() => openPerception(), 900);
      }
    } catch (err) {
      console.error(err);
      showLoadError(`无法载入场景数据：${err.message}`);
    }
  }

  init();
})();
