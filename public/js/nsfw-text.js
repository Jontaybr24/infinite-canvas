// Lightweight zero-dependency block-letter profanity detector over stroke clusters.

const GRID = 7;
const CELLS = GRID * GRID;

// Clean 7x7 uppercase block-letter templates (used only on aligned horizontal letter rows)
const RAW_TEMPLATES = {
  A: [
    '..###..',
    '.#...#.',
    '#.....#',
    '#######',
    '#.....#',
    '#.....#',
    '#.....#',
  ],
  B: [
    '######.',
    '#.....#',
    '#.....#',
    '######.',
    '#.....#',
    '#.....#',
    '######.',
  ],
  C: [
    '.#####.',
    '#.....#',
    '#......',
    '#......',
    '#......',
    '#.....#',
    '.#####.',
  ],
  D: [
    '#####..',
    '#....#.',
    '#.....#',
    '#.....#',
    '#.....#',
    '#....#.',
    '#####..',
  ],
  E: [
    '#######',
    '#......',
    '#......',
    '#####..',
    '#......',
    '#......',
    '#######',
  ],
  F: [
    '#######',
    '#......',
    '#......',
    '#####..',
    '#......',
    '#......',
    '#......',
  ],
  G: [
    '.#####.',
    '#.....#',
    '#......',
    '#..####',
    '#.....#',
    '#.....#',
    '.#####.',
  ],
  H: [
    '#.....#',
    '#.....#',
    '#.....#',
    '#######',
    '#.....#',
    '#.....#',
    '#.....#',
  ],
  I: [
    '..###..',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
    '..###..',
  ],
  K: [
    '#....#.',
    '#...#..',
    '#..#...',
    '###....',
    '#..#...',
    '#...#..',
    '#....#.',
  ],
  L: [
    '#......',
    '#......',
    '#......',
    '#......',
    '#......',
    '#......',
    '#######',
  ],
  M: [
    '#.....#',
    '##...##',
    '#.#.#.#',
    '#..#..#',
    '#.....#',
    '#.....#',
    '#.....#',
  ],
  N: [
    '#.....#',
    '##....#',
    '#.#...#',
    '#..#..#',
    '#...#.#',
    '#....##',
    '#.....#',
  ],
  O: [
    '.#####.',
    '#.....#',
    '#.....#',
    '#.....#',
    '#.....#',
    '#.....#',
    '.#####.',
  ],
  P: [
    '######.',
    '#.....#',
    '#.....#',
    '######.',
    '#......',
    '#......',
    '#......',
  ],
  R: [
    '######.',
    '#.....#',
    '#.....#',
    '######.',
    '#..#...',
    '#...#..',
    '#....#.',
  ],
  S: [
    '.#####.',
    '#.....#',
    '#......',
    '.#####.',
    '......#',
    '#.....#',
    '.#####.',
  ],
  T: [
    '#######',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
  ],
  U: [
    '#.....#',
    '#.....#',
    '#.....#',
    '#.....#',
    '#.....#',
    '#.....#',
    '.#####.',
  ],
  W: [
    '#.....#',
    '#.....#',
    '#.....#',
    '#..#..#',
    '#.#.#.#',
    '##...##',
    '#.....#',
  ],
  X: [
    '#.....#',
    '.#...#.',
    '..#.#..',
    '...#...',
    '..#.#..',
    '.#...#.',
    '#.....#',
  ],
  Y: [
    '#.....#',
    '.#...#.',
    '..#.#..',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
  ],
};

// Precompute soft-dilated normalized template vectors for tolerance to freehand wobble
function buildTemplates() {
  const out = {};
  for (const [ch, rows] of Object.entries(RAW_TEMPLATES)) {
    const raw = new Float32Array(CELLS);
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        if (rows[y][x] === '#') raw[y * GRID + x] = 1;
      }
    }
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
          v = nb > 0 ? 0.35 : 0;
        }
        soft[y * GRID + x] = v;
        normSq += v * v;
      }
    }
    const inv = 1 / Math.max(Math.sqrt(normSq), 1e-6);
    for (let i = 0; i < CELLS; i++) soft[i] *= inv;
    out[ch] = soft;
  }
  return out;
}

const TEMPLATES = buildTemplates();
const TEMPLATE_KEYS = Object.keys(TEMPLATES);

const EXPLICIT_WORDS = [
  'FUCK', 'FUCKS', 'FUK', 'CUNT', 'DICK', 'COCK', 'PORN', 'SLUT', 'WHORE',
  'BITCH', 'PENIS', 'PUSSY', 'BOOBS', 'TITS', 'ANAL', 'RAPE', 'NIGGA',
  'NIGGER', 'FAGGOT', 'SHIT', 'SEX', 'CUM', 'ASS',
];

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

  // Narrow vertical bar -> classic 'I'
  const isNarrowBar = w / h < 0.24;
  const raw = new Float32Array(CELLS);

  for (let i = 0; i < glyphFeats.length; i++) {
    const pts = glyphFeats[i].pts;
    for (let j = 0; j < pts.length; j++) {
      const nx = isNarrowBar ? 0.5 : (pts[j].x - minx) / Math.max(w, 1e-6);
      const ny = (pts[j].y - miny) / h;
      const gx = Math.min(GRID - 1, Math.max(0, Math.floor(nx * (GRID - 0.001))));
      const gy = Math.min(GRID - 1, Math.max(0, Math.floor(ny * (GRID - 0.001))));
      raw[gy * GRID + gx] = 1;
    }
  }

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
        v = nb > 0 ? 0.35 : 0;
      }
      soft[y * GRID + x] = v;
      normSq += v * v;
    }
  }
  const inv = 1 / Math.max(Math.sqrt(normSq), 1e-6);
  for (let i = 0; i < CELLS; i++) soft[i] *= inv;
  return { vec: soft, isNarrowBar, minx, maxx, miny, maxy, w, h, cy: (miny + maxy) * 0.5 };
}

function classifyGlyph(glyph) {
  if (glyph.isNarrowBar) return { ch: 'I', score: 0.92, runnerUp: 0.4 };
  let bestCh = '';
  let bestScore = -1;
  let secondScore = -1;
  const scores = {};
  for (let i = 0; i < TEMPLATE_KEYS.length; i++) {
    const ch = TEMPLATE_KEYS[i];
    const tpl = TEMPLATES[ch];
    let dot = 0;
    for (let k = 0; k < CELLS; k++) dot += glyph.vec[k] * tpl[k];
    scores[ch] = dot;
    if (dot > bestScore) {
      secondScore = bestScore;
      bestScore = dot;
      bestCh = ch;
    } else if (dot > secondScore) {
      secondScore = dot;
    }
  }
  return { ch: bestCh, score: bestScore, runnerUp: secondScore, scores };
}

// Group touching/overlapping strokes into individual letter glyphs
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
      const pad = Math.min(a.extent, b.extent) * 0.08 + Math.max(a.width, b.width) * 0.8;
      if (a.maxx + pad >= b.minx && a.minx - pad <= b.maxx && a.maxy + pad >= b.miny && a.miny - pad <= b.maxy) {
        const ox = Math.min(a.maxx, b.maxx) - Math.max(a.minx, b.minx);
        const oy = Math.min(a.maxy, b.maxy) - Math.max(a.miny, b.miny);
        // Merge strokes that actually overlap/touch (including thin vertical/horizontal crossbars)
        if (ox >= -Math.max(a.width, b.width) * 0.6 && oy >= -pad * 0.5) {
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
    // Letters have reasonable height-to-width ratio (exclude flat long underlines or giant frames)
    if (g.w > g.h * 1.9) continue;
    g.feats = list;
    g.cls = classifyGlyph(g);
    glyphs.push(g);
  }
  return glyphs;
}

export function detectProfanityRegions(feats) {
  if (!feats || feats.length < 3 || feats.length > 64) return [];
  const glyphs = groupGlyphs(feats);
  if (glyphs.length < 3) return [];

  // Sort left-to-right and form horizontal word rows of uniform-height glyphs
  glyphs.sort((a, b) => a.minx - b.minx);
  const rows = [];
  for (const g of glyphs) {
    let placed = false;
    for (const row of rows) {
      const last = row[row.length - 1];
      const avgH = (last.h + g.h) * 0.5;
      const hRatio = Math.max(last.h, g.h) / Math.max(Math.min(last.h, g.h), 1e-6);
      const gap = g.minx - last.maxx;
      if (
        hRatio <= 1.75
        && Math.abs(g.cy - last.cy) <= avgH * 0.42
        && gap >= -avgH * 0.25
        && gap <= avgH * 1.15
      ) {
        row.push(g);
        placed = true;
        break;
      }
    }
    if (!placed) rows.push([g]);
  }

  const hits = [];
  for (const row of rows) {
    if (row.length < 3) continue;
    for (let start = 0; start < row.length; start++) {
      for (const word of EXPLICIT_WORDS) {
        const len = word.length;
        if (start + len > row.length) continue;
        // Require whole-word boundary (or clear space) so substrings inside benign words don't match
        if (start > 0) {
          const prevGap = row[start].minx - row[start - 1].maxx;
          if (prevGap < row[start].h * 0.45) continue;
        }
        if (start + len < row.length) {
          const nextGap = row[start + len].minx - row[start + len - 1].maxx;
          if (nextGap < row[start + len - 1].h * 0.45) continue;
        }

        const minLetter = len <= 3 ? 0.78 : 0.68;
        const minAvg = len <= 3 ? 0.82 : 0.74;
        let sum = 0;
        let ok = true;
        for (let k = 0; k < len; k++) {
          const g = row[start + k];
          const targetCh = word[k];
          const cls = g.cls;
          const sc = cls.scores ? (cls.scores[targetCh] ?? 0) : (cls.ch === targetCh ? cls.score : 0);
          // Target letter must meet threshold AND be at or very close to the glyph's top match
          if (sc < minLetter || (cls.ch !== targetCh && cls.score - sc > 0.06)) {
            ok = false;
            break;
          }
          sum += sc;
        }
        if (!ok) continue;
        const avg = sum / len;
        if (avg < minAvg) continue;

        let minx = Infinity;
        let maxx = -Infinity;
        let miny = Infinity;
        let maxy = -Infinity;
        const strokeIds = [];
        for (let k = 0; k < len; k++) {
          const g = row[start + k];
          if (g.minx < minx) minx = g.minx;
          if (g.maxx > maxx) maxx = g.maxx;
          if (g.miny < miny) miny = g.miny;
          if (g.maxy > maxy) maxy = g.maxy;
          for (const f of g.feats) strokeIds.push(f.id);
        }
        hits.push({
          minx, maxx, miny, maxy,
          score: Math.min(0.95, avg),
          reason: 'text',
          strokeIds,
        });
      }
    }
  }
  return hits;
}
