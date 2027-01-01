// Which marks belong to the drawing of one mark, when somebody taps it to report or to hide it. Three sizes, each
// inside the next one:
//   mark     only the one that was tapped
//   part     what touches it or nearly does, and what lies inside it: one figure, one word
//   drawing  everything the same hand drew close by in one go
// Anybody can ask for its frame, so it must not show that an anonymous mark and a signed one are by the same person.

import { resolveRootId } from './canvases.js';
import { isSpaceFace, spacePoints, viewOf } from './space-strokes.js';
import { decodePoints } from '../public/shared/codec.js';

export const SIZES = Object.freeze(['mark', 'part', 'drawing']);

const SPAN_MS = 30 * 60 * 1000;
const MAX_POINTS = 64; // of one mark; enough to tell whether two marks touch
const MAX_WORK = 15_000_000; // distances measured for one tap, about 50 ms; after that the boxes decide
const WASH = 6; // a mark this many times as wide as another one is large is the ground below it

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

// { pts: [x, y, z, ...], box, width, size }, or null for a mark that cannot be read
function shapeOf(row, inSpace) {
  let all;
  try {
    all = inSpace ? spacePoints(row) : decodePoints(row.pts, row.ox, row.oy, row.q).flatMap((p) => [p.x, p.y, 0]);
  } catch { return null; }
  const n = all.length / 3;
  if (n < 1) return null;
  const pts = [];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const take = Math.min(n, MAX_POINTS);
  for (let i = 0; i < take; i++) {
    const at = take === 1 ? 0 : Math.round((i * (n - 1)) / (take - 1));
    for (let k = 0; k < 3; k++) {
      const v = all[at * 3 + k];
      pts.push(v);
      lo[k] = Math.min(lo[k], v);
      hi[k] = Math.max(hi[k], v);
    }
  }
  return { id: row.id, pts, lo, hi, width: row.width, size: Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) + row.width };
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// How far apart two pieces of line come: from point i to point i2 of `p`, and from k to k2 of `q`
function apart(p, i, i2, q, k, k2) {
  const ux = p[i2] - p[i], uy = p[i2 + 1] - p[i + 1], uz = p[i2 + 2] - p[i + 2];
  const vx = q[k2] - q[k], vy = q[k2 + 1] - q[k + 1], vz = q[k2 + 2] - q[k + 2];
  const wx = p[i] - q[k], wy = p[i + 1] - q[k + 1], wz = p[i + 2] - q[k + 2];
  const uu = ux * ux + uy * uy + uz * uz, vv = vx * vx + vy * vy + vz * vz, uv = ux * vx + uy * vy + uz * vz;
  const uw = ux * wx + uy * wy + uz * wz, vw = vx * wx + vy * wy + vz * wz;
  const det = uu * vv - uv * uv;
  let s = det > 1e-12 * uu * vv ? clamp01((uv * vw - uw * vv) / det) : 0;
  let t = vv > 0 ? (uv * s + vw) / vv : 0;
  if (t < 0 || t > 1 || vv === 0) {
    t = clamp01(t);
    s = uu > 0 ? clamp01((uv * t - uw) / uu) : 0;
  }
  return Math.hypot(wx + ux * s - vx * t, wy + uy * s - vy * t, wz + uz * s - vz * t);
}

function near({ pts: p }, { pts: q }, gap) {
  for (let i = 0; i === 0 || i + 3 < p.length; i += 3) {
    for (let k = 0; k === 0 || k + 3 < q.length; k += 3) {
      if (apart(p, i, Math.min(i + 3, p.length - 3), q, k, Math.min(k + 3, q.length - 3)) <= gap) return true;
    }
  }
  return false;
}

// Whether the middle of `a` lies inside the line of `b`, closed from its end to its start
function inside(a, b) {
  const at = Math.floor(a.pts.length / 6) * 3;
  const x = a.pts[at], y = a.pts[at + 1];
  const p = b.pts;
  let is = false;
  for (let i = 0, j = p.length - 3; i < p.length; j = i, i += 3) {
    if ((p[i + 1] > y) !== (p[j + 1] > y) && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) is = !is;
  }
  return is;
}

// What holds together with the first of `shapes`
function partOf(seed, shapes, inSpace) {
  const taken = new Set([seed.id]);
  const open = [seed];
  let rest = shapes.filter((s) => s.id !== seed.id);
  let work = 0;
  const joins = (a, b) => {
    const small = Math.min(a.size, b.size), large = Math.max(a.size, b.size);
    if (Math.max(a.width, b.width) > WASH * small) return false;
    // Half of each line, and a gap as between the letters of a word or a dot and its line
    const gap = (a.width + b.width) / 2 + Math.max(small * 0.25, large * 0.08);
    for (let k = 0; k < 3; k++) if (a.lo[k] - gap > b.hi[k] || b.lo[k] - gap > a.hi[k]) return false;
    if (work > MAX_WORK) return true;
    work += (a.pts.length * b.pts.length) / 9;
    return (!inSpace && (inside(a, b) || inside(b, a))) || near(a, b, gap);
  };
  while (open.length > 0 && rest.length > 0) {
    const a = open.pop();
    rest = rest.filter((b) => {
      if (!joins(a, b)) return true;
      taken.add(b.id);
      open.push(b);
      return false;
    });
  }
  return [...taken];
}

export function createDrawingFinder(dbCtx) {
  const { stmts } = dbCtx;

  function around(seed, inSpace) {
    const rows = stmts.listArtistStrokesAround
      .all(seed.canvas_id, seed.painter_key || seed.session_id, seed.created_at - SPAN_MS, seed.created_at + SPAN_MS)
      .filter((r) => r.q <= seed.q * 6 && r.q >= seed.q / 6 && r.author_name === seed.author_name);
    const taken = new Set([seed.id]);
    const spread = (marks, meet) => {
      const open = marks.filter((m) => m.id === seed.id);
      while (open.length > 0) {
        const a = open.pop();
        for (const b of marks) if (!taken.has(b.id) && meet(a, b)) { taken.add(b.id); open.push(b); }
      }
    };
    if (inSpace) {
      spread(rows.map((r) => ({ ...stmts.getSpaceStroke.get(r.id), width: r.width })),
        (a, b) => Math.hypot(a.cx - b.cx, a.cy - b.cy, a.cz - b.cz) <= (a.radius + b.radius) * 1.15);
    } else {
      spread([seed, ...rows.filter((r) => r.id !== seed.id)], (a, b) => {
        const pad = Math.max(Math.max(a.maxx - a.minx, a.maxy - a.miny) * 0.2 + a.width * 1.5, b.width * 1.5);
        return a.maxx + pad >= b.minx && a.minx - pad <= b.maxx && a.maxy + pad >= b.miny && a.miny - pad <= b.maxy;
      });
    }
    return [...taken];
  }

  function within(seed, ids, inSpace) {
    const shapes = dbCtx.marks.byIds(ids)
      .map((r) => shapeOf(inSpace ? { ...r, view: viewOf(stmts.getSpaceStroke.get(r.id)) } : r, inSpace)).filter(Boolean);
    const first = shapes.find((s) => s.id === seed.id);
    return first ? partOf(first, shapes, inSpace) : [seed.id];
  }

  // { canvasId, rootId, ids: { mark, part, drawing } }
  function find(strokeId) {
    const seed = stmts.getStrokeWithBbox.get(Number(strokeId));
    if (!seed || seed.removed_at != null) throw fail(404, 'Mark not found');
    const inSpace = isSpaceFace(stmts.getCanvasById.get(seed.canvas_id).face);
    const rising = (ids) => ids.sort((a, b) => a - b);
    const drawing = rising(around(seed, inSpace));
    return {
      canvasId: seed.canvas_id,
      rootId: resolveRootId(dbCtx, seed.canvas_id),
      ids: { mark: [seed.id], part: rising(within(seed, drawing, inSpace)), drawing },
    };
  }

  return { find };
}
