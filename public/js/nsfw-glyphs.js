// Complete A-Z uppercase + handwritten lowercase glyph templates and structural feature classifier.

const GRID = 7;
const CELLS = GRID * GRID;

const RAW_TEMPLATES = {
  A: [
    ['..###..', '.#...#.', '#.....#', '#######', '#.....#', '#.....#', '#.....#'],
    ['...#...', '..#.#..', '.#...#.', '.#####.', '#.....#', '#.....#', '#.....#'],
    ['.#####.', '......#', '.######', '#.....#', '#.....#', '.######', '.......'],
    ['.#####.', '#.....#', '#.....#', '#.....#', '#.....#', '.######', '......#'],
  ],
  B: [
    ['######.', '#.....#', '#.....#', '######.', '#.....#', '#.....#', '######.'],
    ['#......', '#......', '######.', '#.....#', '#.....#', '#.....#', '######.'],
  ],
  C: [
    ['.#####.', '#.....#', '#......', '#......', '#......', '#.....#', '.#####.'],
  ],
  D: [
    ['#####..', '#....#.', '#.....#', '#.....#', '#.....#', '#....#.', '#####..'],
    ['......#', '......#', '.######', '#.....#', '#.....#', '#.....#', '.######'],
  ],
  E: [
    ['#######', '#......', '#......', '#####..', '#......', '#......', '#######'],
    ['.#####.', '#.....#', '#.....#', '#######', '#......', '#.....#', '.#####.'],
  ],
  F: [
    ['#######', '#......', '#......', '#####..', '#......', '#......', '#......'],
    ['..####.', '.#....#', '.#.....', '#####..', '.#.....', '.#.....', '.#.....'],
    ['...###.', '..#...#', '..#....', '.#####.', '..#....', '..#....', '..#....'],
    ['#####..', '#....#.', '#......', '####...', '#......', '#......', '#......'],
  ],
  G: [
    ['.#####.', '#.....#', '#......', '#..####', '#.....#', '#.....#', '.#####.'],
    ['.#####.', '#.....#', '#.....#', '.######', '......#', '#.....#', '.#####.'],
    ['.#####.', '#....#.', '.#####.', '.....#.', '....#..', '..##...', '.#.....'],
    ['..####.', '.#...#.', '..####.', '.....#.', '....#..', '...#...', '..#....'],
  ],
  H: [
    ['#.....#', '#.....#', '#.....#', '#######', '#.....#', '#.....#', '#.....#'],
    ['#......', '#......', '######.', '#.....#', '#.....#', '#.....#', '#.....#'],
  ],
  I: [
    ['#######', '...#...', '...#...', '...#...', '...#...', '...#...', '#######'],
    ['..###..', '...#...', '...#...', '...#...', '...#...', '...#...', '..###..'],
    ['...#...', '.......', '...#...', '...#...', '...#...', '...#...', '...#...'],
  ],
  J: [
    ['..#####', '.....#.', '.....#.', '.....#.', '#....#.', '#....#.', '.####..'],
  ],
  K: [
    ['#....#.', '#...#..', '#..#...', '###....', '#..#...', '#...#..', '#....#.'],
    ['#......', '#...#..', '#..#...', '###....', '#..#...', '#...#..', '#....#.'],
    ['#......', '#......', '#......', '#....#.', '#..##..', '#...#..', '#....#.'],
  ],
  L: [
    ['#......', '#......', '#......', '#......', '#......', '#......', '#######'],
  ],
  M: [
    ['#.....#', '##...##', '#.#.#.#', '#..#..#', '#.....#', '#.....#', '#.....#'],
    ['#..#..#', '#######', '#..#..#', '#..#..#', '#..#..#', '#..#..#', '#..#..#'],
  ],
  N: [
    ['#.....#', '##....#', '#.#...#', '#..#..#', '#...#.#', '#....##', '#.....#'],
    ['######.', '#.....#', '#.....#', '#.....#', '#.....#', '#.....#', '#.....#'],
    ['#......', '######.', '#.....#', '#.....#', '#.....#', '#.....#', '#.....#'],
  ],
  O: [
    ['.#####.', '#.....#', '#.....#', '#.....#', '#.....#', '#.....#', '.#####.'],
  ],
  P: [
    ['######.', '#.....#', '#.....#', '######.', '#......', '#......', '#......'],
  ],
  Q: [
    ['.#####.', '#.....#', '#.....#', '#.....#', '#..#..#', '#...#.#', '.####.#'],
  ],
  R: [
    ['######.', '#.....#', '#.....#', '######.', '#..#...', '#...#..', '#....#.'],
    ['######.', '#.....#', '#......', '#......', '#......', '#......', '#......'],
    ['#......', '#..###.', '##....#', '#......', '#......', '#......', '#......'],
  ],
  S: [
    ['.#####.', '#.....#', '#......', '.#####.', '......#', '#.....#', '.#####.'],
  ],
  T: [
    ['#######', '...#...', '...#...', '...#...', '...#...', '...#...', '...#...'],
    ['...#...', '...#...', '#######', '...#...', '...#...', '...#...', '...###.'],
    ['..#....', '.#####.', '..#....', '..#....', '..#....', '..#....', '..###..'],
  ],
  U: [
    ['#.....#', '#.....#', '#.....#', '#.....#', '#.....#', '#.....#', '.#####.'],
    ['#.....#', '#.....#', '#.....#', '#.....#', '#.....#', '.#####.', '......#'],
  ],
  V: [
    ['#.....#', '#.....#', '#.....#', '.#...#.', '.#...#.', '..#.#..', '...#...'],
  ],
  W: [
    ['#.....#', '#.....#', '#.....#', '#..#..#', '#.#.#.#', '##...##', '#.....#'],
    ['#.....#', '#.....#', '#..#..#', '#..#..#', '.#.#.#.', '.#.#.#.', '..#.#..'],
  ],
  X: [
    ['#.....#', '.#...#.', '..#.#..', '...#...', '..#.#..', '.#...#.', '#.....#'],
  ],
  Y: [
    ['#.....#', '.#...#.', '..#.#..', '...#...', '...#...', '...#...', '...#...'],
    ['#....#.', '.#...#.', '..#.#..', '...#...', '..#....', '.#.....', '#......'],
  ],
  Z: [
    ['#######', '.....#.', '....#..', '...#...', '..#....', '.#.....', '#######'],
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
        v = nb > 0 ? 0.28 : 0;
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

function zoneDensity(raw, x0, x1, y0, y1) {
  let hits = 0;
  let total = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      total++;
      if (raw[y * GRID + x] > 0) hits++;
    }
  }
  return total > 0 ? hits / total : 0;
}

export function rasterizeGlyph(glyphFeats) {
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

  for (let i = 0; i < glyphFeats.length; i++) {
    const pts = glyphFeats[i].pts;
    if (pts.length === 1) {
      plot(pts[0].x, pts[0].y);
      continue;
    }
    for (let j = 1; j < pts.length; j++) {
      const a = pts[j - 1];
      const b = pts[j];
      const steps = Math.max(2, Math.min(12, Math.ceil(Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2) / Math.max(h / 10, 1e-6))));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        plot(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
      }
    }
  }

  return {
    raw,
    vec: softenAndNormalize(raw),
    isNarrowBar,
    minx, maxx, miny, maxy, w, h,
    cx: (minx + maxx) * 0.5,
    cy: (miny + maxy) * 0.5,
    z: {
      rightMid: zoneDensity(raw, 5, 6, 2, 4),
      centerMid: zoneDensity(raw, 2, 4, 2, 4),
      leftSpine: zoneDensity(raw, 0, 1, 1, 5),
      centerSpine: zoneDensity(raw, 2, 4, 1, 5),
      topEdge: zoneDensity(raw, 1, 5, 0, 1),
      topCenter: zoneDensity(raw, 2, 4, 0, 1),
      bottomEdge: zoneDensity(raw, 1, 5, 5, 6),
      lowerRight: zoneDensity(raw, 5, 6, 4, 6),
      upperRight: zoneDensity(raw, 5, 6, 0, 2),
      upperRightLoop: zoneDensity(raw, 5, 6, 2, 3),
      midBar: zoneDensity(raw, 2, 4, 2, 4),
      leftCorners: (raw[0] > 0 ? 0.5 : 0) + (raw[6 * GRID] > 0 ? 0.5 : 0),
      rightCorners: (raw[GRID - 1] > 0 ? 0.5 : 0) + (raw[6 * GRID + GRID - 1] > 0 ? 0.5 : 0),
    },
  };
}

export function classifyGlyph(glyph) {
  if (glyph.isNarrowBar) {
    const hasDot = glyph.feats && glyph.feats.length >= 2;
    return hasDot
      ? { ch: 'I', score: 0.95, scores: { I: 0.95, L: 0.62, T: 0.55 } }
      : { ch: 'I', score: 0.94, scores: { I: 0.94, L: 0.92, T: 0.55 } };
  }
  let bestCh = '';
  let bestScore = -1;
  const scores = {};
  const vec = glyph.vec;
  const z = glyph.z;

  for (let k = 0; k < TEMPLATE_KEYS.length; k++) {
    const ch = TEMPLATE_KEYS[k];
    const variants = TEMPLATES[ch];
    let chBest = -1;
    for (let v = 0; v < variants.length; v++) {
      const tpl = variants[v];
      let dot = 0;
      for (let i = 0; i < CELLS; i++) dot += vec[i] * tpl[i];
      if (dot > chBest) chBest = dot;
    }

    // Structural discriminators sharpen lookalike letter pairs (C/O/S, B/D/W/K, F/T)
    if (ch === 'C') {
      if (z.rightMid >= 0.45) chBest -= 0.14; // closed right side -> O/D/B, not C
      if (z.centerMid >= 0.35) chBest -= 0.14; // ink through center -> S/E/G, not C
    } else if (ch === 'O') {
      if (z.rightMid < 0.15) chBest -= 0.16; // open right side -> C, not O
      if (z.centerMid >= 0.45) chBest -= 0.10;
      if (z.leftCorners >= 1.0) chBest -= 0.08; // sharp square left corners -> D, not O
      if (z.rightCorners >= 1.0 && z.leftCorners < 1.0) chBest -= 0.08; // flat right stem -> single-story a, not O
    } else if (ch === 'B') {
      if (z.midBar < 0.11) chBest -= 0.11; // missing mid crossbar -> D/O, not B
      if (z.topCenter < 0.1 && z.upperRight >= 0.25) chBest -= 0.16; // open top-center with right upper stem -> W/U/H (not lowercase b)
      if (z.topEdge < 0.2 && z.leftSpine < 0.4) chBest -= 0.12; // open top -> W/U
    } else if (ch === 'D') {
      if (z.midBar >= 0.35 && z.leftSpine >= 0.5) chBest -= 0.10; // strong mid bar + full left spine -> B, not D (allows lowercase d)
      if (z.leftCorners >= 1.0) chBest += 0.04;
    } else if (ch === 'S') {
      if (z.centerMid < 0.11) chBest -= 0.14; // empty center -> C/O, not S
    } else if (ch === 'F') {
      if (z.bottomEdge >= 0.6 && z.lowerRight >= 0.3) chBest -= 0.12; // strong bottom -> E/B/S
      if (z.upperRightLoop >= 0.45) chBest -= 0.10; // closed upper-right loop -> P/R/B, not F
    } else if (ch === 'T') {
      if (z.centerSpine < 0.2 && z.leftSpine >= 0.5) chBest -= 0.12; // left spine -> F/E
    }

    scores[ch] = chBest;
    if (chBest > bestScore) {
      bestScore = chBest;
      bestCh = ch;
    }
  }
  return { ch: bestCh, score: bestScore, scores };
}
