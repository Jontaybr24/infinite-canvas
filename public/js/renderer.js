// Tile LRU renderer, coarse background grid, live preview, and optimistic strokes.

import { backgroundAt } from '../shared/background.js';
import { decodePoints, fromBase64, measurePoints } from '../shared/codec.js';
import { BRUSH_META_MAP } from '../shared/brushes/meta.js';
import { drawStrokeToCtx } from '../shared/brushes/index.js';
import { fetchTile } from './net.js';

const TILE_PX = 512;
const BG_STEP = 48;
const MAX_TILES = 150;
const FADE_MS = 500;

function makeOffscreen(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function decodeStrokePoints(s) {
  if (s._pts) return s._pts;
  const bytes = typeof s.pts === 'string' ? fromBase64(s.pts) : s.pts;
  s._pts = decodePoints(bytes, s.ox, s.oy, s.q);
  if (!s._bbox) {
    const reach = BRUSH_META_MAP[s.brush]?.reach ?? 0.8;
    s._bbox = measurePoints(s._pts, s.width, reach);
  }
  return s._pts;
}

function drawStrokeIntoRect(ctx, stroke, originX, originY, scale) {
  const pts = decodeStrokePoints(stroke);
  const local = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    local[i] = {
      x: (pts[i].x - originX) * scale,
      y: (pts[i].y - originY) * scale,
      p: pts[i].p,
    };
  }
  drawStrokeToCtx(
    ctx,
    local,
    { color: stroke.color, opacity: stroke.opacity, width: stroke.width * scale },
    stroke.brush,
    stroke.seed,
  );
}

export function createRenderer(canvasEl, camera) {
  const ctx = canvasEl.getContext('2d');
  const tiles = new Map(); // key -> { key, canvasId, z, x, y, canvas, strokes, status, maxId }
  const inflight = new Map(); // key -> AbortController
  const optimistic = []; // { localId, stroke, bbox, serverId, fadeStart }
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

  function tileKey(cid, z, x, y) {
    return `${cid}:${z}:${x}:${y}`;
  }

  function touchTile(key, tile) {
    tiles.delete(key);
    tiles.set(key, tile);
    while (tiles.size > MAX_TILES) {
      const oldest = tiles.keys().next().value;
      tiles.delete(oldest);
    }
  }

  function renderTile(tile) {
    const tctx = tile.canvas.getContext('2d');
    tctx.clearRect(0, 0, TILE_PX, TILE_PX);
    const scale = 2 ** tile.z;
    const worldSize = TILE_PX / scale;
    const ox = tile.x * worldSize;
    const oy = tile.y * worldSize;
    tile.maxId = 0;
    for (let i = 0; i < tile.strokes.length; i++) {
      const s = tile.strokes[i];
      drawStrokeIntoRect(tctx, s, ox, oy, scale);
      if (s.id > tile.maxId) tile.maxId = s.id;
    }
  }

  function requestTile(cid, z, x, y) {
    const key = tileKey(cid, z, x, y);
    if (tiles.has(key) || inflight.has(key)) return;
    const ctrl = new AbortController();
    inflight.set(key, ctrl);

    fetchTile(cid, z, x, y, ctrl.signal).then((res) => {
      inflight.delete(key);
      if (cid !== canvasId || !res.ok || !res.data) return;
      const tile = {
        key,
        canvasId: cid,
        z,
        x,
        y,
        canvas: makeOffscreen(TILE_PX, TILE_PX),
        strokes: res.data.strokes || [],
        maxId: 0,
      };
      renderTile(tile);
      touchTile(key, tile);
      scheduleDraw();
    }).catch(() => {
      inflight.delete(key);
    });
  }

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

  function drawFallbackTile(cid, z, x, y, dx, dy, dw, dh) {
    // Try parent tiles (z-1, z-2)
    for (let dz = 1; dz <= 2; dz++) {
      const pz = z - dz;
      if (pz < -12) break;
      const factor = 1 << dz;
      const px = Math.floor(x / factor);
      const py = Math.floor(y / factor);
      const parent = tiles.get(tileKey(cid, pz, px, py));
      if (parent) {
        const subX = x - px * factor;
        const subY = y - py * factor;
        const sw = TILE_PX / factor;
        ctx.drawImage(parent.canvas, subX * sw, subY * sw, sw, sw, dx, dy, dw, dh);
        return;
      }
    }
    // Try child tiles (z+1)
    if (z < 10) {
      const cz = z + 1;
      for (let cy = 0; cy < 2; cy++) {
        for (let cx = 0; cx < 2; cx++) {
          const child = tiles.get(tileKey(cid, cz, x * 2 + cx, y * 2 + cy));
          if (child) {
            ctx.drawImage(
              child.canvas,
              0,
              0,
              TILE_PX,
              TILE_PX,
              dx + cx * dw * 0.5,
              dy + cy * dh * 0.5,
              dw * 0.5,
              dh * 0.5,
            );
          }
        }
      }
    }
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

    if (canvasId != null) {
      const z = camera.tileZoom();
      const tileWorld = TILE_PX / (2 ** z);
      const tl = camera.screenToWorld(0, 0, vw, vh);
      const br = camera.screenToWorld(vw, vh, vw, vh);
      const x0 = Math.floor(tl.x / tileWorld);
      const x1 = Math.floor(br.x / tileWorld);
      const y0 = Math.floor(tl.y / tileWorld);
      const y1 = Math.floor(br.y / tileWorld);
      const drawSize = tileWorld * camera.zoom;

      for (let ty = y0; ty <= y1; ty++) {
        const sy = (ty * tileWorld - camera.y) * camera.zoom + vh * 0.5;
        for (let tx = x0; tx <= x1; tx++) {
          const sx = (tx * tileWorld - camera.x) * camera.zoom + vw * 0.5;
          const key = tileKey(canvasId, z, tx, ty);
          const tile = tiles.get(key);
          if (tile) {
            touchTile(key, tile);
            ctx.drawImage(tile.canvas, sx, sy, drawSize, drawSize);
          } else {
            drawFallbackTile(canvasId, z, tx, ty, sx, sy, drawSize, drawSize);
            requestTile(canvasId, z, tx, ty);
          }
        }
      }
    }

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
    for (const ctrl of inflight.values()) ctrl.abort();
    inflight.clear();
    tiles.clear();
    optimistic.length = 0;
    liveStroke = null;
    scheduleDraw(true);
  }

  function boxesOverlap(a, b) {
    return a.maxx >= b.minx && a.minx <= b.maxx && a.maxy >= b.miny && a.miny <= b.maxy;
  }

  function tileBox(tile) {
    const worldSize = TILE_PX / (2 ** tile.z);
    return {
      minx: tile.x * worldSize,
      maxx: (tile.x + 1) * worldSize,
      miny: tile.y * worldSize,
      maxy: (tile.y + 1) * worldSize,
    };
  }

  function onStroke(stroke, bbox) {
    // Drop matching optimistic stroke if server copy arrived
    for (let i = optimistic.length - 1; i >= 0; i--) {
      if (optimistic[i].serverId === stroke.id) optimistic.splice(i, 1);
    }
    const pts = decodeStrokePoints(stroke);
    const box = bbox || stroke._bbox;
    const extent = Math.max(box.maxx - box.minx, box.maxy - box.miny);

    let changed = false;
    for (const tile of tiles.values()) {
      if (tile.canvasId !== canvasId) continue;
      const scale = 2 ** tile.z;
      if (extent * scale < 0.5) continue;
      if (!boxesOverlap(box, tileBox(tile))) continue;
      if (tile.strokes.some((s) => s.id === stroke.id)) continue;
      if (stroke.id > tile.maxId) {
        tile.strokes.push(stroke);
        tile.maxId = stroke.id;
        const worldSize = TILE_PX / scale;
        drawStrokeIntoRect(
          tile.canvas.getContext('2d'),
          stroke,
          tile.x * worldSize,
          tile.y * worldSize,
          scale,
        );
      } else {
        tile.strokes.push(stroke);
        tile.strokes.sort((a, b) => a.id - b.id);
        renderTile(tile);
      }
      changed = true;
    }
    if (changed || pts.length > 0) scheduleDraw();
  }

  function onRemove(ids, bboxes) {
    const idSet = new Set(ids);
    let changed = false;
    for (const tile of tiles.values()) {
      if (tile.canvasId !== canvasId) continue;
      if (bboxes && bboxes.length > 0) {
        const tb = tileBox(tile);
        if (!bboxes.some((b) => boxesOverlap(b, tb))) continue;
      }
      const before = tile.strokes.length;
      tile.strokes = tile.strokes.filter((s) => !idSet.has(s.id));
      if (tile.strokes.length !== before) {
        renderTile(tile);
        changed = true;
      }
    }
    if (changed) scheduleDraw();
  }

  function onRestore(strokes, bboxes) {
    let changed = false;
    for (let i = 0; i < strokes.length; i++) {
      const stroke = strokes[i];
      decodeStrokePoints(stroke);
      const box = (bboxes && bboxes[i]) || stroke._bbox;
      const extent = Math.max(box.maxx - box.minx, box.maxy - box.miny);
      for (const tile of tiles.values()) {
        if (tile.canvasId !== canvasId) continue;
        const scale = 2 ** tile.z;
        if (extent * scale < 0.5) continue;
        if (!boxesOverlap(box, tileBox(tile))) continue;
        if (tile.strokes.some((s) => s.id === stroke.id)) continue;
        tile.strokes.push(stroke);
        tile.strokes.sort((a, b) => a.id - b.id);
        renderTile(tile);
        changed = true;
      }
    }
    if (changed) scheduleDraw();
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
    const map = new Map();
    for (const tile of tiles.values()) {
      if (tile.canvasId !== canvasId) continue;
      for (const s of tile.strokes) {
        if (!map.has(s.id)) {
          decodeStrokePoints(s);
          map.set(s.id, s);
        }
      }
    }
    return Array.from(map.values());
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
