// 3D Volume Free Roam Camera View: flies freely inside & around the 3D volume formed by all angled
// planes of the active shape. Drawings map radially by zoom level so the smallest drawings nest in
// the center (0, 0, 0) and the largest drawings form the outer faceted surface of the shape.
// The Origin plane (face 0) is always fully visible from every shape and is the only shared face.
// Includes full 6-DoF roam/zoom controls and a Snap Face tool that aligns perpendicular to a face
// and isolates ONLY that face's drawings.

import {
  VOLUME_WORLD_UNIT,
  clipSegmentNear3D,
  computeTransposedFaceTransforms,
  createFreeRoamCamera,
  getFreeRoamShape,
  getUnifiedMesh,
  shapeCenterDist,
  volume3DToFaceLocal,
} from '../shared/free-roam-math.js';
import { fetchVolumeBatch } from './net.js';
import { decodeFaceStrokes, decodeVolumeStroke, paintVolume } from './volume-strokes.js';
import { createRoamHud } from './roam-hud.js';
import { createSpaceBrush } from './space-brush.js';
import { createSpaceLayer } from './space-layer.js';
import { marksAt, paintSpaceMark, traceMark } from './space-paint.js';
import { SPACE_UNIT, planeToSpace, viewBasis } from '../shared/space-math.js';

const SNAP_ANIM_MS = 280;
const FETCH_RETRY_MS = 1500;
// While the view moves on a device that cannot keep up, strokes are painted at a lower resolution
// and specks are skipped. A still view is always repainted at full quality.
const DETAIL_LEVELS = [{ scale: 1, minPx: 1.2 }, { scale: 0.66, minPx: 4 }, { scale: 0.45, minPx: 9, plain: true }];
const SLOW_FRAME_MS = 24;
const SLOW_FRAMES_TO_DROP = 2;
const FAST_FRAMES_TO_RAISE = 90;
function easeOutCubic(t) {
  const u = Math.max(0, Math.min(1, t));
  return 1 - (1 - u) ** 3;
}

// `host` lends the 3D brush its tools (see main.js); without it the view is for looking only.
export function createFreeRoamView({ stageEl, camera, renderer, solidState, host = null, onExit, onLandAt }) {
  let active = false;
  let roamSolid = null;
  let roamRoot = null;
  let roamCam = null;
  let shapeObj = null;
  let meshObj = null;
  let faceTransforms = [];
  let hoveredFace = -1;
  let snappedFace = -1; // >= 0: snapped perpendicular to this face & isolating ONLY its drawings
  let snapAnim = null;  // { fromPose, toPose, t0, dur, targetFace, isolating }
  let nsfwEnabled = Boolean(renderer && renderer.isNsfwFilterEnabled && renderer.isNsfwFilterEnabled());
  let maxTimeMs = renderer && renderer.getMaxTime ? renderer.getMaxTime() : null;
  const keysHeld = new Set();
  let lastKeyTick = 0;

  // Per-face 3D stroke volume cache: faceIndex -> { sheetId, fetchKey, strokes[] }
  const faceVolumes = new Map();
  let volumeInflight = false;
  let lastFetchKey = '';
  let volumeAbort = null;
  let showGuides = true;
  let wholePlanes = false; // true: also show art lying beyond the outline of its own face
  let lateEvents = [];     // live changes that arrive while strokes are still loading
  let retryTimer = 0;
  let settleTimer = 0;
  let detailLevel = 0;
  let slowFrames = 0;
  let fastFrames = 0;
  let coarseCanvas = null;
  let backdrop = null;
  let lastFrameAt = 0;
  let lastView = null;

  let hud = null;
  let facesVersion = 0;    // counts changes of the loaded face strokes
  let brushOn = false;     // the 3D brush paints instead of turning the view
  let spaceHeld = false;
  let frozen = null;       // { key, canvas }: the scene behind the mark being painted
  let picked = new Set();  // marks a moderator has selected
  let tapHandler = null;
  let spot = null;         // { view, bbox, until }: dashed frame around a drawing in the air

  const layer = createSpaceLayer({ solidState, onChange: () => { if (active) renderer.scheduleDraw(); } });
  const brush = host ? createSpaceBrush({
    getView: currentView,
    getMarks: visibleMarks,
    getSolid: () => solidState.solid,
    host,
    onChange: () => renderer.scheduleDraw(),
  }) : null;

  function currentView() {
    const { vw, vh } = renderer.size;
    return {
      M: roamCam.viewMatrix(),
      q: roamCam.state.q,
      pos: roamCam.state.pos,
      near: roamCam.getNear(),
      fLen: (Math.min(vw, vh) * 0.5) / Math.tan((roamCam.state.fovDeg * Math.PI) / 360),
      halfW: vw * 0.5,
      halfH: vh * 0.5,
      vw,
      vh,
      camDist: roamCam.getDistance(),
      zCam: roamCam.getZoomOffset(),
    };
  }

  function visibleMarks() {
    return layer.marks.filter((m) => !(nsfwEnabled && m.f > 0) && !(maxTimeMs != null && m.t != null && m.t > maxTimeMs));
  }

  function setBrush(on) {
    const next = Boolean(on && brush && host.canDraw());
    if (next === brushOn) return;
    brushOn = next;
    if (brushOn) unsnapFaces();
    else {
      brush.cancel();
      host.hover(null);
    }
    document.body.classList.toggle('space-brush-on', brushOn);
    host.onMode(brushOn);
    syncHud();
    renderer.scheduleDraw();
  }

  function ensureHud() {
    if (hud || typeof document === 'undefined') return;
    hud = createRoamHud({
      stepFace: stepSnapFace,
      toggleSnap: toggleSnapFace,
      zoom(amount) { if (roamCam) { roamCam.dolly(amount); syncHud(); renderer.scheduleDraw(); } },
      toggleGuides,
      togglePlanes: toggleWholePlanes,
      reset() {
        snappedFace = -1;
        snapAnim = null;
        if (roamCam) resetCameraForCurrentZoom();
        syncHud();
        renderer.scheduleDraw();
      },
      toggleBrush: brush ? () => setBrush(!brushOn) : null,
      land: landAtCenter,
      exit,
    });
  }

  function syncHud() {
    if (!hud) return;
    if (!active) { hud.hide(); return; }
    hud.sync({
      solid: solidState.solid,
      zoom: roamCam ? roamCam.getZoomOffset() : 0,
      hoveredFace,
      snappedFace,
      showGuides,
      wholePlanes,
      multiFace: Boolean(shapeObj && shapeObj.faces.length > 1),
      brushOn,
    });
  }

  function toggleGuides() {
    showGuides = !showGuides;
    syncHud();
    renderer.scheduleDraw();
  }

  function toggleWholePlanes() {
    wholePlanes = !wholePlanes;
    syncHud();
    renderer.scheduleDraw(true);
  }

  function recomputeTransforms() {
    const activeCam = camera.getCoords();
    faceTransforms = computeTransposedFaceTransforms(
      solidState.solid,
      solidState.faceIndex,
      activeCam,
      solidState,
      'origin',
    );
  }

  function resetCameraForCurrentZoom() {
    if (!roamCam || !shapeObj) return;
    const startZ = Math.max(-5, Math.min(8, camera.z ?? 0));
    const startDist = roamCam.state.baseDist * (2 ** (-startZ));
    // Orbit around the 3D volume center (0, 0, 0) so zooming flies cleanly from outer surface to center!
    const pose = roamCam.computeFacePose(solidState.faceIndex, startDist);
    const f = shapeObj.faces[solidState.faceIndex] || shapeObj.faces[0];
    roamCam.setPose({
      ...pose,
      pivot: [0, 0, 0],
      pos: [f.n[0] * startDist, f.n[1] * startDist, f.n[2] * startDist],
    });
    // Give a gentle 3D isometric angle on entry so the intersecting volume planes read immediately!
    if (shapeObj.name !== 'flat') {
      roamCam.orbit(0.42, -0.28);
    }
  }

  function snapToFace(targetIdx, preserveZoom = true) {
    if (!roamCam || !shapeObj) return;
    const safeIdx = ((targetIdx % shapeObj.faces.length) + shapeObj.faces.length) % shapeObj.faces.length;
    setBrush(false); // marks in the air are never shown on a face
    const curDist = preserveZoom ? roamCam.getDistance() : roamCam.state.baseDist * (2 ** (-Math.max(-5, Math.min(8, camera.z ?? 0))));
    const fromPose = roamCam.getPose();
    const toPose = roamCam.computeFacePose(safeIdx, curDist);
    snappedFace = safeIdx;
    hoveredFace = safeIdx;
    snapAnim = { fromPose, toPose, t0: performance.now(), dur: SNAP_ANIM_MS, targetFace: safeIdx, isolating: true };
    syncHud();
    renderer.scheduleDraw(true);
  }

  function stepSnapFace(delta) {
    if (!shapeObj) return;
    const base = snappedFace >= 0 ? snappedFace : (roamCam ? roamCam.getMostAlignedFace(faceTransforms) : solidState.faceIndex);
    snapToFace(base + delta, true);
  }

  function unsnapFaces() {
    if (snappedFace < 0) return;
    snappedFace = -1;
    snapAnim = null;
    syncHud();
    renderer.scheduleDraw(true);
  }

  function toggleSnapFace() {
    if (!roamCam) return;
    if (snappedFace >= 0) {
      unsnapFaces();
      return;
    }
    const target = roamCam.getMostAlignedFace(faceTransforms);
    snapToFace(target, true);
  }

  function maybeFetchVolumeStrokes() {
    if (!roamCam || !shapeObj || volumeInflight) return;
    const zCam = Math.max(-11, Math.min(11, roamCam.getZoomOffset()));
    const qz = Math.round(zCam * 2) * 0.5;
    const piv = roamCam.state.pivot;
    const baseR = shapeCenterDist(shapeObj);
    const step = 180 / (2 ** qz);

    const items = [];
    const keyParts = [];
    for (let fi = 0; fi < shapeObj.faces.length; fi++) {
      // When snapped, prioritize loading the snapped face (still allow Origin + active shape sheets!)
      const sid = solidState.sheetIdFor(shapeObj.name, fi);
      if (sid == null) continue;
      const face = shapeObj.faces[fi];
      const loc = volume3DToFaceLocal(face, piv, baseR);
      const rx = Math.round(loc.wx / step);
      const ry = Math.round(loc.wy / step);
      items.push({ cid: sid, x: rx * step, y: ry * step, z: qz, key: fi, isOrigin: fi === 0 });
      keyParts.push(`${fi}:${sid}:${rx}:${ry}`);
    }
    const fetchKey = `${shapeObj.name}|${qz}|${keyParts.join(',')}`;
    if (fetchKey === lastFetchKey || items.length === 0) return;

    lastFetchKey = fetchKey;
    volumeInflight = true;
    if (volumeAbort) volumeAbort.abort();
    volumeAbort = new AbortController();
    const mySolid = shapeObj.name;
    const myFaces = shapeObj.faces;
    const myCenterDist = shapeCenterDist(shapeObj);

    fetchVolumeBatch(items, volumeAbort.signal).then((res) => {
      volumeInflight = false;
      const late = lateEvents;
      lateEvents = [];
      if (!active || !shapeObj || shapeObj.name !== mySolid) return;
      if (!res || !res.ok || !Array.isArray(res.data)) { retryFetchSoon(); return; }
      for (let i = 0; i < res.data.length; i++) {
        const entry = res.data[i];
        const fi = entry.key;
        const face = myFaces[fi];
        if (!face || !entry.tile) continue;
        const rawStrokes = entry.tile.strokes || [];
        const decoded = decodeFaceStrokes(rawStrokes, face, myCenterDist);
        faceVolumes.set(fi, { sheetId: solidState.sheetIdFor(mySolid, fi), strokes: decoded });
      }
      facesVersion++;
      for (const [type, sid, p] of late) applyLiveEvent(type, sid, p);
      renderer.scheduleDraw();
    }).catch((err) => {
      if (err && err.name === 'AbortError') return;
      volumeInflight = false;
      retryFetchSoon();
    });
  }

  function retryFetchSoon() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      if (!active) return;
      lastFetchKey = '';
      renderer.scheduleDraw();
    }, FETCH_RETRY_MS);
  }

  function drawShellWireframe(ctx, scale, vw, vh, M, strokeStyle, lineWidth, onlyFace = -1) {
    if (!meshObj || !roamCam) return;
    const near = roamCam.getNear();
    const fLen = (Math.min(vw, vh) * 0.5) / Math.tan((roamCam.state.fovDeg * Math.PI) / 360);
    const halfW = vw * 0.5;
    const halfH = vh * 0.5;

    ctx.save();
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    if (onlyFace >= 0) {
      const ring = meshObj.faceVerts[onlyFace];
      if (ring && ring.length >= 3) {
        for (let k = 0; k < ring.length; k++) {
          const va = meshObj.verts3D[ring[k]];
          const vb = meshObj.verts3D[ring[(k + 1) % ring.length]];
          const a = roamCam.worldToView([va[0] * scale, va[1] * scale, va[2] * scale], M);
          const b = roamCam.worldToView([vb[0] * scale, vb[1] * scale, vb[2] * scale], M);
          const cl = clipSegmentNear3D(a, b, near);
          if (!cl) continue;
          ctx.moveTo(halfW + (cl[0][0] / cl[0][2]) * fLen, halfH + (cl[0][1] / cl[0][2]) * fLen);
          ctx.lineTo(halfW + (cl[1][0] / cl[1][2]) * fLen, halfH + (cl[1][1] / cl[1][2]) * fLen);
        }
      }
    } else {
      for (let i = 0; i < meshObj.edges.length; i++) {
        const ed = meshObj.edges[i];
        const va = meshObj.verts3D[ed.a];
        const vb = meshObj.verts3D[ed.b];
        const a = roamCam.worldToView([va[0] * scale, va[1] * scale, va[2] * scale], M);
        const b = roamCam.worldToView([vb[0] * scale, vb[1] * scale, vb[2] * scale], M);
        const cl = clipSegmentNear3D(a, b, near);
        if (!cl) continue;
        ctx.moveTo(halfW + (cl[0][0] / cl[0][2]) * fLen, halfH + (cl[0][1] / cl[0][2]) * fLen);
        ctx.lineTo(halfW + (cl[1][0] / cl[1][2]) * fLen, halfH + (cl[1][1] / cl[1][2]) * fLen);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  // One tinted sheet per face of a shell: the far walls are darker, so the solid reads as a solid.
  function collectShellPanels(out, shell, solidity, view) {
    const scale = 2 ** (-shell);
    const { M, pos, near, fLen, halfW, halfH } = view;
    for (let fi = 0; fi < shapeObj.faces.length; fi++) {
      const pts = [];
      let vzSum = 0;
      for (const vi of meshObj.faceVerts[fi]) {
        const v = meshObj.verts3D[vi];
        const p = roamCam.worldToView([v[0] * scale, v[1] * scale, v[2] * scale], M);
        if (p[2] < near) { pts.length = 0; break; }
        vzSum += p[2];
        pts.push([halfW + (p[0] / p[2]) * fLen, halfH + (p[1] / p[2]) * fLen]);
      }
      if (pts.length < 3) continue;
      const { n, c } = shapeObj.faces[fi];
      const away = n[0] * (c[0] * scale - pos[0]) + n[1] * (c[1] * scale - pos[1]) + n[2] * (c[2] * scale - pos[2]) > 0;
      const light = 0.5 + 0.5 * (-0.35 * n[0] - 0.8 * n[1] - 0.45 * n[2]);
      const alpha = solidity * (away ? 0.2 - 0.12 * light : 0.05);
      const fill = away ? `rgba(51, 65, 120, ${alpha.toFixed(3)})` : `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
      out.push({
        vz: vzSum / pts.length,
        paint(ctx) {
          ctx.globalAlpha = 1;
          ctx.fillStyle = fill;
          ctx.beginPath();
          for (const [x, y] of pts) ctx.lineTo(x, y);
          ctx.closePath();
          ctx.fill();
        },
      });
    }
  }

  function chooseDetail(now, M, camDist) {
    const pos = roamCam.state.pos;
    const moving = Boolean(lastView) && (lastView.camDist !== camDist
      || lastView.M.some((v, i) => v !== M[i]) || lastView.pos.some((v, i) => v !== pos[i]));
    const gap = now - lastFrameAt;
    lastFrameAt = now;
    lastView = { M: [...M], pos: [...pos], camDist };
    if (!moving) { slowFrames = 0; return DETAIL_LEVELS[0]; }
    if (gap > SLOW_FRAME_MS && gap < 400) { slowFrames++; fastFrames = 0; } else { slowFrames = 0; fastFrames++; }
    if (slowFrames >= SLOW_FRAMES_TO_DROP && detailLevel < DETAIL_LEVELS.length - 1) {
      detailLevel++;
      slowFrames = 0;
    } else if (fastFrames >= FAST_FRAMES_TO_RAISE && detailLevel > 0) {
      detailLevel--;
      fastFrames = 0;
    }
    return DETAIL_LEVELS[detailLevel];
  }

  // The backdrop never changes, so its gradient is painted once per window size.
  function paintBackdrop(ctx, vw, vh) {
    if (!backdrop || backdrop.width !== Math.ceil(vw) || backdrop.height !== Math.ceil(vh)) {
      backdrop = document.createElement('canvas');
      backdrop.width = Math.ceil(vw);
      backdrop.height = Math.ceil(vh);
      const bctx = backdrop.getContext('2d');
      const grad = bctx.createRadialGradient(vw * 0.5, vh * 0.5, 20, vw * 0.5, vh * 0.5, Math.max(vw, vh) * 0.78);
      grad.addColorStop(0, '#f8fafc');
      grad.addColorStop(0.62, '#eef3fa');
      grad.addColorStop(1, '#dce5f4');
      bctx.fillStyle = grad;
      bctx.fillRect(0, 0, backdrop.width, backdrop.height);
    }
    ctx.drawImage(backdrop, 0, 0, vw, vh);
  }

  function beginCoarseLayer(vw, vh, scale) {
    if (!coarseCanvas) coarseCanvas = document.createElement('canvas');
    const w = Math.ceil(vw * scale);
    const h = Math.ceil(vh * scale);
    if (coarseCanvas.width !== w || coarseCanvas.height !== h) { coarseCanvas.width = w; coarseCanvas.height = h; }
    const lctx = coarseCanvas.getContext('2d');
    lctx.setTransform(1, 0, 0, 1, 0, 0);
    lctx.clearRect(0, 0, w, h);
    lctx.setTransform(w / vw, 0, 0, h / vh, 0, 0);
    return lctx;
  }

  function scheduleSettle() {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { if (active) renderer.scheduleDraw(true); }, 140);
  }

  function draw(ctx, vw, vh, dpr, now) {
    if (!active || !roamCam || !shapeObj || !meshObj) return false;

    let keepAnimating = false;
    let otherAlpha = snappedFace >= 0 ? 0 : 1;

    if (snapAnim) {
      const rawT = Math.min(1, (now - snapAnim.t0) / snapAnim.dur);
      const e = easeOutCubic(rawT);
      roamCam.slerpPose(snapAnim.fromPose, snapAnim.toPose, e);
      otherAlpha = snapAnim.isolating ? Math.max(0, 1 - e * 1.6) : e;
      if (rawT >= 1) {
        roamCam.setPose(snapAnim.toPose);
        snapAnim = null;
        otherAlpha = snappedFace >= 0 ? 0 : 1;
      } else {
        keepAnimating = true;
      }
    }

    // Smooth 6-DoF WASD / Arrow / Q / E / +/- flight & exponential zoom
    if (keysHeld.size > 0) {
      const dt = Math.min(0.05, Math.max(0.004, (now - (lastKeyTick || now)) * 0.001));
      lastKeyTick = now;
      const moveSpd = roamCam.getDistance() * 0.95 * dt;
      const rotSpd = 1.65 * dt;
      let mr = 0, md = 0, mf = 0;
      if (keysHeld.has('w') || keysHeld.has('arrowup')) {
        if (snappedFace >= 0) md -= moveSpd; else mf += moveSpd;
      }
      if (keysHeld.has('s') || keysHeld.has('arrowdown')) {
        if (snappedFace >= 0) md += moveSpd; else mf -= moveSpd;
      }
      if (keysHeld.has('d') || keysHeld.has('arrowright')) mr += moveSpd;
      if (keysHeld.has('a') || keysHeld.has('arrowleft')) mr -= moveSpd;
      if (keysHeld.has(' ')) md -= moveSpd;
      if (keysHeld.has('c')) md += moveSpd;
      if (mr || md || mf) { snapAnim = null; roamCam.moveLocal(mr, md, mf); }
      if (keysHeld.has('+') || keysHeld.has('=')) { snapAnim = null; roamCam.dolly(-1.8 * dt); }
      if (keysHeld.has('-') || keysHeld.has('_')) { snapAnim = null; roamCam.dolly(1.8 * dt); }
      if (snappedFace < 0 && !brush?.painting) {
        if (keysHeld.has('q')) roamCam.roll(-rotSpd);
        if (keysHeld.has('e')) roamCam.roll(rotSpd);
      }
      syncHud();
      keepAnimating = true;
    } else {
      lastKeyTick = 0;
    }

    // Stream multi-scale volume strokes around the camera's current 3D shell
    maybeFetchVolumeStrokes();

    if (snappedFace < 0) layer.loadAround(roamCam.state.pivot, roamCam.getDistance());
    if (layer.tick(now)) keepAnimating = true;
    if (brush && brush.painting && brush.tick(now)) keepAnimating = true;

    const view = currentView();
    if (brush && brush.painting) {
      // Only the new mark changes while painting, so what lies behind it is painted once and kept.
      const key = [...view.pos, ...view.q, vw, vh, layer.version, facesVersion, showGuides, wholePlanes, nsfwEnabled].join();
      if (!frozen || frozen.key !== key) {
        const canvas = frozen ? frozen.canvas : document.createElement('canvas');
        const w = Math.round(vw * dpr), h = Math.round(vh * dpr);
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        const fctx = canvas.getContext('2d');
        fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        paintScene(fctx, view, otherAlpha, now);
        frozen = { key, canvas };
      }
      ctx.drawImage(frozen.canvas, 0, 0, vw, vh);
      const live = brush.live();
      if (live) paintSpaceMark(ctx, live, view, 1);
    } else {
      frozen = null;
      paintScene(ctx, view, otherAlpha, now);
    }
    if (picked.size > 0) for (const m of layer.marks) if (picked.has(m.id)) traceMark(ctx, m, view);
    if (spot) drawSpot(ctx, view, now);
    return keepAnimating;
  }

  function paintScene(ctx, view, otherAlpha, now) {
    const { M, camDist, zCam, halfW, halfH, vw, vh } = view;
    // Light backdrop, so both black ink and bright neon read clearly.
    paintBackdrop(ctx, vw, vh);

    // 1. Outlines of the nested shells. They cross-fade as you zoom, so the cage never jumps.
    const panels = [];
    if (showGuides) {
      if (snappedFace >= 0) {
        drawShellWireframe(ctx, 2 ** (-Math.round(zCam)), vw, vh, M, 'rgba(14, 165, 233, 0.52)', 1.6, snappedFace);
      } else {
        for (let shell = Math.floor(zCam) - 1; shell <= Math.floor(zCam) + 3; shell++) {
          const weight = Math.max(0, 1 - Math.abs(shell - zCam) / 2);
          if (weight <= 0.02) continue;
          const inner = shell > zCam;
          drawShellWireframe(ctx, 2 ** (-shell), vw, vh, M,
            `rgba(${inner ? '124, 58, 237' : '37, 99, 235'}, ${(0.5 * weight * weight).toFixed(3)})`, 1.2);
          const solidity = Math.max(0, 1 - Math.abs(shell - zCam));
          if (solidity > 0.02) collectShellPanels(panels, shell, solidity, view);
        }
      }
    }

    // 2. Every visible stroke and glass panel, far to near.
    const detail = chooseDetail(now, M, camDist);
    const target = detail.scale < 1 ? beginCoarseLayer(vw, vh, detail.scale) : ctx;
    paintVolume(target, faceVolumes, view, {
      snappedFace,
      otherAlpha,
      hideFlagged: nsfwEnabled,
      maxTimeMs,
      wholePlanes: wholePlanes || shapeObj.faces.length === 1,
      singleFace: shapeObj.faces.length === 1,
      minPx: detail.minPx,
      plain: detail.plain,
      panels,
      spaceMarks: layer.marks,
    });
    if (target !== ctx) {
      ctx.drawImage(coarseCanvas, 0, 0, vw, vh);
      scheduleSettle();
    }

    // Subtle center reticle
    ctx.save();
    ctx.strokeStyle = snappedFace >= 0 ? 'rgba(14, 165, 233, 0.55)' : 'rgba(51, 65, 85, 0.32)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(halfW - 7, halfH);
    ctx.lineTo(halfW + 7, halfH);
    ctx.moveTo(halfW, halfH - 7);
    ctx.lineTo(halfW, halfH + 7);
    ctx.stroke();
    ctx.restore();
  }

  function drawSpot(ctx, view, now) {
    if (now > spot.until) { spot = null; return; }
    const M = viewBasis(spot.view);
    const { minx, maxx, miny, maxy } = spot.bbox;
    ctx.save();
    ctx.setLineDash([8, 6]);
    for (const [color, width] of [['rgba(255, 255, 255, 0.9)', 5], ['#0284c7', 2]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (const [x, y] of [[minx, miny], [maxx, miny], [maxx, maxy], [minx, maxy]]) {
        const p = roamCam.projectPoint(planeToSpace(M, x, y, spot.view.d).map((v) => v / SPACE_UNIT), view.vw, view.vh, view.M);
        if (p) ctx.lineTo(p.sx, p.sy);
      }
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  }


  // Pointer & touch gestures while 3D Volume Free Roam is active
  const pts = new Map();
  let dragMode = null; // 'orbit' | 'pan' | 'roll' | 'two'
  let lastX = 0, lastY = 0;
  let twoState = null;
  let downTime = 0, downX = 0, downY = 0, moved = false;

  function onPointerDown(e) {
    if (!active) return;
    if (e.target !== stageEl) return;
    e.preventDefault();
    try { stageEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      downTime = performance.now();
      downX = e.clientX; downY = e.clientY;
      lastX = e.clientX; lastY = e.clientY;
      moved = false;
      if (brushOn) { beginBrushDrag(e); return; }
      if (e.button === 2 || e.button === 1 || snappedFace >= 0) dragMode = 'pan';
      else if (e.shiftKey) dragMode = 'roll';
      else dragMode = 'orbit';
    } else if (pts.size === 2) {
      endBrushDrag(e, true);
      const [a, b] = Array.from(pts.values());
      twoState = {
        cx: (a.x + b.x) * 0.5,
        cy: (a.y + b.y) * 0.5,
        dist: Math.hypot(b.x - a.x, b.y - a.y) || 1,
        ang: Math.atan2(b.y - a.y, b.x - a.x),
      };
      dragMode = 'two';
      moved = true;
    }
  }

  const toLocal = (e) => {
    const rect = stageEl.getBoundingClientRect();
    return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
  };

  // One finger or the left button uses the chosen tool; everything else turns or moves the view.
  function beginBrushDrag(e) {
    const { sx, sy } = toLocal(e);
    const tool = e.button === 0 && !e.shiftKey && !spaceHeld ? host.tool() : 'hand';
    dragMode = e.button === 1 || (e.shiftKey && e.button === 0) ? 'pan' : 'orbit';
    if (tool === 'draw') dragMode = host.canDraw() && brush.begin(e, sx, sy) ? 'paint' : 'none';
    else if (tool === 'erase' || tool === 'pick') { dragMode = tool; useTool(e); }
    if (dragMode === 'orbit' || dragMode === 'pan') host.hover(null);
  }

  function useTool(e) {
    const { sx, sy } = toLocal(e);
    if (dragMode === 'pick') { host.pick('preview', sx, sy, e.pointerType === 'touch'); return; }
    const reach = e.pointerType === 'touch' ? 24 : 16;
    for (const hit of marksAt(visibleMarks(), sx, sy, currentView(), reach)) host.erase(hit.mark.id);
  }

  function endBrushDrag(e, interrupted) {
    if (dragMode === 'paint') { if (interrupted) brush.cancel(); else brush.finish(); }
    if (dragMode === 'pick') {
      const { sx, sy } = toLocal(e);
      host.pick(interrupted ? 'cancel' : 'commit', sx, sy);
    }
  }

  function onPointerMove(e) {
    if (!active || !roamCam) return;
    if (brushOn && pts.size <= 1 && e.pointerType !== 'touch') {
      const { sx, sy } = toLocal(e);
      const free = e.target === stageEl && (pts.size === 0 || dragMode === 'paint') && !spaceHeld;
      if (free) host.hover(sx, sy); else host.hover(null);
    }
    if (!pts.has(e.pointerId)) {
      if (e.target === stageEl && snappedFace < 0) {
        const nextHover = roamCam.getMostAlignedFace(faceTransforms);
        if (nextHover !== hoveredFace) {
          hoveredFace = nextHover;
          syncHud();
        }
      }
      return;
    }
    e.preventDefault();
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const distScale = roamCam.getDistance() / Math.max(1e-5, roamCam.state.baseDist);
    if (pts.size === 2 && twoState) {
      snapAnim = null;
      const [a, b] = Array.from(pts.values());
      const cx = (a.x + b.x) * 0.5;
      const cy = (a.y + b.y) * 0.5;
      const dist = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      if (brushOn) roamCam.orbit(-(cx - twoState.cx) * 0.0065, (cy - twoState.cy) * 0.0065);
      else roamCam.moveLocal(-(cx - twoState.cx) * 0.007 * distScale, -(cy - twoState.cy) * 0.007 * distScale, 0);
      roamCam.dolly(Math.log(twoState.dist / dist));
      if (snappedFace < 0) {
        let dAng = ang - twoState.ang;
        if (dAng > Math.PI) dAng -= Math.PI * 2;
        if (dAng < -Math.PI) dAng += Math.PI * 2;
        roamCam.roll(-dAng);
      }
      twoState = { cx, cy, dist, ang };
      syncHud();
      renderer.scheduleDraw();
      return;
    }
    if (dragMode === 'none') return;
    if (dragMode === 'paint') { brush.move(e, toLocal); return; }
    if (dragMode === 'erase' || dragMode === 'pick') { useTool(e); return; }
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) moved = true;
    if (moved) snapAnim = null;

    if (dragMode === 'roll' || (e.shiftKey && snappedFace < 0 && !brushOn)) {
      roamCam.roll(dx * 0.008);
    } else if (dragMode === 'pan') {
      roamCam.moveLocal(-dx * 0.006 * distScale, -dy * 0.006 * distScale, 0);
    } else {
      roamCam.orbit(-dx * 0.0065, dy * 0.0065);
      hoveredFace = roamCam.getMostAlignedFace(faceTransforms);
      syncHud();
    }
    renderer.scheduleDraw();
  }

  function onPointerUp(e) {
    if (!active) return;
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size < 2) twoState = null;
    if (brushOn) {
      endBrushDrag(e, false);
      dragMode = pts.size === 0 ? null : 'none'; // the finger that stays down must not start to paint
      return;
    }
    if (pts.size === 0) dragMode = null;
    if (!moved && tapHandler) {
      const { sx, sy } = toLocal(e);
      if (tapHandler(sx, sy, e)) return;
    }
    if (!moved && performance.now() - downTime < 280) {
      if (e.detail >= 2) {
        landAtCenter();
      } else if (snappedFace < 0 && roamCam) {
        // Click a face on the current zoom shell to snap directly to that face and show ONLY its drawings!
        const { vw, vh } = renderer.size;
        const zCur = roamCam.getZoomOffset();
        const shellScale = 2 ** (-zCur);
        const scaledTransforms = faceTransforms.map((ft) => ({
          ...ft,
          center3D: [ft.center3D[0] * shellScale, ft.center3D[1] * shellScale, ft.center3D[2] * shellScale],
          U: [ft.U[0] * shellScale, ft.U[1] * shellScale, ft.U[2] * shellScale],
          V: [ft.V[0] * shellScale, ft.V[1] * shellScale, ft.V[2] * shellScale],
        }));
        const hit = roamCam.pickFaceAt(e.clientX, e.clientY, vw, vh, scaledTransforms, VOLUME_WORLD_UNIT);
        if (hit) snapToFace(hit.faceIndex, true);
      }
    }
  }

  function onPointerCancel(e) {
    if (!active) return;
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size < 2) twoState = null;
    endBrushDrag(e, true);
    dragMode = pts.size === 0 ? null : 'none';
    moved = true;
  }

  function onWheel(e) {
    if (!active || !roamCam) return;
    e.preventDefault();
    snapAnim = null;
    const dy = Math.max(-140, Math.min(140, e.deltaY));
    if (brush && brush.painting) { brush.scroll(-dy * 0.001); return; }
    roamCam.dolly(dy * 0.0022);
    syncHud();
    renderer.scheduleDraw();
  }

  function onKeyDown(e) {
    if (!active) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (k === 'b' && brush) { e.preventDefault(); setBrush(!brushOn); return; }
    if (brushOn) {
      if (k === ' ') { e.preventDefault(); spaceHeld = true; host.hover(null); return; }
      if (host.key(k)) { e.preventDefault(); return; }
    }
    if (k === 'escape') {
      e.preventDefault();
      if (brush && brush.painting) brush.cancel();
      else if (brushOn) setBrush(false);
      else if (snappedFace >= 0) unsnapFaces();
      else exit();
      return;
    }
    if (k === 'f') { e.preventDefault(); toggleSnapFace(); return; }
    if (k === '[') { e.preventDefault(); stepSnapFace(-1); return; }
    if (k === ']') { e.preventDefault(); stepSnapFace(1); return; }
    if (k === 'g') { e.preventDefault(); toggleGuides(); return; }
    if (k === 'p') { e.preventDefault(); toggleWholePlanes(); return; }
    if (k === 'enter') { e.preventDefault(); landAtCenter(); return; }
    if (['w', 'a', 's', 'd', 'q', 'e', 'c', ' ', '+', '=', '-', '_', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
      e.preventDefault();
      keysHeld.add(k);
      renderer.scheduleDraw();
    }
  }

  function onKeyUp(e) {
    if (!active) return;
    if (e.key === ' ') spaceHeld = false;
    keysHeld.delete(e.key.toLowerCase());
  }

  function landAtCenter() {
    if (!roamCam || !shapeObj) { exit(); return; }
    const targetIdx = snappedFace >= 0 ? snappedFace : roamCam.getMostAlignedFace(faceTransforms);
    const face = shapeObj.faces[targetIdx] || shapeObj.faces[0];
    const baseR = shapeCenterDist(shapeObj);
    const loc = volume3DToFaceLocal(face, roamCam.state.pivot, baseR);
    const zLand = Math.max(-11, Math.min(11, roamCam.getZoomOffset()));
    exit();
    if (onLandAt) {
      onLandAt({ faceIndex: targetIdx, x: loc.wx, y: loc.wy, z: zLand });
    }
  }

  function attachListeners() {
    stageEl.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    stageEl.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
  }

  function detachListeners() {
    stageEl.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    stageEl.removeEventListener('wheel', onWheel);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    pts.clear();
    keysHeld.clear();
    spaceHeld = false;
    twoState = null;
    dragMode = null;
  }

  function applyLiveEvent(type, sid, p) {
    let changed = false;
    for (const [fi, vol] of faceVolumes) {
      if (vol.sheetId !== sid) continue;
      const face = shapeObj.faces[fi];
      if (type === 'stroke' && p && p.stroke && face) {
        if (vol.strokes.some((s) => s.id === p.stroke.id)) continue; // already in the loaded batch
        try {
          vol.strokes.push(decodeVolumeStroke(p.stroke, face, shapeCenterDist(shapeObj)));
          changed = true;
        } catch { /* ignore */ }
      } else if (type === 'remove' && p && Array.isArray(p.ids)) {
        const drop = new Set(p.ids);
        vol.strokes = vol.strokes.filter((s) => !drop.has(s.id));
        changed = true;
      } else if (type === 'restore' && p && Array.isArray(p.strokes) && face) {
        const seen = new Set(vol.strokes.map((s) => s.id));
        for (const raw of p.strokes) {
          if (!seen.has(raw.id)) {
            try { vol.strokes.push(decodeVolumeStroke(raw, face, shapeCenterDist(shapeObj))); changed = true; } catch { /* ignore */ }
          }
        }
      } else if (type === 'flags' && p && Array.isArray(p.updates)) {
        const fm = new Map(p.updates.map((u) => [u.id, u.f || 0]));
        for (let i = 0; i < vol.strokes.length; i++) {
          const nf = fm.get(vol.strokes[i].id);
          if (nf !== undefined) { vol.strokes[i].f = nf; changed = true; }
        }
      }
    }
    if (changed) { facesVersion++; renderer.scheduleDraw(); }
  }

  function clearVolumeCache() {
    if (volumeAbort) { volumeAbort.abort(); volumeAbort = null; }
    volumeInflight = false;
    lastFetchKey = '';
    lateEvents = [];
    clearTimeout(retryTimer);
    clearTimeout(settleTimer);
    lastView = null;
    coarseCanvas = null;
    backdrop = null;
    frozen = null;
    faceVolumes.clear();
    facesVersion++;
  }

  function enter() {
    if (active) return;
    ensureHud();
    roamSolid = solidState.solid;
    roamRoot = solidState.rootId;
    shapeObj = getFreeRoamShape(solidState.solid);
    meshObj = getUnifiedMesh(solidState.solid);
    roamCam = createFreeRoamCamera(solidState.solid, solidState.faceIndex);
    resetCameraForCurrentZoom();
    recomputeTransforms();
    hoveredFace = solidState.faceIndex;
    snappedFace = -1;
    snapAnim = null;
    clearVolumeCache();
    layer.start();
    active = true;
    attachListeners();
    if (typeof document !== 'undefined') document.body.classList.add('free-roam-active');
    syncHud();
    renderer.setLiftedRenderer(draw);
    renderer.scheduleDraw(true);
  }

  function exit() {
    if (!active) return;
    setBrush(false);
    active = false;
    layer.stop();
    picked = new Set();
    spot = null;
    snappedFace = -1;
    snapAnim = null;
    detachListeners();
    clearVolumeCache();
    if (typeof document !== 'undefined') document.body.classList.remove('free-roam-active');
    syncHud();
    renderer.setLiftedRenderer(null);
    if (onExit) onExit();
  }

  return {
    get isActive() { return active; },
    get snappedFace() { return snappedFace; },
    enter,
    exit,
    snapToFace,
    unsnapFaces,
    toggleSnapFace,
    toggle() { if (active) exit(); else enter(); return active; },
    get brushOn() { return brushOn; },
    setBrush,
    marks: layer, // takes own marks that are still being saved, like the flat renderer does
    marksAtScreen(sx, sy, isTouch) {
      return active && snappedFace < 0 ? marksAt(visibleMarks(), sx, sy, currentView(), isTouch ? 22 : 10).map((h) => h.mark.id) : [];
    },
    setPicked(ids) { picked = new Set(ids); if (active) renderer.scheduleDraw(); },
    setTapHandler(fn) { tapHandler = fn; },
    // Looks at a drawing in the air the way its artist did, with a frame around it for a moment.
    lookAt({ view, x, y, z, bbox }) {
      if (!active) enter();
      unsnapFaces();
      snapAnim = null;
      const pivot = planeToSpace(viewBasis(view), x, y, view.d).map((v) => v / SPACE_UNIT);
      const M = viewBasis(view);
      const dist = Math.max(0.0004, Math.min(8192, currentView().fLen / (SPACE_UNIT * 2 ** z)));
      roamCam.setPose({ pivot, pos: [0, 1, 2].map((k) => pivot[k] - M[6 + k] * dist), q: view.r });
      if (bbox) {
        spot = { view, bbox, until: performance.now() + 5000 };
        setTimeout(() => { if (active) renderer.scheduleDraw(); }, 5100);
      }
      syncHud();
      renderer.scheduleDraw(true);
    },
    setNsfwFilterEnabled(en) {
      nsfwEnabled = Boolean(en);
      if (active) renderer.scheduleDraw();
    },
    setMaxTime(ts) {
      maxTimeMs = ts == null || !Number.isFinite(ts) ? null : Number(ts);
      if (active) renderer.scheduleDraw();
    },
    onLiveEvent(type, sid, p) {
      if (!active || !shapeObj) return;
      layer.onLiveEvent(type, sid, p);
      if (volumeInflight) lateEvents.push([type, sid, p]);
      applyLiveEvent(type, sid, p);
    },
    // The canvas gained a face or came back online: load again, but leave the camera where it is.
    syncSolid() {
      if (!active) return;
      if (roamSolid === solidState.solid && roamRoot === solidState.rootId) {
        lastFetchKey = '';
        layer.reload();
        renderer.scheduleDraw();
        return;
      }
      setBrush(false);
      layer.start();
      roamSolid = solidState.solid;
      roamRoot = solidState.rootId;
      shapeObj = getFreeRoamShape(solidState.solid);
      meshObj = getUnifiedMesh(solidState.solid);
      roamCam = createFreeRoamCamera(solidState.solid, solidState.faceIndex);
      resetCameraForCurrentZoom();
      snappedFace = -1;
      snapAnim = null;
      clearVolumeCache();
      recomputeTransforms();
      syncHud();
      renderer.scheduleDraw();
    },
    destroy() {
      exit();
      if (hud) { hud.destroy(); hud = null; }
    },
  };
}
