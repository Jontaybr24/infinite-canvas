import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePoints } from '../public/shared/codec.js';
import { leanMark } from '../public/shared/lean.js';

const mark = (points, more = {}) => ({
  brush: 'pen', width: 6, opacity: 0.873, q: 0.125, ox: points[0].x, oy: points[0].y, points, ...more,
});
// Points on the grid of q, as every saved mark has them
const wave = (n, q, at = 0) => Array.from({ length: n }, (_, i) => ({
  x: at + Math.round(i * 11.3) * q, y: at + Math.round(Math.sin(i / 14) * 480) * q, p: 0.4 + 0.3 * Math.sin(i / 30),
}));

test('a mark keeps its exact shape at every zoom and moves by less than a tenth of a pixel as a whole', () => {
  for (const zoom of [-11, -3.3, 0, 0.71, 12]) {
    const px = 2 ** -zoom;
    const q = px / 8;
    const points = wave(200, q, 1234.567 * px);
    const m = leanMark(mark(points, { q, width: 5.3 * px }));
    const read = decodePoints(m.pts, m.ox, m.oy, m.q);
    assert.equal(read.length, 200);
    assert.ok(Math.hypot(m.ox - points[0].x, m.oy - points[0].y) < px / 10, `zoom ${zoom}`);
    read.forEach((o, i) => {
      assert.ok(Math.abs((o.x - m.ox) - (points[i].x - points[0].x)) < q * 1e-6 && Math.abs((o.y - m.oy) - (points[i].y - points[0].y)) < q * 1e-6);
      assert.ok(Math.abs(o.p - points[i].p) <= 1.01 / 255);
    });
    assert.ok(Math.abs(m.width / (5.3 * px) - 1) < 0.006);
    const again = leanMark({ ...m, points: read });
    for (const key of ['pts', 'ox', 'oy', 'q', 'width', 'opacity']) assert.deepEqual(again[key], m[key], key);
  }
});

test('dots, short lines and the far edge of the world', () => {
  assert.equal(leanMark(mark([{ x: 3.21, y: 4.9, p: 1 }])).points.length, 1);
  const q = 2 ** -12 / 8;
  const far = 2 ** 30 - 5;
  const m = leanMark(mark([{ x: far, y: -far, p: 0.5 }, { x: far + 0.01, y: -far, p: 0.5 }], { q, width: 0.001 }));
  assert.ok(Math.abs(m.points[1].x - far - 0.01) <= 2 * q);
});

test('the widest brush does not get wider than allowed, and the mouse keeps its half pressure', () => {
  const m = leanMark(mark([{ x: 0, y: 0, p: 128 / 255 }], { width: 400 }));
  assert.ok(m.width <= 400 && m.width > 395);
  assert.equal(m.points[0].p, 128 / 255);
});
