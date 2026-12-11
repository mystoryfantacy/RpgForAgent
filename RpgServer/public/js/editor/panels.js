import { escapeHtml } from './ui.js';

const MODE_LABELS = {
  slice: 'slice 区域',
  map: 'map 逐格',
  enum: 'enum 枚举',
  flat: 'flat 整图',
};

function topDown(list) {
  return [...list].sort((a, b) => b.order - a.order);
}

function colorFor(value) {
  const text = String(value || '');
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return `hsl(${hash % 360} 68% 58%)`;
}

function visibleIcon(visible) {
  return visible === false ? '○' : '●';
}

function field(label, input, wide = false) {
  return `<label class="field${wide ? ' is-wide' : ''}"><span>${escapeHtml(label)}</span>${input}</label>`;
}

function selectOptions(values, selected, { blank = null } = {}) {
  const list = [];
  if (blank !== null) list.push(`<option value="">${escapeHtml(blank)}</option>`);
  for (const value of values) {
    const item = typeof value === 'string' ? { value, label: value } : value;
    list.push(`<option value="${escapeHtml(item.value)}"${String(item.value) === String(selected) ? ' selected' : ''}>${escapeHtml(item.label)}</option>`);
  }
  return list.join('');
}

function attributeEditor(app, scope, id, attributes, { includeTriggers = true } = {}) {
  const doc = app.doc;
  const triggers = Object.keys(doc.scene.triggers);
  const physicsLayers = doc.physicsLayers;
  const currentTriggers = Array.isArray(attributes.trg) ? attributes.trg : [];
  let html = '<div class="form-grid">';
  html += field('碰撞 cln', `<input type="checkbox" data-scope="${scope}" data-id="${escapeHtml(id)}" data-field="cln"${attributes.cln ? ' checked' : ''}>`);
  html += field('可移动 mv', `<input type="checkbox" data-scope="${scope}" data-id="${escapeHtml(id)}" data-field="mv"${attributes.mv ? ' checked' : ''}>`);
  html += field('容器 ctn', `<input type="checkbox" data-scope="${scope}" data-id="${escapeHtml(id)}" data-field="ctn"${attributes.ctn ? ' checked' : ''}>`);
  html += field('感知距离 plv', `<input type="number" min="0" max="4" data-scope="${scope}" data-id="${escapeHtml(id)}" data-field="plv" value="${escapeHtml(attributes.plv ?? 1)}">`);
  html += field('遮挡 blk', `<select data-scope="${scope}" data-id="${escapeHtml(id)}" data-field="blk">${selectOptions(['none', 'h', 'v', 'hv'], attributes.blk || 'none')}</select>`);
  html += field('渲染层 rlayer', `<select data-scope="${scope}" data-id="${escapeHtml(id)}" data-field="rlayer">${selectOptions([1, 2, 3], attributes.rlayer || 1)}</select>`);
  html += field('碰撞层 col', `<select data-scope="${scope}" data-id="${escapeHtml(id)}" data-field="col">${selectOptions(physicsLayers.map((layer) => ({ value: layer.id, label: `${layer.name} (${layer.id})` })), attributes.col || '', { blank: '默认层' })}</select>`);
  html += '</div>';
  if (includeTriggers) {
    html += `<p class="panel-heading" style="margin-top:8px">触发器绑定</p><div class="check-grid">`;
    if (triggers.length === 0) html += '<span class="panel-note">还没有触发器，先在脚本面板创建。</span>';
    for (const key of triggers) {
      html += `<label class="check-chip"><input type="checkbox" data-scope="${scope}" data-id="${escapeHtml(id)}" data-field="trigger" data-trigger="${escapeHtml(key)}"${currentTriggers.includes(key) ? ' checked' : ''}> ${escapeHtml(key)} · ${escapeHtml(doc.scene.triggers[key])}</label>`;
    }
    html += '</div>';
  }
  return html;
}

export function renderPanels(app) {
  renderLayers(app);
  renderAtlas(app);
  renderObjects(app);
  renderSpace(app);
  renderScript(app);
  renderPerception(app);
}

function renderLayers(app) {
  const doc = app.doc;
  const node = document.getElementById('panel-layers');
  if (!node || !doc) return;
  const visual = topDown(doc.visualLayers);
  const semantic = topDown(doc.semanticLayers);
  const physics = topDown(doc.physicsLayers);
  const brushTiles = doc.listTiles().sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const brushTile = doc.getTile(app.brushTileId);
  const brushObject = brushTile ? doc.getObject(brushTile.obj_id) : null;
  const brushGroups = new Map();
  for (const tile of brushTiles) {
    const object = doc.getObject(tile.obj_id);
    const label = object ? object.name : tile.obj_id;
    if (!brushGroups.has(label)) brushGroups.set(label, []);
    brushGroups.get(label).push(tile);
  }
  const brushOptions = [...brushGroups.entries()].map(([label, tiles]) => `
    <optgroup label="${escapeHtml(label)}">
      ${tiles.map((tile) => `<option value="${escapeHtml(tile.id)}"${tile.id === app.brushTileId ? ' selected' : ''}>${escapeHtml(tile.name)} · ${escapeHtml(tile.id)}</option>`).join('')}
    </optgroup>`).join('');
  node.innerHTML = `
    <div class="panel-section semantic-brush-section">
      <h3>语义画笔</h3>
      <p class="panel-sub">语义笔 / 语义填充使用的 tile。这里可以直接选择，或在“物体”面板点击任意 tile 变体。</p>
      <select class="semantic-brush-select" data-scope="brush" data-field="tile" aria-label="选择语义画笔 tile">
        ${brushOptions || '<option value="">还没有 tile 变体</option>'}
      </select>
      <p class="panel-note">当前：${brushTile ? `<strong>${escapeHtml(brushTile.name)}</strong>（${escapeHtml(brushTile.id)}）${brushObject ? ` · ${escapeHtml(brushObject.name)}` : ''}` : '未选择'}</p>
    </div>

    <div class="panel-section">
      <h3>视觉图层 <span class="panel-heading-actions"><button class="mini-btn" data-action="add-visual-layer">＋</button></span></h3>
      <p class="panel-sub">上层在前；下层先绘制，上层覆盖下层。点击选中后可在右侧修改透明度/可见性。</p>
      <div class="layer-list">
        ${visual.map((layer) => `
          <div class="layer-item${layer.id === app.visualLayerId ? ' is-selected' : ''}${layer.visible === false ? ' is-hidden' : ''}" data-action="select-visual-layer" data-id="${layer.id}">
            <span class="layer-swatch" style="background:${colorFor(layer.name)}"></span>
            <span class="layer-name">${escapeHtml(layer.name)}</span>
            <span class="layer-meta">${layer.data.filter(Boolean).length} tile</span>
            <span class="layer-actions">
              <button data-action="toggle-visual-layer" data-id="${layer.id}" title="显示/隐藏">${visibleIcon(layer.visible)}</button>
              <button data-action="move-visual-layer" data-id="${layer.id}" data-delta="1" title="上移">↑</button>
              <button data-action="move-visual-layer" data-id="${layer.id}" data-delta="-1" title="下移">↓</button>
              <button data-action="delete-visual-layer" data-id="${layer.id}" title="删除">×</button>
            </span>
          </div>`).join('') || '<p class="panel-empty">还没有视觉图层</p>'}
      </div>
    </div>

    <div class="panel-section">
      <h3>语义图层 <span class="panel-heading-actions"><button class="mini-btn" data-action="add-semantic-layer">＋</button></span></h3>
      <p class="panel-sub">不同填充方式分属不同图层。感知时从上层到下层扫描；同一格内先看图层顺序，再看图层内 tile 顺序。</p>
      <div class="layer-list">
        ${semantic.map((layer) => {
          const ops = doc.getLayerOps(layer.id).length;
          const overrides = Object.keys(layer.overrides || {}).length;
          return `<div class="layer-item${layer.id === app.semanticLayerId ? ' is-selected' : ''}${layer.visible === false ? ' is-hidden' : ''}" data-action="select-semantic-layer" data-id="${layer.id}">
            <span class="layer-swatch" style="background:${colorFor(layer.id)}"></span>
            <span class="layer-name">${escapeHtml(layer.name)}</span>
            <span class="layer-meta">${MODE_LABELS[layer.mode] || layer.mode} · ${ops} op · ${overrides} override</span>
            <span class="layer-actions">
              <button data-action="toggle-semantic-layer" data-id="${layer.id}" title="显示/隐藏">${visibleIcon(layer.visible)}</button>
              <button data-action="move-semantic-layer" data-id="${layer.id}" data-delta="1" title="上移">↑</button>
              <button data-action="move-semantic-layer" data-id="${layer.id}" data-delta="-1" title="下移">↓</button>
              <button data-action="delete-semantic-layer" data-id="${layer.id}" title="删除">×</button>
            </span>
          </div>`;
        }).join('') || '<p class="panel-empty">还没有语义图层</p>'}
      </div>
    </div>

    <div class="panel-section">
      <h3>物理图层 <span class="panel-heading-actions"><button class="mini-btn" data-action="add-physics-layer">＋</button></span></h3>
      <p class="panel-sub">每个物理层有自己的碰撞关系。形状（矩形/多边形/圆形）与带 cln 的 tile 都会按碰撞矩阵互相阻挡。</p>
      <div class="layer-list">
        ${physics.map((layer) => {
          const shapes = doc.physics.shapes.filter((shape) => shape.layer === layer.id).length;
          return `<div class="layer-item${layer.id === app.physicsLayerId ? ' is-selected' : ''}${layer.visible === false ? ' is-hidden' : ''}" data-action="select-physics-layer" data-id="${layer.id}">
            <span class="layer-swatch" style="background:${layer.color}"></span>
            <span class="layer-name">${escapeHtml(layer.name)}</span>
            <span class="layer-meta">${shapes} shape · ↔ ${layer.collides_with.length}</span>
            <span class="layer-actions">
              <button data-action="toggle-physics-layer" data-id="${layer.id}" title="显示/隐藏">${visibleIcon(layer.visible)}</button>
              <button data-action="move-physics-layer" data-id="${layer.id}" data-delta="1" title="上移">↑</button>
              <button data-action="move-physics-layer" data-id="${layer.id}" data-delta="-1" title="下移">↓</button>
              <button data-action="delete-physics-layer" data-id="${layer.id}" title="删除">×</button>
            </span>
          </div>`;
        }).join('') || '<p class="panel-empty">还没有物理图层</p>'}
      </div>
    </div>

    <div class="panel-section">
      <h3>显示开关</h3>
      ${['visual', 'semantic', 'physics', 'collision', 'grid', 'labels', 'perception'].map((key) => `
        <div class="toggle-row"><label><input type="checkbox" data-scope="overlay" data-field="${key}"${app.overlays[key] ? ' checked' : ''}> ${key === 'visual' ? '视觉地图' : key === 'semantic' ? '语义叠加' : key === 'physics' ? '物理形状' : key === 'collision' ? '碰撞区域' : key === 'grid' ? '网格' : key === 'labels' ? 'tile 名称标签' : '感知探针结果'}</label></div>`).join('')}
    </div>

    <div class="panel-section">
      <h3>场景概览</h3>
      <dl class="inspector-kv">
        <dt>网格</dt><dd>${doc.width} × ${doc.height}</dd>
        <dt>视觉图层</dt><dd>${doc.visualLayers.length}</dd>
        <dt>语义图层</dt><dd>${doc.semanticLayers.length}</dd>
        <dt>物理层</dt><dd>${doc.physicsLayers.length} · ${doc.physics.shapes.length} 形状</dd>
        <dt>object / tile</dt><dd>${Object.keys(doc.scene.objects).length} / ${Object.keys(doc.scene.tiles).length}</dd>
        <dt>触发器</dt><dd>${Object.keys(doc.scene.triggers).length}</dd>
        <dt>空间</dt><dd>${Object.keys(doc.scene.space).length}</dd>
      </dl>
    </div>
  `;
}

function renderAtlas(app) {
  const doc = app.doc;
  const node = document.getElementById('panel-atlas');
  if (!node || !doc) return;
  const tilesets = doc.tilemap.tilesets;
  const selected = doc.tilemap.tilesets.find((tileset) => tileset.name === app.tilesetName) || tilesets[0] || null;
  if (selected && app.tilesetName !== selected.name) app.tilesetName = selected.name;
  if (selected && !app.tilesetDraft) app.loadTilesetDraft();
  const images = (app.project.assets && app.project.assets.images) || [];
  node.innerHTML = `
    <div class="panel-section">
      <h3>图集切分 <span class="panel-heading-actions"><button class="mini-btn" data-action="add-tileset">＋ 添加</button></span></h3>
      <p class="panel-sub">选择图集后，修改 tile 宽高 / 列数 / margin / spacing 即可重新切分；切分结果直接影响 gid 到 tile 的映射。</p>
      <div class="layer-list">
        ${tilesets.map((tileset) => `
          <div class="layer-item${selected && tileset.name === selected.name ? ' is-selected' : ''}" data-action="select-tileset" data-name="${escapeHtml(tileset.name)}">
            <span class="layer-swatch" style="background:${colorFor(tileset.name)}"></span>
            <span class="layer-name">${escapeHtml(tileset.name)}</span>
            <span class="layer-meta">${tileset.tilewidth}×${tileset.tileheight} · ${tileset.columns}列 · gid ${tileset.firstgid}</span>
          </div>`).join('') || '<p class="panel-empty">还没有图集。点击“添加”从素材库选择图片。</p>'}
      </div>
    </div>
    ${selected ? `
      <div class="panel-section">
        <h3>${escapeHtml(selected.name)}</h3>
        <div class="atlas-viewport" id="atlas-viewport"><canvas id="atlas-canvas"></canvas></div>
        <div class="atlas-meta">
          <span>图片 ${selected.imagewidth}×${selected.imageheight}</span>
          <span>tile ${selected.tilewidth}×${selected.tileheight}</span>
          <span>${selected.tilecount} tiles</span>
        </div>
        <div class="brush-preview">
          <canvas id="brush-preview-canvas" width="32" height="32"></canvas>
          <div class="brush-info" id="brush-info">当前画笔：${app.brushGid ? `gid ${app.brushGid}` : '未选择'}</div>
        </div>
        <div class="form-grid" style="margin-top:8px">
          ${field('名称', `<input data-scope="tileset" data-id="${escapeHtml(selected.name)}" data-field="name" value="${escapeHtml(selected.name)}">`)}
          ${field('图片', `<select data-scope="tileset" data-id="${escapeHtml(selected.name)}" data-field="url">${selectOptions(images.map((image) => ({ value: image.url, label: image.path })), selected.url, { blank: '选择素材图片' })}</select>`, true)}
          ${field('tile 宽', `<input type="number" min="1" data-scope="tileset" data-id="${escapeHtml(selected.name)}" data-field="tilewidth" value="${selected.tilewidth}">`)}
          ${field('tile 高', `<input type="number" min="1" data-scope="tileset" data-id="${escapeHtml(selected.name)}" data-field="tileheight" value="${selected.tileheight}">`)}
          ${field('列数', `<input type="number" min="1" data-scope="tileset" data-id="${escapeHtml(selected.name)}" data-field="columns" value="${selected.columns}">`)}
          ${field('margin', `<input type="number" min="0" data-scope="tileset" data-id="${escapeHtml(selected.name)}" data-field="margin" value="${selected.margin}">`)}
          ${field('spacing', `<input type="number" min="0" data-scope="tileset" data-id="${escapeHtml(selected.name)}" data-field="spacing" value="${selected.spacing}">`)}
          ${field('firstgid', `<input type="number" min="1" data-scope="tileset" data-id="${escapeHtml(selected.name)}" data-field="firstgid" value="${selected.firstgid}">`)}
        </div>
        <div class="script-toolbar">
          <button class="mini-btn is-accent" data-action="apply-tileset" data-name="${escapeHtml(selected.name)}">应用切分</button>
          <button class="mini-btn is-danger" data-action="remove-tileset" data-name="${escapeHtml(selected.name)}">删除图集</button>
          <button class="mini-btn" data-action="fit-atlas">适配预览</button>
        </div>
        <p class="panel-note">提示：切分后点击图集里的任意 tile 会把它设为视觉画笔。视觉画笔只在当前视觉图层上绘制。</p>
      </div>` : ''}
  `;
}

function renderObjects(app) {
  const doc = app.doc;
  const node = document.getElementById('panel-objects');
  if (!node || !doc) return;
  const objects = doc.listObjects();
  const tiles = doc.listTiles();
  const object = doc.getObject(app.selectedObjectId) || null;
  const tile = doc.getTile(app.selectedTileId) || null;
  const selectedObjectId = object ? app.selectedObjectId : (objects[0] && objects[0].id);
  const selectedTileId = tile ? app.selectedTileId : (tiles[0] && tiles[0].id);
  const effectiveObject = doc.getObject(selectedObjectId);
  const effectiveTile = doc.getTile(selectedTileId);
  node.innerHTML = `
    <div class="panel-section">
      <h3>物体原型 <span class="panel-heading-actions"><button class="mini-btn" data-action="add-object">＋</button></span></h3>
      <p class="panel-sub">原型定义共享属性；tile 变体引用原型并可覆盖属性。碰撞 tile 必须声明 col 碰撞层。</p>
      <div class="list-scroll">
        ${objects.map((item) => `
          <button type="button" class="list-item${item.id === selectedObjectId ? ' is-selected' : ''}" data-action="select-object" data-id="${item.id}">
            <span class="item-main">${escapeHtml(item.name)}</span>
            <span class="item-sub">${item.id}${item.attributes && item.attributes.cln ? ' · cln' : ''}${item.attributes && item.attributes.col ? ` · ${item.attributes.col}` : ''}</span>
          </button>`).join('') || '<p class="panel-empty">还没有物体原型</p>'}
      </div>
      ${effectiveObject ? `
        <div class="form-grid" style="margin-top:8px">
          ${field('名称', `<input data-scope="object" data-id="${selectedObjectId}" data-field="name" value="${escapeHtml(effectiveObject.name)}">`, true)}
          ${field('备注', `<textarea data-scope="object" data-id="${selectedObjectId}" data-field="notes">${escapeHtml((effectiveObject.notes || []).join('\n'))}</textarea>`, true)}
        </div>
        ${attributeEditor(app, 'object', selectedObjectId, { ...doc.schemaDefaults, ...(effectiveObject.attributes || {}) })}
        <div class="script-toolbar">
          <button class="mini-btn is-danger" data-action="delete-object" data-id="${selectedObjectId}">删除原型</button>
        </div>` : ''}
    </div>

    <div class="panel-section">
      <h3>tile 变体 <span class="panel-heading-actions"><button class="mini-btn" data-action="add-tile">＋</button></span></h3>
      <p class="panel-sub">tile 是放置到语义网格的实例原型，可覆盖 object 属性。</p>
      <div class="list-scroll">
        ${tiles.map((item) => `
          <button type="button" class="list-item${item.id === selectedTileId ? ' is-selected' : ''}" data-action="select-tile-def" data-id="${item.id}">
            <span class="item-main">${escapeHtml(item.name)}</span>
            <span class="item-sub">${item.id} → ${item.obj_id}${item.attributes && item.attributes.cln ? ' · cln' : ''} · 点击即设为画笔</span>
          </button>`).join('') || '<p class="panel-empty">还没有 tile 变体</p>'}
      </div>
      ${effectiveTile ? `
        <div class="form-grid" style="margin-top:8px">
          ${field('原型 object', `<select data-scope="tile" data-id="${selectedTileId}" data-field="obj_id">${selectOptions(objects.map((item) => ({ value: item.id, label: `${item.name} (${item.id})` })), effectiveTile.obj_id)}</select>`, true)}
          ${field('所属空间 area', `<select data-scope="tile" data-id="${selectedTileId}" data-field="area">${selectOptions(doc.listSpaces().map((space) => ({ value: space.id, label: space.path.join(' · ') })), effectiveTile.area)}</select>`, true)}
          ${field('affordances', `<input data-scope="tile" data-id="${selectedTileId}" data-field="affordances" value="${escapeHtml((effectiveTile.affordances || []).join(','))}" placeholder="mark, ...">`, true)}
        </div>
        <div class="check-grid" style="margin:6px 0 8px">
          <label class="check-chip"><input type="checkbox" data-scope="tile" data-id="${selectedTileId}" data-field="mark"${(effectiveTile.affordances || []).includes('mark') ? ' checked' : ''}> mark 可定位</label>
          <label class="check-chip"><input type="checkbox" data-scope="tile" data-id="${selectedTileId}" data-field="cln"${doc.tileAttributes(selectedTileId).cln ? ' checked' : ''}> 覆盖 cln=${doc.tileAttributes(selectedTileId).cln ? 'true' : 'false'}</label>
        </div>
        <div class="script-toolbar">
          <button class="mini-btn is-accent" data-action="use-tile-as-brush" data-id="${selectedTileId}">设为语义画笔</button>
          <button class="mini-btn is-danger" data-action="delete-tile-def" data-id="${selectedTileId}">删除变体</button>
        </div>
        ${attributeEditor(app, 'tile', selectedTileId, doc.tileAttributes(selectedTileId))}
      ` : ''}
    </div>
  `;
}

function renderSpace(app) {
  const doc = app.doc;
  const node = document.getElementById('panel-space');
  if (!node || !doc) return;
  const spaces = doc.listSpaces();
  const selected = doc.listSpaces().find((space) => space.id === app.selectedSpaceId) || spaces[0] || null;
  if (selected && app.selectedSpaceId !== selected.id) app.selectedSpaceId = selected.id;
  const cell = app.selectedCell;
  const cellArea = cell ? doc.cellArea(cell.x, cell.y) : null;
  node.innerHTML = `
    <div class="panel-section">
      <h3>空间树 <span class="panel-heading-actions"><button class="mini-btn" data-action="add-space">＋</button></span></h3>
      <p class="panel-sub">space 是可嵌套的区域树。语义 tile 可以归属空间；单格也可以用 cell_areas 覆盖归属。</p>
      <div class="layer-list">
        ${spaces.map((space) => `
          <div class="layer-item${space.id === app.selectedSpaceId ? ' is-selected' : ''}" data-action="select-space" data-id="${space.id}">
            <span class="layer-name" style="padding-left:${Math.max(0, space.path.length - 1) * 9}px">${escapeHtml(space.path.join(' · '))}</span>
            <span class="layer-meta">${space.id}</span>
          </div>`).join('')}
      </div>
    </div>
    ${selected ? `
      <div class="panel-section">
        <h3>${escapeHtml(selected.name)}</h3>
        <div class="form-grid">
          ${field('名称', `<input data-scope="space" data-id="${selected.id}" data-field="name" value="${escapeHtml(selected.name)}">`, true)}
          ${field('父级', `<select data-scope="space" data-id="${selected.id}" data-field="parentId">${selectOptions(spaces.filter((space) => space.id !== selected.id).map((space) => ({ value: space.id, label: space.path.join(' · ') })), selected.parent || '', { blank: '（根空间）' })}</select>`, true)}
        </div>
        <div class="script-toolbar">
          <button class="mini-btn is-danger" data-action="delete-space" data-id="${selected.id}">删除空间</button>
        </div>
      </div>` : ''}
    ${cell ? `
      <div class="panel-section">
        <h3>选中格 (${cell.x}, ${cell.y})</h3>
        <div class="form-grid">
          ${field('单格空间覆盖', `<select data-scope="cell" data-x="${cell.x}" data-y="${cell.y}" data-field="area">${selectOptions(spaces.map((space) => ({ value: space.id, label: space.path.join(' · ') })), cellArea || '', { blank: '（自动：取 tile 的 area）' })}</select>`, true)}
        </div>
        <p class="panel-note">当前解析结果：${escapeHtml(doc.getCellStack(cell.x, cell.y).map((item) => item.areaPath.join('·')).filter(Boolean).slice(-1)[0] || '未指定')}</p>
        <div class="script-toolbar">
          <button class="mini-btn" data-action="clear-cell-area">清除单格覆盖</button>
        </div>
      </div>` : '<p class="panel-empty">在画布上选择一个格子后，可设置单格空间覆盖。</p>'}
  `;
}

function renderScript(app) {
  const doc = app.doc;
  const node = document.getElementById('panel-script');
  if (!node || !doc) return;
  const triggers = Object.entries(doc.scene.triggers);
  const functions = doc.listScriptFunctions();
  const agents = doc.agents.map((agent) => ({ value: agent.name, label: agent.name }));
  node.innerHTML = `
    <div class="panel-section">
      <h3>交互脚本 <span class="panel-heading-actions"><button class="mini-btn" data-action="validate-script">校验</button></span></h3>
      <p class="panel-sub">脚本导出 default { fn(context, tile, agent, payload) }。场景 JSON 只声明触发器键到函数名的映射。</p>
      <div class="script-editor-wrap">
        <textarea id="script-text" spellcheck="false" data-scope="script">${escapeHtml(doc.script)}</textarea>
      </div>
      <div class="script-toolbar">
        <button class="mini-btn is-accent" data-action="validate-script">编译并校验</button>
        <button class="mini-btn" data-action="format-script">统计函数</button>
      </div>
      <p class="panel-note" id="script-functions">检测到的函数：${escapeHtml(functions.join(', ') || '（未检测到）')}</p>
    </div>

    <div class="panel-section">
      <h3>触发器 <span class="panel-heading-actions"><button class="mini-btn" data-action="add-trigger">＋</button></span></h3>
      <p class="panel-sub">触发器由 tile/object 的 attributes.trg 引用；interaction_meta 决定预览菜单里的标题和交互项。</p>
      <div class="trigger-table">
        ${triggers.map(([key, fn]) => {
          const meta = doc.scene.interaction_meta[key] || {};
          const actions = (meta.actions || []).map((action) => action.label || action.action).join(' / ');
          return `<div class="trigger-row">
            <code>${escapeHtml(key)}</code>
            <span class="trigger-fn">${escapeHtml(fn)}</span>
            <span class="trigger-label">${escapeHtml(meta.label || '')}${actions ? ` · ${escapeHtml(actions)}` : ''}</span>
            <button class="mini-btn" data-action="edit-trigger" data-id="${escapeHtml(key)}">编辑</button>
            <button class="mini-btn is-danger" data-action="delete-trigger" data-id="${escapeHtml(key)}">×</button>
          </div>`;
        }).join('') || '<p class="panel-empty">还没有触发器</p>'}
      </div>
    </div>

    <div class="panel-section">
      <h3>测试触发器</h3>
      <div class="script-test">
        <div class="form-grid">
          ${field('触发器', `<select id="test-trigger">${selectOptions(triggers.map(([key, fn]) => ({ value: key, label: `${key} → ${fn}` })), triggers[0] && triggers[0][0])}</select>`, true)}
          ${field('角色', `<select id="test-agent">${selectOptions(agents, agents[0] && agents[0].value)}</select>`, true)}
          ${field('动作 action', `<input id="test-action" value="inspect" placeholder="inspect / open / sit ...">`, true)}
        </div>
        <div class="script-toolbar">
          <button class="mini-btn is-accent" data-action="run-script-test">执行测试</button>
        </div>
        <div class="script-result" id="script-result">选择触发器后执行，结果、状态变化和 emit 事件会显示在这里。</div>
      </div>
    </div>
  `;
}

function renderPerception(app) {
  const doc = app.doc;
  const node = document.getElementById('panel-perception');
  if (!node || !doc) return;
  const probe = app.probe;
  const result = probe.result;
  const facings = [
    { value: 'north', label: '北 north' },
    { value: 'east', label: '东 east' },
    { value: 'south', label: '南 south' },
    { value: 'west', label: '西 west' },
  ];
  node.innerHTML = `
    <div class="panel-section">
      <h3>感知探针</h3>
      <p class="panel-sub">在画布上用“探针”工具点击格子，或直接输入坐标。感知会读取当前语义图层顺序、tile 垂直遮挡、水平视线和 plv 距离规则。</p>
      <div class="form-grid">
        ${field('X', `<input type="number" id="probe-x" value="${probe.x}">`)}
        ${field('Y', `<input type="number" id="probe-y" value="${probe.y}">`)}
        ${field('朝向', `<select id="probe-facing">${selectOptions(facings, probe.facing)}</select>`)}
        ${field('半径', `<input type="number" min="1" max="20" id="probe-radius" value="${probe.radius}">`)}
      </div>
      <div class="script-toolbar">
        <button class="mini-btn is-accent" data-action="run-probe">计算感知</button>
        <button class="mini-btn" data-action="toggle-probe-visible">${probe.visible ? '隐藏探针' : '显示探针'}</button>
      </div>
      ${result ? `
        <div class="perception-result">
          <div class="perception-stat-row">
            <span class="perception-chip">可见格 ${result.stats.visible_cells}/${result.stats.cells_total}</span>
            <span class="perception-chip">遮挡 ${result.stats.occluded_cells}</span>
            <span class="perception-chip">tile ${result.stats.visible_tiles}</span>
            <span class="perception-chip">地标 ${result.stats.landmarks}</span>
            <span class="perception-chip">半径 ${result.radius}</span>
          </div>
          <pre class="perception-text">${escapeHtml(result.text)}</pre>
          <h4 class="panel-heading" style="margin-top:8px">可定位</h4>
          <ul class="perception-mini-list">${result.landmarks.map((item) => `<li>${escapeHtml(item.name)} · ${escapeHtml(item.rel_dir)} ${item.dist}格</li>`).join('') || '<li>无</li>'}</ul>
          <h4 class="panel-heading" style="margin-top:8px">被遮挡 / 过滤</h4>
          <ul class="perception-mini-list">${result.debug_filtered.slice(0, 24).map((item) => `<li>${escapeHtml(item.name || item.tile_id)} · ${escapeHtml(item.reason)} · (${item.pos.x}, ${item.pos.y})</li>`).join('') || '<li>无</li>'}</ul>
        </div>` : '<p class="panel-empty">还没有感知结果。设置探针后点击“计算感知”。</p>'}
    </div>
  `;
}

export function renderInspector(app) {
  const doc = app.doc;
  const node = document.getElementById('inspector');
  if (!node || !doc) return;
  const cell = app.selectedCell;
  const shape = doc.physics.shapes.find((item) => item.id === app.selectedShapeId) || null;
  const semanticLayer = doc.getSemanticLayer(app.semanticLayerId);
  const visualLayer = doc.getVisualLayer(app.visualLayerId);
  const physicsLayer = doc.getPhysicsLayer(app.physicsLayerId);
  const parts = [];

  parts.push(`
    <div class="inspector-section">
      <h3>当前操作</h3>
      <dl class="inspector-kv">
        <dt>工具</dt><dd>${escapeHtml(toolName(app.tool))}</dd>
        <dt>视觉图层</dt><dd>${escapeHtml(visualLayer ? visualLayer.name : '—')}</dd>
        <dt>语义图层</dt><dd>${escapeHtml(semanticLayer ? semanticLayer.name : '—')}</dd>
        <dt>物理图层</dt><dd>${escapeHtml(physicsLayer ? physicsLayer.name : '—')}</dd>
        <dt>画笔</dt><dd>${app.brushTileId ? `语义 ${escapeHtml(doc.tileName(app.brushTileId))} (${escapeHtml(app.brushTileId)})` : '语义 —'}${app.brushGid ? `<br>视觉 gid ${app.brushGid}` : ''}</dd>
      </dl>
      ${app.readOnly ? '<p class="panel-note" style="color:#ffaea8">当前场景为只读。预览不受影响；修改需要编辑器权限。</p>' : ''}
    </div>`);

  if (cell) {
    const stack = doc.getCellStack(cell.x, cell.y);
    const topDownStack = [...stack].reverse();
    const groups = new Map();
    for (const item of stack) {
      if (!groups.has(item.layerId)) groups.set(item.layerId, []);
      groups.get(item.layerId).push(item);
    }
    const area = doc.cellArea(cell.x, cell.y);
    const path = area ? doc.scene.space[area] : null;
    parts.push(`
      <div class="inspector-section">
        <h3>格子 (${cell.x}, ${cell.y}) <span>${stack.length} tile</span></h3>
        <dl class="inspector-kv">
          <dt>空间</dt><dd>${escapeHtml(area ? doc.listSpaces().find((space) => space.id === area).path.join(' · ') : (path ? path.join(' · ') : '自动'))}</dd>
          <dt>碰撞</dt><dd>${stack.some((item) => item.attributes && item.attributes.cln) ? '<span class="tag is-danger">cln</span>' : '—'}</dd>
          <dt>遮挡</dt><dd>${stack.some((item) => /[hv]/.test(String(item.attributes && item.attributes.blk || ''))) ? String(stack.filter((item) => /[hv]/.test(String(item.attributes && item.attributes.blk || ''))).map((item) => item.attributes.blk).join('/')) : '—'}</dd>
        </dl>
        <div class="stack-list" style="margin-top:7px">
          ${topDown(doc.topDownSemanticLayers()).map((layer) => {
            const items = (groups.get(layer.id) || []).slice().reverse();
            return `<div class="stack-group">
              <div class="stack-group-head"><strong>${escapeHtml(layer.name)}</strong><span>${MODE_LABELS[layer.mode]} · ${items.length}</span></div>
              ${items.length ? items.map((item) => `
                <div class="stack-tile">
                  <span class="stack-index">${item.index}</span>
                  <span class="stack-name">${escapeHtml(item.name)} <span class="item-sub">${escapeHtml(item.tileId)}</span></span>
                  <span class="stack-actions">
                    <button data-action="cell-tile-up" data-layer="${item.layerId}" data-index="${item.index}" title="上移">↑</button>
                    <button data-action="cell-tile-down" data-layer="${item.layerId}" data-index="${item.index}" title="下移">↓</button>
                    <button data-action="cell-tile-remove" data-layer="${item.layerId}" data-index="${item.index}" title="移除">×</button>
                  </span>
                </div>`).join('') : '<div class="stack-empty">该图层在此格没有 tile</div>'}
            </div>`;
          }).join('')}
        </div>
        <div class="script-toolbar">
          <button class="mini-btn is-accent" data-action="paint-brush-here">放置画笔</button>
          <button class="mini-btn" data-action="probe-here">设为探针</button>
        </div>
      </div>`);
  } else {
    parts.push('<div class="inspector-section"><h3>格子</h3><p class="inspector-empty">在画布上点击一个格子查看它的语义栈、空间归属和碰撞信息。</p></div>');
  }

  if (semanticLayer) {
    const overrides = Object.keys(semanticLayer.overrides || {}).length;
    parts.push(`
      <div class="inspector-section">
        <h3>语义图层 · ${escapeHtml(semanticLayer.name)}</h3>
        <div class="form-grid">
          ${field('名称', `<input data-scope="semantic-layer" data-id="${semanticLayer.id}" data-field="name" value="${escapeHtml(semanticLayer.name)}">`, true)}
          ${field('可见', `<input type="checkbox" data-scope="semantic-layer" data-id="${semanticLayer.id}" data-field="visible"${semanticLayer.visible !== false ? ' checked' : ''}>`)}
          ${field('填充方式', `<input value="${escapeHtml(MODE_LABELS[semanticLayer.mode])}" disabled>`)}
        </div>
        <p class="panel-note">${doc.getLayerOps(semanticLayer.id).length} 个填充操作 · ${overrides} 个单格覆盖。覆盖用于在不破坏 slice 规则的情况下修改单格 tile 栈。</p>
        <div class="script-toolbar">
          <button class="mini-btn" data-action="add-slice-op">＋ slice</button>
          <button class="mini-btn" data-action="add-map-op">＋ map</button>
          <button class="mini-btn" data-action="clear-layer-overrides">清除覆盖</button>
        </div>
      </div>`);
  }

  if (visualLayer) {
    parts.push(`
      <div class="inspector-section">
        <h3>视觉图层 · ${escapeHtml(visualLayer.name)}</h3>
        <div class="form-grid">
          ${field('名称', `<input data-scope="visual-layer" data-id="${visualLayer.id}" data-field="name" value="${escapeHtml(visualLayer.name)}">`, true)}
          ${field('不透明度', `<input type="number" min="0" max="1" step="0.05" data-scope="visual-layer" data-id="${visualLayer.id}" data-field="opacity" value="${visualLayer.opacity}">`)}
          ${field('可见', `<input type="checkbox" data-scope="visual-layer" data-id="${visualLayer.id}" data-field="visible"${visualLayer.visible !== false ? ' checked' : ''}>`)}
        </div>
      </div>`);
  }

  if (physicsLayer) {
    const others = doc.physicsLayers.filter((layer) => layer.id !== physicsLayer.id);
    parts.push(`
      <div class="inspector-section">
        <h3>物理图层 · ${escapeHtml(physicsLayer.name)}</h3>
        <div class="form-grid">
          ${field('名称', `<input data-scope="physics-layer" data-id="${physicsLayer.id}" data-field="name" value="${escapeHtml(physicsLayer.name)}">`, true)}
          ${field('颜色', `<input type="color" data-scope="physics-layer" data-id="${physicsLayer.id}" data-field="color" value="${physicsLayer.color}">`)}
          ${field('可见', `<input type="checkbox" data-scope="physics-layer" data-id="${physicsLayer.id}" data-field="visible"${physicsLayer.visible !== false ? ' checked' : ''}>`)}
        </div>
        <p class="panel-heading" style="margin-top:8px">碰撞矩阵</p>
        <div class="check-grid">
          ${others.map((other) => `<label class="check-chip"><input type="checkbox" data-scope="physics-layer" data-id="${physicsLayer.id}" data-field="collides_with" data-other="${other.id}"${physicsLayer.collides_with.includes(other.id) ? ' checked' : ''}> ${escapeHtml(other.name)}</label>`).join('') || '<span class="panel-note">只有一个物理层，默认与自身碰撞。</span>'}
        </div>
        <p class="panel-note">只有勾选为碰撞关系的物理层之间，形状和 cln tile 才会互相阻挡。</p>
      </div>`);
  }

  if (shape) {
    parts.push(`
      <div class="inspector-section">
        <h3>物理形状 · ${escapeHtml(shape.id)}</h3>
        <div class="form-grid">
          ${field('名称', `<input data-scope="shape" data-id="${shape.id}" data-field="name" value="${escapeHtml(shape.name || '')}">`, true)}
          ${field('物理层', `<select data-scope="shape" data-id="${shape.id}" data-field="layer">${selectOptions(doc.physicsLayers.map((layer) => ({ value: layer.id, label: layer.name })), shape.layer)}</select>`)}
          ${field('类型', `<input value="${escapeHtml(shape.type)}" disabled>`)}
          ${field('启用', `<input type="checkbox" data-scope="shape" data-id="${shape.id}" data-field="enabled"${shape.enabled !== false ? ' checked' : ''}>`)}
          ${shape.type === 'rect' ? `
            ${field('X', `<input type="number" step="0.1" data-scope="shape" data-id="${shape.id}" data-field="x" value="${shape.x}">`)}
            ${field('Y', `<input type="number" step="0.1" data-scope="shape" data-id="${shape.id}" data-field="y" value="${shape.y}">`)}
            ${field('宽', `<input type="number" step="0.1" data-scope="shape" data-id="${shape.id}" data-field="w" value="${shape.w}">`)}
            ${field('高', `<input type="number" step="0.1" data-scope="shape" data-id="${shape.id}" data-field="h" value="${shape.h}">`)}
          ` : ''}
          ${shape.type === 'circle' ? `
            ${field('X', `<input type="number" step="0.1" data-scope="shape" data-id="${shape.id}" data-field="x" value="${shape.x}">`)}
            ${field('Y', `<input type="number" step="0.1" data-scope="shape" data-id="${shape.id}" data-field="y" value="${shape.y}">`)}
            ${field('半径', `<input type="number" min="0.1" step="0.1" data-scope="shape" data-id="${shape.id}" data-field="radius" value="${shape.radius}">`)}
          ` : ''}
        </div>
        ${shape.type === 'polygon' ? `<p class="panel-note">顶点：${shape.points.map((point) => `(${point[0].toFixed(1)}, ${point[1].toFixed(1)})`).join(' → ')}</p>` : ''}
        <div class="script-toolbar">
          <button class="mini-btn is-danger" data-action="delete-shape" data-id="${shape.id}">删除形状</button>
        </div>
      </div>`);
  }

  parts.push(`
    <div class="inspector-section">
      <h3>场景配置</h3>
      <div class="form-grid">
        ${field('名称', `<input data-scope="config" data-field="name" value="${escapeHtml(doc.config.name)}">`, true)}
        ${field('副标题', `<input data-scope="config" data-field="subtitle" value="${escapeHtml(doc.config.subtitle || '')}">`, true)}
        ${field('描述', `<textarea data-scope="config" data-field="description">${escapeHtml(doc.config.description || '')}</textarea>`, true)}
        ${field('感知半径', `<input type="number" min="1" max="20" data-scope="config" data-field="perception.radius" value="${doc.config.perception.radius}">`)}
      </div>
    </div>`);

  node.innerHTML = parts.join('');
  bindPanelHelpers(app);
}

function bindPanelHelpers(app) {
  // 图集画布在 renderAtlas 之后异步绑定。
  if (app.activePanel === 'atlas') {
    window.requestAnimationFrame(() => app.bindAtlasCanvas());
  }
  const textarea = document.getElementById('script-text');
  if (textarea && app.activePanel === 'script') {
    textarea.addEventListener('input', () => {
      app.doc.setScript(textarea.value);
      app.markDirty('脚本已修改');
    });
  }
}

function toolName(tool) {
  const names = {
    select: '选择',
    'visual-pen': '视觉画笔',
    'visual-rect': '视觉矩形',
    'visual-fill': '视觉填充',
    'visual-erase': '视觉擦除',
    'semantic-pen': '语义 tile 放置',
    'semantic-rect': '语义矩形',
    'physics-rect': '物理矩形',
    'physics-polygon': '物理多边形',
    'physics-circle': '物理圆形',
    'physics-select': '选择物理形状',
    probe: '感知探针',
  };
  return names[tool] || tool;
}
