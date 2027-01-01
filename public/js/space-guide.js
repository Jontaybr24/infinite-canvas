// Shows where in space the tip of the 3D brush is: a line along X, one along Y and one along Z, each to a point on the
// wall behind the tip, and a piece of the plane the brush moves on.

import { matMulVec } from '../shared/solids.js';
import { FACE_UNIT, bodyOf } from '../shared/space-layout.js';
import { planeToSpace } from '../shared/space-math.js';
import { onScreen, toScreen } from '../shared/volume-look.js';
import { axesOf } from '../shared/brush-planes.js';

export const AXIS_COLORS = Object.freeze({ x: '#f87171', y: '#4ade80', z: '#60a5fa' });
const DARK = 'rgba(6, 8, 20, 0.75)';
const PATCH_PX = 46; // half the side of the piece of plane

// The three reference points: { axis, p } with `p` in face units of space, for a tip at `at`. Away from the eye, so that
// they lie on the walls one can see; beside the volume they stay on the box around its middle.
export function referencePoints(name, M, at) {
  const { faces, centerDist } = bodyOf(name);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const inside = faces.every(({ n }) => dot(n, at) <= centerDist + 1e-9);
  return Object.entries(axesOf(name, M)).map(([axis, dir]) => {
    const away = matMulVec(M, dir)[2] < -1e-6 ? dir.map((v) => -v) : dir;
    let far = 1 - dot(away, at);
    if (inside) {
      far = Infinity;
      for (const { n } of faces) { const slope = dot(n, away); if (slope > 1e-9) far = Math.min(far, (centerDist - dot(n, at)) / slope); }
    }
    return { axis, p: at.map((v, i) => v + away[i] * far) };
  });
}

export function paintGuide(ctx, { name, M, look: l, px }, tip, plane) {
  const view = [tip.x, tip.y, tip.d].map((v) => v * l.k);
  const middle = l.shift || [0, 0, 0]; // of the volume: in Fly it is somewhere else
  const unit = (l.wall / px) * FACE_UNIT; // how far a wall reaches on the canvas
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (plane !== 'free') {
    const axes = axesOf(name, M);
    const w = 1 + view[2] * l.bend; // as big on the screen however deep it is
    const [a, b] = [...plane].map((k) => matMulVec(M, axes[k]).map((v) => v * PATCH_PX * w));
    ctx.beginPath();
    for (const [x, y] of onScreen(l, [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) => view.map((v, i) => v + a[i] * s + b[i] * t)))) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.fillStyle = 'rgba(125, 211, 252, 0.16)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.7)';
    ctx.stroke();
  }
  const [tx, ty] = toScreen(l, view);
  const spots = referencePoints(name, M, planeToSpace(M, ...view.map((v, i) => (v - middle[i]) / l.k)).map((v) => v / unit))
    .map(({ axis, p }) => ({ axis, at: toScreen(l, matMulVec(M, p).map((v, i) => v * l.wall + middle[i])) }))
    .filter(({ at }) => at[2] > 0.05); // not behind the eye
  for (const { axis, at: [x, y] } of spots) {
    for (const [color, width] of [[DARK, 4], [AXIS_COLORS[axis], 1.8]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
  }
  const dot = (x, y, r, color) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = '#060814';
    ctx.stroke();
  };
  ctx.font = '700 12px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const { axis, at: [x, y] } of spots) {
    dot(x, y, 4.5, AXIS_COLORS[axis]);
    const gap = Math.hypot(x - tx, y - ty);
    const [ux, uy] = gap > 1 ? [(x - tx) / gap, (y - ty) / gap] : [0, -1]; // the letter goes past the end of its line
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = DARK;
    ctx.strokeText(axis.toUpperCase(), x + ux * 14, y + uy * 14);
    ctx.fillStyle = AXIS_COLORS[axis];
    ctx.fillText(axis.toUpperCase(), x + ux * 14, y + uy * 14);
  }
  dot(tx, ty, 2.5, '#ffffff');
  ctx.restore();
}
