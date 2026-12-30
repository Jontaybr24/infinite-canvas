// Direct binary face-overview texture cache shared by solid-view and free-roam-3d.
// Batches all newly visible faces into ONE binary /api/face-batch request, decodes zero-copy
// relative strokes once per face, and paints onto fixed per-solid mip canvases (256-384 px)
// with a fast polyline renderer (40x+ faster than spawning 46 full tileStores).
import { backgroundAt } from '../shared/background.js';
import { decodeRelativeCompact } from '../shared/codec.js';
import { BRUSH_META_MAP } from '../shared/brushes/meta.js';
import { fetchFaceBatch } from './net.js';

const MAX_BYTES = 38 * 1024 * 1024;
const MAX_CACHED_SHEETS = 56;
const FREE_MS = 30_000;
const BG_N = 8;
const FACE_ALPHA = Object.freeze({
  highlighter: 0.36,
  watercolor: 0.52,
  marker: 0.84,
  charcoal: 0.74,
  chalk: 0.68,
  pencil: 0.76,
  spray: 0.58,
  stipple: 0.68,
});

function pickFaceSide(solidObj) {
  const cnt = solidObj && solidObj.faces ? solidObj.faces.length : 1;
  if (cnt >= 16) return 256;
  if (cnt >= 8) return 320;
  return 384;
}

function decodeFaceStroke(raw) {
  const reach = BRUSH_META_MAP[raw.brush]?.reach ?? 0.8;
  const dec = decodeRelativeCompact(raw.ptsBytes || raw.pts, raw.ox, raw.oy, raw.q, raw.width, reach);
  return {
    id: raw.id,
    brush: raw.brush,
    color: raw.color,
    opacity: raw.opacity,
    width: raw.width,
    ox: raw.ox,
    oy: raw.oy,
    t: raw.t ?? null,
    f: raw.f || 0,
    relPts: dec.relPts,
    count: dec.count,
  };
}

function paintFaceStrokes(ctx, side, cx, cy, effZ, strokes, nsfwEnabled, maxTimeMs) {
  if (!strokes || strokes.length === 0) return;
  const originX = cx - (side * 0.5) / effZ;
  const originY = cy - (side * 0.5) / effZ;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (nsfwEnabled && s.f > 0) continue;
    if (maxTimeMs != null && s.t != null && s.t > maxTimeMs) continue;
    const n = s.count;
    if (n <= 0) continue;
    const rel = s.relPts;
    const baseDx = s.ox - originX;
    const baseDy = s.oy - originY;
    const lw = Math.max(0.75, s.width * effZ);
    ctx.globalAlpha = Math.max(0.05, Math.min(1, s.opacity * (FACE_ALPHA[s.brush] ?? 1)));
    ctx.strokeStyle = s.color;
    ctx.lineWidth = lw;
    ctx.beginPath();
    const x0 = (baseDx + rel[0]) * effZ;
    const y0 = (baseDy + rel[1]) * effZ;
    ctx.moveTo(x0, y0);
    if (n === 1) {
      ctx.lineTo(x0 + 0.1, y0 + 0.1);
    } else {
      for (let k = 1; k < n; k++) {
        const j = k * 3;
        ctx.lineTo((baseDx + rel[j]) * effZ, (baseDy + rel[j + 1]) * effZ);
      }
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

export function createFaceTextures({ onDirty, getNsfwEnabled, getMaxTime, fetchFaceBatchFn, makeCanvas }) {
  const faces = new Map();       // `${solidName}:${fi}` -> texture entry
  const snapCache = new Map();   // `${sid}|${snapKey}` -> { sid, strokes, rev, lastUsed }
  const inflightKeys = new Set();
  let totalBytes = 0;
  let freeTimer = 0;
  let epoch = 1;
  let nextReqKey = 1;
  let nsfwFlag = Boolean(getNsfwEnabled && getNsfwEnabled());
  let maxTimeVal = getMaxTime ? getMaxTime() : null;
  let sharedBgCanvas = null;
  let sharedBgCtx = null;
  const bgBuf = new Uint8ClampedArray(BG_N * BG_N * 4);
  const batchFetcher = fetchFaceBatchFn || fetchFaceBatch;
  const createCanvas = makeCanvas || ((w, h) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  });

  function paintFaceBg(ctx, side, cx, cy, zoom, spanW) {
    const half = spanW * 0.5;
    const step = spanW / (BG_N - 1);
    let r0 = -1, g0 = -1, b0 = -1, uni = true;
    for (let j = 0; j < BG_N; j++) {
      const wy = cy - half + j * step;
      for (let i = 0; i < BG_N; i++) {
        const [r, gr, b] = backgroundAt(cx - half + i * step, wy, zoom);
        const o = (j * BG_N + i) * 4;
        bgBuf[o] = r; bgBuf[o + 1] = gr; bgBuf[o + 2] = b; bgBuf[o + 3] = 255;
        if (r0 < 0) { r0 = r; g0 = gr; b0 = b; }
        else if (uni && (r !== r0 || gr !== g0 || b !== b0)) uni = false;
      }
    }
    if (uni) {
      ctx.fillStyle = `rgb(${r0},${g0},${b0})`;
      ctx.fillRect(0, 0, side, side);
      return;
    }
    if (!sharedBgCanvas) {
      sharedBgCanvas = createCanvas(BG_N, BG_N);
      sharedBgCtx = sharedBgCanvas.getContext('2d');
    }
    sharedBgCtx.putImageData(new ImageData(bgBuf, BG_N, BG_N), 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(sharedBgCanvas, 0, 0, side, side);
  }

  function snapKeyFor(sid, cx, cy, spanW) {
    const qStep = Math.max(0.25, spanW * 0.02);
    return `${sid}|${Math.round(cx / qStep)},${Math.round(cy / qStep)},${Math.round(Math.log2(Math.max(1e-4, spanW)) * 8)}`;
  }

  function putSnapCache(sk, sid, strokes, rev, now) {
    snapCache.delete(sk);
    snapCache.set(sk, { sid, strokes, rev, lastUsed: now });
    while (snapCache.size > MAX_CACHED_SHEETS) {
      snapCache.delete(snapCache.keys().next().value);
    }
  }

  function cancelScheduledFree() {
    if (freeTimer) { clearTimeout(freeTimer); freeTimer = 0; }
  }

  function prepareVisible(solidObj, vis, solidState, activeCam, rPx, _k, _dpr, now, camOverrides = null) {
    cancelScheduledFree();
    const side = pickFaceSide(solidObj);
    const keep = new Set(vis);
    const batchItems = [];
    const batchMeta = new Map();
    let painted = 0;
    let more = false;

    for (let i = 0; i < vis.length; i++) {
      const fi = vis[i];
      const face = solidObj.faces[fi];
      const sid = solidState.sheetIdFor(solidObj.name, fi);
      let polyMaxR = 1;
      for (const p of face.poly) {
        const d = Math.hypot(p[0], p[1]);
        if (d > polyMaxR) polyMaxR = d;
      }
      const fKey = `${solidObj.name}:${fi}`;
      let e = faces.get(fKey);
      if (!e) {
        const c = createCanvas(side, side);
        e = {
          canvas: c, ctx: c.getContext('2d'), side, bytes: side * side * 4,
          dirty: true, sheetId: sid, polyMaxR, camKey: '', snapKey: '', epoch: 0, lastUsed: now,
        };
        totalBytes += e.bytes;
        faces.set(fKey, e);
      } else {
        e.lastUsed = now;
        e.polyMaxR = polyMaxR;
        if (e.sheetId !== sid) { e.sheetId = sid; e.dirty = true; }
      }

      const camSrc = (camOverrides && camOverrides.get(fi))
        || (fi === solidState.faceIndex ? activeCam.getCoords() : solidState.getSavedCamera(solidObj.name, fi));
      const fz = 2 ** camSrc.z;
      const spanW = (2 * polyMaxR * rPx) / fz;
      const sk = sid != null ? snapKeyFor(sid, camSrc.x, camSrc.y, spanW) : '';
      const ck = `${sk}|${e.side}`;
      if (e.camKey !== ck || e.epoch !== epoch) {
        e.camKey = ck;
        e.snapKey = sk;
        e.epoch = epoch;
        e.dirty = true;
      }

      const cachedSnap = sk ? snapCache.get(sk) : null;
      if (sk && !cachedSnap && !inflightKeys.has(sk)) {
        inflightKeys.add(sk);
        const key = (nextReqKey++) >>> 0;
        batchItems.push({ cid: sid, x: camSrc.x, y: camSrc.y, span: spanW, key });
        batchMeta.set(key, { sk, sid });
      }

      if (e.dirty) {
        if (painted >= 6) { more = true; continue; }
        painted++;
        const effZ = e.side / spanW;
        e.ctx.setTransform(1, 0, 0, 1, 0, 0);
        paintFaceBg(e.ctx, e.side, camSrc.x, camSrc.y, fz, spanW);
        if (cachedSnap) {
          paintFaceStrokes(e.ctx, e.side, camSrc.x, camSrc.y, effZ, cachedSnap.strokes, nsfwFlag, maxTimeVal);
        }
        e.dirty = false;
      }
    }

    if (batchItems.length > 0) {
      batchFetcher(batchItems).then((res) => {
        const ts = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (res && res.ok && Array.isArray(res.data)) {
          const updatedSnaps = new Set();
          for (let i = 0; i < res.data.length; i++) {
            const item = res.data[i];
            const meta = batchMeta.get(item.key);
            if (!meta) continue;
            inflightKeys.delete(meta.sk);
            const rawStrokes = (item.tile && item.tile.strokes) || [];
            const decoded = new Array(rawStrokes.length);
            for (let j = 0; j < rawStrokes.length; j++) {
              decoded[j] = decodeFaceStroke(rawStrokes[j]);
            }
            putSnapCache(meta.sk, meta.sid, decoded, item.tile ? item.tile.rev : 0, ts);
            updatedSnaps.add(meta.sk);
          }
          for (const meta of batchMeta.values()) inflightKeys.delete(meta.sk);
          let anyDirty = false;
          for (const f of faces.values()) {
            if (updatedSnaps.has(f.snapKey)) { f.dirty = true; anyDirty = true; }
          }
          if (anyDirty && onDirty) onDirty();
        } else {
          for (const meta of batchMeta.values()) inflightKeys.delete(meta.sk);
        }
      }).catch(() => {
        for (const meta of batchMeta.values()) inflightKeys.delete(meta.sk);
      });
    }

    if (totalBytes > MAX_BYTES) {
      const evict = Array.from(faces.entries())
        .filter(([k]) => !k.startsWith(`${solidObj.name}:`) || !keep.has(Number(k.split(':')[1])))
        .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
      for (const [k, e] of evict) {
        if (totalBytes <= MAX_BYTES) break;
        e.canvas.width = 0;
        e.canvas.height = 0;
        totalBytes = Math.max(0, totalBytes - e.bytes);
        faces.delete(k);
      }
    }
    return more || inflightKeys.size > 0;
  }

  function markAllDirty() {
    epoch++;
    for (const f of faces.values()) f.dirty = true;
  }

  function freeAll() {
    cancelScheduledFree();
    for (const e of faces.values()) { e.canvas.width = 0; e.canvas.height = 0; }
    faces.clear();
    snapCache.clear();
    inflightKeys.clear();
    totalBytes = 0;
  }

  return {
    prepareVisible,
    get: (fi, solidName = null) => {
      if (solidName) return faces.get(`${solidName}:${fi}`) || null;
      for (const [k, v] of faces) if (k.endsWith(`:${fi}`)) return v;
      return null;
    },
    markAllDirty,
    setNsfwFilterEnabled(en) {
      nsfwFlag = Boolean(en);
      markAllDirty();
    },
    setMaxTime(ts) {
      maxTimeVal = ts == null || !Number.isFinite(ts) ? null : Number(ts);
      markAllDirty();
    },
    applyLiveEvent(type, sid, p) {
      let touched = false;
      for (const entry of snapCache.values()) {
        if (entry.sid !== sid) continue;
        touched = true;
        if (type === 'stroke' && p && p.stroke) {
          try {
            entry.strokes.push(decodeFaceStroke(p.stroke));
          } catch {
            // ignore malformed live stroke
          }
        } else if (type === 'remove' && p && Array.isArray(p.ids)) {
          const drop = new Set(p.ids);
          entry.strokes = entry.strokes.filter((s) => !drop.has(s.id));
        } else if (type === 'restore' && p && Array.isArray(p.strokes)) {
          const seen = new Set(entry.strokes.map((s) => s.id));
          for (const raw of p.strokes) {
            if (!seen.has(raw.id)) {
              try { entry.strokes.push(decodeFaceStroke(raw)); } catch { /* ignore */ }
            }
          }
        } else if (type === 'flags' && p && Array.isArray(p.updates)) {
          const fm = new Map(p.updates.map((u) => [u.id, u.f || 0]));
          for (let i = 0; i < entry.strokes.length; i++) {
            const nf = fm.get(entry.strokes[i].id);
            if (nf !== undefined) entry.strokes[i].f = nf;
          }
        }
      }
      if (touched) {
        for (const f of faces.values()) if (f.sheetId === sid) f.dirty = true;
      }
    },
    hasInflight: () => inflightKeys.size > 0,
    freeAll,
    cancelScheduledFree,
    scheduleFreeAfterLanding() { cancelScheduledFree(); freeTimer = setTimeout(() => { freeTimer = 0; freeAll(); }, FREE_MS); },
    scheduleFree() { cancelScheduledFree(); freeTimer = setTimeout(() => { freeTimer = 0; freeAll(); }, FREE_MS); },
    get totalBytes() { return totalBytes; },
  };
}
