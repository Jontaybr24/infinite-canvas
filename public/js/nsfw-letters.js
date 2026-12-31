// Recognizes one handwritten letter by where its lines run and in which direction. Every letter has a few
// drawn examples below; they are compared at several slants, so upright and leaning hands both fit.

// Units: capitals from y = 0 to 6, small letters start at 2.3, tails end at 8.4. "~" is a curve through
// the points, "o" an oval (center, radii), "." a dot. Strokes are split by ";".
const SHAPES = {
  A: ['0,6 2.1,0 4.2,6;.8,3.9 3.4,3.9', '~3,3 2,2.3 .7,2.7 .1,4.1 .6,5.5 1.7,6 3,5;3,2.3 3,6', '~.3,3 1.5,2.3 2.8,2.8 3,4 3,6;~3,4 1.4,3.9 .2,4.8 .8,5.9 2,5.8 3,5', 'o 1.5 4.1 1.5 1.8;3,2.3 3,6', '0,6 0,1.6 1.6,0 3.2,1.6 3.2,6;0,3.4 3.2,3.4', '~1.9,0 .9,0 0,.3 0,1;0,.9 2.8,1 3.3,1.8 3.7,2.8'],
  B: ['0,0 0,6;~0,0 2.6,.2 3.2,1.5 2.4,2.8 0,3;~0,3 2.8,3.2 3.8,4.5 2.8,5.8 0,6', '0,0 0,6;~0,3.6 1.2,2.4 2.7,2.9 3,4.3 2.3,5.7 1,6 0,5.2', '0,0 0,6 2.6,6 3,4.2 2.4,3 0,3'],
  C: ['~4,1.1 2.7,0 1.1,.4 .1,2 .1,4 1.1,5.6 2.7,6 4,4.9', '~3,3.1 1.8,2.3 .5,2.9 0,4.2 .5,5.5 1.8,6 3,5.3'],
  D: ['0,0 0,6;~0,0 2.4,.4 3.9,2 3.9,4 2.4,5.6 0,6', '3,0 3,6;~3,3.2 1.8,2.4 .5,2.9 0,4.2 .5,5.5 1.8,6 3,5.1'],
  E: ['3.6,0 0,0 0,6 3.6,6;0,3 2.9,3', '~.1,4.1 2.9,4 2.6,2.8 1.5,2.3 .4,2.9 0,4.2 .5,5.6 1.7,6 3,5.3', '0,0 0,6;0,0 3.4,0;0,2.9 2.8,2.9;0,6 3.4,6', '~3.4,.8 1.8,0 .5,.7 .6,2.1 2,2.9 .3,3.6 .1,5 1.5,6 3.5,5.3'],
  F: ['3.7,0 0,0 0,6;0,2.9 2.8,2.9', '~2.8,.4 1.8,0 1,.8 .9,2.4 .9,6;0,2.6 2.4,2.6', '~2.8,.6 2,0 1.2,.6 1,3 .9,7 .2,8.2;0,2.7 2.4,2.7', '0,6 .9,.1 1.8,0 5.2,2;.6,3.8 2,3.8'],
  G: ['~4,1.1 2.6,0 1,.4 .1,2 .1,4 1.1,5.6 2.7,6 4,5 4,3.3 2.5,3.3', '~3,3 1.8,2.3 .5,2.8 .1,4 .6,5.3 1.8,5.7 3,4.8;~3,2.3 3,7 2.3,8.2 1.1,8.4 .1,7.8', '~4,1.1 2.6,0 1,.4 .1,2 .1,4 1.1,5.6 2.7,6 4,5;4,6 4,3.3 2.4,3.3', '~2.2,2.4 .9,2.7 .5,3.7 1.2,4.2 2.2,3.5 2.5,2.3 2.3,4 1.7,6.2 .9,8 0,8.4'],
  H: ['0,0 0,6;4,0 4,6;0,3 4,3', '0,0 0,6;~0,3.6 1.2,2.4 2.5,2.6 3,3.8 3,6', '0,0 0,6;~0,4 1.4,2.6 2.6,3 2.7,6'],
  I: ['0,0 0,6', '.2,2.3 .2,6;. .2 .7', '1.5,0 1.5,6;.2,0 2.8,0;.2,6 2.8,6'],
  J: ['~3,0 3,4.6 2.2,5.9 1,5.9 .1,4.7', '~1.6,2.3 1.6,7.2 .9,8.3 0,8.1;. 1.6 .7', '~3,0 3,4.6 2.2,5.9 1,5.9 .1,4.7;1.4,0 4.4,0'],
  K: ['0,0 0,6;3.7,0 0,3.4;1.1,2.6 3.9,6', '0,0 0,6;2.8,2.4 0,4.4;1,3.7 3,6', '0,0 0,6;3.6,0 .2,3 3.8,6', '0,0 0,6;2.7,2.4 .1,4.1 2.9,6'],
  L: ['0,0 0,6 3.5,6', '0,0 0,6', '~.1,0 .1,4.8 .5,5.8 1.5,5.9'],
  M: ['0,6 .1,0 2.3,3.8 4.5,0 4.6,6', '0,2.3 0,6;~0,3.4 1,2.4 2,2.7 2.3,3.7 2.3,6;~2.3,3.5 3.3,2.4 4.3,2.7 4.6,3.7 4.6,6', '~0,6 .9,0 2.3,4 3.8,0 4.7,6'],
  N: ['0,6 0,0 4,6 4,0', '0,2.3 0,6;~0,3.5 1.2,2.4 2.5,2.7 3,3.8 3,6'],
  O: ['o 2.1 3 2.1 3', 'o 1.6 4.1 1.6 1.8'],
  P: ['0,0 0,6;~0,0 2.6,.2 3.7,1.6 2.6,3 0,3.2', '0,2.3 0,8.4;~0,3.3 1.3,2.3 2.7,2.9 3,4.2 2.4,5.6 1.1,6 0,5.2'],
  Q: ['o 2.1 3 2.1 3;2.6,4.2 4.4,6.4', '3,2.3 3,8.4;~3,3.3 1.7,2.3 .4,2.9 0,4.2 .6,5.6 1.9,6 3,5.2'],
  R: ['0,0 0,6;~0,0 2.6,.2 3.6,1.6 2.6,3 0,3.2;1.7,3.2 4,6', '0,2.3 0,6;~0,3.8 1,2.6 2.6,2.6'],
  S: ['~3.7,1 2.3,0 .8,.3 .3,1.5 1.1,2.6 2.8,3.3 3.8,4.5 3,5.8 1.5,6 .1,5', '3.6,.3 .5,.6 .4,2.8 3.4,3.2 3.4,5.6 .2,5.9', '~2.9,.2 .6,1.6 3,4 .1,6'],
  T: ['0,0 4,0;2,0 2,6', '~1,.7 1,5 1.6,5.9 2.5,5.6;0,2.4 2.4,2.4', '1.2,.8 1.2,6;0,2.4 2.4,2.4'],
  U: ['~0,0 0,4 .7,5.5 2,6 3.3,5.5 4,4 4,0', '~0,2.3 0,4.8 .8,5.9 2,5.8 3,4.8;3,2.3 3,6', '~0,2.3 0,4.8 .8,5.9 2,5.8 2.9,4.8 3,2.3'],
  V: ['0,0 2,6 4,0'],
  W: ['0,0 1.2,6 2.5,1.8 3.8,6 5,0', '~0,2.3 .3,5.4 1.4,5.9 2.3,4.8 2.3,2.8 2.5,5.4 3.6,5.9 4.5,4.6 4.6,2.3'],
  X: ['0,0 4,6;4,0 0,6'],
  Y: ['0,0 2,3 4,0;2,3 2,6', '0,2.3 1.6,5.8;3.1,2.3 .9,8.2', '~0,2.3 .2,4.8 1.4,5.6 2.8,4.6;~3,2.3 3,7 2.2,8.2 .4,8.1'],
  Z: ['0,0 4,0 0,6 4,6'],
  '*': ['2,0 2,4;.3,1 3.7,3;3.7,1 .3,3', '0,0 3,3;3,0 0,3;1.5,-.4 1.5,3.4;-.4,1.5 3.4,1.5',
    '1.2,0 .6,5.6;3,0 2.4,5.6;0,1.8 3.8,1.8;0,3.8 3.8,3.8', '2,0 3.2,5 0,1.9 4,1.9 .8,5 2,0', '~2,4.6 .3,2.6 0,1.2 .9,.2 2,1.2;~2,1.2 3.1,.2 4,1.2 3.7,2.6 2,4.6'],
};
// Digits and signs people write in place of letters
const STAND_INS = {
  C: ['~1.7,0 .5,1.6 .2,3.2 .5,4.8 1.7,6.6'],
  U: ['0,0 2,6 4,0'],
  A: ['3,0 0,4.1 4,4.1;3,0 3,6', '~2.9,2.4 1.8,2 1.2,3 1.7,4 2.8,3.4 3,2.2 3.4,4 4.4,3.4 4.3,1.4 2.8,0 1,.6 0,2.6 .6,4.8 2.4,5.8 4,5.2'],
  B: ['o 1.7 1.5 1.4 1.5;o 1.7 4.5 1.7 1.5', '~3,1 1.6,0 .4,1.2 1.5,2.8 3,4.2 2,6 .3,5 1.2,3.2 3,1'],
  E: ['~.2,.7 1.6,0 3.1,.6 3,2.1 1.4,2.9 3.2,3.5 3.6,4.9 2.1,6 .1,5.3'],
  I: ['.4,1.3 1.7,0 1.7,6', '.4,1.3 1.7,0 1.7,6;.3,6 3.1,6', '.2,0 .2,4;. .2 5.8'],
  S: ['3.4,0 .5,0 .3,2.7;~.3,2.7 2,2.3 3.5,3.3 3.4,5 1.9,6 .1,5.3', '~3.7,1.4 2.3,.6 .8,.9 .3,1.9 1.1,2.8 2.8,3.3 3.8,4.3 3,5.3 1.5,5.5 .1,4.7;2,-.3 2,6.4'],
  T: ['0,0 3.7,0 1.2,6', '2,0 2,6;.4,2.9 3.4,2.9'],
};
const SLANTS = [-0.22, 0, 0.2, 0.42];
const LEET_COST = 0.02;

const GRID = 5;
const WAYS = 4;
const SIZE = GRID * GRID * WAYS;

function curve(p) {
  const out = [];
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[Math.max(0, i - 1)], b = p[i], c = p[i + 1], d = p[Math.min(p.length - 1, i + 2)];
    for (let k = 0; k < 6; k++) {
      const t = k / 6, t2 = t * t, t3 = t2 * t;
      const at = (m) => 0.5 * (2 * b[m] + (c[m] - a[m]) * t + (2 * a[m] - 5 * b[m] + 4 * c[m] - d[m]) * t2 + (3 * b[m] - a[m] - 3 * c[m] + d[m]) * t3);
      out.push([at(0), at(1)]);
    }
  }
  out.push(p[p.length - 1]);
  return out;
}

function parse(src) {
  return src.split(';').map((s) => {
    const n = s.match(/-?\d*\.?\d+/g).map(Number);
    if (s[0] === '.' && s[1] === ' ') return [[Number(s.split(' ')[1]), Number(s.split(' ')[2])]];
    if (s[0] === 'o') return Array.from({ length: 25 }, (_, i) => [n[0] + n[2] * Math.cos(i / 24 * Math.PI * 2), n[1] + n[3] * Math.sin(i / 24 * Math.PI * 2)]);
    const p = [];
    for (let i = 0; i < n.length; i += 2) p.push([n[i], n[i + 1]]);
    return s[0] === '~' ? curve(p) : p;
  });
}

// Where the lines of a letter run: for each cell of a 5 x 5 grid, how much line lies there per direction.
// Letters keep half of their own proportions, so an "I" is not stretched into a "D".
export function describe(strokes) {
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  for (const s of strokes) {
    for (const [x, y] of s) {
      if (x < minx) minx = x;
      if (x > maxx) maxx = x;
      if (y < miny) miny = y;
      if (y > maxy) maxy = y;
    }
  }
  // A bar has some width, or the shake of a hand would look like lines across it
  const least = Math.max(maxx - minx, maxy - miny, 1e-9) * 0.16;
  if (maxx - minx < least) { const mid = (minx + maxx) / 2; minx = mid - least / 2; maxx = mid + least / 2; }
  if (maxy - miny < least) { const mid = (miny + maxy) / 2; miny = mid - least / 2; maxy = mid + least / 2; }
  const w = maxx - minx, h = maxy - miny;
  const aspect = Math.max(0.04, Math.min(25, w / h));
  const side = Math.sqrt(Math.min(1, aspect)), tall = Math.sqrt(Math.min(1, 1 / aspect));
  const kx = side * (GRID - 1) / w, ky = tall * (GRID - 1) / h;
  const x0 = (GRID - 1) * (1 - side) / 2, y0 = (GRID - 1) * (1 - tall) / 2;
  const v = new Float64Array(SIZE);
  const put = (x, y, way, amount) => {
    const gx = Math.min(GRID - 2, Math.max(0, Math.floor(x))), gy = Math.min(GRID - 2, Math.max(0, Math.floor(y)));
    const fx = x - gx, fy = y - gy;
    const lo = Math.floor(way) % WAYS, hi = (lo + 1) % WAYS, fw = way - Math.floor(way);
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const part = amount * (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
        const at = ((gy + dy) * GRID + gx + dx) * WAYS;
        v[at + lo] += part * (1 - fw);
        v[at + hi] += part * fw;
      }
    }
  };
  for (const s of strokes) {
    if (s.length < 2) {
      const x = x0 + (s[0][0] - minx) * kx, y = y0 + (s[0][1] - miny) * ky;
      for (let way = 0; way < WAYS; way++) put(x, y, way, 0.12);
      continue;
    }
    for (let i = 1; i < s.length; i++) {
      const ax = x0 + (s[i - 1][0] - minx) * kx, ay = y0 + (s[i - 1][1] - miny) * ky;
      const dx = x0 + (s[i][0] - minx) * kx - ax, dy = y0 + (s[i][1] - miny) * ky - ay;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len < 1e-9) continue;
      const way = ((Math.atan2(dy, dx) / Math.PI + 1) % 1) * WAYS;
      const steps = Math.ceil(len / 0.5);
      for (let k = 0; k < steps; k++) put(ax + dx * (k + 0.5) / steps, ay + dy * (k + 0.5) / steps, way, len / steps);
    }
  }
  let sum = 0;
  for (let i = 0; i < SIZE; i++) { v[i] = Math.sqrt(v[i]); sum += v[i] * v[i]; }
  const k = 1 / Math.sqrt(sum || 1);
  for (let i = 0; i < SIZE; i++) v[i] *= k;
  return { v, aspect: Math.log(aspect) };
}

export const LETTERS = Object.keys(SHAPES).join('');
const HEAD = SIZE * 0.48; // compared first; many examples are ruled out by then
const LEAST = 0.68; // a worse fit is of no use to a word and counts as none
const WORSE = 0.12; // nor is a letter that fits so much worse than the best one
let examples = null; // { letters, costs, aspects, tails, v } - v holds SIZE numbers per example

// The scalar product of cells start to end; sums side by side are quicker than one.
function overlap(v, t, from, start, end) {
  let a = 0, b = 0, c = 0, d = 0;
  for (let i = start; i < end; i += 4) {
    const k = from + i;
    a += v[i] * t[k];
    b += v[i + 1] * t[k + 1];
    c += v[i + 2] * t[k + 2];
    d += v[i + 3] * t[k + 3];
  }
  return a + b + c + d;
}

const tailOf = (v) => Math.sqrt(overlap(v, v, 0, HEAD, SIZE));

function buildExamples() {
  const all = [];
  const add = (table, cost) => {
    for (const [ch, list] of Object.entries(table)) {
      for (const src of list) {
        const strokes = parse(src);
        for (const slant of SLANTS) {
          all.push({ letter: LETTERS.indexOf(ch), cost, ...describe(strokes.map((s) => s.map(([x, y]) => [x + (6 - y) * slant, y]))) });
        }
      }
    }
  };
  add(SHAPES, 0);
  add(STAND_INS, LEET_COST);
  const v = new Float64Array(all.length * SIZE);
  all.forEach((e, i) => v.set(e.v, i * SIZE));
  return {
    letters: Uint8Array.from(all, (e) => e.letter),
    costs: Float64Array.from(all, (e) => e.cost),
    aspects: Float64Array.from(all, (e) => e.aspect),
    tails: Float64Array.from(all, (e) => tailOf(e.v)),
    v,
  };
}

// How well the strokes fit each letter of LETTERS, 0 to 1.
export function readLetter(strokes) {
  examples ??= buildExamples();
  const { letters, costs, aspects, tails, v: t } = examples;
  const { v, aspect } = describe(strokes);
  const tail = tailOf(v);
  const fit = new Float32Array(LETTERS.length);
  let least = LEAST;
  for (let e = 0, from = 0; e < letters.length; e++, from += SIZE) {
    const off = Math.abs(aspect - aspects[e]);
    const goal = Math.max(least, fit[letters[e]]);
    const minus = costs[e] + (off > 0.35 ? Math.min(0.3, (off - 0.35) * 0.16) : 0);
    if (1 - minus <= goal) continue;
    let sum = overlap(v, t, from, 0, HEAD) - minus;
    if (sum + tail * tails[e] <= goal) continue; // the rest cannot make up for it
    sum += overlap(v, t, from, HEAD, SIZE);
    if (sum <= goal) continue;
    fit[letters[e]] = sum;
    if (sum - WORSE > least) least = sum - WORSE;
  }
  let best = 0;
  for (let i = 1; i < fit.length; i++) if (fit[i] > fit[best]) best = i;
  return { fit, best: fit[best], letter: LETTERS[best] };
}
