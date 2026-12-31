// The 3D brush: paints anywhere in the air, inside the volume and around it. The tip moves sideways and up; with Shift it
// moves sideways and into the depth, with Ctrl up and into the depth. Without a depth of its own a stroke that
// starts on a mark joins it. A line through the tip to the two nearest nested copies of the shape shows
// where in space it is. Scrolling (or the Z-Axis tool) while painting pushes the line deeper.

import { encodePoints, encodeSteps, toBase64 } from '../shared/codec.js';
import { spaceKey } from '../shared/solids.js';
import { FACE_UNIT, bodyOf, nearestLevels } from '../shared/space-layout.js';
import { SPACE_UNIT, planeToSpace, spaceToPlane, viewBasis } from '../shared/space-math.js';
import { shiftOf, toScreen } from '../shared/volume-look.js';
import { middleOf } from '../shared/volume-math.js';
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
const NEAR = 0.72; // how close to the eye the tip goes, in distances between the eye and the middle,
const FAR = 9; // and how far away
const JOIN_BODY_PX = 600; // marks closer than this belong to the same place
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
  const view = { r: meta.view.r, d: meta.view.d, ...(meta.view.a ? { a: meta.view.a } : {}) };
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

// `getFrame()` says where the volume is: { name, body, px, wall, q, M, mid, at, camera, look }. `px` pixels show FACE_UNIT of the
// canvas in the middle, `mid` is the point of space there, and `look` says how it is seen (volume-look.js).
// The tip counts from the middle in canvas units: right, down, and `d` away from the eye.
export function createSpaceBrush({ getFrame, getMarks, getClaims = () => [], host, onChange }) {
  const pressure = createPenPressure();
  let plane = 'xy';
  let tip = null; // { sx, sy, x, y, d }: on the screen, and in the volume
  let depth = 0; // stays from stroke to stroke
  let ownDepth = false; // chosen by hand, so strokes do not jump to the marks they start on
  let last = null; // last pointer spot
  let pts = null; // { x, y, p, z } on the plane of `meta.view`
  let meta = null;
  let line = 0;
  let owed = 0; // depth from scrolling that still has to be given to the line
  let tickAt = 0;

  const unitOf = (f) => (f.wall / f.px) * FACE_UNIT; // how far a wall reaches on the canvas
  const inReach = (l, d) => { const eye = l.bend > 0 ? 1 / (l.bend * l.k) : (4 * l.wall) / l.k; return Math.max(-NEAR * eye, Math.min(FAR * eye, d)); };

  // The tip under a spot of the screen, as deep as `depth` says
  function put(sx, sy) {
    const l = getFrame().look;
    depth = inReach(l, depth);
    const w = 1 + depth * l.k * l.bend;
    tip = { sx, sy, x: ((sx - l.cx) * w) / l.k, y: ((sy - l.cy) * w) / l.k, d: depth };
  }
  // The tip somewhere in the volume; what goes deeper moves towards the middle of the screen.
  function putAt(x, y, d) {
    const l = getFrame().look;
    depth = inReach(l, d);
    const [sx, sy] = toScreen(l, [x * l.k, y * l.k, depth * l.k]);
    tip = { sx, sy, x, y, d: depth };
  }

  // Moves the tip along with the pointer in the two directions of a plane.
  function follow(sx, sy, way) {
    const l = getFrame().look;
    const dx = last ? sx - last.sx : 0, dy = last ? sy - last.sy : 0;
    last = { sx, sy };
    if (!tip) put(sx, sy);
    if (way === 'xy') { put(tip.sx + dx, tip.sy + dy); return; }
    ownDepth = true;
    const w = (1 + tip.d * l.k * l.bend) / l.k;
    if (way === 'xz') putAt(tip.x + dx * w, tip.y, depth - dy / l.k);
    else putAt(tip.x, tip.y + dy * w, depth + dx / l.k);
  }

  // The X, Y a new mark belongs to: every face shows it there. A drawing has to stay together on all of them, so
  // a mark next to others takes over theirs, and one in a claimed space belongs to that.
  function placeOf(f) {
    const l = f.look;
    const here = planeToSpace(f.M, tip.x, tip.y, tip.d);
    const from = (at, anchor) => { const s = shiftOf(l, anchor); return Math.hypot(...at.map((v, i) => v + s[i] - f.mid[i] - here[i])); };
    let best = null;
    let least = Infinity;
    for (const c of getClaims(f.name)) {
      const gap = from(middleOf(f.name, c.x, c.y), [c.x, c.y]) / (c.r * bodyOf(f.name).radius);
      if (gap < 1.5 && gap < least) { least = gap; best = [c.x, c.y]; }
    }
    if (best) return best;
    least = JOIN_BODY_PX / l.k;
    for (const m of getMarks()) {
      if (Math.abs(m.drawZ - Math.log2(l.k)) > 2.1) continue;
      const gap = from([m.cx * SPACE_UNIT, m.cy * SPACE_UNIT, m.cz * SPACE_UNIT], m.anchor) - m.radius * SPACE_UNIT;
      if (gap < least) { least = gap; best = m.anchor || [0, 0]; }
    }
    if (best) return best;
    return Math.hypot(l.pivot.x, l.pivot.y) < JOIN_BODY_PX / l.k ? [0, 0] : [l.pivot.x, l.pivot.y];
  }

  // Where the middle of the volume is on the plane of the line, for marks that belong to `meta.view.a`
  function middleSeen() {
    const f = getFrame();
    const s = shiftOf(f.look, meta.view.a);
    return spaceToPlane(f.M, f.mid.map((v, i) => v - s[i]));
  }

  // Paints up to the tip.
  function push(p, minPx) {
    const [x, y, d] = middleSeen();
    const next = { x: tip.x + x, y: tip.y + y, z: tip.d + d - meta.view.d, p };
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
    if (held && tip) put(tip.sx, tip.sy); else put(sx, sy);
    last = { sx, sy };
    if (!ownDepth) {
      const joined = marksAt(getMarks(), tip.sx, tip.sy, f.camera, e.pointerType === 'touch' ? JOIN_TOUCH_PX : JOIN_PX)[0];
      depth = joined ? (joined.z - f.camera.camDist) * SPACE_UNIT : 0;
      put(tip.sx, tip.sy);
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
      view: { r, d: 0, a: placeOf(f) },
      name: f.name,
    };
    meta.view.d = depth + middleSeen()[2];
    pressure.reset();
    pts = [];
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
    putAt(tip.x, tip.y, depth + pixels / meta.zoom);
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
    resetDepth() { depth = 0; if (tip) put(tip.sx, tip.sy); ownDepth = false; onChange(); },
    begin,
    move,
    finish,
    cancel,
    // Without a button pressed the tip sits under the pointer, unless a key moves it into the depth.
    hover(e, sx, sy) {
      if (pts) return;
      const way = planeFor(e, 'xy');
      if (way === 'xy') { put(sx, sy); last = { sx, sy }; } else follow(sx, sy, way);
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
      const mark = makeSpaceMark({ ...meta, id: 'live', q: 1 / (8 * meta.zoom) }, pts, deep ? pts.map((p) => p.z) : null);
      mark.off = shiftOf(getFrame().look, meta.view.a).map((v) => v / SPACE_UNIT);
      return mark;
    },
    // The two nearest nested copies of the shape, and the line that ties the tip to them.
    paintGuide(ctx, f, paintLevel) {
      if (!tip) return;
      const at = planeToSpace(f.M, tip.x, tip.y, tip.d).map((v) => v / unitOf(f));
      const near = nearestLevels(bodyOf(f.name), at);
      if (!near) return;
      const onScreen = (p) => toScreen(f.look, spaceToPlane(f.M, p).map((v) => v * f.wall));
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.55;
      paintLevel(ctx, f.look, near.inner, INNER, 1.2);
      paintLevel(ctx, f.look, near.outer, OUTER, 1.2);
      ctx.globalAlpha = 1;
      const [x0, y0] = onScreen(near.from);
      const [x1, y1, w1] = onScreen(near.to);
      if (w1 < 0.05) return; // behind the eye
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
