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
import { formatFaceLabel, solidDisplayName } from './solid-state.js';

const SNAP_ANIM_MS = 280;
const FETCH_RETRY_MS = 1500;
// While the view moves on a device that cannot keep up, strokes are painted at a lower resolution
// and specks are skipped. A still view is always repainted at full quality.
const DETAIL_LEVELS = [{ scale: 1, minPx: 1.2 }, { scale: 0.66, minPx: 4 }, { scale: 0.45, minPx: 9 }];
const SLOW_FRAME_MS = 24;
const SLOW_FRAMES_TO_DROP = 2;
const FAST_FRAMES_TO_RAISE = 90;
function easeOutCubic(t) {
  const u = Math.max(0, Math.min(1, t));
  return 1 - (1 - u) ** 3;
}

export function createFreeRoamView({ stageEl, camera, renderer, solidState, onExit, onLandAt }) {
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

  // Non-overlapping bottom HUD bar while 3D Volume Roam is active
  let hudEl = null;
  let infoEl = null;
  let prevFaceBtn = null;
  let snapBtn = null;
  let nextFaceBtn = null;
  let guidesBtn = null;
  let planesBtn = null;
  let landBtn = null;

  function ensureHud() {
    if (hudEl || typeof document === 'undefined') return;
    hudEl = document.createElement('div');
    hudEl.className = 'roam-bar ui-adaptive on-dark hidden';
    hudEl.setAttribute('role', 'toolbar');
    hudEl.setAttribute('aria-label', '3D Volume Free Roam controls');

    infoEl = document.createElement('span');
    infoEl.className = 'roam-info mono';

    prevFaceBtn = document.createElement('button');
    prevFaceBtn.type = 'button';
    prevFaceBtn.className = 'tb-btn roam-btn mono';
    prevFaceBtn.textContent = '‹';
    prevFaceBtn.setAttribute('aria-label', 'Snap to previous face');
    prevFaceBtn.title = 'Snap to previous face ([)';
    prevFaceBtn.addEventListener('click', () => stepSnapFace(-1));

    snapBtn = document.createElement('button');
    snapBtn.type = 'button';
    snapBtn.className = 'tb-btn roam-btn';
    snapBtn.title = 'Snap camera perpendicular to a face and show only that face\'s drawings (F)';
    snapBtn.addEventListener('click', () => toggleSnapFace());

    nextFaceBtn = document.createElement('button');
    nextFaceBtn.type = 'button';
    nextFaceBtn.className = 'tb-btn roam-btn mono';
    nextFaceBtn.textContent = '›';
    nextFaceBtn.setAttribute('aria-label', 'Snap to next face');
    nextFaceBtn.title = 'Snap to next face (])';
    nextFaceBtn.addEventListener('click', () => stepSnapFace(1));

    const zoomOutBtn = document.createElement('button');
    zoomOutBtn.type = 'button';
    zoomOutBtn.className = 'tb-btn roam-btn mono';
    zoomOutBtn.textContent = '−';
    zoomOutBtn.setAttribute('aria-label', 'Zoom out toward outer surface');
    zoomOutBtn.title = 'Zoom out toward outer surface (−)';
    zoomOutBtn.addEventListener('click', () => {
      if (roamCam) { roamCam.dolly(0.35); renderer.scheduleDraw(); }
    });

    const zoomInBtn = document.createElement('button');
    zoomInBtn.type = 'button';
    zoomInBtn.className = 'tb-btn roam-btn mono';
    zoomInBtn.textContent = '+';
    zoomInBtn.setAttribute('aria-label', 'Zoom in toward center');
    zoomInBtn.title = 'Zoom in toward center (+)';
    zoomInBtn.addEventListener('click', () => {
      if (roamCam) { roamCam.dolly(-0.35); renderer.scheduleDraw(); }
    });

    guidesBtn = document.createElement('button');
    guidesBtn.type = 'button';
    guidesBtn.className = 'tb-btn roam-btn';
    guidesBtn.title = 'Toggle 3D shape volume wireframe guides (G)';
    guidesBtn.addEventListener('click', () => {
      showGuides = !showGuides;
      syncHud();
      renderer.scheduleDraw();
    });

    planesBtn = document.createElement('button');
    planesBtn.type = 'button';
    planesBtn.className = 'tb-btn roam-btn';
    planesBtn.textContent = 'Past Edges';
    planesBtn.title = 'Also show art that lies past the edges of each face (P)';
    planesBtn.addEventListener('click', () => toggleWholePlanes());

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'tb-btn roam-btn';
    resetBtn.textContent = 'Reset';
    resetBtn.title = 'Reset 3D camera to full volume view';
    resetBtn.addEventListener('click', () => {
      snappedFace = -1;
      snapAnim = null;
      if (roamCam) resetCameraForCurrentZoom();
      syncHud();
      renderer.scheduleDraw();
    });

    landBtn = document.createElement('button');
    landBtn.type = 'button';
    landBtn.className = 'tb-btn roam-btn active';
    landBtn.textContent = 'Draw Here';
    landBtn.title = 'Land on this face at current zoom to draw (Enter)';
    landBtn.addEventListener('click', () => landAtCenter());

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'tb-btn roam-btn';
    exitBtn.textContent = 'Exit';
    exitBtn.title = 'Exit 3D Free Roam (Esc)';
    exitBtn.addEventListener('click', () => exit());

    const group = (...els) => {
      const g = document.createElement('span');
      g.className = 'roam-group';
      g.append(...els);
      return g;
    };
    hudEl.append(
      infoEl,
      group(prevFaceBtn, snapBtn, nextFaceBtn),
      group(zoomOutBtn, zoomInBtn),
      group(guidesBtn, planesBtn, resetBtn),
      group(landBtn, exitBtn),
    );
    document.body.appendChild(hudEl);
  }

  function syncHud() {
    if (!hudEl) return;
    hudEl.classList.toggle('hidden', !active);
    if (!active) return;
    const shapeLabel = solidDisplayName(solidState.solid);
    const zCur = roamCam ? roamCam.getZoomOffset() : 0;
    const zTag = `Z ${zCur >= 0 ? '+' : ''}${zCur.toFixed(1)}`;
    const multiFace = shapeObj && shapeObj.faces.length > 1;
    prevFaceBtn.classList.toggle('hidden', !multiFace);
    nextFaceBtn.classList.toggle('hidden', !multiFace);
    if (snappedFace >= 0) {
      const fLbl = solidState.solid !== 'flat' ? formatFaceLabel(solidState.solid, snappedFace) : 'Origin';
      infoEl.textContent = `${fLbl} only · ${zTag}`;
      snapBtn.textContent = 'All Faces';
      snapBtn.classList.add('active', 'snap-active');
      snapBtn.setAttribute('aria-pressed', 'true');
    } else {
      const faceLbl = hoveredFace >= 0 && solidState.solid !== 'flat'
        ? formatFaceLabel(solidState.solid, hoveredFace)
        : shapeLabel;
      infoEl.textContent = `${faceLbl} · ${zTag}`;
      snapBtn.textContent = 'Snap Face';
      snapBtn.classList.remove('active', 'snap-active');
      snapBtn.setAttribute('aria-pressed', 'false');
    }
    guidesBtn.textContent = 'Grid';
    guidesBtn.classList.toggle('active', showGuides);
    guidesBtn.setAttribute('aria-pressed', String(showGuides));
    planesBtn.classList.toggle('active', wholePlanes);
    planesBtn.setAttribute('aria-pressed', String(wholePlanes));
    planesBtn.disabled = snappedFace >= 0 || !multiFace;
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

  function draw(ctx, vw, vh, _dpr, now) {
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
      if (snappedFace < 0) {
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

    // Light backdrop, so both black ink and bright neon read clearly.
    paintBackdrop(ctx, vw, vh);

    const M = roamCam.viewMatrix();
    const near = roamCam.getNear();
    const camDist = roamCam.getDistance();
    const zCam = roamCam.getZoomOffset();
    const fLen = (Math.min(vw, vh) * 0.5) / Math.tan((roamCam.state.fovDeg * Math.PI) / 360);
    const halfW = vw * 0.5;
    const halfH = vh * 0.5;

    const view = { M, pos: roamCam.state.pos, near, fLen, halfW, halfH, vw, vh, camDist, zCam };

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
    const layer = detail.scale < 1 ? beginCoarseLayer(vw, vh, detail.scale) : ctx;
    paintVolume(layer, faceVolumes, view, {
      snappedFace,
      otherAlpha,
      hideFlagged: nsfwEnabled,
      maxTimeMs,
      wholePlanes: wholePlanes || shapeObj.faces.length === 1,
      singleFace: shapeObj.faces.length === 1,
      minPx: detail.minPx,
      panels,
    });
    if (layer !== ctx) {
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

    return keepAnimating;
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
      if (e.button === 2 || e.button === 1 || snappedFace >= 0) dragMode = 'pan';
      else if (e.shiftKey) dragMode = 'roll';
      else dragMode = 'orbit';
    } else if (pts.size === 2) {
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

  function onPointerMove(e) {
    if (!active || !roamCam) return;
    const { vw, vh } = renderer.size;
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
      roamCam.moveLocal(-(cx - twoState.cx) * 0.007 * distScale, -(cy - twoState.cy) * 0.007 * distScale, 0);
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
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) moved = true;
    if (moved) snapAnim = null;

    if (dragMode === 'roll' || (e.shiftKey && snappedFace < 0)) {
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
    if (pts.size === 0) dragMode = null;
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
    if (pts.size === 0) dragMode = null;
    moved = true;
  }

  function onWheel(e) {
    if (!active || !roamCam) return;
    e.preventDefault();
    snapAnim = null;
    const dy = Math.max(-140, Math.min(140, e.deltaY));
    roamCam.dolly(dy * 0.0022);
    syncHud();
    renderer.scheduleDraw();
  }

  function onKeyDown(e) {
    if (!active) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const k = e.key.toLowerCase();
    if (k === 'escape') {
      e.preventDefault();
      if (snappedFace >= 0) unsnapFaces();
      else exit();
      return;
    }
    if (k === 'f') { e.preventDefault(); toggleSnapFace(); return; }
    if (k === '[') { e.preventDefault(); stepSnapFace(-1); return; }
    if (k === ']') { e.preventDefault(); stepSnapFace(1); return; }
    if (k === 'g') { e.preventDefault(); showGuides = !showGuides; syncHud(); renderer.scheduleDraw(); return; }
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
    if (changed) renderer.scheduleDraw();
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
    faceVolumes.clear();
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
    active = true;
    attachListeners();
    if (typeof document !== 'undefined') document.body.classList.add('free-roam-active');
    syncHud();
    renderer.setLiftedRenderer(draw);
    renderer.scheduleDraw(true);
  }

  function exit() {
    if (!active) return;
    active = false;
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
      if (volumeInflight) lateEvents.push([type, sid, p]);
      applyLiveEvent(type, sid, p);
    },
    // The canvas gained a face or came back online: load again, but leave the camera where it is.
    syncSolid() {
      if (!active) return;
      if (roamSolid === solidState.solid && roamRoot === solidState.rootId) {
        lastFetchKey = '';
        renderer.scheduleDraw();
        return;
      }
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
      if (hudEl) { hudEl.remove(); hudEl = null; }
    },
  };
}
