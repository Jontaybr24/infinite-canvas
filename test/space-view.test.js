// The space around the canvases: where shapes float, flights, turning and snapping, the lines inside
// shapes, the 3D brush's directions, and far jumps in zoom.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePoints, encodePoints, fromBase64, toBase64 } from '../public/shared/codec.js';
import { SOLIDS, faceInradiusPx, matMulVec, pointInPoly, quatAxisAngle, quatToMat } from '../public/shared/solids.js';
import { cutToShape, depthRange, silhouette } from '../public/shared/shape-bounds.js';
import {
  FACE_UNIT, SHAPES, bodyOf, faceCamera, faceToward, facing, focusCamera, frontFace, fromScreen, getShape, glideCamera, layoutSpace,
  landingCamera, levelAt, lookRadius, nearestLevels, shapeScale, tilted, toScreen, zoomCameraAt,
} from '../public/shared/space-layout.js';
import { planeToSpace } from '../public/shared/space-math.js';
import { createCamera } from '../public/js/camera.js';
import { createDiveLayer, joinDives } from '../public/js/dive-layer.js';
import { createLeaveGuard } from '../public/js/leave-guard.js';
import { createSolidState } from '../public/js/solid-state.js';
import { createSpaceBrush, planeFor } from '../public/js/space-brush.js';
import { createSpaceView } from '../public/js/space-view.js';
import { createVolumeView } from '../public/js/volume-view.js';
import { createTileStore } from '../public/js/tiles.js';

const SCREENS = [[360, 740], [740, 360], [820, 1100], [1280, 800], [2560, 1080]];

// A 2D context that swallows everything and counts what it is asked to do.
function fakeCtx(calls = []) {
  const known = { globalAlpha: 1, calls };
  return new Proxy(known, {
    get(t, k) {
      if (k in t) return t[k];
      return (...args) => {
        calls.push([k, ...args]);
        return k.startsWith('create') ? { addColorStop() {} } : k === 'measureText' ? { width: 40 } : undefined;
      };
    },
    set(t, k, v) { t[k] = v; if (k === 'strokeStyle') calls.push([k, v]); return true; },
  });
}

test('shapes stand around the flat square, fewest faces on top, then clockwise, apart and in sight', () => {
  assert.deepEqual(SOLIDS.map((n) => getShape(n).faces.length), [4, 6, 8, 12, 20]);
  for (const [vw, vh] of SCREENS) {
    const { centers, home } = layoutSpace(vw, vh);
    assert.deepEqual(centers.flat, [0, 0]);
    let before = -1;
    for (const name of SOLIDS) {
      const [x, y] = centers[name];
      const clock = (Math.atan2(x, -y) + Math.PI * 2 + 1e-9) % (Math.PI * 2);
      assert.ok(clock > before, `${name} comes clockwise after the one before at ${vw}x${vh}`);
      before = clock;
    }
    for (const a of SHAPES) {
      const [sx, sy] = toScreen(home, vw, vh, ...centers[a]);
      const r = lookRadius(a) * home.s;
      assert.ok(sx - r >= 0 && sx + r <= vw && sy - r >= 0 && sy + r <= vh, `${a} is in sight at ${vw}x${vh}`);
      for (const b of SHAPES) {
        if (b === 'flat' || a === b) continue;
        const [dx, dy] = [centers[a][0] - centers[b][0], centers[a][1] - centers[b][1]].map(Math.abs);
        // The flat square never turns, so its sides count; everything else can point anywhere
        const side = lookRadius('flat') / Math.SQRT2;
        const gap = a === 'flat'
          ? Math.hypot(Math.max(0, dx - side), Math.max(0, dy - side)) - lookRadius(b)
          : Math.hypot(dx, dy) - lookRadius(a) - lookRadius(b);
        assert.ok(gap > 0, `${a} and ${b} do not touch at ${vw}x${vh}`);
      }
    }
  }
});

test('flights start and end exactly where they should; zooming keeps the spot under the pointer', () => {
  const layout = layoutSpace(1280, 800);
  const a = faceCamera(layout, 'cube', 1280);
  for (const b of [layout.home, focusCamera(layout, 'icosahedron', 1280, 800), { ...a, x: a.x + 3 }]) {
    for (const [t, end] of [[0, a], [1, b]]) {
      const c = glideCamera(a, b, t);
      for (const k of ['x', 'y', 's']) assert.ok(Math.abs(c[k] - end[k]) < 1e-9 * Math.max(1, Math.abs(end[k])), `${k} at ${t}`);
    }
  }
  const zoomed = zoomCameraAt(layout.home, layout.home.s * 3, 1280, 800, 200, 650);
  const [x0, y0] = fromScreen(layout.home, 1280, 800, 200, 650);
  const [x1, y1] = fromScreen(zoomed, 1280, 800, 200, 650);
  assert.ok(Math.hypot(x0 - x1, y0 - y1) < 1e-9);
});

test('every face can be brought to the front, straight or tilted', () => {
  for (const name of SHAPES) {
    for (const { index } of getShape(name).faces) {
      assert.equal(frontFace(name, quatToMat(facing(name, index))), index, `${name} ${index} straight`);
      assert.equal(frontFace(name, quatToMat(tilted(name, index))), index, `${name} ${index} tilted`);
    }
  }
});

test('the two nearest nested shapes surround a point, on one line with the center', () => {
  for (const name of SHAPES) {
    const body = bodyOf(name);
    for (const p of [[0.3, -0.2, 0.1], [2, 1, -3], [0.01, 0.4, 0]]) {
      const near = nearestLevels(body, p);
      assert.ok(near.inner < near.at && near.at <= near.outer * (1 + 1e-6));
      assert.equal(near.outer, near.inner * 2);
      assert.ok(Math.abs(levelAt(body, near.from) - near.inner) < 1e-9 && Math.abs(levelAt(body, near.to) - near.outer) < 1e-9);
    }
    assert.equal(nearestLevels(body, [0, 0, 0]), null, 'no line at the very center');
  }
});

const slice = (id, face, dive, x, zoom, extra = {}) => {
  const q = 1 / (8 * zoom);
  return {
    id, face, dive, brush: 'pen', color: '#00aa00', opacity: 1, width: 6 / zoom, ox: x, oy: 0, q,
    pts: toBase64(encodePoints([{ x, y: 0, p: 0.5 }, { x: x + 20, y: 0, p: 0.5 }], x, 0, q)), ...extra,
  };
};

test('slices of one Z-Axis stroke join into a line that runs into the shape', () => {
  const cube = getShape('cube');
  const lines = joinDives([slice(3, 1, 7, 40, 4), slice(1, 1, 7, 0, 1), slice(2, 1, 7, 20, 2), slice(9, 2, 8, 0, 8)], cube);
  const chain = lines.filter((l) => l.face === 1);
  assert.deepEqual(chain.map((l) => [l.from, l.to]), [[0, 0.5], [0.5, 0.75], [0.75, 0.75]]);
  assert.deepEqual([...chain[0].uv.slice(2)], [...chain[1].uv.slice(0, 2)], 'the next slice starts where the last one ended');
  assert.equal(lines.find((l) => l.face === 2).from, 0, 'another stroke starts on its own face');
  assert.equal(joinDives([slice(1, 1, 7, 9000, 1)], cube).length, 0, 'a stroke beyond the edge of the face stays out');
});

test('lines inside a shape: live strokes arrive, hidden and removed ones are never painted', async () => {
  const solidState = createSolidState();
  solidState.setRootCanvas({ id: 1, sheets: [{ face: 'cube-1', id: 5 }] });
  let loads = 0;
  const strokes = [slice(1, 1, 1, 0, 1, { t: 10 }), slice(2, 1, 2, 0, 1, { t: 10, f: 1, color: '#ff0000' }), slice(3, 1, 3, 0, 1, { t: 99, color: '#0000ff' })];
  const layer = createDiveLayer({ solidState, onChange() {}, load: async () => { loads++; return { ok: true, data: { strokes } }; } });
  layer.want('cube');
  layer.want('cube');
  layer.onLiveEvent('stroke', 5, { stroke: slice(4, 1, 4, 0, 1, { t: 10, color: '#eeee00' }) });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(loads, 1);
  const at = { x: 0, y: 0, ux: 300, uy: 0, vx: 0, vy: 300, dx: 90, dy: 0 };
  const painted = (hidden) => {
    const calls = [];
    layer.paint(fakeCtx(calls), layer.lines('cube'), 1, at, 300, 1, hidden);
    return calls.filter(([k, v]) => k === 'strokeStyle' && v.startsWith('#')).map(([, v]) => v).sort();
  };
  assert.deepEqual(painted((l) => l.f || l.t > 50), ['#00aa00', '#eeee00']);
  layer.onLiveEvent('flags', 5, { updates: [{ id: 2, f: 0 }, { id: 4, f: 1 }] });
  layer.onLiveEvent('remove', 5, { ids: [1] });
  assert.deepEqual(painted((l) => l.f), ['#0000ff', '#ff0000']);
});

// Runs `fn` with just enough of a browser for the space view.
async function inBrowser(fn) {
  const store = new Map();
  const element = () => ({ width: 0, height: 0, style: {}, classList: { add() {} }, remove() {}, after() {}, getContext: () => fakeCtx() });
  const fakes = {
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    document: { createElement: element, documentElement: {} },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  };
  const old = Object.fromEntries(Object.keys(fakes).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, value] of Object.entries(fakes)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  try {
    await fn({ stageEl: Object.assign(element(), { width: 1280, height: 800 }), store });
  } finally {
    for (const [k, d] of Object.entries(old)) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
  }
}

// What the 3D views need from the flat canvas
function fakePage(sheets) {
  const camera = createCamera();
  const solidState = createSolidState();
  solidState.setRootCanvas({ id: 1, sheets });
  const page = { camera, solidState, painter: null, paper: false, canvasIds: [], landed: [], now: performance.now() };
  page.renderer = {
    size: { vw: 1280, vh: 800 }, dpr: 1, scheduleDraw() {}, setLiftedRenderer(fn, paper) { page.painter = fn; page.paper = Boolean(paper); },
    isNsfwFilterEnabled: () => true, getMaxTime: () => null, setCanvasId: (id) => page.canvasIds.push(id), prefetchView() {},
    getStrokesInSight: () => [], takeInk: () => ({}), sampleLuminance: () => 1,
  };
  page.host = {
    camera, solidState, renderer: page.renderer, onChange() {}, getFilter: () => ({ hideFlagged: true, maxTimeMs: null }),
    onLand: () => page.landed.push(solidState.activeFaceKey() || 'flat'), dives: { want() {}, lines: () => [], paint() {} },
  };
  page.frame = (ms = 16) => { page.now += ms; return page.painter && page.painter(fakeCtx(), 1280, 800, 1, page.now); };
  page.settle = () => { for (let i = 0; i < 400 && page.painter; i++) if (!page.frame()) break; };
  return page;
}

test('all shapes: leave a canvas, turn a shape, and land at the middle of the outermost layer of a face', async () => {
  await inBrowser(async ({ stageEl }) => {
    const page = fakePage([{ face: 'icosahedron-7', id: 77, outerZ: -4 }, { face: 'cube-front', id: 80, outerZ: 1.5 }]);
    const { camera, solidState, settle } = page;
    camera.setView(150, -80, 1);
    const units = new Map();
    const textures = new Proxy({}, { get: (_t, k) => (k === 'prepareVisible' ? (shape, list, _s, { unitPx }) => { for (const f of list) units.set(`${shape.name}:${f}`, unitPx(f)); return false; } : () => null) });
    const view = createSpaceView({ ...page.host, stageEl, textures });

    view.showAll();
    assert.equal(view.isOn, true);
    assert.equal(page.paper, false, 'in the dark');
    assert.ok(Math.abs(view.camera.s * 1.16 / Math.SQRT2 - faceInradiusPx(1280, 800)) < 1e-6, 'the flight starts exactly at the size of the canvas');
    settle();
    assert.equal(units.get('cube:0'), FACE_UNIT / 2 ** 1.5, 'a face shows the zoom level of its outermost layer');
    assert.equal(units.get('flat:0'), FACE_UNIT, 'nothing is drawn there');

    // Turned by hand it goes back to the nearest face, seen a little from the side.
    view.rotate('icosahedron', [0, 1, 0], 0.7);
    view.release('icosahedron');
    settle();
    const near = frontFace('icosahedron', quatToMat(view.turnOf('icosahedron')));
    const [a, b] = [view.turnOf('icosahedron'), tilted('icosahedron', near)];
    assert.ok(Math.abs(Math.abs(a.reduce((n, v, i) => n + v * b[i], 0)) - 1) < 1e-6);

    view.enter('icosahedron', 7);
    settle();
    assert.equal(view.isOn, false);
    assert.equal(page.painter, null);
    assert.equal(page.canvasIds.at(-1), 77);
    assert.deepEqual(page.landed, ['icosahedron-7']);
    assert.deepEqual([camera.x, camera.y, camera.z], [0, 0, -4], 'where its picture was');

    // And back out and in again: the same canvas keeps its view.
    camera.setView(400, 300, 2);
    view.showAll();
    settle();
    view.goBack();
    settle();
    assert.deepEqual([camera.x, camera.y, camera.z], [400, 300, 2]);
    view.showAll();
    settle();
    view.enter('cube');
    settle();
    assert.deepEqual([solidState.solid, camera.x, camera.y, Number(camera.z.toFixed(9))], ['cube', 0, 0, 1.5]);

    // A drawing further out than all others moves the picture out too.
    solidState.noteStroke(80, { q: 1 / (8 * 2 ** -3) });
    solidState.noteStroke(80, { q: 1 / (8 * 2 ** 5) });
    assert.equal(solidState.outerZ('cube', 0), -3);
    view.destroy();
  });
});

test('the volume: faces snap inside it at the same X, Y and Z, nothing zooms out, and Origin leads to the first face', async () => {
  await inBrowser(async ({ stageEl }) => {
    const page = fakePage([{ face: 'cube-3', id: 93 }]);
    const { camera, solidState, settle } = page;
    const asked = [];
    const layers = {
      prepare(name, list, at) { asked.push({ name, list, at }); return false; }, ready: () => true, get: () => ({ sheets: [], z: camera.z }), give() {}, clear() {}, refresh() {}, onLiveEvent() {},
    };
    const outs = [];
    const view = createVolumeView({ ...page.host, stageEl, layers, onPastEnd: (f) => outs.push(f) });
    const upright = (name, face) => {
      const M = quatToMat(view.turn);
      const { U, V } = getShape(name).faces[face];
      const [u, v] = [matMulVec(M, U), matMulVec(M, V)];
      return Math.hypot(u[0] - 1, u[1], v[0], v[1] - 1) < 1e-6;
    };

    // From every face to every other, wherever the person is
    for (const name of SOLIDS) {
      solidState.setSolid(name, null, 0);
      camera.setView(400, -300, 2);
      const n = getShape(name).faces.length;
      for (let i = 1; i <= n; i++) {
        view.turnTo(i % n);
        assert.equal(view.isOn, true);
        assert.equal(page.paper, true, 'on the paper of the canvas');
        assert.equal(view.isFree, false);
        let smallest = Infinity;
        for (let k = 0; k < 200 && page.painter; k++) {
          const f = view.frame();
          smallest = Math.min(smallest, f.wall);
          assert.equal(f.px, FACE_UNIT * 4, 'the zoom does not change on the way');
          page.frame();
        }
        assert.ok(smallest >= Math.hypot(1280, 800) / 2, 'the walls never come into the screen');
        assert.equal(view.isOn, false);
        assert.ok(upright(name, i % n), `${name} ${i % n}`);
        assert.equal(solidState.faceIndex, i % n);
        assert.deepEqual([camera.x, camera.y, camera.z], [400, -300, 2]);
      }
    }
    assert.ok(asked.every(({ at }) => at.z === 2 && Math.abs(at.x - 400) < 1e-9 && Math.abs(at.y + 300) < 1e-9), 'all walls show the same place');

    // The last face picked on the way comes next.
    solidState.setSolid('cube', null, 0);
    view.turnTo(5);
    view.turnTo(2);
    view.turnTo(3);
    settle();
    settle();
    assert.equal(solidState.activeFaceKey(), 'cube-3');
    assert.equal(page.canvasIds.at(-1), 93);

    // Free: all of it in sight, stays as it is let go, and a turn never leaves the place.
    view.setFree();
    settle();
    assert.equal(view.isFree, true);
    assert.ok(view.frame().wall * getShape('cube').radius < 440, 'the whole volume is on the screen');
    view.rotate([0, 1, 0], 1);
    const kept = view.turn;
    view.release();
    settle();
    assert.equal(view.turn, kept);
    assert.deepEqual([camera.x, camera.y, camera.z], [400, -300, 2]);
    // The wall in front follows the hand; zooming keeps the spot under the pointer.
    const { U, V, c } = getShape('cube').faces[view.face];
    const spotAt = (sx, sy) => { // where on the canvas of the front wall a point of the screen is
      const f = view.frame();
      const [u, v, m] = [U, V, c].map((a) => matMulVec(f.M, a));
      const k = f.px / FACE_UNIT;
      const dx = sx - f.cx - m[0] * f.wall, dy = sy - f.cy - m[1] * f.wall;
      const det = (u[0] * v[1] - v[0] * u[1]) * k;
      return [camera.x + (dx * v[1] - dy * v[0]) / det, camera.y + (dy * u[0] - dx * u[1]) / det];
    };
    const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6 * Math.max(1, Math.hypot(...p));
    const held = spotAt(600, 380);
    view.pan(35, -20);
    assert.ok(near(held, spotAt(635, 360)));
    // Past the outermost layer it only tells, and stays.
    camera.setView(camera.x, camera.y, -12);
    view.zoom(0.8, 640, 400, true);
    assert.deepEqual(outs, [0.8]);
    assert.equal(view.isFree, true);
    camera.setView(400, -300, 2);
    view.land(1);
    settle();
    assert.deepEqual([solidState.activeFaceKey(), camera.x, camera.y, camera.z], ['cube-1', 400, -300, 2]);

    // Origin: out of this face, around, into the first one at 0, 0, 0.
    assert.equal(view.goOrigin(), true);
    let least = Infinity;
    for (let k = 0; k < 300 && page.painter; k++) { least = Math.min(least, view.frame().wall); page.frame(); }
    assert.ok(least < 330, 'the volume comes into sight on the way');
    assert.deepEqual([solidState.activeFaceKey(), camera.x, camera.y, camera.z], ['cube-front', 0, 0, 0]);
    assert.equal(view.goOrigin(), false, 'already there');

    // A drawing in the air is seen the way its artist did.
    view.lookAt('cube', quatAxisAngle(0, 1, 0, 0.4), { x: 50, y: 20, z: 1, d: -90 });
    const f = view.frame();
    assert.ok(Math.abs(f.at.x - 50) < 1e-9 && Math.abs(f.at.y - 20) < 1e-9 && Math.abs(f.at.d + 90) < 1e-9 && Math.abs(f.px - FACE_UNIT * 2) < 1e-6);
    view.destroy();
    assert.equal(page.painter, null);
  });
});

test('the volume in between: Free picked while it turns, the canvas moved by somebody else, and leaving sideways', async () => {
  await inBrowser(async ({ stageEl }) => {
    const page = fakePage([{ face: 'cube-front', id: 90 }, { face: 'cube-3', id: 93 }]);
    const { camera, solidState, settle } = page;
    const calls = [];
    const layers = { prepare: () => false, ready: () => true, get: () => ({ sheets: [], z: camera.z }), give: (_n, _f, _at, list) => calls.push(`give ${list.length}`), clear() {}, refresh() {}, onLiveEvent() {} };
    // What is in sight is known from the last painting, so the canvas has to be painted first
    let painted = 0;
    page.renderer.takeInk = () => { painted++; return { width: 9 }; };
    page.renderer.getStrokesInSight = () => (painted > 0 ? [{ id: 1, q: 0.125 }] : null);
    const view = createVolumeView({ ...page.host, stageEl, layers });
    solidState.setSolid('cube', null, 0);
    view.turnTo(3);
    assert.deepEqual(calls, ['give 1']);
    page.frame();
    view.setFree();
    assert.equal(view.isFree, false, 'it lands first');
    settle();
    assert.equal(solidState.faceIndex, 3);
    assert.equal(view.isFree, true, 'and opens then');

    // X, Y and Z typed in: the marks in the air come along with the walls
    camera.setView(700, -200, 1);
    page.frame();
    const { at } = view.frame();
    // (one X and Y is one place in the volume, whichever face is in front: the first face says which)
    const { U, V } = getShape('cube').faces[0];
    const M = quatToMat(view.turn);
    const p = [0, 1, 2].map((k) => U[k] * 700 - V[k] * 200);
    assert.ok(Math.hypot(...matMulVec(M, p).map((v, i) => v - [at.x, at.y, at.d][i])) < 1e-6);

    // Out of the volume with another face in front: the flat canvas has to know
    view.show(0);
    settle();
    view.leaveNow();
    assert.equal(solidState.faceIndex, 0);
    assert.equal(page.canvasIds.at(-1), 90);
    view.destroy();
  });
});

test('leaving a canvas takes a second try, and moving around at the outermost layer never leaves', () => {
  let now = 0;
  const seen = [];
  const guard = createLeaveGuard({ onWarn: (on) => seen.push(on ? 'warn' : 'quiet'), onLeave: () => seen.push('left'), clock: () => now });
  for (let i = 0; i < 60; i++) { now += 50; guard.push(0.7); } // one long scroll
  assert.deepEqual(seen, ['warn']);
  now += 500;
  for (let i = 0; i < 30; i++) { now += 16; guard.push(i % 2 ? 0.997 : 0.999); } // two fingers that pan
  assert.deepEqual(seen, ['warn'], 'a wobble is no try');
  now += 500;
  guard.push(0.7);
  assert.deepEqual(seen, ['warn', 'quiet', 'left']);
  now += 500;
  guard.push(0.7);
  assert.equal(seen.at(-1), 'warn', 'and next time it warns again');
  now += 20_000;
  guard.push(0.7);
  assert.equal(seen.filter((s) => s === 'left').length, 1, 'a warning from long ago does not count');
});

test('3D brush: Shift moves sideways and deeper, Ctrl up and deeper, and the guide ties it to two levels', () => {
  assert.deepEqual([{}, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }].map((e) => planeFor(e, 'xy')), ['xy', 'xz', 'yz', 'yz']);
  const M = quatToMat(quatAxisAngle(0, 1, 0, 0));
  const frame = { name: 'cube', body: 'cube', cx: 500, cy: 400, px: 200, wall: 200, at: { x: 0, y: 0, d: 0 }, M, q: [0, 0, 0, 1], camera: {} };
  const brush = createSpaceBrush({ getFrame: () => frame, getMarks: () => [], onChange() {}, host: { toast() {}, zAxis: () => 'off' } });
  brush.hover({}, 600, 400);
  brush.hover({ shiftKey: true }, 640, 350);
  assert.deepEqual([brush.tip.sx, brush.tip.sy], [640, 400], 'Shift: sideways only');
  assert.equal(brush.depth, 0.25, 'up on the screen goes away from the person');
  brush.hover({ ctrlKey: true }, 690, 330);
  assert.deepEqual([brush.tip.sx, brush.tip.sy], [640, 380], 'Ctrl: up and down only');
  assert.equal(brush.depth, 0.5);
  const levels = [];
  brush.paintGuide(fakeCtx(), frame, (_ctx, _name, _M, _px, _cx, _cy, level) => levels.push(level));
  assert.equal(levels.length, 2);
  assert.equal(levels[1], levels[0] * 2);
  brush.resetDepth();
  assert.equal(brush.depth, 0);
});

test('landing on a face puts its picture exactly where its canvas will be', () => {
  const layout = layoutSpace(1280, 800);
  for (const view of [{ x: 0, y: 0, z: 0 }, { x: 200, y: -150, z: 1.5 }, { x: -600, y: 300, z: -1 }]) {
    const cam = landingCamera(layout, 'cube', view);
    const k = 2 ** view.z;
    for (const [wx, wy] of [[0, 0], [300, 100]]) {
      const [cx, cy] = layout.centers.cube;
      const at = toScreen(cam, 1280, 800, cx + (wx / FACE_UNIT) * shapeScale('cube'), cy + (wy / FACE_UNIT) * shapeScale('cube'));
      assert.ok(Math.hypot(at[0] - 640 - (wx - view.x) * k, at[1] - 400 - (wy - view.y) * k) < 1e-6);
    }
  }
  assert.deepEqual(landingCamera(layout, 'cube', { x: 9e6, y: 0, z: 9 }), faceCamera(layout, 'cube', FACE_UNIT), 'no picture that far away');
});

test('the shape ends at its walls: outline, depth along a line of sight, and cut lines', () => {
  for (const name of SHAPES) {
    const M = quatToMat(quatAxisAngle(0.48, 0.6, 0.64, 0.9));
    const hull = silhouette(name, M);
    for (const f of getShape(name).faces) {
      for (const [u, v] of f.poly) {
        const p = matMulVec(M, [0, 1, 2].map((k) => f.c[k] + u * f.U[k] + v * f.V[k]));
        assert.ok(pointInPoly(p[0], p[1], hull, 1 + 1e-6) || hull.some(([x, y]) => Math.hypot(x - p[0], y - p[1]) < 1e-6), `${name}: a corner is outside`);
      }
    }
    let hits = 0;
    for (let x = -1.9; x < 2; x += 0.2) {
      for (let y = -1.9; y < 2; y += 0.2) {
        const range = depthRange(name, M, x, y);
        assert.equal(Boolean(range), pointInPoly(x, y, hull), `${name} at ${x}, ${y}`);
        if (!range) continue;
        hits++;
        for (const d of range) assert.ok(Math.abs(levelAt(bodyOf(name), planeToSpace(M, x, y, d)) - 1) < 1e-6, 'the range ends on the walls');
      }
    }
    assert.ok(hits > 20);
  }
  const line = (...xs) => Float64Array.from(xs.flatMap((x) => [x, 0, 0]));
  assert.equal(cutToShape('cube', line(-0.5, 0.5), [0.2, 0.8]), null, 'inside: untouched');
  const cut = cutToShape('cube', line(0, 2, 2, 0.5), [0, 1, 1, 0]);
  assert.deepEqual([...cut.starts], [1, 0, 1, 0], 'out and in again makes two pieces');
  assert.ok(Math.abs(cut.xyz[3] - 1) < 0.01 && Math.abs(cut.xyz[6] - 1) < 0.01 && Math.abs(cut.p[1] - 0.5) < 0.01);
  assert.equal(cutToShape('cube', line(3, 4), [1, 1]).p.length, 0);
  assert.equal(cutToShape('cube', line(3), [1]).p.length, 0);
});

test('3D brush: lines end at the wall of the shape and start again when the pointer comes back', () => {
  for (const name of ['cube', 'flat']) {
    const frame = { name, body: 'cube', cx: 500, cy: 400, px: 200, wall: 200, at: { x: 0, y: 0, d: 0 }, M: quatToMat([0, 0, 0, 1]), q: [0, 0, 0, 1], camera: { camDist: 1, near: 1 } };
    const sent = [];
    const lines = [];
    const brush = createSpaceBrush({
      getFrame: () => frame, getMarks: () => [], onChange() {},
      host: { toast() {}, zAxis: () => 'off', getToolState: () => ({ brush: 'pen', color: '#112233', opacity: 1, size: 5 }), onStroke: (s, line) => { sent.push(s); lines.push(line); } },
    });
    const at = (sx, sy) => brush.move({ pointerId: 1, pressure: 0.5 }, () => ({ sx, sy }));
    assert.equal(brush.begin({ pointerId: 1, pressure: 0.5 }, 500, 400), true);
    at(600, 410);
    at(900, 420); // 100 px past the wall at 700
    at(900, 300);
    at(650, 300);
    at(560, 310);
    brush.scroll(4000);
    for (let i = 1; i < 30; i++) brush.tick(performance.now() + i * 50);
    assert.ok(brush.depth <= 1, 'scrolling stops at the wall');
    brush.finish();
    assert.equal(sent.length, 2, name);
    const spots = sent.map((s) => decodePoints(fromBase64(s.pts), s.ox, s.oy, s.q));
    assert.ok(spots.flat().every((p) => Math.abs(p.x) <= FACE_UNIT + 1 && Math.abs(p.y) <= FACE_UNIT + 1));
    assert.ok(Math.abs(spots[0].at(-1).x - FACE_UNIT) < 4 && Math.abs(spots[1][0].x - FACE_UNIT) < 4, 'both reach the wall');
    brush.begin({ pointerId: 1, pressure: 0.5 }, 900, 400);
    brush.finish();
    assert.equal(sent.length, 2, 'nothing is painted beside the shape');
    assert.equal(lines[0], lines[1], 'both pieces are undone together');
    brush.begin({ pointerId: 1, pressure: 0.5 }, 100, 400);
    at(900, 400);
    brush.finish();
    assert.equal(sent.length, 3, 'a flick right through the shape is painted');
    const flick = decodePoints(fromBase64(sent[2].pts), sent[2].ox, sent[2].oy, sent[2].q);
    assert.ok(Math.abs(flick[0].x + FACE_UNIT) < 4 && Math.abs(flick.at(-1).x - FACE_UNIT) < 4, 'from wall to wall');
    assert.notEqual(lines[2], lines[0]);
  }
});

test('the volume spinner turns to the neighbor in the pressed direction', () => {
  for (const name of SOLIDS) {
    for (const { index } of getShape(name).faces) {
      for (const axis of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0]]) assert.notEqual(faceToward(name, index, axis), index);
    }
  }
  assert.equal(faceToward('flat', 0, [0, 1, 0]), 0);
});

test('jumping from the deepest zoom to the farthest does not list millions of old tiles', () => {
  const canvas = () => ({ width: 0, height: 0, getContext: () => fakeCtx() });
  const store = createTileStore(null, { fetchTileFn: async () => ({ ok: true, data: { rev: 1, strokes: [], echoes: [], complete: true } }), makeCanvas: canvas });
  store.setCanvasId(1);
  const cam = createCamera();
  const start = performance.now();
  for (const [i, z] of [12, -12, 0, -12, 12].entries()) {
    cam.setView(0, 0, z);
    store.drawVisible(fakeCtx(), cam, 1280, 800, 1, 100 + i * 20, false);
  }
  assert.ok(performance.now() - start < 1500, 'five jumps stay quick');
});
