// Spaces on the canvas turn like the shapes of All Shapes: a drag turns one, and when it is let go the face that is
// most in front settles there. Which face that is stays until the page is closed, for this person only.

import { facing, frontFace, tilted } from '../shared/space-layout.js';
import { quatAxisAngle, quatMul, quatNorm, quatSlerp, quatToMat } from '../shared/solids.js';

const SETTLE_MS = 380;

// How a space lies, for space-body.js: { face, turn, q }. Without `q` it rests with `face` in front, turned to the side
// by `turn` (0 to 1); `q` is how it lies while somebody turns it.
export function createSpaceSpin({ redraw, isCalm = () => false, now = () => performance.now() }) {
  const fronts = new Map(); // space id -> face
  let moving = null; // { id, q, from: when it was let go }
  const frontOf = (space) => fronts.get(space.id) ?? 0;
  const rest = (space, turn) => (space.solid === 'flat' ? facing('flat', 0) : tilted(space.solid, frontOf(space), turn));

  function poseOf(space, turn) {
    const pose = { face: frontOf(space), turn, q: null };
    if (moving?.id !== space.id) return pose;
    if (moving.from === null) return { ...pose, q: moving.q };
    const t = isCalm() ? 1 : (now() - moving.from) / SETTLE_MS;
    if (t >= 1) { moving = null; return pose; }
    redraw();
    return { ...pose, q: quatNorm(quatSlerp(moving.q, rest(space, turn), 1 - (1 - t) ** 3)) };
  }

  return {
    poseOf,
    frontOf,
    show(space, face) { fronts.set(space.id, face); },
    // Somebody took hold of it. `turn` is how it rested, `px` how wide its front face is on the screen
    grab(space, turn, px) {
      let held = false;
      return {
        move(dx, dy) {
          const d = Math.hypot(dx, dy);
          if (d < 0.01) return;
          if (!held) { moving = { id: space.id, q: poseOf(space, turn).q || rest(space, turn), from: null }; held = true; }
          moving.q = quatNorm(quatMul(quatAxisAngle(dy / d, -dx / d, 0, d / Math.max(60, px * 1.15)), moving.q));
          if (space.solid !== 'flat') fronts.set(space.id, frontFace(space.solid, quatToMat(moving.q)));
          redraw();
        },
        end() { if (held) { moving.from = now(); held = false; redraw(); } },
      };
    },
  };
}
