// The space around the canvases: where shapes float, flights, turning and snapping, the lines inside
// shapes, the 3D brush's directions, and far jumps in zoom.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePoints, toBase64 } from '../public/shared/codec.js';
import { SOLIDS, faceInradiusPx, matMulVec, quatAxisAngle, quatToMat } from '../public/shared/solids.js';
import {
  SHAPES, bodyOf, faceCamera, facing, focusCamera, frontFace, fromScreen, getShape, glideCamera, layoutSpace,
  levelAt, lookRadius, nearestLevels, tilted, toScreen, zoomCameraAt,
} from '../public/shared/space-layout.js';
import { createCamera } from '../public/js/camera.js';
import { createDiveLayer, joinDives } from '../public/js/dive-layer.js';
import { createSolidState } from '../public/js/solid-state.js';
import { createSpaceBrush, planeFor } from '../public/js/space-brush.js';
import { createSpaceView } from '../public/js/space-view.js';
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

test('space view: leave a canvas, turn and snap a shape, unlock it, and land on another canvas', async () => {
  await inBrowser(async ({ stageEl, store }) => {
    let painter = null;
    const canvasIds = [];
    const landed = [];
    const camera = createCamera();
    camera.setView(150, -80, 1);
    const solidState = createSolidState();
    solidState.setRootCanvas({ id: 1, sheets: [{ face: 'icosahedron-7', id: 77 }] });
    const renderer = {
      size: { vw: 1280, vh: 800 }, scheduleDraw() {}, setLiftedRenderer(fn) { painter = fn; }, isNsfwFilterEnabled: () => true,
      getMaxTime: () => null, setCanvasId: (id) => canvasIds.push(id), prefetchView() {},
    };
    const textures = new Proxy({}, { get: () => () => null });
    const view = createSpaceView({ stageEl, camera, renderer, solidState, textures, onChange() {}, onLand: () => landed.push(solidState.activeFaceKey()) });
    let now = performance.now();
    const settle = () => { for (let i = 0; i < 200 && painter; i++) { now += 40; if (!painter(fakeCtx(), 1280, 800, 1, now)) break; } };

    view.showAll();
    assert.equal(view.isOn, true);
    assert.ok(Math.abs(view.camera.s * 1.16 / Math.SQRT2 - faceInradiusPx(1280, 800)) < 1e-6, 'the flight starts exactly at the size of the canvas');
    settle();
    assert.equal(view.focus, null);

    view.focusOn('icosahedron');
    settle();
    assert.equal(view.focus, 'icosahedron');
    const upright = (name, face) => {
      const M = quatToMat(view.turnOf(name));
      const { U, V } = getShape(name).faces[face];
      const [u, v] = [matMulVec(M, U), matMulVec(M, V)];
      return Math.hypot(u[0] - 1, u[1], v[0], v[1] - 1) < 1e-6;
    };
    view.rotate('icosahedron', [0, 1, 0], 1.1);
    view.release('icosahedron', [0, 1, 0], 0.01);
    settle();
    assert.ok(upright('icosahedron', view.faceOf('icosahedron')), 'locked: glides to the nearest face');
    for (const name of SOLIDS) {
      view.focusOn(name);
      settle();
      for (const { index } of getShape(name).faces) {
        view.snapTo(name, index);
        settle();
        assert.ok(upright(name, index), `${name} ${index}`);
      }
    }

    view.setLocked(false);
    assert.equal(store.get('ic-space-lock'), 'off');
    view.rotate('icosahedron', [0, 1, 0], 0.2);
    const kept = view.turnOf('icosahedron');
    view.release('icosahedron');
    settle();
    assert.equal(view.turnOf('icosahedron'), kept, 'unlocked: stays as it was let go');

    view.enter('icosahedron', 7);
    settle();
    assert.equal(view.isOn, false);
    assert.equal(painter, null);
    assert.equal(canvasIds.at(-1), 77);
    assert.deepEqual(landed, ['icosahedron-7']);
    assert.deepEqual([camera.x, camera.y, camera.z], [0, 0, 0], 'at the origin of the new canvas');

    // And back out and in again: the same canvas keeps its view.
    camera.setView(400, 300, 2);
    view.showAll();
    settle();
    view.goBack();
    settle();
    assert.deepEqual([camera.x, camera.y, camera.z], [400, 300, 2]);
    view.destroy();
  });
});

test('3D brush: Shift moves sideways and deeper, Ctrl up and deeper, and the guide ties it to two levels', () => {
  assert.deepEqual([{}, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }].map((e) => planeFor(e, 'xy')), ['xy', 'xz', 'yz', 'yz']);
  const M = quatToMat(quatAxisAngle(0, 1, 0, 0));
  const frame = { name: 'cube', cx: 500, cy: 400, px: 200, M, q: [0, 0, 0, 1], camera: {} };
  const brush = createSpaceBrush({ getFrame: () => frame, getMarks: () => [], onChange() {}, host: { toast() {}, zAxis: () => 'off' } });
  brush.hover({}, 600, 400);
  brush.hover({ shiftKey: true }, 640, 350);
  assert.deepEqual([brush.tip.sx, brush.tip.sy], [640, 400], 'Shift: sideways only');
  assert.equal(brush.depth, 180, 'up on the screen goes away from the person');
  brush.hover({ ctrlKey: true }, 690, 330);
  assert.deepEqual([brush.tip.sx, brush.tip.sy], [640, 380], 'Ctrl: up and down only');
  assert.equal(brush.depth, 360);
  const levels = [];
  brush.paintGuide(fakeCtx(), frame, (_ctx, _name, _M, _px, _cx, _cy, level) => levels.push(level));
  assert.equal(levels.length, 2);
  assert.equal(levels[1], levels[0] * 2);
  brush.resetDepth();
  assert.equal(brush.depth, 0);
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
