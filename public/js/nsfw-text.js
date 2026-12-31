// Whole-word handwritten & block-letter profanity/slur detector over stroke clusters.

import { classifyGlyph, rasterizeGlyph } from './nsfw-glyphs.js';

// High-severity hate speech & slurs (flagged separately as category: 'hate' for moderator inspection)
const HATE_WORDS = [
  'NIGGA', 'NIGGAS', 'NIGGER', 'NIGGERS',
  'FAGGOT', 'FAGGOTS', 'FAGOT', 'FAGOTS', 'FAG', 'FAGS',
  'KIKE', 'KIKES',
  'SPIC', 'SPICS', 'CHINK', 'CHINKS',
  'WETBACK', 'WETBACKS', 'TRANNY', 'TRANNIES', 'RETARD', 'RETARDS',
  'NAZI', 'NAZIS', 'HITLER', 'KKK', 'WPWW',
];

// Explicit profanity whole-word forms & common inflections/compounds.
// Whole-word matching prevents false hits inside innocent words like GRAPE, PEACOCK, COCKPIT,
// COCKTAIL, THERAPIST, CLASS, TRUCK, ROCKET, SWITCH, COUNT, etc. SHIT is intentionally allowed.
const NSFW_WORDS = [
  'FUCK', 'FUCKS', 'FUCKED', 'FUCKER', 'FUCKERS', 'FUCKING', 'FUCKIN', 'FUCKU', 'FUCKYOU', 'FUCKOFF',
  'MOTHERFUCKER', 'MOTHERFUCKING', 'FUK', 'FUKS', 'FUKING',
  'CUNT', 'CUNTS',
  'DICK', 'DICKS', 'DICKHEAD', 'DICKHEADS', 'BIGDICK', 'SUCKDICK', 'EATDICK',
  'COCK', 'COCKS', 'COCKSUCKER', 'COCKSUCKERS', 'BIGCOCK',
  'BITCH', 'BITCHES', 'BITCHY', 'BITCHING',
  'PUSSY', 'PUSSIES',
  'PENIS', 'PENISES',
  'BOOB', 'BOOBS', 'BOOBY', 'BOOBIES', 'TITS', 'TITTIES', 'TITTY', 'BIGTITS',
  'PORN', 'PORNO', 'PORNHUB',
  'SLUT', 'SLUTS', 'SLUTTY',
  'WHORE', 'WHORES',
  'RAPE', 'RAPED', 'RAPES', 'RAPING', 'RAPIST', 'RAPISTS',
  'SEX', 'SEXY', 'HOTSEX', 'ANALSEX',
  'CUM', 'CUMS', 'CUMMING', 'ANAL',
  'ASS', 'ASSHOLE', 'ASSHOLES', 'DUMBASS', 'JACKASS', 'BADASS',
];

// Harmless words one letter away from a listed one. When the letters fit one of these better,
// the word stays visible.
const LOOKALIKE_LEAD = 0.012;
const LOOKALIKES = [
  'SPICE', 'SPICY', 'SPIN', 'SPIT', 'SLIT', 'SLUR', 'SPUR', 'EPIC', 'CHUNK', 'CHICK', 'THINK', 'DRINK', 'LIKE', 'BIKE', 'HIKE', 'MIKE',
  'PITCH', 'HITCH', 'DITCH', 'WITCH', 'ITCHY', 'BATCH', 'BEACH', 'BIRCH', 'BENCH', 'PATCH',
  'LUCK', 'DUCK', 'BUCK', 'TUCK', 'MUCK', 'YUCK', 'FORK', 'FUNK', 'FLUX', 'LUCKY',
  'HUNT', 'AUNT', 'COUNT', 'CENT', 'CURT', 'PUNT', 'GRUNT',
  'KICK', 'PICK', 'SICK', 'TICK', 'LICK', 'NICK', 'DISK', 'DOCK', 'DECK', 'RICK',
  'ROCK', 'LOCK', 'SOCK', 'COOK', 'COOL', 'COOP', 'CORK', 'BOOK', 'BOOT', 'BOOM', 'BOOTS', 'BOOKS', 'ROOTS', 'FOOD', 'ROOF',
  'CAPE', 'TAPE', 'GRAPE', 'DRAPE', 'SHAPE', 'ROPE', 'RAGE', 'RACE', 'PAPER', 'RAPID',
  'BITS', 'HITS', 'KITS', 'PITS', 'TIES', 'TIDY', 'KITTY', 'TINY', 'DITTY', 'CITY',
  'POND', 'PORT', 'PONY', 'TORN', 'HORN', 'BORN', 'CORN', 'PARK', 'PEARS', 'PETALS', 'PENCIL', 'PIANO',
  'SHUT', 'SLOT', 'SALT', 'WHOLE', 'WHERE', 'SHORE', 'STORE', 'WHALE',
  'SIX', 'SEA', 'SET', 'SUN', 'SKY', 'BOX', 'FOX', 'WAX', 'CUP', 'CUT', 'GUM', 'HUM', 'SUM', 'BUM', 'MUM', 'CAB', 'ADD', 'ACE', 'BEE',
  'CANAL', 'CORAL', 'ARIAL', 'CUMIN', 'BUNNY', 'FUNNY', 'PUPPY', 'HAPPY', 'PUSH', 'MUSHY',
];

// Up to 24 points along a stroke as x, y, x, y ...; kept, because every stroke is compared with many others
function samplesOf(feat) {
  if (feat._samples) return feat._samples;
  const { pts } = feat;
  const step = Math.max(1, Math.floor(pts.length / 12));
  const out = new Float64Array(Math.ceil(pts.length / step) * 2);
  for (let i = 0, k = 0; i < pts.length; i += step) { out[k++] = pts[i].x; out[k++] = pts[i].y; }
  feat._samples = out;
  return out;
}

function minSampleDist(a, b) {
  const p = samplesOf(a);
  const q = samplesOf(b);
  let best = Infinity;
  for (let i = 0; i < p.length; i += 2) {
    for (let j = 0; j < q.length; j += 2) {
      const dx = p[i] - q[j];
      const dy = p[i + 1] - q[j + 1];
      const d = dx * dx + dy * dy;
      if (d < best) best = d;
    }
  }
  return Math.sqrt(best);
}

function strokesTouchForGlyph(a, b) {
  const maxExt = Math.max(a.extent, b.extent);
  const minExt = Math.min(a.extent, b.extent);
  const aDot = a.isDot && a.h <= b.h * 0.45;
  const bDot = b.isDot && b.h <= a.h * 0.45;
  if (aDot || bDot) {
    const dot = aDot ? a : b;
    const stem = aDot ? b : a;
    if (
      stem.w <= Math.max(stem.h * 0.65, stem.width * 2.2)
      && dot.cy <= stem.miny + Math.max(stem.width * 1.2, stem.h * 0.12)
      && stem.miny - dot.maxy <= Math.max(stem.h * 1.65, stem.width * 4.0)
      && Math.abs(dot.cx - stem.cx) <= Math.max(stem.w * 1.15, stem.h * 0.28, stem.width * 2.2)
    ) {
      return true;
    }
  }

  const tol = Math.max(Math.min(a.width, b.width) * 1.3, Math.min(maxExt * 0.13, minExt * 0.24));
  if (
    a.maxx + tol < b.minx || a.minx - tol > b.maxx
    || a.maxy + tol < b.miny || a.miny - tol > b.maxy
  ) {
    return false;
  }

  const horizBarA = a.w > a.h * 1.5 && b.h > b.w * 1.1;
  const horizBarB = b.w > b.h * 1.5 && a.h > a.w * 1.1;
  if (horizBarA || horizBarB) {
    const bar = horizBarA ? a : b;
    const tall = horizBarA ? b : a;
    const xOverlap = Math.min(bar.maxx, tall.maxx) - Math.max(bar.minx, tall.minx);
    if (xOverlap < Math.min(bar.w, tall.w) * 0.18 && Math.abs(bar.cx - tall.cx) > Math.max(bar.w, tall.w) * 0.62) {
      return false;
    }
  }

  const d = minSampleDist(a, b);
  if (d > tol * 1.12) return false;
  const xOverlap = Math.min(a.maxx, b.maxx) - Math.max(a.minx, b.minx);
  const inkXOverlap = xOverlap + (a.width + b.width) * 0.5;
  if (inkXOverlap < -tol * 0.35) return false;
  if (
    d > Math.max(a.width, b.width) * 1.1
    && a.h > a.w * 1.8 && b.h > b.w * 1.8
    && xOverlap < Math.min(a.w, b.w) * 0.2
    && Math.abs(a.cx - b.cx) > Math.max(a.w, b.w) * 0.75
  ) {
    return false;
  }
  return true;
}

function groupGlyphs(feats, read) {
  const n = feats.length;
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

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (Math.abs((feats[i].drawZ ?? 0) - (feats[j].drawZ ?? 0)) > 1.2) continue;
      if (strokesTouchForGlyph(feats[i], feats[j])) union(i, j);
    }
  }

  const map = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let list = map.get(r);
    if (!list) { list = []; map.set(r, list); }
    list.push(feats[i]);
  }

  const glyphs = [];
  for (const list of map.values()) {
    if (list.length > 6) continue;
    const key = list.map((f) => f.id).join();
    const known = read.get(key);
    if (known !== undefined) {
      if (known) glyphs.push(known);
      continue;
    }
    read.set(key, null);
    const g = rasterizeGlyph(list);
    if (!g) continue;
    if (g.w > g.h * 2.1 || (!g.isNarrowBar && g.h > g.w * 12)) continue;
    g.feats = list;
    let zSum = 0;
    for (let i = 0; i < list.length; i++) zSum += list[i].drawZ ?? 0;
    g.drawZ = zSum / list.length;
    g.cls = classifyGlyph(g);
    read.set(key, g);
    glyphs.push(g);
  }
  return glyphs;
}

function splitRowIntoWords(row) {
  const words = [];
  let rowH = 0;
  for (let i = 0; i < row.length; i++) {
    if (row[i].h > rowH) rowH = row[i].h;
  }
  let start = 0;
  for (let i = 1; i <= row.length; i++) {
    let split = i === row.length;
    if (!split) {
      const prev = row[i - 1];
      const cur = row[i];
      const maxH = Math.max(prev.h, cur.h);
      const refH = Math.max(maxH, rowH * 0.68);
      const gap = cur.minx - prev.maxx;
      if (gap > refH * 0.78 || Math.abs(cur.cy - prev.cy) > refH * 1.05) {
        split = true;
      }
    }
    if (split) {
      const token = row.slice(start, i);
      if (token.length >= 3) words.push(token);
      start = i;
    }
  }
  return words;
}

function scoreWordToken(token, word, category) {
  const len = word.length;
  if (token.length !== len) return null;

  const isHate = category === 'hate';
  const isLong = len >= 6;
  const minLetter = len <= 3 ? 0.72 : (isLong ? 0.56 : (isHate ? 0.60 : 0.58));
  const minAvg = len <= 3 ? 0.78 : (isLong ? 0.69 : (isHate ? 0.72 : 0.70));
  const maxGapToTop = len <= 3 ? 0.055 : (isLong ? 0.13 : (isHate ? 0.105 : 0.095));
  const minExact = len <= 3 ? 2 : (isLong ? Math.max(len - 3, Math.ceil(len * 0.50)) : Math.max(len - 1, Math.ceil(len * 0.72)));

  let sum = 0;
  let exactTopCount = 0;
  let totalGap = 0;
  for (let k = 0; k < len; k++) {
    const cls = token[k].cls;
    const targetCh = word[k];
    const sc = cls.scores ? (cls.scores[targetCh] ?? 0) : (cls.ch === targetCh ? cls.score : 0);
    const gap = Math.max(0, cls.score - sc);
    const nearTol = len >= 5 ? 0.045 : 0.03;
    if (cls.ch === targetCh || gap <= nearTol) {
      exactTopCount++;
    } else if (gap > maxGapToTop) {
      return null;
    }
    totalGap += gap;
    if (sc < minLetter) return null;
    sum += sc;
  }
  if (exactTopCount < minExact) return null;
  if (totalGap > len * (len <= 3 ? 0.032 : (isLong ? 0.072 : 0.042))) return null;
  const avg = sum / len;
  if (avg < minAvg) return null;
  if (exactTopCount < len && avg < (isLong ? 0.71 : (isHate ? 0.74 : 0.73))) return null;

  let minx = Infinity;
  let maxx = -Infinity;
  let miny = Infinity;
  let maxy = -Infinity;
  const strokeIds = [];
  for (let k = 0; k < len; k++) {
    const g = token[k];
    if (g.minx < minx) minx = g.minx;
    if (g.maxx > maxx) maxx = g.maxx;
    if (g.miny < miny) miny = g.miny;
    if (g.maxy > maxy) maxy = g.maxy;
    for (const f of g.feats) strokeIds.push(f.id);
  }

  return {
    word,
    category,
    reason: isHate ? 'hate_text' : 'text',
    rawAvg: avg,
    exactRatio: exactTopCount / len,
    totalGap,
    score: Math.min(0.95, avg + 0.08),
    minx, maxx, miny, maxy,
    strokeIds,
  };
}

function matchBestWordForToken(token) {
  let best = null;
  const consider = (cand) => {
    if (!cand) return;
    if (
      !best
      || cand.exactRatio > best.exactRatio
      || (cand.exactRatio === best.exactRatio && cand.totalGap < best.totalGap)
      || (cand.exactRatio === best.exactRatio && cand.totalGap === best.totalGap && cand.rawAvg > best.rawAvg)
    ) {
      best = cand;
    }
  };
  for (let i = 0; i < HATE_WORDS.length; i++) {
    consider(scoreWordToken(token, HATE_WORDS[i], 'hate'));
  }
  for (let i = 0; i < NSFW_WORDS.length; i++) {
    consider(scoreWordToken(token, NSFW_WORDS[i], 'nsfw'));
  }
  if (!best) return null;
  for (const word of LOOKALIKES) {
    if (word.length !== token.length) continue;
    let sum = 0;
    for (let k = 0; k < word.length; k++) {
      const { cls } = token[k];
      sum += cls.scores ? (cls.scores[word[k]] ?? 0) : (cls.ch === word[k] ? cls.score : 0);
    }
    if (sum / word.length >= best.rawAvg + LOOKALIKE_LEAD) return null;
  }
  return best;
}

// `read` remembers the letters already recognized, for callers that try many groups of the same strokes.
export function detectProfanityRegions(feats, read = new Map()) {
  if (!feats || feats.length < 3 || feats.length > 180) return [];
  const glyphs = groupGlyphs(feats, read);
  if (glyphs.length < 3) return [];

  glyphs.sort((a, b) => a.cx - b.cx);
  const rows = [];
  for (const g of glyphs) {
    let bestRow = null;
    let bestDist = Infinity;
    for (const row of rows) {
      const last = row[row.length - 1];
      const maxH = Math.max(last.h, g.h);
      const minH = Math.max(Math.min(last.h, g.h), 1e-6);
      const hRatio = maxH / minH;
      const dx = g.cx - last.cx;
      const gap = g.minx - last.maxx;
      const dy = Math.abs(g.cy - last.cy);
      if (
        Math.abs((last.drawZ ?? 0) - (g.drawZ ?? 0)) <= 1.2
        && hRatio <= 4.6
        && dx > 0
        && gap >= -maxH * 0.78
        && gap <= maxH * 1.15
        && dy <= Math.min(maxH * 1.15, minH * 2.9)
      ) {
        const d = Math.hypot(Math.max(0, gap) * 0.5, dy * 2.5);
        if (d < bestDist) { bestDist = d; bestRow = row; }
      }
    }
    if (bestRow) bestRow.push(g);
    else rows.push([g]);
  }

  const hits = [];
  for (const row of rows) {
    const words = splitRowIntoWords(row);
    for (let wi = 0; wi < words.length; wi++) {
      const hit = matchBestWordForToken(words[wi]);
      if (hit) hits.push(hit);
    }
  }
  return hits;
}
