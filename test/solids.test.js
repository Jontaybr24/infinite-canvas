import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SOLIDS,
  faceCount,
  getSolid,
  faceKey,
  parseFaceKey,
  faceInradiusPx,
  landingMatrix,
  matMulVec,
  quatNorm,
  quatMul,
  quatAxisAngle,
  quatToMat,
  matToQuat,
  quatSlerp,
  pointInPoly,
} from '../public/shared/solids.js';

import {
  createSolidState,
  formatFaceKeyLabel,
  faceNumber,
  faceStep,
  formatFaceLabel,
  parseSolidFromSearch,
} from '../public/js/solid-state.js';
import { onFace, projectFace } from '../public/shared/space-layout.js';
import { createCamera, formatCoordsQuery, parseCoordsFromSearch } from '../public/js/camera.js';

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (v) => Math.hypot(v[0], v[1], v[2]);

function groupPolarAz(solid) {
  const groups = [];
  for (const f of solid.faces) {
    const last = groups[groups.length - 1];
    if (last && last.polar === f.polar) last.az.push(f.azimuth);
    else groups.push({ polar: f.polar, az: [f.azimuth] });
  }
  return groups;
}

test('solids match every Blueprint-3D §4 metric and permanent face order', () => {
  assert.deepEqual([...SOLIDS], ['tetrahedron', 'cube', 'octahedron', 'dodecahedron', 'icosahedron']);

  const expected = {
    tetrahedron: {
      faces: 4, sides: 3, radius: 2.1213, centerDist: 0.7071, maxVisible: 3,
      order: [
        { polar: 0, az: [0] },
        { polar: 109.47, az: [60, 180, 300] },
      ],
    },
    cube: {
      faces: 6, sides: 4, radius: 1.7321, centerDist: 1.0000, maxVisible: 3,
      order: [
        { polar: 0, az: [0] },
        { polar: 90, az: [0, 90, 180, 270] },
        { polar: 180, az: [0] },
      ],
    },
    octahedron: {
      faces: 8, sides: 3, radius: 2.4495, centerDist: 1.4142, maxVisible: 4,
      order: [
        { polar: 0, az: [0] },
        { polar: 70.53, az: [60, 180, 300] },
        { polar: 109.47, az: [0, 120, 240] },
        { polar: 180, az: [0] },
      ],
    },
    dodecahedron: {
      faces: 12, sides: 5, radius: 2.0361, centerDist: 1.6180, maxVisible: 6,
      order: [
        { polar: 0, az: [0] },
        { polar: 63.43, az: [36, 108, 180, 252, 324] },
        { polar: 116.57, az: [0, 72, 144, 216, 288] },
        { polar: 180, az: [0] },
      ],
    },
    icosahedron: {
      faces: 20, sides: 3, radius: 3.2946, centerDist: 2.6180, maxVisible: 10,
      order: [
        { polar: 0, az: [0] },
        { polar: 41.81, az: [60, 180, 300] },
        { polar: 70.53, az: [22.24, 97.76, 142.24, 217.76, 262.24, 337.76] },
        { polar: 109.47, az: [37.76, 82.24, 157.76, 202.24, 277.76, 322.24] },
        { polar: 138.19, az: [0, 120, 240] },
        { polar: 180, az: [0] },
      ],
    },
  };

  for (const name of SOLIDS) {
    const exp = expected[name];
    assert.equal(faceCount(name), exp.faces);
    const s = getSolid(name);
    assert.equal(s.faces.length, exp.faces);
    assert.equal(s.sides, exp.sides);
    assert.ok(Math.abs(s.radius - exp.radius) < 5e-4, `${name} radius=${s.radius}`);
    assert.ok(Math.abs(s.centerDist - exp.centerDist) < 5e-4, `${name} centerDist=${s.centerDist}`);
    assert.deepEqual(groupPolarAz(s), exp.order, `${name} face order`);

    // Verify face 0 is front (0,0,-1) with corner pointing up (cube: top edge level)
    const f0 = s.faces[0];
    assert.ok(Math.abs(f0.n[0]) < 1e-9 && Math.abs(f0.n[1]) < 1e-9 && Math.abs(f0.n[2] + 1) < 1e-9);
    if (name === 'cube') {
      const topCorners = f0.poly.filter((p) => p[1] < 0);
      assert.equal(topCorners.length, 2);
      assert.ok(Math.abs(topCorners[0][1] - topCorners[1][1]) < 1e-9, 'cube top edge level');
    } else {
      const hasTopCorner = f0.poly.some((p) => Math.abs(p[0]) < 1e-9 && p[1] < -1);
      assert.ok(hasTopCorner, `${name} front face has a corner pointing straight up`);
    }

    // Verify max visible faces across 300 deterministic rotations
    let maxVis = 0;
    for (let i = 0; i < 300; i++) {
      const q = quatNorm([
        Math.sin(i * 1.7 + 0.3),
        Math.cos(i * 2.3 + 0.7),
        Math.sin(i * 3.1 + 1.1),
        Math.cos(i * 0.9 + 0.5),
      ]);
      const M = quatToMat(q);
      let vis = 0;
      for (const f of s.faces) {
        if (matMulVec(M, f.n)[2] < -0.01) vis++;
      }
      if (vis > maxVis) maxVis = vis;
    }
    assert.ok(maxVis <= exp.maxVisible, `${name} maxVisible=${maxVis} <= ${exp.maxVisible}`);
  }
});

test('every face frame is orthonormal and satisfies U x V = -n, with back face half-turn about Y', () => {
  for (const name of SOLIDS) {
    const s = getSolid(name);
    for (const f of s.faces) {
      assert.ok(Math.abs(len(f.n) - 1) < 1e-12);
      assert.ok(Math.abs(len(f.U) - 1) < 1e-12);
      assert.ok(Math.abs(len(f.V) - 1) < 1e-12);
      assert.ok(Math.abs(dot(f.U, f.V)) < 1e-12);
      assert.ok(Math.abs(dot(f.U, f.n)) < 1e-12);
      assert.ok(Math.abs(dot(f.V, f.n)) < 1e-12);
      const uxv = cross(f.U, f.V);
      assert.ok(Math.abs(uxv[0] + f.n[0]) < 1e-12);
      assert.ok(Math.abs(uxv[1] + f.n[1]) < 1e-12);
      assert.ok(Math.abs(uxv[2] + f.n[2]) < 1e-12);

      // Face inradius equals 1: every edge midpoint is distance 1 from (0, 0)
      for (let i = 0; i < f.poly.length; i++) {
        const p0 = f.poly[i];
        const p1 = f.poly[(i + 1) % f.poly.length];
        const midDist = Math.hypot((p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5);
        assert.ok(Math.abs(midDist - 1) < 1e-9, `${name} face ${f.index} edge midpoint dist=${midDist}`);
      }

      // Back face (if any) must be a half turn about vertical Y: U=(-1,0,0), V=(0,1,0)
      if (f.n[2] > 0.999) {
        assert.ok(Math.abs(f.U[0] + 1) < 1e-12 && Math.abs(f.U[1]) < 1e-12 && Math.abs(f.U[2]) < 1e-12);
        assert.ok(Math.abs(f.V[0]) < 1e-12 && Math.abs(f.V[1] - 1) < 1e-12 && Math.abs(f.V[2]) < 1e-12);
      }
    }
  }
});

test('face outline contains full viewport at scale 1 for 360x800, 1440x900, and 2560x1080', () => {
  const viewports = [[360, 800], [1440, 900], [2560, 1080]];
  for (const name of SOLIDS) {
    const s = getSolid(name);
    for (const [vw, vh] of viewports) {
      const r = faceInradiusPx(vw, vh);
      const corners = [
        [-vw / 2, -vh / 2],
        [vw / 2, -vh / 2],
        [vw / 2, vh / 2],
        [-vw / 2, vh / 2],
      ];
      for (const f of s.faces) {
        for (const [u, v] of corners) {
          assert.ok(
            pointInPoly(u, v, f.poly, r),
            `${name} face ${f.index} must contain corner (${u},${v}) at ${vw}x${vh}`,
          );
        }
      }
    }
  }
});

test('adjacent faces share both edge corners on screen within 0.01 px across random rotations', () => {
  const vw = 1440, vh = 900;
  for (const name of SOLIDS) {
    const s = getSolid(name);
    const r = faceInradiusPx(vw, vh);

    // Reconstruct each face's 3D vertices to identify shared edges
    const faceVerts3D = s.faces.map((f) =>
      f.poly.map(([pu, pv]) => [
        f.c[0] + pu * f.U[0] + pv * f.V[0],
        f.c[1] + pu * f.U[1] + pv * f.V[1],
        f.c[2] + pu * f.U[2] + pv * f.V[2],
      ]),
    );
    const sharedPairs = [];
    for (let i = 0; i < s.faces.length; i++) {
      for (let j = i + 1; j < s.faces.length; j++) {
        const matches = [];
        for (let vi = 0; vi < faceVerts3D[i].length; vi++) {
          for (let vj = 0; vj < faceVerts3D[j].length; vj++) {
            const a = faceVerts3D[i][vi], b = faceVerts3D[j][vj];
            if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-6) {
              matches.push([vi, vj]);
            }
          }
        }
        if (matches.length === 2) sharedPairs.push({ i, j, matches });
      }
    }
    assert.ok(sharedPairs.length > 0);

    for (let step = 0; step < 30; step++) {
      const q = quatNorm([
        Math.sin(step * 4.1 + 0.2),
        Math.cos(step * 2.7 + 0.9),
        Math.sin(step * 1.9 + 1.5),
        Math.cos(step * 3.3 + 0.4),
      ]);
      const M = quatToMat(q);
      for (const { i, j, matches } of sharedPairs) {
        for (const [vi, vj] of matches) {
          const pi = s.faces[i].poly[vi];
          const pj = s.faces[j].poly[vj];
          const spot = ([u, v], face) => {
            const at = projectFace(face, M, r, vw / 2, vh / 2);
            return [at.x + u * at.ux + v * at.vx, at.y + u * at.uy + v * at.vy];
          };
          const si = spot(pi, s.faces[i]);
          const sj = spot(pj, s.faces[j]);
          const dist = Math.hypot(si[0] - sj[0], si[1] - sj[1]);
          assert.ok(dist < 0.01, `${name} seam (${i},${j}) gap ${dist}px`);
        }
      }
    }
  }
});

test('a face in front lies flat within 1e-9, screen<->face round-trips, and back-face half turn has no jump', () => {
  const vw = 1440, vh = 900;
  for (const name of SOLIDS) {
    const s = getSolid(name);
    for (const f of s.faces) {
      const M = landingMatrix(f);
      const q = matToQuat(M);
      const Mq = quatToMat(q);
      for (let i = 0; i < 9; i++) {
        assert.ok(Math.abs(M[i] - Mq[i]) < 1e-9, `${name} face ${f.index} mat<->quat mismatch`);
      }
      const flat = projectFace(f, Mq, 1, 0, 0);
      const wanted = { x: 0, y: 0, ux: 1, uy: 0, vx: 0, vy: 1, facing: 1 };
      for (const [part, value] of Object.entries(wanted)) assert.ok(Math.abs(flat[part] - value) < 1e-9, `${name} face ${f.index} ${part}`);

      // Round trip screen -> face -> screen at a tilted angle
      const tiltM = quatToMat(quatMul(quatAxisAngle(0.4, 0.9, -0.2, 0.55), q));
      const at = projectFace(f, tiltM, 310, vw / 2, vh / 2);
      const [u, v] = onFace(at, 612.5, 418.25);
      assert.ok(Math.hypot(at.x + u * at.ux + v * at.vx - 612.5, at.y + u * at.uy + v * at.vy - 418.25) < 1e-9);
    }
  }

  // Smooth continuous sweep around vertical Y axis past 180 deg back face (no jump!)
  const cube = getSolid('cube');
  const qBack = matToQuat(landingMatrix(cube.faces[5]));
  let prevM = null;
  for (let deg = 170; deg <= 190; deg += 1) {
    const q = quatAxisAngle(0, 1, 0, (deg * Math.PI) / 180);
    const M = quatToMat(q);
    if (prevM) {
      let maxDiff = 0;
      for (let i = 0; i < 9; i++) maxDiff = Math.max(maxDiff, Math.abs(M[i] - prevM[i]));
      assert.ok(maxDiff < 0.03, `jump detected at ${deg} deg: maxDiff=${maxDiff}`);
    }
    if (deg === 180) {
      const Mback = quatToMat(qBack);
      for (let i = 0; i < 9; i++) assert.ok(Math.abs(M[i] - Mback[i]) < 1e-9);
    }
    prevM = M;
  }

  // Slerp from front to back stays unit-length and monotonic with zero discontinuity
  const qFront = matToQuat(landingMatrix(cube.faces[0]));
  let prevPos = null;
  for (let step = 0; step <= 20; step++) {
    const qs = quatSlerp(qFront, qBack, step / 20);
    const Ms = quatToMat(qs);
    const p = matMulVec(Ms, [0, 0, -1]);
    if (prevPos) {
      const d = Math.hypot(p[0] - prevPos[0], p[1] - prevPos[1], p[2] - prevPos[2]);
      assert.ok(d < 0.2, `slerp jump at step ${step}: d=${d}`);
    }
    prevPos = p;
  }
});

test('parseFaceKey and faceKey enforce strict allowlist', () => {
  assert.equal(faceKey('cube', 0), null);
  assert.equal(faceKey('cube', 1), 'cube-1');
  assert.equal(faceKey('cube', 5), 'cube-5');
  assert.equal(faceKey('cube', 6), null);
  assert.equal(faceKey('icosahedron', 19), 'icosahedron-19');
  assert.equal(faceKey('icosahedron', 20), null);
  assert.equal(faceKey('__proto__', 1), null);
  assert.equal(faceCount('__proto__'), 0);

  assert.deepEqual(parseFaceKey('cube-3'), { solid: 'cube', face: 3, key: 'cube-3' });
  assert.deepEqual(parseFaceKey('tetrahedron-3'), { solid: 'tetrahedron', face: 3, key: 'tetrahedron-3' });
  assert.deepEqual(parseFaceKey('icosahedron-19'), { solid: 'icosahedron', face: 19, key: 'icosahedron-19' });

  const badKeys = [
    '', null, undefined, 123, {},
    'cube-0', 'cube-6', 'cube-01', 'cube--1', 'cube-1.5', 'cube-1 ', ' cube-1',
    'tetrahedron-4', 'octahedron-8', 'dodecahedron-12', 'icosahedron-20',
    'flat-1', 'sphere-1', '__proto__', '__proto__-1', 'constructor-1', 'toString-1',
    'cube-' + '1'.repeat(200), 'a'.repeat(500),
  ];
  for (const bad of badKeys) {
    assert.equal(parseFaceKey(bad), null, `must reject ${String(bad).slice(0, 30)}`);
  }
});

test('solid-state parses ?s=&f= links safely, preserves per-face cameras, and builds share URLs', () => {
  // Bare URL and invalid solid/face fall back to flat
  assert.deepEqual(parseSolidFromSearch(''), { solid: 'flat', face: 0 });
  assert.deepEqual(parseSolidFromSearch('?s=sphere&f=2'), { solid: 'flat', face: 0 });
  assert.deepEqual(parseSolidFromSearch('?s=cube&f=6'), { solid: 'flat', face: 0 });
  assert.deepEqual(parseSolidFromSearch('?s=cube&f=-1'), { solid: 'flat', face: 0 });
  assert.deepEqual(parseSolidFromSearch('?s=cube&f=01'), { solid: 'flat', face: 0 });
  assert.deepEqual(parseSolidFromSearch('?s=cube'), { solid: 'cube', face: 0 });
  assert.deepEqual(parseSolidFromSearch('?s=cube&f=3&x=10&y=-20&z=1.5'), { solid: 'cube', face: 3 });

  // formatCoordsQuery omits s & f for flat, includes both for solids
  assert.equal(formatCoordsQuery({ x: 10, y: -20, z: 0 }), '?x=10&y=-20&z=0');
  assert.equal(formatCoordsQuery({ x: 10, y: -20, z: 0, s: 'flat', f: 0 }), '?x=10&y=-20&z=0');
  assert.equal(formatCoordsQuery({ x: 10, y: -20, z: 1.5, s: 'cube', f: 3 }), '?s=cube&f=3&x=10&y=-20&z=1.5');
  assert.deepEqual(parseCoordsFromSearch('?s=cube&f=3&x=10&y=-20&z=1.5'), { x: 10, y: -20, z: 1.5 });

  // Labels
  assert.equal(formatFaceLabel('flat', 0), '');
  assert.equal(formatFaceLabel('cube', 0), 'Cube · Face 1');
  assert.equal(formatFaceLabel('cube', 2), 'Cube · Face 3');
  assert.equal(formatFaceKeyLabel(null), 'Flat');
  assert.equal(formatFaceKeyLabel('cube-2'), 'Cube · Face 3');

  // Per-face camera memory & sheet map
  const cam = createCamera();
  const st = createSolidState();
  st.setRootCanvas({ id: 10, sheets: [{ face: 'cube-2', id: 42, strokeCount: 3 }] });
  assert.equal(st.solid, 'flat');
  assert.equal(st.activeSheetId(), 10);

  // The front of the cube is a canvas of its own: own view, and no sheet until somebody draws on it
  cam.setView(150, -80, 2);
  st.setSolid('cube', cam, 0);
  assert.deepEqual([cam.x, cam.y, cam.z], [0, 0, 0]);
  assert.equal(st.activeSheetId(), null);
  assert.equal(st.activeFaceKey(), 'cube-front');
  cam.setView(33, 44, 1);

  // Switch to unvisited face 2 -> starts at (0,0,0), resolves sheet 42
  st.setFace(2, cam);
  assert.equal(cam.x, 0);
  assert.equal(cam.y, 0);
  assert.equal(cam.z, 0);
  assert.equal(st.activeSheetId(), 42);
  assert.equal(st.activeFaceKey(), 'cube-2');

  // Pan on face 2, jump to blank face 3 (sheetId === null), then back to face 2 & face 0
  cam.setView(-55, 77, -1);
  st.setFace(3, cam);
  assert.equal(st.activeSheetId(), null);
  st.registerSheet('cube-3', 99);
  assert.equal(st.activeSheetId(), 99);
  st.setFace(2, cam);
  assert.equal(cam.x, -55);
  assert.equal(cam.y, 77);
  st.setFace(0, cam);
  assert.deepEqual([cam.x, cam.y], [33, 44]);
  st.setSolid('flat', cam, 0);
  assert.deepEqual([cam.x, cam.y, cam.z], [150, -80, 2], 'the flat canvas kept its own view');
  assert.equal(st.activeSheetId(), 10);
});

test('faces are numbered like a spindown die: every number lies beside the one before it', () => {
  for (const name of SOLIDS) {
    const { faces } = getSolid(name);
    const near = (a, b) => a.n[0] * b.n[0] + a.n[1] * b.n[1] + a.n[2] * b.n[2];
    const beside = Math.max(...faces.slice(1).map((f) => near(f, faces[0])));
    const byNumber = [];
    for (const f of faces) byNumber[faceNumber(name, f.index) - 1] = f;
    assert.equal(byNumber.filter(Boolean).length, faces.length, `${name}: every number once`);
    assert.equal(byNumber[0].index, 0, `${name}: 1 is the front`);
    for (let i = 1; i < faces.length; i++) assert.ok(near(byNumber[i - 1], byNumber[i]) > beside - 1e-6, `${name}: ${i} and ${i + 1} share an edge`);
    byNumber.forEach((f, i) => {
      assert.equal(faceStep(name, f.index, 1), byNumber[(i + 1) % faces.length].index);
      assert.equal(faceStep(name, f.index, -1), byNumber[(i + faces.length - 1) % faces.length].index);
    });
  }
});
