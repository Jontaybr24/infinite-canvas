import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePoints } from '../public/shared/codec.js';
import { flattenSmoothPath } from '../public/shared/brushes/rng.js';
import { isLean, leanMark } from '../public/shared/lean.js';

const mark = (points, more = {}) => ({
  brush: 'pen', width: 6, opacity: 0.873, q: 0.125, ox: points[0].x, oy: points[0].y, points, ...more,
});
const wave = (n, size = 1, at = 0) => Array.from({ length: n }, (_, i) => ({
  x: at + i * 1.37 * size, y: at + Math.sin(i / 14) * 60 * size, p: 0.4 + 0.3 * Math.sin(i / 30),
}));

// The farthest any spot of curve `a` is from curve `b`
function farthest(a, b) {
  const line = flattenSmoothPath(b);
  let worst = 0;
  for (const s of flattenSmoothPath(a)) {
    let best = Infinity;
    for (let i = 1; i < line.length; i++) {
      const dx = line[i].x - line[i - 1].x;
      const dy = line[i].y - line[i - 1].y;
      const len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, ((s.x - line[i - 1].x) * dx + (s.y - line[i - 1].y) * dy) / len)) : 0;
      best = Math.min(best, Math.hypot(s.x - line[i - 1].x - t * dx, s.y - line[i - 1].y - t * dy));
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

test('a lean mark stays as it is when it is made lean again', () => {
  for (const zoom of [-11, -3.3, 0, 0.71, 12]) {
    const size = 2 ** -zoom;
    const m = leanMark(mark(wave(200, size, 1234.567 * size), { q: size / 8, width: 5.3 * size }));
    assert.ok(isLean(m));
    const read = decodePoints(m.pts, m.ox, m.oy, m.q);
    assert.ok(isLean({ ...m, points: read }));
    assert.equal(read.length, 200);
    assert.deepEqual(leanMark({ ...m, points: read }).pts, m.pts);
    assert.ok(farthest(read, wave(200, size, 1234.567 * size)) <= 0.3 * size, `zoom ${zoom}`);
  }
});

test('dots, short lines and the far edge of the world', () => {
  assert.equal(leanMark(mark([{ x: 3.21, y: 4.9, p: 1 }])).points.length, 1);
  assert.equal(leanMark(mark([{ x: 3.21, y: 4.9, p: 0 }, { x: 3.3, y: 4.9, p: 0.1 }])).points.length, 2);
  const q = 2 ** -12 / 8;
  const far = 2 ** 30 - 5;
  const m = leanMark(mark([{ x: far, y: -far, p: 0.5 }, { x: far + 0.01, y: -far, p: 0.5 }], { q, width: 0.001 }));
  assert.ok(Math.abs(m.points[1].x - far - 0.01) <= 3 * q);
});

test('the widest brush does not get wider than allowed, and the mouse keeps its half pressure', () => {
  const m = leanMark(mark([{ x: 0, y: 0, p: 128 / 255 }], { width: 400 }));
  assert.ok(m.width <= 400 && m.width > 395);
  assert.equal(m.points[0].p, 128 / 255);
});
