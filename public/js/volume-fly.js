// Fly: the eye leaves its place in front of the volume and goes anywhere, through the walls and out the other side.
// Free is the same picture with the eye where it always is there, so nothing moves when somebody switches over.
//
// `eye` is where it is, counted from the middle of the volume in directions of the shape; 1 = as far away as in Free.
// Directions of the view are right, down, ahead, as in volume-look.js. This file knows nothing of the page.

import { matMulVec, quatAxisAngle, quatMul, quatNorm, quatToMat } from '../shared/solids.js';
import { getShape } from '../shared/space-layout.js';
import { bendAt } from '../shared/volume-look.js';

const SPEED = 0.5 / 1000; // per millisecond
const FAST = 3;
const START_MS = 90; // it takes so long to get going,
const STOP_MS = 170; // and to come to rest
const NUDGE_MS = 70; // a step of the wheel is spread out over this
const MOST = 4; // further out there is nothing left to see
const STEEPEST = 1.5; // looking up or down, in radians
const LOOK = 1.7; // a drag turns a bit further than the picture under the hand, or looking back would take many

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const row = (M, i) => M.slice(i * 3, i * 3 + 3);
const intoShape = (M, v) => [0, 1, 2].map((i) => M[i] * v[0] + M[3 + i] * v[1] + M[6 + i] * v[2]);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const inFront = (M) => row(M, 2).map((v) => -v); // where the eye is in Free

// Which way is up: the top of the face, when it is upright on the screen, or else the top of the screen
export function upOf(name, face, M) {
  const { V } = getShape(name).faces[face];
  return Math.abs(dot(row(M, 0), V)) < 0.02 && dot(row(M, 1), V) > 0.3 ? V.map((v) => -v) : row(M, 1).map((v) => -v);
}

// The face whose middle is closest to the eye; of two that are equally far, the one it looks at
export function nearestFace(name, eye, M) {
  const wall = bendAt(name, 1, 1);
  const ahead = row(M, 2);
  let best = 0;
  let least = Infinity;
  for (const { index, c } of getShape(name).faces) {
    const way = c.map((v, i) => v * wall - eye[i]);
    const far = Math.hypot(...way);
    const d = far - 0.05 * wall * (far > 0 ? dot(way, ahead) / far : 0);
    if (d < least) { least = d; best = index; }
  }
  return best;
}

export function createFly({ name, face, q, eye = null }) {
  const M0 = quatToMat(q);
  let at = eye ? eye.slice() : inFront(M0);
  let up = upOf(name, face, M0);
  let speed = [0, 0, 0]; // in the view
  let want = null; // { dir, fast }
  let owed = [0, 0, 0]; // steps that still have to be flown, in the shape

  function go(by) {
    at = at.map((v, i) => v + by[i]);
    const far = Math.hypot(...at);
    if (far > MOST) at = at.map((v) => (v * MOST) / far);
  }
  const fly = {
    loose: 1, // 0 = the eye is where it is in Free, whatever `eye` says
    get eye() { return at; },
    get moving() { return Boolean(want) || Math.hypot(...speed) > 0 || Math.hypot(...owed) > 0; },

    // Where the middle of the volume is in the view, in pixels
    shift(M, bend) {
      if (!bend || !fly.loose) return [0, 0, 0];
      const v = matMulVec(M, at);
      return [-v[0], -v[1], -v[2] - 1].map((n) => (n * fly.loose) / bend);
    },
    // How far the eye is from the volume, at most 1: close by, walls are not hidden for being seen from the side
    get near() { return 1 + (Math.min(1, Math.hypot(...at)) - 1) * fly.loose; },

    // Looks around by a drag, whose length is in distances of the eye. Returns the new turn.
    look(turn, dx, dy) {
      const M = quatToMat(turn);
      const pitch = Math.asin(clamp(dot(row(M, 2), up), -1, 1));
      const next = clamp(pitch + dy * LOOK, Math.min(pitch, -STEEPEST), Math.max(pitch, STEEPEST));
      const yawed = quatMul(quatAxisAngle(...matMulVec(M, up).map((v) => -v), dx * LOOK), turn);
      return quatNorm(quatMul(quatAxisAngle(1, 0, 0, pitch - next), yawed));
    },
    // The volume is turned where it is on the screen: the eye goes around it.
    orbit(before, after, front) {
      const M = quatToMat(after);
      at = intoShape(M, matMulVec(quatToMat(before), at));
      up = upOf(name, front, M);
    },
    // Keys that are held: a direction of the view, or null
    steer(dir, fast = false) { want = dir && dir.some(Boolean) ? { dir: dir.map((v) => v / Math.hypot(...dir)), fast } : null; },
    // A step in the view, at once or spread out a little
    nudge(turn, by, instant) {
      const way = intoShape(quatToMat(turn), by);
      if (instant) go(way); else owed = owed.map((v, i) => v + way[i]);
    },
    step(turn, dt, calm) {
      const goal = want ? want.dir.map((v) => v * SPEED * (want.fast ? FAST : 1)) : [0, 0, 0];
      const part = calm ? 1 : 1 - Math.exp(-dt / (want ? START_MS : STOP_MS));
      speed = speed.map((v, i) => v + (goal[i] - v) * part);
      if (!want && Math.hypot(...speed) < SPEED * 0.01) speed = [0, 0, 0];
      go(intoShape(quatToMat(turn), speed.map((v) => v * dt)));
      const share = calm || Math.hypot(...owed) < 1e-4 ? 1 : 1 - Math.exp(-dt / NUDGE_MS);
      go(owed.map((v) => v * share));
      owed = owed.map((v) => v * (1 - share));
    },
    stop() { speed = [0, 0, 0]; owed = [0, 0, 0]; },
    // In front of the volume again, as in Free
    seat(turn, front) {
      const M = quatToMat(turn);
      at = inFront(M);
      up = upOf(name, front, M);
      fly.loose = 1;
      fly.stop();
    },
  };
  return fly;
}
