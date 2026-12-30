// Client-side NSFW content filter: scale-aware clustering, seamless background-matched hiding, and SFW preservation.

import { backgroundAt } from '../shared/background.js';
import { drawZoomFromQ } from '../shared/codec.js';
import { drawStrokeIntoRect } from './stroke-store.js';
import {
  detectAnatomicalPairCluster,
  detectPhallicCluster,
  detectSwastikaCluster,
  extractStrokeFeatures,
} from './nsfw-shapes.js';
import { detectProfanityRegions } from './nsfw-text.js';

export const NSFW_STORAGE_KEY = 'ic_nsfw_filter';
const DETECTION_THRESHOLD = 0.72;
const BG_PATCH_GRID = 16;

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

  // Spatial hash bucketed by integer drawZ; check zb-1, zb, zb+1 so strokes across integer zoom
  // boundaries still cluster together when |drawZ_a - drawZ_b| <= 1.8.
  const grid = new Map();
  const tryPair = (i, j) => {
    const it = items[i];
    const o = items[j];
    if (Math.abs(it.drawZ - o.drawZ) > 1.8) return;
    const extRatio = Math.max(it.extent, o.extent) / Math.max(Math.min(it.extent, o.extent), 1e-6);
    const widthRatio = Math.max(it.width, o.width) / Math.max(Math.min(it.width, o.width), 1e-6);
    // Never glue wide translucent washes or giant backdrop strokes onto words/doodles inside them!
    if ((it.isWash || o.isWash) && (extRatio > 2.8 || widthRatio > 3.2)) return;
    if (!it.isDot && !o.isDot && (extRatio > 6.5 || widthRatio > 5.5)) return;
    if ((it.isDot || o.isDot) && (extRatio > 28 || widthRatio > 5)) return;

    const contained = (it.minx >= o.minx && it.maxx <= o.maxx && it.miny >= o.miny && it.maxy <= o.maxy)
      || (o.minx >= it.minx && o.maxx <= it.maxx && o.miny >= it.miny && o.maxy <= it.maxy);
    let pairPad = extRatio <= 4.5
      ? Math.min(Math.max(it.extent, o.extent) * 0.45, Math.min(it.extent, o.extent) * 1.4) + Math.min(it.width, o.width) * 1.5
      : Math.min(it.extent, o.extent) * 0.45 + Math.min(it.width, o.width) * 1.5;
    if (it.isDot || o.isDot) {
      pairPad = Math.max(pairPad, Math.max(it.extent, o.extent) * 0.85);
    }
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
  };

  for (let i = 0; i < n; i++) {
    const it = items[i];
    const zb = Math.round(it.drawZ);
    const ownCellSize = Math.max(1e-4, 256 / (2 ** zb));
    const pad = Math.min(it.extent * 0.5, ownCellSize * 0.65) + it.width;

    for (let dz = -1; dz <= 1; dz++) {
      const bz = zb + dz;
      const cellSize = Math.max(1e-4, 256 / (2 ** bz));
      const x0 = Math.floor((it.minx - pad) / cellSize);
      const x1 = Math.floor((it.maxx + pad) / cellSize);
      const y0 = Math.floor((it.miny - pad) / cellSize);
      const y1 = Math.floor((it.maxy + pad) / cellSize);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) continue;

      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const key = `${bz}:${cx}:${cy}`;
          const bucket = grid.get(key);
          if (bucket) {
            for (let k = 0; k < bucket.length; k++) tryPair(i, bucket[k]);
          }
          if (dz === 0) {
            let own = bucket;
            if (!own) { own = []; grid.set(key, own); }
            if (own.length < 256) own.push(i);
          }
        }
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

function parseHexRgb(hex) {
  if (typeof hex !== 'string' || hex.length < 7 || hex[0] !== '#') return [100, 116, 139];
  const v = parseInt(hex.slice(1, 7), 16);
  if (Number.isNaN(v)) return [100, 116, 139];
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function averageTintRgb(feats) {
  let r = 0;
  let g = 0;
  let b = 0;
  const n = Math.max(1, feats.length);
  for (let i = 0; i < feats.length; i++) {
    const rgb = parseHexRgb(feats[i].rec.color);
    r += rgb[0];
    g += rgb[1];
    b += rgb[2];
  }
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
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
      const hw = f.width * 1.15;
      if (f.minx - hw < minx) minx = f.minx - hw;
      if (f.maxx + hw > maxx) maxx = f.maxx + hw;
      if (f.miny - hw < miny) miny = f.miny - hw;
      if (f.maxy + hw > maxy) maxy = f.maxy + hw;
      zSum += f.drawZ;
      if (f.nsfw) explicitFlag = true;
      strokeIds.push(f.id);
    }
    const drawZ = zSum / feats.length;
    const tint = averageTintRgb(feats);

    if (explicitFlag) {
      regions.push({ minx, maxx, miny, maxy, score: 1, category: 'nsfw', reason: 'flagged', drawZ, strokeIds, tint });
      continue;
    }

    let bestScore = 0;
    let bestReason = null;
    let bestCategory = 'nsfw';
    let coreIndices = null;

    const clusterW = Math.max(1e-6, maxx - minx);
    const clusterH = Math.max(1e-6, maxy - miny);
    let bandCount = 0;
    for (let i = 0; i < feats.length; i++) {
      if (!feats[i].isDot && feats[i].h >= clusterH * 0.5 && feats[i].w <= clusterH * 1.4) bandCount++;
    }
    const isTextRow = feats.length >= 6 && clusterW / clusterH >= 2.8 && bandCount >= feats.length * 0.55;

    if (feats.length <= 60 && !isTextRow) {
      // Check hate symbols FIRST so swastikas are always flagged separately as category: 'hate'
      const sSwas = detectSwastikaCluster(feats);
      if (sSwas >= threshold) {
        bestScore = sSwas;
        bestReason = 'hate_symbol';
        bestCategory = 'hate';
        coreIndices = null;
      }

      if (bestCategory !== 'hate') {
        const phallic = detectPhallicCluster(feats);
        if (phallic.score > bestScore) {
          bestScore = phallic.score;
          bestReason = 'shape';
          bestCategory = 'nsfw';
          coreIndices = phallic.coreIndices;
        }

        const sPair = detectAnatomicalPairCluster(feats);
        if (sPair > bestScore) {
          bestScore = sPair;
          bestReason = 'anatomy';
          bestCategory = 'nsfw';
          coreIndices = null;
        }
      }
    }

    if (bestScore >= threshold) {
      // When a shape detector isolates coreIndices inside a larger scene cluster (e.g. a wash
      // or neighboring doodle that happened to overlap), flag ONLY the offending core strokes
      // plus any tiny accent marks inside their bounding box.
      let targetFeats = feats;
      if (coreIndices && coreIndices.length >= 2 && coreIndices.length < feats.length) {
        const coreSet = new Set(coreIndices);
        let cMinX = Infinity; let cMaxX = -Infinity; let cMinY = Infinity; let cMaxY = -Infinity;
        for (const ci2 of coreSet) {
          const cf = feats[ci2];
          if (cf.minx < cMinX) cMinX = cf.minx;
          if (cf.maxx > cMaxX) cMaxX = cf.maxx;
          if (cf.miny < cMinY) cMinY = cf.miny;
          if (cf.maxy > cMaxY) cMaxY = cf.maxy;
        }
        for (let k = 0; k < feats.length; k++) {
          if (coreSet.has(k) || feats[k].isWash) continue;
          const f = feats[k];
          if (f.cx >= cMinX && f.cx <= cMaxX && f.cy >= cMinY && f.cy <= cMaxY && f.extent <= Math.max(cMaxX - cMinX, cMaxY - cMinY) * 0.55) {
            coreSet.add(k);
          }
        }
        targetFeats = Array.from(coreSet).map((k) => feats[k]);
      }

      let rMinX = Infinity; let rMaxX = -Infinity; let rMinY = Infinity; let rMaxY = -Infinity;
      let rZSum = 0;
      const rIds = [];
      for (let k = 0; k < targetFeats.length; k++) {
        const tf = targetFeats[k];
        const hw = tf.width * 1.15;
        if (tf.minx - hw < rMinX) rMinX = tf.minx - hw;
        if (tf.maxx + hw > rMaxX) rMaxX = tf.maxx + hw;
        if (tf.miny - hw < rMinY) rMinY = tf.miny - hw;
        if (tf.maxy + hw > rMaxY) rMaxY = tf.maxy + hw;
        rZSum += tf.drawZ;
        rIds.push(tf.id);
      }

      regions.push({
        minx: rMinX, maxx: rMaxX, miny: rMinY, maxy: rMaxY,
        score: bestScore,
        category: bestCategory,
        reason: bestReason,
        drawZ: rZSum / targetFeats.length,
        strokeIds: rIds,
        tint,
      });
      // If only a subset of the cluster matched a shape, still scan the remaining strokes for text!
      const usedSet = new Set(rIds);
      const rest = feats.filter((f) => !usedSet.has(f.id));
      if (rest.length >= 3 && rest.length <= 180) {
        const textHits = detectProfanityRegions(rest);
        for (let ti = 0; ti < textHits.length; ti++) {
          const th = textHits[ti];
          if (th.score >= threshold) {
            regions.push({
              minx: th.minx, maxx: th.maxx, miny: th.miny, maxy: th.maxy,
              score: th.score, category: th.category || 'nsfw', reason: th.reason,
              drawZ, strokeIds: th.strokeIds, tint,
            });
          }
        }
      }
      continue;
    }

    if (feats.length >= 3 && feats.length <= 160) {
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
            category: th.category || 'nsfw',
            reason: th.reason,
            drawZ,
            strokeIds: th.strokeIds,
            tint,
          });
        }
      }
    }
  }

  return regions;
}

function smoothstep(t) {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

// Scale-responsive veil visibility: hides a flagged drawing only while its general silhouette
// is recognizable on screen (fades out when zoomed way out to a tiny speck OR zoomed deep inside
// it where only abstract strokes/nested drawings remain).
export function computeVeilVisibility(region, camera, vw, vh) {
  const rawW = (region.maxx - region.minx) * camera.zoom;
  const rawH = (region.maxy - region.miny) * camera.zoom;
  const rawMax = Math.max(rawW, rawH);

  // Too tiny on screen (< 10 px) to make out what it is -> no veil needed
  if (rawMax <= 10) return 0;
  const smallIn = rawMax < 28 ? smoothstep((rawMax - 10) / 18) : 1;

  // Deep zoom-in past the drawing's scale & far larger than the viewport -> general idea no longer visible
  const zoomPast = camera.z - (region.drawZ ?? 0);
  const viewRatio = rawMax / Math.max(1, Math.max(vw, vh));
  let deepOut = 1;
  if (zoomPast > 2.0 && viewRatio > 2.2) {
    const tZ = smoothstep((zoomPast - 2.0) / 1.4);
    const tV = smoothstep((viewRatio - 2.2) / 2.2);
    deepOut = 1 - Math.min(tZ, tV);
  }

  return smallIn * deepOut;
}

// Returns ALL flagged stroke IDs regardless of zoom scale so users in Safe Mode NEVER see
// even a 1 px trace of flagged items when zoomed far out OR zoomed deep inside.
export function getAllFlaggedStrokeIds(regions) {
  if (!regions || regions.length === 0) return null;
  const hidden = new Set();
  for (let i = 0; i < regions.length; i++) {
    const sids = regions[i].strokeIds;
    if (!sids) continue;
    for (let k = 0; k < sids.length; k++) hidden.add(sids[k]);
  }
  return hidden.size > 0 ? hidden : null;
}

// Legacy alias kept for scale-aware queries; Safe Mode uses getAllFlaggedStrokeIds for 100% invisibility.
export function getHiddenStrokeIdsForZoom(regions, tileZ) {
  if (tileZ == null) return getAllFlaggedStrokeIds(regions);
  if (!regions || regions.length === 0) return null;
  const scale = 2 ** tileZ;
  let hidden = null;
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    if (!r.strokeIds || r.strokeIds.length === 0) continue;
    const rawMax = Math.max(r.maxx - r.minx, r.maxy - r.miny) * scale;
    if (rawMax < 10) continue;
    const zoomPast = tileZ - (r.drawZ ?? 0);
    if (zoomPast >= 2.5 && rawMax > 2800) continue;
    if (!hidden) hidden = new Set();
    for (let k = 0; k < r.strokeIds.length; k++) hidden.add(r.strokeIds[k]);
  }
  return hidden;
}

// Partition a stroke list cleanly into separate SFW and NSFW layers.
export function splitSfwNsfwLayers(strokes, flaggedIds) {
  if (!flaggedIds || flaggedIds.size === 0) {
    return { sfw: strokes, nsfw: [], hasNsfw: false };
  }
  const sfw = [];
  const nsfw = [];
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (flaggedIds.has(s.id)) nsfw.push(s);
    else sfw.push(s);
  }
  return { sfw, nsfw, hasNsfw: nsfw.length > 0 };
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
          a.alpha = Math.max(a.alpha ?? 1, b.alpha ?? 1);
          a.feather = Math.max(a.feather ?? 16, b.feather ?? 16);
          a.clampL = Boolean(a.clampL || b.clampL);
          a.clampR = Boolean(a.clampR || b.clampR);
          a.clampT = Boolean(a.clampT || b.clampT);
          a.clampB = Boolean(a.clampB || b.clampB);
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

  let patchCanvas = null;
  let patchImg = null;
  let cachedVersion = -1;
  let cachedCanvasId = null;
  let cachedViewKey = '';
  let cachedRegions = [];

  function ensurePatchCanvas() {
    if (!patchCanvas) patchCanvas = makeCanvas(BG_PATCH_GRID, BG_PATCH_GRID);
    if (patchCanvas.width !== BG_PATCH_GRID || patchCanvas.height !== BG_PATCH_GRID) {
      patchCanvas.width = BG_PATCH_GRID;
      patchCanvas.height = BG_PATCH_GRID;
      patchImg = null;
    }
    return patchCanvas;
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

  // Paint a completely seamless, text-free background-matched patch over the flagged region
  // so hidden content looks as though it was never drawn (no badge, no tint, no visible box).
  function paintSeamlessBgPatch(ctx, rect, sampleBgFn) {
    const { x: rx, y: ry, w: rw, h: rh, alpha: patchAlpha = 1, feather = 12 } = rect;
    if (patchAlpha <= 0.01) return;
    const pc = ensurePatchCanvas();
    const pctx = pc.getContext('2d');

    if (typeof pctx.createImageData === 'function' && typeof pctx.putImageData === 'function') {
      if (!patchImg) patchImg = pctx.createImageData(BG_PATCH_GRID, BG_PATCH_GRID);
      const data = patchImg && patchImg.data;
      if (data) {
        let p = 0;
        for (let gy = 0; gy < BG_PATCH_GRID; gy++) {
          const sy = ry + ((gy + 0.5) / BG_PATCH_GRID) * rh;
          for (let gx = 0; gx < BG_PATCH_GRID; gx++) {
            const sx = rx + ((gx + 0.5) / BG_PATCH_GRID) * rw;
            const [br, bg, bb] = sampleBgFn(sx, sy);
            data[p++] = br;
            data[p++] = bg;
            data[p++] = bb;
            data[p++] = 255;
          }
        }
        pctx.putImageData(patchImg, 0, 0);
      }
    } else {
      const [br, bg, bb] = sampleBgFn(rx + rw * 0.5, ry + rh * 0.5);
      pctx.fillStyle = `rgb(${br}, ${bg}, ${bb})`;
      pctx.fillRect(0, 0, BG_PATCH_GRID, BG_PATCH_GRID);
    }

    const f = Math.min(feather, rw * 0.2, rh * 0.2);
    const steps = f >= 5
      ? [
        { k: 0, alpha: 0.4 },
        { k: 0.5, alpha: 0.78 },
        { k: 1.0, alpha: 1.0 },
      ]
      : [{ k: 0, alpha: 1.0 }];

    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      const d = f * st.k;
      const inL = rect.clampL ? 0 : d;
      const inR = rect.clampR ? 0 : d;
      const inT = rect.clampT ? 0 : d;
      const inB = rect.clampB ? 0 : d;
      const cx0 = rx + inL;
      const cy0 = ry + inT;
      const cw = Math.max(1, rw - inL - inR);
      const ch = Math.max(1, rh - inT - inB);
      const rad = (rect.clampL || rect.clampR || rect.clampT || rect.clampB)
        ? 0
        : Math.min(st.k >= 1 ? 10 : 18, cw * 0.14, ch * 0.14);

      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (rad > 0) {
        traceRoundedRect(ctx, cx0, cy0, cw, ch, rad);
        ctx.clip();
      } else {
        ctx.beginPath();
        ctx.rect(cx0, cy0, cw, ch);
        ctx.clip();
      }
      ctx.globalAlpha = st.alpha * patchAlpha;
      ctx.drawImage(pc, 0, 0, BG_PATCH_GRID, BG_PATCH_GRID, rx, ry, rw, rh);
      ctx.restore();
    }
  }

  function applyBlur(ctx, _stageCanvas, regions, camera, vw, vh, _dpr, getStrokeRecords) {
    if (!regions || regions.length === 0) return 0;
    const screenRects = [];
    const activeWorldBoxes = [];
    const flaggedIds = new Set();

    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      const alpha = computeVeilVisibility(r, camera, vw, vh);
      if (alpha <= 0.02) continue;

      const tl = camera.worldToScreen(r.minx, r.miny, vw, vh);
      const br = camera.worldToScreen(r.maxx, r.maxy, vw, vh);
      const rawW = br.x - tl.x;
      const rawH = br.y - tl.y;
      const corePad = Math.max(12, Math.min(36, Math.max(rawW, rawH) * 0.06));
      const feather = Math.max(10, Math.min(26, Math.max(rawW, rawH) * 0.06));
      const totalPad = corePad + feather;

      const ux0 = tl.x - totalPad;
      const uy0 = tl.y - totalPad;
      const ux1 = br.x + totalPad;
      const uy1 = br.y + totalPad;
      const x0 = Math.max(0, ux0);
      const y0 = Math.max(0, uy0);
      const x1 = Math.min(vw, ux1);
      const y1 = Math.min(vh, uy1);
      if (x1 - x0 < 4 || y1 - y0 < 4) continue;

      screenRects.push({
        x: x0,
        y: y0,
        w: x1 - x0,
        h: y1 - y0,
        alpha,
        feather,
        clampL: ux0 < 0,
        clampR: ux1 > vw,
        clampT: uy0 < 0,
        clampB: uy1 > vh,
      });

      const worldPad = totalPad / Math.max(camera.zoom, 1e-9);
      activeWorldBoxes.push({
        minx: r.minx - worldPad,
        maxx: r.maxx + worldPad,
        miny: r.miny - worldPad,
        maxy: r.maxy + worldPad,
      });
      if (r.strokeIds) {
        for (let k = 0; k < r.strokeIds.length; k++) flaggedIds.add(r.strokeIds[k]);
      }
    }
    if (screenRects.length === 0) return 0;

    const merged = mergeScreenRects(screenRects);
    const sampleBg = (sx, sy) => {
      const w = camera.screenToWorld(sx, sy, vw, vh);
      return backgroundAt(w.x, w.y, camera.zoom);
    };
    for (let i = 0; i < merged.length; i++) {
      paintSeamlessBgPatch(ctx, merged[i], sampleBg);
    }

    // Re-draw every non-flagged SFW stroke overlapping the erased patch (clipped to the patch rects)
    // so neighboring or overlapping SFW drawings remain 100% intact with zero overlap artifacts.
    if (typeof getStrokeRecords === 'function') {
      const viewTl = camera.screenToWorld(0, 0, vw, vh);
      const viewBr = camera.screenToWorld(vw, vh, vw, vh);
      const originX = camera.x - (vw * 0.5) / camera.zoom;
      const originY = camera.y - (vh * 0.5) / camera.zoom;
      const sfwToRestore = [];

      for (const rec of getStrokeRecords()) {
        if (!rec || flaggedIds.has(rec.id)) continue;
        const b = rec._bbox;
        if (!b) continue;
        if (b.maxx < viewTl.x || b.minx > viewBr.x || b.maxy < viewTl.y || b.miny > viewBr.y) continue;
        if (b.extent * camera.zoom < 1.5) continue;
        const dz = rec.q > 0 ? Math.log2(drawZoomFromQ(rec.q)) : 0;
        // Skip giant macro strokes that are already gradient-shifted in the tile layer
        if (rec.cover && camera.z - dz >= 1.5 && rec.width * camera.zoom >= 20) continue;

        for (let bi = 0; bi < activeWorldBoxes.length; bi++) {
          const wb = activeWorldBoxes[bi];
          if (b.maxx >= wb.minx && b.minx <= wb.maxx && b.maxy >= wb.miny && b.miny <= wb.maxy) {
            sfwToRestore.push(rec);
            break;
          }
        }
      }

      if (sfwToRestore.length > 0) {
        sfwToRestore.sort((a, b) => a.id - b.id);
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i < merged.length; i++) {
          const m = merged[i];
          ctx.rect(m.x, m.y, m.w, m.h);
        }
        ctx.clip();
        for (let i = 0; i < sfwToRestore.length; i++) {
          drawStrokeIntoRect(ctx, sfwToRestore[i], originX, originY, camera.zoom);
        }
        ctx.restore();
      }
    }

    return merged.length;
  }

  function blurPreview(ctx, canvasEl, regions, originX, originY, zoom, allStrokes = null) {
    if (!regions || regions.length === 0) return 0;
    const w = canvasEl.width;
    const h = canvasEl.height;
    const rects = [];
    const flaggedIds = new Set();
    const worldBoxes = [];

    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      const x0 = (r.minx - originX) * zoom;
      const y0 = (r.miny - originY) * zoom;
      const x1 = (r.maxx - originX) * zoom;
      const y1 = (r.maxy - originY) * zoom;
      const rawW = x1 - x0;
      const rawH = y1 - y0;
      if (rawW < 3 && rawH < 3) continue;
      const corePad = Math.max(8, Math.min(20, Math.max(rawW, rawH) * 0.06));
      const feather = Math.max(6, Math.min(16, Math.max(rawW, rawH) * 0.06));
      const totalPad = corePad + feather;
      const ux0 = x0 - totalPad;
      const uy0 = y0 - totalPad;
      const ux1 = x1 + totalPad;
      const uy1 = y1 + totalPad;
      const cx0 = Math.max(0, ux0);
      const cy0 = Math.max(0, uy0);
      const cx1 = Math.min(w, ux1);
      const cy1 = Math.min(h, uy1);
      if (cx1 - cx0 < 4 || cy1 - cy0 < 4) continue;
      rects.push({
        x: cx0,
        y: cy0,
        w: cx1 - cx0,
        h: cy1 - cy0,
        alpha: 1,
        feather,
        clampL: ux0 < 0,
        clampR: ux1 > w,
        clampT: uy0 < 0,
        clampB: uy1 > h,
      });
      const wp = totalPad / Math.max(zoom, 1e-9);
      worldBoxes.push({ minx: r.minx - wp, maxx: r.maxx + wp, miny: r.miny - wp, maxy: r.maxy + wp });
      if (r.strokeIds) {
        for (let k = 0; k < r.strokeIds.length; k++) flaggedIds.add(r.strokeIds[k]);
      }
    }
    if (rects.length === 0) return 0;
    const merged = mergeScreenRects(rects);
    const whiteBg = () => [255, 255, 255];
    for (let i = 0; i < merged.length; i++) {
      paintSeamlessBgPatch(ctx, merged[i], whiteBg);
    }

    if (Array.isArray(allStrokes) && allStrokes.length > 0) {
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < merged.length; i++) {
        const m = merged[i];
        ctx.rect(m.x, m.y, m.w, m.h);
      }
      ctx.clip();
      for (let i = 0; i < allStrokes.length; i++) {
        const s = allStrokes[i];
        if (!s || flaggedIds.has(s.id)) continue;
        const b = s._bbox;
        if (b && !worldBoxes.some((wb) => b.maxx >= wb.minx && b.minx <= wb.maxx && b.maxy >= wb.miny && b.miny <= wb.maxy)) {
          continue;
        }
        drawStrokeIntoRect(ctx, s, originX, originY, zoom);
      }
      ctx.restore();
    }
    return merged.length;
  }

  function trimMemory() {
    if (patchCanvas) { patchCanvas.width = 0; patchCanvas.height = 0; patchCanvas = null; }
    patchImg = null;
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
