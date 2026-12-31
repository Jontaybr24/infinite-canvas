// Pure Platonic-solid geometry & orthographic math (X right, Y down, Z away; front normal (0,0,-1)).
export const SOLIDS = Object.freeze(['tetrahedron', 'cube', 'octahedron', 'dodecahedron', 'icosahedron']);
const COUNTS = Object.freeze({ tetrahedron: 4, cube: 6, octahedron: 8, dodecahedron: 12, icosahedron: 20 });
const KEY_RE = /^(tetrahedron|cube|octahedron|dodecahedron|icosahedron)-([1-9][0-9]?)$/;
const PHI = (1 + Math.sqrt(5)) / 2, INV_PHI = 1 / PHI;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const r2 = (x) => Math.round(x * 100) / 100;

function rotFromTo(from, to) {
  const d = dot(from, to);
  if (d > 0.9999999) return (w) => [w[0], w[1], w[2]];
  if (d < -0.9999999) return (w) => [-w[0], w[1], -w[2]];
  const a = cross(from, to), inv = 1 / (1 + d);
  return (w) => {
    const aw = cross(a, w), ad = dot(a, w) * inv;
    return [w[0] * d + aw[0] + a[0] * ad, w[1] * d + aw[1] + a[1] * ad, w[2] * d + aw[2] + a[2] * ad];
  };
}

function makeSpecs() {
  const tv = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]], cv = [], iv = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) cv.push([x, y, z]);
  const ov = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  for (const a of [-1, 1]) for (const b of [-PHI, PHI]) iv.push([0, b, a], [b, a, 0], [a, 0, b]);
  const dv = [...cv];
  for (const a of [-INV_PHI, INV_PHI]) for (const b of [-PHI, PHI]) dv.push([0, a, b], [a, b, 0], [b, 0, a]);
  return {
    tetrahedron: [tv, tv.map((v) => [-v[0], -v[1], -v[2]]), 3, 0],
    cube: [cv, ov, 4, 1],
    octahedron: [ov, cv, 3, 0],
    dodecahedron: [dv, iv, 5, 0],
    icosahedron: [iv, dv, 3, 0],
  };
}

function buildSolid(name, [verts, duals, sides, levelTop]) {
  const raw = duals.map((dn) => {
    const n = norm(dn);
    const vIdx = verts.map((v, i) => [i, dot(v, n)]).sort((a, b) => b[1] - a[1]).slice(0, sides).map((x) => x[0]);
    return { n, vIdx };
  });
  const v1 = verts.map(rotFromTo(raw[0].n, [0, 0, -1]));
  const f0v = raw[0].vIdx[0], th = (levelTop ? Math.PI / 4 : 0) - Math.atan2(v1[f0v][0], -v1[f0v][1]);
  const ct = Math.cos(th), st = Math.sin(th);
  const aligned = v1.map((w) => [w[0] * ct - w[1] * st, w[0] * st + w[1] * ct, w[2]]);
  const f0p = raw[0].vIdx.map((i) => aligned[i]).sort((a, b) => Math.atan2(a[0], -a[1]) - Math.atan2(b[0], -b[1]));
  const ir = Math.hypot((f0p[0][0] + f0p[1][0]) * 0.5, (f0p[0][1] + f0p[1][1]) * 0.5);
  const sc = aligned.map((v) => [v[0] / ir, v[1] / ir, v[2] / ir]);

  const oriented = raw.map((rf) => {
    const pts = rf.vIdx.map((i) => sc[i]), c = [0, 0, 0];
    for (const p of pts) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
    c[0] /= sides; c[1] /= sides; c[2] /= sides;
    const n = norm(c), polar = r2((Math.acos(Math.max(-1, Math.min(1, -n[2]))) * 180) / Math.PI);
    let deg = (Math.atan2(n[0], -n[1]) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    const az = polar < 0.01 || polar > 179.99 ? 0 : (r2(deg) >= 360 ? 0 : r2(deg));
    return { n, c, pts, polar, az };
  }).sort((a, b) => (a.polar - b.polar) || (a.az - b.az));

  const faces = oriented.map((f, index) => {
    const turn = rotFromTo([0, 0, -1], f.n);
    const U = norm(turn([1, 0, 0])), V = norm(turn([0, 1, 0]));
    const poly = f.pts
      .map((p) => [dot([p[0] - f.c[0], p[1] - f.c[1], p[2] - f.c[2]], U), dot([p[0] - f.c[0], p[1] - f.c[1], p[2] - f.c[2]], V)])
      .sort((a, b) => Math.atan2(a[0], -a[1]) - Math.atan2(b[0], -b[1]))
      .map((p) => Object.freeze(p));
    return Object.freeze({
      index, key: index ? `${name}-${index}` : null,
      n: Object.freeze(f.n), U: Object.freeze(U), V: Object.freeze(V), c: Object.freeze(f.c),
      poly: Object.freeze(poly), polar: f.polar, azimuth: f.az,
    });
  });
  return Object.freeze({ name, sides, radius: Math.hypot(...sc[0]), centerDist: Math.hypot(...faces[0].c), faces: Object.freeze(faces) });
}

const SPECS = makeSpecs(), CACHE = Object.create(null);
export const faceCount = (s) => (Object.prototype.hasOwnProperty.call(COUNTS, s) ? COUNTS[s] : 0);
export const getSolid = (s) => (Object.prototype.hasOwnProperty.call(SPECS, s) ? (CACHE[s] || (CACHE[s] = buildSolid(s, SPECS[s]))) : null);
export const faceKey = (s, n) => { const c = faceCount(s); return c && Number.isInteger(n) && n > 0 && n < c ? `${s}-${n}` : null; };
// Every shape has a front canvas of its own (face 0); the center square of the space is the root sheet.
const FRONT_RE = /^(tetrahedron|cube|octahedron|dodecahedron|icosahedron)-front$/;
export const sheetKey = (s, n) => (n === 0 && faceCount(s) ? `${s}-front` : faceKey(s, n));
export function parseFaceKey(key) {
  if (typeof key !== 'string' || !key || key.length > 24) return null;
  const front = FRONT_RE.exec(key);
  if (front) return { solid: front[1], face: 0, key };
  const m = KEY_RE.exec(key);
  if (!m) return null;
  const solid = m[1], face = Number(m[2]);
  return Number.isInteger(face) && face >= 1 && face < COUNTS[solid] ? { solid, face, key } : null;
}

// Strokes of the 3D brush float free of every face; each shape keeps them in a sheet of their own.
const SPACE_RE = /^(flat|tetrahedron|cube|octahedron|dodecahedron|icosahedron)-space$/;
export const spaceKey = (s) => `${s || 'flat'}-space`;
export function parseSpaceKey(key) {
  const m = typeof key === 'string' ? SPACE_RE.exec(key) : null;
  return m ? { solid: m[1], key } : null;
}

export const faceInradiusPx = (vw, vh) => 0.5 * Math.hypot(vw, vh) + 2;
export function fitScale(solidName, vw, vh) {
  const s = typeof solidName === 'string' ? getSolid(solidName) : solidName;
  return s ? (0.46 * Math.min(vw, vh)) / (faceInradiusPx(vw, vh) * s.radius) : 1;
}
export const landingMatrix = ({ U, V, n }) => [U[0], U[1], U[2], V[0], V[1], V[2], -n[0], -n[1], -n[2]];
export const matMulVec = (M, v) => [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2], M[6] * v[0] + M[7] * v[1] + M[8] * v[2]];
export const quatNorm = (q) => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
export const quatMul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export function quatAxisAngle(ax, ay, az, rad) {
  const l = Math.hypot(ax, ay, az);
  if (l < 1e-12 || Math.abs(rad) < 1e-12) return [0, 0, 0, 1];
  const h = rad * 0.5, s = Math.sin(h) / l;
  return [ax * s, ay * s, az * s, Math.cos(h)];
}
export function quatToMat(q) {
  const [x, y, z, w] = quatNorm(q);
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  return [1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy), 2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx), 2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy)];
}
export function matToQuat(M) {
  const tr = M[0] + M[4] + M[8];
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; return quatNorm([(M[7] - M[5]) / s, (M[2] - M[6]) / s, (M[3] - M[1]) / s, 0.25 * s]); }
  if (M[0] > M[4] && M[0] > M[8]) { const s = Math.sqrt(1 + M[0] - M[4] - M[8]) * 2; return quatNorm([0.25 * s, (M[1] + M[3]) / s, (M[2] + M[6]) / s, (M[7] - M[5]) / s]); }
  if (M[4] > M[8]) { const s = Math.sqrt(1 + M[4] - M[0] - M[8]) * 2; return quatNorm([(M[1] + M[3]) / s, 0.25 * s, (M[5] + M[7]) / s, (M[2] - M[6]) / s]); }
  const s = Math.sqrt(1 + M[8] - M[0] - M[4]) * 2;
  return quatNorm([(M[2] + M[6]) / s, (M[5] + M[7]) / s, 0.25 * s, (M[3] - M[1]) / s]);
}
export function quatSlerp(a, b, t) {
  let bx = b[0], by = b[1], bz = b[2], bw = b[3], d = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (d > 0.999995) return quatNorm([a[0] + (bx - a[0]) * t, a[1] + (by - a[1]) * t, a[2] + (bz - a[2]) * t, a[3] + (bw - a[3]) * t]);
  const th = Math.acos(Math.min(1, d)), st = Math.sin(th), w0 = Math.sin((1 - t) * th) / st, w1 = Math.sin(t * th) / st;
  return quatNorm([a[0] * w0 + bx * w1, a[1] * w0 + by * w1, a[2] * w0 + bz * w1, a[3] * w0 + bw * w1]);
}
export function faceTransform(face, M, k, vw, vh) {
  const r = faceInradiusPx(vw, vh), mu = matMulVec(M, face.U), mv = matMulVec(M, face.V), mc = matMulVec(M, face.c);
  return { a: k * mu[0], b: k * mu[1], c: k * mv[0], d: k * mv[1], e: vw * 0.5 + k * r * mc[0], f: vh * 0.5 + k * r * mc[1] };
}
export function flatViewportTransform(face, M, k, vw, vh) {
  const t = faceTransform(face, M, k, vw, vh), cx = vw * 0.5, cy = vh * 0.5;
  return { a: t.a, b: t.b, c: t.c, d: t.d, e: t.e - t.a * cx - t.c * cy, f: t.f - t.b * cx - t.d * cy };
}
export function faceToScreen(u, v, face, M, k, vw, vh) {
  const t = faceTransform(face, M, k, vw, vh);
  return { x: t.a * u + t.c * v + t.e, y: t.b * u + t.d * v + t.f };
}
export function screenToFace(sx, sy, face, M, k, vw, vh) {
  const t = faceTransform(face, M, k, vw, vh), det = t.a * t.d - t.b * t.c;
  if (Math.abs(det) < 1e-12) return null;
  const dx = sx - t.e, dy = sy - t.f;
  return { u: (t.d * dx - t.c * dy) / det, v: (-t.b * dx + t.a * dy) / det };
}
export function pointInPoly(u, v, poly, scale = 1) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0] * scale, yi = poly[i][1] * scale, xj = poly[j][0] * scale, yj = poly[j][1] * scale;
    if (((yi > v) !== (yj > v)) && (u < ((xj - xi) * (v - yi)) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
