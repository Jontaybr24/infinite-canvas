// Z-Axis strokes of every shape: loaded per shape, joined from their slices, and painted as lines that
// start on their face and run into the shape. The deeper a slice was drawn, the closer it is to the center.

import { decodePoints, drawZoomFromQ, fromBase64 } from '../shared/codec.js';
import { pointInPoly } from '../shared/solids.js';
import { FACE_UNIT, getShape } from '../shared/space-layout.js';
import { fetchDives } from './net.js';
import { RIM, needsRim } from './space-paint.js';

const MIN_LINE_PX = 1.3;
const MAX_LINE_PX = 60;
const MAX_POINTS = 48;
const RETRY_MS = 2000;
const SOFT = { highlighter: 0.4, watercolor: 0.55, spray: 0.6, stipple: 0.7, chalk: 0.8, pencil: 0.85 };

const depthOf = (levels) => 1 - 2 ** -levels; // 0 on the face, towards 1 at the center

// Slices of one shape -> lines with a start and an end depth, at most MAX_POINTS points each.
export function joinDives(raws, shape) {
  const chains = new Map();
  for (const raw of raws) {
    const key = `${raw.face}|${raw.dive}`;
    if (!chains.has(key)) chains.set(key, []);
    chains.get(key).push(raw);
  }
  const lines = [];
  for (const chain of chains.values()) {
    chain.sort((a, b) => a.id - b.id);
    const levels = chain.map((raw) => Math.log2(drawZoomFromQ(raw.q)));
    const top = Math.min(...levels);
    chain.forEach((raw, i) => {
      const poly = shape.faces[raw.face]?.poly;
      if (!poly || !pointInPoly(raw.ox / FACE_UNIT, raw.oy / FACE_UNIT, poly)) return;
      const pts = decodePoints(fromBase64(raw.pts), raw.ox, raw.oy, raw.q);
      const step = Math.max(1, (pts.length - 1) / (MAX_POINTS - 1));
      const count = pts.length < 2 ? 1 : Math.floor((pts.length - 1) / step) + 1;
      const uv = new Float32Array(count * 2);
      for (let j = 0; j < count; j++) {
        const p = pts[j === count - 1 ? pts.length - 1 : Math.round(j * step)];
        uv[j * 2] = p.x / FACE_UNIT;
        uv[j * 2 + 1] = p.y / FACE_UNIT;
      }
      lines.push({
        id: raw.id, face: raw.face, color: raw.color, alpha: (raw.opacity ?? 1) * (SOFT[raw.brush] ?? 1),
        width: raw.width / FACE_UNIT, brush: raw.brush, opacity: raw.opacity, seed: raw.seed, q: raw.q, t: raw.t ?? null, f: raw.f || 0, uv, count,
        from: depthOf(levels[i] - top), to: depthOf((levels[i + 1] ?? levels[i]) - top),
      });
    });
  }
  return lines;
}

// The lines of one face as they run into it when its canvas is looked at from zoom level `z`: what was drawn
// further out than that lies before the face, what was drawn closer up behind it.
export function linesFrom(lines, face, z) {
  const out = [];
  for (const line of lines) {
    if (line.face !== face) continue;
    const start = -3 - Math.log2(line.q) - z; // q = 1 / (8 * zoom)
    const end = start + Math.log2((1 - line.from) / (1 - line.to));
    if (end > 0) out.push({ ...line, from: depthOf(Math.max(0, start)), to: depthOf(end) });
  }
  return out;
}

// One line on the screen. `at` is the projection of its face: x = at.x + u*at.ux + v*at.vx + depth*at.dx.
export function traceDive(ctx, line, at) {
  const { uv, count, from, to } = line;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const u = uv[i * 2], v = uv[i * 2 + 1];
    const d = from + (to - from) * (count > 1 ? i / (count - 1) : 0);
    const x = at.x + u * at.ux + v * at.vx + d * at.dx;
    const y = at.y + u * at.uy + v * at.vy + d * at.dy;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  if (count === 1) ctx.lineTo(at.x + uv[0] * at.ux + uv[1] * at.vx + to * at.dx + 0.01, at.y + uv[0] * at.uy + uv[1] * at.vy + to * at.dy);
}

export function createDiveLayer({ solidState, onChange, load = fetchDives }) {
  const shapes = new Map(); // name -> { raws, lines, loading, late }
  let root = null;

  function entry(name) {
    if (root !== solidState.rootId) { shapes.clear(); root = solidState.rootId; }
    let e = shapes.get(name);
    if (!e) shapes.set(name, e = { raws: [], lines: null, loading: false, late: [], loaded: false, retryAt: 0 });
    return e;
  }

  function apply(e, type, face, p) {
    if (type === 'stroke' && p.stroke?.dive) {
      if (!e.raws.some((r) => r.id === p.stroke.id)) e.raws.push({ ...p.stroke, face });
    } else if (type === 'remove') {
      const gone = new Set(p.ids);
      e.raws = e.raws.filter((r) => !gone.has(r.id));
    } else if (type === 'restore') e.loaded = false; // ask again: restored strokes come without their chain
    else if (type === 'flags') {
      const f = new Map(p.updates.map((u) => [u.id, u.f || 0]));
      for (const r of e.raws) if (f.has(r.id)) r.f = f.get(r.id);
    } else return;
    e.lines = null;
  }

  function want(name) {
    const e = entry(name);
    if (e.loaded || e.loading || root == null || performance.now() < e.retryAt) return;
    e.loading = true;
    e.late = [];
    load(root, name).then((res) => {
      if (shapes.get(name) !== e) return;
      e.loading = false;
      if (!res.ok || !res.data) throw new Error('not loaded');
      e.loaded = true;
      e.raws = res.data.strokes;
      e.lines = null;
      for (const [type, face, p] of e.late) apply(e, type, face, p);
      onChange();
    }).catch(() => { e.loading = false; e.retryAt = performance.now() + RETRY_MS; });
  }

  return {
    want,
    lines(name) {
      const e = entry(name);
      if (!e.lines) e.lines = joinDives(e.raws, getShape(name));
      return e.lines;
    },
    onLiveEvent(type, sheetId, p) {
      const place = solidState.placeOf(sheetId);
      if (!place || !p || !shapes.has(place.solid)) return;
      const e = entry(place.solid);
      if (e.loading) e.late.push([type, place.face, p]);
      apply(e, type, place.face, p);
    },
    reload() { for (const e of shapes.values()) e.loaded = false; },
    clear() { shapes.clear(); },
    // Lines of one face, seen through its surface.
    paint(ctx, lines, face, at, unitPx, strength, hidden, rim = true) {
      for (const line of lines) {
        if (line.face !== face || hidden(line)) continue;
        ctx.globalAlpha = strength * line.alpha;
        const width = Math.max(MIN_LINE_PX, Math.min(MAX_LINE_PX, line.width * unitPx));
        traceDive(ctx, line, at);
        if (rim && needsRim(line.color)) {
          ctx.strokeStyle = RIM;
          ctx.lineWidth = width + 2.4;
          ctx.stroke();
        }
        ctx.strokeStyle = line.color;
        ctx.lineWidth = width;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    },
  };
}
