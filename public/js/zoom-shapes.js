// A shape for every whole number of Z. At Z = n the shape of n is exactly as big as the volume; it grows while the
// person zooms in, until they pass through it, and the next one comes up from the middle. So two drawings that touch the
// same shape line up, whatever face they were made on. Free and Fly always show them, a face only when asked to.

import { quatToMat } from '../shared/solids.js';
import { bodyOf, facing, getShape } from '../shared/space-layout.js';
import { bendAt, onPlane, onScreen, planeOf, toScreen } from '../shared/volume-look.js';
import { volumeSize } from '../shared/volume-math.js';

const SMALLEST = 0.07; // sizes, 1 = the volume: from here on a shape comes up,
const PASSED = 3.6; // and here it is behind the person
const NAMED = 0.2; // smaller ones have no room for their number
const STRENGTH = 0.5;
const KEY = 'ic-zoom-shapes';
const smooth = (v) => { const c = Math.max(0, Math.min(1, v)); return c * c * (3 - 2 * c); };

// [{ n, size, strength }], the smallest first
export function shapesAt(z) {
  const list = [];
  for (let n = Math.floor(z - Math.log2(SMALLEST)); ; n--) {
    const size = 2 ** (z - n);
    if (size >= PASSED) return list;
    const strength = smooth(Math.log2(size / SMALLEST) / 2.5) * (1 - smooth(Math.log2(size / 1.15) / Math.log2(PASSED / 1.15)));
    if (strength > 0.01) list.push({ n, size, strength });
  }
}

// The edges of one shape, and its number at its highest corner
function paintShape(ctx, l, { n, size, strength }, alpha) {
  const color = l.dark ? '#c4b5fd' : '#7c5cd6';
  ctx.globalAlpha = alpha * strength * STRENGTH;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  let top = null;
  for (const face of bodyOf(l.name).faces) {
    const plane = planeOf(l, face, size);
    const corners = face.poly.map(([u, v]) => onPlane(plane, u * l.wall * size, v * l.wall * size));
    ctx.beginPath();
    for (const [x, y] of onScreen(l, corners)) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.stroke();
    for (const corner of corners) {
      const at = toScreen(l, corner);
      if (at[2] > 0.1 && (!top || at[1] < top[1] - 0.5 || (at[1] < top[1] + 0.5 && at[0] < top[0]))) top = at;
    }
  }
  if (size < NAMED || !top) return;
  ctx.globalAlpha = alpha * strength * 0.85;
  ctx.fillStyle = color;
  ctx.font = '600 10px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`Z ${n}`, top[0] + 3, top[1] - 2);
}

// In the open volume. `outer`: those the person is on the way out of, otherwise those inside.
export function paintZoomShapes(ctx, l, outer) {
  ctx.save();
  for (const shape of shapesAt(l.view.z)) if (shape.size > 1 === outer) paintShape(ctx, l, shape, l.open);
  ctx.restore();
}

// Over a flat face. The front of every shape lies on the canvas and has its true size there; the rest goes back from it.
export function paintFaceShapes(ctx, { name, face, z, vw, vh, dark }) {
  const { wall } = volumeSize(name, vw, vh, 1);
  const l = { name, M: quatToMat(facing(name, face)), wall, bend: bendAt(name, wall, 1), cx: vw / 2, cy: vh / 2, dark };
  const front = Math.hypot(...getShape(name).faces[face].c) * wall;
  ctx.save();
  for (const shape of shapesAt(z)) paintShape(ctx, { ...l, shift: [0, 0, front * shape.size] }, shape, 1);
  ctx.restore();
}

// Whether the faces show them too. The choice stays with the device.
export function createFaceShapes({ renderer, camera, solidState, storage = globalThis.localStorage }) {
  let on = false;
  try { on = storage.getItem(KEY) === '1'; } catch { /* private window */ }
  return {
    get on() { return on; },
    toggle() {
      on = !on;
      try { storage.setItem(KEY, on ? '1' : '0'); } catch { /* private window */ }
      renderer.scheduleDraw();
      return on;
    },
    paint(ctx, vw, vh) {
      if (!on) return;
      paintFaceShapes(ctx, { name: solidState.solid, face: solidState.faceIndex, z: camera.getCoords().z, vw, vh, dark: renderer.sampleLuminance(vw / 2, vh / 2) < 0.45 });
    },
  };
}
