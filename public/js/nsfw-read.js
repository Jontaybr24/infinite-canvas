// Reads handwriting the way it was made: stroke after stroke. In a run of strokes by one person every group
// of up to four neighbors may be a letter; a listed word is found when its letters follow each other
// that way with even spacing, stand apart from what is around them, and no everyday word fits as well.

import { sameInk } from './nsfw-features.js';
import { LETTERS, readLetter } from './nsfw-letters.js';
import { withoutSeparators } from './nsfw-lines.js';
import { HARMLESS_WORDS, HATE_WORDS, NSFW_WORDS } from './nsfw-lexicon.js';

const MAX_LETTER_STROKES = 4;
const REACH = 40; // strokes before and after a new one that may belong to the same word
const TURN_STEP = 0.1; // tilted lines are read level, in steps of about 6 degrees
const STAR = LETTERS.indexOf('*');
const DOTTED = [LETTERS.indexOf('I'), LETTERS.indexOf('J')];
const VOWELS = new Set([...'AEIOU'].map((c) => LETTERS.indexOf(c)));
const FREE_LEAD = 0.035;
const HARMLESS_LEAD = 0.004; // a listed word has to be this much clearer than an everyday one

const encode = (words, category) => words.map((word) => ({ word, category, code: [...word].map((c) => LETTERS.indexOf(c)) }));
const LISTED = [...encode(HATE_WORDS, 'hate'), ...encode(NSFW_WORDS, 'nsfw')];
const HARMLESS = encode(HARMLESS_WORDS, '');

const pointsOf = (feat, cos, sin) => {
  const step = Math.max(1, Math.floor(feat.pts.length / 24));
  const out = [];
  for (let i = 0; i < feat.pts.length; i += step) {
    const p = feat.pts[i];
    out.push([p.x * cos - p.y * sin, p.x * sin + p.y * cos]);
  }
  const last = feat.pts[feat.pts.length - 1];
  if (out.length > 1) out.push([last.x * cos - last.y * sin, last.x * sin + last.y * cos]);
  return feat.isDot ? [out[0]] : out;
};

// The strokes as they lie when the line of writing is turned level; kept with the stroke for the next look.
// `upright`: the line falls or climbs but its letters stand straight, so they are moved and not turned.
function level(feat, turn, upright) {
  const key = upright ? turn + 100 : turn;
  if (!feat._level) feat._level = new Map();
  let s = feat._level.get(key);
  if (s) return s;
  const angle = -turn * TURN_STEP;
  const pts = upright ? pointsOf(feat, 1, 0) : pointsOf(feat, Math.cos(angle), Math.sin(angle));
  if (upright) {
    const shift = (feat.minx + feat.maxx) / 2 * Math.tan(angle);
    for (const p of pts) p[1] += shift;
  }
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  for (const [x, y] of pts) {
    if (x < minx) minx = x;
    if (x > maxx) maxx = x;
    if (y < miny) miny = y;
    if (y > maxy) maxy = y;
  }
  s = { feat, pts, minx, maxx, miny, maxy, dot: feat.isDot, letters: new Map() };
  feat._level.set(key, s);
  return s;
}

function lineTurn(feats) {
  const body = feats.filter((f) => !f.isDot);
  if (body.length < 3) return 0;
  let mx = 0, my = 0;
  for (const f of body) { mx += (f.minx + f.maxx) / 2; my += (f.miny + f.maxy) / 2; }
  mx /= body.length;
  my /= body.length;
  let xx = 0, xy = 0;
  for (const f of body) {
    const x = (f.minx + f.maxx) / 2 - mx;
    xx += x * x;
    xy += x * ((f.miny + f.maxy) / 2 - my);
  }
  const turn = Math.atan2(xy, Math.max(xx, 1e-9));
  return Math.abs(turn) > 0.7 ? 0 : Math.round(turn / TURN_STEP);
}

// Many people add dots and bars at the end of the word; each goes back to the letter it belongs to.
function inLetterOrder(strokes) {
  const out = strokes.filter((s) => !s.dot);
  if (out.length === 0) return out;
  for (const d of strokes) {
    if (!d.dot) continue;
    let best = -1, least = Infinity;
    for (let i = 0; i < out.length; i++) {
      const s = out[i];
      if (s.dot) continue;
      const h = s.maxy - s.miny;
      const off = Math.max(s.minx - d.maxx, d.minx - s.maxx, 0) + Math.max(s.miny - d.maxy, d.miny - s.maxy, 0) * 0.6 + Math.abs((s.minx + s.maxx - d.minx - d.maxx) / 2) * 0.5;
      if (off < h * 0.9 && off < least) { least = off; best = i; }
    }
    if (best >= 0) out.splice(best + 1, 0, d);
  }
  return out;
}

// Seen from above, no wide gap may be left between the strokes of one letter.
function isOnePiece(strokes, from, n, gap) {
  const parts = strokes.slice(from, from + n).sort((a, b) => a.minx - b.minx);
  let end = parts[0].maxx;
  for (const s of parts) {
    if (s.minx > end + gap) return false;
    if (s.maxx > end) end = s.maxx;
  }
  return true;
}

// The dot of an "i" may float anywhere above its stem.
function addDottedI(cell, stem, dot) {
  if (!dot.dot || stem.dot || dot.maxy > stem.miny + (stem.maxy - stem.miny) * 0.2) return;
  const alone = readLetter([stem.pts]).fit;
  for (const k of DOTTED) cell.fit[k] = Math.max(cell.fit[k], alone[k] - 0.01);
  cell.best = Math.max(...cell.fit);
}

// One possible letter: strokes[from .. from + n - 1]
function letterAt(strokes, from, n, tall) {
  const first = strokes[from];
  const key = n === 1 ? 'x' : strokes.slice(from + 1, from + n).map((s) => s.feat.id).join();
  let cell = first.letters.get(key);
  if (cell === undefined) {
    let { minx, maxx, miny, maxy } = first;
    for (let i = from + 1; i < from + n; i++) {
      const s = strokes[i];
      minx = Math.min(minx, s.minx);
      maxx = Math.max(maxx, s.maxx);
      miny = Math.min(miny, s.miny);
      maxy = Math.max(maxy, s.maxy);
    }
    const w = maxx - minx, h = maxy - miny;
    cell = null;
    if (h > 0 && w <= h * 1.9 && !(n === 1 && first.dot) && (n === 1 || isOnePiece(strokes, from, n, h * 0.35))) {
      cell = { minx, maxx, miny, maxy, h, n, ...readLetter(strokes.slice(from, from + n).map((s) => s.pts)) };
      if (n === 2) addDottedI(cell, first, strokes[from + 1]);
    }
    first.letters.set(key, cell);
  }
  return cell && cell.h >= tall * 0.24 && cell.best > 0.72 ? cell : null;
}

// Written words need a few dozen steps. Rows of parallel lines can be split into letters in millions of ways.
const MAX_STEPS = 400;

// The best way to lay `code` over the strokes from `at`; `end` asks for a word that ends exactly there.
// Only listed words are also looked for drawn out or with a star for a vowel.
function layWord(cells, code, at, end, floor, listed) {
  let best = null;
  let steps = 0;
  const fits = [];
  const walk = (i, k, sum, count, path) => {
    if (++steps > MAX_STEPS) return;
    if (k === code.length) {
      if (end >= 0 && i !== end) return;
      const mean = sum / count;
      if (!best || mean > best.fit) best = { fit: mean, path: path.slice(), fits: fits.slice(), end: i };
      return;
    }
    const row = cells[i];
    if (!row) return;
    for (const c of row) {
      let fit = c.fit[code[k]];
      if (listed && VOWELS.has(code[k]) && c.fit[STAR] - 0.02 > fit) fit = c.fit[STAR] - 0.02;
      const lack = c.best - fit;
      if (fit < floor || lack > 0.09) continue;
      const prev = path[path.length - 1];
      if (prev && !follows(prev, c)) continue;
      const got = fit - lack * 0.8;
      path.push(c);
      fits.push(fit);
      walk(i + c.n, k + 1, sum + got, count + 1, path);
      // drawn out, as in "shiiit"
      if (listed && lack < 0.02 && VOWELS.has(code[k]) && path.length < code.length + 6) walk(i + c.n, k, sum + got, count + 1, path);
      path.pop();
      fits.pop();
    }
  };
  walk(at, 0, 0, 0, []);
  return best;
}

function follows(a, b) {
  const tall = Math.max(a.h, b.h);
  const gap = b.minx - a.maxx;
  const low = Math.min(a.h, b.h);
  // The bar of an F, T or P may reach over a small letter behind it
  return gap < tall * 1.7 && gap > -Math.max(tall * 0.4, (a.maxx - a.minx) * 0.7) && b.minx + b.maxx > a.minx + a.maxx
    // On a falling line a small letter may hang just below a tall one
    && Math.min(a.maxy, b.maxy) - Math.max(a.miny, b.miny) > low * (tall > low * 2.2 ? -0.05 : 0.15)
    && tall < low * 3.4;
}

// "!" and "?": a stroke with a dot below it
function isEndMark(s, dot) {
  if (!dot || !dot.dot || s.dot) return false;
  const h = s.maxy - s.miny;
  const x = (dot.minx + dot.maxx) / 2;
  return dot.miny > s.maxy - h * 0.12 && x > s.minx - h * 0.3 && x < s.maxx + h * 0.3;
}

// Is the word a word of its own? Its letters have even gaps, and what is next to it lies further away.
function standsAlone(strokes, at, hit) {
  const { path, end } = hit;
  const ink = strokes[at].feat.rec.color;
  const gaps = [];
  let tall = 0;
  for (let i = 0; i < path.length; i++) {
    tall = Math.max(tall, path[i].h);
    if (i > 0) gaps.push(path[i].minx - path[i - 1].maxx);
  }
  const sorted = gaps.slice().sort((a, b) => a - b);
  const usual = Math.max(0, sorted[sorted.length >> 1]);
  if (sorted[sorted.length - 1] > usual + tall * 0.62) return false;
  const apart = usual * 1.35 + tall * 0.16;
  const box = { minx: Math.min(...path.map((c) => c.minx)), maxx: Math.max(...path.map((c) => c.maxx)), miny: Math.min(...path.map((c) => c.miny)), maxy: Math.max(...path.map((c) => c.maxy)) };
  const clings = (s) => {
    const h = s.maxy - s.miny;
    const w = s.maxx - s.minx;
    if (s.dot || Math.max(h, w) < tall * 0.24 || h > tall * 2.3 || w > tall * 2) return false; // no part of a letter
    const edge = h < tall * 0.3 ? tall * 0.2 : 0; // the bar of a T may lie a little above the word
    if (Math.min(s.maxy, box.maxy) - Math.max(s.miny, box.miny) + edge < Math.min(h, tall) * 0.4) return false;
    const gap = s.minx > (box.minx + box.maxx) / 2 ? s.minx - box.maxx : box.minx - s.maxx;
    // What lies right across the word in another color is a drawing over it, and so is a ring in its middle
    if (s.feat.isRoundLobe && gap < tall * -0.9) return false;
    return gap < apart && (gap > tall * -0.15 || sameInk(s.feat.rec.color, ink));
  };
  // What comes before but lies at the end, or the other way round, is the same word drawn over once more
  const middle = box.minx + box.maxx;
  const leadsIn = (s) => s.minx + s.maxx < middle;
  for (let i = Math.max(0, at - 2); i < at; i++) if (leadsIn(strokes[i]) && clings(strokes[i])) return false;
  for (let i = end; i < Math.min(strokes.length, end + 2); i++) {
    if (isEndMark(strokes[i], strokes[i + 1])) break;
    if (!leadsIn(strokes[i]) && clings(strokes[i])) return false;
  }
  return true;
}

const floorFor = (len) => (len <= 3 ? 0.93 : len === 4 ? 0.865 : 0.83);

// `run`: strokes in the order they were made. Returns the listed words in it; with `focus` (a set of
// stroke ids) only words that one of those strokes is part of. `keep`: the caller lets go of the letters.
export function readRun(run, focus = null, keep = false) {
  if (focus) {
    const at = run.findIndex((f) => focus.has(f.id));
    if (at < 0) return [];
    run = run.slice(Math.max(0, at - REACH), at + REACH);
  }
  if (run.length < 2) return [];
  const turn = lineTurn(run);
  let hits = readLevel(run, turn, false, focus);
  if (hits.length === 0 && turn !== 0 && run.length < 9) hits = readLevel(run, 0, false, focus);
  if (hits.length === 0 && Math.abs(turn) > 1 && run.length < 20) hits = readLevel(run, turn, true, focus);
  if (hits.length === 0) {
    const letters = withoutSeparators(run);
    if (letters.length < run.length) hits = readLevel(letters, turn, false, focus);
  }
  // The letters are worth keeping where people are drawing, not in a scan of a whole canvas
  if (!focus && !keep) for (const f of run) f.letGo();
  return hits;
}

// All letters that may start at stroke i
function cellsFrom(strokes, i) {
  let tall = 0; // the height of the writing around here
  for (let k = Math.max(0, i - 8); k < Math.min(strokes.length, i + 9); k++) tall = Math.max(tall, strokes[k].maxy - strokes[k].miny);
  const row = [];
  for (let n = 1; n <= MAX_LETTER_STROKES && i + n <= strokes.length; n++) {
    const c = letterAt(strokes, i, n, tall);
    if (c) row.push(c);
  }
  return row;
}

// The same for a new stroke: from there on in both directions, only as long as one letter leads to the next.
function cellsAround(strokes, focus) {
  const cells = strokes.map(() => []);
  let first = strokes.length;
  let last = -1;
  strokes.forEach((s, i) => { if (focus.has(s.feat.id)) { first = Math.min(first, i); last = i; } });
  if (last < 0) return cells;
  for (let i = last, empty = 0; i >= 0 && empty < MAX_LETTER_STROKES; i--) {
    cells[i] = cellsFrom(strokes, i).filter((c) => i + c.n > first || cells[i + c.n].some((d) => follows(c, d)));
    empty = cells[i].length > 0 || i >= first ? 0 : empty + 1;
  }
  const before = strokes.map(() => []); // the letters that end right before each stroke
  for (let i = 0; i < strokes.length; i++) {
    if (i > last && before[i].length > 0) cells[i] = cellsFrom(strokes, i).filter((d) => before[i].some((c) => follows(c, d)));
    for (const c of cells[i]) if (i + c.n < strokes.length) before[i + c.n].push(c);
  }
  return cells;
}

function readLevel(run, turn, upright, focus) {
  const strokes = inLetterOrder(run.map((f) => level(f, turn, upright)));
  const cells = focus ? cellsAround(strokes, focus) : strokes.map((_, i) => cellsFrom(strokes, i));
  const hits = [];
  for (let at = 0; at < strokes.length; at++) {
    if (cells[at].length === 0) continue;
    for (const { word, category, code } of LISTED) {
      const floor = floorFor(code.length);
      const hit = layWord(cells, code, at, -1, floor - 0.13, true);
      if (!hit || hit.fit < floor || !standsAlone(strokes, at, hit)) continue;
      const part = strokes.slice(at, hit.end);
      if (focus && !part.some((s) => focus.has(s.feat.id))) continue;
      if (readsBetter(cells, at, hit, floor)) continue;
      if (!HARMLESS.some((o) => fitsAsWell(cells, o.code, code, at, hit))) hits.push(toRegion(word, category, part, hit));
    }
  }
  return hits;
}

// Do the same strokes make clearly better letters when no word is looked for? "LOST SOCK" can be forced into
// a slur by taking "LO" for a "W". The weaker the word itself fits, the less it takes to drop it; eight or
// more letters hardly ever fall into place by accident.
function readsBetter(cells, at, hit, floor) {
  const n = hit.end - at;
  const best = new Float64Array(n + 1).fill(-Infinity); // the best sum up to each stroke
  best[0] = 0;
  for (let i = 0; i < n; i++) {
    for (const c of cells[at + i]) if (i + c.n <= n) best[i + c.n] = Math.max(best[i + c.n], best[i] + c.best * c.n);
  }
  const own = hit.path.reduce((sum, c, i) => sum + hit.fits[i] * c.n, 0);
  return (best[n] - own) / n > FREE_LEAD + hit.fit - floor + (hit.path.length >= 8 ? 0.02 : 0);
}

function fitsAsWell(cells, other, code, at, hit) {
  if (Math.abs(other.length - code.length) > 2) return false;
  const o = layWord(cells, other, at, hit.end, 0.7, false);
  // A shorter word takes two letters for one ("ni" as an "n"), so it has to fit better
  return Boolean(o) && o.fit + HARMLESS_LEAD - Math.max(0, code.length - other.length) * 0.01 >= hit.fit;
}

function toRegion(word, category, strokes, hit) {
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  for (const { feat: f } of strokes) {
    minx = Math.min(minx, f.minx);
    maxx = Math.max(maxx, f.maxx);
    miny = Math.min(miny, f.miny);
    maxy = Math.max(maxy, f.maxy);
  }
  return {
    word, category, reason: category === 'hate' ? 'hate_text' : 'text',
    rawAvg: hit.fit, floor: floorFor(word.length), score: Math.min(0.99, hit.fit),
    minx, maxx, miny, maxy, strokeIds: strokes.map((s) => s.feat.id),
  };
}
