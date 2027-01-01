// The small shape in the corner and the Face | Free | Fly switch below it. Free and Fly: dragging it turns the volume
// along with it. Face: only the small shape turns and lights up the face it will snap to; letting go brings
// that face to the screen. The faces are numbered like a spindown die. Dragging the ring rolls the shape, a click on one of its faces picks that face.

import { pointInPoly, quatAxisAngle, quatMul, quatNorm, quatSlerp, quatToMat } from '../shared/solids.js';
import { facing, faceToward, frontFace, getShape, projectFace, tilted } from '../shared/space-layout.js';
import { paintFaceNumber } from './face-number.js';
import { faceNumber, formatFaceLabel } from './solid-state.js';

const SIZE = 94;
const R = 33; // the shape
const RING = 43;
const ROLL_FROM = 37;
const TURN = 27; // so many pixels of a drag turn it by one radian
const NUMBER = 1.2; // height of the numbers, in face units
const CLICK_PX = 4;
const SETTLE_MS = 260;
const ARROWS = { ArrowLeft: [0, 1, 0], ArrowRight: [0, -1, 0], ArrowUp: [1, 0, 0], ArrowDown: [-1, 0, 0] };

export function createVolumeSpinner({ onTurn, onRelease, onFace, onMode, onReach = null }) {
  const box = document.createElement('div');
  box.className = 'volume-box ui-adaptive hidden';
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Turn the shape');
  const canvas = document.createElement('canvas');
  canvas.className = 'volume-spinner';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  const toggle = document.createElement('div');
  toggle.className = 'volume-mode';
  const modes = [
    ['face', 'Face', 'Face: draw on one face, square in front of you (T)'],
    ['free', 'Free', 'Free: see all faces around you and turn them any way you like (T)'],
    ['fly', 'Fly', 'Fly: move through the shape and look any way. W A S D or the arrow keys fly, F lands on the nearest face'],
  ].map(([mode, text, title]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', (e) => { if (e.detail > 0) b.blur(); if (state && state.mode !== mode) onMode(mode); });
    toggle.append(b);
    return [mode, b];
  });
  box.append(canvas, toggle);
  document.body.append(box);

  // Somebody reaches for it: the pictures of the other faces can be made already
  if (onReach) for (const type of ['pointerenter', 'pointerdown', 'focusin']) box.addEventListener(type, () => onReach());

  const ctx = canvas.getContext('2d');
  let state = null; // { solid, face, mode, free, live, canFly }: free = all faces are in sight, live = the way the big shape is turned, when it is in sight
  let q = null; // the way the small one is turned
  let settle = null; // { from, at }: on its way to goal()
  let drag = null;
  let waiting = 0;
  let painted = '';

  // Free: like the big shape. Face: a little from the side, so that it reads as a body.
  const goal = () => state.live || tilted(state.solid, state.face);
  const target = () => (drag && drag.moved ? frontFace(state.solid, quatToMat(drag.aim || q)) : state.face);

  function redraw() {
    if (!waiting) waiting = requestAnimationFrame((now) => { waiting = 0; paint(now); });
  }

  function paint(now) {
    if (!state) return;
    if (settle) {
      const t = Math.min(1, Math.max(0, (now - settle.at) / SETTLE_MS));
      q = quatNorm(quatSlerp(settle.from, goal(), 1 - (1 - t) ** 3));
      if (t < 1) redraw(); else settle = null;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const face = target();
    const dark = box.classList.contains('on-dark');
    const key = `${state.solid}|${face}|${dark}|${dpr}|${Boolean(drag)}|${q.map((v) => v.toFixed(4))}`;
    if (key === painted) return;
    painted = key;
    if (canvas.width !== Math.round(SIZE * dpr)) canvas.width = canvas.height = Math.round(SIZE * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    const c = SIZE / 2;
    ctx.beginPath();
    ctx.arc(c, c, RING, 0, 7);
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = drag && drag.roll ? 2.5 : 1.5;
    ctx.strokeStyle = drag && drag.roll ? '#38bdf8' : dark ? 'rgba(148, 197, 253, 0.5)' : 'rgba(71, 85, 105, 0.45)';
    ctx.stroke();
    ctx.setLineDash([]);
    const shape = getShape(state.solid);
    const M = quatToMat(q);
    const flat = state.solid === 'flat';
    ctx.lineJoin = 'round';
    for (const f of shape.faces) {
      const at = projectFace(f, M, R / shape.radius, c, c, flat);
      if (!flat && at.facing <= 0.01) continue;
      outline(f, at);
      const lit = f.index === face;
      const light = Math.abs(at.facing);
      if (lit) ctx.fillStyle = drag && drag.moved ? '#38bdf8' : dark ? 'rgba(56, 189, 248, 0.62)' : 'rgba(14, 165, 233, 0.55)';
      else ctx.fillStyle = dark ? `rgba(203, 213, 225, ${(0.1 + light * 0.22).toFixed(2)})` : `rgba(51, 65, 85, ${(0.3 - light * 0.2).toFixed(2)})`;
      ctx.fill();
      ctx.lineWidth = lit ? 1.8 : 1;
      ctx.strokeStyle = lit ? (dark ? '#e0f2fe' : '#0369a1') : dark ? 'rgba(203, 213, 225, 0.6)' : 'rgba(30, 41, 59, 0.55)';
      ctx.stroke();
      if (flat) continue;
      ctx.globalAlpha = Math.min(1, Math.max(0, (light - 0.2) / 0.35)) * (lit ? 1 : 0.75);
      paintFaceNumber(ctx, at, faceNumber(state.solid, f.index), {
        size: NUMBER, dpr, color: lit ? (dark || (drag && drag.moved) ? '#ffffff' : '#0c2a43') : dark ? '#e2e8f0' : '#1e293b',
      });
      ctx.globalAlpha = 1;
    }
    canvas.setAttribute('aria-label', `${formatFaceLabel(state.solid, face) || 'Flat'}. Drag or use the arrow keys to turn it.`);
  }

  function outline(f, at) {
    ctx.beginPath();
    for (const [u, v] of f.poly) ctx.lineTo(at.x + u * at.ux + v * at.vx, at.y + u * at.uy + v * at.vy);
    ctx.closePath();
  }

  const spot = (e) => {
    const r = canvas.getBoundingClientRect();
    const k = SIZE / Math.max(1, r.width);
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };

  function faceUnder({ x, y }) {
    const shape = getShape(state.solid);
    const M = quatToMat(q);
    for (const f of shape.faces) {
      const at = projectFace(f, M, R / shape.radius, SIZE / 2, SIZE / 2, false);
      if (at.facing > 0.01 && pointInPoly(x, y, f.poly.map(([u, v]) => [at.x + u * at.ux + v * at.vx, at.y + u * at.uy + v * at.vy]))) return f.index;
    }
    return -1;
  }

  function turn(axis, angle) {
    if (state.free) { onTurn(axis, angle); return; } // the big shape turns, and this one follows it
    settle = null;
    q = quatNorm(quatMul(quatAxisAngle(...axis, angle), q));
    if (drag) drag.aim = quatNorm(quatMul(quatAxisAngle(...axis, angle), drag.aim));
    redraw();
  }

  function glide() {
    settle = { from: q, at: performance.now() };
    redraw();
  }

  function pick(face) {
    if (face >= 0) onFace(face); // the answer comes through sync()
    if (!state.free) glide();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (!state || drag || e.button !== 0 || (state.live && !state.free)) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* already gone */ }
    const p = spot(e);
    settle = null;
    drag = { id: e.pointerId, from: p, last: p, moved: false, roll: Math.hypot(p.x - SIZE / 2, p.y - SIZE / 2) > ROLL_FROM, free: state.free, solid: state.solid };
    // Counted from the face square in front, or its tilt would make one direction longer than the other
    if (!state.free) drag.aim = facing(state.solid, state.face);
    redraw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const p = spot(e);
    const { last } = drag;
    if (!drag.moved && Math.hypot(p.x - drag.from.x, p.y - drag.from.y) < CLICK_PX) return;
    drag.moved = true;
    drag.last = p;
    if (drag.roll) {
      const angle = (s) => Math.atan2(s.y - SIZE / 2, s.x - SIZE / 2);
      const d = angle(p) - angle(last);
      turn([0, 0, 1], Math.atan2(Math.sin(d), Math.cos(d)));
      return;
    }
    const dx = p.x - last.x, dy = p.y - last.y;
    const d = Math.hypot(dx, dy);
    if (d > 0.01) turn([dy / d, -dx / d, 0], d / TURN);
  });
  function end(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const { moved, from } = drag;
    const face = moved ? target() : faceUnder(from);
    drag = null;
    if (e.type !== 'pointerup') { if (!state.free) glide(); } else if (!moved) pick(face);
    else if (state.free) onRelease();
    else pick(face);
    redraw();
  }
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('lostpointercapture', end);
  canvas.addEventListener('keydown', (e) => {
    const axis = ARROWS[e.key];
    if (!axis || !state || state.free || e.ctrlKey || e.metaKey || e.altKey) return; // free: the big shape listens itself
    e.preventDefault();
    e.stopPropagation(); // the canvas would move
    pick(faceToward(state.solid, state.face, axis));
  });

  return {
    el: box,
    // `next` is null while there is nothing to turn
    sync(next) {
      const old = state;
      state = next;
      box.classList.toggle('hidden', !next);
      if (!next) { drag = settle = null; return; }
      if (drag && (drag.free !== next.free || drag.solid !== next.solid)) drag = null;
      for (const [mode, b] of modes) {
        b.classList.toggle('active', mode === next.mode);
        b.setAttribute('aria-pressed', String(mode === next.mode));
        if (mode === 'fly') b.hidden = !next.canFly;
      }
      if (!q || !old || old.solid !== next.solid) { q = goal(); settle = null; }
      else if (Boolean(old.live) !== Boolean(next.live) || (!next.live && !drag && old.face !== next.face)) glide();
      else if (next.live && !settle) q = next.live;
      redraw();
    },
    // The big shape turned a bit further
    follow(live) {
      if (!state || !state.live) return;
      state.live = live;
      if (!settle) q = live;
      redraw();
    },
    updateContrast(dark) { box.classList.toggle('on-dark', Boolean(dark)); if (state) redraw(); },
    destroy() { cancelAnimationFrame(waiting); box.remove(); },
  };
}
