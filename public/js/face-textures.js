// Offscreen per-face texture & tileStore cache for lifted 3D solids (loaded lazily on first solid use).
import { backgroundAt } from '../shared/background.js';
import { createTileStore } from './tiles.js';

const MAX_BYTES = 38 * 1024 * 1024, RASTER_BYTES = 4 * 1024 * 1024, FREE_MS = 2000, BG_N = 12;

function paintFaceBg(ctx, side, cx, cy, zoom, spanW) {
  const half = spanW * 0.5, step = spanW / (BG_N - 1), g = new Uint8ClampedArray(BG_N * BG_N * 4);
  let r0 = -1, g0 = -1, b0 = -1, uni = true;
  for (let j = 0; j < BG_N; j++) {
    const wy = cy - half + j * step;
    for (let i = 0; i < BG_N; i++) {
      const [r, gr, b] = backgroundAt(cx - half + i * step, wy, zoom);
      const o = (j * BG_N + i) * 4;
      g[o] = r; g[o + 1] = gr; g[o + 2] = b; g[o + 3] = 255;
      if (r0 < 0) { r0 = r; g0 = gr; b0 = b; } else if (uni && (r !== r0 || gr !== g0 || b !== b0)) uni = false;
    }
  }
  if (uni) { ctx.fillStyle = `rgb(${r0},${g0},${b0})`; ctx.fillRect(0, 0, side, side); return; }
  const tmp = document.createElement('canvas'); tmp.width = BG_N; tmp.height = BG_N;
  tmp.getContext('2d').putImageData(new ImageData(g, BG_N, BG_N), 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(tmp, 0, 0, side, side);
}

export function createFaceTextures({ onDirty, getNsfwEnabled, getMaxTime }) {
  const faces = new Map(), stores = new Map();
  let totalBytes = 0, freeTimer = 0, epoch = 1;

  function ensureStore(sid) {
    if (sid == null) return null;
    let st = stores.get(sid);
    if (!st) {
      st = createTileStore(() => {
        for (const f of faces.values()) if (f.sheetId === sid) f.dirty = true;
        if (onDirty) onDirty();
      }, { maxRasterBytes: RASTER_BYTES });
      st.setNsfwFilterEnabled(Boolean(getNsfwEnabled && getNsfwEnabled()));
      const mt = getMaxTime ? getMaxTime() : null;
      if (mt != null) st.setMaxTime(mt);
      st.setCanvasId(sid);
      stores.set(sid, st);
    }
    return st;
  }

  function cancelScheduledFree() { if (freeTimer) { clearTimeout(freeTimer); freeTimer = 0; } }

  function prepareVisible(solidObj, vis, solidState, activeCam, rPx, k, dpr, now, camOverrides = null) {
    cancelScheduledFree();
    const maxSide = vis.length > 6 ? 768 : 1024, keep = new Set(vis);
    let painted = 0, more = false;
    for (let i = 0; i < vis.length; i++) {
      const fi = vis[i], face = solidObj.faces[fi], sid = solidState.sheetIdFor(solidObj.name, fi);
      let polyMaxR = 1;
      for (const p of face.poly) { const d = Math.hypot(p[0], p[1]); if (d > polyMaxR) polyMaxR = d; }
      const side = Math.min(maxSide, Math.max(160, Math.ceil(Math.min(maxSide, Math.max(160, Math.ceil(2 * polyMaxR * rPx * k * dpr))) / 64) * 64));
      let e = faces.get(fi);
      if (!e) {
        const c = document.createElement('canvas'); c.width = side; c.height = side;
        e = { canvas: c, ctx: c.getContext('2d'), side, bytes: side * side * 4, dirty: true, sheetId: sid, polyMaxR, camKey: '', epoch: 0, lastUsed: now };
        totalBytes += e.bytes; faces.set(fi, e);
      } else {
        e.lastUsed = now;
        if (e.sheetId !== sid) { e.sheetId = sid; e.dirty = true; }
        if (Math.abs(e.side - side) >= 128 && side > e.side) {
          totalBytes = Math.max(0, totalBytes - e.bytes);
          e.canvas.width = side; e.canvas.height = side; e.side = side; e.bytes = side * side * 4; totalBytes += e.bytes; e.dirty = true;
        }
      }
      const camSrc = (camOverrides && camOverrides.get(fi))
        || (fi === solidState.faceIndex ? activeCam.getCoords() : solidState.getSavedCamera(solidObj.name, fi));
      const ck = `${camSrc.x.toFixed(3)},${camSrc.y.toFixed(3)},${camSrc.z.toFixed(3)},${rPx.toFixed(1)}`;
      if (e.camKey !== ck || e.epoch !== epoch) { e.camKey = ck; e.epoch = epoch; e.dirty = true; }
      if (e.dirty) {
        if (painted >= 2) { more = true; continue; }
        painted++;
        const fz = 2 ** camSrc.z, spanW = (2 * polyMaxR * rPx) / fz, effZ = e.side / spanW;
        e.ctx.setTransform(1, 0, 0, 1, 0, 0);
        paintFaceBg(e.ctx, e.side, camSrc.x, camSrc.y, fz, spanW);
        let ka = false;
        if (sid != null) {
          const st = ensureStore(sid);
          ka = st.drawVisible(e.ctx, {
            x: camSrc.x, y: camSrc.y, zoom: effZ,
            tileZoom() { const z = Math.floor(Math.log2(effZ) + 0.62); return z < -12 ? -12 : z > 12 ? 12 : z; },
          }, e.side, e.side, 1, now, false);
        }
        e.dirty = ka;
        if (ka) more = true;
      }
    }
    if (totalBytes > MAX_BYTES) {
      const evict = Array.from(faces.entries()).filter(([idx]) => !keep.has(idx)).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
      for (const [idx, e] of evict) {
        if (totalBytes <= MAX_BYTES) break;
        e.canvas.width = 0; e.canvas.height = 0; totalBytes = Math.max(0, totalBytes - e.bytes); faces.delete(idx);
      }
    }
    return more;
  }

  function markAllDirty() { epoch++; for (const f of faces.values()) f.dirty = true; }
  function freeAll() {
    cancelScheduledFree();
    for (const e of faces.values()) { e.canvas.width = 0; e.canvas.height = 0; }
    faces.clear();
    for (const st of stores.values()) st.trimMemory();
    stores.clear();
    totalBytes = 0;
  }

  return {
    prepareVisible,
    get: (fi) => faces.get(fi) || null,
    markAllDirty,
    setNsfwFilterEnabled(en) { for (const st of stores.values()) st.setNsfwFilterEnabled(Boolean(en)); markAllDirty(); },
    setMaxTime(ts) { for (const st of stores.values()) st.setMaxTime(ts); markAllDirty(); },
    applyLiveEvent(type, sid, p) {
      const st = stores.get(sid);
      if (st) {
        if (type === 'stroke') st.applyStroke(p.stroke, p.bbox);
        else if (type === 'remove') st.applyRemove(p.ids, p.bboxes);
        else if (type === 'restore') st.applyRestore(p.strokes, p.bboxes);
        else if (type === 'flags') st.applyFlags(p.updates, p.bboxes);
      }
      for (const f of faces.values()) if (f.sheetId === sid) f.dirty = true;
    },
    freeAll, cancelScheduledFree,
    scheduleFreeAfterLanding() { cancelScheduledFree(); freeTimer = setTimeout(() => { freeTimer = 0; freeAll(); }, FREE_MS); },
    get totalBytes() { return totalBytes; },
  };
}
