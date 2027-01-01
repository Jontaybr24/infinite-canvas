// NSFW & Hate Symbol content analyzer + Safe Mode preference storage & toggle binding.

import { drawZoomFromQ } from '../shared/codec.js';
import {
  detectAnatomicalPairCluster,
  detectPhallicCluster,
  detectSwastikaCluster,
  extractStrokeFeatures,
} from './nsfw-shapes.js';
import { findFilled, findHatchedArch, withoutHatching } from './nsfw-blobs.js';
import { sameInk } from './nsfw-features.js';
import { detectBloodSplatter } from './nsfw-gore.js';
import { goesOn, jointLines, writingLines } from './nsfw-lines.js';
import { inFocus, joinPieces, turnedLines, twoRows } from './nsfw-prepare.js';
import { allowSteps, piecesOfLonger, readPrepared, readRun, readWhole, wasCut } from './nsfw-read.js';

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
const MAX_GORE_STROKES = 200;
const MAX_PATCHED_STROKES = 24;
const JOINT_LEAD = 0.015; // letters of several people can be combined in many ways, so they have to be clearer
const LINE_END = 40; // strokes at the end of a line that may still be one word
const JOIN_PART = 2000; // strokes looked through for short pieces at once
const MAX_HELD = 400; // strokes whose letters are kept at once

function byArtist(feats) {
  const map = new Map();
  for (const f of feats) {
    const a = (f.rec && f.rec.artist) || '';
    const own = map.get(a);
    if (own) own.push(f);
    else map.set(a, [f]);
  }
  return map;
}

// Rude words in what each person wrote, stroke after stroke. The longest and clearest reading wins, and a
// word over a drawing takes only its own letters with it.
function findWords(feats, focus) {
  const all = [];
  const lines = []; // per person
  for (const mine of byArtist(feats).values()) {
    const own = mine.filter((f) => !f.empty);
    const written = writingLines(own, 1);
    lines.push(written);
    if (focus && !own.some((f) => focus.has(f.id))) continue;
    all.push(...ownWords(own, written, focus));
    // In parts that overlap by a long word, because a full canvas has too many strokes to hold them all twice
    for (let from = 0; from < own.length; from += JOIN_PART) {
      const part = own.slice(Math.max(0, from - LINE_END), from + JOIN_PART);
      const joined = joinPieces(part);
      if (joined) all.push(...ownWords(joined, writingLines(joined, 1).filter((run) => run.some((f) => f.ids)), focus));
      if (!focus) for (const f of part) f.letGo();
    }
  }
  if (lines.length > 1) {
    const artist = new Map(feats.map((f) => [f.id, f.rec.artist]));
    const held = new Set(); // the same strokes come up in many combinations: their letters are read once
    const letGo = () => { for (const f of held) f.letGo(); held.clear(); };
    for (const { feats: run, beside } of jointLines(lines, focus)) {
      if (!focus) {
        if (held.size > MAX_HELD) letGo();
        for (const f of run) held.add(f);
      }
      for (const hit of readRun(run, focus, true)) {
        const people = new Set(hit.strokeIds.map((id) => artist.get(id)));
        if (people.size > 1 && hit.rawAvg >= hit.floor + JOINT_LEAD && !goesOn(hit, beside)) all.push(hit);
      }
    }
    letGo();
  }
  return clearest(all);
}

// `own`: all strokes of one person, `written`: the lines of writing among them.
function ownWords(own, written, focus) {
  const found = [];
  const has = new Set(); // lines with a word in them
  for (const run of written) {
    const hits = readRun(run, focus);
    if (hits.length > 0) has.add(run);
    found.push(...hits);
  }
  for (const run of turnedLines(own, focus)) found.push(...readPrepared(run, focus));
  for (let i = 1; i < written.length; i++) {
    const [a, b] = [written[i - 1], written[i]];
    if (has.has(a) || has.has(b) || (focus && !b.some((f) => inFocus(f, focus)))) continue;
    const both = twoRows(a, b);
    if (!both) continue;
    found.push(...readWhole(both, focus));
    if (!focus) for (const f of [...a, ...b]) f.letGo();
  }
  return found;
}

// A stroke was added: which strokes of the same person were read as a word before and are now the beginning of
// a longer, harmless one? Without this "ass" would stay hidden in "assist".
export function grownLonger(records, id) {
  const rec = records.find((r) => r.id === id);
  if (!rec) return [];
  const mine = records.filter((r) => r.artist === rec.artist).map((r) => {
    const f = r._nsfwFeat || extractStrokeFeatures(r);
    f.drawZ = r.q > 0 ? Math.log2(drawZoomFromQ(r.q)) : 0;
    return f;
  }).filter((f) => f.pts.length > 0);
  const line = writingLines(mine).find((run) => run.some((f) => f.id === id));
  return line ? piecesOfLonger(line.slice(-LINE_END)) : [];
}

// Letters that were not made in reading order, or not all by the same hand: read them from left to right.
function findPatchedWord(feats, focus) {
  if (feats.length < 3 || feats.length > MAX_PATCHED_STROKES) return [];
  if (madeInOrder(feats)) return []; // read before, line by line
  return clearest(readRun(feats.slice().sort((a, b) => a.minx - b.minx), focus));
}

// One person, from left to right, with no more than the way back within one letter
function madeInOrder(feats) {
  const tall = feats.reduce((t, f) => Math.max(t, f.h), 0);
  let far = -Infinity;
  for (const f of feats.slice().sort((a, b) => a.id - b.id)) {
    if (f.rec.artist !== feats[0].rec.artist || f.minx < far - tall * 0.75) return false;
    far = Math.max(far, f.minx);
  }
  return true;
}

function clearest(all) {
  all.sort((a, b) => b.word.length - a.word.length || b.rawAvg - a.rawAvg);
  const found = new Set();
  return all.filter((h) => {
    if (h.strokeIds.some((id) => found.has(id))) return false;
    for (const id of h.strokeIds) found.add(id);
    return true;
  });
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

// The strokes of `feats` that make up a hate symbol, a bloody or an explicit picture, or null.
function findShape(feats, threshold) {
  const blood = feats.length <= MAX_GORE_STROKES ? detectBloodSplatter(feats) : null;
  if (blood) return { score: 0.9, category: 'nsfw', reason: 'gore', feats: blood };
  if (feats.length === 0 || feats.length > MAX_SHAPE_STROKES || isTextRow(feats)) return null;
  const swastika = detectSwastikaCluster(feats);
  if (swastika >= threshold) return { score: swastika, category: 'hate', reason: 'hate_symbol', feats };

  return findOutlined(feats, feats, threshold) || findHatched(feats, threshold);
}

// `lines` is what is looked at, `feats` all of the drawing
function findOutlined(lines, feats, threshold) {
  let best = null;
  const phallic = detectPhallicCluster(lines);
  if (phallic.score >= threshold) {
    best = { score: phallic.score, category: 'nsfw', reason: 'shape', feats };
    const core = phallic.coreIndices;
    if (core && core.length >= 2 && core.length < feats.length) {
      const own = new Set(core.map((k) => lines[k]));
      const box = boundsOf([...own]);
      const span = Math.max(box.maxx - box.minx, box.maxy - box.miny);
      best.feats = feats.filter((f) => own.has(f) || (
        !f.isWash && f.extent <= span * 0.55
        && f.cx >= box.minx && f.cx <= box.maxx && f.cy >= box.miny && f.cy <= box.maxy
      ));
    }
  }
  const pair = detectAnatomicalPairCluster(lines);
  if (pair >= threshold && (!best || pair > best.score)) {
    best = { score: pair, category: 'nsfw', reason: 'anatomy', feats };
  }
  return best;
}

// The same with round parts that are hatched, for which both of them have to be
function findHatched(feats, threshold) {
  const plain = withoutHatching(feats);
  const arch = plain && findHatchedArch(feats, plain);
  if (arch) return { score: 0.85, category: 'nsfw', reason: 'shape', feats: arch };
  const phallic = plain && detectPhallicCluster(plain.lines);
  if (!phallic || phallic.score < threshold || !phallic.coreIndices) return null;
  return phallic.coreIndices.slice(0, 2).every((k) => plain.hatched.has(plain.lines[k]))
    ? findOutlined(plain.lines, feats, threshold) : null;
}

const follows = (f, l) => l.extent <= f.extent * 1.5 && f.extent <= l.extent * 1.5 && Math.abs(f.cx - l.cx) + Math.abs(f.cy - l.cy) <= l.extent * 0.6
  && f.pts.every((p) => l.pts.some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= l.extent * 0.2));

// Strokes that follow those of a word: a shadow, or the same letters once more in another color
function secondPass(letters, items, used) {
  const own = new Set(letters);
  const box = boundsOf(letters);
  const tall = Math.max(...letters.map((f) => f.extent));
  const pad = tall * 0.2;
  const hands = new Set(letters.map((f) => f.rec.artist));
  const inWord = (f) => !own.has(f) && hands.has(f.rec.artist) && !f.empty && !used.has(f.id) && f.extent <= tall * 1.3 && f.extent >= tall * 0.2
    && f.minx >= box.minx - pad && f.maxx <= box.maxx + pad && f.miny >= box.miny - pad && f.maxy <= box.maxy + pad;
  return items.filter((f) => inWord(f) && letters.some((l) => follows(f, l)));
}

// Blobs and drops of the same red within a splatter, however much thicker or thinner their strokes are.
function withStains(feats, items) {
  const box = boundsOf(feats);
  const pad = Math.max(box.maxx - box.minx, box.maxy - box.miny) * 0.15;
  const { color } = feats[0].rec;
  return items.filter((f) => f.cx > box.minx - pad && f.cx < box.maxx + pad && f.cy > box.miny - pad && f.cy < box.maxy + pad
    && Math.abs(f.drawZ - box.drawZ) <= 2.5 && sameInk(f.rec.color, color));
}

// records: strokes with `id`, points and, when known, `artist` (any stable string per person).
// opts.focusIds: only look at what these strokes are part of (used when one stroke was added).
// opts.maxSteps: stop looking for words after that much work; the regions then have `cut` set.
export function analyzeStrokesForNsfw(records, opts = {}) {
  const threshold = opts.threshold ?? DETECTION_THRESHOLD;
  let focus = opts.focusIds || null;
  if (!records) return [];

  const items = [];
  for (const rec of records) {
    if (!rec) continue;
    const f = rec._nsfwFeat || extractStrokeFeatures(rec);
    f.drawZ = rec.q > 0 ? Math.log2(drawZoomFromQ(rec.q)) : 0;
    f.empty = f.pts.length === 0;
    items.push(f);
    if (!focus) f.letGo();
  }
  if (items.length === 0) return [];
  if (focus) { // a second pass over a letter belongs to what the first one is part of
    const added = items.filter((f) => focus.has(f.id) && !f.empty);
    focus = new Set([...focus, ...items.filter((l) => !l.empty && added.some((f) => f !== l && follows(f, l))).map((l) => l.id)]);
  }

  const regions = [];
  const addRegion = (feats, info) => {
    regions.push({ ...boundsOf(feats), ...info, strokeIds: feats.map((f) => f.id) });
  };

  const used = new Set();
  const byId = new Map(items.map((f) => [f.id, f]));
  const addWords = (hits) => {
    for (const h of hits) {
      const letters = h.strokeIds.map((id) => byId.get(id));
      const feats = [...letters, ...secondPass(letters, items, used)];
      for (const f of feats) used.add(f.id);
      addRegion(feats, { score: h.score, category: h.category, reason: h.reason, word: h.word });
    }
  };
  allowSteps(opts.maxSteps ?? Infinity);
  addWords(findWords(items, focus));

  for (const feats of findFilled(items.filter((f) => !used.has(f.id) && !f.empty), focus)) {
    for (const f of feats) used.add(f.id);
    addRegion(feats, { score: 0.85, category: 'nsfw', reason: 'anatomy' });
  }

  let last = [];
  for (const feats of clusterByScaleAndSpace(items.filter((f) => !used.has(f.id) && !f.empty))) {
    if (!focus) for (const f of last) f.letGo();
    last = feats;
    if (focus && !feats.some((f) => focus.has(f.id))) continue;
    if (feats.some((f) => f.nsfw)) {
      addRegion(feats, { score: 1, category: 'nsfw', reason: 'flagged' });
      continue;
    }

    const patched = findPatchedWord(feats, focus);
    if (patched.length > 0) { addWords(patched); continue; }
    if (isTextRow(feats)) continue; // plain writing, not a picture

    // Shapes: first in what each person drew alone, then in everything that is left together.
    let rest = feats;
    const takeShape = (group) => {
      if (focus && !group.some((f) => focus.has(f.id))) return;
      const shape = findShape(group, threshold);
      if (!shape) return;
      if (shape.reason === 'gore') shape.feats = withStains(shape.feats, items);
      addRegion(shape.feats, { score: shape.score, category: shape.category, reason: shape.reason });
      const hit = new Set(shape.feats);
      rest = rest.filter((f) => !hit.has(f));
    };
    const artists = byArtist(rest);
    if (artists.size > 1) for (const own of artists.values()) takeShape(own);
    takeShape(rest);
  }

  regions.cut = wasCut();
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
