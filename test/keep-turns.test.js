// A saved line is the line that was drawn: thinning out points must not round its corners.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fitPointsToByteBudget } from '../public/js/input.js';
import { packStroke } from '../public/js/space-brush.js';
import { decodePoints, decodeSteps, fromBase64, simplifyPoints } from '../public/shared/codec.js';

const mid = (a, b, t = 0.5) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: (a.z || 0) + ((b.z || 0) - (a.z || 0)) * t });
// The curve of rng.js through points
function curve(pts) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = i === 1 ? pts[0] : mid(pts[i - 1], pts[i]), b = i === pts.length - 2 ? pts[i + 1] : mid(pts[i], pts[i + 1]);
    for (let k = 1; k <= 16; k++) out.push(mid(mid(a, pts[i], k / 16), mid(pts[i], b, k / 16), k / 16));
  }
  return out;
}
function apart(a, b) {
  const gap = (p, line) => Math.min(...line.slice(1).map((q, i) => {
    const o = line[i], u = [q.x - o.x, q.y - o.y, (q.z || 0) - (o.z || 0)], v = [p.x - o.x, p.y - o.y, (p.z || 0) - (o.z || 0)];
    const t = Math.max(0, Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (u[0] ** 2 + u[1] ** 2 + u[2] ** 2 || 1)));
    return Math.hypot(v[0] - u[0] * t, v[1] - u[1] * t, v[2] - u[2] * t);
  }));
  return Math.max(...a.map((p) => gap(p, b)), ...b.map((p) => gap(p, a)));
}
const walk = (corners, step) => {
  const out = [];
  for (let i = 1; i < corners.length; i++) {
    const n = Math.max(1, Math.round(Math.hypot(...corners[i].map((v, k) => v - corners[i - 1][k])) / step));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) { const [x, y, z = 0] = corners[i].map((v, j) => corners[i - 1][j] + (v - corners[i - 1][j]) * k / n); out.push({ x, y, z, p: 0.5 }); }
  }
  return out;
};
const SHAPES = {
  L: [[0, 0], [0, 200], [60, 200]], star: [[0, 0], [60, 180], [-80, 60], [90, 60], [-60, 180], [0, 0]], V: [[0, 0], [20, 200], [40, 0]], square: [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]],
};

test('a line on the canvas keeps its corners', () => {
  for (const [name, corners] of Object.entries(SHAPES)) {
    for (const zoom of [0.25, 1, 64]) {
      for (const step of [1, 4, 15]) {
        const drawn = walk(corners, step).map((p) => ({ x: p.x / zoom, y: p.y / zoom, p: p.p }));
        const q = 1 / (8 * zoom);
        const { simplified, bytes } = fitPointsToByteBudget(drawn, drawn[0].x, drawn[0].y, q, 0.3 / zoom);
        const off = apart(curve(decodePoints(bytes, drawn[0].x, drawn[0].y, q)), curve(drawn)) * zoom;
        assert.ok(off < 1.6, `${name}, zoom ${zoom}, step ${step}: ${off.toFixed(1)} px off`);
        assert.ok(simplified.length <= corners.length * 3, 'and has few points');
      }
    }
  }
});

test('so does a line of the 3D brush that turns into the depth', () => {
  const corners = [[0, 0, 0], [0, 200, 0], [60, 200, 150], [60, 20, 150]];
  for (const step of [2, 12]) {
    const drawn = walk(corners, step);
    const mark = packStroke({ zoom: 1, view: { r: [0, 0, 0, 1], d: 0 }, brush: 'pen', color: '#18181b', opacity: 1, width: 6, seed: 1, startedAt: 0 }, drawn, 'cube');
    const pts = decodePoints(fromBase64(mark.pts), mark.ox, mark.oy, mark.q);
    const deep = decodeSteps(fromBase64(mark.view.z), mark.q, pts.length);
    const off = apart(curve(pts.map((p, i) => ({ ...p, z: deep[i] }))), curve(drawn));
    assert.ok(off < 1.8, `step ${step}: ${off.toFixed(1)} off`);
  }
});

test('smooth lines get no more points than before', () => {
  const ring = Array.from({ length: 300 }, (_, i) => ({ x: 100 * Math.cos(i / 48), y: 100 * Math.sin(i / 48), p: 0.5 }));
  const { simplified } = fitPointsToByteBudget(ring, ring[0].x, ring[0].y, 0.125, 0.3);
  assert.equal(simplified.length, simplifyPoints(ring, 0.3).length);
});
