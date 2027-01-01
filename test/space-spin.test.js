// Turning a space on the canvas: it follows the hand, settles with a face in front, and remembers which one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { faceAt, facesSeen } from '../public/js/space-body.js';
import { createSpaceSpin } from '../public/js/space-spin.js';
import { SHAPES, frontFace, getShape } from '../public/shared/space-layout.js';
import { quatToMat } from '../public/shared/solids.js';
import { footOf, radiusAt } from '../public/shared/spaces.js';

const place = { cx: 0, cy: 0, r: 100 };
const space = (solid, id = 1) => ({ id, solid, z: 3 });
function setup() {
  const clock = { now: 1000 };
  const spin = createSpaceSpin({ redraw() {}, now: () => clock.now });
  return { clock, spin };
}
const biggest = (solid, pose) => facesSeen(solid, place, pose).sort((a, b) => b.facing - a.facing)[0];

test('a turned shape settles on the face that is most in front, and stays so', () => {
  for (const solid of SHAPES.filter((s) => s !== 'flat')) {
    const { clock, spin } = setup();
    const s = space(solid);
    assert.deepEqual(spin.poseOf(s, 1), { face: 0, turn: 1, q: null });
    const hand = spin.grab(s, 1, 200);
    hand.end();
    assert.equal(spin.poseOf(s, 1).q, null, 'taking hold of it alone does nothing');
    for (let i = 0; i < 30; i++) hand.move(-9, 2);
    const { q, face } = spin.poseOf(s, 1);
    assert.ok(q);
    assert.notEqual(face, 0, solid);
    assert.equal(face, frontFace(solid, quatToMat(q)));
    hand.end();
    clock.now += 100;
    assert.ok(spin.poseOf(s, 1).q, 'on its way');
    clock.now += 400;
    assert.deepEqual(spin.poseOf(s, 1), { face, turn: 1, q: null });
    assert.equal(biggest(solid, spin.poseOf(s, 1)).face, face);
    // Zoomed in it stands straight, as it is inside: exactly the face, with its middle in the middle
    const [seen] = facesSeen(solid, place, { face, turn: 0 }).sort((a, b) => b.facing - a.facing);
    assert.equal(seen.face, face);
    for (const [v, want] of [[seen.at.x, 0], [seen.at.y, 0], [seen.at.ux, 100], [seen.at.vy, 100], [seen.at.uy, 0], [seen.at.vx, 0]]) assert.ok(Math.abs(v - want) < 1e-6, `${solid}: ${v}`);
    assert.equal(spin.frontOf(space(solid, 2)), 0, 'the others stay as they are');
  }
});

test('a drag to the right brings the left side to the front, by about a face per width', () => {
  const { spin } = setup();
  const s = space('cube');
  const before = facesSeen('cube', place, spin.poseOf(s, 0));
  assert.equal(before.length, 1);
  spin.grab(s, 0, 200).move(60, 0);
  const seen = facesSeen('cube', place, spin.poseOf(s, 0));
  assert.equal(seen.length, 2);
  const front = seen.find((f) => f.face === 0), side = seen.find((f) => f.face !== 0);
  assert.ok(front.at.x > 0 && side.at.x < 0, 'the front goes where the hand goes');
});

test('the flat one turns as well, shows its back, and comes back straight', () => {
  const { clock, spin } = setup();
  const s = space('flat');
  const hand = spin.grab(s, 0, 200);
  hand.move(0.1, 0);
  const width = Math.PI * 230;
  hand.move(width * 0.9, 0);
  assert.ok(facesSeen('flat', place, spin.poseOf(s, 0))[0].facing < 0);
  hand.end();
  clock.now += 1000;
  assert.deepEqual(spin.poseOf(s, 0), { face: 0, turn: 0, q: null });
  assert.equal(faceAt('flat', place, spin.poseOf(s, 0), 50, 50).face, 0);
});

test('however it is turned, it keeps to its own ground', () => {
  for (const solid of SHAPES) {
    const { spin } = setup();
    const s = space(solid);
    const hand = spin.grab(s, 1, 200);
    const r = radiusAt(s.z);
    for (let i = 0; i < 60; i++) {
      hand.move(13 * Math.cos(i), 17 * Math.sin(i * 0.7));
      for (const f of facesSeen(solid, { cx: 0, cy: 0, r }, spin.poseOf(s, 1))) for (const [x, y] of f.poly) assert.ok(Math.hypot(x, y) <= footOf(s) * 1.0001, solid);
    }
    assert.ok(getShape(solid));
  }
});
