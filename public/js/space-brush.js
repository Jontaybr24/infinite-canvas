// The 3D brush: paints in the air of the fly view, on a plane that faces the painter. The plane goes
// through the point the camera turns around, or through the mark the stroke starts on, so new marks join
// old ones. Scrolling (or the Z-Axis tool) while painting pushes the line away or pulls it closer.

import { encodePoints, encodeSteps, toBase64 } from '../shared/codec.js';
import { spaceKey } from '../shared/solids.js';
import { SPACE_UNIT, spaceToPlane, viewBasis } from '../shared/space-math.js';
import { fitPointsToByteBudget } from './input.js';
import { createPenPressure } from './pen-pressure.js';
import { makeSpaceMark } from './space-layer.js';
import { marksAt } from './space-paint.js';

const MAX_POINTS = 1990;
const MAX_MS = 59_000;
const MAX_BYTES = 7900; // points and depths together
const JOIN_PX = 9;
const JOIN_TOUCH_PX = 16;
const DEEPEN_PER_SEC = 0.9;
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

export function createSpaceBrush({ getView, getMarks, getSolid, host, onChange }) {
  const pressure = createPenPressure();
  let pts = null; // { x, y, p, z } on the plane of `meta.view`
  let meta = null;
  let vz = 0; // distance of the brush from the camera
  let last = null; // last screen spot
  let tickAt = 0;
  let owed = 0; // depth from scrolling that still has to be given to the line

  function place(sx, sy, p) {
    const v = getView();
    const k = vz / v.fLen;
    const at = spaceToPlane(meta.M, v.pos); // the camera may fly on while painting
    return {
      x: (at[0] + (sx - v.halfW) * k) * SPACE_UNIT,
      y: (at[1] + (sy - v.halfH) * k) * SPACE_UNIT,
      z: (at[2] + vz) * SPACE_UNIT - meta.view.d,
      p,
    };
  }

  function push(sx, sy, p, minPx) {
    const next = place(sx, sy, p);
    const prev = pts[pts.length - 1];
    if (prev && Math.hypot(next.x - prev.x, next.y - prev.y, next.z - prev.z) * meta.zoom < minPx) return;
    pts.push(next);
  }

  function begin(e, sx, sy) {
    const v = getView();
    const style = host.getToolState();
    const joined = marksAt(getMarks(), sx, sy, v, e.pointerType === 'touch' ? JOIN_TOUCH_PX : JOIN_PX)[0];
    vz = joined ? Math.max(v.near * 2, joined.z) : v.camDist;
    const zoom = v.fLen / (SPACE_UNIT * vz);
    if (zoom < ZOOM_MIN || zoom > ZOOM_MAX) {
      host.toast(zoom < ZOOM_MIN ? 'Zoom in a bit to paint here.' : 'Zoom out a bit to paint here.');
      return false;
    }
    const r = v.q.map((n) => Number(n.toFixed(10)));
    const M = viewBasis({ r });
    meta = {
      brush: style.brush,
      color: style.color,
      opacity: style.opacity,
      width: Math.max(0.05, Math.min(400, style.size)) / zoom,
      seed: crypto.getRandomValues(new Uint32Array(1))[0],
      startedAt: Date.now(),
      zoom,
      M,
      view: { r, d: (spaceToPlane(M, v.pos)[2] + vz) * SPACE_UNIT },
    };
    pressure.reset();
    pts = [];
    last = { sx, sy };
    owed = 0;
    tickAt = performance.now();
    push(sx, sy, pressure.read(e, sx, sy, tickAt), 0);
    onChange();
    return true;
  }

  function move(e, toLocal) {
    if (!pts) return;
    const now = performance.now();
    const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const ce of list.length > 0 ? list : [e]) {
      const { sx, sy } = toLocal(ce);
      last = { sx, sy };
      push(sx, sy, pressure.read(ce, sx, sy, now), 0.7);
      if (pts.length >= MAX_POINTS) { finish(); return; }
    }
    if (Date.now() - meta.startedAt > MAX_MS) { finish(); return; }
    onChange();
  }

  function deepen(amount) {
    if (!pts) return;
    const v = getView();
    vz = Math.max(v.near * 3, Math.min(v.camDist * 60, vz * Math.exp(amount)));
    push(last.sx, last.sy, pts[pts.length - 1].p, 0.7);
    if (pts.length >= MAX_POINTS) finish();
    else onChange();
  }

  function finish() {
    const done = pts;
    const m = meta;
    cancel();
    if (done && done.length > 0) host.onStroke(packStroke(m, done, getSolid()));
  }

  function cancel() {
    pts = null;
    meta = null;
    onChange();
  }

  return {
    get painting() { return Boolean(pts); },
    begin,
    move,
    scroll(amount) { owed += amount; onChange(); },
    finish,
    cancel,
    // The Z-Axis tool deepens the line by itself; returns true while it needs more frames.
    tick(now) {
      const dir = pts ? host.zAxis() : 'off';
      const dt = Math.min(0.05, (now - tickAt) / 1000);
      tickAt = now;
      if (!pts) return false;
      if (Math.abs(owed) > 0.002) {
        const step = owed * (1 - Math.exp((-dt * 1000) / GLIDE_MS));
        owed -= step;
        if (step !== 0) deepen(step);
        return Boolean(pts);
      }
      if (dir === 'off') { push(last.sx, last.sy, pts[pts.length - 1].p, 0.7); return false; } // flying on
      if (dt <= 0) return true;
      deepen((dir === 'in' ? 1 : -1) * DEEPEN_PER_SEC * dt);
      return Boolean(pts);
    },
    // The unfinished mark, for painting.
    live() {
      if (!pts) return null;
      const deep = pts.some((p) => Math.abs(p.z) > 1e-7 * SPACE_UNIT);
      return makeSpaceMark(
        { ...meta, id: 'live', q: 1 / (8 * meta.zoom) }, pts, deep ? pts.map((p) => p.z) : null,
      );
    },
  };
}
