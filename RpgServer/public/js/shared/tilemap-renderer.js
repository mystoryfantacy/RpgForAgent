/**
 * 视觉地图渲染器（Canvas 2D）
 * ------------------------------------------------------------
 * 编辑器画布、草稿预览和玩家预览共用同一套 tilemap 绘制逻辑。
 * 输入是 Tiled 兼容的 tilemap JSON + 场景 config 里的 tileset URL 列表。
 */

const GID_MASK = 0x1fffffff;
const FLIP_H = 0x80000000;
const FLIP_V = 0x40000000;
const FLIP_D = 0x20000000;

const imageCache = new Map();

function loadImage(url) {
  if (!url) return Promise.reject(new Error('缺少图片 URL'));
  if (imageCache.has(url)) return imageCache.get(url);
  const promise = new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`图片载入失败: ${url}`));
    image.src = url;
  });
  imageCache.set(url, promise);
  return promise;
}

function tilesetSource(configTilesets, name) {
  const list = Array.isArray(configTilesets) ? configTilesets : [];
  const item = list.find((tileset) => tileset && tileset.name === name);
  return item ? item.url || item.image || '' : '';
}

export class TilemapRenderer {
  constructor(options = {}) {
    this.tilemap = options.tilemap || { layers: [], tilesets: [] };
    this.configTilesets = options.configTilesets || [];
    this.images = new Map();
    this.sources = [];
    this.ready = false;
    this.onError = typeof options.onError === 'function' ? options.onError : () => {};
    this.rebuildSources();
  }

  rebuildSources() {
    const tilesets = [...(this.tilemap.tilesets || [])].sort((a, b) => a.firstgid - b.firstgid);
    this.sources = tilesets.map((tileset) => ({
      ...tileset,
      url: tileset.url || tilesetSource(this.configTilesets, tileset.name) || '',
      image: null,
    }));
  }

  async load() {
    const promises = this.sources.map(async (source) => {
      if (!source.url) return;
      try {
        source.image = await loadImage(source.url);
        this.images.set(source.name, source.image);
      } catch (err) {
        this.onError(err);
      }
    });
    await Promise.all(promises);
    this.ready = true;
    return this;
  }

  getSource(gid) {
    const raw = Number(gid) || 0;
    if (!raw) return null;
    const value = raw & GID_MASK;
    let source = null;
    for (const candidate of this.sources) {
      if (candidate.firstgid <= value) source = candidate;
      else break;
    }
    if (!source) return null;
    const local = value - source.firstgid;
    if (local < 0 || local >= source.tilecount) return null;
    const columns = Math.max(1, Number(source.columns) || 1);
    const tilewidth = Number(source.tilewidth) || 32;
    const tileheight = Number(source.tileheight) || 32;
    const margin = Number(source.margin) || 0;
    const spacing = Number(source.spacing) || 0;
    return {
      source,
      image: source.image,
      column: local % columns,
      row: Math.floor(local / columns),
      sx: margin + (local % columns) * (tilewidth + spacing),
      sy: margin + Math.floor(local / columns) * (tileheight + spacing),
      sw: tilewidth,
      sh: tileheight,
      flipX: Boolean(raw & FLIP_H),
      flipY: Boolean(raw & FLIP_V),
      flipD: Boolean(raw & FLIP_D),
    };
  }

  /** 在任意目标矩形里画一个 gid。 */
  drawTile(ctx, gid, dx, dy, dw, dh, options = {}) {
    const info = this.getSource(gid);
    if (!info || !info.image) return false;
    ctx.save();
    ctx.globalAlpha = options.alpha === undefined ? 1 : options.alpha;
    if (options.alpha === 0) {
      ctx.restore();
      return false;
    }
    const cx = dx + dw / 2;
    const cy = dy + dh / 2;
    ctx.translate(cx, cy);
    if (info.flipX) ctx.scale(-1, 1);
    if (info.flipY) ctx.scale(1, -1);
    if (info.flipD) ctx.rotate(Math.PI / 2);
    const w = info.flipD ? dh : dw;
    const h = info.flipD ? dw : dh;
    ctx.drawImage(info.image, info.sx, info.sy, info.sw, info.sh, -w / 2, -h / 2, w, h);
    ctx.restore();
    return true;
  }

  /**
   * 绘制整张地图。
   * view = { offsetX, offsetY, scale, tileSize, minX, minY, maxX, maxY,
   *          layerFilter, forceVisible, alpha }
   * 注意：Tiled layer 数组和场景 config.renderLayers 都是“先画的在下”，
   * 按数组顺序从小到大绘制，后画的会盖住先画的。
   */
  draw(ctx, view = {}) {
    const scale = Number(view.scale) || 1;
    const tileSize = Number(view.tileSize) || Number(this.tilemap.tilewidth) || 32;
    const offsetX = Number(view.offsetX) || 0;
    const offsetY = Number(view.offsetY) || 0;
    const minX = Math.max(0, Number.isFinite(view.minX) ? view.minX : 0);
    const minY = Math.max(0, Number.isFinite(view.minY) ? view.minY : 0);
    const maxX = Math.min(this.tilemap.width - 1, Number.isFinite(view.maxX) ? view.maxX : this.tilemap.width - 1);
    const maxY = Math.min(this.tilemap.height - 1, Number.isFinite(view.maxY) ? view.maxY : this.tilemap.height - 1);
    const layerFilter = typeof view.layerFilter === 'function' ? view.layerFilter : null;
    const layers = this.tilemap.layers || [];
    ctx.imageSmoothingEnabled = false;
    for (const layer of layers) {
      if (layer.type !== 'tilelayer') continue;
      if (!view.forceVisible && layer.visible === false) continue;
      if (layerFilter && !layerFilter(layer)) continue;
      if (!Array.isArray(layer.data)) continue;
      const alpha = (Number(layer.opacity) === 0 || layer.opacity === undefined ? 1 : Number(layer.opacity)) *
        (view.alpha === undefined ? 1 : view.alpha);
      if (alpha <= 0) continue;
      for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
          const gid = layer.data[y * this.tilemap.width + x];
          if (!gid) continue;
          this.drawTile(
            ctx,
            gid,
            offsetX + x * tileSize * scale,
            offsetY + y * tileSize * scale,
            tileSize * scale,
            tileSize * scale,
            { alpha },
          );
        }
      }
    }
  }

  /** 编辑器图集面板：把切分后的图集画到 canvas 上。 */
  drawAtlas(ctx, name, options = {}) {
    const source = this.sources.find((item) => item.name === name);
    if (!source || !source.image) return null;
    const scale = Number(options.scale) || 1;
    const width = source.image.width * scale;
    const height = source.image.height * scale;
    ctx.clearRect(0, 0, options.width || width, options.height || height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(source.image, 0, 0, width, height);
    if (options.grid !== false) {
      const tilewidth = (Number(source.tilewidth) || 32) * scale;
      const tileheight = (Number(source.tileheight) || 32) * scale;
      const margin = (Number(source.margin) || 0) * scale;
      const spacing = (Number(source.spacing) || 0) * scale;
      ctx.save();
      ctx.strokeStyle = 'rgba(142, 242, 166, 0.22)';
      ctx.lineWidth = 1;
      const columns = Number(source.columns) || 1;
      const rows = Number(source.rows) || Math.ceil(source.tilecount / columns);
      for (let row = 0; row <= rows; row += 1) {
        const y = margin + row * (tileheight + spacing) - spacing / 2;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }
      for (let column = 0; column <= columns; column += 1) {
        const x = margin + column * (tilewidth + spacing) - spacing / 2;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      ctx.restore();
    }
    return { source, width, height, scale };
  }

  getTileset(name) {
    return this.sources.find((item) => item.name === name) || null;
  }

  /** 返回图集里第 local 个 tile 的截图参数，用于 UI 预览。 */
  tileRect(name, local) {
    const source = this.getTileset(name);
    if (!source) return null;
    const columns = Math.max(1, Number(source.columns) || 1);
    const tilewidth = Number(source.tilewidth) || 32;
    const tileheight = Number(source.tileheight) || 32;
    const margin = Number(source.margin) || 0;
    const spacing = Number(source.spacing) || 0;
    if (local < 0 || local >= Number(source.tilecount)) return null;
    return {
      sx: margin + (local % columns) * (tilewidth + spacing),
      sy: margin + Math.floor(local / columns) * (tileheight + spacing),
      sw: tilewidth,
      sh: tileheight,
      image: source.image,
      source,
    };
  }
}

export { loadImage, tilesetSource };
