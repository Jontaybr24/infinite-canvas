// Turns the strokes of each face into 3D polylines for the fly view, and paints them back to front.

import { decodeRelativeCompact, drawZoomFromQ } from '../shared/codec.js';
import { BRUSH_META_MAP } from '../shared/brushes/meta.js';
import { VOLUME_WORLD_UNIT, clipSegmentNear3D, strokePointTo3D } from '../shared/free-roam-math.js';
import { paintSpaceMark, spaceDepth, spaceStrength } from './space-paint.js';

const BRUSH_ALPHA = Object.freeze({
  highlighter: 0.36, watercolor: 0.56, marker: 0.86, charcoal: 0.78,
  chalk: 0.72, pencil: 0.8, spray: 0.62, stipple: 0.72,
});
const MIN_LINE_PX = 0.75;
const MAX_LINE_PX = 44;
const OFFSCREEN_MARGIN_PX = 60;
const MIN_ALPHA = 0.03;
const ORIGIN_OUTSIDE = 0.4;

const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
const smooth = (t) => { const c = clamp01(t); return c * c * (3 - 2 * c); };

// How far a point on a face lies outside the outline of the solid, in face-inradius units (<= 0 inside).
export function distanceOutsideFace(poly, u, v) {
  let worst = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % poly.length];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let nx = (by - ay) / len, ny = -(bx - ax) / len;
    if (nx * ax + ny * ay < 0) { nx = -nx; ny = -ny; } // outward: the face center is (0, 0)
    const d = nx * (u - ax) + ny * (v - ay);
    if (d > worst) worst = d;
  }
  return worst;
}

export function decodeVolumeStroke(raw, face, centerDist, endZ = null) {
  const reach = BRUSH_META_MAP[raw.brush]?.reach ?? 0.8;
  const dec = decodeRelativeCompact(raw.ptsBytes || raw.pts, raw.ox, raw.oy, raw.q, raw.width, reach);
  const drawZ = Math.log2(drawZoomFromQ(raw.q));
  const lastZ = endZ ?? drawZ;
  const rel = dec.relPts;
  const n = dec.count;
  const p3 = new Float64Array(n * 3);
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) {
    const j = i * 3;
    const zAt = drawZ + (lastZ - drawZ) * (i / Math.max(1, n - 1));
    const pt = strokePointTo3D(face, raw.ox + rel[j], raw.oy + rel[j + 1], zAt, centerDist);
    p3[j] = pt[0]; p3[j + 1] = pt[1]; p3[j + 2] = pt[2];
    cx += pt[0]; cy += pt[1]; cz += pt[2];
  }
  cx /= n; cy /= n; cz /= n;
  let radius = 0;
  for (let i = 0; i < n * 3; i += 3) {
    radius = Math.max(radius, Math.hypot(p3[i] - cx, p3[i + 1] - cy, p3[i + 2] - cz));
  }
  const { U, V } = face;
  const shell = 2 ** drawZ;
  const end = (n - 1) * 3;
  return {
    id: raw.id,
    faceIndex: face.index,
    brush: raw.brush,
    color: raw.color,
    opacity: Math.max(0.05, Math.min(1, (raw.opacity ?? 1) * (BRUSH_ALPHA[raw.brush] ?? 1))),
    width3D: Math.max(1e-6, raw.width / VOLUME_WORLD_UNIT),
    worldWidth: raw.width,
    ox: raw.ox,
    oy: raw.oy,
    ex: raw.ox + rel[end],
    ey: raw.oy + rel[end + 1],
    drawZ,
    t: raw.t ?? null,
    f: raw.f || 0,
    p3,
    count: n,
    cx, cy, cz, radius,
    outside: distanceOutsideFace(
      face.poly,
      (cx * U[0] + cy * U[1] + cz * U[2]) * shell,
      (cx * V[0] + cy * V[1] + cz * V[2]) * shell,
    ),
  };
}

// Joins the slices of one Z-axis stroke into a continuous line that ramps between depths.
export function decodeFaceStrokes(rawStrokes, face, centerDist) {
  const decoded = rawStrokes.map((raw) => decodeVolumeStroke(raw, face, centerDist));
  for (let i = 0; i + 1 < decoded.length; i++) {
    const a = decoded[i];
    const b = decoded[i + 1];
    if (a.brush !== b.brush || a.color !== b.color) continue;
    const dz = Math.abs(b.drawZ - a.drawZ);
    if (dz < 0.06 || dz > 1.2) continue;
    if (Math.hypot(b.ox - a.ex, b.oy - a.ey) > Math.max(a.worldWidth, b.worldWidth) * 3) continue;
    decoded[i] = decodeVolumeStroke(rawStrokes[i], face, centerDist, b.drawZ);
  }
  return decoded;
}

/**
 * Strength (0..1) of a stroke in the whole-solid view, so the shape can be read:
 *  - surfaces the camera has already zoomed past dissolve instead of covering the inside;
 *  - art beyond the outline of its own face is left out, unless the person asks for whole planes.
 *    The Origin face is shared by every solid, so its whole plane always stays in view, only paler;
 *  - whatever is almost touching the camera fades, and the far side is paler than the near side.
 */
export function volumeStrength(s, vz, camDist, zCam, wholePlanes, singleFace = false) {
  let k = 1 - smooth((zCam - s.drawZ - 0.5) / 0.9);
  if (k <= 0) return 0;
  if (!wholePlanes) k *= Math.max(s.faceIndex === 0 ? ORIGIN_OUTSIDE : 0, 1 - smooth((s.outside - 0.05) / 0.45));
  k *= smooth((vz / camDist - 0.12) / 0.3);
  return singleFace ? k : k * (1 - 0.68 * smooth((vz / camDist - 0.85) / 0.75));
}

// A face looked at on its own: only what the camera has zoomed far past, or nearly touches, fades.
function snappedStrength(s, vz, camDist, zCam) {
  return (1 - smooth((zCam - s.drawZ - 1.4) / 1.2)) * smooth((vz / camDist - 0.1) / 0.25);
}

// Projection scratch, reused so that turning creates no garbage.
let sx = new Float64Array(512);
let sy = new Float64Array(512);
let sz = new Float64Array(512);

function paintStroke(ctx, s, view, lineWidth) {
  const { M, pos, near, fLen, halfW, halfH, vw, vh } = view;
  const { p3, count } = s;
  if (count > sx.length) {
    sx = new Float64Array(count * 2); sy = new Float64Array(count * 2); sz = new Float64Array(count * 2);
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let allInFront = true;
  for (let i = 0; i < count; i++) {
    const j = i * 3;
    const x = p3[j] - pos[0], y = p3[j + 1] - pos[1], z = p3[j + 2] - pos[2];
    const vz = M[6] * x + M[7] * y + M[8] * z;
    sz[i] = vz;
    if (vz < near) {
      allInFront = false;
      sx[i] = M[0] * x + M[1] * y + M[2] * z;
      sy[i] = M[3] * x + M[4] * y + M[5] * z;
      continue;
    }
    const inv = fLen / vz;
    const px = halfW + (M[0] * x + M[1] * y + M[2] * z) * inv;
    const py = halfH + (M[3] * x + M[4] * y + M[5] * z) * inv;
    sx[i] = px; sy[i] = py;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  const m = OFFSCREEN_MARGIN_PX;
  if (minX > maxX) return;
  if (allInFront && (maxX < -m || minX > vw + m || maxY < -m || minY > vh + m)) return;

  ctx.beginPath();
  if (count === 1 || (allInFront && maxX - minX < 1 && maxY - minY < 1)) {
    ctx.moveTo(sx[0], sy[0]);
    ctx.lineTo(sx[0] + 0.01, sy[0] + 0.01);
  } else if (allInFront) {
    // Same midpoint curve as the flat view, so round things stay round.
    ctx.moveTo(sx[0], sy[0]);
    for (let i = 1; i < count - 2; i++) {
      ctx.quadraticCurveTo(sx[i], sy[i], (sx[i] + sx[i + 1]) * 0.5, (sy[i] + sy[i + 1]) * 0.5);
    }
    if (count === 2) ctx.lineTo(sx[1], sy[1]);
    else ctx.quadraticCurveTo(sx[count - 2], sy[count - 2], sx[count - 1], sy[count - 1]);
  } else {
    const viewPoint = (i) => (sz[i] < near
      ? [sx[i], sy[i], sz[i]]
      : [((sx[i] - halfW) * sz[i]) / fLen, ((sy[i] - halfH) * sz[i]) / fLen, sz[i]]);
    for (let i = 1; i < count; i++) {
      const cl = clipSegmentNear3D(viewPoint(i - 1), viewPoint(i), near);
      if (!cl) continue;
      ctx.moveTo(halfW + (cl[0][0] / cl[0][2]) * fLen, halfH + (cl[0][1] / cl[0][2]) * fLen);
      ctx.lineTo(halfW + (cl[1][0] / cl[1][2]) * fLen, halfH + (cl[1][1] / cl[1][2]) * fLen);
    }
  }
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

/**
 * Paints every visible stroke of `volumes`, far to near.
 * `panels` are translucent face sheets ({ vz, paint(ctx) }) slotted in at their own depth.
 * `plain` swaps brush textures for simple lines of about the same strength (only while turning on a slow device).
 * `minPx` drops strokes smaller than that on screen (raised while turning on a slow device).
 * `spaceMarks` are the marks of the 3D brush; they fade away with the other faces when one is snapped to.
 */
export function paintVolume(ctx, volumes, view, opts) {
  const { M, pos, near, fLen, camDist, zCam } = view;
  const { snappedFace, otherAlpha, hideFlagged, maxTimeMs, wholePlanes, singleFace, minPx, plain = false, panels = [], spaceMarks = [] } = opts;
  const items = panels.slice();
  for (const [fi, vol] of volumes) {
    const solo = fi === snappedFace;
    if (snappedFace >= 0 && !solo && otherAlpha <= 0.01) continue;
    const faceAlpha = snappedFace >= 0 && !solo ? otherAlpha : 1;
    for (const s of vol.strokes) {
      if (hideFlagged && s.f > 0) continue;
      if (maxTimeMs != null && s.t != null && s.t > maxTimeMs) continue;
      const vz = M[6] * (s.cx - pos[0]) + M[7] * (s.cy - pos[1]) + M[8] * (s.cz - pos[2]);
      if (vz + s.radius < near) continue;
      const refVz = Math.max(near, vz);
      if (((s.radius * 2 + s.width3D) * fLen) / refVz < minPx) continue;
      const alpha = s.opacity * faceAlpha * (solo
        ? snappedStrength(s, vz, camDist, zCam)
        : volumeStrength(s, vz, camDist, zCam, wholePlanes, singleFace));
      if (alpha <= MIN_ALPHA) continue;
      items.push({ s, vz, alpha, lw: Math.max(MIN_LINE_PX, Math.min(MAX_LINE_PX, (s.width3D * fLen) / refVz)) });
    }
  }
  if (otherAlpha > 0.01) {
    for (const m of spaceMarks) {
      if ((hideFlagged && m.f > 0) || (maxTimeMs != null && m.t != null && m.t > maxTimeMs)) continue;
      const vz = spaceDepth(m, view);
      if (vz + m.radius < near) continue;
      const refVz = Math.max(near, vz);
      const lw = (m.width3D * fLen) / refVz;
      if ((m.radius * 2 * fLen) / refVz < minPx) continue;
      const alpha = otherAlpha * spaceStrength(m, vz, view, lw);
      if (alpha > MIN_ALPHA) items.push({ mark: m, vz, alpha, lw });
    }
  }
  items.sort((a, b) => b.vz - a.vz);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const it of items) {
    if (it.paint) { it.paint(ctx); continue; }
    if (it.mark) {
      if (!plain) { paintSpaceMark(ctx, it.mark, view, it.alpha); continue; }
      ctx.globalAlpha = it.alpha * it.mark.opacity * (BRUSH_ALPHA[it.mark.brush] ?? 1);
      ctx.strokeStyle = it.mark.color;
      paintStroke(ctx, it.mark, view, Math.max(0.6, it.lw));
      continue;
    }
    ctx.globalAlpha = it.alpha;
    ctx.strokeStyle = it.s.color;
    paintStroke(ctx, it.s, view, it.lw);
  }
  ctx.restore();
  return items.length;
}
