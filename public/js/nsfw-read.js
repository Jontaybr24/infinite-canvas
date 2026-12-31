// Reads handwriting the way it was made: stroke after stroke. In a run of strokes by one person every group
// of up to four neighbors may be a letter; a listed word is found when its letters follow each other
// that way with even spacing, stand apart from what is around them, and no everyday word fits as well.

import { sameInk } from './nsfw-features.js';
import { LETTERS, readLetter } from './nsfw-letters.js';
import { withoutSeparators } from './nsfw-lines.js';
import { HARMLESS_WORDS } from './nsfw-everyday.js';
import { HATE_WORDS, NSFW_WORDS, STEMS, TIGHT } from './nsfw-lexicon.js';
import { dropDoubles, idsOf, inFocus, unbend, widen, withoutDots, withoutLinks, withoutMarks } from './nsfw-prepare.js';

const MAX_LETTER_STROKES = 4;
const REACH = 40; // strokes before and after a new one that may belong to the same word
const NEAR = 24; // the same for writing that has to be turned, bent or cleaned up first
const TURN_STEP = 0.1; // tilted lines are read level, in steps of about 6 degrees
const STAR = LETTERS.indexOf('*');
const DOTTED = [LETTERS.indexOf('I'), LETTERS.indexOf('J')];
const VOWELS = new Set([...'AEIOU'].map((c) => LETTERS.indexOf(c)));

// How the strokes were changed before they are read: not at all, turned or bent level, taken apart or thinned out
const AS_IS = 0, LAID = 1, CHANGED = 2;
const OTHERS = [[widen, LAID], [dropDoubles, LAID], [withoutMarks, LAID], [withoutDots, LAID], [withoutLinks, CHANGED], [unbend, LAID]];

const encode = (words, category) => words.map((word) => ({ word, category, code: [...word].map((c) => LETTERS.indexOf(c)) }));
// By their first two letters: [[first, second, words], ...]
function byStart(words) {
  const starts = new Map();
  for (const w of words) {
    const key = w.code[0] * 100 + w.code[1];
    if (!starts.has(key)) starts.set(key, [w.code[0], w.code[1], []]);
    starts.get(key)[2].push(w);
  }
  return [...starts.values()];
}
const LISTED = byStart([...encode(HATE_WORDS, 'hate'), ...encode(NSFW_WORDS, 'nsfw')]);
const HARMLESS = byStart(encode(HARMLESS_WORDS, ''));

// May a word begin with these two letters at stroke `at`? Rules out most of the list in a few steps.
function mayStart(cells, at, a, b, least, listed) {
  const star = listed ? STAR : -1;
  const fits = (c, k) => c.fit[k] >= least || (star >= 0 && VOWELS.has(k) && c.fit[star] >= least);
  for (const c of cells[at]) {
    if (!fits(c, a)) continue;
    const row = cells[at + c.n];
    if (row && row.some((d) => fits(d, b) || (listed && fits(d, a)))) return true;
  }
  return false;
}

const pointsOf = (feat, dot, cos, sin) => {
  const step = Math.max(1, Math.floor(feat.pts.length / 24));
  const out = [];
  for (let i = 0; i < feat.pts.length; i += step) {
    const p = feat.pts[i];
    out.push([p.x * cos - p.y * sin, p.x * sin + p.y * cos]);
  }
  const last = feat.pts[feat.pts.length - 1];
  if (out.length > 1) out.push([last.x * cos - last.y * sin, last.x * sin + last.y * cos]);
  return dot ? [out[0]] : out;
};

// The strokes as they lie when the line of writing is turned level; kept with the stroke for the next look.
// `upright`: the line falls or climbs but its letters stand straight, so they are moved and not turned.
// "tall": the height of the line; with a very thick pen the stem of an "i" is no dot.
function level(feat, turn, upright, tall) {
  const dot = feat.isDot && !(feat.pts.length > 2 && Math.max(feat.w, feat.h) > tall * 0.3);
  const key = (upright ? turn + 100 : turn) + (dot ? 1000 : 0);
  if (!feat._level) feat._level = new Map();
  let s = feat._level.get(key);
  if (s) return s;
  const angle = -turn * TURN_STEP;
  const pts = upright ? pointsOf(feat, dot, 1, 0) : pointsOf(feat, dot, Math.cos(angle), Math.sin(angle));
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
  s = { feat, pts, minx, maxx, miny, maxy, dot, letters: new Map() };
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
  const key = n === 1 ? 'x' : strokes.slice(from + 1, from + n).map((s) => s.feat.key || s.feat.id).join();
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
const MAX_STEPS = 400; // for one word at one place
const LINE_STEPS = 100_000; // for one look at a line; ordinary writing needs less than half of that
const work = { line: LINE_STEPS, all: Infinity, cut: false };

// Before a check: how many steps it may take in all. Afterwards `wasCut` tells whether it had to stop early,
// so that nothing is shown again only because there was no time to read it.
export function allowSteps(all) { work.all = all; work.cut = false; }
export const wasCut = () => work.cut;

// The best way to lay `code` over the strokes from `at`; `end` asks for a word that ends exactly there.
// Only listed words are also looked for drawn out or with a star for a vowel.
const LOOSE = 0.03; // words that fit a little worse are weighed by `certainty` as well

function layWord(cells, code, at, end, floor, listed) {
  if (work.line <= 0 || work.all <= 0) { work.cut = true; return null; }
  let best = null;
  let steps = 0;
  const fits = [];
  const walk = (i, k, sum, count, path, again = false) => {
    if (++steps > MAX_STEPS) return;
    if (k === code.length) {
      if (end >= 0 && i !== end) return;
      // "fuckkkk" ends with its last k
      const last = path[path.length - 1];
      if (listed && cells[i] && path.length < code.length + 6 && cells[i].some((c) => c.fit[code[k - 1]] >= floor && c.best - c.fit[code[k - 1]] < 0.02 && follows(last, c) && isRepeat(last, c))) return;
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
      if (prev && (!follows(prev, c) || (again && !isRepeat(prev, c)))) continue;
      const got = fit - lack * 0.8;
      path.push(c);
      fits.push(fit);
      walk(i + c.n, k + 1, sum + got, count + 1, path);
      // drawn out, as in "shiiit" or "fuckkk"
      if (listed && lack < 0.02 && code[k] !== STAR && path.length < code.length + 6) walk(i + c.n, k, sum + got, count + 1, path, true);
      path.pop();
      fits.pop();
    }
  };
  walk(at, 0, 0, 0, []);
  work.line -= steps;
  work.all -= steps;
  return best;
}

// The same letter once more ("shiiit"), and not the first one of the next word ("shit the")
const isRepeat = (a, b) => b.minx - a.maxx < Math.max(a.h, b.h) * 0.5;

function follows(a, b) {
  const tall = Math.max(a.h, b.h);
  const gap = b.minx - a.maxx;
  const low = Math.min(a.h, b.h);
  // The bar of an F, T or P may reach over a small letter behind it
  return gap < tall * 1.7 && gap > -Math.max(tall * 0.4, (a.maxx - a.minx) * 0.7) && b.minx + b.maxx > a.minx + a.maxx
    // On a falling line a small letter may hang just below a tall one
    && Math.min(a.maxy, b.maxy) - Math.max(a.miny, b.miny) > low * (tall > low * 2.2 ? -0.05 : 0.15)
    && tall < low * 4;
}

// "!" and "?": a stroke with a dot below it
function isEndMark(s, dot) {
  if (!dot || !dot.dot || s.dot) return false;
  const h = s.maxy - s.miny;
  const x = (dot.minx + dot.maxx) / 2;
  return dot.miny > s.maxy - h * 0.12 && x > s.minx - h * 0.3 && x < s.maxx + h * 0.3;
}

// Is the word a word of its own? Its letters have even gaps, and what is next to it lies further away.
// Returns 2 for yes, 1 when it is only a part of a longer word, 0 when its letters do not belong together.
function standsAlone(strokes, at, hit, tight) {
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
  if (sorted[sorted.length - 1] > usual + tall * (tight ? 0.3 : 0.62)) return 0;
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
  for (let i = Math.max(0, at - 2); i < at; i++) if (leadsIn(strokes[i]) && clings(strokes[i])) return 1;
  for (let i = end; i < Math.min(strokes.length, end + 2); i++) {
    if (isEndMark(strokes[i], strokes[i + 1])) break;
    if (!leadsIn(strokes[i]) && clings(strokes[i])) return 1;
  }
  return 2;
}

const floorFor = (len) => (len <= 3 ? 0.93 : len === 4 ? 0.865 : 0.83);

// Grass, rain, shading: nearly all strokes are straight lines in the same direction
function isHatching(run) {
  if (run.length < 12) return false;
  let c = 0, s = 0, n = 0;
  for (const f of run) {
    const a = f.pts[0], b = f.pts[f.pts.length - 1], m = f.pts[f.pts.length >> 1];
    const dx = b.x - a.x, dy = b.y - a.y, long = Math.hypot(dx, dy);
    if (long < f.extent * 0.9 || Math.abs((m.x - a.x) * dy - (m.y - a.y) * dx) > long * long * 0.08) continue; // bent
    const way = Math.atan2(dy, dx) * 2;
    c += Math.cos(way);
    s += Math.sin(way);
    n++;
  }
  return n >= run.length * 0.9 && Math.hypot(c, s) >= n * 0.93;
}

function around(run, focus, reach) {
  const at = run.findIndex((f) => inFocus(f, focus));
  return at < 0 ? [] : run.slice(Math.max(0, at - reach), at + reach);
}

// `run`: strokes in the order they were made. Returns the listed words in it; with `focus` (a set of
// stroke ids) only words that one of those strokes is part of. `keep`: the caller lets go of the letters.
export function readRun(run, focus = null, keep = false) {
  if (focus) run = around(run, focus, REACH);
  if (run.length === 0 || (run.length < 2 && run[0].isDot)) return [];
  const hits = isHatching(run) ? [] : readAnyWay(run, focus);
  // The letters are worth keeping where people are drawing, not in a scan of a whole canvas
  if (!focus && !keep) for (const f of run) f.letGo();
  return hits;
}

function readAnyWay(run, focus) {
  const turn = lineTurn(run);
  let hits = run.length > 1 ? readLevel(run, turn, false, focus) : [];
  if (hits.length === 0 && turn !== 0 && run.length < 9) hits = readLevel(run, 0, false, focus);
  if (hits.length === 0 && Math.abs(turn) > 1 && run.length < 20) hits = readLevel(run, turn, true, focus);
  if (hits.length === 0) {
    const letters = withoutSeparators(run);
    if (letters.length < run.length) hits = readLevel(letters, turn, false, focus);
  }
  // Other ways to look at the same strokes; each gives null when it has nothing to change
  const near = focus ? around(run, focus, NEAR) : run;
  for (const [other, how] of OTHERS) {
    if (hits.length > 0) break;
    const seen = other(near);
    if (seen) hits = readLevel(seen, other === unbend ? 0 : lineTurn(seen), false, focus, how);
  }
  return hits;
}

// A line that was already laid out level by the caller
export function readPrepared(run, focus) {
  return readLevel(run, 0, false, focus, LAID);
}

// A word broken over two rows has to fill both of them.
export function readWhole(run, focus) {
  return readLevel(run, 0, false, focus, LAID).filter((h) => h.strokeIds.length === run.flatMap(idsOf).length);
}

// "sh-t", "f.ck", "c_nt": a small mark standing free between two letters may stand for a vowel.
function markAt(strokes, i, tall) {
  const s = strokes[i];
  const a = strokes[i - 1];
  const b = strokes[i + 1];
  if (!a || !b || a.dot || s.maxy - s.miny > tall * 0.24 || s.maxx - s.minx > tall * 0.9) return null;
  if (s.minx < a.maxx - tall * 0.03 || b.minx < s.maxx - tall * 0.03 || b.minx - a.maxx > tall * 1.3) return null;
  const fit = new Float32Array(LETTERS.length);
  fit[STAR] = 0.9;
  return { minx: s.minx, maxx: s.maxx, miny: Math.min(a.miny, b.miny), maxy: Math.max(a.maxy, b.maxy), h: Math.max(a.maxy, b.maxy) - Math.min(a.miny, b.miny), n: 1, fit, best: 0.9 };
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
  const mark = markAt(strokes, i, tall);
  if (mark) row.push(mark);
  return row;
}

// The same for a new stroke: from there on in both directions, only as long as one letter leads to the next.
function cellsAround(strokes, focus) {
  const cells = strokes.map(() => []);
  let first = strokes.length;
  let last = -1;
  strokes.forEach((s, i) => { if (inFocus(s.feat, focus)) { first = Math.min(first, i); last = i; } });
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

// Strokes of listed words that turn out to be a piece of a longer word: "ass" once it goes on to "assist"
export function piecesOfLonger(run) {
  const pieces = [];
  const rude = new Set(readLevel(run, lineTurn(run), false, null, AS_IS, pieces).flatMap((h) => h.strokeIds));
  // "Nigg" in "nigger" is a piece of a longer word as well; and with something unknown behind it a word stays rude
  return pieces.filter((id) => !rude.has(id));
}

// `how`: AS_IS, LAID or CHANGED. `pieces`: takes the strokes of words that are only a piece of a longer one.
function readLevel(run, turn, upright, focus, how = AS_IS, pieces = null) {
  work.line = LINE_STEPS;
  const tall = run.reduce((t, f) => Math.max(t, f.h), 0);
  const strokes = inLetterOrder(run.map((f) => level(f, turn, upright, tall)));
  const cells = focus ? cellsAround(strokes, focus) : strokes.map((_, i) => cellsFrom(strokes, i));
  const hits = [];
  for (let at = 0; at < strokes.length; at++) {
    if (cells[at].length === 0) continue;
    for (const [first, second, words] of LISTED) {
      if (!mayStart(cells, at, first, second, 0.7, true)) continue;
      for (const { word, category, code } of words) {
        const floor = floorFor(code.length) - LOOSE;
        const hit = layWord(cells, code, at, -1, floor - 0.13, true);
        if (!hit || hit.fit < floor) continue;
        const alone = standsAlone(strokes, at, hit, TIGHT.has(word));
        const inside = alone === 1 && !STEMS.has(word);
        if (alone === 0 || (inside && !pieces)) continue;
        const part = strokes.slice(at, hit.end);
        if (focus && !part.some((s) => inFocus(s.feat, focus))) continue;
        const facts = {
          margin: hit.fit - floorFor(code.length),
          free: freeGap(cells, at, hit),
          letters: Math.min(8, code.length),
          extra: hit.path.length > code.length,
          glued: alone === 1 && !pieces,
          how,
          simple: [...word].filter((c) => 'ILTCJ*'.includes(c)).length / code.length,
          star: usesStar(hit),
          spread: gapSpread(hit),
          harmless: NO_WORD,
          rare: TIGHT.has(word),
        };
        if (certainty(facts) < SURE) continue; // an everyday word can only make it less certain
        facts.harmless = harmlessGap(cells, code, at, hit);
        if (!pieces && (facts.harmless >= 0 || certainty(facts) < SURE)) continue;
        if (facts.harmless >= 0 || isPartOf(cells, at, hit, alone === 1)) { pieces?.push(...part.flatMap((s) => idsOf(s.feat))); continue; }
        hits.push(toRegion(word, category, part, hit));
      }
    }
  }
  return hits;
}

function freeGap(cells, at, hit) {
  const n = hit.end - at;
  const best = new Float64Array(n + 1).fill(-Infinity);
  best[0] = 0;
  for (let i = 0; i < n; i++) for (const c of cells[at + i]) if (i + c.n <= n) best[i + c.n] = Math.max(best[i + c.n], best[i] + c.best * c.n);
  const own = hit.path.reduce((sum, c, i) => sum + hit.fits[i] * c.n, 0);
  return (best[n] - own) / n;
}

const NO_WORD = -0.15; // no everyday word comes near

// How much better (or less well) the best everyday word fits
function harmlessGap(cells, code, at, hit) {
  let best = NO_WORD;
  for (const [first, second, words] of HARMLESS) {
    if (!mayStart(cells, at, first, second, 0.7, false)) continue;
    for (const { code: other } of words) {
      if (Math.abs(other.length - code.length) > 2) continue;
      const o = layWord(cells, other, at, hit.end, 0.7, false);
      if (o) best = Math.max(best, o.fit - Math.max(0, code.length - other.length) * 0.01 - hit.fit);
    }
  }
  return best;
}

// A listed word inside a longer everyday one ("shifting", "accounting")?
function isPartOf(cells, at, hit, glued) {
  for (let from = Math.max(0, at - 9); from <= at; from++) {
    for (const [first, second, words] of HARMLESS) {
      if (!mayStart(cells, from, first, second, 0.75, false)) continue;
      for (const { code: other } of words) {
        if (other.length <= hit.path.length - 1) continue;
        const o = layWord(cells, other, from, -1, 0.72, false);
        if (o && o.end >= hit.end && (from < at || o.end > hit.end) && o.fit >= hit.fit - 0.025 - (other.length - hit.path.length) * 0.01 && (glued || !hasSpace(o.path))) return true;
      }
    }
  }
  return false;
}

// Does a gap between two words lie in it? "The rape" is no "therapist".
function hasSpace(path) {
  const gaps = path.slice(1).map((c, i) => c.minx - path[i].maxx).sort((a, b) => a - b);
  return gaps[gaps.length - 1] > gaps[gaps.length >> 1] + Math.max(...path.map((c) => c.h)) * 0.4;
}

// How uneven the gaps between the letters are, measured by the height of the writing
function gapSpread(hit) {
  const tall = Math.max(...hit.path.map((c) => c.h));
  let least = Infinity, most = -Infinity;
  for (let i = 1; i < hit.path.length; i++) { const g = (hit.path[i].minx - hit.path[i - 1].maxx) / tall; least = Math.min(least, g); most = Math.max(most, g); }
  return Math.min(2, most - least);
}

const usesStar = (hit) => hit.path.some((c, i) => c.fit[STAR] - 0.02 >= hit.fits[i]);

// How sure it is that a reading is the listed word and not a chance find. The weights were fitted to some
// 8,000 readings of rude and harmless words in about 70 hands and tricks and to the drawings of a full canvas.
const SURE = 0.5; // at 0 a reading is as likely wrong as right
function certainty({ margin, free, letters, extra, glued, how, simple, star, spread, harmless, rare }) {
  return margin * 35.9 - free * 35.2 + letters * 0.26 - spread * 1.77 + Math.max(0, spread - 0.5) * 2.78 + simple * 0.13
    - Math.max(0, harmless + 0.06) * 29.4 - (extra ? 1.49 : 0) - (glued ? 0.62 : 0) - (glued && extra ? 1.07 : 0)
    - (how === CHANGED ? 2.4 : how === LAID ? 0.48 : 0) - (how !== AS_IS && letters <= 4 ? 1 : 0) - (star ? 1 : 0)
    - (rare && harmless > -0.07 ? 0.9 : 0) + (letters >= 5 && free < 0.02 && harmless <= NO_WORD ? 0.6 : 0) - 1.09;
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
    minx, maxx, miny, maxy, strokeIds: [...new Set(strokes.flatMap((s) => idsOf(s.feat)))],
  };
}
