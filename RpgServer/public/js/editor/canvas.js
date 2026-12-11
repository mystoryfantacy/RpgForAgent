import { TilemapRenderer } from '../shared/tilemap-renderer.js';
import { toast, setStageHint, clamp } from './ui.js';

const LAYER_COLORS = ['#ff7b72', '#ffd166', '#8ef2a6', '#63d8ff', '#c792ea', '#ff9f43', '#4dd0e1', '#f78fb3'];

function colorFor(value) {
  const text = String(value || '');
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return `hsl(${hash % 360} 68% 58%)`;
}

function rgba(hex, alpha) {
  const value = String(hex || '#8ef2a6').replace('#', '');
  const normalized = value.length === 3 ? value.split('').map((char) => char + char).join('') : value;
  const r = parseInt(normalized.slice(0, 2), 16) || 142;
  const g = parseInt(normalized.slice(2, 4), 16) || 242;
  const b = parseInt(normalized.slice(4, 6), 16) || 166;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function pointInRect(px, py, x, y, w, h) {
  return px >= x && py >= y && px <= x + w && py <= y + h;
}

function pointInPolygon(px, py, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const xi = points[i][0];
    const yi = points[i][1];
    const xj = points[j][0];
    const yj = points[j][1];
    if (((yi > py) !== (yj > py)) && px < ((xj - xi) * (py - yi)) / (yj - yi || 1e-9) + xi) inside = !inside;
  }
  return inside;
}

export class EditorCanvas {
  constructor(app) {
    this.app = app;
    this.canvas = document.getElementById('editor-canvas');
    this.stage = document.getElementById('editor-stage');
    this.ctx = this.canvas.getContext('2d');
    this.renderer = null;
    this.view = { scale: 1, offsetX: 0, offsetY: 0 };
    this.hover = null;
    this.drag = null;
    this.polygon = null;
    this.spaceDown = false;
    this.animationFrame = 0;
    this.lastPointer = null;
    this.hoverShapeId = null;
    this._bind();
    this.startLoop();
  }

  _bind() {
    const canvas = this.canvas;
    canvas.addEventListener('pointermove', (event) => this.handlePointerMove(event));
    canvas.addEventListener('pointerdown', (event) => this.handlePointerDown(event));
    canvas.addEventListener('pointerup', (event) => this.handlePointerUp(event));
    canvas.addEventListener('pointercancel', () => this.cancelDrag());
    canvas.addEventListener('pointerleave', () => {
      this.hover = null;
      this.updateCursorLabel();
    });
    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const before = this.screenToWorld(px, py);
      const factor = event.deltaY > 0 ? 0.88 : 1.14;
      this.view.scale = clamp(this.view.scale * factor, 0.25, 8);
      const after = this.screenToWorld(px, py);
      this.view.offsetX += (after.x - before.x) * this.view.scale;
      this.view.offsetY += (after.y - before.y) * this.view.scale;
      this.app.updateZoomLabel();
    }, { passive: false });
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
    canvas.addEventListener('dblclick', (event) => {
      if (this.polygon) {
        event.preventDefault();
        this.finishPolygon();
      }
    });
    window.addEventListener('keydown', (event) => {
      if (event.code === 'Space') {
        this.spaceDown = true;
        this.canvas.style.cursor = 'grab';
      }
      if (event.key === 'Escape') {
        if (this.polygon) {
          this.polygon = null;
          this.drag = null;
          this.app.setStatusMessage('已取消多边形绘制');
        } else {
          this.app.selectShape(null);
        }
      }
      if (event.key === 'Enter' && this.polygon) {
        event.preventDefault();
        this.finishPolygon();
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && this.app.selectedShapeId) {
        const tag = (event.target && event.target.tagName) || '';
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
        event.preventDefault();
        this.app.deleteSelectedShape();
      }
    });
    window.addEventListener('keyup', (event) => {
      if (event.code === 'Space') {
        this.spaceDown = false;
        this.canvas.style.cursor = 'crosshair';
      }
    });
    if (window.ResizeObserver) {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.stage);
    }
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  resize() {
    const rect = this.stage.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.canvas.style.width = `${rect.width}px`;
    this.canvas.style.height = `${rect.height}px`;
    this.dpr = dpr;
    this.stageSize = { width: rect.width, height: rect.height };
    if (this.app.doc && !this._fitted) this.fit();
    this.draw();
  }

  async setProject(project) {
    this._fitted = false;
    const doc = this.app.doc;
    this.renderer = new TilemapRenderer({
      tilemap: (doc && doc.tilemap) || project.tilemap,
      configTilesets: (doc && doc.config.tilesets) || project.config.tilesets,
      onError: (err) => console.warn(err),
    });
    await this.renderer.load();
    this.fit();
  }

  fit() {
    const doc = this.app.doc;
    if (!doc || !this.stageSize) return;
    const tileSize = doc.tileSize;
    const mapW = doc.width * tileSize;
    const mapH = doc.height * tileSize;
    const scale = Math.min(this.stageSize.width / mapW, this.stageSize.height / mapH) * 0.88;
    this.view.scale = clamp(scale, 0.25, 8);
    this.view.offsetX = (this.stageSize.width - mapW * this.view.scale) / 2;
    this.view.offsetY = (this.stageSize.height - mapH * this.view.scale) / 2;
    this._fitted = true;
    this.app.updateZoomLabel();
    this.draw();
  }

  centerOnCell(x, y) {
    const doc = this.app.doc;
    const tileSize = doc.tileSize;
    this.view.offsetX = this.stageSize.width / 2 - (x + 0.5) * tileSize * this.view.scale;
    this.view.offsetY = this.stageSize.height / 2 - (y + 0.5) * tileSize * this.view.scale;
    this.draw();
  }

  screenToWorld(px, py) {
    return {
      x: (px - this.view.offsetX) / this.view.scale,
      y: (py - this.view.offsetY) / this.view.scale,
    };
  }

  screenToCell(px, py) {
    const world = this.screenToWorld(px, py);
    const doc = this.app.doc;
    return {
      x: Math.floor(world.x / doc.tileSize),
      y: Math.floor(world.y / doc.tileSize),
      fx: world.x / doc.tileSize,
      fy: world.y / doc.tileSize,
    };
  }

  eventPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  handlePointerMove(event) {
    const point = this.eventPoint(event);
    const cell = this.screenToCell(point.x, point.y);
    this.lastPointer = cell;
    const doc = this.app.doc;
    if (doc) {
      const inBounds = cell.x >= 0 && cell.y >= 0 && cell.x < doc.width && cell.y < doc.height;
      this.hover = inBounds ? cell : null;
    }
    if (this.drag) {
      if (this.drag.type === 'pan') {
        this.view.offsetX = this.drag.offsetX + (event.clientX - this.drag.startClientX);
        this.view.offsetY = this.drag.offsetY + (event.clientY - this.drag.startClientY);
        this.updateCursorLabel();
        return;
      }
      if (this.drag.type === 'physics-rect') {
        this.drag.current = this.drag.freeform
          ? { x: cell.fx, y: cell.fy }
          : { x: cell.x + 1, y: cell.y + 1 };
      } else if (this.drag.type === 'physics-circle') {
        this.drag.current = this.drag.freeform
          ? { x: cell.fx, y: cell.fy }
          : { x: cell.x + 0.5, y: cell.y + 0.5 };
      } else if (this.drag.type === 'semantic-move') {
        this.drag.current = cell;
      } else {
        this.drag.current = cell;
      }
      if (['visual-pen', 'visual-erase', 'semantic-pen'].includes(this.drag.type) && this.drag.painting) {
        this.applyPaintAt(cell, { continuous: true });
      }
    }
    this.updateCursorLabel();
  }

  handlePointerDown(event) {
    const doc = this.app.doc;
    if (!doc) return;
    const point = this.eventPoint(event);
    const cell = this.screenToCell(point.x, point.y);
    const inBounds = cell.x >= 0 && cell.y >= 0 && cell.x < doc.width && cell.y < doc.height;

    if (this.polygon && event.button === 2) {
      event.preventDefault();
      this.finishPolygon();
      return;
    }

    // 中键 / 右键 / Alt / Space：平移。
    if (event.button === 1 || event.button === 2 || event.altKey || this.spaceDown) {
      event.preventDefault();
      this.drag = {
        type: 'pan',
        startClientX: event.clientX,
        startClientY: event.clientY,
        offsetX: this.view.offsetX,
        offsetY: this.view.offsetY,
      };
      this.canvas.setPointerCapture(event.pointerId);
      return;
    }
    if (!inBounds) return;

    const tool = this.app.tool;
    this.canvas.setPointerCapture(event.pointerId);

    if (tool === 'select') {
      const shape = this.hitTestShape(cell.fx, cell.fy);
      if (shape) {
        this.app.selectShape(shape.id);
        this.app.selectCell(cell.x, cell.y);
      } else {
        this.app.selectShape(null);
        this.app.selectCell(cell.x, cell.y);
      }
      return;
    }

    if (tool === 'physics-select') {
      const shape = this.hitTestShape(cell.fx, cell.fy);
      if (!shape) {
        this.app.selectShape(null);
        return;
      }
      this.app.selectShape(shape.id);
      this.drag = {
        type: 'shape-move',
        shapeId: shape.id,
        startX: cell.fx,
        startY: cell.fy,
        origin: { x: shape.x, y: shape.y, points: (shape.points || []).map((p) => p.slice()) },
        current: cell,
        freeform: Boolean(event.shiftKey),
      };
      return;
    }

    if (this.app.readOnly) {
      this.app.selectShape(null);
      this.app.selectCell(cell.x, cell.y);
      return;
    }

    if (tool === 'visual-pen' || tool === 'visual-erase') {
      this.app.beginGesture(tool === 'visual-pen' ? '绘制视觉 tile' : '擦除视觉 tile');
      this.drag = { type: tool, current: cell, painting: true };
      this.applyPaintAt(cell);
      return;
    }

    if (tool === 'visual-rect' || tool === 'semantic-rect') {
      this.drag = { type: tool, start: cell, current: cell };
      return;
    }

    if (tool === 'visual-fill') {
      this.app.fillVisualAt(cell.x, cell.y);
      return;
    }

    if (tool === 'semantic-pen') {
      this.app.beginGesture('放置语义 tile');
      this.drag = { type: tool, current: cell, painting: true, painted: new Set() };
      this.app.paintSemanticAt(cell.x, cell.y);
      return;
    }

    if (tool === 'semantic-move') {
      const layer = this.app.doc.getSemanticLayer(this.app.semanticLayerId);
      if (!layer) {
        toast('请先选择语义图层', 'error');
        return;
      }
      const stack = this.app.doc.layerStackAt(layer.id, cell.x, cell.y);
      if (!stack.length) {
        toast(`(${cell.x}, ${cell.y}) 在当前语义图层没有 tile`, 'error');
        return;
      }
      this.drag = {
        type: 'semantic-move',
        from: { layerId: layer.id, x: cell.x, y: cell.y, index: stack.length - 1 },
        tileId: stack[stack.length - 1],
        start: cell,
        current: cell,
      };
      setStageHint(`移动 ${this.app.doc.tileName(stack[stack.length - 1])}：拖到目标格后松开`, 0);
      return;
    }

    if (tool === 'physics-rect' || tool === 'physics-circle') {
      const freeform = Boolean(event.shiftKey);
      const start = freeform
        ? { x: cell.fx, y: cell.fy }
        : tool === 'physics-circle'
          ? { x: cell.x + 0.5, y: cell.y + 0.5 }
          : { x: cell.x, y: cell.y };
      this.drag = {
        type: tool,
        start,
        current: start,
        cell,
        freeform,
      };
      return;
    }

    if (tool === 'physics-polygon') {
      if (!this.polygon) {
        this.polygon = { points: [[cell.fx, cell.fy]] };
      } else {
        const last = this.polygon.points[this.polygon.points.length - 1];
        if (Math.hypot(last[0] - cell.fx, last[1] - cell.fy) > 0.02) {
          this.polygon.points.push([cell.fx, cell.fy]);
        }
      }
      setStageHint('单击增加顶点 · 双击 / 右键 / Enter 完成 · Esc 取消', 0);
      return;
    }

    if (tool === 'probe') {
      this.app.setProbe(cell.x, cell.y);
      return;
    }

    this.app.selectCell(cell.x, cell.y);
  }

  handlePointerUp(event) {
    if (!this.drag) {
      if (this.polygon && event.button === 2) this.finishPolygon();
      return;
    }
    const drag = this.drag;
    const cell = this.screenToCell(this.eventPoint(event).x, this.eventPoint(event).y);
    this.drag = null;

    if (drag.type === 'pan') return;

    if (drag.type === 'visual-pen' || drag.type === 'visual-erase' || drag.type === 'semantic-pen') {
      this.app.endGesture();
      return;
    }

    if (drag.type === 'visual-rect') {
      this.app.fillVisualRect(drag.start.x, drag.start.y, cell.x, cell.y);
      return;
    }

    if (drag.type === 'semantic-rect') {
      this.app.fillSemanticRect(drag.start.x, drag.start.y, cell.x, cell.y);
      return;
    }

    if (drag.type === 'semantic-move') {
      const targetCell = drag.current || cell;
      if (drag.from.x === targetCell.x && drag.from.y === targetCell.y) return;
      this.app.moveSemanticTile(drag.from, {
        layerId: drag.from.layerId,
        x: targetCell.x,
        y: targetCell.y,
      });
      return;
    }

    if (drag.type === 'physics-rect') {
      this.app.createRectShape(drag.start, drag.current || { x: cell.fx, y: cell.fy });
      return;
    }

    if (drag.type === 'physics-circle') {
      const current = drag.current || { x: cell.fx, y: cell.fy };
      const radius = Math.hypot(current.x - drag.start.x, current.y - drag.start.y);
      this.app.createCircleShape(drag.start, radius);
      return;
    }

    if (drag.type === 'shape-move') {
      this.app.finishMoveShape(drag);
      return;
    }
  }

  cancelDrag() {
    if (this.drag && ['visual-pen', 'visual-erase', 'semantic-pen'].includes(this.drag.type)) {
      this.app.endGesture();
    }
    this.drag = null;
    this.polygon = null;
  }

  applyPaintAt(cell, options = {}) {
    if (cell.x < 0 || cell.y < 0 || cell.x >= this.app.doc.width || cell.y >= this.app.doc.height) return;
    if (this.drag && this.drag.type === 'visual-erase') {
      this.app.paintVisualAt(cell.x, cell.y, 0, options);
      return;
    }
    if (this.drag && this.drag.type === 'visual-pen') {
      this.app.paintVisualAt(cell.x, cell.y, this.app.brushGid, options);
      return;
    }
    if (this.drag && this.drag.type === 'semantic-pen') {
      const key = `${cell.x},${cell.y}`;
      if (this.drag.painted) {
        if (this.drag.painted.has(key)) return;
        this.drag.painted.add(key);
      }
      this.app.paintSemanticAt(cell.x, cell.y, options);
    }
  }

  finishPolygon() {
    if (!this.polygon) return;
    const points = this.polygon.points;
    this.polygon = null;
    if (points.length < 3) {
      toast('多边形至少需要 3 个顶点', 'error');
      return;
    }
    this.app.createPolygonShape(points);
  }

  hitTestShape(fx, fy) {
    const doc = this.app.doc;
    if (!doc) return null;
    const shapes = [...doc.physics.shapes].reverse();
    for (const shape of shapes) {
      if (shape.enabled === false) continue;
      if (shape.type === 'rect') {
        const x = Math.min(shape.x, shape.x + shape.w);
        const y = Math.min(shape.y, shape.y + shape.h);
        const w = Math.abs(shape.w);
        const h = Math.abs(shape.h);
        if (pointInRect(fx, fy, x, y, w, h)) return shape;
      } else if (shape.type === 'circle') {
        if (Math.hypot(fx - shape.x, fy - shape.y) <= shape.radius) return shape;
      } else if (shape.type === 'polygon') {
        if (pointInPolygon(fx, fy, shape.points)) return shape;
      }
    }
    return null;
  }

  updateCursorLabel() {
    const node = document.getElementById('stage-cursor');
    if (!node) return;
    if (!this.hover) {
      node.textContent = '—';
      return;
    }
    const doc = this.app.doc;
    const stack = doc.getCellStack(this.hover.x, this.hover.y);
    node.textContent = `(${this.hover.x}, ${this.hover.y}) · ${stack.length} tile`;
  }

  startLoop() {
    const loop = () => {
      this.draw();
      this.animationFrame = requestAnimationFrame(loop);
    };
    this.animationFrame = requestAnimationFrame(loop);
  }

  draw() {
    const doc = this.app.doc;
    const ctx = this.ctx;
    const dpr = this.dpr || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!doc) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const tileSize = doc.tileSize;
    const scale = this.view.scale;
    const cellSize = tileSize * scale;
    const originX = this.view.offsetX;
    const originY = this.view.offsetY;
    const width = doc.width;
    const height = doc.height;
    const overlays = this.app.overlays;

    if (!overlays.visual) {
      ctx.fillStyle = '#0a120d';
      ctx.fillRect(0, 0, this.stageSize.width, this.stageSize.height);
    } else if (this.renderer) {
      this.renderer.draw(ctx, {
        offsetX: originX,
        offsetY: originY,
        scale,
        tileSize,
      });
    } else {
      ctx.fillStyle = '#0a120d';
      ctx.fillRect(originX, originY, width * cellSize, height * cellSize);
    }

    if (overlays.semantic) this.drawSemantic(ctx, doc, originX, originY, cellSize);
    if (overlays.physics) this.drawPhysics(ctx, doc, originX, originY, cellSize);
    if (overlays.collision) this.drawCollision(ctx, doc, originX, originY, cellSize);
    if (overlays.grid) this.drawGrid(ctx, width, height, originX, originY, cellSize);
    if (overlays.perception && this.app.probe.result) {
      this.drawPerception(ctx, this.app.probe.result, originX, originY, cellSize);
    }
    this.drawProbe(ctx, originX, originY, cellSize);
    this.drawSelection(ctx, originX, originY, cellSize);
    this.drawBrush(ctx, originX, originY, cellSize);
    this.drawDragPreview(ctx, originX, originY, cellSize);
    this.drawPolygonPreview(ctx, originX, originY, cellSize);
  }

  drawSemantic(ctx, doc, originX, originY, cellSize) {
    const selectedLayer = this.app.semanticLayerId;
    const topDown = doc.topDownSemanticLayers();
    const showLabels = Boolean(this.app.overlays.labels);
    for (const layer of topDown) {
      if (layer.visible === false) continue;
      const isSelected = layer.id === selectedLayer;
      const color = colorFor(layer.id);
      for (let y = 0; y < doc.height; y += 1) {
        for (let x = 0; x < doc.width; x += 1) {
          const stack = doc.layerStackAt(layer.id, x, y);
          if (!stack.length) continue;
          const px = originX + x * cellSize;
          const py = originY + y * cellSize;
          if (isSelected) {
            ctx.fillStyle = rgba(color, stack.length > 1 ? 0.19 : 0.12);
            ctx.fillRect(px, py, cellSize, cellSize);
            if (stack.length > 1) {
              ctx.strokeStyle = rgba(color, 0.6);
              ctx.lineWidth = 1;
              ctx.strokeRect(px + 1.5, py + 1.5, cellSize - 3, cellSize - 3);
            }
            if (showLabels && cellSize >= 38) {
              const topTileId = stack[stack.length - 1];
              const label = doc.tileName(topTileId);
              ctx.save();
              ctx.fillStyle = 'rgba(9, 16, 11, 0.78)';
              ctx.font = '9px "PingFang SC", sans-serif';
              const textWidth = Math.min(cellSize - 4, ctx.measureText(label).width + 5);
              ctx.fillRect(px + 2, py + 2, textWidth, 12);
              ctx.fillStyle = 'rgba(235, 250, 239, 0.92)';
              ctx.fillText(label.slice(0, 8), px + 4, py + 10);
              ctx.restore();
            }
          } else {
            // 非当前图层只画一个很小的存在点，避免整张图被色块淹没。
            ctx.fillStyle = rgba(color, 0.42);
            ctx.beginPath();
            ctx.arc(px + 4, py + 4, 1.6, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
    if (selectedLayer && cellSize >= 24) {
      const layer = doc.getSemanticLayer(selectedLayer);
      if (layer) {
        ctx.save();
        ctx.fillStyle = 'rgba(8, 14, 10, 0.8)';
        ctx.fillRect(originX + 6, originY + 6, 154, 18);
        ctx.fillStyle = colorFor(selectedLayer);
        ctx.font = '600 10px "PingFang SC", sans-serif';
        ctx.fillText(`语义图层：${layer.name}`, originX + 12, originY + 19);
        ctx.restore();
      }
    }
  }

  drawPhysics(ctx, doc, originX, originY, cellSize) {
    const selected = this.app.selectedShapeId;
    for (const layer of doc.bottomUpPhysicsLayers()) {
      if (layer.visible === false) continue;
      const color = layer.color || colorFor(layer.id);
      for (const shape of doc.physics.shapes) {
        if (shape.layer !== layer.id || shape.enabled === false) continue;
        const isSelected = shape.id === selected;
        const isHover = shape.id === this.hoverShapeId;
        ctx.save();
        ctx.fillStyle = rgba(color, isSelected ? 0.24 : isHover ? 0.18 : 0.1);
        ctx.strokeStyle = rgba(color, isSelected ? 0.95 : 0.6);
        ctx.lineWidth = isSelected ? 2.2 : 1.2;
        if (shape.type === 'rect') {
          const x = Math.min(shape.x, shape.x + shape.w);
          const y = Math.min(shape.y, shape.y + shape.h);
          const w = Math.abs(shape.w);
          const h = Math.abs(shape.h);
          ctx.fillRect(originX + x * cellSize, originY + y * cellSize, w * cellSize, h * cellSize);
          ctx.strokeRect(originX + x * cellSize, originY + y * cellSize, w * cellSize, h * cellSize);
        } else if (shape.type === 'circle') {
          ctx.beginPath();
          ctx.arc(originX + shape.x * cellSize, originY + shape.y * cellSize, shape.radius * cellSize, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else if (shape.type === 'polygon' && shape.points.length >= 2) {
          ctx.beginPath();
          shape.points.forEach((point, index) => {
            const px = originX + point[0] * cellSize;
            const py = originY + point[1] * cellSize;
            if (index === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          if (isSelected) {
            for (const point of shape.points) {
              ctx.beginPath();
              ctx.arc(originX + point[0] * cellSize, originY + point[1] * cellSize, 3, 0, Math.PI * 2);
              ctx.fillStyle = color;
              ctx.fill();
            }
          }
        }
        if (isSelected && shape.name) {
          ctx.fillStyle = 'rgba(8, 14, 10, 0.85)';
          const label = `${shape.name} · ${shape.id}`;
          ctx.font = '9px "PingFang SC", sans-serif';
          const textWidth = ctx.measureText(label).width + 8;
          ctx.fillRect(originX + shape.x * cellSize, originY + shape.y * cellSize - 15, textWidth, 13);
          ctx.fillStyle = '#eaf7ee';
          ctx.fillText(label, originX + shape.x * cellSize + 4, originY + shape.y * cellSize - 5);
        }
        ctx.restore();
      }
    }
  }

  drawCollision(ctx, doc, originX, originY, cellSize) {
    const blocked = new Set();
    for (let y = 0; y < doc.height; y += 1) {
      for (let x = 0; x < doc.width; x += 1) {
        if (doc.getCellStack(x, y).some((item) => item.attributes && item.attributes.cln)) {
          blocked.add(`${x},${y}`);
        }
      }
    }
    for (const key of doc.physicsBlockedCells().keys()) blocked.add(key);
    if (!blocked.size) return;
    ctx.save();
    for (const key of blocked) {
      const [x, y] = key.split(',').map(Number);
      const px = originX + x * cellSize;
      const py = originY + y * cellSize;
      ctx.fillStyle = 'rgba(255, 92, 92, 0.07)';
      ctx.fillRect(px, py, cellSize, cellSize);
      ctx.strokeStyle = 'rgba(255, 92, 92, 0.36)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 0.5, py + 0.5, cellSize - 1, cellSize - 1);
      if (cellSize >= 26) {
        ctx.beginPath();
        ctx.moveTo(px + 3, py + cellSize - 3);
        ctx.lineTo(px + cellSize - 3, py + 3);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawGrid(ctx, width, height, originX, originY, cellSize) {
    if (cellSize < 8) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(220, 245, 227, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= width; x += 1) {
      ctx.moveTo(originX + x * cellSize, originY);
      ctx.lineTo(originX + x * cellSize, originY + height * cellSize);
    }
    for (let y = 0; y <= height; y += 1) {
      ctx.moveTo(originX, originY + y * cellSize);
      ctx.lineTo(originX + width * cellSize, originY + y * cellSize);
    }
    ctx.stroke();
    ctx.restore();
  }

  drawSelection(ctx, originX, originY, cellSize) {
    const cell = this.app.selectedCell;
    if (cell) {
      const px = originX + cell.x * cellSize;
      const py = originY + cell.y * cellSize;
      ctx.save();
      ctx.strokeStyle = 'rgba(142, 242, 166, 0.95)';
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, cellSize - 2, cellSize - 2);
      ctx.fillStyle = 'rgba(142, 242, 166, 0.08)';
      ctx.fillRect(px, py, cellSize, cellSize);
      ctx.restore();
    }
    if (this.hover && (!cell || this.hover.x !== cell.x || this.hover.y !== cell.y)) {
      const px = originX + this.hover.x * cellSize;
      const py = originY + this.hover.y * cellSize;
      ctx.save();
      ctx.strokeStyle = 'rgba(220, 245, 227, 0.35)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 0.5, py + 0.5, cellSize - 1, cellSize - 1);
      ctx.restore();
    }
  }

  drawBrush(ctx, originX, originY, cellSize) {
    if (!this.hover || !this.drag && !['visual-pen', 'visual-rect', 'visual-fill', 'visual-erase', 'semantic-pen', 'semantic-rect'].includes(this.app.tool)) return;
    if (this.app.readOnly) return;
    const doc = this.app.doc;
    if (!this.hover) return;
    const px = originX + this.hover.x * cellSize;
    const py = originY + this.hover.y * cellSize;
    ctx.save();
    if (this.app.tool.startsWith('visual')) {
      const gid = this.app.brushGid;
      if (gid && this.renderer && this.app.tool !== 'visual-erase') {
        ctx.globalAlpha = 0.7;
        this.renderer.drawTile(ctx, gid, px, py, cellSize, cellSize);
        ctx.globalAlpha = 1;
      } else if (this.app.tool === 'visual-erase') {
        ctx.strokeStyle = 'rgba(255, 123, 114, 0.85)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px + 4, py + 4);
        ctx.lineTo(px + cellSize - 4, py + cellSize - 4);
        ctx.moveTo(px + cellSize - 4, py + 4);
        ctx.lineTo(px + 4, py + cellSize - 4);
        ctx.stroke();
      }
    } else if (this.app.tool.startsWith('semantic')) {
      const tileId = this.app.brushTileId;
      const color = tileId ? colorFor(tileId) : '#8ef2a6';
      ctx.fillStyle = rgba(color, 0.4);
      ctx.fillRect(px, py, cellSize, cellSize);
      ctx.strokeStyle = rgba(color, 0.9);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(px + 1, py + 1, cellSize - 2, cellSize - 2);
      if (cellSize >= 34 && tileId) {
        ctx.fillStyle = 'rgba(8, 14, 10, 0.8)';
        ctx.fillRect(px + 2, py + 2, Math.min(cellSize - 4, 110), 13);
        ctx.fillStyle = '#eaf7ee';
        ctx.font = '9px "PingFang SC", sans-serif';
        ctx.fillText(doc.tileName(tileId), px + 4, py + 11);
      }
    }
    ctx.restore();
  }

  drawDragPreview(ctx, originX, originY, cellSize) {
    if (!this.drag) return;
    const { type } = this.drag;
    ctx.save();
    if (type === 'visual-rect' || type === 'semantic-rect') {
      const start = this.drag.start;
      const current = this.drag.current;
      if (!start || !current) { ctx.restore(); return; }
      const x0 = Math.min(start.x, current.x);
      const y0 = Math.min(start.y, current.y);
      const x1 = Math.max(start.x, current.x);
      const y1 = Math.max(start.y, current.y);
      ctx.strokeStyle = type === 'semantic-rect' ? 'rgba(142, 242, 166, 0.9)' : 'rgba(99, 216, 255, 0.9)';
      ctx.fillStyle = type === 'semantic-rect' ? 'rgba(142, 242, 166, 0.14)' : 'rgba(99, 216, 255, 0.12)';
      ctx.lineWidth = 1.5;
      ctx.fillRect(originX + x0 * cellSize, originY + y0 * cellSize, (x1 - x0 + 1) * cellSize, (y1 - y0 + 1) * cellSize);
      ctx.strokeRect(originX + x0 * cellSize, originY + y0 * cellSize, (x1 - x0 + 1) * cellSize, (y1 - y0 + 1) * cellSize);
      if (type === 'visual-rect' && this.app.brushGid && this.renderer) {
        for (let y = y0; y <= y1; y += 1) {
          for (let x = x0; x <= x1; x += 1) {
            ctx.globalAlpha = 0.6;
            this.renderer.drawTile(ctx, this.app.brushGid, originX + x * cellSize, originY + y * cellSize, cellSize, cellSize);
          }
        }
      }
    } else if (type === 'semantic-move') {
      const start = this.drag.start;
      const current = this.drag.current;
      if (start && current) {
        ctx.strokeStyle = 'rgba(255, 209, 102, 0.95)';
        ctx.fillStyle = 'rgba(255, 209, 102, 0.12)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(originX + current.x * cellSize, originY + current.y * cellSize, cellSize, cellSize);
        ctx.beginPath();
        ctx.moveTo(originX + (start.x + 0.5) * cellSize, originY + (start.y + 0.5) * cellSize);
        ctx.lineTo(originX + (current.x + 0.5) * cellSize, originY + (current.y + 0.5) * cellSize);
        ctx.stroke();
      }
    } else if (type === 'physics-rect') {
      const x = Math.min(this.drag.start.x, this.drag.current.x);
      const y = Math.min(this.drag.start.y, this.drag.current.y);
      const w = Math.abs(this.drag.current.x - this.drag.start.x);
      const h = Math.abs(this.drag.current.y - this.drag.start.y);
      const layer = this.app.doc.getPhysicsLayer(this.app.physicsLayerId);
      const color = layer ? layer.color : '#ff7b72';
      ctx.fillStyle = rgba(color, 0.18);
      ctx.strokeStyle = rgba(color, 0.9);
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.fillRect(originX + x * cellSize, originY + y * cellSize, w * cellSize, h * cellSize);
      ctx.strokeRect(originX + x * cellSize, originY + y * cellSize, w * cellSize, h * cellSize);
    } else if (type === 'physics-circle') {
      const radius = Math.hypot(this.drag.current.x - this.drag.start.x, this.drag.current.y - this.drag.start.y);
      const layer = this.app.doc.getPhysicsLayer(this.app.physicsLayerId);
      const color = layer ? layer.color : '#ff7b72';
      ctx.fillStyle = rgba(color, 0.16);
      ctx.strokeStyle = rgba(color, 0.9);
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.arc(originX + this.drag.start.x * cellSize, originY + this.drag.start.y * cellSize, radius * cellSize, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (type === 'shape-move') {
      const shape = this.app.doc.physics.shapes.find((item) => item.id === this.drag.shapeId);
      if (!shape) { ctx.restore(); return; }
      const dx = this.drag.current.x - this.drag.startX;
      const dy = this.drag.current.y - this.drag.startY;
      const layer = this.app.doc.getPhysicsLayer(shape.layer);
      const color = layer ? layer.color : '#ff7b72';
      ctx.strokeStyle = rgba(color, 0.95);
      ctx.fillStyle = rgba(color, 0.2);
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      if (shape.type === 'rect') {
        const x = Math.min(this.drag.origin.x + dx, this.drag.origin.x + dx + shape.w);
        const y = Math.min(this.drag.origin.y + dy, this.drag.origin.y + dy + shape.h);
        ctx.fillRect(originX + x * cellSize, originY + y * cellSize, Math.abs(shape.w) * cellSize, Math.abs(shape.h) * cellSize);
        ctx.strokeRect(originX + x * cellSize, originY + y * cellSize, Math.abs(shape.w) * cellSize, Math.abs(shape.h) * cellSize);
      } else if (shape.type === 'circle') {
        ctx.beginPath();
        ctx.arc(originX + (this.drag.origin.x + dx) * cellSize, originY + (this.drag.origin.y + dy) * cellSize, shape.radius * cellSize, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (shape.type === 'polygon') {
        ctx.beginPath();
        this.drag.origin.points.forEach((point, index) => {
          const px = originX + (point[0] + dx) * cellSize;
          const py = originY + (point[1] + dy) * cellSize;
          if (index === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawPolygonPreview(ctx, originX, originY, cellSize) {
    if (!this.polygon) return;
    const points = this.polygon.points;
    if (!points.length) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.95)';
    ctx.fillStyle = 'rgba(255, 209, 102, 0.12)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    points.forEach((point, index) => {
      const px = originX + point[0] * cellSize;
      const py = originY + point[1] * cellSize;
      if (index === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    if (this.hover) {
      ctx.lineTo(originX + this.hover.fx * cellSize, originY + this.hover.fy * cellSize);
    }
    ctx.stroke();
    for (const point of points) {
      ctx.beginPath();
      ctx.arc(originX + point[0] * cellSize, originY + point[1] * cellSize, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd166';
      ctx.fill();
    }
    ctx.restore();
  }

  drawProbe(ctx, originX, originY, cellSize) {
    const probe = this.app.probe;
    if (!probe || !probe.visible) return;
    const px = originX + (probe.x + 0.5) * cellSize;
    const py = originY + (probe.y + 0.5) * cellSize;
    ctx.save();
    ctx.strokeStyle = '#ffd166';
    ctx.fillStyle = 'rgba(255, 209, 102, 0.16)';
    ctx.lineWidth = 1.5;
    ctx.fillRect(originX + probe.x * cellSize, originY + probe.y * cellSize, cellSize, cellSize);
    ctx.strokeRect(originX + probe.x * cellSize, originY + probe.y * cellSize, cellSize, cellSize);
    ctx.beginPath();
    ctx.moveTo(px - 5, py);
    ctx.lineTo(px + 5, py);
    ctx.moveTo(px, py - 5);
    ctx.lineTo(px, py + 5);
    ctx.stroke();
    ctx.restore();
  }

  drawPerception(ctx, result, originX, originY, cellSize) {
    ctx.save();
    const seen = new Set();
    for (const tile of result.visible_tiles) {
      const key = `${tile.pos.x},${tile.pos.y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ctx.fillStyle = 'rgba(142, 242, 166, 0.10)';
      ctx.fillRect(originX + tile.pos.x * cellSize, originY + tile.pos.y * cellSize, cellSize, cellSize);
    }
    const filtered = new Set();
    for (const tile of result.debug_filtered) {
      const key = `${tile.pos.x},${tile.pos.y}`;
      if (filtered.has(key)) continue;
      filtered.add(key);
      ctx.fillStyle = 'rgba(255, 92, 92, 0.08)';
      ctx.fillRect(originX + tile.pos.x * cellSize, originY + tile.pos.y * cellSize, cellSize, cellSize);
    }
    const origin = result.origin.pos;
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(
      originX + (origin.x - result.radius) * cellSize,
      originY + (origin.y - result.radius) * cellSize,
      (result.radius * 2 + 1) * cellSize,
      (result.radius * 2 + 1) * cellSize,
    );
    ctx.restore();
  }
}
