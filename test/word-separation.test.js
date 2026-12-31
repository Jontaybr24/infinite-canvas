import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeStrokesForNsfw } from '../public/js/nsfw-filter.js';

const FONT = {
  A: [[[0, 1], [0.5, 0], [1, 1]], [[0.2, 0.62], [0.8, 0.62]]],
  C: [[[0.95, 0.15], [0.5, 0], [0.08, 0.3], [0.08, 0.7], [0.5, 1], [0.95, 0.85]]],
  E: [[[0.95, 0], [0, 0], [0, 1], [0.95, 1]], [[0, 0.5], [0.75, 0.5]]],
  F: [[[0, 1], [0, 0], [0.95, 0]], [[0, 0.48], [0.7, 0.48]]],
  G: [[[0.95, 0.15], [0.5, 0], [0.08, 0.3], [0.08, 0.7], [0.5, 1], [0.95, 0.85], [0.95, 0.55], [0.6, 0.55]]],
  I: [[[0.5, 0], [0.5, 1]]],
  K: [[[0, 0], [0, 1]], [[0.95, 0], [0.05, 0.52], [0.95, 1]]],
  P: [[[0, 1], [0, 0], [0.85, 0.08], [0.9, 0.3], [0.75, 0.5], [0, 0.52]]],
  R: [[[0, 1], [0, 0], [0.85, 0.08], [0.9, 0.3], [0.75, 0.5], [0, 0.52], [0.95, 1]]],
  S: [[[0.92, 0.12], [0.5, 0], [0.1, 0.2], [0.3, 0.45], [0.75, 0.55], [0.92, 0.8], [0.5, 1], [0.08, 0.88]]],
  T: [[[0, 0], [1, 0]], [[0.5, 0], [0.5, 1]]],
  U: [[[0, 0], [0.04, 0.75], [0.5, 1], [0.96, 0.75], [1, 0]]],
};

function dense(pts) {
  const out = [];
  for (let i = 1; i < pts.length; i++) {
    for (let k = 0; k < 6; k++) {
      out.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k / 6, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k / 6]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function maker() {
  let id = 1;
  return (pts, artist, color = '#18181b', width = 4) => ({
    id: id++, artist, brush: 'pen', color, opacity: 1, width, seed: 1, ox: 0, oy: 0, q: 0.125,
    _pts: dense(pts).map(([x, y]) => ({ x, y, p: 0.6 })),
  });
}

function write(mk, word, artist, color, x0 = 0, y0 = 0, h = 70) {
  const out = [];
  let x = x0;
  for (const ch of word) {
    const w = ch === 'I' ? h * 0.2 : h * 0.55;
    for (const line of FONT[ch]) out.push(mk(line.map(([u, v]) => [x + u * w, y0 + v * h]), artist, color));
    x += w + h * 0.2;
  }
  return out;
}

// A house with a sun and grass, as tall as three rows of writing, right behind the word.
function house(mk, artist, color) {
  const ring = Array.from({ length: 17 }, (_, i) => [250 + Math.cos(i / 8 * Math.PI) * 30, -60 + Math.sin(i / 8 * Math.PI) * 30]);
  const grass = Array.from({ length: 9 }, (_, i) => [[i * 36 - 10, 170], [i * 36 - 2, 120], [i * 36 + 8, 168]]);
  return [
    [[-20, 160], [-20, -30], [300, -30], [300, 160], [-20, 160]],
    [[-40, -30], [140, -140], [320, -30]],
    [[90, 160], [90, 85], [150, 85], [150, 160]],
    ring,
    ...grass,
  ].map((p) => mk(p, artist, color));
}

const hiddenIds = (strokes, opts) => new Set(analyzeStrokesForNsfw(strokes, opts).flatMap((r) => r.strokeIds));

test('a rude word written over a drawing is hidden alone, whoever wrote it and in whatever color', () => {
  for (const [who, color] of [['b', '#dc2626'], ['b', '#18181b'], ['a', '#dc2626'], ['a', '#18181b']]) {
    const mk = maker();
    const drawing = house(mk, 'a', '#18181b');
    const word = write(mk, 'FUCKER', who, color);
    const hit = hiddenIds([...drawing, ...word]);
    const label = `${who === 'a' ? 'same' : 'other'} artist, ${color === '#18181b' ? 'same' : 'other'} color`;
    assert.ok(word.every((s) => hit.has(s.id)), `${label}: the whole word must be hidden`);
    assert.ok(drawing.every((s) => !hit.has(s.id)), `${label}: the drawing must stay visible`);
  }
});

test('harmless words with a rude part stay visible, also next to a drawing', () => {
  for (const word of ['TRUCK', 'GRASS', 'GRAPE', 'SPICE', 'TRICK', 'ASIA']) {
    const mk = maker();
    const strokes = [...house(mk, 'a', '#18181b'), ...write(mk, word, 'a', '#18181b')];
    assert.equal(hiddenIds(strokes).size, 0, `${word} must stay visible`);
  }
});

test('fir trees are not mistaken for rude shapes', () => {
  const mk = maker();
  const trees = [];
  for (const [x, s] of [[0, 1], [34, 0.7]]) {
    trees.push(mk([[x, 90], [x, 10]], 'a', '#292018', 6));
    for (let i = 0; i < 4; i++) {
      const y = 20 + i * 18;
      trees.push(mk([[x - (16 + i * 5) * s, y + 18 * s], [x, y], [x + (16 + i * 5) * s, y + 18 * s]], 'a', '#f43f5e', 9));
    }
  }
  assert.equal(hiddenIds(trees).size, 0);
});

test('focusIds limits the check to what the new stroke belongs to', () => {
  const mk = maker();
  const word = write(mk, 'FUCK', 'a', '#18181b');
  const far = mk([[5000, 5000], [5060, 5040]], 'a');
  assert.equal(hiddenIds([...word, far], { focusIds: new Set([far.id]) }).size, 0);
  assert.equal(hiddenIds([...word, far], { focusIds: new Set([word[2].id]) }).size, word.length);
});
