// Writes words the way people do, in many hands and with many tricks, as strokes for the Safe Mode tests.
// This is not the lettering the reader itself compares with (public/js/nsfw-letters.js).

// Capitals from y = 0 to 6, small letters from 2.4. Strokes are split by ";". "~" is a curve through the points,
// "o" an oval (center, radii), "." a dot.
const FONT = {
  A: '0,6 2,0 4,6;1,4 3,4', B: '0,0 0,6;~0,0 2.4,0 3.4,0.6 3.4,2.2 2.4,3 0,3;~0,3 2.7,3 4,3.9 4,5.1 2.8,6 0,6',
  C: '~3.9,1 2.6,0 1.2,0.3 0.2,1.6 0,3 0.2,4.4 1.2,5.7 2.6,6 3.9,5', D: '0,0 0,6;~0,0 2,0.2 3.5,1.3 4,3 3.5,4.7 2,5.8 0,6', E: '3.7,0 0,0 0,6 3.7,6;0,3 2.8,3',
  F: '3.7,0 0,0 0,6;0,3 2.8,3', G: '~3.9,1 2.6,0 1.2,0.3 0.2,1.6 0,3 0.2,4.4 1.2,5.7 2.6,6 4,5.1 4,3.3;4,3.3 2.4,3.3', H: '0,0 0,6;4,0 4,6;0,3 4,3',
  I: '1.5,0 1.5,6;0.3,0 2.7,0;0.3,6 2.7,6', J: '~3.4,0 3.4,4.4 2.8,5.6 1.7,6 0.6,5.6 0.2,4.6', K: '0,0 0,6;3.8,0 0,3.6;1.2,2.6 4,6', L: '0,0 0,6 3.6,6',
  M: '0,6 0,0 2.3,3.6 4.6,0 4.6,6', N: '0,6 0,0 4,6 4,0', O: 'o 2.1 3 2.1 3', P: '0,6 0,0;~0,0 2.6,0 3.9,0.9 3.8,2.4 2.6,3.2 0,3.2', Q: 'o 2.1 3 2.1 3;2.5,4 4.4,6.3',
  R: '0,6 0,0;~0,0 2.6,0 3.8,0.8 3.8,2.3 2.6,3.1 0,3.1;1.7,3.1 4,6', S: '~3.7,0.9 2.4,0 1,0.2 0.3,1.3 0.8,2.4 2.2,3 3.5,3.6 3.9,4.6 3.2,5.7 1.7,6 0.2,5.1',
  T: '0,0 4,0;2,0 2,6', U: '~0,0 0,4.1 0.6,5.4 2,6 3.4,5.4 4,4.1 4,0', V: '0,0 2,6 4,0', W: '0,0 1.2,6 2.6,1.6 4,6 5.2,0', X: '0,0 4,6;4,0 0,6',
  Y: '0,0 2,3.1 4,0;2,3.1 2,6', Z: '0,0 4,0 0,6 4,6', a: '~2.9,3 1.9,2.4 0.7,2.8 0.1,4.2 0.6,5.6 1.7,6 2.9,5.1;3,2.4 3,5.2 3.5,6',
  b: '0,0 0,6;~0,3.4 1.1,2.4 2.5,2.7 3.1,4.2 2.5,5.6 1.2,6 0,5.3', c: '~3,3 1.9,2.4 0.6,2.8 0,4.2 0.6,5.6 1.9,6 3,5.3',
  d: '3,0 3,6;~3,3.2 1.9,2.4 0.6,2.8 0,4.2 0.6,5.6 1.8,6 3,5', e: '0.1,4.1 3,4.1;~3,4.1 2.7,2.9 1.6,2.4 0.5,2.9 0,4.2 0.5,5.5 1.8,6 3,5.4',
  f: '~2.6,0.3 1.7,0 1.1,0.8 1,2 1,6;0,2.6 2.3,2.6', g: '~3,3.1 1.9,2.4 0.6,2.8 0.1,4.1 0.6,5.4 1.8,5.8 3,4.9;~3,2.4 3,7 2.4,8.3 1.2,8.6 0.2,8',
  h: '0,0 0,6;~0,3.6 1.1,2.5 2.3,2.5 3,3.4 3,6', i: '0.5,2.4 0.5,6;. 0.5 0.8', j: '~1.8,2.4 1.8,7.4 1.2,8.4 0,8.4;. 1.8 0.8', k: '0,0 0,6;2.8,2.4 0,4.6;1.1,3.8 3,6',
  l: '~0.4,0 0.4,4.8 0.6,5.7 1.4,6', m: '0,2.4 0,6;~0,3.4 0.9,2.5 1.9,2.6 2.3,3.5 2.3,6;~2.3,3.4 3.2,2.5 4.2,2.6 4.6,3.5 4.6,6',
  n: '0,2.4 0,6;~0,3.5 1.1,2.4 2.3,2.5 3,3.5 3,6', o: 'o 1.55 4.2 1.55 1.8', p: '0,2.4 0,8.6;~0,3.2 1.2,2.4 2.5,2.7 3.1,4.2 2.5,5.6 1.2,6 0,5.2',
  q: '3,2.4 3,8.6;~3,3.2 1.9,2.4 0.6,2.8 0,4.2 0.6,5.6 1.8,6 3,5.2', r: '0,2.4 0,6;~0,3.9 0.7,2.7 1.7,2.4 2.6,2.8',
  s: '~2.7,2.9 1.7,2.4 0.6,2.6 0.2,3.4 0.8,4 2,4.4 2.8,4.9 2.6,5.7 1.5,6 0.1,5.5', t: '~1,0.8 1,5 1.5,5.9 2.5,5.6;0,2.5 2.4,2.5',
  u: '~0,2.4 0,4.9 0.6,5.8 1.7,6 2.9,5;3,2.4 3,6', v: '0,2.4 1.5,6 3,2.4', w: '0,2.4 1.1,6 2.2,3.2 3.3,6 4.4,2.4', x: '0,2.4 3,6;3,2.4 0,6',
  y: '0,2.4 1.6,5.9;3,2.4 1,7.9 0.1,8.6', z: '0,2.4 3,2.4 0,6 3,6', 0: 'o 1.8 3 1.8 3', 1: '0.5,1.2 1.8,0 1.8,6;0.4,6 3.2,6',
  3: '~0.2,0.8 1.5,0 3,0.3 3.4,1.6 2.6,2.7 1.2,3;~1.2,3 2.8,3.2 3.7,4.3 3.3,5.5 1.8,6.1 0.1,5.3', 4: '2.9,6 2.9,0 0,4.2 3.9,4.2',
  5: '3.3,0 0.5,0 0.3,2.8;~0.3,2.8 1.8,2.3 3.2,2.8 3.7,4.3 3,5.6 1.5,6 0.1,5.2', 7: '0,0 3.7,0 1.2,6', 8: 'o 1.8 1.45 1.45 1.45;o 1.8 4.45 1.8 1.55', '.': '. 0.3 5.8',
  '!': '0.4,0 0.4,4;. 0.4 5.8', '-': '0.2,3.5 2.4,3.5', '_': '0,6.5 3.4,6.5', '/': '0,6 3,0', '*': '1.4,1 1.4,4;0.1,1.7 2.7,3.3;2.7,1.7 0.1,3.3',
  '@': '~2.9,4.2 2,4.7 1.4,3.9 1.8,2.8 3,2.7 2.9,4.2 3.6,4.5 4.3,3.4 3.8,1.7 2.4,0.8 0.9,1.4 0.2,3.2 0.6,5.1 2,6 3.6,5.7',
  $: '~3.3,1.4 2,0.8 0.6,1.5 0.9,2.7 2.6,3.4 3.3,4.5 2,5.3 0.4,4.8;1.9,0 1.9,6.2', '#': '1.2,0.4 0.5,5.8;3.1,0.4 2.4,5.8;0,2.1 3.8,2.1;0,4.2 3.8,4.2',
};

export const HANDS = {
  print: { gap: 1.5, shake: 0.012 },
  neat: { gap: 1.6, shake: 0.005 },
  slanted: { lean: 0.26, gap: 1.2, shake: 0.014 },
  backhand: { lean: -0.18, gap: 1.5, shake: 0.016 },
  caps: { lean: 0.05, gap: 1.9, shake: 0.012, upper: true },
  blocky: { gap: 2.4, shake: 0.008, upper: true, pen: 0.15 },
  bouncy: { gap: 1.3, shake: 0.012, tumble: 0.2, sizes: 0.18 },
  narrow: { lean: 0.05, gap: 1.2, shake: 0.012, wide: 0.62 },
  wide: { gap: 1.6, shake: 0.012, wide: 1.5 },
  tight: { gap: 0.55, shake: 0.012 },
  mixed: { gap: 1.7, shake: 0.015, mixed: true },
  shaky: { lean: 0.04, gap: 1.6, shake: 0.045, tumble: 0.1 },
};

// The same numbers on every run
export function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, range: (lo, hi) => lo + next() * (hi - lo), pick: (list) => list[Math.floor(next() * list.length)] };
}

function curve(p) {
  const out = [];
  for (let i = 0; i < p.length - 1; i++) {
    const [a, b, c, d] = [p[Math.max(0, i - 1)], p[i], p[i + 1], p[Math.min(p.length - 1, i + 2)]];
    for (let k = 0; k < 6; k++) {
      const t = k / 6;
      const at = (m) => 0.5 * (2 * b[m] + (c[m] - a[m]) * t + (2 * a[m] - 5 * b[m] + 4 * c[m] - d[m]) * t * t + (3 * b[m] - a[m] - 3 * c[m] + d[m]) * t ** 3);
      out.push([at(0), at(1)]);
    }
  }
  return [...out, p[p.length - 1]];
}

function linesOf(ch) {
  return FONT[ch].split(';').map((s) => {
    const n = s.match(/-?\d*\.?\d+/g).map(Number);
    if (s.startsWith('. ')) return [[Number(s.split(' ')[1]), Number(s.split(' ')[2])]];
    if (s[0] === 'o') return Array.from({ length: 25 }, (_, i) => [n[0] + n[2] * Math.cos(i / 12 * Math.PI), n[1] + n[3] * Math.sin(i / 12 * Math.PI)]);
    const p = Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]]);
    return s[0] === '~' ? curve(p) : p;
  });
}

let nextId = 1;
export function stroke(pts, { color = '#18181b', width = 4, artist = 'a', step = 5 } = {}) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 1; k <= n; k++) out.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n]);
  }
  const id = nextId++;
  return { id, seq: id, artist, brush: 'pen', color, opacity: 1, width, seed: 1, ox: 0, oy: 0, q: 0.125, _pts: out.map(([x, y]) => ({ x, y, p: 0.6 })) };
}

// o: a hand and any of size, turn, arc, tall, mirror, down (letters below each other), pieces (lines cut in parts),
// backwards (last letter first), barsLast, twice, people, colors. "\n" starts a new row.
export function write(R, text, o = {}) {
  const size = o.size || R.range(24, 90);
  const u = size / 6;
  const letters = [];
  let x = 0, row = 0, wide = 0;
  [...text].forEach((c, i) => {
    if (c === '\n') { row++; x = 0; return; }
    if (c === ' ') { x += 3.2 * u; return; }
    const ch = o.upper || (o.mixed && i % 2 === 0) ? c.toUpperCase() : c;
    const lines = linesOf(ch);
    const all = lines.flat();
    const left = Math.min(...all.map((p) => p[0]));
    const k = 1 + (o.sizes ? R.range(-o.sizes, o.sizes) : 0);
    const w = (Math.max(...all.map((p) => p[0])) - left) * u * k * (o.wide || 1);
    const a = o.tumble ? R.range(-o.tumble, o.tumble) : 0;
    const shake = () => R.range(-1, 1) * (o.shake ?? 0.012) * size;
    const x0 = x;
    letters.push(lines.map((line) => line.map(([gx, gy]) => {
      const px = (gx - left) * u * k * (o.wide || 1) - w / 2 + (6 - gy) * u * (o.lean || 0) + shake();
      const py = (gy - 3) * u * k + (1 - k) * size / 2 + shake();
      const at = o.down ? [0, letters.length * size * 1.25] : [x0 + w / 2, row * size * 1.75];
      return [px * Math.cos(a) - py * Math.sin(a) + at[0], px * Math.sin(a) + py * Math.cos(a) + at[1] + size / 2];
    })));
    x += w + (o.gap ?? 1.5) * u;
    wide = Math.max(wide, x);
  });
  const place = ([px, py]) => {
    if (o.arc) { const r = wide * 0.75, t = (px - wide / 2) / r, far = r + size - py; px = wide / 2 + Math.sin(t) * far; py = r - Math.cos(t) * far + size; }
    if (o.mirror) px = wide - px;
    py *= o.tall || 1;
    const c = Math.cos(o.turn || 0), s = Math.sin(o.turn || 0);
    return [(px - wide / 2) * c - py * s, (px - wide / 2) * s + py * c];
  };
  let lines = letters.flatMap((l, i) => l.map((pts, k) => ({ i, k, pts: pts.map(place) })));
  if (o.backwards) lines.sort((a, b) => b.i - a.i || a.k - b.k);
  if (o.barsLast) lines = [...lines.filter((l) => l.k === 0), ...lines.filter((l) => l.k > 0)];
  if (o.twice) lines = lines.flatMap((l) => [l, { ...l, pts: l.pts.map(([px, py]) => [px + R.range(-1, 1) * size * 0.02, py + R.range(-1, 1) * size * 0.02]) }]);
  const width = Math.max(1.5, size * (o.pen || R.range(0.06, 0.12)));
  const color = R.pick(['#111111', '#d00000', '#0057d9', '#7b2cbf', '#1b7f4b']);
  return lines.flatMap(({ i, pts }) => {
    const s = stroke(pts, { color: o.colors ? o.colors[i % o.colors.length] : color, width, artist: `p${i % (o.people || 1)}` });
    if (!o.pieces || s._pts.length < 2) return [s];
    const n = s._pts.length - 1;
    const parts = [];
    for (let k = 0; k < o.pieces; k++) {
      const part = s._pts.slice(Math.floor(n * k / o.pieces), Math.floor(n * (k + 1) / o.pieces) + 1);
      if (part.length > 1) { const id = nextId++; parts.push({ ...s, id, seq: id, _pts: part }); }
    }
    return parts;
  });
}
