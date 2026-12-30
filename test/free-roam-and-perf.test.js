import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createApp } from '../server.js';
import { startCanvas } from '../src/canvases.js';
import { compactJs, minifyCss } from '../src/static-opt.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';
import { expandCompactTile } from '../public/js/net.js';
import {
  decodeBinaryBatch,
  decodeBinaryTile,
  decodeDeduplicatedTileBatch,
  encodeBinaryBatch,
  encodeBinaryTile,
  encodeDeduplicatedTileBatch,
} from '../public/shared/tile-bin.js';
import { createTileStore } from '../public/js/tiles.js';
import { createCamera } from '../public/js/camera.js';
import {
  VOLUME_WORLD_UNIT,
  clipSegmentNear3D,
  computeTransposedFaceTransforms,
  createFreeRoamCamera,
  getFaceAdjacency,
  getUnifiedMesh,
  shapeCenterDist,
  strokePointTo3D,
  volume3DToFaceLocal,
  volumeShellRadius,
} from '../public/shared/free-roam-math.js';
import { SOLIDS, getSolid } from '../public/shared/solids.js';
import { createStrokeStore, drawStrokeIntoRect } from '../public/js/stroke-store.js';
import { createSolidState } from '../public/js/solid-state.js';
import { Z_SLICE_MIN_MS, Z_SLICE_OCTAVES, shouldSliceZStroke } from '../public/js/input.js';

function rawGet(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        buf: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
  });
}

test('3D Free Roam adjacency, scale/position nearby-face transposition, and 6-DoF raycast landing', () => {
  // Exact Platonic edge-neighbor counts
  assert.equal(getFaceAdjacency('flat')[0].edgeNeighbors.length, 0);
  assert.equal(getFaceAdjacency('cube')[0].edgeNeighbors.length, 4);
  assert.equal(getFaceAdjacency('octahedron')[0].edgeNeighbors.length, 3);
  assert.equal(getFaceAdjacency('dodecahedron')[0].edgeNeighbors.length, 5);
  assert.equal(getFaceAdjacency('icosahedron')[0].edgeNeighbors.length, 3);

  // Scale- & position-relative nearby face transposition
  const solidState = createSolidState({ solid: 'cube', face: 0 });
  solidState.saveCamera({ x: 120, y: -40, z: 2 }, 'cube', 0);
  // Face 1 is edge-adjacent to Face 0; draw at a deeper zoom (z=3) and offset position
  solidState.saveCamera({ x: 50, y: 80, z: 3 }, 'cube', 1);

  const transforms = computeTransposedFaceTransforms('cube', 0, { x: 120, y: -40, z: 2 }, solidState, 'transposed');
  assert.equal(transforms.length, 6);
  const f0 = transforms[0];
  const f1 = transforms[1];
  const f2 = transforms[2];
  assert.equal(f0.ring, 0);
  assert.equal(f0.scaleRatio, 1);
  assert.equal(f1.ring, 1);
  assert.equal(f1.scaleRatio, 0.5, 'more zoomed-in neighbor transposes at relative scale 0.5');
  assert.deepEqual(f1.cam, { x: 50, y: 80, z: 3 });
  assert.equal(f2.cam.z, 2, 'unvisited nearby face inherits active working scale');

  // 6-DoF camera orbit, fly, dolly, roll, and center-screen raycast landing
  const cam = createFreeRoamCamera('cube', 0);
  const hit0 = cam.pickFaceAt(500, 400, 1000, 800, transforms, 300);
  assert.ok(hit0, 'center screen raycast hits front face');
  assert.equal(hit0.faceIndex, 0);
  assert.ok(Math.abs(hit0.wx - 120) < 1e-4 && Math.abs(hit0.wy - (-40)) < 1e-4);

  // Orbit 90 deg around Y to inspect an adjacent face and verify raycast lands on a different face
  cam.orbit(Math.PI * 0.5, 0);
  cam.dolly(-0.15);
  cam.roll(0.1);
  cam.moveLocal(0.05, 0, 0);
  const hitSide = cam.pickFaceAt(500, 400, 1000, 800, transforms, 300);
  assert.ok(hitSide && hitSide.faceIndex !== 0, 'orbiting brings adjacent transposed face under crosshair');
});

test('static asset optimizer preserves valid JS syntax, minifies CSS, serves Brotli + 304, and keeps icons compact', async () => {
  // Verify compactJs output parses cleanly for every public JS file
  const jsDirs = ['public/js', 'public/shared', 'public/shared/brushes'];
  let checked = 0;
  for (const dir of jsDirs) {
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.js')) continue;
      const src = fs.readFileSync(path.join(dir, name), 'utf8');
      const out = compactJs(src);
      assert.ok(out.length <= src.length);
      // Verify exact ESM syntax validity using Node --check via stdin
      execFileSync(process.execPath, ['--input-type=module', '--check'], { input: out, stdio: 'pipe' });
      checked++;
    }
  }
  assert.ok(checked >= 35);

  // Verify minifyCss keeps calc() spacing intact
  const minCss = minifyCss('/* hi */\n.a { width: calc(100vw - 12px); color: red; }\n');
  assert.equal(minCss, '.a{width:calc(100vw - 12px);color:red}');

  // Verify optimized PNG icons are valid PNGs and >6x smaller than before (< 32 KB total)
  const i192 = fs.readFileSync('public/icons/icon-192.png');
  const i512 = fs.readFileSync('public/icons/icon-512.png');
  assert.deepEqual(Array.from(i192.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual(Array.from(i512.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(i192.length + i512.length < 32_000, `icons should be < 32 KB total, got ${i192.length + i512.length}`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-perf-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'strong-master-pass-123' }, dataDir: dir });
  try {
    const { port } = await app.listen(0, '127.0.0.1');

    // Brotli + ETag + 304 on static CSS & JS
    const r1 = await rawGet(port, '/css/style.css', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers['content-encoding'], 'br');
    assert.ok(r1.headers.etag);
    const cssText = zlib.brotliDecompressSync(r1.buf).toString('utf8');
    assert.ok(cssText.includes('html.scroll-page'), 'scroll-page CSS fix must be served');
    assert.ok(cssText.includes('.hud-top'), 'unified non-overlapping hud-top must be served');

    const r304 = await rawGet(port, '/css/style.css', {
      'Accept-Encoding': 'br, gzip',
      'If-None-Match': r1.headers.etag,
    });
    assert.equal(r304.status, 304);

    // Patch notes & gallery pages carry html.scroll-page
    const wn = await rawGet(port, '/whats-new');
    assert.equal(wn.status, 200);
    assert.ok(wn.buf.toString('utf8').includes('class="scroll-page"'));

    const home = await rawGet(port, '/');
    assert.equal(home.status, 200);
    assert.ok(home.buf.toString('utf8').includes('<header class="hud-top">'));

    // Compact tile (?fmt=c) round-trip + Hate Speech vs Auto-Safe Profanity metadata
    const origin = `http://127.0.0.1:${port}`;
    const loginRes = await fetch(`http://127.0.0.1:${port}/master/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ password: 'strong-master-pass-123' }),
    });
    const cookie = (loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [])
      .map((s) => s.split(';')[0]).join('; ');
    const startRes = await fetch(`http://127.0.0.1:${port}/master/api/canvases`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, cookie },
      body: JSON.stringify({ title: 'Perf & Roam Canvas' }),
    });
    const { canvas } = await startRes.json();

    const q = 0.125;
    const pts = toBase64(encodePoints([{ x: 10, y: 10, p: 0.5 }, { x: 60, y: 20, p: 0.5 }], 10, 10, q));
    const postRes = await fetch(`http://127.0.0.1:${port}/api/canvases/${canvas.id}/strokes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, cookie },
      body: JSON.stringify({ brush: 'pen', color: '#18181b', opacity: 1, width: 6, seed: 7, ox: 10, oy: 10, q, pts }),
    });
    assert.equal(postRes.status, 201);

    const stdRes = await fetch(`http://127.0.0.1:${port}/api/canvases/${canvas.id}/tiles/0/0/0`);
    const stdTile = await stdRes.json();
    const cmpRes = await fetch(`http://127.0.0.1:${port}/api/canvases/${canvas.id}/tiles/0/0/0?fmt=c`);
    const cmpRaw = await cmpRes.json();
    assert.equal(cmpRaw.v, 2);
    const expanded = expandCompactTile(cmpRaw);
    assert.deepEqual(expanded, stdTile);

    // Binary tile (?fmt=b) parity with JSON
    const binRes = await fetch(`http://127.0.0.1:${port}/api/canvases/${canvas.id}/tiles/0/0/0?fmt=b`);
    assert.equal(binRes.status, 200);
    assert.ok((binRes.headers.get('content-type') || '').includes('octet-stream'));
    const binTile = decodeBinaryTile(await binRes.arrayBuffer());
    assert.equal(binTile.rev, stdTile.rev);
    assert.equal(binTile.complete, stdTile.complete);
    assert.equal(binTile.strokes.length, stdTile.strokes.length);
    assert.equal(binTile.strokes[0].id, stdTile.strokes[0].id);
    assert.equal(binTile.strokes[0].brush, 'pen');
    assert.equal(binTile.strokes[0].color, '#18181b');
    assert.ok(binTile.strokes[0].ptsBytes instanceof Uint8Array && binTile.strokes[0].ptsBytes.length > 0);

    // Face-snap and /api/face-batch binary endpoints
    const snapRes = await fetch(`http://127.0.0.1:${port}/api/canvases/${canvas.id}/face-snap?x=0&y=0&span=1024`);
    assert.equal(snapRes.status, 200);
    const snapTile = decodeBinaryTile(await snapRes.arrayBuffer());
    assert.equal(snapTile.strokes.length, 1);

    const fbRes = await fetch(`http://127.0.0.1:${port}/api/face-batch?q=${canvas.id}:0:0:1024:77`);
    assert.equal(fbRes.status, 200);
    const fbEntries = decodeBinaryBatch(await fbRes.arrayBuffer());
    assert.equal(fbEntries.length, 1);
    assert.equal(fbEntries[0].key, 77);
    assert.equal(fbEntries[0].tile.strokes.length, 1);

    // Deduplicated viewport /tile-batch endpoint
    const tbRes = await fetch(`http://127.0.0.1:${port}/api/canvases/${canvas.id}/tile-batch?z=0&tiles=0:0,1:0`);
    assert.equal(tbRes.status, 200);
    const tbEntries = decodeDeduplicatedTileBatch(await tbRes.arrayBuffer());
    assert.equal(tbEntries.length, 2);
    assert.equal(tbEntries[0].x, 0);
    assert.equal(tbEntries[0].tile.strokes.length, 1);
    assert.equal(tbEntries[1].x, 1);
    assert.equal(tbEntries[1].tile.strokes.length, 0);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('binary tile codec v2 round-trips covers, flags, echoes, and multi-sheet tileStore retains cache across face switches', async () => {
  const ptsBytes = encodePoints([{ x: 0, y: 0, p: 0.5 }, { x: 40, y: 30, p: 0.8 }], 0, 0, 0.125);
  const srcTile = {
    rev: 9,
    complete: true,
    echoes: [{ x: 12, y: 18, targetZ: 3, count: 4, buried: true, macroDrawZ: -1 }],
    strokes: [
      {
        id: 42, seq: 42, brush: 'spray', color: '#e11d48', opacity: 0.8, width: 12, seed: 99,
        ox: 100.5, oy: -250.25, q: 0.125, t: 1700000000500, f: 2,
        cover: { fineZ: 3.5, fineL: 0.25 }, ptsBytes,
      },
      {
        id: 43, seq: 43, brush: 'watercolor', color: '#2563eb', opacity: 1, width: 24, seed: 101,
        ox: 120, oy: -200, q: 0.25, t: 1700000001500, ptsBytes,
      },
    ],
  };

  const dec = decodeBinaryTile(encodeBinaryTile(srcTile));
  assert.equal(dec.rev, 9);
  assert.equal(dec.complete, true);
  assert.deepEqual(dec.echoes, srcTile.echoes);
  assert.equal(dec.strokes.length, 2);
  assert.equal(dec.strokes[0].f, 2);
  assert.deepEqual(dec.strokes[0].cover, { fineZ: 3.5, fineL: 0.25 });
  assert.ok(Math.abs(dec.strokes[0].ox - 100.5) < 1e-3);
  assert.equal(dec.strokes[1].t, 1700000001500);

  const batchDec = decodeBinaryBatch(encodeBinaryBatch([{ key: 5, buf: encodeBinaryTile(srcTile) }]));
  assert.equal(batchDec.length, 1);
  assert.equal(batchDec[0].key, 5);
  assert.equal(batchDec[0].tile.strokes.length, 2);

  const vBatchDec = decodeDeduplicatedTileBatch(encodeDeduplicatedTileBatch({
    rev: 9,
    strokes: srcTile.strokes,
    tiles: [
      { x: 0, y: 0, complete: true, echoes: srcTile.echoes, indices: [0, 1] },
      { x: 1, y: 0, complete: true, echoes: [], indices: [1] },
    ],
  }));
  assert.equal(vBatchDec.length, 2);
  assert.equal(vBatchDec[0].tile.strokes.length, 2);
  assert.equal(vBatchDec[1].tile.strokes.length, 1);
  assert.equal(vBatchDec[0].tile.strokes[1], vBatchDec[1].tile.strokes[0]); // shared reference!

  // Multi-sheet cache retention across face switches (0 fetches on revisit!)
  let fetches = 0;
  const mockCtx = {
    save() {}, restore() {}, setTransform() {}, clearRect() {}, drawImage() {},
    beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() {}, fill() {},
    fillRect() {}, arc() {}, ellipse() {}, closePath() {}, setLineDash() {},
  };
  const makeCanvas = (w = 512, h = 512) => ({ width: w, height: h, getContext: () => mockCtx });
  const store = createTileStore(null, {
    fetchTileFn: async () => {
      fetches++;
      return { ok: true, data: { rev: 1, complete: true, strokes: [srcTile.strokes[1]], echoes: [] } };
    },
    makeCanvas,
  });
  const cam = createCamera();
  store.setCanvasId(10);
  store.drawVisible(mockCtx, cam, 256, 256, 1, 100, false);
  await new Promise((r) => setTimeout(r, 15));
  const afterFaceA = fetches;
  assert.ok(afterFaceA > 0);
  store.setCanvasId(11);
  store.drawVisible(mockCtx, cam, 256, 256, 1, 150, false);
  await new Promise((r) => setTimeout(r, 15));
  const afterFaceB = fetches;
  assert.ok(afterFaceB > afterFaceA);
  // Switching back to face 10 hits retained multi-sheet cache with ZERO new HTTP fetches!
  store.setCanvasId(10);
  store.drawVisible(mockCtx, cam, 256, 256, 1, 200, false);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(fetches, afterFaceB, 'revisiting face 10 must reuse cached tiles with zero fetches');
});

test('deep-zoom colossal stroke culling prevents giant Skia tessellation and unified 3D mesh + face snap math are exact', () => {
  // 1) Verify unified watertight Euler topology V - E + F = 2 for all 5 Platonic solids
  const expected = [
    ['tetrahedron', 4, 6, 4],
    ['cube', 8, 12, 6],
    ['octahedron', 6, 12, 8],
    ['dodecahedron', 20, 30, 12],
    ['icosahedron', 12, 30, 20],
  ];
  for (const [name, V, E, F] of expected) {
    const mesh = getUnifiedMesh(name);
    assert.equal(mesh.verts3D.length, V, `${name} welded vertices`);
    assert.equal(mesh.edges.length, E, `${name} unique shared edges`);
    assert.equal(mesh.faceVerts.length, F, `${name} faces`);
    for (const ed of mesh.edges) {
      assert.ok(ed.faceA >= 0 && ed.faceB >= 0 && ed.faceA !== ed.faceB, `${name} edge must weld 2 distinct faces`);
    }
  }

  // 2) Verify face snap pose snaps dead-on perpendicular to target face and full zoom range works
  const cam = createFreeRoamCamera('tetrahedron', 0);
  const pose2 = cam.computeFacePose(2, cam.state.baseDist);
  cam.slerpPose(cam.getPose(), pose2, 1);
  const solidState = createSolidState({ solid: 'tetrahedron', face: 0 });
  const fts = computeTransposedFaceTransforms('tetrahedron', 0, { x: 0, y: 0, z: 0 }, solidState, 'transposed');
  assert.equal(cam.getMostAlignedFace(fts), 2, 'snapped pose aligns directly to face 2');
  cam.dolly(-1.5);
  assert.ok(cam.getZoomOffset() > 1.0, 'dolly-in increases zoom offset');
  const hitSnapped = cam.pickFaceAt(500, 400, 1000, 800, [fts[2]], 300);
  assert.ok(hitSnapped && hitSnapped.faceIndex === 2, 'center raycast hits snapped isolated face');

  // 3) Verify deep-zoom colossal strokes (500,000 px wide!) never pass huge lineWidth to Skia & miss-tile strokes return false
  const store = createStrokeStore();
  const clip = { minx: 0, maxx: 512, miny: 0, maxy: 512 };
  const q = 0.5;
  const missRaw = {
    id: 9001, brush: 'pen', color: '#111111', opacity: 1, width: 20, seed: 1, ox: -50, oy: 100, q,
    ptsBytes: encodePoints([{ x: -50, y: 100, p: 0.5 }, { x: 100, y: -50, p: 0.5 }], -50, 100, q),
  };
  const missRec = store.retain(missRaw);
  let maxLw = 0;
  let fillRects = 0;
  const recCtx = {
    fillStyle: '', strokeStyle: '', globalAlpha: 1, lineCap: '', lineJoin: '',
    set lineWidth(v) { if (v > maxLw) maxLw = v; },
    get lineWidth() { return maxLw; },
    save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
    quadraticCurveTo() {}, rect() {}, clip() {}, stroke() {}, fill() {},
    fillRect() { fillRects++; },
  };
  assert.equal(drawStrokeIntoRect(recCtx, missRec, 0, 0, 1024, clip), false, 'off-tile deep-zoom stroke must cull cleanly');

  const giantRaw = {
    id: 9002, brush: 'watercolor', color: '#e11d48', opacity: 0.8, width: 500, seed: 2, ox: 0, oy: 0, q,
    ptsBytes: encodePoints([{ x: -10, y: 0.25, p: 0.5 }, { x: 10, y: 0.25, p: 0.5 }], 0, 0, q),
  };
  const giantRec = store.retain(giantRaw);
  assert.equal(drawStrokeIntoRect(recCtx, giantRec, 0, 0, 1024, clip), true);
  assert.equal(fillRects, 1, 'colossal interior stroke must render via single fillRect');
  assert.equal(maxLw, 0, 'colossal stroke must never pass 512,000 px lineWidth to Canvas2D');
});

test('3D Volume radial zoom shells, intersecting dihedral planes, Origin-only sharing, and /api/volume-batch', async () => {
  // 1) Largest drawings (negative drawZ) form the outer surface; smallest drawings (positive drawZ) nest at center (0,0,0)
  for (const name of SOLIDS) {
    const sh = getSolid(name);
    const cd = shapeCenterDist(sh);
    assert.ok(Math.abs(cd - sh.centerDist) < 1e-12, `${name} must use exact solid centerDist`);
    const rOuter = volumeShellRadius(name, -5);
    const rMid = volumeShellRadius(name, 0);
    const rInner = volumeShellRadius(name, 6);
    assert.ok(Math.abs(rOuter - cd * 32) < 1e-9, `${name} z=-5 outer shell radius`);
    assert.ok(Math.abs(rMid - cd) < 1e-9, `${name} z=0 mid shell radius`);
    assert.ok(Math.abs(rInner - cd / 64) < 1e-9, `${name} z=+6 center shell radius`);
    assert.ok(rOuter > rMid && rMid > rInner && rInner > 0);

    // Adjacent faces' strokes at the shared edge midpoint meet at the EXACT same 3D point across every zoom level!
    const adj = getFaceAdjacency(name);
    const nb = adj[0].edgeNeighbors[0];
    const f0 = sh.faces[0];
    const f1 = sh.faces[nb.face];
    for (const z of [-3, 0, 4]) {
      const s = 2 ** (-z);
      const pA = strokePointTo3D(f0, nb.midSelfUv[0] * VOLUME_WORLD_UNIT * s, nb.midSelfUv[1] * VOLUME_WORLD_UNIT * s, z, cd);
      const pB = strokePointTo3D(f1, nb.midOtherUv[0] * VOLUME_WORLD_UNIT * s, nb.midOtherUv[1] * VOLUME_WORLD_UNIT * s, z, cd);
      const d = Math.hypot(pA[0] - pB[0], pA[1] - pB[1], pA[2] - pB[2]);
      assert.ok(d < 1e-9, `${name} z=${z} adjacent angled planes must intersect cleanly at shared edge (err=${d})`);
    }

    // Round-trip volume3DToFaceLocal
    const sample = strokePointTo3D(f0, 120, -80, 2, cd);
    const back = volume3DToFaceLocal(f0, sample, cd);
    assert.ok(Math.abs(back.wx - 120) < 1e-6 && Math.abs(back.wy - (-80)) < 1e-6 && Math.abs(back.z - 2) < 1e-6);
  }

  // 2) Exact view-space near-plane segment clipping
  assert.equal(clipSegmentNear3D([0, 0, 0.01], [1, 1, 0.02], 0.05), null);
  const clipped = clipSegmentNear3D([0, 0, 0], [2, 4, 2], 1);
  assert.ok(clipped && Math.abs(clipped[0][0] - 1) < 1e-9 && Math.abs(clipped[0][1] - 2) < 1e-9 && Math.abs(clipped[0][2] - 1) < 1e-9);

  // 3) Origin plane (face 0) is shared across EVERY shape, and NO other face is shared between shapes
  const solidState = createSolidState({ solid: 'cube', face: 0 });
  const fakeSheets = [
    { face: 'tetrahedron-1', id: 101 }, { face: 'tetrahedron-2', id: 102 }, { face: 'tetrahedron-3', id: 103 },
    { face: 'cube-1', id: 201 }, { face: 'cube-2', id: 202 }, { face: 'cube-3', id: 203 }, { face: 'cube-4', id: 204 }, { face: 'cube-5', id: 205 },
    { face: 'octahedron-1', id: 301 },
  ];
  solidState.setRootCanvas({ id: 1, sheets: fakeSheets });
  const nonOriginIds = new Set();
  for (const name of ['flat', ...SOLIDS]) {
    assert.equal(solidState.sheetIdFor(name, 0), 1, `${name} face 0 must always be Origin`);
    const count = name === 'flat' ? 1 : getSolid(name).faces.length;
    for (let fi = 1; fi < count; fi++) {
      const sid = solidState.sheetIdFor(name, fi);
      if (sid != null) {
        assert.notEqual(sid, 1);
        assert.ok(!nonOriginIds.has(sid), `non-origin sheet ${sid} must never be shared across shapes`);
        nonOriginIds.add(sid);
      }
    }
  }
  assert.equal(nonOriginIds.size, fakeSheets.length, 'all distinct non-origin child sheets resolved uniquely');

  // 4) Live HTTP test of GET /api/volume-batch across Origin + per-shape child faces & multiple zoom bands
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-vol-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'strong-master-pass-123' }, dataDir: dir });
  try {
    startCanvas(app.dbCtx, { title: 'Volume Test', closesAt: null }, Date.now(), app.config);
    const { port } = await app.listen(0, '127.0.0.1');
    const postStroke = (canvasId, payload) => new Promise((resolve, reject) => {
      const body = JSON.stringify(payload);
      const req = http.request({
        host: '127.0.0.1', port, path: `/api/canvases/${canvasId}/strokes`, method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Origin: `http://127.0.0.1:${port}`,
        },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      req.end(body);
    });

    const cur = JSON.parse((await rawGet(port, '/api/state')).buf.toString('utf8'));
    const rootId = cur.canvas.id;

    // Post outer-surface (z=-3), mid (z=0), and inner-core (z=+4) strokes on Origin, plus strokes on cube-1 and tetrahedron-1
    const makePayload = (face, z) => {
      const q = 0.25 / (2 ** z);
      const span = 120 / (2 ** z);
      const pts = [{ x: -span, y: 0, p: 0.5 }, { x: span, y: span * 0.5, p: 0.5 }];
      return {
        ...(face ? { face } : {}),
        brush: 'pen',
        color: '#2563eb',
        opacity: 1,
        width: 8 / (2 ** z),
        seed: 7,
        ox: -span,
        oy: 0,
        q,
        pts: toBase64(encodePoints(pts, -span, 0, q)),
      };
    };

    for (const z of [-3, 0, 4]) {
      const r = await postStroke(rootId, makePayload(null, z));
      assert.equal(r.status, 201, `origin stroke z=${z}`);
    }
    const rc1 = await postStroke(rootId, makePayload('cube-1', 0));
    assert.equal(rc1.status, 201);
    const rt1 = await postStroke(rootId, makePayload('tetrahedron-1', 0));
    assert.equal(rt1.status, 201);

    const afterCur = JSON.parse((await rawGet(port, '/api/state')).buf.toString('utf8'));
    const cube1Id = afterCur.canvas.sheets.find((s) => s.face === 'cube-1')?.id;
    const tet1Id = afterCur.canvas.sheets.find((s) => s.face === 'tetrahedron-1')?.id;
    assert.ok(Number.isInteger(cube1Id) && Number.isInteger(tet1Id) && cube1Id !== tet1Id);

    // Fetch Cube volume batch (Origin + cube-1) at z=0: should see outer, mid, inner Origin strokes AND cube-1, NOT tetrahedron-1
    const vbRes = await rawGet(port, `/api/volume-batch?q=${rootId}:0:0:0:0:1,${cube1Id}:0:0:0:1:0`);
    assert.equal(vbRes.status, 200);
    const decoded = decodeBinaryBatch(new Uint8Array(vbRes.buf.buffer, vbRes.buf.byteOffset, vbRes.buf.byteLength));
    assert.equal(decoded.length, 2);
    assert.equal(decoded[0].key, 0);
    assert.ok(decoded[0].tile.strokes.length >= 2, `Origin volume shell should return multi-band strokes, got ${decoded[0].tile.strokes.length}`);
    assert.equal(decoded[1].key, 1);
    assert.equal(decoded[1].tile.strokes.length, 1);
    const cubeStrokeId = rc1.json.stroke ? rc1.json.stroke.id : rc1.json.id;
    assert.equal(decoded[1].tile.strokes[0].id, cubeStrokeId, 'Cube batch contains cube-1 stroke and never tetrahedron-1');
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tile-batch never starves per-tile hidden/completeness flags across multi-tile viewports, and Z-axis slicing scales with zoom', async () => {
  // 1) Z-axis stroke slicing math: stays under 4/sec server rate limit and triggers on zoom scale drop
  assert.equal(shouldSliceZStroke(1, 1.1, 500), false, 'tiny zoom delta should not slice prematurely');
  assert.equal(shouldSliceZStroke(1, 2.0, 100), false, 'rapid zoom inside min slice interval waits for rate pacing');
  assert.equal(shouldSliceZStroke(1, 2 ** Z_SLICE_OCTAVES, Z_SLICE_MIN_MS), true, 'zooming in by Z_SLICE_OCTAVES slices cleanly');
  assert.equal(shouldSliceZStroke(4, 4 / (2 ** Z_SLICE_OCTAVES), Z_SLICE_MIN_MS), true, 'zooming out by Z_SLICE_OCTAVES slices cleanly');
  assert.ok(1000 / Z_SLICE_MIN_MS < 4.0, 'Z-axis slice cadence stays safely below 4 strokes/sec rate limit');

  // 2) Multi-tile tile-batch completeness parity: tile A having >150 sub-pixel strokes must NEVER starve tile B into complete=true!
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-batch-comp-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'strong-master-pass-123' }, dataDir: dir });
  try {
    const started = startCanvas(app.dbCtx, { title: 'Batch Completeness', closesAt: null }, Date.now(), app.config);
    const rootId = started.canvas.id;
    const { port } = await app.listen(0, '127.0.0.1');

    // Insert 2,100 strokes directly into DB (> GRID_MIN_STROKES so tiered spatial grid is active!):
    // - 1,900 tiny strokes in tile(0,0) at z=-1 ([0..1024, 0..1024], extent=0.4 < minExtent=1.0)
    // - 10 tiny strokes in tile(1,0) at z=-1 ([1024..2048, 0..1024], extent=0.4 < minExtent=1.0)
    // - 200 visible strokes across tile(0,0) & tile(1,0)
    const now = Date.now();
    const tinyQ = 1 / (8 * 16);
    const visQ = 1 / 8;
    const insertOne = (ox, oy, span, q, w) => {
      const pts = [{ x: ox, y: oy, p: 0.5 }, { x: ox + span, y: oy + span * 0.5, p: 0.5 }];
      const bytes = encodePoints(pts, ox, oy, q);
      const ext = span + 2 * w;
      const r = app.dbCtx.stmts.insertStroke.run(
        rootId, 'seed-batch-test', '127.0.0.1', 'pen', '#18181b', 1, w, 1, ox, oy, q,
        bytes, ext, bytes.length + 48, 250, now,
      );
      app.dbCtx.stmts.insertStrokeRt.run(Number(r.lastInsertRowid), ox - w, ox + span + w, oy - w, oy + span * 0.5 + w, rootId);
    };
    app.dbCtx.tx(() => {
      for (let i = 0; i < 1900; i++) insertOne(10 + (i % 900), 10 + Math.floor(i / 900) * 10, 0.25, tinyQ, 0.05);
      for (let i = 0; i < 10; i++) insertOne(1100 + i * 20, 100, 0.25, tinyQ, 0.05);
      for (let i = 0; i < 100; i++) insertOne(20 + i * 8, 50, 20, visQ, 4);
      for (let i = 0; i < 100; i++) insertOne(1050 + i * 8, 50, 20, visQ, 4);
      app.dbCtx.db.prepare('UPDATE canvases SET stroke_count = 2110, total_strokes = 2110, rev = rev + 1 WHERE id = ?').run(rootId);
    });

    // Request tile-batch at z=-1 covering tile(0,0), tile(1,0), and empty tile(2,0)
    const bRes = await rawGet(port, `/api/canvases/${rootId}/tile-batch?z=-1&tiles=0:0,1:0,2:0`);
    assert.equal(bRes.status, 200);
    const bTiles = decodeDeduplicatedTileBatch(new Uint8Array(bRes.buf.buffer, bRes.buf.byteOffset, bRes.buf.byteLength));
    const t0 = bTiles.find((t) => t.x === 0 && t.y === 0).tile;
    const t1 = bTiles.find((t) => t.x === 1 && t.y === 0).tile;
    const t2 = bTiles.find((t) => t.x === 2 && t.y === 0).tile;

    assert.equal(t0.strokes.length, 100, 'tile(0,0) gets all 100 visible strokes');
    assert.equal(t1.strokes.length, 100, 'tile(1,0) gets all 100 visible strokes');
    assert.equal(t0.complete, false, 'tile(0,0) has hidden fine strokes so complete MUST be false');
    assert.equal(t1.complete, false, 'tile(1,0) MUST NOT be starved by tile(0,0) hidden cap — complete MUST be false so zooming in loads its fine drawings!');
    assert.equal(t2.strokes.length, 0);
    assert.equal(t2.complete, true, 'truly empty tile(2,0) can still synthesize complete=true');

    // Verify zooming in to z=+2 on tile(1,0) area ([1024..1536]) loads those 10 tiny drawings!
    const z2Res = await rawGet(port, `/api/canvases/${rootId}/tile-batch?z=2&tiles=8:0,9:0,10:0`);
    assert.equal(z2Res.status, 200);
    const z2Tiles = decodeDeduplicatedTileBatch(new Uint8Array(z2Res.buf.buffer, z2Res.buf.byteOffset, z2Res.buf.byteLength));
    const fineIds = new Set();
    for (const e of z2Tiles) {
      for (const s of e.tile.strokes) {
        if (s.q === tinyQ) fineIds.add(s.id);
      }
    }
    assert.equal(fineIds.size, 10, 'zooming into tile(1,0) loads all 10 fine drawings');
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
