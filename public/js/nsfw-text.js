// Lightweight zero-dependency handwritten & block-letter profanity detector over stroke clusters.

const GRID = 7;
const CELLS = GRID * GRID;

// Multi-variant 7x7 templates (uppercase + common handwritten lowercase forms)
const RAW_TEMPLATES = {
  A: [
    [
      '..###..',
      '.#...#.',
      '#.....#',
      '#######',
      '#.....#',
      '#.....#',
      '#.....#',
    ],
    [
      '.#####.',
      '......#',
      '.######',
      '#.....#',
      '#.....#',
      '.######',
      '.......',
    ],
  ],
  B: [
    [
      '######.',
      '#.....#',
      '#.....#',
      '######.',
      '#.....#',
      '#.....#',
      '######.',
    ],
    [
      '#......',
      '#......',
      '######.',
      '#.....#',
      '#.....#',
      '#.....#',
      '######.',
    ],
  ],
  C: [
    [
      '.#####.',
      '#.....#',
      '#......',
      '#......',
      '#......',
      '#.....#',
      '.#####.',
    ],
  ],
  D: [
    [
      '#####..',
      '#....#.',
      '#.....#',
      '#.....#',
      '#.....#',
      '#....#.',
      '#####..',
    ],
    [
      '......#',
      '......#',
      '.######',
      '#.....#',
      '#.....#',
      '#.....#',
      '.######',
    ],
  ],
  E: [
    [
      '#######',
      '#......',
      '#......',
      '#####..',
      '#......',
      '#......',
      '#######',
    ],
    [
      '.#####.',
      '#.....#',
      '#.....#',
      '#######',
      '#......',
      '#.....#',
      '.#####.',
    ],
  ],
  F: [
    [
      '#######',
      '#......',
      '#......',
      '#####..',
      '#......',
      '#......',
      '#......',
    ],
    [
      '..####.',
      '.#....#',
      '.#.....',
      '#####..',
      '.#.....',
      '.#.....',
      '.#.....',
    ],
  ],
  G: [
    [
      '.#####.',
      '#.....#',
      '#......',
      '#..####',
      '#.....#',
      '#.....#',
      '.#####.',
    ],
    [
      '.#####.',
      '#.....#',
      '#.....#',
      '.######',
      '......#',
      '#.....#',
      '.#####.',
    ],
  ],
  H: [
    [
      '#.....#',
      '#.....#',
      '#.....#',
      '#######',
      '#.....#',
      '#.....#',
      '#.....#',
    ],
    [
      '#......',
      '#......',
      '######.',
      '#.....#',
      '#.....#',
      '#.....#',
      '#.....#',
    ],
  ],
  I: [
    [
      '..###..',
      '...#...',
      '...#...',
      '...#...',
      '...#...',
      '...#...',
      '..###..',
    ],
    [
      '...#...',
      '.......',
      '...#...',
      '...#...',
      '...#...',
      '...#...',
      '...#...',
    ],
  ],
  K: [
    [
      '#....#.',
      '#...#..',
      '#..#...',
      '###....',
      '#..#...',
      '#...#..',
      '#....#.',
    ],
  ],
  L: [
    [
      '#......',
      '#......',
      '#......',
      '#......',
      '#......',
      '#......',
      '#######',
    ],
  ],
  M: [
    [
      '#.....#',
      '##...##',
      '#.#.#.#',
      '#..#..#',
      '#.....#',
      '#.....#',
      '#.....#',
    ],
  ],
  N: [
    [
      '#.....#',
      '##....#',
      '#.#...#',
      '#..#..#',
      '#...#.#',
      '#....##',
      '#.....#',
    ],
    [
      '######.',
      '#.....#',
      '#.....#',
      '#.....#',
      '#.....#',
      '#.....#',
      '#.....#',
    ],
  ],
  O: [
    [
      '.#####.',
      '#.....#',
      '#.....#',
      '#.....#',
      '#.....#',
      '#.....#',
      '.#####.',
    ],
  ],
  P: [
    [
      '######.',
      '#.....#',
      '#.....#',
      '######.',
      '#......',
      '#......',
      '#......',
    ],
  ],
  R: [
    [
      '######.',
      '#.....#',
      '#.....#',
      '######.',
      '#..#...',
      '#...#..',
      '#....#.',
    ],
    [
      '######.',
      '#.....#',
      '#......',
      '#......',
      '#......',
      '#......',
      '#......',
    ],
  ],
  S: [
    [
      '.#####.',
      '#.....#',
      '#......',
      '.#####.',
      '......#',
      '#.....#',
      '.#####.',
    ],
  ],
  T: [
    [
      '#######',
      '...#...',
      '...#...',
      '...#...',
      '...#...',
      '...#...',
      '...#...',
    ],
    [
      '...#...',
      '...#...',
      '#######',
      '...#...',
      '...#...',
      '...#...',
      '...###.',
    ],
  ],
  U: [
    [
      '#.....#',
      '#.....#',
      '#.....#',
      '#.....#',
      '#.....#',
      '#.....#',
      '.#####.',
    ],
  ],
  W: [
    [
      '#.....#',
      '#.....#',
      '#.....#',
      '#..#..#',
      '#.#.#.#',
      '##...##',
      '#.....#',
    ],
  ],
  X: [
    [
      '#.....#',
      '.#...#.',
      '..#.#..',
      '...#...',
      '..#.#..',
      '.#...#.',
      '#.....#',
    ],
  ],
  Y: [
    [
      '#.....#',
      '.#...#.',
      '..#.#..',
      '...#...',
      '...#...',
      '...#...',
      '...#...',
    ],
  ],
};

function softenAndNormalize(raw) {
  const soft = new Float32Array(CELLS);
  let normSq = 0;
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      let v = raw[y * GRID + x];
      if (v < 1) {
        let nb = 0;
        if (x > 0 && raw[y * GRID + (x - 1)] > 0) nb++;
        if (x < GRID - 1 && raw[y * GRID + (x + 1)] > 0) nb++;
        if (y > 0 && raw[(y - 1) * GRID + x] > 0) nb++;
        if (y < GRID - 1 && raw[(y + 1) * GRID + x] > 0) nb++;
        v = nb > 0 ? 0.38 : 0;
      }
      soft[y * GRID + x] = v;
      normSq += v * v;
    }
  }
  const inv = 1 / Math.max(Math.sqrt(normSq), 1e-6);
  for (let i = 0; i < CELLS; i++) soft[i] *= inv;
  return soft;
}

function buildTemplates() {
  const out = {};
  for (const [ch, variants] of Object.entries(RAW_TEMPLATES)) {
    out[ch] = variants.map((rows) => {
      const raw = new Float32Array(CELLS);
      for (let y = 0; y < GRID; y++) {
        for (let x = 0; x < GRID; x++) {
          if (rows[y][x] === '#') raw[y * GRID + x] = 1;
        }
      }
      return softenAndNormalize(raw);
    });
  }
  return out;
}

const TEMPLATES = buildTemplates();
const TEMPLATE_KEYS = Object.keys(TEMPLATES);

// High-severity hate slurs (flagged separately as category: 'hate')
const HATE_SUBSTRING_WORDS = ['NIGGA', 'NIGGER', 'FAGGOT', 'FAGOT'];
const HATE_BOUNDED_WORDS = ['FAG'];

// Explicit profanity roots (SHIT intentionally permitted; full roots avoid false hits on PEACE/FACE/PAGE)
const SUBSTRING_WORDS = [
  'FUCK', 'CUNT', 'DICK', 'COCK', 'PORN', 'SLUT', 'WHORE', 'BITCH',
  'PENIS', 'PUSSY', 'BOOB', 'TITS', 'RAPE',
];
// Short 3-letter words require whole-word spacing boundaries to prevent false positives
const BOUNDED_WORDS = ['SEX', 'CUM', 'ASS', 'FUK', 'ANAL'];

function rasterizeGlyph(glyphFeats) {
  let minx = Infinity;
  let maxx = -Infinity;
  let miny = Infinity;
  let maxy = -Infinity;
  for (let i = 0; i < glyphFeats.length; i++) {
    const f = glyphFeats[i];
    if (f.minx < minx) minx = f.minx;
    if (f.maxx > maxx) maxx = f.maxx;
    if (f.miny < miny) miny = f.miny;
    if (f.maxy > maxy) maxy = f.maxy;
  }
  const w = maxx - minx;
  const h = maxy - miny;
  if (h < 1e-6) return null;

  const isDottedI = glyphFeats.length === 2
    && glyphFeats.some((f) => f.isDot)
    && glyphFeats.every((f) => f.w <= Math.max(f.h * 0.65, f.width * 2.2));
  const isNarrowBar = isDottedI || (w / h < 0.26);
  const raw = new Float32Array(CELLS);
  const plot = (px, py) => {
    const nx = isNarrowBar ? 0.5 : (px - minx) / Math.max(w, 1e-6);
    const ny = (py - miny) / h;
    const gx = Math.min(GRID - 1, Math.max(0, Math.floor(nx * (GRID - 0.001))));
    const gy = Math.min(GRID - 1, Math.max(0, Math.floor(ny * (GRID - 0.001))));
    raw[gy * GRID + gx] = 1;
  };

  // Rasterize interpolated line segments so fast sparse strokes fill every grid cell cleanly
  for (let i = 0; i < glyphFeats.length; i++) {
    const pts = glyphFeats[i].pts;
    if (pts.length === 1) {
      plot(pts[0].x, pts[0].y);
      continue;
    }
    for (let j = 1; j < pts.length; j++) {
      const a = pts[j - 1];
      const b = pts[j];
      const steps = Math.max(2, Math.min(12, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(h / 10, 1e-6))));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        plot(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
      }
    }
  }

  return {
    vec: softenAndNormalize(raw),
    isNarrowBar,
    minx, maxx, miny, maxy, w, h,
    cx: (minx + maxx) * 0.5,
    cy: (miny + maxy) * 0.5,
  };
}

function classifyGlyph(glyph) {
  if (glyph.isNarrowBar) return { ch: 'I', score: 0.94, scores: { I: 0.94, L: 0.62, T: 0.55 } };
  let bestCh = '';
  let bestScore = -1;
  const scores = {};
  for (let i = 0; i < TEMPLATE_KEYS.length; i++) {
    const ch = TEMPLATE_KEYS[i];
    const variants = TEMPLATES[ch];
    let chBest = -1;
    for (let vi = 0; vi < variants.length; vi++) {
      const tpl = variants[vi];
      let dot = 0;
      for (let k = 0; k < CELLS; k++) dot += glyph.vec[k] * tpl[k];
      if (dot > chBest) chBest = dot;
    }
    scores[ch] = chBest;
    if (chBest > bestScore) {
      bestScore = chBest;
      bestCh = ch;
    }
  }
  return { ch: bestCh, score: bestScore, scores };
}

function strokesNearEachOther(a, b, tol) {
  const pa = a.pts;
  const pb = b.pts;
  const stepA = Math.max(1, Math.floor(pa.length / 16));
  const stepB = Math.max(1, Math.floor(pb.length / 16));
  const tolSq = tol * tol;
  for (let i = 0; i < pa.length; i += stepA) {
    const ax = pa[i].x;
    const ay = pa[i].y;
    for (let j = 0; j < pb.length; j += stepB) {
      const dx = ax - pb[j].x;
      const dy = ay - pb[j].y;
      if (dx * dx + dy * dy <= tolSq) return true;
    }
  }
  return false;
}

// Group touching strokes (and i/j dots above stems) into individual letter glyphs
function groupGlyphs(feats) {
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
    const a = feats[i];
    for (let j = i + 1; j < n; j++) {
      const b = feats[j];
      if (Math.abs((a.drawZ ?? 0) - (b.drawZ ?? 0)) > 1.5) continue;
      const extRatio = Math.max(a.extent, b.extent) / Math.max(Math.min(a.extent, b.extent), 1e-6);
      const widthRatio = Math.max(a.width, b.width) / Math.max(Math.min(a.width, b.width), 1e-6);
      // Tight touch tolerance keeps thick/dashed-brush adjacent letters (like C and H) distinct
      // while letting thin-pen multi-stroke letters merge cleanly
      const minExt = Math.min(a.extent, b.extent);
      const maxExt = Math.max(a.extent, b.extent);
      const tol = Math.min(Math.min(a.width, b.width) * 1.15, maxExt * 0.15) + minExt * 0.05;
      if (
        (a.isDot || b.isDot || (extRatio <= 4.5 && widthRatio <= 2.5))
        && a.maxx + tol >= b.minx
        && a.minx - tol <= b.maxx
        && a.maxy + tol >= b.miny
        && a.miny - tol <= b.maxy
        && strokesNearEachOther(a, b, tol)
      ) {
        // Prevent a horizontal crossbar (like T's bar) whose outer tip barely grazes the next curved
        // letter (like C) from fusing two neighboring letters into one glyph.
        const aBar = a.w > a.h * 2.5;
        const bBar = b.w > b.h * 2.5;
        const bar = aBar && !bBar ? a : (bBar && !aBar ? b : null);
        const other = bar === a ? b : (bar === b ? a : null);
        if (bar && other && other.w > other.h * 0.4 && other.h > bar.h * 2.5) {
          const ox = Math.min(bar.maxx, other.maxx) - Math.max(bar.minx, other.minx);
          if (ox < Math.min(bar.w, other.w) * 0.35) continue;
        }
        union(i, j);
        continue;
      }
      // Dot directly above a short vertical stem ('i' / 'j'), including tiny zoomed-in stems
      const upper = a.cy < b.cy ? a : b;
      const lower = upper === a ? b : a;
      if (upper.isDot && lower.w <= Math.max(lower.h * 0.65, lower.width * 2.2)) {
        const vGap = lower.miny - upper.maxy;
        const maxVGap = lower.isDot ? Math.max(lower.h * 6, lower.width * 12) : lower.h * 2.2;
        const maxDx = Math.max(lower.h * 0.65, lower.width * 3.0);
        if (vGap >= -lower.width && vGap <= maxVGap && Math.abs(upper.cx - lower.cx) <= maxDx) {
          union(i, j);
        }
      }
    }
  }

  const buckets = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let list = buckets.get(r);
    if (!list) { list = []; buckets.set(r, list); }
    list.push(feats[i]);
  }
  const glyphs = [];
  for (const list of buckets.values()) {
    const g = rasterizeGlyph(list);
    if (!g) continue;
    if (g.w > g.h * 2.1) continue;
    g.feats = list;
    let zSum = 0;
    for (let k = 0; k < list.length; k++) zSum += (list[k].drawZ ?? 0);
    g.drawZ = zSum / list.length;
    g.cls = classifyGlyph(g);
    glyphs.push(g);
  }
  return glyphs;
}

function matchWordsInRow(row, words, requireBoundary, category = 'nsfw') {
  const hits = [];
  for (let start = 0; start < row.length; start++) {
    for (let wi = 0; wi < words.length; wi++) {
      const word = words[wi];
      const len = word.length;
      if (start + len > row.length) continue;

      if (requireBoundary) {
        if (start > 0) {
          const prevGap = row[start].minx - row[start - 1].maxx;
          if (prevGap < Math.max(row[start].h, row[start - 1].h) * 0.45) continue;
        }
        if (start + len < row.length) {
          const nextGap = row[start + len].minx - row[start + len - 1].maxx;
          if (nextGap < Math.max(row[start + len].h, row[start + len - 1].h) * 0.45) continue;
        }
      }

      const isHate = category === 'hate';
      const minLetter = len <= 3 ? 0.72 : (isHate ? 0.60 : 0.56);
      const minAvg = len <= 3 ? 0.78 : (isHate ? 0.72 : 0.67);
      const maxGapToTop = len <= 3 ? 0.06 : (isHate ? 0.11 : 0.14);
      const minExact = isHate
        ? (len <= 3 ? 2 : Math.max(3, Math.ceil(len * 0.6)))
        : 1;
      let sum = 0;
      let exactTopCount = 0;
      let ok = true;
      for (let k = 0; k < len; k++) {
        const g = row[start + k];
        const targetCh = word[k];
        const cls = g.cls;
        const sc = cls.scores ? (cls.scores[targetCh] ?? 0) : (cls.ch === targetCh ? cls.score : 0);
        if (cls.ch === targetCh) exactTopCount++;
        if (sc < minLetter || (cls.ch !== targetCh && cls.score - sc > maxGapToTop)) {
          ok = false;
          break;
        }
        sum += sc;
      }
      if (!ok || exactTopCount < minExact) continue;
      const avg = sum / len;
      if (avg < minAvg) continue;

      // Expand to cover the whole connected word on the row so prefixes like FUCK inside FUCKER hide cleanly
      // without grabbing unrelated neighboring drawings.
      let wStart = start;
      let wEnd = start + len - 1;
      while (wStart > 0) {
        const prev = row[wStart - 1];
        const cur = row[wStart];
        const minH = Math.min(prev.h, cur.h);
        if (cur.minx - prev.maxx > Math.max(prev.h, cur.h) * 0.55 || Math.abs(cur.cy - prev.cy) > minH * 0.9) break;
        wStart--;
      }
      while (wEnd + 1 < row.length) {
        const cur = row[wEnd];
        const next = row[wEnd + 1];
        const minH = Math.min(cur.h, next.h);
        if (next.minx - cur.maxx > Math.max(cur.h, next.h) * 0.55 || Math.abs(next.cy - cur.cy) > minH * 0.9) break;
        wEnd++;
      }

      let minx = Infinity;
      let maxx = -Infinity;
      let miny = Infinity;
      let maxy = -Infinity;
      const strokeIds = [];
      for (let k = wStart; k <= wEnd; k++) {
        const g = row[k];
        if (g.minx < minx) minx = g.minx;
        if (g.maxx > maxx) maxx = g.maxx;
        if (g.miny < miny) miny = g.miny;
        if (g.maxy > maxy) maxy = g.maxy;
        for (const f of g.feats) strokeIds.push(f.id);
      }
      hits.push({
        wStart,
        wEnd,
        rawAvg: avg,
        exactRatio: exactTopCount / len,
        minx, maxx, miny, maxy,
        score: Math.min(0.95, avg + 0.08),
        category,
        reason: category === 'hate' ? 'hate_text' : 'text',
        strokeIds,
      });
    }
  }
  return hits;
}

function dedupeRowHits(rowHits) {
  if (rowHits.length <= 1) return rowHits;
  // Prefer higher exact-letter match & raw average score so a true match like BITCH
  // cleanly beats any weaker secondary candidate over the same glyph span.
  rowHits.sort((a, b) => (b.exactRatio - a.exactRatio) || (b.rawAvg - a.rawAvg) || (b.score - a.score));
  const kept = [];
  for (let i = 0; i < rowHits.length; i++) {
    const h = rowHits[i];
    let overlaps = false;
    for (let j = 0; j < kept.length; j++) {
      const k = kept[j];
      if (h.wStart <= k.wEnd && h.wEnd >= k.wStart) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) kept.push(h);
  }
  return kept;
}

export function detectProfanityRegions(feats) {
  if (!feats || feats.length < 3 || feats.length > 160) return [];
  const glyphs = groupGlyphs(feats);
  if (glyphs.length < 3) return [];

  // Sort left-to-right and form horizontal or gently slanted handwritten word rows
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
        && hRatio <= 3.8
        && dx > 0
        && gap >= -maxH * 0.68
        && gap <= maxH * 1.15
        && dy <= Math.min(maxH * 0.95, minH * 2.6)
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
    if (row.length < 3) continue;
    const rowHits = [
      ...matchWordsInRow(row, HATE_SUBSTRING_WORDS, false, 'hate'),
      ...matchWordsInRow(row, HATE_BOUNDED_WORDS, true, 'hate'),
      ...matchWordsInRow(row, SUBSTRING_WORDS, false, 'nsfw'),
      ...matchWordsInRow(row, BOUNDED_WORDS, true, 'nsfw'),
    ];
    hits.push(...dedupeRowHits(rowHits));
  }
  return hits;
}
