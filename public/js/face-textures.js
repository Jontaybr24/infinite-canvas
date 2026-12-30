// Direct binary face-overview texture cache shared by solid-view and free-roam-3d.
// Asks for all newly visible faces in ONE binary /api/face-batch request, decodes each stroke once,
// and paints every face onto its own small canvas. The hero face (the one the person came from) gets
// a big canvas and many more strokes, so lifting shows the same picture as the flat view.
import { backgroundAt } from '../shared/background.js';
import { decodeRelativeCompact } from '../shared/codec.js';
import { BRUSH_META_MAP } from '../shared/brushes/meta.js';
import { fetchFaceBatch } from './net.js';
import { drawStrokeIntoRect } from './stroke-store.js';

const MAX_BYTES = 38 * 1024 * 1024;
const MAX_CACHED_SHEETS = 56;
const HERO_SIDE_PX = 1024;
const PAINT_BUDGET_MS = 7;
const STROKES_PER_CLOCK_CHECK = 12;
const FREE_MS = 30_000;
const BG_N = 8;
function pickFaceSide(solidObj, hero) {
  if (hero) return HERO_SIDE_PX;
  const cnt = solidObj && solidObj.faces ? solidObj.faces.length : 1;
  if (cnt >= 16) return 320;
  if (cnt >= 8) return 384;
  return 512;
}

// Same record shape as the flat view's stroke store, so both use one painter and one set of brushes.
function decodeFaceStroke(raw) {
  const reach = BRUSH_META_MAP[raw.brush]?.reach ?? 0.8;
  const dec = decodeRelativeCompact(raw.ptsBytes || raw.pts, raw.ox, raw.oy, raw.q, raw.width, reach);
  const { minx, maxx, miny, maxy } = dec.bbox;
  return {
    id: raw.id,
    brush: raw.brush,
    color: raw.color,
    opacity: raw.opacity,
    width: raw.width,
    seed: raw.seed,
    ox: raw.ox,
    oy: raw.oy,
    q: raw.q,
    t: raw.t ?? null,
    f: raw.f || 0,
    _relPts: dec.relPts,
    _ptCount: dec.count,
    _bbox: { minx, maxx, miny, maxy, extent: Math.max(maxx - minx, maxy - miny) },
  };
}

export function createFaceTextures({ onDirty, getNsfwEnabled, getMaxTime, fetchFaceBatchFn, makeCanvas }) {
  const faces = new Map();       // `${solidName}:${fi}` -> texture entry
  const snapCache = new Map();   // `${sid}|${snapKey}` -> { sid, strokes, rev, lastUsed }
  const inflightKeys = new Set();
  let lateEvents = [];           // live changes that arrive while face strokes are loading
  let job = null;                // the face being painted: { e, canvas, ctx, strokes, next, ... }
  let workCanvas = null;
  let totalBytes = 0;
  let freeTimer = 0;
  let epoch = 1;
  let nextReqKey = 1;
  let failStreak = 0;
  let retryTimer = 0;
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

  function snapKeyFor(sid, cx, cy, spanW, hero) {
    const qStep = spanW * 0.02;
    return `${sid}|${hero ? 'h' : 's'}|${Math.round(cx / qStep)},${Math.round(cy / qStep)},${Math.round(Math.log2(Math.max(1e-4, spanW)) * 8)}`;
  }

  // Faces are painted off screen a few milliseconds at a time and shown only when finished.
  function startJob(e, cam, zoom, spanW, strokes) {
    if (!workCanvas) workCanvas = createCanvas(e.side, e.side);
    if (workCanvas.width !== e.side) { workCanvas.width = e.side; workCanvas.height = e.side; }
    const ctx = workCanvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    paintFaceBg(ctx, e.side, cam.x, cam.y, zoom, spanW);
    e.dirty = false;
    job = {
      e, ctx, strokes, next: 0, maxTime: maxTimeVal, scale: e.side / spanW, ox: cam.x - spanW / 2, oy: cam.y - spanW / 2,
      clip: { minx: 0, miny: 0, maxx: e.side, maxy: e.side },
    };
  }

  // Returns true when the job is finished (or was thrown away because its face changed).
  function stepJob(deadline, clock) {
    const { e, ctx, strokes, scale, ox, oy, clip, maxTime } = job;
    if (e.dirty || e.side !== workCanvas.width) { e.dirty = true; job = null; return true; }
    while (job.next < strokes.length) {
      const end = Math.min(strokes.length, job.next + STROKES_PER_CLOCK_CHECK);
      for (; job.next < end; job.next++) {
        const s = strokes[job.next];
        if (nsfwFlag && s.f > 0) continue;
        if (maxTime != null && s.t != null && s.t > maxTime) continue;
        drawStrokeIntoRect(ctx, s, ox, oy, scale, clip);
      }
      if (clock() >= deadline && job.next < strokes.length) return false;
    }
    e.ctx.setTransform(1, 0, 0, 1, 0, 0);
    e.ctx.globalAlpha = 1;
    e.ctx.drawImage(workCanvas, 0, 0);
    e.painted = true;
    if (e.redo) { e.redo = false; e.dirty = true; }
    job = null;
    return true;
  }

  function putSnapCache(sk, sid, strokes, rev, now) {
    snapCache.delete(sk);
    snapCache.set(sk, { sid, strokes, rev, lastUsed: now });
    while (snapCache.size > MAX_CACHED_SHEETS) {
      snapCache.delete(snapCache.keys().next().value);
    }
  }

  function noteFetchFailure(batchMeta) {
    for (const meta of batchMeta.values()) inflightKeys.delete(meta.sk);
    if (retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = 0; if (onDirty) onDirty(); }, Math.min(8000, 400 * (2 ** failStreak++)));
    if (retryTimer.unref) retryTimer.unref();
  }

  function cancelScheduledFree() {
    if (freeTimer) { clearTimeout(freeTimer); freeTimer = 0; }
  }

  function prepareVisible(solidObj, vis, solidState, activeCam, rPx, _k, _dpr, now, camOverrides = null) {
    cancelScheduledFree();
    const keep = new Set(vis);
    const batchItems = [];
    const batchMeta = new Map();
    const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const deadline = clock() + PAINT_BUDGET_MS;
    const waiting = [];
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
      const hero = fi === solidState.faceIndex;
      const side = pickFaceSide(solidObj, hero);
      let e = faces.get(fKey);
      if (e && e.side !== side) {
        totalBytes += (side * side - e.side * e.side) * 4;
        e.canvas.width = side;
        e.canvas.height = side;
        e.side = side;
        e.bytes = side * side * 4;
        e.painted = false;
        e.dirty = true;
      }
      if (!e) {
        const c = createCanvas(side, side);
        e = {
          canvas: c, ctx: c.getContext('2d'), side, bytes: side * side * 4,
          dirty: true, painted: false, sheetId: sid, polyMaxR, camKey: '', snapKey: '', epoch: 0, lastUsed: now,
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
      const sk = sid != null ? snapKeyFor(sid, camSrc.x, camSrc.y, spanW, hero) : '';
      const ck = `${sk}|${e.side}`;
      if (e.camKey !== ck || e.epoch !== epoch) {
        e.camKey = ck;
        e.snapKey = sk;
        e.epoch = epoch;
        e.dirty = true;
      }

      const cachedSnap = sk ? snapCache.get(sk) : null;
      if (sk && (!cachedSnap || cachedSnap.stale) && !inflightKeys.has(sk) && !retryTimer) {
        inflightKeys.add(sk);
        const key = (nextReqKey++) >>> 0;
        batchItems.push({ cid: sid, x: camSrc.x, y: camSrc.y, span: spanW, key, hero });
        batchMeta.set(key, { sk, sid });
      }

      if (!e.painted) {
        paintFaceBg(e.ctx, e.side, camSrc.x, camSrc.y, fz, spanW);
        e.painted = true;
        if (!cachedSnap) e.dirty = false; // marked dirty again when its strokes arrive
      }
      if (e.dirty) waiting.push({ e, camSrc, fz, spanW, strokes: cachedSnap ? cachedSnap.strokes : [], hero });
    }

    waiting.sort((a, b) => Number(b.hero) - Number(a.hero));
    if (job && !Array.from(faces.values()).includes(job.e)) job = null;
    while (job || waiting.length > 0) {
      if (!job) {
        const w = waiting.shift();
        if (!w.e.dirty) continue;
        startJob(w.e, w.camSrc, w.fz, w.spanW, w.strokes);
      }
      if (!stepJob(deadline, clock) || clock() >= deadline) break;
    }
    more = Boolean(job) || waiting.some((w) => w.e.dirty);

    if (batchItems.length > 0) {
      batchFetcher(batchItems).then((res) => {
        const ts = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (res && res.ok && Array.isArray(res.data)) {
          failStreak = 0;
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
          const late = lateEvents;
          if (inflightKeys.size === 0) lateEvents = [];
          for (const [type, sid, p] of late) applyToCache(type, sid, p);
          let anyDirty = false;
          for (const f of faces.values()) {
            if (updatedSnaps.has(f.snapKey)) { f.dirty = true; anyDirty = true; }
          }
          if (anyDirty && onDirty) onDirty();
        } else {
          noteFetchFailure(batchMeta);
        }
      }).catch(() => noteFetchFailure(batchMeta));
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

  function applyToCache(type, sid, p) {
    let touched = false;
    for (const entry of snapCache.values()) {
      if (entry.sid !== sid) continue;
      touched = true;
      if (type === 'stroke' && p && p.stroke) {
        if (entry.strokes.some((s) => s.id === p.stroke.id)) continue; // already in the loaded batch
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
    if (type === 'remove' || (type === 'flags' && nsfwFlag)) hideUntilRepainted(sid);
    if (touched) {
      for (const f of faces.values()) if (f.sheetId === sid) f.dirty = true;
    }
  }

  // The finished picture may hold art that must not be seen any more: show plain paper instead.
  function hideUntilRepainted(sid = null) {
    for (const f of faces.values()) if (sid == null || f.sheetId === sid) f.painted = false;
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
    lateEvents = [];
    job = null;
    workCanvas = null;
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
      if (nsfwFlag) hideUntilRepainted();
      markAllDirty();
    },
    setMaxTime(ts) {
      maxTimeVal = ts == null || !Number.isFinite(ts) ? null : Number(ts);
      // Let a half-painted face finish first, or dragging the time bar would never show anything.
      for (const f of faces.values()) if (job && job.e === f) f.redo = true; else f.dirty = true;
    },
    applyLiveEvent(type, sid, p) {
      if (inflightKeys.size > 0) lateEvents.push([type, sid, p]);
      applyToCache(type, sid, p);
    },
    // Live events were missed: keep the pictures, but load every face again when it is next seen.
    markStale() {
      for (const entry of snapCache.values()) entry.stale = true;
    },
    hasInflight: () => inflightKeys.size > 0,
    freeAll,
    cancelScheduledFree,
    scheduleFreeAfterLanding() { cancelScheduledFree(); freeTimer = setTimeout(() => { freeTimer = 0; freeAll(); }, FREE_MS); },
    scheduleFree() { cancelScheduledFree(); freeTimer = setTimeout(() => { freeTimer = 0; freeAll(); }, FREE_MS); },
    get totalBytes() { return totalBytes; },
  };
}
