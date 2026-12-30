// Exact 3D Free Roam camera math, face-adjacency graph, and scale/position-relative face transposition.
// Works across Flat + all 4 Platonic solids so artists can view and craft seamless 3D art across nearby faces.

import { getSolid, matMulVec, matToQuat, quatAxisAngle, quatMul, quatNorm, quatSlerp, quatToMat } from './solids.js';

const FLAT_SOLID = Object.freeze({
  name: 'flat',
  radius: Math.SQRT2,
  centerDist: 0,
  inradius: 0,
  faceInradius: 1,
  faces: Object.freeze([
    Object.freeze({
      index: 0,
      c: Object.freeze([0, 0, 0]),
      n: Object.freeze([0, 0, -1]),
      U: Object.freeze([1, 0, 0]),
      V: Object.freeze([0, 1, 0]),
      poly: Object.freeze([[-1, -1], [1, -1], [1, 1], [-1, 1]]),
    }),
  ]),
});

// 1 unit in 3D volume space = 360 world px at z=0.
// Every face plane at draw-zoom `drawZ` sits at radial shell `centerDist * 2^(-drawZ)` along its
// outward normal `n`, so largest drawings (negative drawZ) form the outer faceted surface of the
// shape and smallest drawings (positive drawZ) nest into the center (0, 0, 0).
export const VOLUME_WORLD_UNIT = 360;

export function shapeCenterDist(shape) {
  if (!shape) return 0.35;
  const r = Number(shape.centerDist ?? shape.inradius ?? 0);
  return r > 0 ? r : 0.35;
}

export function volumeShellRadius(solidName, drawZ) {
  const sh = getFreeRoamShape(solidName);
  return shapeCenterDist(sh) * (2 ** (-drawZ));
}

export function strokePointTo3D(face, wx, wy, drawZ, centerDist) {
  const baseR = centerDist > 0 ? centerDist : 0.35;
  const r = baseR * (2 ** (-drawZ));
  const u = wx / VOLUME_WORLD_UNIT;
  const v = wy / VOLUME_WORLD_UNIT;
  return [
    r * face.n[0] + u * face.U[0] + v * face.V[0],
    r * face.n[1] + u * face.U[1] + v * face.V[1],
    r * face.n[2] + u * face.U[2] + v * face.V[2],
  ];
}

export function volume3DToFaceLocal(face, p3, centerDist) {
  const baseR = centerDist > 0 ? centerDist : 0.35;
  const u = v3Dot(p3, face.U);
  const v = v3Dot(p3, face.V);
  const r = Math.max(1e-5, v3Dot(p3, face.n));
  const z = Math.max(-11, Math.min(11, -Math.log2(r / baseR)));
  return { wx: u * VOLUME_WORLD_UNIT, wy: v * VOLUME_WORLD_UNIT, z };
}

// Exact view-space near-plane clip for a 3D segment [a, b]; returns [a', b'] or null if behind near.
export function clipSegmentNear3D(a, b, near) {
  const az = a[2];
  const bz = b[2];
  if (az < near && bz < near) return null;
  if (az >= near && bz >= near) return [a, b];
  const t = (near - az) / (bz - az);
  const mid = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, near];
  return az < near ? [mid, b] : [a, mid];
}

export function getFreeRoamShape(solidName) {
  if (!solidName || solidName === 'flat') return FLAT_SOLID;
  return getSolid(solidName) || FLAT_SOLID;
}

function v3Add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function v3Sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function v3Scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
function v3Dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function v3Dist2(a, b) { const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2]; return dx * dx + dy * dy + dz * dz; }

export function faceLocalTo3D(face, u, v) {
  return [
    face.c[0] + u * face.U[0] + v * face.V[0],
    face.c[1] + u * face.U[1] + v * face.V[1],
    face.c[2] + u * face.U[2] + v * face.V[2],
  ];
}

// Precompute edge-adjacent and vertex-adjacent nearby faces + shared-edge fold geometry for any solid
const adjCache = new Map();
export function getFaceAdjacency(solidName) {
  const key = solidName || 'flat';
  if (adjCache.has(key)) return adjCache.get(key);
  const shape = getFreeRoamShape(key);
  const faces = shape.faces;
  const n = faces.length;
  const verts3D = faces.map((f) => f.poly.map(([u, v]) => faceLocalTo3D(f, u, v)));
  const adj = Array.from({ length: n }, () => ({ edgeNeighbors: [], vertexNeighbors: [] }));

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const shared = [];
      for (let a = 0; a < verts3D[i].length; a++) {
        for (let b = 0; b < verts3D[j].length; b++) {
          if (v3Dist2(verts3D[i][a], verts3D[j][b]) < 1e-6) {
            shared.push({
              p3: verts3D[i][a],
              uvA: faces[i].poly[a],
              uvB: faces[j].poly[b],
            });
          }
        }
      }
      if (shared.length >= 2) {
        const mid3 = v3Scale(v3Add(shared[0].p3, shared[1].p3), 0.5);
        const midUvA = [(shared[0].uvA[0] + shared[1].uvA[0]) * 0.5, (shared[0].uvA[1] + shared[1].uvA[1]) * 0.5];
        const midUvB = [(shared[0].uvB[0] + shared[1].uvB[0]) * 0.5, (shared[0].uvB[1] + shared[1].uvB[1]) * 0.5];
        adj[i].edgeNeighbors.push({ face: j, shared, mid3, midSelfUv: midUvA, midOtherUv: midUvB });
        adj[j].edgeNeighbors.push({ face: i, shared, mid3, midSelfUv: midUvB, midOtherUv: midUvA });
      } else if (shared.length === 1) {
        adj[i].vertexNeighbors.push({ face: j, p3: shared[0].p3, selfUv: shared[0].uvA, otherUv: shared[0].uvB });
        adj[j].vertexNeighbors.push({ face: i, p3: shared[0].p3, selfUv: shared[0].uvB, otherUv: shared[0].uvA });
      }
    }
  }
  adjCache.set(key, adj);
  return adj;
}

// Precompute a single watertight unified 3D mesh (deduplicated vertices + face vertex rings + unique shared edges)
const meshCache = new Map();
export function getUnifiedMesh(solidName) {
  const key = solidName || 'flat';
  if (meshCache.has(key)) return meshCache.get(key);
  const shape = getFreeRoamShape(key);
  const verts3D = [];
  const faceVerts = [];
  const edgeMap = new Map();
  const edges = [];

  const internVert = (p) => {
    for (let i = 0; i < verts3D.length; i++) {
      if (v3Dist2(verts3D[i], p) < 1e-6) return i;
    }
    verts3D.push(p);
    return verts3D.length - 1;
  };

  for (let fi = 0; fi < shape.faces.length; fi++) {
    const f = shape.faces[fi];
    const ring = f.poly.map(([u, v]) => internVert(faceLocalTo3D(f, u, v)));
    faceVerts.push(ring);
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k];
      const b = ring[(k + 1) % ring.length];
      const eKey = a < b ? `${a}:${b}` : `${b}:${a}`;
      const prev = edgeMap.get(eKey);
      if (prev) {
        prev.faceB = fi;
      } else {
        const edge = { a, b, faceA: fi, faceB: -1 };
        edgeMap.set(eKey, edge);
        edges.push(edge);
      }
    }
  }

  const mesh = Object.freeze({ shape, verts3D, faceVerts, edges });
  meshCache.set(key, mesh);
  return mesh;
}

/**
 * Compute each face's 3D placement and 2D world-space texture anchor transposed relative to
 * the drawn scale and position of the active face and its nearby faces.
 *
 * Modes:
 * - 'transposed': Active face is anchored at activeCam (x, y, z). Every nearby face is positioned
 *   and scaled relative to where & at what zoom it was drawn (or seamlessly projected across the
 *   shared dihedral edge at the active scale if no custom camera was saved yet), so artists can
 *   sculpt 3D art across corners at ANY zoom (-12..+12) and ANY position!
 * - 'origin': Every face aligns at its canonical world origin (0, 0) at activeCam.z.
 */
export function computeTransposedFaceTransforms(solidName, activeFaceIdx, activeCam, solidState, mode = 'transposed') {
  const shape = getFreeRoamShape(solidName);
  const faces = shape.faces;
  const adj = getFaceAdjacency(solidName);
  const active = faces[activeFaceIdx] || faces[0];
  const az = activeCam.z ?? 0;
  const ax = activeCam.x ?? 0;
  const ay = activeCam.y ?? 0;
  const activeScale = 2 ** az;

  const edgeNeighborMap = new Map();
  const vertNeighborMap = new Map();
  if (adj[active.index]) {
    for (const en of adj[active.index].edgeNeighbors) edgeNeighborMap.set(en.face, en);
    for (const vn of adj[active.index].vertexNeighbors) vertNeighborMap.set(vn.face, vn);
  }

  return faces.map((f) => {
    const fi = f.index;
    const isActive = fi === active.index;
    const edgeInfo = edgeNeighborMap.get(fi) || null;
    const vertInfo = vertNeighborMap.get(fi) || null;
    const ring = isActive ? 0 : edgeInfo ? 1 : vertInfo ? 2 : 3;

    if (mode === 'origin') {
      return {
        faceIndex: fi,
        ring,
        cam: { x: 0, y: 0, z: az },
        scaleRatio: 1,
        center3D: f.c,
        U: f.U,
        V: f.V,
        n: f.n,
        poly: f.poly,
      };
    }

    if (isActive) {
      return {
        faceIndex: fi,
        ring: 0,
        cam: { x: ax, y: ay, z: az },
        scaleRatio: 1,
        center3D: f.c,
        U: f.U,
        V: f.V,
        n: f.n,
        poly: f.poly,
      };
    }

    // Check if the artist has visited/drawn at a specific position & scale on this nearby face
    const hasSaved = solidState && typeof solidState.hasSavedCamera === 'function'
      ? solidState.hasSavedCamera(solidName, fi)
      : false;
    const saved = solidState && typeof solidState.getSavedCamera === 'function'
      ? solidState.getSavedCamera(solidName, fi)
      : { x: 0, y: 0, z: 0 };

    if (hasSaved) {
      // Keep every face welded to the watertight unified 3D solid mesh (zero cracks/floating panels),
      // while transposing each face's artwork at its drawn scale (scaleRatio) and saved (x, y, z) anchor!
      const dz = Math.max(-2, Math.min(2, (saved.z ?? az) - az));
      const scaleRatio = 2 ** (-dz);
      return {
        faceIndex: fi,
        ring,
        cam: { x: saved.x, y: saved.y, z: saved.z },
        scaleRatio,
        center3D: f.c,
        U: f.U,
        V: f.V,
        n: f.n,
        poly: f.poly,
      };
    }

    // No saved camera yet on this nearby face: project the active (ax, ay, az) across the dihedral fold
    // so adjacent faces remain continuously aligned at the artist's working scale & coordinate neighborhood!
    let tx = ax;
    let ty = ay;
    if (edgeInfo) {
      // Express active offset vector in 3D along active face, then project onto neighbor's (U, V) tangent plane
      const activeShift3D = v3Add(v3Scale(active.U, ax), v3Scale(active.V, ay));
      const projU = v3Dot(activeShift3D, f.U);
      const projV = v3Dot(activeShift3D, f.V);
      // Keep the perpendicular fold component aligned symmetrically across the hinge
      tx = Number.isFinite(projU) ? projU : ax;
      ty = Number.isFinite(projV) ? projV : ay;
    }
    return {
      faceIndex: fi,
      ring,
      cam: { x: tx, y: ty, z: Math.log2(activeScale) },
      scaleRatio: 1,
      center3D: f.c,
      U: f.U,
      V: f.V,
      n: f.n,
      poly: f.poly,
    };
  });
}

// 6-DoF Perspective Free-Roam Camera (pos + orientation quaternion)
export function createFreeRoamCamera(solidName, activeFaceIdx = 0) {
  const shape = getFreeRoamShape(solidName);
  const f = shape.faces[activeFaceIdx] || shape.faces[0];
  const baseDist = shape.name === 'flat' ? 2.6 : Math.max(2.6, shape.radius * 2.45);

  const state = {
    // Camera looks along +Z in its local view space; solid faces have outward normal n pointing toward camera (-Z at identity)
    pos: [f.n[0] * baseDist, f.n[1] * baseDist, f.n[2] * baseDist],
    q: [0, 0, 0, 1],
    fovDeg: 52,
    near: 0.04,
    far: 120,
    baseDist,
    pivot: [0, 0, 0],
  };

  function computeFacePose(faceIdx = activeFaceIdx, dist = baseDist) {
    const sh = getFreeRoamShape(solidName);
    const target = sh.faces[faceIdx] || sh.faces[0];
    const d = Math.max(0.0004, Math.min(8192, dist));
    const shellScale = d / baseDist;
    const baseR = shapeCenterDist(sh);
    const shellCenter = [
      target.n[0] * baseR * shellScale,
      target.n[1] * baseR * shellScale,
      target.n[2] * baseR * shellScale,
    ];
    const R = target.U;
    const D = target.V;
    const F = [-target.n[0], -target.n[1], -target.n[2]];
    return {
      faceIndex: target.index,
      pos: [
        shellCenter[0] - F[0] * d,
        shellCenter[1] - F[1] * d,
        shellCenter[2] - F[2] * d,
      ],
      pivot: shellCenter,
      q: matToQuat([R[0], R[1], R[2], D[0], D[1], D[2], F[0], F[1], F[2]]),
      dist: d,
    };
  }

  function setPose(pose) {
    state.pos = [...pose.pos];
    state.pivot = [...pose.pivot];
    state.q = quatNorm(pose.q);
  }

  function slerpPose(fromPose, toPose, t) {
    const u = Math.max(0, Math.min(1, t));
    state.pos = [
      fromPose.pos[0] + (toPose.pos[0] - fromPose.pos[0]) * u,
      fromPose.pos[1] + (toPose.pos[1] - fromPose.pos[1]) * u,
      fromPose.pos[2] + (toPose.pos[2] - fromPose.pos[2]) * u,
    ];
    state.pivot = [
      fromPose.pivot[0] + (toPose.pivot[0] - fromPose.pivot[0]) * u,
      fromPose.pivot[1] + (toPose.pivot[1] - fromPose.pivot[1]) * u,
      fromPose.pivot[2] + (toPose.pivot[2] - fromPose.pivot[2]) * u,
    ];
    state.q = quatSlerp(fromPose.q, toPose.q, u);
  }

  function getPose() {
    return { pos: [...state.pos], pivot: [...state.pivot], q: [...state.q], dist: getDistance() };
  }

  function getDistance() {
    return Math.hypot(
      state.pos[0] - state.pivot[0],
      state.pos[1] - state.pivot[1],
      state.pos[2] - state.pivot[2],
    ) || baseDist;
  }

  function getZoomOffset() {
    return Math.log2(baseDist / Math.max(1e-5, getDistance()));
  }

  // Dynamic near plane proportional to current distance so flying from outer shell (z=-12) to
  // micro center (z=+12) never clips strokes prematurely or loses depth precision.
  function getNear() {
    return Math.max(1e-5, Math.min(state.near, getDistance() * 0.015));
  }

  // Orient camera to face the active face upright from its outward normal (XYZW quaternion convention matching solids.js)
  function resetToFace(faceIdx = activeFaceIdx, dist = baseDist) {
    setPose(computeFacePose(faceIdx, dist));
  }

  function viewMatrix() {
    return quatToMat(state.q);
  }

  function worldToView(p3, M = viewMatrix()) {
    const rel = [p3[0] - state.pos[0], p3[1] - state.pos[1], p3[2] - state.pos[2]];
    return matMulVec(M, rel);
  }

  function projectPoint(p3, vw, vh, M = viewMatrix()) {
    const vp = worldToView(p3, M);
    if (vp[2] <= getNear()) return null;
    const fLen = (Math.min(vw, vh) * 0.5) / Math.tan((state.fovDeg * Math.PI) / 360);
    return {
      sx: vw * 0.5 + (vp[0] / vp[2]) * fLen,
      sy: vh * 0.5 + (vp[1] / vp[2]) * fLen,
      vz: vp[2],
      vp,
    };
  }

  function orbit(dxRad, dyRad) {
    // Orbit camera around state.pivot while rotating orientation smoothly
    const M = viewMatrix();
    // World right = row 0 of M, world down = row 1 of M
    const right = [M[0], M[1], M[2]];
    const down = [M[3], M[4], M[5]];
    const qYaw = quatAxisAngle(down[0], down[1], down[2], dxRad);
    const qPitch = quatAxisAngle(right[0], right[1], right[2], -dyRad);
    const dq = quatNorm(quatMul(qPitch, qYaw));
    // Rotate offset from pivot by inverse of dq (XYZW conjugate = [-x, -y, -z, w])
    const invDq = [-dq[0], -dq[1], -dq[2], dq[3]];
    const rotM = quatToMat(invDq);
    const rel = v3Sub(state.pos, state.pivot);
    const nextRel = matMulVec(rotM, rel);
    state.pos = v3Add(state.pivot, nextRel);
    state.q = quatNorm(quatMul(state.q, dq));
  }

  function roll(rad) {
    const qRoll = quatAxisAngle(0, 0, 1, rad);
    state.q = quatNorm(quatMul(qRoll, state.q));
  }

  function moveLocal(rightAmt, downAmt, forwardAmt) {
    const M = viewMatrix();
    const right = [M[0], M[1], M[2]];
    const down = [M[3], M[4], M[5]];
    const fwd = [M[6], M[7], M[8]];
    for (let i = 0; i < 3; i++) {
      const delta = right[i] * rightAmt + down[i] * downAmt + fwd[i] * forwardAmt;
      state.pos[i] += delta;
      state.pivot[i] += delta;
    }
  }

  function dolly(amount) {
    const M = viewMatrix();
    const fwd = [M[6], M[7], M[8]];
    const dist = getDistance();
    const nextDist = Math.max(0.0004, Math.min(8192, dist * Math.exp(amount)));
    const delta = dist - nextDist;
    for (let i = 0; i < 3; i++) state.pos[i] += fwd[i] * delta;
  }

  function getMostAlignedFace(faceTransforms) {
    const M = viewMatrix();
    // Camera forward vector is row 2 of M; outward face normal points opposite (-fwd) when facing camera
    const fwd = [M[6], M[7], M[8]];
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < faceTransforms.length; i++) {
      const ft = faceTransforms[i];
      const align = -(ft.n[0] * fwd[0] + ft.n[1] * fwd[1] + ft.n[2] * fwd[2]);
      if (align > bestScore) { bestScore = align; bestIdx = ft.faceIndex; }
    }
    return bestIdx;
  }

  // Raycast from screen pixel (sx, sy) against all transposed faces; returns closest hit with local (u, v) and world (wx, wy)
  function pickFaceAt(sx, sy, vw, vh, faceTransforms, rPx) {
    const M = viewMatrix();
    const fLen = (Math.min(vw, vh) * 0.5) / Math.tan((state.fovDeg * Math.PI) / 360);
    // Ray direction in view space -> world space (M is orthonormal, so M^T = M^-1)
    const vx = (sx - vw * 0.5) / fLen;
    const vy = (sy - vh * 0.5) / fLen;
    const vLen = Math.hypot(vx, vy, 1);
    const rvx = vx / vLen, rvy = vy / vLen, rvz = 1 / vLen;
    const dir = [
      M[0] * rvx + M[3] * rvy + M[6] * rvz,
      M[1] * rvx + M[4] * rvy + M[7] * rvz,
      M[2] * rvx + M[5] * rvy + M[8] * rvz,
    ];

    let best = null;
    for (let i = 0; i < faceTransforms.length; i++) {
      const ft = faceTransforms[i];
      const denom = v3Dot(dir, ft.n);
      // Hit front-facing side (ray going against outward normal)
      if (denom >= -1e-6) continue;
      const t = v3Dot(v3Sub(ft.center3D, state.pos), ft.n) / denom;
      if (t <= state.near || (best && t >= best.t)) continue;
      const hit3 = v3Add(state.pos, v3Scale(dir, t));
      const rel = v3Sub(hit3, ft.center3D);
      const uLen2 = v3Dot(ft.U, ft.U) || 1;
      const vLen2 = v3Dot(ft.V, ft.V) || 1;
      const u = v3Dot(rel, ft.U) / uLen2;
      const v = v3Dot(rel, ft.V) / vLen2;
      // Point-in-convex-polygon test in face (u, v) coordinates
      let inside = true;
      const poly = ft.poly;
      let sign = 0;
      for (let k = 0; k < poly.length; k++) {
        const a = poly[k], b = poly[(k + 1) % poly.length];
        const cross = (b[0] - a[0]) * (v - a[1]) - (b[1] - a[1]) * (u - a[0]);
        if (Math.abs(cross) > 1e-7) {
          const s = cross > 0 ? 1 : -1;
          if (sign === 0) sign = s;
          else if (s !== sign) { inside = false; break; }
        }
      }
      if (!inside) continue;
      const fz = 2 ** ft.cam.z;
      const wx = ft.cam.x + (u * rPx) / fz;
      const wy = ft.cam.y + (v * rPx) / fz;
      best = { faceIndex: ft.faceIndex, t, u, v, wx, wy, z: ft.cam.z, hit3 };
    }
    return best;
  }

  resetToFace(activeFaceIdx);

  return {
    state,
    resetToFace,
    computeFacePose,
    getPose,
    setPose,
    slerpPose,
    getDistance,
    getZoomOffset,
    getNear,
    getMostAlignedFace,
    viewMatrix,
    worldToView,
    projectPoint,
    orbit,
    roll,
    moveLocal,
    dolly,
    pickFaceAt,
  };
}
