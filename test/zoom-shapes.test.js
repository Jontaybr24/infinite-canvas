// A shape for every whole number of Z: the person zooms through them, one after the other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFaceShapes, paintFaceShapes, shapesAt } from '../public/js/zoom-shapes.js';
import { SHAPES } from '../public/shared/space-layout.js';

const at = (z, n) => shapesAt(z).find((s) => s.n === n);

test('at a whole Z its shape is as big as the volume, and every step of zoom brings the next one', () => {
  for (const z of [-7, 0, 5, 31]) {
    assert.equal(at(z, z).size, 1);
    assert.equal(at(z, z).strength, 1);
    assert.equal(at(z + 1, z).size, 2);
    assert.equal(at(z + 1, z + 1).size, 1);
    assert.equal(at(z + 2, z), undefined, 'passed');
    assert.ok(at(z, z + 2), 'the next ones are in sight');
  }
});

test('shapes come and go softly', () => {
  for (let z = 3; z < 5; z += 0.01) {
    for (let n = 0; n < 10; n++) {
      const [a, b] = [at(z, n), at(z + 0.01, n)].map((s) => (s ? s.strength : 0));
      assert.ok(Math.abs(a - b) < 0.04, `${n} at ${z}`);
    }
  }
});

test('on a face the front of a shape has its true size on the canvas', () => {
  const xs = [];
  const ctx = new Proxy({}, { get: (_, key) => (key === 'lineTo' ? (x) => xs.push(x) : () => {}), set: () => true });
  for (const name of SHAPES) paintFaceShapes(ctx, { name, face: 0, z: 2.5, vw: 1000, vh: 800, dark: false });
  xs.length = 0;
  paintFaceShapes(ctx, { name: 'cube', face: 3, z: 2, vw: 1000, vh: 800, dark: false });
  assert.ok(xs.every(Number.isFinite));
  for (const half of [400, 200, 100]) assert.ok(xs.some((x) => Math.abs(x - 500 - half) < 1e-6), `${half} px`);
});

test('the choice for the faces is remembered', () => {
  const kept = new Map();
  const parts = { renderer: { scheduleDraw() {} }, storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) } };
  const first = createFaceShapes(parts);
  assert.equal(first.on, false);
  assert.equal(first.toggle(), true);
  assert.equal(createFaceShapes(parts).on, true);
});
