// Client-side NSFW content filter: scale-aware clustering, preference toggle, and fast Canvas 2D region blur.

import { drawZoomFromQ } from '../shared/codec.js';
import {
  detectAnatomicalPairCluster,
  detectPhallicCluster,
  detectSwastikaCluster,
  extractStrokeFeatures,
} from './nsfw-shapes.js';
import { detectProfanityRegions } from './nsfw-text.js';

export const NSFW_STORAGE_KEY = 'ic_nsfw_filter';
const DETECTION_THRESHOLD = 0.72;
const MAX_SCRATCH_DIM = 96;

export function loadNsfwFilterPref(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    if (!storage) return true;
    const raw = storage.getItem(NSFW_STORAGE_KEY);
    if (raw === 'off' || raw === 'false' || raw === '0') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveNsfwFilterPref(enabled, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    if (!storage) return;
    storage.setItem(NSFW_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // ignore storage quota/privacy errors
  }
}

export function bindNsfwToggle(btnEl, onChange) {
  let enabled = loadNsfwFilterPref();

  function syncUi() {
    if (!btnEl) return;
    btnEl.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    btnEl.classList.toggle('active', enabled);
    const labelEl = btnEl.querySelector('.nav-toggle-label');
    const text = enabled ? 'Safe: On' : 'Safe: Off';
    if (labelEl) labelEl.textContent = text;
    else btnEl.textContent = text;
    btnEl.title = enabled
      ? 'NSFW blur filter is on (click to turn off)'
      : 'NSFW blur filter is off (click to turn on)';
  }

  function setEnabled(next, persist = true) {
    const val = Boolean(next);
    if (val === enabled) {
      syncUi();
      return;
    }
    enabled = val;
    if (persist) saveNsfwFilterPref(enabled);
    syncUi();
    if (onChange) onChange(enabled);
  }

  function handleClick() {
    setEnabled(!enabled, true);
    if (btnEl && typeof btnEl.blur === 'function') btnEl.blur();
  }

  function handleStorage(e) {
    if (e.key === NSFW_STORAGE_KEY) {
      setEnabled(loadNsfwFilterPref(), false);
    }
  }

  syncUi();
  if (btnEl) btnEl.addEventListener('click', handleClick);
  if (typeof window !== 'undefined') window.addEventListener('storage', handleStorage);

  return {
    isEnabled: () => enabled,
    setEnabled,
    destroy() {
      if (btnEl) btnEl.removeEventListener('click', handleClick);
      if (typeof window !== 'undefined') window.removeEventListener('storage', handleStorage);
    },
  };
}

function clusterByScaleAndSpace(items) {
  const n = items.length;
  if (n === 0) return [];
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x) => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  // Spatial hash bucketed by integer drawZ so clustering stays O(N) across huge zoom ranges
  const grid = new Map();
  for (let i = 0; i < n; i++) {
    const it = items[i];
    const zb = Math.round(it.drawZ);
    const cellSize = Math.max(1e-4, 256 / (2 ** zb));
    const pad = Math.min(it.extent * 0.5, cellSize * 0.65) + it.width;
    const x0 = Math.floor((it.minx - pad) / cellSize);
    const x1 = Math.floor((it.maxx + pad) / cellSize);
    const y0 = Math.floor((it.miny - pad) / cellSize);
    const y1 = Math.floor((it.maxy + pad) / cellSize);

    // Cap giant strokes so a single huge line doesn't flood the hash table
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) continue;

    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const key = `${zb}:${cx}:${cy}`;
        let bucket = grid.get(key);
        if (!bucket) { bucket = []; grid.set(key, bucket); }
        for (let k = 0; k < bucket.length; k++) {
          const j = bucket[k];
          const o = items[j];
          if (Math.abs(it.drawZ - o.drawZ) > 1.8) continue;
          const contained = (it.minx >= o.minx && it.maxx <= o.maxx && it.miny >= o.miny && it.maxy <= o.maxy)
            || (o.minx >= it.minx && o.maxx <= it.maxx && o.miny >= it.miny && o.maxy <= it.maxy);
          const extRatio = Math.max(it.extent, o.extent) / Math.max(Math.min(it.extent, o.extent), 1e-6);
          if (!contained && extRatio > 14) continue;
          const pairPad = Math.min(Math.max(it.extent, o.extent) * 0.45, Math.min(it.extent, o.extent) * 1.4)
            + Math.max(it.width, o.width) * 1.25;
          if (
            contained
            || (
              it.maxx + pairPad >= o.minx
              && it.minx - pairPad <= o.maxx
              && it.maxy + pairPad >= o.miny
              && it.miny - pairPad <= o.maxy
            )
          ) {
            union(i, j);
          }
        }
        if (bucket.length < 48) bucket.push(i);
      }
    }
  }

  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let g = groups.get(r);
    if (!g) { g = []; groups.set(r, g); }
    g.push(items[i]);
  }
  return Array.from(groups.values());
}

export function analyzeStrokesForNsfw(records, opts = {}) {
  const threshold = opts.threshold ?? DETECTION_THRESHOLD;
  if (!records) return [];

  const items = [];
  for (const rec of records) {
    if (!rec) continue;
    const f = extractStrokeFeatures(rec);
    const drawZ = rec.q > 0 ? Math.log2(drawZoomFromQ(rec.q)) : 0;
    f.drawZ = drawZ;
    items.push(f);
  }
  if (items.length === 0) return [];

  const clusters = clusterByScaleAndSpace(items);
  const regions = [];

  for (let ci = 0; ci < clusters.length; ci++) {
    const feats = clusters[ci];
    let minx = Infinity;
    let maxx = -Infinity;
    let miny = Infinity;
    let maxy = -Infinity;
    let zSum = 0;
    let explicitFlag = false;
    const strokeIds = [];

    for (let i = 0; i < feats.length; i++) {
      const f = feats[i];
      const hw = f.width * 0.6;
      if (f.minx - hw < minx) minx = f.minx - hw;
      if (f.maxx + hw > maxx) maxx = f.maxx + hw;
      if (f.miny - hw < miny) miny = f.miny - hw;
      if (f.maxy + hw > maxy) maxy = f.maxy + hw;
      zSum += f.drawZ;
      if (f.nsfw) explicitFlag = true;
      strokeIds.push(f.id);
    }
    const drawZ = zSum / feats.length;

    if (explicitFlag) {
      regions.push({ minx, maxx, miny, maxy, score: 1, reason: 'flagged', drawZ, strokeIds });
      continue;
    }

    let bestScore = 0;
    let bestReason = null;

    if (feats.length <= 40) {
      const sPhallic = detectPhallicCluster(feats);
      if (sPhallic > bestScore) { bestScore = sPhallic; bestReason = 'shape'; }

      const sPair = detectAnatomicalPairCluster(feats);
      if (sPair > bestScore) { bestScore = sPair; bestReason = 'anatomy'; }

      const sSwas = detectSwastikaCluster(feats);
      if (sSwas > bestScore) { bestScore = sSwas; bestReason = 'symbol'; }
    }

    if (bestScore >= threshold) {
      regions.push({ minx, maxx, miny, maxy, score: bestScore, reason: bestReason, drawZ, strokeIds });
      continue;
    }

    if (feats.length >= 3 && feats.length <= 64) {
      const textHits = detectProfanityRegions(feats);
      for (let ti = 0; ti < textHits.length; ti++) {
        const th = textHits[ti];
        if (th.score >= threshold) {
          regions.push({
            minx: th.minx,
            maxx: th.maxx,
            miny: th.miny,
            maxy: th.maxy,
            score: th.score,
            reason: th.reason,
            drawZ,
            strokeIds: th.strokeIds,
          });
        }
      }
    }
  }

  return regions;
}

function mergeScreenRects(rects) {
  if (rects.length <= 1) return rects;
  const out = rects.map((r) => ({ ...r }));
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i];
        const b = out[j];
        if (a.x <= b.x + b.w + 8 && a.x + a.w + 8 >= b.x && a.y <= b.y + b.h + 8 && a.y + a.h + 8 >= b.y) {
          const nx = Math.min(a.x, b.x);
          const ny = Math.min(a.y, b.y);
          const nx2 = Math.max(a.x + a.w, b.x + b.w);
          const ny2 = Math.max(a.y + a.h, b.y + b.h);
          a.x = nx;
          a.y = ny;
          a.w = nx2 - nx;
          a.h = ny2 - ny;
          out.splice(j, 1);
          merged = true;
          break;
        }
      }
      if (merged) break;
    }
  }
  return out;
}

function traceRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export function createNsfwBlurrer(opts = {}) {
  const makeCanvas = opts.makeCanvas || ((w, h) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  });

  let scratchA = null;
  let scratchB = null;
  let cachedVersion = -1;
  let cachedCanvasId = null;
  let cachedViewKey = '';
  let cachedRegions = [];

  function ensureScratch(w, h) {
    const aw = Math.max(2, Math.min(MAX_SCRATCH_DIM, w * 2));
    const ah = Math.max(2, Math.min(MAX_SCRATCH_DIM, h * 2));
    if (!scratchA) scratchA = makeCanvas(aw, ah);
    if (scratchA.width !== aw || scratchA.height !== ah) {
      scratchA.width = aw;
      scratchA.height = ah;
    }
    if (!scratchB) scratchB = makeCanvas(w, h);
    if (scratchB.width !== w || scratchB.height !== h) {
      scratchB.width = w;
      scratchB.height = h;
    }
    return { aw, ah };
  }

  function updateRegions(canvasId, strokeVersion, getRecords, camera, vw, vh) {
    const totalCount = getRecords.count ? getRecords.count() : 0;
    let viewKey = '';
    if (totalCount > 1500 && camera) {
      const zBucket = Math.round(camera.z);
      const step = Math.max(1, 512 / (2 ** zBucket));
      viewKey = `${zBucket}:${Math.floor(camera.x / step)}:${Math.floor(camera.y / step)}`;
    }
    if (canvasId === cachedCanvasId && strokeVersion === cachedVersion && viewKey === cachedViewKey) {
      return cachedRegions;
    }

    cachedCanvasId = canvasId;
    cachedVersion = strokeVersion;
    cachedViewKey = viewKey;

    if (totalCount > 1500 && camera && vw > 0 && vh > 0) {
      const tl = camera.screenToWorld(-vw * 0.5, -vh * 0.5, vw, vh);
      const br = camera.screenToWorld(vw * 1.5, vh * 1.5, vw, vh);
      const subset = [];
      for (const rec of getRecords()) {
        const b = rec._bbox;
        if (!b) continue;
        if (b.maxx < tl.x || b.minx > br.x || b.maxy < tl.y || b.miny > br.y) continue;
        const dz = rec.q > 0 ? Math.log2(drawZoomFromQ(rec.q)) : 0;
        if (Math.abs(dz - camera.z) > 4.5) continue;
        subset.push(rec);
      }
      cachedRegions = analyzeStrokesForNsfw(subset);
    } else {
      cachedRegions = analyzeStrokesForNsfw(getRecords());
    }
    return cachedRegions;
  }

  function blurRectOnCtx(ctx, sourceCanvas, rx, ry, rw, rh, dpr, showBadge) {
    const bx = Math.max(0, Math.floor(rx * dpr));
    const by = Math.max(0, Math.floor(ry * dpr));
    const bw = Math.min(sourceCanvas.width - bx, Math.ceil(rw * dpr));
    const bh = Math.min(sourceCanvas.height - by, Math.ceil(rh * dpr));
    if (bw < 2 || bh < 2) return;

    const blurDiv = Math.max(9, Math.min(22, Math.max(rw, rh) / 14));
    const tw = Math.max(6, Math.min(44, Math.round(rw / blurDiv)));
    const th = Math.max(6, Math.min(44, Math.round(rh / blurDiv)));
    const { aw, ah } = ensureScratch(tw, th);

    const ctxA = scratchA.getContext('2d');
    ctxA.imageSmoothingEnabled = true;
    ctxA.imageSmoothingQuality = 'high';
    ctxA.clearRect(0, 0, aw, ah);
    ctxA.drawImage(sourceCanvas, bx, by, bw, bh, 0, 0, aw, ah);

    const ctxB = scratchB.getContext('2d');
    ctxB.imageSmoothingEnabled = true;
    ctxB.imageSmoothingQuality = 'high';
    ctxB.clearRect(0, 0, tw, th);
    ctxB.drawImage(scratchA, 0, 0, aw, ah, 0, 0, tw, th);

    const radius = Math.min(24, rw * 0.24, rh * 0.24);

    // Feathered two-step clip: outer soft halo + inner opaque blur for seamless edge blending
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    traceRoundedRect(ctx, rx, ry, rw, rh, radius);
    ctx.clip();
    ctx.globalAlpha = 0.72;
    ctx.drawImage(scratchB, 0, 0, tw, th, rx, ry, rw, rh);
    ctx.restore();

    if (rw > 14 && rh > 14) {
      const inset = Math.min(6, rw * 0.12, rh * 0.12);
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      traceRoundedRect(ctx, rx + inset, ry + inset, rw - inset * 2, rh - inset * 2, Math.max(2, radius - inset));
      ctx.clip();
      ctx.globalAlpha = 1;
      ctx.drawImage(scratchB, 0, 0, tw, th, rx, ry, rw, rh);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.08)';
      ctx.fillRect(rx, ry, rw, rh);
      ctx.restore();
    }

    if (showBadge && rw >= 112 && rh >= 48) {
      const cx = rx + rw * 0.5;
      const cy = ry + rh * 0.5;
      const label = 'Blurred';
      ctx.save();
      ctx.font = '600 11px ui-monospace, "SF Mono", Menlo, monospace';
      const measured = typeof ctx.measureText === 'function' ? ctx.measureText(label) : null;
      const twText = measured && Number.isFinite(measured.width) ? measured.width : 48;
      const pw = twText + 18;
      const ph = 22;
      traceRoundedRect(ctx, cx - pw * 0.5, cy - ph * 0.5, pw, ph, 11);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.42)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = 'rgba(248, 250, 252, 0.88)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cx, cy + 0.5);
      ctx.restore();
    }
  }

  function applyBlur(ctx, stageCanvas, regions, camera, vw, vh, dpr) {
    if (!regions || regions.length === 0) return 0;
    const screenRects = [];
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      const tl = camera.worldToScreen(r.minx, r.miny, vw, vh);
      const br = camera.worldToScreen(r.maxx, r.maxy, vw, vh);
      const rawW = br.x - tl.x;
      const rawH = br.y - tl.y;
      if (rawW < 3 && rawH < 3) continue;
      const pad = Math.max(14, Math.min(48, Math.max(rawW, rawH) * 0.16));
      const x0 = Math.max(0, tl.x - pad);
      const y0 = Math.max(0, tl.y - pad);
      const x1 = Math.min(vw, br.x + pad);
      const y1 = Math.min(vh, br.y + pad);
      if (x1 - x0 < 4 || y1 - y0 < 4) continue;
      screenRects.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
    if (screenRects.length === 0) return 0;

    const merged = mergeScreenRects(screenRects);
    for (let i = 0; i < merged.length; i++) {
      const m = merged[i];
      blurRectOnCtx(ctx, stageCanvas, m.x, m.y, m.w, m.h, dpr, true);
    }
    return merged.length;
  }

  function blurPreview(ctx, canvasEl, regions, originX, originY, zoom) {
    if (!regions || regions.length === 0) return 0;
    const w = canvasEl.width;
    const h = canvasEl.height;
    const rects = [];
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      const x0 = (r.minx - originX) * zoom;
      const y0 = (r.miny - originY) * zoom;
      const x1 = (r.maxx - originX) * zoom;
      const y1 = (r.maxy - originY) * zoom;
      const rawW = x1 - x0;
      const rawH = y1 - y0;
      if (rawW < 3 && rawH < 3) continue;
      const pad = Math.max(10, Math.min(28, Math.max(rawW, rawH) * 0.16));
      const cx0 = Math.max(0, x0 - pad);
      const cy0 = Math.max(0, y0 - pad);
      const cx1 = Math.min(w, x1 + pad);
      const cy1 = Math.min(h, y1 + pad);
      if (cx1 - cx0 < 4 || cy1 - cy0 < 4) continue;
      rects.push({ x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 });
    }
    if (rects.length === 0) return 0;
    const merged = mergeScreenRects(rects);
    for (let i = 0; i < merged.length; i++) {
      const m = merged[i];
      blurRectOnCtx(ctx, canvasEl, m.x, m.y, m.w, m.h, 1, false);
    }
    return merged.length;
  }

  function trimMemory() {
    if (scratchA) { scratchA.width = 0; scratchA.height = 0; scratchA = null; }
    if (scratchB) { scratchB.width = 0; scratchB.height = 0; scratchB = null; }
  }

  function invalidate() {
    cachedVersion = -1;
    cachedRegions = [];
  }

  return {
    updateRegions,
    applyBlur,
    blurPreview,
    trimMemory,
    invalidate,
  };
}
