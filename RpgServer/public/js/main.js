/* global Phaser */
(function () {
  'use strict';

  const WALK_SPEED = 180;
  const RUN_SPEED = 300;
  const SPRITE_FRAMES_URL = '/assets/village/agents/sprite.json';
  const TILEMAP_URL = '/assets/village/tilemap/tilemap.json';
  const TILEMAP_ASSETS = {
    blocks_1: '/assets/village/tilemap/blocks_1.png',
    walls: '/assets/village/tilemap/Room_Builder_32x32.png',
    interiors_pt1: '/assets/village/tilemap/interiors_pt1.png',
    interiors_pt2: '/assets/village/tilemap/interiors_pt2.png',
    interiors_pt3: '/assets/village/tilemap/interiors_pt3.png',
    interiors_pt4: '/assets/village/tilemap/interiors_pt4.png',
    interiors_pt5: '/assets/village/tilemap/interiors_pt5.png',
    CuteRPG_Field_B: '/assets/village/tilemap/CuteRPG_Field_B.png',
    CuteRPG_Field_C: '/assets/village/tilemap/CuteRPG_Field_C.png',
    CuteRPG_Harbor_C: '/assets/village/tilemap/CuteRPG_Harbor_C.png',
    CuteRPG_Village_B: '/assets/village/tilemap/CuteRPG_Village_B.png',
    CuteRPG_Forest_B: '/assets/village/tilemap/CuteRPG_Forest_B.png',
    CuteRPG_Desert_C: '/assets/village/tilemap/CuteRPG_Desert_C.png',
    CuteRPG_Mountains_B: '/assets/village/tilemap/CuteRPG_Mountains_B.png',
    CuteRPG_Desert_B: '/assets/village/tilemap/CuteRPG_Desert_B.png',
    CuteRPG_Forest_C: '/assets/village/tilemap/CuteRPG_Forest_C.png',
  };

  const dom = {
    loading: document.getElementById('loading'),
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
  };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function computeDefaultZoom() {
    return clamp(window.innerWidth / 1000, 1.35, 2.4);
  }

  const state = {
    data: null,
    agentByName: new Map(),
    chips: new Map(),
    game: null,
    scene: null,
    ready: false,
    selectedName: null,
    zoom: computeDefaultZoom(),
    defaultZoom: computeDefaultZoom(),
    toastTimer: 0,
  };

  function formatAddress(address) {
    if (!Array.isArray(address) || address.length === 0) return '';
    const parts = address[0] === 'the Ville' ? address.slice(1) : address;
    return parts.join(' · ');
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
    updateZoomLabel();
  }

  function createVillageScene(data) {
    const T = data.tileSize;

    return class VillageScene extends Phaser.Scene {
      constructor() {
        super({ key: 'village' });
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

        for (const [key, url] of Object.entries(TILEMAP_ASSETS)) {
          this.load.image(key, url);
        }
        this.load.tilemapTiledJSON('village-map', TILEMAP_URL);

        for (const agent of data.agents) {
          this.load.atlas(agent.name, agent.texture, SPRITE_FRAMES_URL);
        }
      }

      create() {
        const map = this.make.tilemap({ key: 'village-map' });

        const tileset = (tilesetName, imageKey) => map.addTilesetImage(tilesetName, imageKey);
        const collisions = tileset('blocks', 'blocks_1');
        const wallTiles = tileset('Room_Builder_32x32', 'walls');
        const interiors1 = tileset('interiors_pt1', 'interiors_pt1');
        const interiors2 = tileset('interiors_pt2', 'interiors_pt2');
        const interiors3 = tileset('interiors_pt3', 'interiors_pt3');
        const interiors4 = tileset('interiors_pt4', 'interiors_pt4');
        const interiors5 = tileset('interiors_pt5', 'interiors_pt5');
        const fieldB = tileset('CuteRPG_Field_B', 'CuteRPG_Field_B');
        const fieldC = tileset('CuteRPG_Field_C', 'CuteRPG_Field_C');
        const harborC = tileset('CuteRPG_Harbor_C', 'CuteRPG_Harbor_C');
        const villageB = tileset('CuteRPG_Village_B', 'CuteRPG_Village_B');
        const forestB = tileset('CuteRPG_Forest_B', 'CuteRPG_Forest_B');
        const desertC = tileset('CuteRPG_Desert_C', 'CuteRPG_Desert_C');
        const mountainsB = tileset('CuteRPG_Mountains_B', 'CuteRPG_Mountains_B');
        const desertB = tileset('CuteRPG_Desert_B', 'CuteRPG_Desert_B');
        const forestC = tileset('CuteRPG_Forest_C', 'CuteRPG_Forest_C');

        const tilesetGroup = [
          fieldB, fieldC, harborC, villageB, forestB, desertC, mountainsB, desertB,
          forestC, interiors1, interiors2, interiors3, interiors4, interiors5, wallTiles,
        ].filter(Boolean);

        const createLayer = (name, tilesets) => {
          const layer = map.createLayer(name, tilesets, 0, 0);
          if (!layer) console.warn(`地图图层未能创建: ${name}`);
          return layer;
        };

        createLayer('Bottom Ground', tilesetGroup);
        createLayer('Exterior Ground', tilesetGroup);
        createLayer('Exterior Decoration L1', tilesetGroup);
        createLayer('Exterior Decoration L2', tilesetGroup);
        createLayer('Interior Ground', tilesetGroup);
        createLayer('Wall', [fieldC, wallTiles].filter(Boolean));
        createLayer('Interior Furniture L1', tilesetGroup);
        createLayer('Interior Furniture L2 ', tilesetGroup);

        const foregroundL1 = createLayer('Foreground L1', tilesetGroup);
        const foregroundL2 = createLayer('Foreground L2', tilesetGroup);
        if (foregroundL1) foregroundL1.setDepth(2);
        if (foregroundL2) foregroundL2.setDepth(2);

        // 原始场景中 Collisions 图层使用 blocks 贴图并置于底层，这里不再重复绘制，
        // 碰撞由 maze.json 中的 collision 数据生成（见下）。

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
          Phaser.Input.Keyboard.KeyCodes.SHIFT,
        ]);

        this.input.on('wheel', (pointer, currentlyOver, deltaX, deltaY) => {
          if (Math.abs(deltaY) < 1) return;
          adjustZoom(deltaY > 0 ? -0.1 : 0.1);
        });

        this.ring = this.add.graphics().setDepth(1);

        const camera = this.cameras.main;
        camera.setBounds(0, 0, map.widthInPixels, map.heightInPixels);
        camera.setZoom(state.zoom);
        camera.setBackgroundColor('#0b120e');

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
        if (options.center) camera.centerOn(sprite.x, sprite.y);
        camera.startFollow(sprite, true, 0.14, 0.14);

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
        }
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
        if (!this.sceneReady || !this.selected) return;
        const camera = this.cameras.main;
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

    const VillageScene = createVillageScene(state.data);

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
        scene: [VillageScene],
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
          selected: state.selectedName,
          tile: info ? info.tile : null,
          pixel: info ? info.pixel : null,
          zoom: scene && scene.isReady() ? scene.cameras.main.zoom : state.zoom,
          agents: state.data ? state.data.agents.length : 0,
          collisionRects: state.data ? state.data.collisions.length : 0,
        };
      },
      selectAgent,
      stepSelection,
      getScene: () => state.scene,
    };

    try {
      const response = await fetch('/api/scene', { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!data || !Array.isArray(data.agents) || data.agents.length === 0) {
        throw new Error('场景数据中没有角色');
      }

      state.data = data;
      state.agentByName = new Map(data.agents.map((agent) => [agent.name, agent]));
      dom.loadingDetail.textContent = `已找到 ${data.agents.length} 位角色，开始载入贴图…`;

      renderRoster(data.agents);
      startGame();
    } catch (err) {
      console.error(err);
      showLoadError(`无法载入场景数据：${err.message}`);
    }
  }

  init();
})();
