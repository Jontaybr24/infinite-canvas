// NSFW & Hate Symbol content analyzer + Safe Mode preference storage & toggle binding.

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

export function loadNsfwFilterPref(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    if (!storage) return true;
    if (storage.getItem('ic_age_verified') === 'under18') return true;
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

export function bindNsfwToggle(btnEl, onChange, opts = {}) {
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
      ? 'Safe mode is on (click to turn off)'
      : 'Safe mode is off (click to turn on)';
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
    if (enabled && opts.beforeDisable) {
      const ok = opts.beforeDisable(() => setEnabled(false, true));
      if (!ok) {
        if (btnEl && typeof btnEl.blur === 'function') btnEl.blur();
        return;
      }
    }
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

  const grid = new Map();
  const tryPair = (i, j) => {
    const it = items[i];
    const o = items[j];
    if (Math.abs(it.drawZ - o.drawZ) > 1.8) return;
    const extRatio = Math.max(it.extent, o.extent) / Math.max(Math.min(it.extent, o.extent), 1e-6);
    const widthRatio = Math.max(it.width, o.width) / Math.max(Math.min(it.width, o.width), 1e-6);
    if ((it.isWash || o.isWash) && (extRatio > 2.8 || widthRatio > 3.2)) return;
    if (!it.isDot && !o.isDot && (extRatio > 6.5 || widthRatio > 5.5)) return;
    if ((it.isDot || o.isDot) && (extRatio > 28 || widthRatio > 5)) return;

    const contained = (it.minx >= o.minx && it.maxx <= o.maxx && it.miny >= o.miny && it.maxy <= o.maxy)
      || (o.minx >= it.minx && o.maxx <= it.maxx && o.miny >= it.miny && o.maxy <= it.maxy);
    const yOverlap = Math.min(it.maxy, o.maxy) - Math.max(it.miny, o.miny);
    let pairPad = extRatio <= 4.5
      ? Math.min(Math.max(it.extent, o.extent) * 0.62, Math.min(it.extent, o.extent) * 1.45) + Math.min(it.width, o.width) * 1.5
      : Math.min(it.extent, o.extent) * 0.45 + Math.min(it.width, o.width) * 1.5;
    if (it.isDot || o.isDot) {
      pairPad = Math.max(pairPad, Math.max(it.extent, o.extent) * 0.85);
    }
    const xPad = yOverlap > 0 && extRatio <= 3.0 && !it.isWash && !o.isWash
      ? Math.max(pairPad, Math.min(it.extent, o.extent) * 1.08 + Math.min(it.width, o.width) * 1.5)
      : pairPad;
    if (
      contained
      || (
        it.maxx + xPad >= o.minx
        && it.minx - xPad <= o.maxx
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

export function analyzeStrokesForNsfw(records, opts = {}) {
  const threshold = opts.threshold ?? DETECTION_THRESHOLD;
  if (!records) return [];

  const items = [];
  for (const rec of records) {
    if (!rec) continue;
    const f = rec._nsfwFeat || extractStrokeFeatures(rec);
    f.drawZ = rec.q > 0 ? Math.log2(drawZoomFromQ(rec.q)) : 0;
    items.push(f);
  }
  if (items.length === 0) return [];

  const clusters = clusterByScaleAndSpace(items);
  const regions = [];

  for (let ci = 0; ci < clusters.length; ci++) {
    const feats = clusters[ci];
    let minx = Infinity; let maxx = -Infinity;
    let miny = Infinity; let maxy = -Infinity;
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

    if (explicitFlag) {
      regions.push({ minx, maxx, miny, maxy, score: 1, category: 'nsfw', reason: 'flagged', drawZ, strokeIds });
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
      const sSwas = detectSwastikaCluster(feats);
      if (sSwas >= threshold) {
        bestScore = sSwas;
        bestReason = 'hate_symbol';
        bestCategory = 'hate';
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
        score: bestScore, category: bestCategory, reason: bestReason,
        drawZ: rZSum / targetFeats.length, strokeIds: rIds,
      });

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
              drawZ, strokeIds: th.strokeIds,
            });
          }
        }
      }
      continue;
    }

    if (feats.length >= 3 && feats.length <= 180) {
      const textHits = detectProfanityRegions(feats);
      for (let ti = 0; ti < textHits.length; ti++) {
        const th = textHits[ti];
        if (th.score >= threshold) {
          regions.push({
            minx: th.minx, maxx: th.maxx, miny: th.miny, maxy: th.maxy,
            score: th.score, category: th.category || 'nsfw', reason: th.reason,
            drawZ, strokeIds: th.strokeIds,
          });
        }
      }
    }
  }

  return regions;
}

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

export function splitSfwNsfwLayers(strokes, flaggedIds) {
  if (!flaggedIds || flaggedIds.size === 0 || !strokes || strokes.length === 0) {
    return { sfw: strokes || [], nsfw: [], hasNsfw: false };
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
