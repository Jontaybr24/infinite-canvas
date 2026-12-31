// How the open volume is seen: far things are small, a face square in front is its flat canvas, and 3D drawings
// lie in the volume exactly where the flat faces show them, so that nothing moves when a turn lands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { castMark } from '../public/js/face-cast.js';
import { createSpaceBrush, packStroke } from '../public/js/space-brush.js';
import { makeSpaceMark } from '../public/js/space-layer.js';
import { piecesOf } from '../public/js/space-paint.js';
import { formatCoordsQuery, parseCoordsFromSearch } from '../public/js/camera.js';
import { nearStrength, strengthOf } from '../public/js/volume-scene.js';
import { readSpacePart, saveSpacePart } from '../src/space-strokes.js';
import { forEachSmoothQuad } from '../public/shared/brushes/rng.js';
import { decodePoints, fromBase64, validateAndDecodeStroke } from '../public/shared/codec.js';
import { SOLIDS, matMulVec, quatAxisAngle, quatMul, quatToMat } from '../public/shared/solids.js';
import { FACE_UNIT, SHAPES, facing, getShape, tilted } from '../public/shared/space-layout.js';
import { SPACE_UNIT, openViewFromQuery, viewToQuery } from '../public/shared/space-math.js';
import { bendAt, cameraOf, facingOf, frameOfFace, onPlane, onScreen, pieceAt, planeOf, shiftOf, toScreen, underSpot } from '../public/shared/volume-look.js';
import { middleOf, splitByLevel } from '../public/shared/volume-math.js';
import { claimsAround, middleAt } from '../public/shared/claims.js';
import { placeInSpace, readDepths } from '../public/shared/space-math.js';
import { site } from './helpers/claim-site.js';

function lookAt(name, q, { open = 1, face = 0, x = 0, y = 0, k = 0.5, wall = 260 } = {}) {
  return { name, q, M: quatToMat(q), k, wall, open, cx: 640, cy: 400, bend: bendAt(name, wall, open), pivot: { x, y }, mid: middleOf(name, x, y), frame: frameOfFace(name, face), view: { x, y, z: 0 }, lens: 1 };
}
const close = (a, b, eps = 1e-6) => b.every((v, i) => Math.abs(v - a[i]) < eps);

test('what is far is small, and a spot of the screen leads back to the same spot of a wall', () => {
  const l = lookAt('cube', facing('cube', 0));
  const [near, back] = [0, getShape('cube').faces.find((f) => matMulVec(l.M, f.n)[2] > 0.99).index].map((f) => {
    const plane = planeOf(l, getShape('cube').faces[f]);
    const [a, b] = [-1, 1].map((u) => toScreen(l, onPlane(plane, u * l.wall, 0))[0]);
    return Math.abs(b - a);
  });
  assert.ok(near > back * 1.5, 'the wall at the back is in the distance');
  for (const name of SHAPES) {
    const t = lookAt(name, quatMul(quatAxisAngle(0.6, 0.8, 0, 0.7), tilted(name, 0)));
    for (const face of getShape(name).faces) {
      const plane = planeOf(t, face);
      for (const [a, b] of [[0, 0], [90, -130], [-200, 40]]) {
        const [sx, sy, w] = toScreen(t, onPlane(plane, a, b));
        const back2 = underSpot(t, plane, sx, sy);
        if (back2 && w > 0.1) assert.ok(close(back2, [a, b], 1e-6), `${name} ${face.index}`);
        const at = pieceAt(t, plane, a, b);
        const [px, py] = toScreen(t, onPlane(plane, a + 0.01, b));
        assert.ok(close([at.x + 0.01 * at.ux, at.y + 0.01 * at.uy], [px, py], 1e-4));
      }
    }
  }
});

test('every wall is seen from outside or from inside, as the eye really does', () => {
  for (const name of SOLIDS) {
    const l = lookAt(name, tilted(name, 1));
    for (const face of getShape(name).faces) {
      const pts = onScreen(l, face.poly.map(([u, v]) => onPlane(planeOf(l, face), u * l.wall, v * l.wall)));
      assert.equal(pts.length, face.poly.length, 'nothing of the volume is behind the eye');
      const area = pts.reduce((s, [x, y], i) => { const [x2, y2] = pts[(i + 1) % pts.length]; return s + x * y2 - x2 * y; }, 0);
      const first = face.poly.reduce((s, [x, y], i) => { const [x2, y2] = face.poly[(i + 1) % face.poly.length]; return s + x * y2 - x2 * y; }, 0);
      if (Math.abs(area) > 50) assert.equal(facingOf(l, face) > 0, area * first > 0, `${name} ${face.index}`);
    }
  }
});

test('closed, a face is its flat canvas to the pixel', () => {
  for (const name of SOLIDS) {
    for (const face of getShape(name).faces) {
      const l = lookAt(name, facing(name, face.index), { open: 0, face: face.index, x: 130, y: -70, wall: 760 });
      assert.equal(l.bend, 0);
      const [sx, sy] = toScreen(l, onPlane(planeOf(l, face), 50 * l.k, -20 * l.k));
      assert.ok(close([sx, sy], [640 + 50 * l.k, 400 - 20 * l.k]));
      assert.ok(Math.abs(facingOf(l, face) - 1) < 1e-9);
    }
  }
});

const raw = (view, pts, extra = {}) => ({ ...packStroke({ brush: 'pen', color: '#112233', opacity: 1, width: 4, seed: 5, startedAt: 0, zoom: 1, view }, pts, 'cube'), id: 4, ...extra });

test('a 3D drawing lies in the closed volume exactly where the flat face shows it, wherever it belongs to', () => {
  for (const name of SOLIDS) {
    const pts = [{ x: 4100, y: 2950, p: 0.5, z: 0 }, { x: 4160, y: 3020, p: 0.5, z: 30 }];
    for (const a of [undefined, [4000, 3000], [4500.25, 2500.5]]) {
      const stroke = raw({ r: facing(name, 0), d: 40, a }, pts);
      const mark = makeSpaceMark(stroke, pts, [0, 30]);
      for (const face of getShape(name).faces) {
        const l = lookAt(name, facing(name, face.index), { open: 0, face: face.index, x: 3900, y: 3100 });
        const cam = cameraOf(l, SPACE_UNIT, 1280, 800);
        const shift = shiftOf(l, mark.anchor);
        const flat = castMark(stroke, face, name)._pts;
        flat.forEach((p, i) => {
          const v = matMulVec(l.M, [0, 1, 2].map((j) => mark.p3[i * 3 + j] + shift[j] / SPACE_UNIT - cam.pos[j]));
          const k = cam.fLen / v[2];
          // (seen from 65536 units away a point keeps to its place within a tiny bit; more so the further it is off the screen)
          assert.ok(close([cam.halfW + v[0] * k, cam.halfH + v[1] * k], [640 + (p.x - 3900) * l.k, 400 + (p.y - 3100) * l.k], a ? 0.02 : 0.7), `${name} ${face.index} ${a}`);
        });
      }
    }
  }
});

// A brush in the open volume of `l`
function brushIn(l, { marks = [], claims = [] } = {}) {
  const sent = [];
  const { q } = l;
  const frame = () => ({ name: l.name, body: l.name, px: l.k * FACE_UNIT, wall: l.wall, M: l.M, q, mid: l.mid, look: l, camera: cameraOf(l, SPACE_UNIT, 1280, 800) });
  const brush = createSpaceBrush({
    getFrame: frame, getMarks: () => marks, getClaims: () => claims, onChange() {},
    host: { toast() {}, zAxis: () => 'off', getToolState: () => ({ brush: 'pen', color: '#112233', opacity: 1, size: 5 }), onStroke: (s) => sent.push(s) },
  });
  return { brush, sent, line(...spots) { brush.begin({ pressure: 0.5 }, ...spots[0]); for (const [sx, sy, e] of spots.slice(1)) brush.move({ pressure: 0.5, ...e }, () => ({ sx, sy })); brush.finish(); return sent.at(-1); } };
}
// Where a sent stroke is seen in the volume
function seen(l, s) {
  const pts = decodePoints(fromBase64(s.pts), s.ox, s.oy, s.q);
  const m = makeSpaceMark({ ...s, id: 1 }, pts, null);
  const shift = shiftOf(l, m.anchor);
  return pts.map((_, i) => toScreen(l, matMulVec(l.M, [0, 1, 2].map((j) => (m.p3[i * 3 + j] * SPACE_UNIT + shift[j] - l.mid[j]) * l.k))));
}

test('3D brush: paint appears under the pointer in the bent view, and belongs to the place it was painted at', () => {
  const l = lookAt('cube', tilted('cube', 2), { face: 2, x: 5000, y: -3000 });
  const { line } = brushIn(l);
  const s = line([500, 300], [900, 420], [1500, 700]);
  assert.deepEqual(s.view.a, [5000, -3000]);
  const spots = seen(l, s);
  assert.ok(close(spots[0], [500, 300], 0.3) && close(spots.at(-1), [1500, 700], 0.3), JSON.stringify(spots));

  // Next to it, seen from a bit further on: the same drawing, so the same place on every face
  const mark = Object.assign(makeSpaceMark({ ...s, id: 1 }, decodePoints(fromBase64(s.pts), s.ox, s.oy, s.q), null), {});
  const l2 = lookAt('cube', tilted('cube', 2), { face: 2, x: 5100, y: -2950 });
  const next = brushIn(l2, { marks: [mark] }).line([520, 320], [700, 380]);
  assert.deepEqual(next.view.a, [5000, -3000]);
  assert.ok(close(seen(l2, next)[0], [520, 320], 0.3));

  assert.deepEqual(brushIn(lookAt('cube', tilted('cube', 2), { face: 2, x: 90, y: 40 })).line([600, 400], [640, 420]).view.a, [0, 0], 'around the middle of the shape all share one place');
  const claim = { x: 5200, y: -3000, r: 256 };
  assert.deepEqual(brushIn(l, { claims: [claim] }).line([640, 400], [660, 420]).view.a, [5200, -3000], 'a claimed space is a place of its own');
});

test('a claimed space is where the artist sees it, whichever face is in front', () => {
  const claim = { solid: 'cube', x: 5900, y: -3000, r: 256 };
  for (const { index } of getShape('cube').faces) {
    const l = lookAt('cube', facing('cube', index), { face: index, x: 5000, y: -3000 });
    // From far beside it straight through it, at the depth of its middle
    const at = (x) => toScreen(l, [x * l.k, 0, 0]).slice(0, 2);
    const s = brushIn(l).line(at(-300), at(600), at(1300));
    assert.deepEqual(s.view.a, [5000, -3000]);
    const pts = decodePoints(fromBase64(s.pts), s.ox, s.oy, s.q);
    const { xyz } = placeInSpace(pts, s.view, readDepths(s.view, s.q, pts.length));
    assert.equal(claimsAround([claim], xyz, 4, { anchor: s.view.a, faces: [index] }).length, 1, `face ${index}`);
    const off = { ...claim, y: -2000 };
    assert.equal(claimsAround([off], xyz, 4, { anchor: s.view.a, faces: [index] }).length, 0);
  }
  assert.equal(claimsAround([claim], Float64Array.from(middleAt('cube', 5900, -3000)), 1).length, 1);
});

test('a mark that runs into the depth is painted in pieces that lie on its own curve', () => {
  const curve = (pts, step = 0.05) => { const out = []; forEachSmoothQuad(pts, (ax, ay, _a, cx, cy, _c, bx, by) => { for (let t = 0; t <= 1; t += step) out.push([(1 - t) ** 2 * ax + 2 * t * (1 - t) * cx + t * t * bx, (1 - t) ** 2 * ay + 2 * t * (1 - t) * cy + t * t * by]); }); return out; };
  const spots = [[0, 0, 1], [300, 20, 1.02], [420, 300, 1.9], [80, 260, 2], [60, 90, 0.7], [10, 10, 0.72]].map(([x, y, z]) => ({ x, y, z, p: 0.5 }));
  for (const pts of [spots, spots.slice(0, 3), spots.slice(2)]) {
    const whole = curve(pts, 0.002);
    const pieces = piecesOf(pts);
    assert.ok(pieces.length > 3);
    assert.deepEqual([pieces[0].list[0], pieces.at(-1).list.at(-1)], [pts[0], pts.at(-1)]);
    pieces.forEach(({ list }, i) => { if (i) assert.deepEqual(list[0], pieces[i - 1].list.at(-1), 'no gaps'); });
    for (const { list } of pieces) for (const [x, y] of curve(list)) assert.ok(whole.some(([X, Y]) => Math.hypot(X - x, Y - y) < 1.5), 'on the curve');
  }
  assert.equal(piecesOf([{ x: 0, y: 0, p: 1, z: 1 }, { x: 9, y: 0, p: 1, z: 1.01 }]).length, 1);
});

test('the server keeps the place of a new mark, unless it has nothing to do with where the mark is', () => site(async ({ app, canvas, visitor }) => {
  const l = lookAt('cube', tilted('cube', 2), { face: 2, x: 5000, y: -3000 });
  const s = brushIn(l).line([500, 300], [900, 420]);
  const guest = await visitor(null);
  const saved = await guest.draw(s);
  assert.deepEqual(saved.stroke.view.a, [5000, -3000]);
  const far = await guest.draw({ ...s, view: { ...s.view, a: [9e8, 0] } });
  assert.equal(far.status, 201);
  assert.ok(Math.hypot(far.stroke.view.a[0] - 5000, far.stroke.view.a[1] + 3000) < 2000);
  for (const a of ['x', [1], [1, null], { 0: 1 }]) assert.equal((await guest.draw({ ...s, view: { ...s.view, a } })).status, 201);
  assert.ok(canvas.id && app && readSpacePart && saveSpacePart && validateAndDecodeStroke);
}));

test('drawings on the wall are split by zoom level, what was painted over stays below', () => {
  const box = (r, z, w = 0, pts = [-r, 0, r, 0]) => ({ box: { minx: -r, maxx: r, miny: -r, maxy: r }, z, w, pts });
  const old = box(500, -3.2), mid = box(300, -0.8), fresh = box(200, 1.3);
  assert.deepEqual(splitByLevel([old, mid, fresh], 0, 4), [{ z: -2.5, items: [old] }, { z: -0.5, items: [mid] }, { z: 0.5, items: [fresh] }]);
  const cover = box(900, -3.5, 80); // painted across the fresh one later
  assert.deepEqual(splitByLevel([fresh, cover, mid], 0, 4).map((s) => s.items), [[fresh, cover], [mid]]);
  // Zoomed past, they dissolve in front and stay at the back; closed, everything is there
  const l = { view: { z: 3 }, lens: 1, open: 1 };
  assert.equal(nearStrength(2.9, l), 1);
  assert.equal(nearStrength(0.5, l), 0);
  assert.equal(nearStrength(0.5, { ...l, open: 0 }), 1);
  assert.ok(strengthOf(-0.8, 1, false) > 0.8);
  assert.equal(strengthOf(-0.8, 0, false), 0);
});

test('links to the open volume', () => {
  const q = quatMul(quatAxisAngle(0, 1, 0, 0.8), tilted('dodecahedron', 4));
  const link = formatCoordsQuery({ s: 'dodecahedron', f: 4, x: 1200.4, y: -33, z: 1.25, turn: q });
  const at = parseCoordsFromSearch(link);
  const open = openViewFromQuery(link, 'dodecahedron', at);
  assert.ok(close(open.turn, q, 1e-4));
  assert.ok(close([open.x, open.y, open.z], [1200.4, -33, 1.25], 0.06));
  assert.equal(openViewFromQuery(formatCoordsQuery({ s: 'cube', f: 1, x: 1, y: 2, z: 0 }), 'cube', at), null, 'a flat place');
  for (const r of ['1_0_0', '5_0_0_0', 'x_0_0_1', '']) assert.equal(openViewFromQuery(`?x=0&y=0&z=0&r=${r}`, 'cube', at), null);
  const air = viewToQuery('cube', { r: q, d: -90 }, { x: 5, y: 6, z: 0 });
  assert.equal(openViewFromQuery(air, 'cube', parseCoordsFromSearch(air)).view.d, -90);
});
