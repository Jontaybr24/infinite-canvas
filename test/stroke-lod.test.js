// Zoomed-out strokes must keep their shape, and must never replace the full stroke when zooming in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePoints, encodePoints } from '../public/shared/codec.js';
import { createStrokeStore } from '../public/js/stroke-store.js';
import { LOD_MAX_SCREEN_PX, reducePointBytes } from '../src/stroke-lod.js';

const Q = 0.125;

function letterShapes() {
  const seg = (a, b, n) => Array.from({ length: n }, (_, i) => ({
    x: a[0] + ((b[0] - a[0]) * i) / n, y: a[1] + ((b[1] - a[1]) * i) / n, p: 0.5,
  }));
  const path = (...pts) => pts.slice(1).flatMap((p, i) => seg(pts[i], p, 14))
    .concat({ x: pts.at(-1)[0], y: pts.at(-1)[1], p: 0.5 });
  return {
    O: Array.from({ length: 61 }, (_, i) => ({
      x: 40 + 40 * Math.cos((i / 60) * 2 * Math.PI), y: 40 + 40 * Math.sin((i / 60) * 2 * Math.PI), p: 0.5,
    })),
    L: path([0, 0], [0, 80], [50, 80]),
    W: path([0, 0], [20, 80], [40, 20], [60, 80], [80, 0]),
    S: Array.from({ length: 81 }, (_, i) => ({
      x: 40 + 30 * Math.sin((i / 80) * 2 * Math.PI), y: i, p: 0.5,
    })),
  };
}

// Samples the same midpoint curve the painter draws.
function paintedCurve(pts) {
  const out = [];
  let ax = pts[0].x, ay = pts[0].y;
  for (let i = 1; i < pts.length - 1; i++) {
    const c = pts[i], n = pts[i + 1];
    const last = i === pts.length - 2;
    const bx = last ? n.x : (c.x + n.x) / 2, by = last ? n.y : (c.y + n.y) / 2;
    for (let k = 0; k <= 8; k++) {
      const t = k / 8, u = 1 - t;
      out.push([u * u * ax + 2 * u * t * c.x + t * t * bx, u * u * ay + 2 * u * t * c.y + t * t * by]);
    }
    ax = bx; ay = by;
  }
  return out;
}

function worstGap(from, to) {
  let worst = 0;
  for (const [x, y] of from) {
    let best = Infinity;
    for (let i = 1; i < to.length; i++) {
      const [ax, ay] = to[i - 1], [bx, by] = to[i];
      const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
      const t = l > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
      best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

test('a reduced stroke stays within a pixel of the real one at the largest size it is used', () => {
  for (const [name, pts] of Object.entries(letterShapes())) {
    const full = encodePoints(pts, 0, 0, Q);
    const small = reducePointBytes(full);
    assert.ok(small && small.length < full.length * 0.6, `${name} gets shorter`);
    const pxPerUnit = LOD_MAX_SCREEN_PX / 80;
    const a = paintedCurve(decodePoints(full, 0, 0, Q));
    const b = paintedCurve(decodePoints(small, 0, 0, Q));
    const gap = Math.max(worstGap(a, b), worstGap(b, a)) * pxPerUnit;
    assert.ok(gap < 0.75, `${name} is off by ${gap.toFixed(2)} px`);
  }
});

test('short, broken or empty point lists are left alone', () => {
  assert.equal(reducePointBytes(null), null);
  assert.equal(reducePointBytes(new Uint8Array(0)), null);
  assert.equal(reducePointBytes(encodePoints([{ x: 0, y: 0 }, { x: 9, y: 9 }], 0, 0, Q)), null);
  assert.equal(reducePointBytes(new Uint8Array(40).fill(0xff)), null);
});

test('the stroke store swaps a reduced stroke for the full one, and never back', () => {
  const pts = letterShapes().O;
  const full = encodePoints(pts, 0, 0, Q);
  const small = reducePointBytes(full);
  const raw = { id: 7, brush: 'pen', color: '#111111', opacity: 1, width: 2, seed: 1, ox: 0, oy: 0, q: Q };
  const store = createStrokeStore();
  const rec = store.retain({ ...raw, ptsBytes: small });
  const reducedCount = rec._ptCount;
  store.retain({ ...raw, ptsBytes: full });
  assert.equal(store.get(7), rec, 'tiles keep pointing at the same record');
  assert.equal(rec._ptCount, pts.length);
  assert.ok(reducedCount < pts.length);
  assert.equal(store.getStats().approxBytes, rec._bytes);
  store.retain({ ...raw, ptsBytes: small });
  assert.equal(rec._ptCount, pts.length, 'a zoomed-out tile must not take detail away again');
});
