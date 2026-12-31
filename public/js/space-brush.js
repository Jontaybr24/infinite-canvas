// The 3D brush: paints in the air inside the volume and stops at its walls. The tip moves sideways and up; with Shift it moves
// sideways and into the depth, with Ctrl up and into the depth. Without a depth of its own a stroke that
// starts on a mark joins it. A line through the tip to the two nearest nested copies of the shape shows
// where in space it is. Scrolling (or the Z-Axis tool) while painting pushes the line deeper.

import { encodePoints, encodeSteps, toBase64 } from '../shared/codec.js';
import { spaceKey } from '../shared/solids.js';
import { depthRange } from '../shared/shape-bounds.js';
import { FACE_UNIT, bodyOf, nearestLevels } from '../shared/space-layout.js';
import { SPACE_UNIT, planeToSpace, viewBasis } from '../shared/space-math.js';
import { fitPointsToByteBudget } from './input.js';
import { createPenPressure } from './pen-pressure.js';
import { makeSpaceMark } from './space-layer.js';
import { marksAt } from './space-paint.js';

const MAX_POINTS = 1990;
const MAX_MS = 59_000;
const MAX_BYTES = 7900; // points and depths together
const JOIN_PX = 9;
const JOIN_TOUCH_PX = 16;
const DEEPEN_PX_PER_SEC = 240;
const INSET = 0.999; // keeps the tip off the wall itself
const GLIDE_MS = 70; // scroll steps are spread out, so the line bends instead of making stairs
const ZOOM_MIN = 2 ** -10.95;
const ZOOM_MAX = 2 ** 11.9;

// Ramer-Douglas-Peucker for points with x, y and depth.
export function simplifyDeep(pts, tolerance) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [from, to] = stack.pop();
    const a = pts[from], b = pts[to];
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len = dx * dx + dy * dy + dz * dz;
    let worst = tolerance;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const p = pts[i];
      let t = len > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / len : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t, p.z - a.z - dz * t);
      if (d > worst) { worst = d; at = i; }
    }
    if (at >= 0) { keep[at] = 1; stack.push([from, at], [at, to]); }
  }
  return pts.filter((_, i) => keep[i]);
}

export function packStroke(meta, pts, solid) {
  const q = 1 / (8 * meta.zoom);
  const { x: ox, y: oy } = pts[0];
  const tolerance = 0.3 / meta.zoom;
  const view = { r: meta.view.r, d: meta.view.d };
  let bytes;
  if (pts.some((p) => Math.abs(p.z) > 1e-7 * SPACE_UNIT)) {
    let tol = tolerance;
    for (;;) {
      const slim = simplifyDeep(pts, tol);
      bytes = encodePoints(slim, ox, oy, q);
      const depths = encodeSteps(slim.map((p) => p.z), q);
      view.z = toBase64(depths);
      if (bytes.length + depths.length <= MAX_BYTES || slim.length <= 2) break;
      tol *= 1.7;
    }
  } else {
    ({ bytes } = fitPointsToByteBudget(pts, ox, oy, q, tolerance));
  }
  return {
    brush: meta.brush,
    color: meta.color,
    opacity: meta.opacity,
    width: meta.width,
    seed: meta.seed,
    ox,
    oy,
    q,
    pts: toBase64(bytes),
    startedAt: meta.startedAt,
    face: spaceKey(solid),
    view,
  };
}

const INNER = '#22d3ee';
const OUTER = '#c084fc';

// Which two directions a pointer moves the tip in
export const planeFor = (e, plane) => (e.shiftKey ? 'xz' : e.ctrlKey || e.metaKey ? 'yz' : plane);

// `getFrame()` says where the volume is: { name, body, cx, cy, px, wall, q, M, at, camera }. (cx, cy) is its middle
// on the screen, `px` pixels show FACE_UNIT of the canvas, `wall` pixels reach from the middle of a wall to its edge,
// and `at` = { x, y, d } is where the middle lies in space, seen the way the person looks. Depths count from there.
export function createSpaceBrush({ getFrame, getMarks, host, onChange }) {
  const pressure = createPenPressure();
  let plane = 'xy';
  let tip = null; // { sx, sy, d }: on the screen, and canvas units into it from the middle of the shape
  let depth = 0; // stays from stroke to stroke
  let ownDepth = false; // chosen by hand, so strokes do not jump to the marks they start on
  let last = null; // last pointer spot
  let pts = null; // { x, y, p, z } on the plane of `meta.view`
  let meta = null;
  let before = null; // where the tip was at the last point, inside the shape or not
  let line = 0; // the pieces of one line, cut where it left the shape, are undone together
  let owed = 0; // depth from scrolling that still has to be given to the line
  let tickAt = 0;

  const unitOf = (f) => (f.wall / f.px) * FACE_UNIT; // how far a wall reaches on the canvas

  // The depths the tip can have at a spot of the screen, or null beside the shape
  function room(sx, sy) {
    const f = getFrame();
    const r = depthRange(f.body, f.M, (sx - f.cx) / f.wall, (sy - f.cy) / f.wall);
    return r && r.map((v) => v * unitOf(f) * INSET);
  }
  const within = (d, r) => Math.max(r[0], Math.min(r[1], d));

  function setDepth(d) {
    const r = tip && room(tip.sx, tip.sy);
    const f = getFrame();
    const wall = bodyOf(f.name).radius * unitOf(f);
    depth = r ? within(d, r) : Math.max(-wall, Math.min(wall, d));
    if (tip) tip.d = depth;
  }

  // Moves the tip along with the pointer in the two directions of a plane.
  function follow(sx, sy, way) {
    const { px } = getFrame();
    const dx = last ? sx - last.sx : 0, dy = last ? sy - last.sy : 0;
    last = { sx, sy };
    if (!tip) tip = { sx, sy, d: depth };
    if (way === 'xy') { tip.sx += dx; tip.sy += dy; return; }
    ownDepth = true;
    if (way === 'xz') { tip.sx += dx; setDepth(depth - (dy / px) * FACE_UNIT); }
    else { tip.sy += dy; setDepth(depth + (dx / px) * FACE_UNIT); }
  }

  // Paints up to the tip. Where the pointer leaves the shape the line ends, where it comes back a new one starts.
  function push(p, minPx) {
    const at = { sx: tip.sx, sy: tip.sy };
    const was = before;
    before = at;
    const r = room(at.sx, at.sy);
    if (r) {
      if (pts.length === 0) {
        setPlaneDepth(within(tip.d, r));
        if (was) {
          meta.seed = crypto.getRandomValues(new Uint32Array(1))[0];
          meta.startedAt = Date.now();
          put(edge(at, was), p, 0);
        }
      }
      put(at, p, minPx);
    } else if (was && pts.length > 0) {
      put(edge(was, at), p, 0);
      if (pts.length > 1) host.onStroke(packStroke(meta, pts, meta.name), line);
      pts = [];
    } else if (was) { // so fast that it went in and out between two looks at the pointer
      const mid = through(was, at);
      if (!mid) return;
      before = was;
      const { d } = tip;
      for (const s of [mid, at]) { tip = { ...s, d }; push(p, 0); }
    }
  }

  // The plane the line is written down on. `from` counts from the middle of the volume, the plane from the
  // middle of space.
  function setPlaneDepth(from) { meta = { ...meta, from, view: { r: meta.view.r, d: from + getFrame().at.d } }; }

  function through(a, b) {
    for (let i = 1; i < 16; i++) {
      const s = { sx: a.sx + ((b.sx - a.sx) * i) / 16, sy: a.sy + ((b.sy - a.sy) * i) / 16 };
      if (room(s.sx, s.sy)) return s;
    }
    return null;
  }

  // The last spot inside the shape on the way from one inside to one outside
  function edge(from, to) {
    let a = 0;
    let b = 1;
    const at = (t) => ({ sx: from.sx + (to.sx - from.sx) * t, sy: from.sy + (to.sy - from.sy) * t });
    for (let i = 0; i < 12; i++) { const t = (a + b) / 2; const s = at(t); if (room(s.sx, s.sy)) a = t; else b = t; }
    return at(a);
  }

  function put({ sx, sy }, p, minPx) {
    const { cx, cy, at } = getFrame();
    const r = room(sx, sy);
    if (!r) return;
    const next = { x: (sx - cx) / meta.zoom + at.x, y: (sy - cy) / meta.zoom + at.y, z: within(tip.d, r) - meta.from, p };
    const prev = pts[pts.length - 1];
    if (prev && Math.hypot(next.x - prev.x, next.y - prev.y, next.z - prev.z) * meta.zoom < minPx) return;
    pts.push(next);
  }

  function begin(e, sx, sy) {
    const f = getFrame();
    const zoom = f.px / FACE_UNIT;
    if (zoom < ZOOM_MIN || zoom > ZOOM_MAX) {
      host.toast(zoom < ZOOM_MIN ? 'Zoom in a bit to paint here.' : 'Zoom out a bit to paint here.');
      return false;
    }
    const held = planeFor(e, 'xy') !== 'xy';
    if (!held || !tip) tip = { sx, sy, d: depth };
    last = { sx, sy };
    if (!ownDepth) {
      const joined = marksAt(getMarks(), tip.sx, tip.sy, f.camera, e.pointerType === 'touch' ? JOIN_TOUCH_PX : JOIN_PX)[0];
      setDepth(joined ? (joined.z - f.camera.camDist) * SPACE_UNIT : 0);
    }
    const style = host.getToolState();
    const r = f.q.map((n) => Number(n.toFixed(10)));
    meta = {
      brush: style.brush,
      color: style.color,
      opacity: style.opacity,
      width: Math.max(0.05, Math.min(400, style.size)) / zoom,
      seed: crypto.getRandomValues(new Uint32Array(1))[0],
      startedAt: Date.now(),
      zoom,
      view: { r, d: depth + f.at.d },
      from: depth,
      name: f.name,
    };
    pressure.reset();
    pts = [];
    before = null;
    line = `air-${meta.seed}`;
    owed = 0;
    tickAt = performance.now();
    push(pressure.read(e, sx, sy, tickAt), 0);
    onChange();
    return true;
  }

  function move(e, toLocal) {
    if (!pts) return;
    const now = performance.now();
    const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const ce of list.length > 0 ? list : [e]) {
      const { sx, sy } = toLocal(ce);
      follow(sx, sy, planeFor(e, plane));
      push(pressure.read(ce, sx, sy, now), 0.7);
      if (pts.length >= MAX_POINTS) { finish(); return; }
    }
    if (Date.now() - meta.startedAt > MAX_MS) { finish(); return; }
    onChange();
  }

  function deepen(pixels) {
    ownDepth = true;
    setDepth(depth + pixels / meta.zoom);
    if (pts.length === 0) return;
    push(pts[pts.length - 1].p, 0.7);
    if (pts.length >= MAX_POINTS) finish();
    else onChange();
  }

  function finish() {
    const done = pts;
    const m = meta;
    cancel();
    if (done && done.length > 0) host.onStroke(packStroke(m, done, m.name), line);
  }

  function cancel() {
    pts = null;
    meta = null;
    onChange();
  }

  return {
    get painting() { return Boolean(pts); },
    get plane() { return plane; },
    get depth() { return depth / unitOf(getFrame()); },
    get tip() { return tip; },
    setPlane(next) { plane = next; onChange(); },
    resetDepth() { setDepth(0); ownDepth = false; onChange(); },
    begin,
    move,
    finish,
    cancel,
    // Without a button pressed the tip sits under the pointer, unless a key moves it into the depth.
    hover(e, sx, sy) {
      if (pts) return;
      const way = planeFor(e, 'xy');
      if (way === 'xy') { tip = { sx, sy, d: depth }; last = { sx, sy }; } else follow(sx, sy, way);
      onChange();
    },
    leave() { if (!pts && tip) { tip = last = null; onChange(); } },
    scroll(pixels) { owed += pixels; onChange(); },
    // The Z-Axis tool deepens the line by itself; returns true while it needs more frames.
    tick(now) {
      const dir = pts ? host.zAxis() : 'off';
      const dt = Math.min(0.05, (now - tickAt) / 1000);
      tickAt = now;
      if (!pts) return false;
      if (Math.abs(owed) > 0.5) {
        const step = owed * (1 - Math.exp((-dt * 1000) / GLIDE_MS));
        owed -= step;
        if (step !== 0) deepen(step);
        return Boolean(pts);
      }
      if (dir === 'off') return false;
      if (dt > 0) deepen((dir === 'in' ? 1 : -1) * DEEPEN_PX_PER_SEC * dt);
      return Boolean(pts);
    },
    // The unfinished mark, for painting.
    live() {
      if (!pts || pts.length === 0) return null;
      const deep = pts.some((p) => Math.abs(p.z) > 1e-7 * SPACE_UNIT);
      return makeSpaceMark(
        { ...meta, id: 'live', q: 1 / (8 * meta.zoom) }, pts, deep ? pts.map((p) => p.z) : null,
      );
    },
    // The two nearest nested copies of the shape, and the line that ties the tip to them.
    paintGuide(ctx, f, paintLevel) {
      const r = tip && room(tip.sx, tip.sy);
      if (!r) return;
      const at = planeToSpace(f.M, (tip.sx - f.cx) / f.wall, (tip.sy - f.cy) / f.wall, within(tip.d, r) / unitOf(f));
      const near = nearestLevels(bodyOf(f.name), at);
      if (!near) return;
      const onScreen = (p) => [f.cx + (f.M[0] * p[0] + f.M[1] * p[1] + f.M[2] * p[2]) * f.wall, f.cy + (f.M[3] * p[0] + f.M[4] * p[1] + f.M[5] * p[2]) * f.wall];
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.55;
      paintLevel(ctx, f.name, f.M, f.wall, f.cx, f.cy, near.inner, INNER, 1.2);
      paintLevel(ctx, f.name, f.M, f.wall, f.cx, f.cy, near.outer, OUTER, 1.2);
      ctx.globalAlpha = 1;
      const [x0, y0] = onScreen(near.from);
      const [x1, y1] = onScreen(near.to);
      for (const [color, width] of [['rgba(6, 8, 20, 0.75)', 4.5], ['#f8fafc', 1.6]]) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      for (const [x, y, color, r] of [[x0, y0, INNER, 4], [x1, y1, OUTER, 4], [tip.sx, tip.sy, '#ffffff', 2.5]]) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, 7);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = '#060814';
        ctx.stroke();
      }
    },
  };
}
