// Both ends of a flight in the volume are the flat canvas, and nobody should see where the volume takes over.
// At the start its picture lies on the wall in front and fades into the volume's own ones; at the end the
// new canvas is painted ahead of time and is already on its wall before the volume stops. So the two never
// differ, whatever each of them paints a little differently.

import { createCamera } from './camera.js';

export const FADE_MS = 180;
const MELT_MS = 220;
const HOLD_MS = 2500; // so long the last picture waits for a canvas that is still loading

export function createFlatEnds({ stageEl, renderer, camera }) {
  let start = null; // { face, canvas, x, y, zoom, vw, vh, alpha, fadeAt }
  let goal = null; // the same for the face at the end, with `ready`
  let melting = null;
  let left = 0; // how much of the flight is done
  const eye = createCamera();
  const free = (ink) => { if (ink && ink.canvas) ink.canvas.width = 0; };
  const shot = (face, view, ink) => { const { vw, vh } = renderer.size; return { face, ...ink, x: view.x, y: view.y, zoom: view.zoom, vw, vh, alpha: 1, fadeAt: 0 }; };

  function drop() { free(start); free(goal); start = goal = null; }
  function dropMelt() {
    if (!melting) return;
    clearTimeout(melting.timer);
    globalThis.removeEventListener?.('pointerdown', dropMelt, true);
    melting.el.remove();
    melting.el.width = 0;
    melting = null;
  }

  return {
    lift(face) { drop(); dropMelt(); left = 0; start = shot(face, camera, renderer.takeInk()); },
    // The volume has pictures of its own by now
    get startFace() { return start && !start.fadeAt ? start.face : -1; },
    fadeStart(now) { if (start && !start.fadeAt) start.fadeAt = now; },
    // The flight ends on `face` with the canvas at `view`
    aim(face, { x, y, z }) { free(goal); eye.setView(x, y, z); goal = { face, ready: false }; },
    // Once per frame; `way` = how much of the flight is done. True while something still changes.
    tick(now, way, moving = true) {
      left = way;
      if (start && start.fadeAt) { start.alpha = 1 - (now - start.fadeAt) / FADE_MS; if (start.alpha <= 0) { free(start); start = null; } }
      if (goal && !goal.ready) {
        const ink = renderer.takeInk(eye, goal.canvas, moving);
        goal = { ...shot(goal.face, eye, ink), fadeAt: now, alpha: 0 };
      } else if (goal) goal.alpha = Math.max(0, Math.min(1, (now - goal.fadeAt) / FADE_MS, (way - 0.55) / 0.4)); // while it is nearly straight in front
      return Boolean(start || (goal && goal.alpha < 1));
    },
    on: (face) => [start, goal].filter((ink) => ink && ink.canvas && ink.face === face && ink.alpha > 0),
    // How much of the 3D drawings is on these pictures already. The wall of the start turns away, and they with it.
    get strength() { return Math.max(start ? start.alpha * Math.max(0, 1 - left / 0.3) : 0, goal ? goal.alpha || 0 : 0); },
    get arrived() { return !goal || goal.alpha === 1; },
    get ready() { return Boolean(goal && goal.ready); }, // the canvas at the end has been painted
    // The picture of the start may show what must not be seen any more, or was made for another size
    forget() {
      free(start);
      start = null;
      if (goal) { free(goal); goal = { face: goal.face, ready: false }; }
      dropMelt();
    },
    drop,
    // The last picture of the volume stays until the flat canvas has everything, or the person moves on.
    melt() {
      dropMelt();
      const el = document.createElement('canvas');
      el.className = 'space-melt';
      el.width = stageEl.width;
      el.height = stageEl.height;
      el.getContext('2d').drawImage(stageEl, 0, 0);
      stageEl.after(el);
      const until = performance.now() + HOLD_MS;
      const { x, y, z } = camera.getCoords();
      const wait = () => {
        const at = camera.getCoords();
        if (at.x !== x || at.y !== y || at.z !== z) { dropMelt(); return; }
        if (!renderer.isSettled() && performance.now() < until) { melting.timer = setTimeout(wait, 40); return; }
        el.classList.add('gone');
        melting.timer = setTimeout(dropMelt, MELT_MS);
      };
      melting = { el, timer: setTimeout(wait, 60) };
      globalThis.addEventListener?.('pointerdown', dropMelt, true);
    },
    dropMelt,
  };
}
