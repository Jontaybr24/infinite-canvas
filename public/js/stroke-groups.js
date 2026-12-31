// Splits crowded strokes into the parts that belong together (who drew them, and in one go), so a word
// written across a drawing can be told apart from the drawing under it. Used by the content analyzer.

const artistOf = (f) => (f.rec && f.rec.artist) || '';

export function byArtist(feats) {
  const map = new Map();
  for (const f of feats) {
    const a = artistOf(f);
    const own = map.get(a);
    if (own) own.push(f);
    else map.set(a, [f]);
  }
  return map;
}

function byColor(feats) {
  const map = new Map();
  for (const f of feats) {
    const own = map.get(f.rec.color);
    if (own) own.push(f);
    else map.set(f.rec.color, [f]);
  }
  return map;
}

// Handwriting: strokes made one after the other, all about as tall as each other, that stay on one line
// and move along it. A long stroke, a jump to another place or another pen starts a new run.
export function writingRuns(ownFeats) {
  const list = ownFeats.slice().sort((a, b) => a.id - b.id);
  const runs = [];
  let run = null;
  for (const f of list) {
    if (run) {
      const size = Math.max(run.size, f.extent);
      const wide = Math.max(f.width, run.width) / Math.max(1e-9, Math.min(f.width, run.width));
      const fits = f.extent <= run.size * 2.3
        && wide <= 2
        && Math.abs((f.drawZ || 0) - run.drawZ) <= 1.2
        && f.minx >= run.minx - size * 0.35
        && f.minx <= run.maxx + size * 1.5
        && f.cy >= run.miny - size * 0.45
        && f.cy <= run.maxy + size * 0.45
        && Math.max(run.maxy, f.maxy) - Math.min(run.miny, f.miny) <= size * 2.6;
      if (fits) {
        run.feats.push(f);
        run.size = size;
        run.minx = Math.min(run.minx, f.minx);
        run.maxx = Math.max(run.maxx, f.maxx);
        run.miny = Math.min(run.miny, f.miny);
        run.maxy = Math.max(run.maxy, f.maxy);
        continue;
      }
    }
    run = {
      feats: [f], size: f.extent, width: f.width, drawZ: f.drawZ || 0,
      minx: f.minx, maxx: f.maxx, miny: f.miny, maxy: f.maxy,
    };
    runs.push(run);
  }
  return runs;
}

const MAX_GROUP = 180;
const MAX_PENS = 24;
const MAX_RUN_TO_TRIM = 40;
const TRIMS = [[1, 0], [0, 1], [2, 0], [1, 1], [0, 2], [3, 0], [2, 1], [4, 0]];

// Candidate groups for the word reader, the surest separation first. `strict` groups are parts of a
// larger picture, so a word found in one needs more proof than a word that stands alone.
export function wordCandidates(feats) {
  const out = [];
  const add = (group, strict, drawnBy = null) => {
    if (group.length >= 3 && group.length <= MAX_GROUP) out.push({ feats: group, strict, drawnBy });
  };
  const artists = byArtist(feats);
  const trimmable = [];
  for (const own of artists.values()) {
    const runs = writingRuns(own);
    const list = own.slice().sort((a, b) => a.id - b.id);
    let at = 0;
    for (const { feats: run } of runs) {
      const start = at;
      at += run.length;
      if (runs.length > 1) add(run, true, list);
      if (run.length <= MAX_RUN_TO_TRIM) trimmable.push([list, start, at]);
    }
  }
  if (artists.size > 1) {
    for (const own of artists.values()) {
      const pens = byColor(own);
      if (pens.size > 1 && pens.size <= MAX_PENS) for (const p of pens.values()) add(p, true);
      add(own, true);
    }
  }
  add(feats, false);
  const pens = byColor(feats);
  if (pens.size > 1 && pens.size <= MAX_PENS) for (const p of pens.values()) add(p, true);
  // Last try: the final lines of a drawing can stick to the first letter, and the next ones to the last.
  for (const [list, start, end] of trimmable) {
    for (const [head, tail] of TRIMS) {
      if (end - start - head - tail >= 6) add(list.slice(start + head, end - tail), true, list);
    }
  }
  return out;
}

// True when the same person drew another letter right next to the word just before or after it, as in
// "ASS" inside "GRASS". `ordered` holds everything this person drew here, oldest first.
export function isPartOfLongerWord(hit, ordered) {
  const own = new Set(hit.strokeIds);
  const h = hit.maxy - hit.miny;
  let first = -1;
  let last = -1;
  for (let i = 0; i < ordered.length; i++) {
    if (!own.has(ordered[i].id)) continue;
    if (first < 0) first = i;
    last = i;
  }
  if (first < 0) return false;
  for (let i = Math.max(0, first - 3); i <= Math.min(ordered.length - 1, last + 3); i++) {
    const f = ordered[i];
    if (own.has(f.id) || f.isDot || f.rec.color !== ordered[first].rec.color) continue;
    if (f.h < h * 0.55 || f.h > h * 1.3 || f.w > h * 1.1) continue;
    if (Math.min(f.maxy, hit.maxy) - Math.max(f.miny, hit.miny) < Math.min(h, f.h) * 0.75) continue;
    const gap = f.cx < hit.minx ? hit.minx - f.maxx : f.cx > hit.maxx ? f.minx - hit.maxx : Infinity;
    if (gap < h * 0.78 && gap > -h * 0.2) return true; // same spacing as inside a word
  }
  return false;
}

// Bars and dots of the word that a trimmed group left out: small strokes made at the same moment that
// lie inside the word.
export function missingLetterParts(hit, ordered) {
  const own = new Set(hit.strokeIds);
  const h = hit.maxy - hit.miny;
  const at = ordered.map((f, i) => (own.has(f.id) ? i : -1)).filter((i) => i >= 0);
  if (at.length === 0) return [];
  const extra = [];
  for (let i = Math.max(0, at[0] - 2); i <= Math.min(ordered.length - 1, at[at.length - 1] + 2); i++) {
    const f = ordered[i];
    if (own.has(f.id) || f.extent > h * 1.1 || f.rec.color !== ordered[at[0]].rec.color) continue;
    const slack = h * 0.2;
    if (f.minx >= hit.minx - slack && f.maxx <= hit.maxx + h * 0.55
      && f.miny >= hit.miny - slack && f.maxy <= hit.maxy + slack) extra.push(f.id);
  }
  return extra;
}
