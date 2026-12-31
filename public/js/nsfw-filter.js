// NSFW & Hate Symbol content analyzer + Safe Mode preference storage & toggle binding.

import { drawZoomFromQ } from '../shared/codec.js';
import {
  detectAnatomicalPairCluster,
  detectPhallicCluster,
  detectSwastikaCluster,
  extractStrokeFeatures,
} from './nsfw-shapes.js';
import { detectProfanityRegions } from './nsfw-text.js';
import { byArtist, isPartOfLongerWord, missingLetterParts, wordCandidates } from './stroke-groups.js';

import {
  NSFW_STORAGE_KEY,
  bindNsfwToggle,
  loadNsfwFilterPref,
  saveNsfwFilterPref,
} from './safe-mode.js';
export {
  NSFW_STORAGE_KEY,
  bindNsfwToggle,
  loadNsfwFilterPref,
  saveNsfwFilterPref,
};

const DETECTION_THRESHOLD = 0.72;
const MAX_SHAPE_STROKES = 60;

// Looks for words in every group that may have been written in one go, and in all strokes together. The
// longest and clearest reading wins, and a word over a drawing takes only its own letters with it.
function findWords(feats, focus) {
  const all = [];
  const read = new Map();
  for (const { feats: group, strict, drawnBy } of wordCandidates(feats)) {
    if (focus && !group.some((f) => focus.has(f.id))) continue;
    for (const h of detectProfanityRegions(group, read)) {
      if (h.score < DETECTION_THRESHOLD) continue;
      if (strict) {
        // Petals and windows of one color are rows of closed loops; written words also have open lines.
        const ids = new Set(h.strokeIds);
        if (!group.some((f) => ids.has(f.id) && !f.isClosed && !f.isDot)) continue;
        if (drawnBy && isPartOfLongerWord(h, drawnBy)) continue;
      }
      all.push({ h, drawnBy });
    }
  }
  all.sort((a, b) => b.h.word.length - a.h.word.length || b.h.rawAvg - a.h.rawAvg);
  const hits = [];
  const found = new Set();
  for (const { h, drawnBy } of all) {
    if (h.strokeIds.some((id) => found.has(id))) continue;
    const parts = drawnBy ? missingLetterParts(h, drawnBy).filter((id) => !found.has(id)) : [];
    const strokeIds = [...h.strokeIds, ...parts];
    for (const id of strokeIds) found.add(id);
    hits.push({ ...h, strokeIds });
  }
  return hits;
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

function boundsOf(feats) {
  let minx = Infinity; let maxx = -Infinity;
  let miny = Infinity; let maxy = -Infinity;
  let zSum = 0;
  for (const f of feats) {
    const hw = f.width * 1.15;
    if (f.minx - hw < minx) minx = f.minx - hw;
    if (f.maxx + hw > maxx) maxx = f.maxx + hw;
    if (f.miny - hw < miny) miny = f.miny - hw;
    if (f.maxy + hw > maxy) maxy = f.maxy + hw;
    zSum += f.drawZ;
  }
  return { minx, maxx, miny, maxy, drawZ: zSum / feats.length };
}

function isTextRow(feats) {
  if (feats.length < 6) return false;
  const b = boundsOf(feats);
  const w = Math.max(1e-6, b.maxx - b.minx);
  const h = Math.max(1e-6, b.maxy - b.miny);
  if (w / h < 2.8) return false;
  let band = 0;
  for (const f of feats) if (!f.isDot && f.h >= h * 0.5 && f.w <= h * 1.4) band++;
  return band >= feats.length * 0.55;
}

// The strokes of `feats` that make up a hate symbol or an explicit shape, or null.
function findShape(feats, threshold) {
  if (feats.length === 0 || feats.length > MAX_SHAPE_STROKES || isTextRow(feats)) return null;
  const swastika = detectSwastikaCluster(feats);
  if (swastika >= threshold) return { score: swastika, category: 'hate', reason: 'hate_symbol', feats };

  let best = null;
  const phallic = detectPhallicCluster(feats);
  if (phallic.score >= threshold) {
    best = { score: phallic.score, category: 'nsfw', reason: 'shape', feats };
    const core = phallic.coreIndices;
    if (core && core.length >= 2 && core.length < feats.length) {
      const box = boundsOf(core.map((k) => feats[k]));
      const span = Math.max(box.maxx - box.minx, box.maxy - box.miny);
      const coreSet = new Set(core);
      best.feats = feats.filter((f, k) => coreSet.has(k) || (
        !f.isWash && f.extent <= span * 0.55
        && f.cx >= box.minx && f.cx <= box.maxx && f.cy >= box.miny && f.cy <= box.maxy
      ));
    }
  }
  const pair = detectAnatomicalPairCluster(feats);
  if (pair >= threshold && (!best || pair > best.score)) {
    best = { score: pair, category: 'nsfw', reason: 'anatomy', feats };
  }
  return best;
}

// records: strokes with `id`, points and, when known, `artist` (any stable string per person).
// opts.focusIds: only look at what these strokes are part of (used when one stroke was added).
export function analyzeStrokesForNsfw(records, opts = {}) {
  const threshold = opts.threshold ?? DETECTION_THRESHOLD;
  const focus = opts.focusIds || null;
  if (!records) return [];

  const items = [];
  for (const rec of records) {
    if (!rec) continue;
    const f = rec._nsfwFeat || extractStrokeFeatures(rec);
    f.drawZ = rec.q > 0 ? Math.log2(drawZoomFromQ(rec.q)) : 0;
    items.push(f);
  }
  if (items.length === 0) return [];

  const regions = [];
  const addRegion = (feats, info) => {
    regions.push({ ...boundsOf(feats), ...info, strokeIds: feats.map((f) => f.id) });
  };

  for (const feats of clusterByScaleAndSpace(items)) {
    if (focus && !feats.some((f) => focus.has(f.id))) continue;
    if (feats.some((f) => f.nsfw)) {
      addRegion(feats, { score: 1, category: 'nsfw', reason: 'flagged' });
      continue;
    }

    const used = new Set();
    for (const h of findWords(feats, focus)) {
      if (h.score < threshold) continue;
      const ids = new Set(h.strokeIds);
      for (const id of ids) used.add(id);
      addRegion(feats.filter((f) => ids.has(f.id)), { score: h.score, category: h.category || 'nsfw', reason: h.reason });
    }
    if (used.size === 0 && isTextRow(feats)) continue; // plain writing, not a picture

    // Shapes: first in what each person drew alone, then in everything that is left together.
    let rest = used.size > 0 ? feats.filter((f) => !used.has(f.id)) : feats;
    const takeShape = (group) => {
      if (focus && !group.some((f) => focus.has(f.id))) return;
      const shape = findShape(group, threshold);
      if (!shape) return;
      addRegion(shape.feats, { score: shape.score, category: shape.category, reason: shape.reason });
      const hit = new Set(shape.feats);
      rest = rest.filter((f) => !hit.has(f));
    };
    const artists = byArtist(rest);
    if (artists.size > 1) for (const own of artists.values()) takeShape(own);
    takeShape(rest);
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
