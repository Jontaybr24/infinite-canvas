// Pictures of the faces for the space view. Asks for all newly visible faces of a shape in ONE binary
// /api/face-batch request, decodes each stroke once, and paints every face onto its own small canvas.
// The hero face (the one looked at closely) gets a second, bigger canvas with many more strokes.
import { backgroundAt } from '../shared/background.js';
import { decodeRelativeCompact } from '../shared/codec.js';
import { FACE_UNIT } from '../shared/space-layout.js';
import { BRUSH_META_MAP } from '../shared/brushes/meta.js';
import { fetchFaceBatch } from './net.js';
import { drawStrokeIntoRect } from './stroke-store.js';

const MAX_BYTES = 38 * 1024 * 1024;
const MAX_CACHED_SHEETS = 56;
const HERO_SIDE_PX = 1024;
const PAINT_BUDGET_MS = 7;
const STROKES_PER_CLOCK_CHECK = 16;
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
export function decodeFaceStroke(raw) {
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
    cover: raw.cover,
    _relPts: dec.relPts,
    _ptCount: dec.count,
    _bbox: { minx, maxx, miny, maxy, extent: Math.max(maxx - minx, maxy - miny) },
  };
}

export function createFaceTextures({ onDirty, getNsfwEnabled, getMaxTime, papers = null, fetchFaceBatchFn, makeCanvas }) {
  const faces = new Map();       // `${solidName}:${fi}` (hero: with `:h`) -> texture entry
  const snapCache = new Map();   // `${sid}|${snapKey}` -> { sid, strokes, rev, lastUsed }
  const inflightKeys = new Set();
  let lateEvents = [];           // live changes that arrive while face strokes are loading
  let job = null;                // the face being painted: { e, canvas, ctx, strokes, next, ... }
  let workCanvas = null;
  let probe = null;              // 1 px canvas, see flush()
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
  function startJob(e, spanW, strokes, loaded, zoom, at) {
    if (!workCanvas) workCanvas = createCanvas(e.side, e.side);
    if (workCanvas.width !== e.side) { workCanvas.width = e.side; workCanvas.height = e.side; }
    const ctx = workCanvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    paintFaceBg(ctx, e.side, 0, 0, zoom, spanW);
    if (papers) papers.paintOnFace(ctx, at.solid, at.face, e.side, spanW);
    e.dirty = false;
    job = {
      e, ctx, strokes, loaded, next: 0, maxTime: maxTimeVal, scale: e.side / spanW, ox: -spanW / 2, oy: -spanW / 2,
      clip: { minx: 0, miny: 0, maxx: e.side, maxy: e.side },
    };
  }

  // Browsers only note down strokes and paint them later, all in one go. Looking at one pixel makes them
  // paint now, so the clock counts the real work.
  function flush() {
    if (!probe) probe = createCanvas(1, 1).getContext('2d');
    probe.drawImage(workCanvas, 0, 0, 1, 1, 0, 0, 1, 1);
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
      flush();
      if (clock() >= deadline && job.next < strokes.length) return false;
    }
    e.ctx.setTransform(1, 0, 0, 1, 0, 0);
    e.ctx.globalAlpha = 1;
    e.ctx.drawImage(workCanvas, 0, 0);
    e.painted = true;
    e.version = (e.version || 0) + 1;
    e.full = job.loaded;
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

  // Brings the pictures of the faces `vis` up to date; true while there is more to do. `unitPx` is how
  // many canvas pixels one face unit shows around the middle of the face, or tells it for each face.
  function prepareVisible(solidObj, vis, solidState, { unitPx, hero: heroFace = -1, now, budgetMs = PAINT_BUDGET_MS }) {
    cancelScheduledFree();
    const keep = new Set();
    const batchItems = [];
    const batchMeta = new Map();
    const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const deadline = clock() + budgetMs;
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
      const hero = fi === heroFace;
      const fKey = `${solidObj.name}:${fi}${hero ? ':h' : ''}`;
      const side = pickFaceSide(solidObj, hero);
      keep.add(fKey);
      let e = faces.get(fKey);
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

      const unit = typeof unitPx === 'function' ? unitPx(fi) : unitPx;
      const spanW = 2 * polyMaxR * unit;
      const zoom = FACE_UNIT / unit;
      const sk = sid != null ? snapKeyFor(sid, 0, 0, spanW, hero) : '';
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
        batchItems.push({ cid: sid, x: 0, y: 0, span: spanW, key, hero });
        batchMeta.set(key, { sk, sid });
      }

      if (!e.painted) {
        paintFaceBg(e.ctx, e.side, 0, 0, zoom, spanW);
        e.painted = true;
        if (!cachedSnap) e.dirty = false; // marked dirty again when its strokes arrive
      }
      if (e.dirty) waiting.push({ e, spanW, zoom, strokes: cachedSnap ? cachedSnap.strokes : [], loaded: Boolean(cachedSnap) || sid == null, hero, at: { solid: solidObj.name, face: fi } });
    }

    waiting.sort((a, b) => Number(b.hero) - Number(a.hero));
    if (job && !Array.from(faces.values()).includes(job.e)) job = null;
    while ((job || waiting.length > 0) && budgetMs > 0) {
      if (!job) {
        const w = waiting.shift();
        if (!w.e.dirty) continue;
        startJob(w.e, w.spanW, w.strokes, w.loaded, w.zoom, w.at);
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
            if (item.extra?.length > 0) { decoded.push(...item.extra); decoded.sort((a, b) => a.id - b.id); } // marks of the 3D brush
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
        .filter(([k, e]) => !keep.has(k) && e.lastUsed !== now)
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
    for (const f of faces.values()) if (sid == null || f.sheetId === sid) { f.painted = false; f.full = false; }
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
    // The best picture there is: the big one once it is finished and still in use
    get(fi, solidName, wantHero = true) {
      const base = faces.get(`${solidName}:${fi}`) || null;
      const hero = wantHero ? faces.get(`${solidName}:${fi}:h`) : null;
      return hero && ((hero.full && hero.painted) || !base) ? hero : base;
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
    markStale(sid = null) {
      for (const entry of snapCache.values()) if (sid === null || entry.sid === sid) entry.stale = true;
    },
    repaint() { epoch++; }, // other backgrounds
    hasInflight: () => inflightKeys.size > 0,
    freeAll,
    cancelScheduledFree,
    scheduleFreeAfterLanding() { cancelScheduledFree(); freeTimer = setTimeout(() => { freeTimer = 0; freeAll(); }, FREE_MS); },
    get totalBytes() { return totalBytes; },
  };
}
