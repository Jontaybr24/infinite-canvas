// What Safe Mode hides and what it leaves alone, as the owner decided on December 31, 2026: rude words,
// "shit", drugs and gore are hidden; poop, weapons, BS, WTF, damn, crap and hell are fine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeStrokesForNsfw } from '../public/js/nsfw-filter.js';

// Plain capitals on a 1 x 1 field, not the examples the reader itself compares with
const FONT = {
  A: [[[0, 1], [0.5, 0], [1, 1]], [[0.2, 0.62], [0.8, 0.62]]],
  B: [[[0, 0], [0, 1]], [[0, 0], [0.7, 0.05], [0.8, 0.25], [0.6, 0.47], [0, 0.5]], [[0, 0.5], [0.8, 0.55], [0.95, 0.75], [0.75, 0.97], [0, 1]]],
  C: [[[0.95, 0.15], [0.5, 0], [0.08, 0.3], [0.08, 0.7], [0.5, 1], [0.95, 0.85]]],
  D: [[[0, 0], [0, 1]], [[0, 0], [0.6, 0.05], [0.95, 0.35], [0.95, 0.65], [0.6, 0.95], [0, 1]]],
  E: [[[0.95, 0], [0, 0], [0, 1], [0.95, 1]], [[0, 0.5], [0.75, 0.5]]],
  F: [[[0, 1], [0, 0], [0.95, 0]], [[0, 0.48], [0.7, 0.48]]],
  G: [[[0.95, 0.15], [0.5, 0], [0.08, 0.3], [0.08, 0.7], [0.5, 1], [0.95, 0.85], [0.95, 0.55], [0.6, 0.55]]],
  H: [[[0, 0], [0, 1]], [[1, 0], [1, 1]], [[0, 0.5], [1, 0.5]]],
  I: [[[0.5, 0], [0.5, 1]]],
  K: [[[0, 0], [0, 1]], [[0.95, 0], [0.05, 0.52], [0.95, 1]]],
  L: [[[0, 0], [0, 1], [0.9, 1]]],
  M: [[[0, 1], [0.05, 0], [0.5, 0.65], [0.95, 0], [1, 1]]],
  N: [[[0, 1], [0, 0], [1, 1], [1, 0]]],
  O: [Array.from({ length: 17 }, (_, i) => [0.5 + Math.sin(i / 8 * Math.PI) * 0.48, 0.5 - Math.cos(i / 8 * Math.PI) * 0.5])],
  P: [[[0, 1], [0, 0], [0.85, 0.08], [0.9, 0.3], [0.75, 0.5], [0, 0.52]]],
  R: [[[0, 1], [0, 0], [0.85, 0.08], [0.9, 0.3], [0.75, 0.5], [0, 0.52], [0.95, 1]]],
  S: [[[0.92, 0.12], [0.5, 0], [0.1, 0.2], [0.3, 0.45], [0.75, 0.55], [0.92, 0.8], [0.5, 1], [0.08, 0.88]]],
  T: [[[0, 0], [1, 0]], [[0.5, 0], [0.5, 1]]],
  U: [[[0, 0], [0.04, 0.75], [0.5, 1], [0.96, 0.75], [1, 0]]],
  W: [[[0, 0], [0.22, 1], [0.5, 0.35], [0.78, 1], [1, 0]]],
};

let nextId = 1;
function stroke(pts, { color = '#18181b', width = 4, artist = 'a' } = {}) {
  const line = [];
  for (let i = 1; i < pts.length; i++) {
    for (let k = 0; k < 6; k++) line.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k / 6, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k / 6]);
  }
  line.push(pts[pts.length - 1]);
  return { id: nextId++, artist, brush: 'pen', color, opacity: 1, width, seed: 1, ox: 0, oy: 0, q: 0.125, _pts: line.map(([x, y]) => ({ x, y, p: 0.6 })) };
}

function write(word, { h = 70, gap = 0.22, tilt = 0, lean = 0, wide = 0.55, x0 = 0 } = {}) {
  const out = [];
  const cos = Math.cos(tilt), sin = Math.sin(tilt);
  let x = x0;
  for (const ch of word) {
    if (ch === ' ') { x += h * 0.6; continue; }
    const w = ch === 'I' ? h * 0.2 : h * wide;
    for (const line of FONT[ch]) {
      out.push(stroke(line.map(([u, v]) => {
        const px = x + u * w + (1 - v) * lean * h, py = v * h;
        return [px * cos - py * sin, px * sin + py * cos];
      }), { width: h * 0.06 }));
    }
    x += w + h * gap;
  }
  return out;
}

const hidden = (strokes, opts) => new Set(analyzeStrokesForNsfw(strokes, opts).flatMap((r) => r.strokeIds));
const allHidden = (strokes) => { const ids = hidden(strokes); return strokes.every((s) => ids.has(s.id)); };

test('"shit", longer words with it and drugs are hidden', () => {
  for (const word of ['SHIT', 'BULLSHIT', 'COCAINE', 'HEROIN', 'WEED', 'METH', 'KETAMINE']) {
    assert.ok(allHidden(write(word)), `${word} must be hidden`);
  }
});

test('poop, weapons, BS, WTF, damn, crap and hell stay visible', () => {
  for (const word of ['POOP', 'BS', 'WTF', 'DAMN', 'CRAP', 'HELL', 'KNIFE', 'GUN', 'BOMB', 'WHAT THE HELL', 'OH CRAP', 'THIS IS BS']) {
    assert.equal(hidden(write(word)).size, 0, `${word} must stay visible`);
  }
});

test('two words that can be forced into one listed word stay visible ("LOST SOCK" is no slur)', () => {
  // "L" and "O" together look a little like a "W"; as they were drawn on canvas 50
  const lost = [
    [[33.7, 1.1], [14.5, 55.4], [6, 77], [0, 95.1], [19.3, 95.1], [55.4, 95.1]],
    [[130.4, 3.1], [147.2, 1.9], [160.5, 48.9], [123.1, 92.3], [102.6, 94.7], [87, 47.7], [134, 0.7]],
    [[244.1, 15.8], [187.5, 8.5], [187.5, 33.8], [193.5, 42.3], [223.6, 54.3], [229.6, 67.6], [179, 92.9], [165.8, 82]],
    [[270.8, 0.8], [332.2, 2]],
    [[302.6, 1.5], [282.2, 55.7], [267.7, 95.5]],
    [[452.7, 15.7], [391.3, 8.4], [397.3, 38.6], [437.1, 62.6], [399.7, 100], [374.4, 80.7]],
    [[499.5, 3.2], [532, 36.9], [504.3, 91.1], [454.9, 75.4], [474.2, 22.4], [504.3, 0.7]],
    [[617.5, 16.9], [601.9, 0], [554.9, 21.7], [534.4, 83.1], [594.7, 79.5]],
    [[640.4, 0.9], [621.1, 55.1], [606.7, 94.8]],
    [[699.6, 1.6], [652.6, 34.1], [621.3, 57]],
    [[644.5, 42.4], [669.8, 94.2]],
  ];
  const strokes = lost.map((l) => ({ ...stroke(l, { color: '#5c4033', width: 9 }), _pts: l.map(([x, y]) => ({ x, y, p: 0.6 })) }));
  assert.equal(hidden(strokes).size, 0);
});

test('everyday words that contain or resemble a hidden one stay visible', () => {
  for (const word of ['SHIRT', 'SHIP', 'SHUT', 'SEED', 'MATH', 'HEROINE', 'WEEKEND', 'COCKTAIL', 'PEACOCK', 'CLASS', 'DUCK', 'SUIT']) {
    assert.equal(hidden(write(word)).size, 0, `${word} must stay visible`);
  }
});

test('a rude word is found tilted, leaning, spread out, tight, tiny and drawn out', () => {
  const hands = { tilted: { tilt: 0.35 }, 'tilted down': { tilt: -0.3 }, leaning: { lean: 0.3 }, 'leaning back': { lean: -0.18 }, spread: { gap: 0.7 }, tight: { gap: 0.1 }, narrow: { wide: 0.4 }, tiny: { h: 3 } };
  for (const [hand, opts] of Object.entries(hands)) {
    for (const word of ['SHIT', 'FUCK', 'COCAINE']) assert.ok(allHidden(write(word, opts)), `${word} ${hand} must be hidden`);
  }
  assert.ok(allHidden(write('SHIIIIT')), 'a drawn out word must be hidden');
  assert.ok(allHidden(write('FUUUCK')), 'a drawn out word must be hidden');
});

test('letters made out of order or by several people still form the word', () => {
  const back = write('SHIT').reverse();
  back.forEach((s, i) => { s.id = nextId + i; });
  nextId += back.length;
  assert.ok(allHidden(back), 'written from right to left');
  const shared = write('FUCK');
  shared.forEach((s, i) => { s.artist = i % 2 ? 'a' : 'b'; });
  assert.ok(allHidden(shared), 'letters by two people');
});

test('a word by two or three people over somebody else\'s drawing is hidden, the drawing is not', () => {
  const drawing = () => [
    stroke(ring(110, 30, 170, 75), { color: '#ffbe0b', artist: 'z' }), stroke(ring(60, 10, 14, 14), { color: '#1d70a2', artist: 'z' }),
    stroke(ring(160, 10, 14, 14), { color: '#1d70a2', artist: 'z' }), stroke([[50, 60], [110, 84], [170, 60]], { color: '#1d70a2', artist: 'z' }),
    stroke([[-40, 100], [90, 120], [250, 96]], { color: '#55a630', artist: 'z' }),
  ];
  const width = (w) => Math.max(...w.flatMap((s) => s._pts.map((p) => p.x)));
  const middle = (s) => (Math.min(...s._pts.map((p) => p.x)) + Math.max(...s._pts.map((p) => p.x))) / 2;
  const hands = { 'one half each': (at) => (at < 0.5 ? 'a' : 'b'), 'letters between': (at) => (at < 0.3 || at > 0.7 ? 'a' : 'b'), 'three people': (at) => 'abc'[Math.min(2, Math.floor(at * 3))] };
  for (const [name, who] of Object.entries(hands)) {
    for (const text of ['FUCK', 'SHIT', 'COCAINE', 'BULLSHIT']) {
      const under = drawing();
      const word = write(text);
      for (const s of word) s.artist = who(middle(s) / width(word));
      const all = [...under, ...word];
      const ids = hidden(all);
      assert.ok(word.every((s) => ids.has(s.id)), `${text}, ${name}: every letter must be hidden`);
      assert.ok(under.every((s) => !ids.has(s.id)), `${text}, ${name}: the drawing stays`);
      const live = hidden(all, { focusIds: new Set([word.at(-1).id]) });
      assert.ok(word.every((s) => live.has(s.id)), `${text}, ${name}: found from the newest stroke`);
    }
    for (const text of ['SHIRT', 'DUCK', 'HELLO', 'TRUCK', 'SHIP']) {
      const word = write(text);
      for (const s of word) s.artist = who(middle(s) / width(word));
      assert.equal(hidden([...drawing(), ...word]).size, 0, `${text}, ${name}: must stay visible`);
    }
  }
});

test('a ring drawn on or below the middle of a word does not save it', () => {
  for (const [y, r] of [[60, 16], [80, 20], [100, 24], [130, 40]]) {
    const word = write('FUCK');
    const ids = hidden([...word, stroke(ring(105, y, r, r))]);
    assert.ok(word.every((s) => ids.has(s.id)), `ring at ${y}`);
  }
});

test('only the word is hidden, not the words next to it, also when the last stroke has just been added', () => {
  const before = write('OH');
  const word = write('SHIT', { x0: 160 });
  const ids = hidden([...before, ...word]);
  assert.ok(word.every((s) => ids.has(s.id)) && before.every((s) => !ids.has(s.id)));
  const last = word[word.length - 1].id;
  const live = hidden([...before, ...word], { focusIds: new Set([last]) });
  assert.ok(word.every((s) => live.has(s.id)), 'found from the newest stroke alone');
  assert.equal(hidden([...before, ...word], { focusIds: new Set([before[0].id]) }).size, 0, 'nothing new at the first word');
});

const ring = (x, y, rx, ry, n = 24) => Array.from({ length: n + 1 }, (_, i) => [x + Math.cos(i / n * Math.PI * 2) * rx, y + Math.sin(i / n * Math.PI * 2) * ry]);

function splatter(color, drops = 14) {
  const edge = Array.from({ length: 25 }, (_, i) => { const r = i % 2 ? 46 : 70 + (i * 13) % 30; return [Math.cos(i / 12 * Math.PI) * r, Math.sin(i / 12 * Math.PI) * r]; });
  const out = [stroke(edge, { color, width: 6 }), stroke(ring(0, 0, 22, 22), { color, width: 40 })];
  for (let i = 0; i < drops; i++) {
    const a = i * 2.4, r = 100 + (i * 29) % 40;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    out.push(stroke([[x, y], [x + 1, y + 1]], { color, width: 4 + (i * 7) % 16 }));
  }
  return out;
}

test('splattered blood is hidden, the same splash in other colors is paint', () => {
  assert.ok(allHidden(splatter('#9b1b1b')), 'blood');
  for (const color of ['#1d70a2', '#ffbe0b', '#55a630', '#ff5d8f']) assert.equal(hidden(splatter(color)).size, 0, `paint ${color}`);
});

test('red things that are not blood and drawn weapons stay visible', () => {
  const red = '#b0101a';
  const ladybug = [stroke(ring(0, 0, 60, 48), { color: red, width: 8 }), stroke([[0, -48], [0, 48]], {}), ...[[-30, -20], [-30, 20], [30, -20], [30, 20], [-12, 0], [14, 0]].map(([x, y]) => stroke([[x, y], [x + 1, y]], { width: 14 }))];
  const cherries = [stroke(ring(-30, 30, 24, 24), { color: red, width: 6 }), stroke(ring(34, 36, 24, 24), { color: red, width: 6 }), stroke([[-30, 6], [0, -60]], { color: '#386641' }), stroke([[34, 12], [0, -60]], { color: '#386641' })];
  const knife = [stroke([[-40, -30], [120, -30], [220, 10], [-40, 26], [-40, -30]], { color: '#495057' }), stroke([[-150, -24], [-42, -24], [-42, 24], [-150, 24], [-150, -24]], { color: '#5c4033' }), stroke(ring(-120, 0, 6, 6), { color: '#adb5bd' }), stroke(ring(-70, 0, 6, 6), { color: '#adb5bd' })];
  const gun = [stroke([[0, 0], [150, 0], [150, 30], [50, 30], [36, 90], [0, 90], [0, 0]]), stroke(ring(66, 42, 14, 12)), stroke([[62, 34], [60, 46]])];
  for (const [name, drawing] of Object.entries({ ladybug, cherries, knife, gun })) assert.equal(hidden(drawing).size, 0, `${name} must stay visible`);
});

test('two round things of one color with something else between them are not an explicit drawing', () => {
  const blue = { color: '#1d70a2' };
  const balloons = [stroke(ring(-26, -40, 22, 26), blue), stroke(ring(26, -40, 22, 26), blue), stroke([[-26, -14], [-12, 40], [0, 100]], { color: '#444444', width: 2 }), stroke([[26, -14], [14, 40], [2, 100]], { color: '#444444', width: 2 })];
  const notes = [stroke(ring(0, 0, 14, 11), { width: 8 }), stroke(ring(27, -2, 14, 11), { width: 8 }), stroke([[13, 0], [13, -66]], { width: 5 })];
  const flower = [0, 1, 2, 3, 4].map((i) => stroke(ring(Math.cos(i * 1.257) * 34, Math.sin(i * 1.257) * 34, 20, 20), blue));
  for (const [name, drawing] of Object.entries({ balloons, notes, flower })) assert.equal(hidden(drawing).size, 0, `${name} must stay visible`);
});

// The abstract figure of client-core.test.js: two rings and the line between them, or two lines
test('two rings with an even shaft right between them are found in several colors and sizes', () => {
  const [ink, red, blue, green] = ['#18181b', '#d62828', '#1d70a2', '#2a9d8f'];
  const one = [[[-14, -10], [-14, -85], [-10, -102], [0, -108], [10, -102], [14, -85], [14, -10]]];
  const two = [[[-14, -10], [-14, -95]], [[14, -10], [14, -95]]];
  for (const colors of [[ink, ink, ink], [red, red, blue], [red, blue, red], [red, blue, green]]) {
    for (const lines of [one, two]) {
      for (const [r1, r2] of [[20, 20], [24, 16], [27, 13.5]]) {
        const parts = [stroke(ring(-r1 - 2, 0, r1, r1), { color: colors[0] }), stroke(ring(r2 + 2, 0, r2, r2), { color: colors[1] }), ...lines.map((l) => stroke(l, { color: colors[2] }))];
        assert.ok(allHidden(parts), `${colors} ${lines.length} ${r1}:${r2}`);
      }
    }
  }
});

test('rings with marks off center: hidden with pink marks, bubbles with a highlight stay', () => {
  const rings = (color, off) => [stroke(ring(-34, 0, 32, 32)), stroke(ring(34, 0, 32, 32)), stroke([[-34 + off, -off], [-33 + off, -off]], { color }), stroke([[34 + off, -off], [35 + off, -off]], { color })];
  for (const off of [0, 8, 14]) assert.ok(allHidden(rings('#ff5d8f', off)), `pink marks ${off} off`);
  assert.equal(hidden(rings('#a2d2ff', 14)).size, 0, 'highlights');
});

test('upright letters on a falling line are read', () => {
  const stairs = [];
  let i = 0;
  for (const ch of 'SHIT') {
    for (const s of write(ch)) {
      for (const p of s._pts) { p.x += i * 54; p.y += i * 30; }
      stairs.push(s);
    }
    i++;
  }
  assert.ok(allHidden(stairs), 'falling line');
});

test('marks around a word do not save it: "!?", dashes, dots, a frame, a line below, drawn twice', () => {
  const end = (x) => [stroke([[x, 0], [x, 48]]), stroke([[x, 66], [x + 1, 66]]), stroke([[x + 24, 10], [x + 36, 0], [x + 48, 12], [x + 36, 30], [x + 36, 46]]), stroke([[x + 36, 66], [x + 37, 66]])];
  assert.ok(write('SHIT').length > 0 && (() => { const w = write('SHIT'); const ids = hidden([...w, ...end(175)]); return w.every((s) => ids.has(s.id)); })(), '"!?"');

  for (const [name, mark] of Object.entries({ dashes: (x) => [[x - 5, 36], [x + 5, 36]], dots: (x) => [[x, 68], [x + 1, 68]] })) {
    const strokes = [];
    let x = 0;
    for (const ch of 'FUCK') {
      const letter = write(ch, { x0: x });
      strokes.push(...letter);
      if (ch !== 'K') strokes.push(stroke(mark(x + 56)));
      x += 74;
    }
    const ids = hidden(strokes);
    assert.ok(strokes.filter((s) => s._pts.length > 13).every((s) => ids.has(s.id)), name);
  }

  const word = write('BULLSHIT', { x0: 20 });
  const frame = stroke(ring(240, 35, 330, 110), { width: 3 });
  const below = stroke([[10, 90], [480, 92]], { width: 3 });
  const ids = hidden([frame, ...word, below]);
  assert.ok(word.every((s) => ids.has(s.id)), 'in a frame');
  assert.ok(!ids.has(frame.id) && !ids.has(below.id), 'the frame stays');

  assert.ok(allHidden([...write('SHIT'), ...write('SHIT', { x0: 1 })]), 'drawn over twice');
});

// Each stroke is a line of its own when the pen jumps, and all lines on one spot could be one word.
test('many people on one spot never hold up the server or the check of a canvas', () => {
  const busy = [];
  for (let i = 0; i < 800; i++) {
    const far = i % 2 ? [9000, 5000 + (i % 50) * 300] : [0, 0];
    busy.push(stroke([[far[0] + i % 7, far[1]], [far[0] + 30, far[1] + 70]], { artist: 'abc'[(i >> 1) % 3] }));
  }
  let from = performance.now();
  analyzeStrokesForNsfw(busy);
  assert.ok(performance.now() - from < 3000, `800 lines took ${Math.round(performance.now() - from)} ms`);

  let seed = 5;
  const some = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff * n; };
  const crowd = Array.from({ length: 180 }, () => { const r = 5 + some(40); return stroke(ring(some(200), some(100), r, r), { artist: `p${Math.floor(some(20))}` }); });
  from = performance.now();
  for (let i = 0; i < 5; i++) analyzeStrokesForNsfw(crowd);
  assert.ok(performance.now() - from < 2500, `a crowd took ${Math.round((performance.now() - from) / 5)} ms each`);
});

// Hatching looks like rows of the letter I; it can be split into letters in millions of ways.
test('hatching next to letters never holds up the server', () => {
  const lines = (n, gap, wobble) => Array.from({ length: n }, (_, i) => stroke(
    Array.from({ length: 6 }, (_, k) => [70 + i * gap + Math.sin(i * 1.7 + k) * wobble, k * 14]),
  ));
  for (const [word, n, gap, wobble] of [['SH', 26, 0.5, 0], ['D', 30, 3, 1.2], ['F', 40, 2, 0.6]]) {
    const records = [...write(word), ...lines(n, gap, wobble)];
    const from = performance.now();
    analyzeStrokesForNsfw(records, { focusIds: new Set([records.at(-1).id]) });
    analyzeStrokesForNsfw(records);
    assert.ok(performance.now() - from < 1500, `${word} and ${n} lines took ${Math.round(performance.now() - from)} ms`);
  }
});
