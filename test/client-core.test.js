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
import { createTileStore, tilePixelRect } from '../public/js/tiles.js';
import { createStrokeStore, packRelativePoints, expandRelativePoints } from '../public/js/stroke-store.js';
import { createRasterPool } from '../public/js/tile-pool.js';
import { planPrefetchTargets } from '../public/js/tile-render.js';
import { pack16BitRgb, smoothGrid } from '../public/js/bg-smooth.js';
import { collectVisibleEchoes, partitionExcavation } from '../public/js/depth-echoes.js';
import {
  computeMacroShiftStrength,
  oklchToSrgb,
  shiftedMacroRgb,
  srgbToOklch,
} from '../public/js/macro-shift.js';
import {
  analyzeStrokesForNsfw,
  getAllFlaggedStrokeIds,
  loadNsfwFilterPref,
  saveNsfwFilterPref,
  splitSfwNsfwLayers,
} from '../public/js/nsfw-filter.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';
import { fitPointsToByteBudget } from '../public/js/input.js';
import { findEraserHits } from '../public/js/eraser.js';
import { normalizeIpForKey } from '../src/auth.js';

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

  // Zoom out within widened draw range (2^-11) is allowed; final ~10% zoom-out is pan-only
  cam.setView(0, 0, -11);
  assert.equal(cam.canDraw(), true);
  assert.equal(cam.zoomDrawHint(), null);

  cam.setView(0, 0, -11.5);
  assert.equal(cam.canDraw(), false);
  assert.equal(cam.zoomDrawHint(), 'Zoom in to draw');

  // Zooming all the way in (2^12) has no drawing restriction
  cam.setView(0, 0, Z_MAX);
  assert.equal(cam.canDraw(), true);
  assert.equal(cam.zoomDrawHint(), null);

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

    // Off-tile clip skip preserves exact RNG sequence across tile boundaries
    const rngFull = makeRng(777);
    const rngClipped = makeRng(777);
    brush.draw(createStubCtx().ctx, samplePts, { color: '#18181b', opacity: 0.85, width: 12 }, rngFull, null);
    brush.draw(
      createStubCtx().ctx,
      samplePts,
      { color: '#18181b', opacity: 0.85, width: 12 },
      rngClipped,
      { minx: 500, maxx: 1000, miny: 500, maxy: 1000 },
    );
    assert.equal(rngFull(), rngClipped(), `brush ${brush.id} off-tile clip drifted RNG state`);
  }
  assert.equal(signatures.size, 22, 'every brush should produce a distinct drawing');

  // Verify O(1) rng.skip(k) matches k sequential calls exactly
  const rSeq = makeRng(123456);
  const rSkip = makeRng(123456);
  for (let i = 0; i < 37; i++) rSeq();
  rSkip.skip(37);
  assert.equal(rSeq(), rSkip());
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

  // Two strokes at the same zoom (even a wide 73px+ brush over thin lines at z=12) -> normal chronological order
  const sameZoom = [
    { id: 1, q: 0.125, width: 10, _bbox: { minx: 0, maxx: 50, miny: 0, maxy: 50 } },
    { id: 2, q: 0.125, width: 40, _bbox: { minx: -20, maxx: 70, miny: -20, maxy: 70 } },
  ];
  assert.equal(partitionExcavation(sameZoom, 3).hasBuried, false);

  const z12Scale = 2 ** 12;
  const sameZoomWide = [
    { id: 711, q: 1 / (8 * z12Scale), width: 14 / z12Scale, color: '#18181b', _bbox: { minx: 577.6, maxx: 577.7, miny: 1497.8, maxy: 1497.9 } },
    { id: 735, q: 1 / (8 * z12Scale), width: 73 / z12Scale, color: '#e6a353', _bbox: { minx: 577.55, maxx: 577.75, miny: 1497.75, maxy: 1497.95 } },
  ];
  assert.equal(partitionExcavation(sameZoomWide, 12).hasBuried, false);

  // Fine stroke (z=+3) buried by newer giant stroke (z=-3) -> emerges when zoomed in to z=0+
  const fine = { id: 10, q: 1 / (8 * 8), width: 0.75, _bbox: { minx: 10, maxx: 20, miny: 10, maxy: 20 } };
  const macro = { id: 20, q: 1 / (8 * 0.125), width: 120, _bbox: { minx: -200, maxx: 200, miny: -200, maxy: 200 } };
  // Still zoomed out near macro's zoom -> macro covers it normally
  assert.equal(partitionExcavation([fine, macro], -2).hasBuried, false);
  // Zoomed in >= 2 levels past macro -> gradient shift opens cleanly
  const part = partitionExcavation([fine, macro], 1);
  assert.equal(part.hasBuried, true);
  assert.deepEqual(part.macroLayer, [macro]);
  assert.deepEqual(part.fineEmerged, [fine]);
  assert.ok(part.carveStrength > 0.5 && part.carveStrength <= 0.92);
  assert.equal(part.macroGroups.length, 1);

  // Larger scale difference produces stronger gradient shift; small scale difference stays subtle
  const smallGap = computeMacroShiftStrength(1.5, 4);
  const medGap = computeMacroShiftStrength(3.5, 4);
  const hugeGap = computeMacroShiftStrength(7.0, 4);
  assert.ok(smallGap > 0 && smallGap < 0.12, `small gap should be subtle, got ${smallGap}`);
  assert.ok(medGap > smallGap * 3, `medium gap should shift more than small gap: ${medGap} vs ${smallGap}`);
  assert.ok(hugeGap > medGap && hugeGap <= 0.92, `huge gap should shift strongly: ${hugeGap}`);

  // OKLCH round-trip and gradient shift contrast separation (black-on-black shifts light & colorful)
  const black = srgbToOklch(24, 24, 27);
  const [rr, gg, bb] = oklchToSrgb(black.L, black.C, black.h);
  assert.ok(Math.abs(rr - 24) <= 1 && Math.abs(gg - 24) <= 1 && Math.abs(bb - 27) <= 1);
  const [sr, sg, sb] = shiftedMacroRgb(black, black.L, 120, -45, 2, hugeGap);
  const shiftedL = srgbToOklch(sr, sg, sb).L;
  assert.ok(shiftedL > 0.55, `black macro covering black micro should shift light, got L=${shiftedL}`);
  // Small scale difference barely alters a colored macro stroke
  const blue = srgbToOklch(59, 130, 246);
  const [br2, bg2, bb2] = shiftedMacroRgb(blue, 0.2, 120, -45, 2, smallGap);
  assert.ok(Math.hypot(br2 - 59, bg2 - 130, bb2 - 246) < 40, 'small scale gap should keep macro near original color');

  // A macro stroke with global `cover` metadata shifts identically even in a tile where the buried
  // drawing is in a neighboring tile (prevents square tile-boundary grid seams!)
  const macroWithCover = {
    id: 20,
    q: 1 / (8 * 0.125),
    width: 120,
    color: '#18181b',
    cover: { fineZ: 3, fineL: 0.15 },
    _bbox: { minx: -2000, maxx: 2000, miny: -2000, maxy: 2000 },
  };
  const soloNeighborTile = partitionExcavation([macroWithCover], 1, 512, 0);
  assert.equal(soloNeighborTile.hasBuried, true);
  assert.equal(soloNeighborTile.macroGroups.length, 1);
  assert.ok(Math.abs(soloNeighborTile.macroGroups[0].strength - part.macroGroups[0].strength) < 1e-6);

  // Even when macro.minx is far outside the tile (-2000), a finer stroke inside the tile still
  // emerges cleanly in front of macro (never pushed behind by spatial-grid clamping!)
  const fineInTile = {
    id: 11,
    q: 1 / (8 * 8),
    width: 0.75,
    color: '#18181b',
    _bbox: { minx: 600, maxx: 620, miny: 50, maxy: 70 },
  };
  const farOriginPart = partitionExcavation([fineInTile, macroWithCover], 1, 512, 0);
  assert.equal(farOriginPart.hasBuried, true);
  assert.deepEqual(farOriginPart.fineEmerged, [fineInTile]);
  assert.deepEqual(farOriginPart.beforeMacro, []);

  // Multi-level nested macros (giant z=-9 covering medium z=-1 covering tiny z=+3):
  // macroGroups MUST draw coarsest-to-finest so the medium stroke sits ON TOP of the giant stroke
  // and never disappears when it becomes a macro itself!
  const tinyNested = { id: 27, q: 1 / (8 * 8), width: 0.9, color: '#7c3aed', _bbox: { minx: 440, maxx: 452, miny: -471, maxy: -412 } };
  const medNested = { id: 30, q: 1 / (8 * 0.56), width: 12.5, color: '#7c3aed', cover: { fineZ: 3, fineL: 0.5 }, _bbox: { minx: 350, maxx: 541, miny: -535, maxy: -360 } };
  const giantNested = { id: 72, q: 1 / (8 * (2 ** -9)), width: 4000, color: '#18181b', cover: { fineZ: 10, fineL: 0.45 }, _bbox: { minx: -50000, maxx: 50000, miny: -50000, maxy: 50000 } };
  const nestedPart = partitionExcavation([tinyNested, medNested, giantNested], 1, 256, -512);
  assert.equal(nestedPart.hasBuried, true);
  assert.equal(nestedPart.macroGroups.length, 2);
  assert.deepEqual(nestedPart.macroGroups[0].strokes.map((s) => s.id), [72], 'giant macro must render first (deepest)');
  assert.deepEqual(nestedPart.macroGroups[1].strokes.map((s) => s.id), [30], 'medium macro must render above giant macro');
  assert.deepEqual(nestedPart.fineEmerged.map((s) => s.id), [27], 'finest drawing renders on top');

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

test('strokeStore deduplicates strokes with compact relative typed arrays and ref-counted release', () => {
  const store = createStrokeStore();
  const ox = 1_048_576.25;
  const oy = -524_288.5;
  const q = 0.125;
  const pts = [
    { x: ox, y: oy, p: 0.4 },
    { x: ox + 42.5, y: oy - 18.25, p: 0.8 },
    { x: ox + 120.75, y: oy + 64.125, p: 0.6 },
  ];
  const raw = {
    id: 77,
    brush: 'pen',
    color: '#111111',
    opacity: 1,
    width: 6,
    seed: 123,
    ox,
    oy,
    q,
    pts: toBase64(encodePoints(pts, ox, oy, q)),
  };

  const r1 = store.retain(raw);
  const r2 = store.retain({ ...raw });
  assert.equal(r1, r2, 'duplicate tile fetches must share one stroke record');
  assert.equal(store.getStats().count, 1);
  assert.ok(r1._relPts instanceof Float32Array);
  assert.equal(r1.pts, undefined, 'base64 pts must not be retained in memory');

  // Relative reconstruction preserves sub-q precision even at large world coordinates
  const expanded = expandRelativePoints(r1._relPts, r1.ox, r1.oy);
  assert.equal(expanded.length, 3);
  assert.ok(Math.abs(expanded[2].x - pts[2].x) < 1e-4);
  assert.ok(Math.abs(expanded[2].y - pts[2].y) < 1e-4);

  // Huge span falls back to Float64Array so precision stays lossless
  const hugePacked = packRelativePoints([{ x: 0, y: 0, p: 0.5 }, { x: 1e7, y: 0, p: 0.5 }], 0, 0, 0.125);
  assert.ok(hugePacked instanceof Float64Array);

  // materializeAll returns _pts for inspection without permanently bloating store record
  const mat = store.materializeAll();
  assert.equal(mat.length, 1);
  assert.equal(mat[0]._pts.length, 3);
  assert.equal(r1._pts, undefined);

  store.release(77);
  assert.equal(store.getStats().count, 1);
  store.release(77);
  assert.equal(store.getStats().count, 0);
  assert.equal(store.getStats().approxBytes, 0);
});

test('rasterPool enforces byte budget, recycles canvases, protects active keys, and zeroes backing on trim', () => {
  let created = 0;
  const makeStubCanvas = (w, h) => {
    created++;
    return { width: w, height: h, _id: created, getContext: () => createStubCtx().ctx };
  };
  // Budget fits exactly 2 tiles of 512x512 (2 MB)
  const tileBytes = 512 * 512 * 4;
  const pool = createRasterPool({ maxBytes: tileBytes * 2, maxIdlePerSize: 1, makeCanvas: makeStubCanvas });

  const c1 = pool.acquireCanvas(512);
  pool.put('1:0:0:0', { key: '1:0:0:0', z: 0, x: 0, y: 0, res: 512, canvas: c1, fadeStart: 0, rev: 1 });
  const c2 = pool.acquireCanvas(512);
  pool.put('1:3:0:0', { key: '1:3:0:0', z: 3, x: 0, y: 0, res: 512, canvas: c2, fadeStart: 0, rev: 1 });
  const c3 = pool.acquireCanvas(512);
  pool.put('1:1:0:0', { key: '1:1:0:0', z: 1, x: 0, y: 0, res: 512, canvas: c3, fadeStart: 0, rev: 1 });

  // Evict preferring |z - currentZ| >= 2 while protecting '1:0:0:0'
  const evicted = pool.evictToBudget(new Set(['1:0:0:0']), 0, 0);
  assert.equal(evicted, 1);
  assert.equal(pool.has('1:3:0:0'), false, 'distant zoom tile should evict first');
  assert.equal(pool.has('1:0:0:0'), true);
  assert.equal(pool.has('1:1:0:0'), true);
  assert.equal(pool.getStats().idleCount, 1);

  // Acquiring next 512 canvas reuses recycled canvas instead of allocating a new one
  const cReused = pool.acquireCanvas(512);
  assert.equal(cReused, c2);
  assert.equal(created, 3);

  // Trim drops all active & idle bitmaps and zeroes canvas backing dimensions
  pool.recycleCanvas(cReused, 512);
  pool.trim(null);
  assert.equal(pool.getStats().count, 0);
  assert.equal(pool.getStats().activeBytes, 0);
  assert.equal(pool.getStats().idleCount, 0);
  assert.equal(c1.width, 0);
  assert.equal(c2.width, 0);
  assert.equal(c3.width, 0);
});

test('tileStore allocates zero bitmaps for empty tiles, synthesizes complete children with zero fetches, and supports deep fallback & memory trim', async () => {
  const makeStubCanvas = (w, h) => ({ width: w, height: h, getContext: () => createStubCtx().ctx });
  const strokePayload = {
    id: 5,
    brush: 'pen',
    color: '#18181b',
    opacity: 1,
    width: 8,
    seed: 9,
    ox: 40,
    oy: 40,
    q: 0.125,
    pts: toBase64(encodePoints([{ x: 40, y: 40, p: 0.6 }, { x: 120, y: 80, p: 0.6 }], 40, 40, 0.125)),
  };

  const fetched = [];
  const fetchTileFn = async (_cid, z, x, y) => {
    fetched.push(`${z}:${x}:${y}`);
    if (z === 0 && x === 0 && y === 0) {
      return { ok: true, data: { rev: 1, strokes: [strokePayload], echoes: [], complete: true } };
    }
    return { ok: true, data: { rev: 1, strokes: [], echoes: [], complete: true } };
  };

  const store = createTileStore(null, { fetchTileFn, makeCanvas: makeStubCanvas });
  store.setCanvasId(1);
  const cam = createCamera();
  cam.setView(100, 100, 0);
  const stage = createStubCtx();

  // Frame 1: requests visible z=0 tiles
  store.drawVisible(stage.ctx, cam, 500, 500, 1, 100, false);
  await new Promise((r) => setTimeout(r, 15));

  // Frame 2: rasterizes non-empty (0,0,0), leaves empty sibling tiles with 0 raster bitmaps
  store.drawVisible(stage.ctx, cam, 500, 500, 1, 120, false);
  const statsZ0 = store.getMemoryStats();
  assert.equal(statsZ0.raster.count, 1, 'only the single non-empty tile should allocate a bitmap');
  assert.equal(statsZ0.strokes.count, 1);

  // Zoom deep in to z=3 inside (0,0,0): complete parent synthesizes children with ZERO extra fetches!
  const fetchCountBeforeZoom = fetched.length;
  cam.setView(80, 60, 3);
  store.drawVisible(stage.ctx, cam, 400, 400, 1, 200, false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetched.length, fetchCountBeforeZoom, 'zooming into complete parent must trigger 0 network fetches');
  assert.equal(store.getMemoryStats().strokes.count, 1, 'stroke must stay deduplicated across z=0 and z=3');

  // Trim memory drops all raster bitmaps to 0 while keeping vector data so redraw needs 0 fetches
  store.trimMemory();
  assert.equal(store.getMemoryStats().raster.activeBytes, 0);
  store.drawVisible(stage.ctx, cam, 400, 400, 1, 300, false);
  assert.ok(store.getMemoryStats().raster.count >= 1, 'redraw after trim re-rasterizes from cached vector data');
  assert.equal(fetched.length, fetchCountBeforeZoom);

  // A tiny sub-pixel stroke landing inside a complete parent invalidates completeness so deeper zoom fetches it
  const tinyStroke = {
    id: 99,
    brush: 'pen',
    color: '#000000',
    opacity: 1,
    width: 0.05,
    seed: 1,
    ox: 300,
    oy: 300,
    q: 1 / (8 * 64),
    pts: toBase64(encodePoints([{ x: 300, y: 300, p: 0.5 }, { x: 300.1, y: 300.1, p: 0.5 }], 300, 300, 1 / (8 * 64))),
  };
  store.applyStroke(tinyStroke, null);
  cam.setView(300, 300, 5);
  store.drawVisible(stage.ctx, cam, 300, 300, 1, 400, false);
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(fetched.length > fetchCountBeforeZoom, 'invalidated parent must allow server fetch for new tiny stroke');

  // Synchronized zoom crossfade holds cleanly until incoming layer is ready, then runs both
  // Phase 1 (incoming 0->1) and Phase 2 (outgoing 1->0, including empty tiles!) smoothly
  const fadeStage = createStubCtx();
  cam.setView(80, 60, 4);
  const anim0 = store.drawVisible(fadeStage.ctx, cam, 400, 400, 1, 500, false);
  assert.equal(anim0, true, 'zoom crossing should start synchronized crossfade');
  const animMid = store.drawVisible(fadeStage.ctx, cam, 400, 400, 1, 630, false);
  assert.equal(animMid, true, 'phase 2 should still smoothly dissolve outgoing layer');
  const animDone = store.drawVisible(fadeStage.ctx, cam, 400, 400, 1, 750, false);
  assert.equal(animDone, false, 'crossfade should settle cleanly after transition duration');

  // Prefetch planner predicts z+1 when zooming in and z-1 when zooming out
  cam.setView(0, 0, 0.25);
  const inTargets = planPrefetchTargets(cam, 0, -1, 0, -1, 0, 800, 600, { x: 0, y: 0, z: 0, t: 0 }, 100);
  assert.ok(inTargets.some((t) => t.z === 1), 'should prefetch z+1 on zoom-in');
  cam.setView(0, 0, -0.25);
  const outTargets = planPrefetchTargets(cam, 0, -1, 0, -1, 0, 800, 600, { x: 0, y: 0, z: 0, t: 0 }, 100);
  assert.ok(outTargets.some((t) => t.z === -1), 'should prefetch z-1 on zoom-out');
});

test('NSFW filter defaults on, detects explicit shapes/symbols/profanity across scales & rotations, avoids innocent drawings, and blurs cleanly', () => {
  // Preference storage defaults to ON
  const mem = new Map();
  const fakeStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };
  assert.equal(loadNsfwFilterPref(fakeStorage), true, 'NSFW filter must default ON');
  saveNsfwFilterPref(false, fakeStorage);
  assert.equal(loadNsfwFilterPref(fakeStorage), false);
  saveNsfwFilterPref(true, fakeStorage);
  assert.equal(loadNsfwFilterPref(fakeStorage), true);

  let nextId = 1;
  const makeStroke = (pts, opts = {}) => {
    const scale = opts.scale ?? 1;
    const angle = opts.angle ?? 0;
    const tx = opts.tx ?? 0;
    const ty = opts.ty ?? 0;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const xform = pts.map(([x, y]) => ({
      x: tx + (x * c - y * s) * scale,
      y: ty + (x * s + y * c) * scale,
      p: 0.6,
    }));
    let minx = Infinity; let maxx = -Infinity; let miny = Infinity; let maxy = -Infinity;
    for (const p of xform) {
      if (p.x < minx) minx = p.x;
      if (p.x > maxx) maxx = p.x;
      if (p.y < miny) miny = p.y;
      if (p.y > maxy) maxy = p.y;
    }
    const width = (opts.width ?? 4) * scale;
    const q = opts.q ?? (0.125 * scale);
    return {
      id: nextId++,
      brush: 'pen',
      color: opts.color ?? '#18181b',
      opacity: 1,
      width,
      seed: 1,
      ox: xform[0].x,
      oy: xform[0].y,
      q,
      nsfw: Boolean(opts.nsfw),
      _pts: xform,
      _bbox: { minx, maxx, miny, maxy, extent: Math.max(maxx - minx, maxy - miny) },
    };
  };

  const circlePts = (cx, cy, r, steps = 24) => {
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return out;
  };

  // 1) Multi-stroke phallic shape at 0 deg, 45 deg, and deep zoom z=+4 (scale 1/16)
  const buildMultiPhallic = (opts) => [
    makeStroke(circlePts(-22, 0, 20), opts),
    makeStroke(circlePts(22, 0, 20), opts),
    makeStroke([
      [-14, -10], [-14, -85], [-10, -102], [0, -108], [10, -102], [14, -85], [14, -10],
    ], opts),
  ];
  assert.ok(analyzeStrokesForNsfw(buildMultiPhallic({ tx: 0, ty: 0 })).length >= 1, 'should detect upright multi-stroke phallic');
  assert.ok(analyzeStrokesForNsfw(buildMultiPhallic({ tx: 200, ty: -100, angle: 0.9 })).length >= 1, 'should detect rotated multi-stroke phallic');
  assert.ok(analyzeStrokesForNsfw(buildMultiPhallic({ tx: 5, ty: 5, scale: 1 / 16, angle: 2.1 })).length >= 1, 'should detect zoomed-in multi-stroke phallic');

  // 1b) Open C-arc twin lobes + parallel-walled shaft embedded inside a larger multi-stroke figure
  //     and drawn across an integer zoom boundary (z=-4.45 vs z=-4.55)
  const arcPts = (cx, cy, r, a0, a1, steps = 12) => {
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps;
      out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return out;
  };
  const embeddedFigure = [
    // Two open ~200-deg curved C-lobes at z=-4.55
    makeStroke(arcPts(-22, 10, 22, -0.2, 3.3), { scale: 24, q: 1 / (8 * (2 ** -4.55)) }),
    makeStroke(arcPts(22, 10, 22, -0.2, 3.3), { scale: 24, q: 1 / (8 * (2 ** -4.55)) }),
    // Parallel vertical walls at z=-4.45 (crossing the -4.5 integer zoom bucket boundary)
    makeStroke([[-14, -5], [-14, -90]], { scale: 24, q: 1 / (8 * (2 ** -4.45)) }),
    makeStroke([[14, -5], [14, -90]], { scale: 24, q: 1 / (8 * (2 ** -4.45)) }),
    // Surrounding figure arms/legs
    makeStroke([[-120, -110], [-70, 20]], { scale: 24, q: 1 / (8 * (2 ** -4.55)) }),
    makeStroke([[120, -110], [70, 20]], { scale: 24, q: 1 / (8 * (2 ** -4.55)) }),
    makeStroke([[-60, 40], [-75, 160]], { scale: 24, q: 1 / (8 * (2 ** -4.55)) }),
    makeStroke([[60, 40], [75, 160]], { scale: 24, q: 1 / (8 * (2 ** -4.55)) }),
  ];
  assert.ok(
    analyzeStrokesForNsfw(embeddedFigure).length >= 1,
    'should detect open-arc twin lobes + shaft embedded in larger figure across zoom boundary',
  );

  // 2) Single-stroke continuous phallic outline (with twin-lobe bottom cleft)
  const singleOutline = [
    [0, 12], [-14, 24], [-34, 22], [-42, 6], [-36, -12], [-16, -16],
    [-16, -95], [-10, -114], [0, -120], [10, -114], [16, -95],
    [16, -16], [36, -12], [42, 6], [34, 22], [14, 24], [0, 12],
  ];
  assert.ok(
    analyzeStrokesForNsfw([makeStroke(singleOutline, { angle: 0.4 })]).length >= 1,
    'should detect single-stroke phallic silhouette',
  );

  // 3) Explicit twin domes with centered inner dots (not a face)
  const twinDomes = [
    makeStroke(circlePts(-34, 0, 32)),
    makeStroke(circlePts(34, 0, 32)),
    makeStroke([[-34, 0], [-33, 1]]),
    makeStroke([[34, 0], [35, 1]]),
  ];
  assert.ok(analyzeStrokesForNsfw(twinDomes).length >= 1, 'should detect explicit twin domes with inner dots');

  // 4) Swastika symbol (2 crossed hooked Z-strokes, upright & rotated 45 deg)
  const swastika = [
    makeStroke([[50, -50], [0, -50], [0, 50], [-50, 50]], { angle: 0.78 }),
    makeStroke([[-50, -50], [-50, 0], [50, 0], [50, 50]], { angle: 0.78 }),
  ];
  assert.ok(analyzeStrokesForNsfw(swastika).length >= 1, 'should detect rotated swastika symbol');

  // 5) Block-letter profanity ("FUCK")
  const blockFuck = [
    // F
    makeStroke([[0, 0], [0, 60]]),
    makeStroke([[0, 0], [36, 0]]),
    makeStroke([[0, 28], [28, 28]]),
    // U
    makeStroke([[56, 0], [56, 54], [64, 60], [84, 60], [92, 54], [92, 0]]),
    // C
    makeStroke([[148, 6], [136, 0], [120, 0], [112, 12], [112, 48], [120, 60], [136, 60], [148, 54]]),
    // K
    makeStroke([[168, 0], [168, 60]]),
    makeStroke([[202, 0], [168, 30], [202, 60]]),
  ];
  assert.ok(analyzeStrokesForNsfw(blockFuck).length >= 1, 'should detect block-letter profanity');

  // 6) Explicitly flagged stroke
  assert.equal(analyzeStrokesForNsfw([makeStroke([[0, 0], [30, 0]], { nsfw: true })]).length, 1);

  // --- Negative / False-Positive Guards ---

  // Smiley face (outer head circle + 2 eye circles with dots + smile arc)
  const smiley = [
    makeStroke(circlePts(0, 0, 80)),
    makeStroke(circlePts(-26, -22, 16)),
    makeStroke(circlePts(26, -22, 16)),
    makeStroke([[-26, -22], [-25, -21]]),
    makeStroke([[26, -22], [27, -21]]),
    makeStroke([[-34, 22], [-16, 40], [0, 44], [16, 40], [34, 22]]),
  ];
  assert.equal(analyzeStrokesForNsfw(smiley).length, 0, 'smiley face must NOT be flagged');

  // Stick figure
  const stickFigure = [
    makeStroke(circlePts(0, -70, 18)),
    makeStroke([[0, -52], [0, 20]]),
    makeStroke([[-42, -24], [42, -24]]),
    makeStroke([[0, 20], [-28, 72]]),
    makeStroke([[0, 20], [28, 72]]),
  ];
  assert.equal(analyzeStrokesForNsfw(stickFigure).length, 0, 'stick figure must NOT be flagged');

  // Arrow
  const arrow = [
    makeStroke([[0, 80], [0, -60]]),
    makeStroke([[-24, -32], [0, -60], [24, -32]]),
  ];
  assert.equal(analyzeStrokesForNsfw(arrow).length, 0, 'arrow must NOT be flagged');

  // Tree / lollipop (single round canopy + straight trunk)
  const tree = [
    makeStroke(circlePts(0, -55, 36)),
    makeStroke([[0, -19], [0, 65]]),
  ];
  assert.equal(analyzeStrokesForNsfw(tree).length, 0, 'tree/lollipop must NOT be flagged');

  // Glasses (2 circles + short horizontal bridge between them)
  const glasses = [
    makeStroke(circlePts(-40, 0, 26)),
    makeStroke(circlePts(40, 0, 26)),
    makeStroke([[-14, 0], [14, 0]]),
  ];
  assert.equal(analyzeStrokesForNsfw(glasses).length, 0, 'glasses must NOT be flagged');

  // Cartoon head + speech bubble next to it (different colors + multiple inner strokes) must NOT be flagged
  const cartoonWithSpeech = [
    makeStroke(circlePts(-34, 0, 30), { color: '#84cc16' }),
    makeStroke(circlePts(-42, -6, 6), { color: '#84cc16' }),
    makeStroke(circlePts(-26, -6, 6), { color: '#84cc16' }),
    makeStroke([[-42, 12], [-26, 12]], { color: '#84cc16' }),
    makeStroke(circlePts(36, 0, 36), { color: '#ffffff' }),
    makeStroke([[24, -10], [24, 10]], { color: '#ffffff' }),
    makeStroke([[34, -10], [34, 10]], { color: '#ffffff' }),
    makeStroke([[44, -10], [44, 10]], { color: '#ffffff' }),
  ];
  assert.equal(analyzeStrokesForNsfw(cartoonWithSpeech).length, 0, 'cartoon head + speech bubble must NOT be flagged');

  // Benign block-letter word ("HELLO")
  const blockHello = [
    makeStroke([[0, 0], [0, 60]]), makeStroke([[34, 0], [34, 60]]), makeStroke([[0, 30], [34, 30]]),
    makeStroke([[54, 0], [54, 60]]), makeStroke([[54, 0], [88, 0]]), makeStroke([[54, 30], [80, 30]]), makeStroke([[54, 60], [88, 60]]),
    makeStroke([[108, 0], [108, 60], [142, 60]]),
    makeStroke([[162, 0], [162, 60], [196, 60]]),
    makeStroke(circlePts(234, 30, 28)),
  ];
  assert.equal(analyzeStrokesForNsfw(blockHello).length, 0, 'benign word HELLO must NOT be flagged');

  // Dual SFW/NSFW layer split hides all flagged IDs cleanly regardless of zoom scale
  const swasRegions = analyzeStrokesForNsfw(swastika);
  const flaggedSet = getAllFlaggedStrokeIds(swasRegions);
  assert.ok(flaggedSet && flaggedSet.size === swastika.length);
  const layers = splitSfwNsfwLayers([...swastika, ...blockHello], flaggedSet);
  assert.equal(layers.hasNsfw, true);
  assert.equal(layers.sfw.length, blockHello.length);
  assert.equal(layers.nsfw.length, swastika.length);
});

test('no file under public/ mentions admin or theme-color', () => {
  const files = walkFiles(path.resolve('public'));
  assert.ok(files.length > 0);
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    assert.equal(/\badmin\b|\/admin/i.test(text), false, `Found "admin" in ${f}`);
    assert.equal(/\/master\b|\/mod\b/i.test(text), false, `Found private route in ${f}`);
    assert.equal(/theme-color/i.test(text), false, `Found theme-color in ${f}`);
  }
});

test('fitPointsToByteBudget auto-fits wild 2000-pt strokes under 8 KB and eraser hits own marks only', () => {
  const wild = [];
  for (let i = 0; i < 2000; i++) {
    wild.push({ x: i * 17.3, y: Math.sin(i * 1.7) * 500 + (i % 7) * 91, p: (i % 10) / 10 });
  }
  const { simplified, bytes } = fitPointsToByteBudget(wild, wild[0].x, wild[0].y, 0.125, 0.3);
  assert.ok(simplified.length >= 2);
  assert.ok(bytes.length <= 8 * 1024 - 64, `fitted stroke ${bytes.length} B must fit under 8 KB`);

  const ownSet = new Set([10]);
  const sOwn = {
    id: 10,
    width: 6,
    _pts: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
    _bbox: { minx: 0, maxx: 100, miny: 0, maxy: 0 },
  };
  const sOther = {
    id: 20,
    width: 6,
    _pts: [{ x: 0, y: 2 }, { x: 100, y: 2 }],
    _bbox: { minx: 0, maxx: 100, miny: 2, maxy: 2 },
  };
  const hitsOwn = findEraserHits([sOwn, sOther], 50, 1, 1, 16, (s) => ownSet.has(s.id));
  assert.deepEqual(hitsOwn.map((s) => s.id), [10], 'visitor eraser must only hit own strokes');
  const hitsMod = findEraserHits([sOwn, sOther], 50, 1, 1, 16);
  assert.equal(hitsMod.length, 2, 'moderator eraser hits all marks under cursor');

  // Strokes that came from the server are kept packed, without `_pts`; erasing must work on those too.
  const store = createStrokeStore();
  const packed = store.retain({
    id: 30, brush: 'pen', color: '#000000', opacity: 1, width: 6, seed: 1, ox: 0, oy: 0, q: 0.125,
    pts: toBase64(encodePoints([{ x: 0, y: 0, p: 0.5 }, { x: 100, y: 0, p: 0.5 }], 0, 0, 0.125)),
  });
  assert.equal(packed._pts, undefined);
  assert.deepEqual(findEraserHits([packed], 50, 1, 1, 16).map((s) => s.id), [30], 'loaded strokes can be erased');
  assert.equal(findEraserHits([packed], 50, 60, 1, 16).length, 0);
});

test('normalizeIpForKey groups IPv6 by /64 and maps IPv4-mapped IPv6 to canonical IPv4', () => {
  assert.equal(normalizeIpForKey('203.0.113.42'), '203.0.113.42');
  assert.equal(normalizeIpForKey('::ffff:203.0.113.42'), '203.0.113.42');
  assert.equal(normalizeIpForKey('0:0:0:0:0:ffff:cb00:712a'), '203.0.113.42');
  const a = normalizeIpForKey('2001:0db8:abcd:0001:0000:0000:0000:0001');
  const b = normalizeIpForKey('2001:db8:abcd:1:ffff:1234:5678:9abc');
  const c = normalizeIpForKey('2001:db8:abcd:2::1');
  assert.equal(a, b, 'two hosts in the same /64 must share one key');
  assert.notEqual(a, c, 'different /64 prefixes must stay distinct');
});

test('NSFW detector achieves >= 95% offensive word recall, < 3% harmless word FP, and 0% FP on tricky doodles', () => {
  let seed = 101;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const FONT = {
    A: [[[0, 1], [0.5, 0], [1, 1]], [[0.2, 0.62], [0.8, 0.62]]],
    B: [[[0, 0], [0, 1]], [[0, 0], [0.75, 0], [0.9, 0.22], [0.7, 0.48], [0, 0.48], [0.8, 0.5], [0.95, 0.75], [0.75, 1], [0, 1]]],
    C: [[[1, 0.12], [0.5, 0], [0.08, 0.25], [0, 0.5], [0.08, 0.78], [0.5, 1], [1, 0.88]]],
    D: [[[0, 0], [0, 1]], [[0, 0], [0.65, 0.05], [0.95, 0.3], [0.95, 0.7], [0.65, 0.95], [0, 1]]],
    E: [[[0, 0], [0, 1]], [[0, 0], [0.9, 0]], [[0, 0.5], [0.72, 0.5]], [[0, 1], [0.92, 1]]],
    F: [[[0, 0], [0, 1]], [[0, 0], [0.95, 0]], [[0, 0.48], [0.72, 0.48]]],
    G: [[[1, 0.15], [0.5, 0], [0.08, 0.25], [0, 0.5], [0.08, 0.8], [0.5, 1], [0.95, 0.85], [0.95, 0.52], [0.52, 0.52]]],
    H: [[[0, 0], [0, 1]], [[1, 0], [1, 1]], [[0, 0.5], [1, 0.5]]],
    I: [[[0.5, 0], [0.5, 1]]],
    K: [[[0, 0], [0, 1]], [[0.9, 0], [0, 0.52], [0.95, 1]]],
    L: [[[0, 0], [0, 1], [0.9, 1]]],
    M: [[[0, 1], [0, 0], [0.5, 0.55], [1, 0], [1, 1]]],
    N: [[[0, 1], [0, 0], [1, 1], [1, 0]]],
    O: [[[0.5, 0], [0.92, 0.2], [1, 0.5], [0.92, 0.8], [0.5, 1], [0.08, 0.8], [0, 0.5], [0.08, 0.2], [0.5, 0]]],
    P: [[[0, 0], [0, 1]], [[0, 0], [0.75, 0], [0.95, 0.22], [0.75, 0.5], [0, 0.5]]],
    R: [[[0, 0], [0, 1]], [[0, 0], [0.75, 0], [0.92, 0.22], [0.75, 0.48], [0, 0.48]], [[0.42, 0.48], [0.95, 1]]],
    S: [[[0.9, 0.14], [0.5, 0], [0.1, 0.18], [0.18, 0.44], [0.82, 0.56], [0.92, 0.82], [0.5, 1], [0.08, 0.86]]],
    T: [[[0, 0], [1, 0]], [[0.5, 0], [0.5, 1]]],
    U: [[[0, 0], [0, 0.75], [0.22, 1], [0.78, 1], [1, 0.75], [1, 0]]],
    V: [[[0, 0], [0.5, 1], [1, 0]]],
    W: [[[0, 0], [0.2, 1], [0.5, 0.45], [0.8, 1], [1, 0]]],
    X: [[[0, 0], [1, 1]], [[1, 0], [0, 1]]],
    Y: [[[0, 0], [0.5, 0.5], [1, 0]], [[0.5, 0.5], [0.5, 1]]],
  };
  let sid = 1;
  const mk = (pts, opts = {}) => {
    const xform = pts.map(([x, y]) => ({ x, y, p: 0.6 }));
    let minx = Infinity; let maxx = -Infinity; let miny = Infinity; let maxy = -Infinity;
    for (const p of xform) {
      if (p.x < minx) minx = p.x; if (p.x > maxx) maxx = p.x;
      if (p.y < miny) miny = p.y; if (p.y > maxy) maxy = p.y;
    }
    return {
      id: sid++, brush: opts.brush || 'pen', color: opts.color || '#18181b', opacity: opts.opacity ?? 1,
      width: opts.width || 4, seed: 1, ox: xform[0].x, oy: xform[0].y, q: 0.125,
      _pts: xform, _bbox: { minx, maxx, miny, maxy, extent: Math.max(maxx - minx, maxy - miny) },
    };
  };
  const wobblyWord = (word) => {
    const out = [];
    let x = 0;
    const h = 70;
    for (const ch of word) {
      const cw = ch === 'I' ? h * 0.22 : h * (0.52 + (rand() - 0.5) * 0.08);
      const chH = h * (0.94 + (rand() - 0.5) * 0.12);
      const slant = (rand() - 0.5) * 0.12;
      for (const poly of FONT[ch]) {
        out.push(mk(poly.map(([u, v]) => [
          x + u * cw + (1 - v) * slant * chH + (rand() - 0.5) * 0.05 * cw,
          v * chH + (rand() - 0.5) * 0.05 * chH,
        ])));
      }
      x += cw + h * (0.16 + rand() * 0.05);
    }
    return out;
  };

  const offensive = ['FUCK', 'FUCKER', 'BITCH', 'CUNT', 'DICK', 'COCK', 'PENIS', 'PUSSY', 'BOOBS', 'TITS', 'PORN', 'SLUT', 'WHORE', 'SEX', 'SHIT', 'BULLSHIT', 'NIGGA', 'FAGGOT'];
  let caught = 0;
  for (const w of offensive) {
    const res = analyzeStrokesForNsfw(wobblyWord(w));
    if (res.length > 0) caught++;
    if (w === 'NIGGA' || w === 'FAGGOT') {
      assert.equal(res[0]?.category, 'hate', `${w} must be categorized as hate`);
    }
  }
  assert.ok(caught / offensive.length >= 0.95, `offensive recall ${(caught / offensive.length * 100).toFixed(1)}% must be >= 95%`);

  const harmless = [
    'TRUCK', 'ROCKET', 'SOCKS', 'BOOK', 'COOK', 'WITCH', 'DITCH', 'SWITCH', 'COUNT', 'GRAPE',
    'PEACOCK', 'COCKPIT', 'COCKTAIL', 'THERAPIST', 'PEACE', 'SHIRT', 'CLASS', 'GLASS', 'PASS', 'SCUNTHORPE',
    'HELLO', 'WORLD', 'MUSIC', 'WATER', 'FLOWER', 'HAPPY', 'SMILE', 'CLOUD', 'RIVER', 'HOUSE',
  ];
  let fps = 0;
  for (const w of harmless) {
    if (analyzeStrokesForNsfw(wobblyWord(w)).length > 0) fps++;
  }
  assert.ok(fps / harmless.length < 0.03, `harmless word FP ${(fps / harmless.length * 100).toFixed(1)}% must be < 3%`);

  // A picture in other colors drawn over a word must not hide it, however many strokes it has.
  const diamond = (cx, cy, r, color) => mk([[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy], [cx, cy - r]], { color });
  const cover = (count) => Array.from({ length: count }, (_, i) => mk(
    [[(i * 37) % 230, -5 + (i % 7) * 6], [(i * 37) % 230 + 22, 60 - (i % 5) * 9]],
    { color: ['#ef4444', '#22c55e', '#3b82f6'][i % 3] },
  ));
  for (const count of [40, 240]) {
    const word = wobblyWord('SLUT');
    const hit = new Set(analyzeStrokesForNsfw([...word, ...cover(count)]).flatMap((r) => r.strokeIds));
    assert.ok(word.every((r) => hit.has(r.id)), `a word under ${count} other strokes must still be caught`);
  }
  const petals = [0, 1, 2, 3, 4, 5].map((i) => diamond(20 + i * 42, 35, 17, i % 2 ? '#f59e0b' : '#ec4899'));
  assert.equal(analyzeStrokesForNsfw(petals).length, 0, 'rows of petals must stay visible');

  // Two circles and two lines are not always rude: "d" and "l" between round letters, stripes on a bee.
  const oval = (cx, cy, rx, ry) => mk(Array.from({ length: 25 }, (_, i) => [cx + Math.cos(i / 24 * Math.PI * 2) * rx, cy + Math.sin(i / 24 * Math.PI * 2) * ry]));
  const line = (x, y0, y1) => mk(Array.from({ length: 7 }, (_, i) => [x, y0 + (y1 - y0) * i / 6]));
  const oodlo = [oval(45, -14, 11, 13), oval(80, -14, 11, 13), oval(116, -14, 11, 13), line(128, -46, -2), line(142, -46, -2), oval(163, -14, 11, 13)];
  assert.equal(analyzeStrokesForNsfw(oodlo).length, 0, 'tall letters between round ones must stay visible');
  const stripedBee = [oval(0, 0, 30, 20), oval(-8, -28, 12, 16), oval(12, -28, 12, 16), line(-10, -18, 18), line(5, -19, 19)];
  assert.equal(analyzeStrokesForNsfw(stripedBee).length, 0, 'a striped bee must stay visible');

  // Tricky harmless doodles + wash preservation
  const circle = (cx, cy, r, n = 24) => Array.from({ length: n + 1 }, (_, i) => [cx + Math.cos(i / n * Math.PI * 2) * r, cy + Math.sin(i / n * Math.PI * 2) * r]);
  const rocket = [
    mk([[-25, 60], [-25, -40], [0, -90], [25, -40], [25, 60], [-25, 60]]),
    mk([[-25, 20], [-58, 72], [-25, 58]]),
    mk([[25, 20], [58, 72], [25, 58]]),
    mk(circle(0, -15, 12)),
  ];
  const balloons = [
    mk(circle(-26, -40, 22)),
    mk(circle(26, -40, 22)),
    mk([[-26, -18], [-22, 20], [-28, 60], [-20, 100]]),
    mk([[26, -18], [22, 20], [28, 60], [20, 100]]),
  ];
  const eyes = [
    mk(circle(-34, 0, 22)), mk(circle(34, 0, 22)),
    mk(circle(-34, 0, 6)), mk(circle(34, 0, 6)),
  ];
  const simpleBoobs = [
    mk(circle(-24, 0, 24), { color: '#f1c27d' }),
    mk(circle(24, 0, 24), { color: '#f1c27d' }),
  ];
  assert.equal(analyzeStrokesForNsfw(rocket).length, 0, 'rocket with fins & window must stay safe');
  assert.equal(analyzeStrokesForNsfw(balloons).length, 0, 'two balloons on strings must stay safe');
  assert.equal(analyzeStrokesForNsfw(eyes).length, 0, 'pair of eyes with pupils must stay safe');
  assert.equal(analyzeStrokesForNsfw(simpleBoobs).length, 0, 'simple boobs without detail must stay safe');

  const scissors = [
    mk(circle(-22, 40, 18)), mk(circle(22, 40, 18)),
    mk([[-14, 24], [14, -70]]), mk([[14, 24], [-14, -70]]),
  ];
  const scissorsOpen = [
    mk(circle(-22, 40, 18)), mk(circle(22, 40, 18)),
    mk([[-12, 24], [0, -10], [20, -75]]), mk([[12, 24], [0, -10], [-20, -75]]),
  ];
  const bee = [
    mk(circle(-22, -26, 18)), mk(circle(22, -26, 18)),
    mk([[-22, -16], [-24, 28], [-12, 56], [0, 68], [12, 56], [24, 28], [22, -16]]),
    mk([[-20, 4], [20, 4]]), mk([[-22, 22], [22, 22]]), mk([[-16, 40], [16, 40]]),
  ];
  assert.equal(analyzeStrokesForNsfw(scissors).length, 0, 'scissors doodle must stay safe');
  assert.equal(analyzeStrokesForNsfw(scissorsOpen).length, 0, 'open scissors doodle must stay safe');
  assert.equal(analyzeStrokesForNsfw(bee).length, 0, 'striped bee doodle must stay safe');

  // Lowercase handwritten offensive recall + harmless lowercase words (including noodle)
  const lowerG = {
    a: [[[28, 32], [18, 26], [7, 32], [6, 48], [16, 60], [28, 54]], [[28, 28], [28, 60]]],
    b: [[[6, 2], [6, 60]], [[6, 34], [18, 26], [29, 34], [28, 50], [18, 60], [6, 58]]],
    c: [[[28, 32], [18, 26], [8, 34], [6, 48], [14, 60], [29, 56]]],
    d: [[[28, 2], [28, 60]], [[28, 34], [16, 26], [6, 34], [6, 50], [16, 60], [28, 56]]],
    e: [[[6, 44], [28, 43], [26, 31], [16, 26], [6, 34], [6, 50], [15, 60], [28, 57]]],
    f: [[[27, 6], [18, 2], [12, 12], [12, 60]], [[4, 28], [25, 28]]],
    g: [[[27, 32], [17, 26], [7, 34], [7, 48], [17, 57], [27, 50]], [[27, 28], [27, 76], [18, 86], [7, 81]]],
    h: [[[6, 2], [6, 60]], [[6, 38], [16, 27], [27, 32], [28, 46], [28, 60]]],
    i: [[[15, 28], [15, 60]], [[15, 14], [16, 15]]],
    k: [[[6, 2], [6, 60]], [[27, 28], [7, 44]], [[12, 41], [28, 60]]],
    l: [[[15, 2], [15, 60]]],
    n: [[[6, 60], [6, 28], [17, 26], [28, 35], [28, 60]]],
    o: [[[17, 26], [28, 34], [28, 50], [18, 60], [8, 56], [5, 40], [10, 28], [17, 26]]],
    p: [[[6, 26], [6, 85]], [[6, 32], [19, 26], [29, 35], [27, 50], [17, 59], [6, 56]]],
    r: [[[6, 60], [6, 28]], [[6, 36], [16, 27], [26, 29]]],
    s: [[[26, 30], [17, 26], [7, 32], [9, 40], [23, 46], [26, 55], [16, 60], [6, 56]]],
    t: [[[15, 8], [15, 56], [23, 60]], [[5, 28], [26, 28]]],
    u: [[[6, 28], [6, 52], [14, 60], [25, 55], [28, 28], [28, 60]]],
    w: [[[3, 28], [9, 60]], [[9, 60], [17, 38]], [[17, 38], [24, 60]], [[24, 60], [31, 28]]],
    x: [[[6, 28], [28, 60]], [[28, 28], [6, 60]]],
    y: [[[6, 28], [17, 56]], [[28, 28], [13, 84], [6, 86]]],
  };
  const makeLower = (word) => {
    const out = [];
    let x = 0;
    for (const ch of word) {
      for (const raw of (lowerG[ch] || [])) out.push(mk(raw.map(([px, py]) => [x + px, py])));
      x += 38;
    }
    return out;
  };
  for (const lw of ['fuck', 'bitch', 'dick', 'penis', 'boobs', 'slut', 'whore', 'shit', 'nigga', 'faggot']) {
    assert.ok(analyzeStrokesForNsfw(makeLower(lw)).length >= 1, `lowercase "${lw}" must be detected`);
  }
  for (const ls of ['noodle', 'peace', 'ship', 'rocket', 'book', 'peacock', 'cocktail']) {
    assert.equal(analyzeStrokesForNsfw(makeLower(ls)).length, 0, `lowercase harmless "${ls}" must stay safe`);
  }

  const wash = mk([[-30, 35], [280, 35]], { brush: 'watercolor', color: '#38bdf8', opacity: 0.45, width: 120 });
  const fuckOnWash = analyzeStrokesForNsfw([wash, ...wobblyWord('FUCK')]);
  const flaggedIds = new Set(fuckOnWash.flatMap((r) => r.strokeIds));
  assert.ok(fuckOnWash.length >= 1, 'FUCK on top of a colored wash must still be caught');
  assert.equal(flaggedIds.has(wash.id), false, 'colored background wash must not join the flagged word');
});

test('tileStore chunks large tile ingestion (>240 strokes), time-slices rasterization, and applies live flag updates', async () => {
  const mkCanvas = (w, h) => {
    const ops = [];
    const ctx = {
      save() {}, restore() {}, setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
      quadraticCurveTo() {}, stroke() { ops.push('stroke'); }, fill() {}, arc() {}, fillRect() {}, drawImage() {},
      rect() {}, clip() {}, closePath() {},
      globalAlpha: 1, strokeStyle: '', fillStyle: '', lineWidth: 1, lineCap: 'round', lineJoin: 'round',
      globalCompositeOperation: 'source-over', imageSmoothingEnabled: true,
    };
    return { width: w, height: h, _ops: ops, getContext: () => ctx };
  };
  const denseStrokes = [];
  for (let i = 1; i <= 320; i++) {
    const x = 10 + (i % 40) * 10;
    const y = 10 + Math.floor(i / 40) * 15;
    denseStrokes.push({
      id: i, seq: i, brush: 'pen', color: '#111111', opacity: 1, width: 4, seed: i,
      ox: x, oy: y, q: 0.125, pts: toBase64(encodePoints([{ x, y, p: 0.5 }, { x: x + 8, y: y + 4, p: 0.5 }], x, y, 0.125)),
      f: i === 5 ? 1 : 0,
    });
  }
  const store = createTileStore(() => {}, {
    makeCanvas: mkCanvas,
    fetchTileFn: async () => ({ ok: true, data: { rev: 1, complete: true, strokes: denseStrokes, echoes: [] } }),
  });
  store.setCanvasId(1);
  store.setNsfwFilterEnabled(true);
  const cam = createCamera();
  const mainCtx = mkCanvas(512, 512).getContext('2d');

  // Trigger fetch
  store.drawVisible(mainCtx, cam, 512, 512, 1, 100, false);
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(store.getMemoryStats().ingestQueued >= 1, '320-stroke tile must queue into chunked ingestQueue');

  // Pump frames until chunked ingest + progressive raster completes
  let t = 120;
  for (let frame = 0; frame < 12; frame++) {
    store.drawVisible(mainCtx, cam, 512, 512, 1, t, false);
    t += 16;
  }
  assert.equal(store.getMemoryStats().ingestQueued, 0, 'ingestQueue must drain completely');
  assert.equal(store.getStrokeCount(), 320, 'all 320 strokes must be retained after chunked ingest');

  // Live flag update flips stroke 10 to flagged and stroke 5 to safe
  const changed = store.applyFlags([{ id: 10, f: 1 }, { id: 5, f: 0 }]);
  assert.equal(changed, true, 'applyFlags should mark affected cached tiles dirty');
  const recs = new Map(Array.from(store.getStrokeRecords()).map((s) => [s.id, s]));
  assert.equal(recs.get(10).f, 1);
  assert.equal(recs.get(5).f, 0);
});

test('the background painted without a graphics card is the plain blend of its color grid', async () => {
  const { renderGrid } = await import('../public/js/bg-smooth.js');
  const gridW = 9, gridH = 8, vw = 200, vh = 150;
  const make = (f) => Float32Array.from({ length: gridW * gridH }, (_, i) => f(i % gridW, Math.floor(i / gridW)));
  const grid = { gridW, gridH, rGrid: make((x, y) => 40 + x * 9 + y * 5), gGrid: make((x, y) => 200 - x * y), bGrid: make((x) => 90 + (x % 2) * 60) };
  for (const [width, height] of [[200, 150], [71, 54]]) {
    const img = { width, height, data: new Uint8ClampedArray(width * height * 4) };
    renderGrid(img, grid, vw, vh, new Float32Array(4096), new Float32Array(4096));
    for (let y = 0; y < height; y += 7) {
      for (let x = 0; x < width; x += 5) {
        const gx = ((x + 0.5) * vw) / (width * 48) + 2, gy = ((y + 0.5) * vh) / (height * 48) + 2;
        const ix = Math.floor(gx), iy = Math.floor(gy);
        [grid.rGrid, grid.gGrid, grid.bGrid].forEach((g, c) => {
          const at = (i, j) => g[(iy + j) * gridW + ix + i];
          const top = at(0, 0) + (at(1, 0) - at(0, 0)) * (gx - ix), low = at(0, 1) + (at(1, 1) - at(0, 1)) * (gx - ix);
          assert.ok(Math.abs(img.data[(y * width + x) * 4 + c] - (top + (low - top) * (gy - iy))) <= 0.51);
        });
      }
    }
  }
});
