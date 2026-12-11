/* 玩家页面的交互菜单：只加载语义世界与交互脚本，不包含任何编辑器代码。 */
(function () {
  'use strict';

  const state = {
    data: null,
    sceneJson: null,
    world: null,
    engine: null,
    ready: false,
    loading: false,
    error: null,
    menu: [],
    selectedName: null,
    lastKey: '',
    result: null,
    events: [],
    open: false,
    timer: 0,
  };

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function api() {
    return window.__village || null;
  }

  async function ensureLoaded() {
    if (state.ready || state.loading) return state.ready;
    const village = api();
    if (!village) return false;
    const data = village.getData && village.getData();
    if (!data || !data.assets || !data.assets.semanticUrl) return false;
    state.loading = true;
    try {
      const [sceneResponse, schemaResponse] = await Promise.all([
        fetch(data.assets.semanticUrl, { cache: 'no-store' }),
        fetch(data.assets.schemaUrl, { cache: 'no-store' }),
      ]);
      if (!sceneResponse.ok || !schemaResponse.ok) {
        throw new Error(`语义资源 HTTP ${sceneResponse.status}/${schemaResponse.status}`);
      }
      const sceneJson = await sceneResponse.json();
      const schema = await schemaResponse.json();
      if (!window.SceneAPI || typeof window.SceneAPI.SceneTriggerEngine !== 'function') {
        throw new Error('scene-engine 未加载');
      }
      const agents = new Map();
      for (const agent of data.agents || []) {
        agents.set(agent.name, agent);
      }
      const registry = {
        getAgent(id) { return agents.get(id) || null; },
        getAllAgents() { return [...agents.values()]; },
        hasItem() { return false; },
        consumeItem() { return false; },
        giveItem() { return false; },
      };
      const engine = new window.SceneAPI.SceneTriggerEngine({
        attributeSchema: schema,
        agentRegistry: registry,
        onEvent: (name, payload) => {
          state.events.push({ name, payload, at: Date.now() });
          if (state.events.length > 80) state.events.shift();
        },
      });
      const scriptUrl = data.assets.scriptUrl
        ? `${data.assets.scriptUrl}?v=${Date.now()}`
        : undefined;
      await engine.loadScene(sceneJson, scriptUrl);
      if (data.interactionMeta && engine.world) {
        engine.world.interactionMeta = { ...engine.world.interactionMeta, ...data.interactionMeta };
      }
      state.data = data;
      state.sceneJson = sceneJson;
      state.world = engine.world;
      state.engine = engine;
      state.ready = true;
      return true;
    } catch (err) {
      state.error = err.message;
      console.warn('交互菜单载入失败:', err);
      return false;
    } finally {
      state.loading = false;
    }
  }

  function currentTile() {
    const village = api();
    const scene = village && village.getScene && village.getScene();
    if (!scene || !scene.isReady || !scene.isReady()) return null;
    const info = scene.getSelectedTileInfo && scene.getSelectedTileInfo();
    return info ? info.tile : null;
  }

  function collectMenu(tile) {
    if (!state.world || !tile) return [];
    const items = [];
    const seen = new Set();
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const x = tile.x + dx;
        const y = tile.y + dy;
        if (x < 0 || y < 0 || x >= state.world.width || y >= state.world.height) continue;
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        const tiles = state.world.getTilesAt(x, y).slice().reverse();
        for (const item of tiles) {
          const triggers = Array.isArray(item.attributes && item.attributes.trg) ? item.attributes.trg : [];
          for (const triggerKey of triggers) {
            const key = `${item.id}:${triggerKey}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const meta = (state.world.interactionMeta && state.world.interactionMeta[triggerKey]) || {};
            const actions = Array.isArray(meta.actions) && meta.actions.length
              ? meta.actions
              : [{ action: 'inspect', label: '查看' }];
            items.push({
              key,
              triggerKey,
              tile: item,
              pos: { x, y },
              distance,
              label: meta.label || item.name || item.tileId,
              desc: meta.desc || '',
              actions,
              isHere: distance === 0,
            });
          }
        }
      }
    }
    items.sort((a, b) => {
      if (a.isHere !== b.isHere) return a.isHere ? -1 : 1;
      if (a.distance !== b.distance) return a.distance - b.distance;
      return String(a.label).localeCompare(String(b.label), 'zh-CN');
    });
    return items;
  }

  function buildUi() {
    if (document.getElementById('interaction-toggle')) return;
    const topCenter = document.querySelector('.hud-top-center');
    const button = document.createElement('button');
    button.id = 'interaction-toggle';
    button.type = 'button';
    button.className = 'ghost-btn interaction-toggle';
    button.title = '查看附近可交互内容（F）';
    button.textContent = '交互';
    button.addEventListener('click', () => togglePanel());
    if (topCenter) topCenter.append(button);

    const panel = document.createElement('aside');
    panel.id = 'interaction-panel';
    panel.className = 'panel interaction-panel';
    panel.setAttribute('aria-hidden', 'true');
    panel.innerHTML = `
      <header class="interaction-head">
        <div>
          <span class="eyebrow">Interactions</span>
          <h2>可交互内容</h2>
        </div>
        <button type="button" class="icon-btn" data-interaction-close title="关闭（F）">×</button>
      </header>
      <p class="interaction-hint" id="interaction-hint">走近带交互触发器的物体后，这里会列出可以执行的动作。</p>
      <div id="interaction-menu" class="interaction-menu"></div>
      <section class="interaction-result-wrap">
        <h3>交互结果</h3>
        <div id="interaction-result" class="interaction-result">选择动作后，这里会显示返回值、状态变化和反馈文本。</div>
      </section>
    `;
    document.getElementById('app').append(panel);
    panel.querySelector('[data-interaction-close]').addEventListener('click', () => closePanel());

    window.addEventListener('keydown', (event) => {
      const tag = (event.target && event.target.tagName) || '';
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        togglePanel();
      }
      if (event.key === 'Escape' && state.open) closePanel();
    });
  }

  function togglePanel() {
    state.open = !state.open;
    const panel = document.getElementById('interaction-panel');
    if (panel) {
      panel.classList.toggle('is-open', state.open);
      panel.setAttribute('aria-hidden', String(!state.open));
    }
    if (state.open) {
      update(true);
      setTimeout(() => {
        const first = document.querySelector('#interaction-menu button');
        if (first) first.focus();
      }, 30);
    }
  }

  function closePanel() {
    state.open = false;
    const panel = document.getElementById('interaction-panel');
    if (panel) {
      panel.classList.remove('is-open');
      panel.setAttribute('aria-hidden', 'true');
    }
  }

  function renderMenu() {
    const menuNode = document.getElementById('interaction-menu');
    const hintNode = document.getElementById('interaction-hint');
    const button = document.getElementById('interaction-toggle');
    if (!menuNode) return;
    if (button) {
      button.textContent = state.menu.length ? `交互 ${state.menu.length}` : '交互';
      button.classList.toggle('has-items', state.menu.length > 0);
    }
    if (state.error) {
      hintNode.textContent = `交互载入失败：${state.error}`;
      menuNode.innerHTML = '';
      return;
    }
    if (!state.menu.length) {
      hintNode.textContent = '附近没有可交互内容。走近餐桌、冰箱、床、衣柜等物体再试。';
      menuNode.innerHTML = '';
      return;
    }
    hintNode.textContent = `选中角色附近有 ${state.menu.length} 个可交互内容。`;
    menuNode.innerHTML = state.menu.map((item) => `
      <article class="interaction-group">
        <header>
          <strong>${escapeHtml(item.label)}</strong>
          <em>${item.isHere ? '脚下' : `${item.distance} 格`} · (${item.pos.x}, ${item.pos.y})</em>
        </header>
        ${item.desc ? `<p>${escapeHtml(item.desc)}</p>` : ''}
        <div class="interaction-actions">
          ${item.actions.map((action) => `<button type="button" data-trigger="${escapeHtml(item.triggerKey)}" data-tile="${escapeHtml(item.tile.id)}" data-action="${escapeHtml(action.action)}">${escapeHtml(action.label || action.action)}</button>`).join('')}
        </div>
      </article>
    `).join('');
    for (const buttonNode of menuNode.querySelectorAll('button[data-trigger]')) {
      buttonNode.addEventListener('click', () => {
        const item = state.menu.find((entry) =>
          entry.triggerKey === buttonNode.dataset.trigger && entry.tile.id === buttonNode.dataset.tile);
        if (item) invoke(item, buttonNode.dataset.action);
      });
    }
  }

  async function invoke(item, action) {
    if (!state.engine) return;
    const resultNode = document.getElementById('interaction-result');
    if (resultNode) resultNode.textContent = '执行中…';
    try {
      const seqBefore = state.engine.seq;
      const result = await state.engine.invokeTrigger(item.triggerKey, item.tile.id, state.selectedName, { action });
      state.result = { item, action, result, seqBefore, seqAfter: state.engine.seq, at: Date.now() };
      const feedback = [...state.events].reverse().find((event) => event.name === 'feedback' && event.payload && event.payload.text);
      const text = (result && result.text) || (feedback && feedback.payload.text) || '交互已执行。';
      if (resultNode) {
        resultNode.innerHTML = `
          <p class="interaction-feedback">${escapeHtml(text)}</p>
          <p class="interaction-meta">${escapeHtml(item.label)} · ${escapeHtml(action)} · seq ${seqBefore} → ${state.engine.seq}${state.engine.seq !== seqBefore ? '（状态已改变）' : ''}</p>
          <pre>${escapeHtml(JSON.stringify({ result, events: state.events.slice(-8) }, null, 2))}</pre>
        `;
      }
      showToast(text);
      update(true);
    } catch (err) {
      if (resultNode) resultNode.textContent = `交互失败：${err.message}`;
      showToast(`交互失败：${err.message}`, true);
    }
  }

  function update(force = false) {
    if (!state.ready) {
      ensureLoaded().then(() => {
        if (state.ready) update(true);
        else if (state.error) renderMenu();
      });
      return;
    }
    const village = api();
    if (!village) return;
    const selected = village.getState ? village.getState().selected : null;
    const tile = currentTile();
    const key = `${selected}:${tile ? `${tile.x},${tile.y}` : 'none'}:${state.ready}`;
    if (!force && key === state.lastKey) return;
    state.lastKey = key;
    state.selectedName = selected;
    state.menu = tile ? collectMenu(tile) : [];
    renderMenu();
  }

  function showToast(text, error = false) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = text;
    toast.classList.add('is-visible');
    toast.classList.toggle('is-error', error);
    window.clearTimeout(state.timer);
    state.timer = window.setTimeout(() => {
      toast.classList.remove('is-visible');
      toast.classList.remove('is-error');
    }, 2400);
  }

  function start() {
    buildUi();
    window.setInterval(update, 450);
    update(true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
