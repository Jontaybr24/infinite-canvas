// Main stage renderer: coarse background grid, live preview, optimistic strokes, and tile composition.

import { backgroundAt } from '../shared/background.js';
import { drawStrokeToCtx } from '../shared/brushes/index.js';
import {
  createTileStore,
  decodeStrokePoints,
  drawStrokeIntoRect,
  makeOffscreen,
} from './tiles.js';

const BG_STEP = 48;
const FADE_MS = 500;

export function createRenderer(canvasEl, camera) {
  const ctx = canvasEl.getContext('2d');
  const optimistic = []; // { localId, stroke, serverId, fadeStart }
  let liveStroke = null;
  let overlayDraw = null;

  let canvasId = null;
  let vw = 0;
  let vh = 0;
  let dpr = 1;

  // Coarse background buffer
  let bgCanvas = makeOffscreen(2, 2);
  let bgKey = '';

  let rafId = 0;
  let dirty = true;
  let bgDirty = true;
  let onContrast = null;

  const tileStore = createTileStore(() => scheduleDraw());

  function updateBackground() {
    const k = `${camera.x.toFixed(6)},${camera.y.toFixed(6)},${camera.zoom.toFixed(8)},${vw}x${vh}`;
    if (!bgDirty && k === bgKey) return;
    bgKey = k;
    bgDirty = false;

    const gw = Math.max(2, Math.ceil(vw / BG_STEP) + 2);
    const gh = Math.max(2, Math.ceil(vh / BG_STEP) + 2);
    if (bgCanvas.width !== gw || bgCanvas.height !== gh) {
      bgCanvas = makeOffscreen(gw, gh);
    }
    const bctx = bgCanvas.getContext('2d');
    const img = bctx.createImageData(gw, gh);
    const data = img.data;
    const zoom = camera.zoom;
    const halfW = vw * 0.5;
    const halfH = vh * 0.5;
    const cx = camera.x;
    const cy = camera.y;

    for (let gy = 0; gy < gh; gy++) {
      const sy = (gy / (gh - 1)) * vh;
      const wy = cy + (sy - halfH) / zoom;
      for (let gx = 0; gx < gw; gx++) {
        const sx = (gx / (gw - 1)) * vw;
        const wx = cx + (sx - halfW) / zoom;
        const [r, g, b] = backgroundAt(wx, wy, zoom);
        const idx = (gy * gw + gx) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }
    bctx.putImageData(img, 0, 0);
    if (onContrast) onContrast();
  }

  function drawFrame() {
    rafId = 0;
    if (!dirty) return;
    dirty = false;
    if (vw <= 0 || vh <= 0) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    updateBackground();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bgCanvas, 0, 0, vw, vh);

    tileStore.drawVisible(ctx, camera, vw, vh, dpr);

    // Optimistic strokes (camera-relative)
    const now = performance.now();
    let keepAnimating = false;
    const originX = camera.x - (vw * 0.5) / camera.zoom;
    const originY = camera.y - (vh * 0.5) / camera.zoom;

    for (let i = optimistic.length - 1; i >= 0; i--) {
      const item = optimistic[i];
      let alphaMul = 1;
      if (item.fadeStart != null) {
        const t = (now - item.fadeStart) / FADE_MS;
        if (t >= 1) {
          optimistic.splice(i, 1);
          continue;
        }
        alphaMul = 1 - t;
        keepAnimating = true;
      }
      ctx.save();
      ctx.globalAlpha = alphaMul;
      drawStrokeIntoRect(ctx, item.stroke, originX, originY, camera.zoom);
      ctx.restore();
    }

    // Live active stroke
    if (liveStroke && liveStroke.pts.length > 0) {
      const local = liveStroke.pts.map((pt) => ({
        x: (pt.x - originX) * camera.zoom,
        y: (pt.y - originY) * camera.zoom,
        p: pt.p,
      }));
      drawStrokeToCtx(
        ctx,
        local,
        {
          color: liveStroke.color,
          opacity: liveStroke.opacity,
          width: liveStroke.width * camera.zoom,
        },
        liveStroke.brush,
        liveStroke.seed,
      );
    }

    if (overlayDraw) overlayDraw(ctx, vw, vh);
    if (keepAnimating) scheduleDraw();
  }

  function scheduleDraw(cameraMoved = false) {
    dirty = true;
    if (cameraMoved) bgDirty = true;
    if (!rafId) rafId = requestAnimationFrame(drawFrame);
  }

  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    vw = window.innerWidth;
    vh = window.innerHeight;
    canvasEl.width = Math.max(1, Math.round(vw * dpr));
    canvasEl.height = Math.max(1, Math.round(vh * dpr));
    bgDirty = true;
    scheduleDraw(true);
  }

  function setCanvasId(id) {
    if (canvasId === id) return;
    canvasId = id;
    tileStore.setCanvasId(id);
    optimistic.length = 0;
    liveStroke = null;
    scheduleDraw(true);
  }

  function onStroke(stroke, bbox) {
    // Drop matching optimistic stroke if server copy arrived
    for (let i = optimistic.length - 1; i >= 0; i--) {
      if (optimistic[i].serverId === stroke.id) optimistic.splice(i, 1);
    }
    if (tileStore.applyStroke(stroke, bbox)) scheduleDraw();
  }

  function onRemove(ids, bboxes) {
    if (tileStore.applyRemove(ids, bboxes)) scheduleDraw();
  }

  function onRestore(strokes, bboxes) {
    if (tileStore.applyRestore(strokes, bboxes)) scheduleDraw();
  }

  function addOptimistic(localId, stroke) {
    decodeStrokePoints(stroke);
    optimistic.push({ localId, stroke, serverId: null, fadeStart: null });
    scheduleDraw();
  }

  function confirmOptimistic(localId, serverStroke) {
    const idx = optimistic.findIndex((o) => o.localId === localId);
    if (idx >= 0) {
      optimistic[idx].serverId = serverStroke.id;
    }
    onStroke(serverStroke, null);
    const after = optimistic.findIndex((o) => o.localId === localId);
    if (after >= 0) optimistic.splice(after, 1);
    scheduleDraw();
  }

  function rejectOptimistic(localId) {
    const item = optimistic.find((o) => o.localId === localId);
    if (item) {
      item.fadeStart = performance.now();
      scheduleDraw();
    }
  }

  function sampleLuminance(sx, sy) {
    const w = camera.screenToWorld(sx, sy, vw, vh);
    const [r, g, b] = backgroundAt(w.x, w.y, camera.zoom);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  function getLoadedStrokes() {
    return tileStore.getLoadedStrokes();
  }

  resize();

  return {
    resize,
    setCanvasId,
    scheduleDraw,
    onStroke,
    onRemove,
    onRestore,
    setLiveStroke(s) { liveStroke = s; scheduleDraw(); },
    addOptimistic,
    confirmOptimistic,
    rejectOptimistic,
    sampleLuminance,
    getLoadedStrokes,
    setContrastHandler(fn) { onContrast = fn; },
    setOverlayDraw(fn) { overlayDraw = fn; scheduleDraw(); },
    get size() { return { vw, vh }; },
  };
}
