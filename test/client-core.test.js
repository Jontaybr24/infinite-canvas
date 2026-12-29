import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildShareUrl,
  createCamera,
  formatCoordsQuery,
  parseCoordsFromSearch,
  WORLD_MAX,
  Z_MAX,
  Z_MIN,
  ZOOM_MAX,
  ZOOM_MIN,
} from '../public/js/camera.js';
import { BRUSHES, drawStrokeToCtx, makeRng } from '../public/shared/brushes/index.js';
import { flattenSmoothPath, resamplePath } from '../public/shared/brushes/rng.js';
import { fillTier, timeTier, formatCountdown } from '../public/js/notices.js';
import { tilePixelRect } from '../public/js/tiles.js';
import { pack16BitRgb, smoothGrid } from '../public/js/bg-smooth.js';
import { collectVisibleEchoes, partitionExcavation } from '../public/js/depth-echoes.js';

function createStubCtx() {
  const ops = [];
  const state = {
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowBlur: 0,
    shadowColor: 'transparent',
  };
  const handler = {
    get(target, prop) {
      if (prop in target) return target[prop];
      return (...args) => {
        ops.push([prop, ...args.map((a) => (typeof a === 'number' ? Math.round(a * 1000) / 1000 : a))]);
      };
    },
    set(target, prop, val) {
      target[prop] = val;
      ops.push(['set', prop, typeof val === 'number' ? Math.round(val * 1000) / 1000 : val]);
      return true;
    },
  };
  return { ctx: new Proxy(state, handler), ops };
}

function walkFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

test('camera starts at (0,0) zoom 1, preserves zoom anchor, clamps bounds, and reports draw hints', () => {
  const cam = createCamera();
  assert.equal(cam.x, 0);
  assert.equal(cam.y, 0);
  assert.equal(cam.zoom, 1);
  assert.equal(cam.canDraw(), true);
  assert.equal(cam.zoomDrawHint(), null);

  const vw = 1000;
  const vh = 800;
  const before = cam.screenToWorld(250, 600, vw, vh);
  cam.zoomAtScreen(2, 250, 600, vw, vh);
  const after = cam.screenToWorld(250, 600, vw, vh);
  assert.ok(Math.abs(before.x - after.x) < 1e-6);
  assert.ok(Math.abs(before.y - after.y) < 1e-6);

  // Round-trip screen -> world -> screen
  const scr = cam.worldToScreen(after.x, after.y, vw, vh);
  assert.ok(Math.abs(scr.x - 250) < 1e-6);
  assert.ok(Math.abs(scr.y - 600) < 1e-6);

  // Zoom out within widened draw range (2^-6) is allowed; past it is blocked
  cam.setView(0, 0, -6);
  assert.equal(cam.canDraw(), true);
  assert.equal(cam.zoomDrawHint(), null);

  // Zoom out past draw limit
  cam.home();
  cam.zoomAtScreen(0.01, vw / 2, vh / 2, vw, vh);
  assert.equal(cam.canDraw(), false);
  assert.equal(cam.zoomDrawHint(), 'Zoom in to draw');

  // Zoom in past draw limit
  cam.home();
  cam.zoomAtScreen(500, vw / 2, vh / 2, vw, vh);
  assert.equal(cam.canDraw(), false);
  assert.equal(cam.zoomDrawHint(), 'Zoom out to draw');

  // Extreme clamps
  cam.zoomAtScreen(1e9, 0, 0, vw, vh);
  assert.equal(cam.zoom, ZOOM_MAX);
  cam.zoomAtScreen(1e-9, 0, 0, vw, vh);
  assert.equal(cam.zoom, ZOOM_MIN);
  cam.panByScreen(-1e15, 0);
  assert.equal(cam.x, WORLD_MAX);
  cam.home();
  assert.equal(cam.x, 0);
  assert.equal(cam.y, 0);
  assert.equal(cam.zoom, 1);
  assert.equal(cam.z, 0);
});

test('3D (x, y, z) coordinate share links round-trip cleanly and bare URLs return null', () => {
  assert.equal(parseCoordsFromSearch(''), null);
  assert.equal(parseCoordsFromSearch('?foo=bar'), null);
  assert.equal(parseCoordsFromSearch('?x=NaN&y=0&z=0'), null);
  assert.equal(parseCoordsFromSearch('?x=Infinity&y=0&z=0'), null);

  // Origin round-trip
  const cam = createCamera();
  const originUrl = buildShareUrl('http://localhost:3001/', cam.getCoords());
  assert.equal(originUrl, 'http://localhost:3001/?x=0&y=0&z=0');
  assert.deepEqual(parseCoordsFromSearch(new URL(originUrl).search), { x: 0, y: 0, z: 0 });

  // Deep zoomed spot on a gallery canvas preserves sub-pixel precision and path
  cam.setView(1245.6789, -892.3456, 8.25);
  assert.ok(Math.abs(cam.z - 8.25) < 1e-9);
  const deepUrl = buildShareUrl('http://localhost:3001/gallery/7', cam.getCoords());
  const parsedUrl = new URL(deepUrl);
  assert.equal(parsedUrl.pathname, '/gallery/7');
  const back = parseCoordsFromSearch(parsedUrl.search);
  assert.ok(Math.abs(back.x - 1245.6789) < 0.001);
  assert.ok(Math.abs(back.y - (-892.3456)) < 0.001);
  assert.ok(Math.abs(back.z - 8.25) < 0.001);

  // Out-of-range coordinates clamp safely
  const clamped = parseCoordsFromSearch(`?x=${WORLD_MAX * 5}&y=${-WORLD_MAX * 5}&z=99`);
  assert.equal(clamped.x, WORLD_MAX);
  assert.equal(clamped.y, -WORLD_MAX);
  assert.equal(clamped.z, Z_MAX);
  const minZ = parseCoordsFromSearch('?z=-99');
  assert.equal(minZ.z, Z_MIN);
  assert.equal(formatCoordsQuery({ x: -0, y: -0, z: -0 }), '?x=0&y=0&z=0');
});

test('all 22 brushes are distinct, draw without throwing, and are deterministic per seed', () => {
  assert.equal(BRUSHES.length, 22);
  const samplePts = [
    { x: 10, y: 10, p: 0.3 },
    { x: 35, y: 22, p: 0.8 },
    { x: 70, y: 18, p: 0.5 },
    { x: 110, y: 40, p: 0.9 },
  ];
  const singlePt = [{ x: 25, y: 25, p: 0.6 }];
  const signatures = new Set();

  for (const brush of BRUSHES) {
    const a = createStubCtx();
    const b = createStubCtx();
    brush.draw(a.ctx, samplePts, { color: '#18181b', opacity: 0.85, width: 12 }, makeRng(987654));
    brush.draw(b.ctx, samplePts, { color: '#18181b', opacity: 0.85, width: 12 }, makeRng(987654));
    assert.ok(a.ops.length > 0, `brush ${brush.id} produced no draw ops`);
    assert.deepEqual(a.ops, b.ops, `brush ${brush.id} was not deterministic`);
    signatures.add(JSON.stringify(a.ops));

    // Single-point tap must also succeed
    const s = createStubCtx();
    brush.draw(s.ctx, singlePt, { color: '#18181b', opacity: 1, width: 8 }, makeRng(42));
    assert.ok(s.ops.length > 0, `brush ${brush.id} single point produced no ops`);

    // Thin screen width (< 1.5 px) fallback path
    const thin = createStubCtx();
    drawStrokeToCtx(thin.ctx, samplePts, { color: '#18181b', opacity: 1, width: 0.8 }, brush.id, 42);
    assert.ok(thin.ops.length > 0);
  }
  assert.equal(signatures.size, 22, 'every brush should produce a distinct drawing');
});

test('fast sparse strokes curve smoothly instead of sharp angular corners', () => {
  const bent = [
    { x: 0, y: 0, p: 0.5 },
    { x: 60, y: 0, p: 0.8 },
    { x: 60, y: 60, p: 0.5 },
  ];

  // Default pen brush emits quadratic curves on 3+ points
  const penStub = createStubCtx();
  drawStrokeToCtx(penStub.ctx, bent, { color: '#18181b', opacity: 1, width: 6 }, 'pen', 1);
  assert.ok(penStub.ops.some((op) => op[0] === 'quadraticCurveTo'), 'pen should use quadraticCurveTo');

  // Thin-stroke fallback (< 1.5 px) also uses quadratic curves
  const thinStub = createStubCtx();
  drawStrokeToCtx(thinStub.ctx, bent, { color: '#18181b', opacity: 1, width: 0.9 }, 'pen', 1);
  assert.ok(thinStub.ops.some((op) => op[0] === 'quadraticCurveTo'), 'thin fallback should use quadraticCurveTo');

  // Resampled curve bends smoothly inside the convex hull (never hits the sharp (60, 0) corner)
  const samples = resamplePath(bent, 4);
  assert.ok(samples.length > 10);
  const minDistToCorner = Math.min(...samples.map((s) => Math.hypot(s.x - 60, s.y - 0)));
  assert.ok(minDistToCorner > 10, `expected smooth curve away from corner, got ${minDistToCorner}`);
  assert.ok(samples.every((s) => s.x >= -1e-6 && s.x <= 60 + 1e-6 && s.y >= -1e-6 && s.y <= 60 + 1e-6));

  // Flattened smooth path subdivides bent segments while preserving exact endpoints
  const flat = flattenSmoothPath(bent);
  assert.ok(flat.length > bent.length);
  assert.deepEqual({ x: flat[0].x, y: flat[0].y }, { x: 0, y: 0 });
  assert.deepEqual({ x: flat[flat.length - 1].x, y: flat[flat.length - 1].y }, { x: 60, y: 60 });
});

test('notice urgency tiers and countdown formatting', () => {
  assert.equal(fillTier(0.89), 0);
  assert.equal(fillTier(0.90), 1);
  assert.equal(fillTier(0.96), 1);
  assert.equal(fillTier(0.97), 2);

  assert.equal(timeTier(25 * 3600_000), 0);
  assert.equal(timeTier(24 * 3600_000), 1);
  assert.equal(timeTier(60 * 60_000), 2);
  assert.equal(timeTier(10 * 60_000), 3);
  assert.equal(timeTier(60_000), 4);

  assert.equal(formatCountdown(3 * 3600_000 + 10 * 60_000), '3 h 10 min');
  assert.equal(formatCountdown(2 * 3600_000), '2 h');
  assert.equal(formatCountdown(4 * 60_000), '4 min');
  assert.equal(formatCountdown(25_000), '25 s');
});

test('tilePixelRect snaps adjacent tiles to exact device pixels with no gaps or overlaps', () => {
  const cam = createCamera();
  for (const dpr of [1, 1.25, 1.5, 2]) {
    for (const z of [0, 0.37, 2.71, 5.13, 8.64]) {
      cam.setView(0.13, -0.29, z);
      const tileWorld = 512 / (2 ** cam.tileZoom());
      const vw = 1281;
      const vh = 721;
      for (let ty = -2; ty <= 1; ty++) {
        for (let tx = -2; tx <= 1; tx++) {
          const cur = tilePixelRect(tx, ty, tileWorld, cam, vw, vh, dpr);
          const right = tilePixelRect(tx + 1, ty, tileWorld, cam, vw, vh, dpr);
          const down = tilePixelRect(tx, ty + 1, tileWorld, cam, vw, vh, dpr);
          assert.ok(Number.isInteger(cur.x) && Number.isInteger(cur.y));
          assert.ok(Number.isInteger(cur.w) && Number.isInteger(cur.h));
          assert.ok(cur.w > 0 && cur.h > 0);
          assert.equal(cur.x + cur.w, right.x);
          assert.equal(cur.y + cur.h, down.y);
        }
      }
    }
  }
});

test('smoothGrid de-steps quantized color plateaus and pack16BitRgb preserves sub-integer precision', () => {
  // Uniform white grid stays exactly 255
  const white = new Float32Array(9 * 5).fill(255);
  smoothGrid(white, 9, 5, 2);
  assert.ok(white.every((v) => v === 255));

  // Quantized 1-LSB step (240 -> 241) becomes a continuous monotonic sub-integer ramp
  const w = 11;
  const h = 5;
  const step = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) step[y * w + x] = x < 5 ? 240 : 241;
  }
  smoothGrid(step, w, h, 2);
  const midRow = 2 * w;
  assert.ok(step[midRow + 4] > 240 && step[midRow + 4] < 241);
  assert.ok(step[midRow + 5] > step[midRow + 4] && step[midRow + 5] < 241);

  // 16-bit hi/lo RGBA packing reconstructs fractional RGB values within 1/256 LSB
  const r = new Float32Array([0, 75.37, 254.82, 255]);
  const g = new Float32Array([0, 128.5, 199.12, 255]);
  const b = new Float32Array([0, 200.91, 12.25, 255]);
  const hi = new Uint8Array(r.length * 4);
  const lo = new Uint8Array(r.length * 4);
  pack16BitRgb(r, g, b, hi, lo);
  for (let i = 0; i < r.length; i++) {
    const rr = hi[i * 4] + lo[i * 4] / 256;
    const gg = hi[i * 4 + 1] + lo[i * 4 + 1] / 256;
    const bb = hi[i * 4 + 2] + lo[i * 4 + 2] / 256;
    assert.ok(Math.abs(rr - r[i]) <= 1 / 256 + 1e-6);
    assert.ok(Math.abs(gg - g[i]) <= 1 / 256 + 1e-6);
    assert.ok(Math.abs(bb - b[i]) <= 1 / 256 + 1e-6);
  }
  // Exact black and white stay spotless
  assert.equal(hi[0], 0);
  assert.equal(lo[0], 0);
  assert.equal(hi[12], 255);
  assert.equal(lo[12], 0);
});

test('partitionExcavation reveals buried finer strokes on zoom-in without affecting normal ink', () => {
  // Single zoomed-in solid ink stroke with nothing underneath -> fast path (untouched!)
  const soloMacro = [{ id: 1, q: 0.125, width: 40, _bbox: { minx: -50, maxx: 50, miny: -50, maxy: 50 } }];
  assert.equal(partitionExcavation(soloMacro, 4).hasBuried, false);

  // Two strokes at the same zoom -> normal chronological order (no excavation)
  const sameZoom = [
    { id: 1, q: 0.125, width: 10, _bbox: { minx: 0, maxx: 50, miny: 0, maxy: 50 } },
    { id: 2, q: 0.125, width: 40, _bbox: { minx: -20, maxx: 70, miny: -20, maxy: 70 } },
  ];
  assert.equal(partitionExcavation(sameZoom, 3).hasBuried, false);

  // Fine stroke (z=+3) buried by newer giant stroke (z=-3) -> emerges when zoomed in to z=0+
  const fine = { id: 10, q: 1 / (8 * 8), width: 0.75, _bbox: { minx: 10, maxx: 20, miny: 10, maxy: 20 } };
  const macro = { id: 20, q: 1 / (8 * 0.125), width: 120, _bbox: { minx: -200, maxx: 200, miny: -200, maxy: 200 } };
  // Still zoomed out near macro's zoom -> macro covers it normally
  assert.equal(partitionExcavation([fine, macro], -2).hasBuried, false);
  // Zoomed in >= 2 levels past macro -> excavation window opens
  const part = partitionExcavation([fine, macro], 1);
  assert.equal(part.hasBuried, true);
  assert.deepEqual(part.macroLayer, [macro]);
  assert.deepEqual(part.fineEmerged, [fine]);
  assert.ok(part.carveStrength > 0.5 && part.carveStrength <= 0.92);

  // collectVisibleEchoes shows glint while buried zoomed out, hides once zoomed in
  const cam = createCamera();
  cam.setView(15, 15, -3);
  const raw = [{ x: 15, y: 15, targetZ: 3, count: 4, buried: true, macroDrawZ: -3 }];
  const shown = collectVisibleEchoes(raw, cam, 1000, 800);
  assert.equal(shown.length, 1);
  cam.setView(15, 15, 1);
  const hiddenOnceOpen = collectVisibleEchoes(raw, cam, 1000, 800);
  assert.equal(hiddenOnceOpen.length, 0);
});

test('no file under public/ mentions admin or theme-color', () => {
  const files = walkFiles(path.resolve('public'));
  assert.ok(files.length > 0);
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    assert.equal(/\badmin\b|\/admin/i.test(text), false, `Found "admin" in ${f}`);
    assert.equal(/theme-color/i.test(text), false, `Found theme-color in ${f}`);
  }
});
