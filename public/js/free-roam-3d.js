// 3D Volume Free Roam Camera View: flies freely inside & around the 3D volume formed by all angled
// planes of the active shape. Drawings map radially by zoom level so the smallest drawings nest in
// the center (0, 0, 0) and the largest drawings form the outer faceted surface of the shape.
// The Origin plane (face 0) is always fully visible from every shape and is the only shared face.
// Includes full 6-DoF roam/zoom controls and a Snap Face tool that aligns perpendicular to a face
// and isolates ONLY that face's drawings.

import { decodeRelativeCompact, drawZoomFromQ } from '../shared/codec.js';
import { BRUSH_META_MAP } from '../shared/brushes/meta.js';
import {
  VOLUME_WORLD_UNIT,
  clipSegmentNear3D,
  computeTransposedFaceTransforms,
  createFreeRoamCamera,
  getFreeRoamShape,
  getUnifiedMesh,
  shapeCenterDist,
  strokePointTo3D,
  volume3DToFaceLocal,
} from '../shared/free-roam-math.js';
import { fetchVolumeBatch } from './net.js';
import { formatFaceLabel, solidDisplayName } from './solid-state.js';

const SNAP_ANIM_MS = 280;
const BRUSH_ALPHA = Object.freeze({
  highlighter: 0.36,
  watercolor: 0.56,
  marker: 0.86,
  charcoal: 0.78,
  chalk: 0.72,
  pencil: 0.8,
  spray: 0.62,
  stipple: 0.72,
});

function easeOutCubic(t) {
  const u = Math.max(0, Math.min(1, t));
  return 1 - (1 - u) ** 3;
}

function decodeVolumeStroke(raw, face, centerDist, endZ = null) {
  const reach = BRUSH_META_MAP[raw.brush]?.reach ?? 0.8;
  const dec = decodeRelativeCompact(raw.ptsBytes || raw.pts, raw.ox, raw.oy, raw.q, raw.width, reach);
  const drawZ = Math.log2(drawZoomFromQ(raw.q));
  const targetEndZ = endZ != null ? endZ : drawZ;
  const rel = dec.relPts;
  const n = dec.count;
  // Subsample long polylines cleanly to <= 36 3D points for 60 fps perspective projection
  const stride = n > 36 ? Math.ceil(n / 36) : 1;
  const outCount = stride === 1 ? n : Math.ceil((n - 1) / stride) + 1;
  const p3 = new Float32Array(outCount * 3);
  const denom = Math.max(1, n - 1);
  let cx = 0, cy = 0, cz = 0;
  let k = 0;
  for (let i = 0; i < n; i += stride) {
    const j = i * 3;
    const zAt = drawZ + (targetEndZ - drawZ) * (i / denom);
    const pt = strokePointTo3D(face, raw.ox + rel[j], raw.oy + rel[j + 1], zAt, centerDist);
    p3[k * 3] = pt[0]; p3[k * 3 + 1] = pt[1]; p3[k * 3 + 2] = pt[2];
    cx += pt[0]; cy += pt[1]; cz += pt[2];
    k++;
  }
  if (stride > 1 && (n - 1) % stride !== 0) {
    const j = (n - 1) * 3;
    const pt = strokePointTo3D(face, raw.ox + rel[j], raw.oy + rel[j + 1], targetEndZ, centerDist);
    p3[k * 3] = pt[0]; p3[k * 3 + 1] = pt[1]; p3[k * 3 + 2] = pt[2];
    cx += pt[0]; cy += pt[1]; cz += pt[2];
    k++;
  }
  const endIdx = (n - 1) * 3;
  const inv = k > 0 ? 1 / k : 1;
  return {
    id: raw.id,
    faceIndex: face.index,
    brush: raw.brush,
    color: raw.color,
    opacity: Math.max(0.05, Math.min(1, (raw.opacity ?? 1) * (BRUSH_ALPHA[raw.brush] ?? 1))),
    width3D: Math.max(1e-5, raw.width / VOLUME_WORLD_UNIT),
    worldWidth: raw.width,
    ox: raw.ox,
    oy: raw.oy,
    ex: n > 0 ? raw.ox + rel[endIdx] : raw.ox,
    ey: n > 0 ? raw.oy + rel[endIdx + 1] : raw.oy,
    drawZ,
    t: raw.t ?? null,
    f: raw.f || 0,
    p3: k === outCount ? p3 : p3.subarray(0, k * 3),
    count: k,
    cx: cx * inv,
    cy: cy * inv,
    cz: cz * inv,
  };
}

// Smoothly connect consecutive Z-axis slices on a face into continuous tapering 3D radial curves
function decodeVolumeStrokesForFace(rawStrokes, face, centerDist) {
  const n = rawStrokes.length;
  const decoded = new Array(n);
  for (let i = 0; i < n; i++) {
    decoded[i] = decodeVolumeStroke(rawStrokes[i], face, centerDist);
  }
  for (let i = 0; i + 1 < n; i++) {
    const a = decoded[i];
    const b = decoded[i + 1];
    if (a.brush !== b.brush || a.color !== b.color) continue;
    const dz = Math.abs(b.drawZ - a.drawZ);
    if (dz < 0.06 || dz > 1.2) continue;
    const tol = Math.max(a.worldWidth, b.worldWidth) * 3.0;
    if (Math.hypot(b.ox - a.ex, b.oy - a.ey) > tol) continue;
    // Re-project slice `a` ramping smoothly along the Z-axis right into slice `b`'s radial depth!
    decoded[i] = decodeVolumeStroke(rawStrokes[i], face, centerDist, b.drawZ);
  }
  return decoded;
}

export function createFreeRoamView({ stageEl, camera, renderer, solidState, onExit, onLandAt }) {
  let active = false;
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

  // Non-overlapping bottom HUD bar while 3D Volume Roam is active
  let hudEl = null;
  let infoEl = null;
  let prevFaceBtn = null;
  let snapBtn = null;
  let nextFaceBtn = null;
  let guidesBtn = null;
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

    hudEl.append(infoEl, prevFaceBtn, snapBtn, nextFaceBtn, zoomOutBtn, zoomInBtn, guidesBtn, resetBtn, landBtn, exitBtn);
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
      infoEl.textContent = `Snapped · ${fLbl} Only · ${zTag}`;
      snapBtn.textContent = 'All Faces (F)';
      snapBtn.classList.add('active', 'snap-active');
      snapBtn.setAttribute('aria-pressed', 'true');
    } else {
      const hoverLbl = hoveredFace >= 0 && solidState.solid !== 'flat'
        ? ` · ${formatFaceLabel(solidState.solid, hoveredFace)}`
        : '';
      infoEl.textContent = `3D Volume · ${shapeLabel}${hoverLbl} · ${zTag}`;
      snapBtn.textContent = 'Snap Face (F)';
      snapBtn.classList.remove('active', 'snap-active');
      snapBtn.setAttribute('aria-pressed', 'false');
    }
    guidesBtn.textContent = showGuides ? 'Grid: On' : 'Grid: Off';
    guidesBtn.classList.toggle('active', showGuides);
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
    const step = Math.max(0.5, 180 / (2 ** qz));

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
      if (!active || !shapeObj || shapeObj.name !== mySolid || !res || !res.ok || !Array.isArray(res.data)) return;
      for (let i = 0; i < res.data.length; i++) {
        const entry = res.data[i];
        const fi = entry.key;
        const face = myFaces[fi];
        if (!face || !entry.tile) continue;
        const rawStrokes = entry.tile.strokes || [];
        const decoded = decodeVolumeStrokesForFace(rawStrokes, face, myCenterDist);
        faceVolumes.set(fi, { sheetId: solidState.sheetIdFor(mySolid, fi), strokes: decoded });
      }
      renderer.scheduleDraw();
    }).catch(() => {
      volumeInflight = false;
    });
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

    // Clean luminous studio backdrop so BOTH black ink and bright neon strokes read crisply in 3D space
    const grad = ctx.createRadialGradient(vw * 0.5, vh * 0.5, 20, vw * 0.5, vh * 0.5, Math.max(vw, vh) * 0.78);
    grad.addColorStop(0, '#f8fafc');
    grad.addColorStop(0.62, '#eef3fa');
    grad.addColorStop(1, '#dce5f4');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, vw, vh);

    const M = roamCam.viewMatrix();
    const near = roamCam.getNear();
    const camDist = roamCam.getDistance();
    const zCam = roamCam.getZoomOffset();
    const fLen = (Math.min(vw, vh) * 0.5) / Math.tan((roamCam.state.fovDeg * Math.PI) / 360);
    const halfW = vw * 0.5;
    const halfH = vh * 0.5;
    const camPos = roamCam.state.pos;

    // 1. Draw concentric nested polyhedral shell wireframes & Origin plane guide
    if (showGuides) {
      const zInt = Math.round(zCam);
      if (snappedFace >= 0) {
        // When snapped, highlight ONLY the snapped face frame cleanly
        drawShellWireframe(ctx, 2 ** (-zInt), vw, vh, M, 'rgba(14, 165, 233, 0.52)', 1.6, snappedFace);
      } else {
        // Nested concentric polyhedra: outer shell -> active shell -> inner core toward center (0,0,0)
        drawShellWireframe(ctx, 2 ** (-(zInt - 2)), vw, vh, M, 'rgba(100, 116, 139, 0.14)', 1.0);
        drawShellWireframe(ctx, 2 ** (-(zInt - 1)), vw, vh, M, 'rgba(59, 130, 246, 0.22)', 1.1);
        drawShellWireframe(ctx, 2 ** (-zInt), vw, vh, M, 'rgba(59, 130, 246, 0.36)', 1.35);
        drawShellWireframe(ctx, 2 ** (-(zInt + 1)), vw, vh, M, 'rgba(139, 92, 246, 0.26)', 1.0);
        drawShellWireframe(ctx, 2 ** (-(zInt + 2)), vw, vh, M, 'rgba(139, 92, 246, 0.16)', 0.85);
        // Subtle Origin plane highlight so users can always spot the shared Origin plane from any shape
        drawShellWireframe(ctx, 2 ** (-zInt), vw, vh, M, 'rgba(124, 58, 237, 0.52)', 1.8, 0);
        // Bright core dot at (0, 0, 0) marking the tiny-drawing center of the 3D volume
        const core = roamCam.projectPoint([0, 0, 0], vw, vh, M);
        if (core) {
          ctx.save();
          ctx.fillStyle = 'rgba(124, 58, 237, 0.48)';
          ctx.beginPath();
          ctx.arc(core.sx, core.sy, 3.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    // 2. Collect & depth-sort all visible 3D strokes across all intersecting angled planes
    //    (When snapped to a face, render ONLY that face's drawings!)
    const drawItems = [];
    const maxVz = camDist * 14;
    const minVz = near * 0.25;
    const m0 = M[0], m1 = M[1], m2 = M[2];
    const m3 = M[3], m4 = M[4], m5 = M[5];
    const m6 = M[6], m7 = M[7], m8 = M[8];
    const cpx = camPos[0], cpy = camPos[1], cpz = camPos[2];

    for (const [fi, vol] of faceVolumes) {
      const isSnapped = fi === snappedFace;
      if (snappedFace >= 0 && !isSnapped && otherAlpha <= 0.01) continue;
      const faceAlpha = snappedFace >= 0 ? (isSnapped ? 1 : otherAlpha) : 1;
      const list = vol.strokes;
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (nsfwEnabled && s.f > 0) continue;
        if (maxTimeMs != null && s.t != null && s.t > maxTimeMs) continue;
        const rx = s.cx - cpx, ry = s.cy - cpy, rz = s.cz - cpz;
        const vz = m6 * rx + m7 * ry + m8 * rz;
        if (vz > maxVz || vz < -camDist * 2.5) continue;
        drawItems.push({ s, vz, faceAlpha });
      }
    }

    drawItems.sort((a, b) => b.vz - a.vz);

    // 3. Project & stroke every 3D polyline with exact near-plane clipping & perspective thickness
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const margin = 120;
    for (let i = 0; i < drawItems.length; i++) {
      const { s, vz, faceAlpha } = drawItems[i];
      const p3 = s.p3;
      const cnt = s.count;
      if (cnt <= 0) continue;

      // Gentle atmospheric fade only for very distant background shells so foreground art stays vivid
      const depthFade = vz > camDist * 3.5
        ? Math.max(0.18, 1 - (vz - camDist * 3.5) / (camDist * 10.5))
        : 1;
      const alpha = s.opacity * faceAlpha * depthFade;
      if (alpha <= 0.015) continue;

      const refVz = Math.max(near, vz > minVz ? vz : camDist * 0.5);
      const lw = Math.max(0.75, Math.min(44, (s.width3D * fLen) / refVz));

      if (cnt === 1) {
        const rx = p3[0] - cpx, ry = p3[1] - cpy, rz = p3[2] - cpz;
        const z0 = m6 * rx + m7 * ry + m8 * rz;
        if (z0 <= near) continue;
        const sx = halfW + ((m0 * rx + m1 * ry + m2 * rz) / z0) * fLen;
        const sy = halfH + ((m3 * rx + m4 * ry + m5 * rz) / z0) * fLen;
        if (sx < -margin || sx > vw + margin || sy < -margin || sy > vh + margin) continue;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(sx, sy, lw * 0.5, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }

      ctx.globalAlpha = alpha;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      let anySeg = false;
      let ax = p3[0] - cpx, ay = p3[1] - cpy, az = p3[2] - cpz;
      let va = [m0 * ax + m1 * ay + m2 * az, m3 * ax + m4 * ay + m5 * az, m6 * ax + m7 * ay + m8 * az];
      let prevDrawn = false;
      for (let k = 1; k < cnt; k++) {
        const j = k * 3;
        const bx = p3[j] - cpx, by = p3[j + 1] - cpy, bz = p3[j + 2] - cpz;
        const vb = [m0 * bx + m1 * by + m2 * bz, m3 * bx + m4 * by + m5 * bz, m6 * bx + m7 * by + m8 * bz];
        const cl = clipSegmentNear3D(va, vb, near);
        if (cl) {
          const sx0 = halfW + (cl[0][0] / cl[0][2]) * fLen;
          const sy0 = halfH + (cl[0][1] / cl[0][2]) * fLen;
          const sx1 = halfW + (cl[1][0] / cl[1][2]) * fLen;
          const sy1 = halfH + (cl[1][1] / cl[1][2]) * fLen;
          if (!((sx0 < -margin && sx1 < -margin) || (sx0 > vw + margin && sx1 > vw + margin)
            || (sy0 < -margin && sy1 < -margin) || (sy0 > vh + margin && sy1 > vh + margin))) {
            if (!prevDrawn || cl[0] !== va) ctx.moveTo(sx0, sy0);
            ctx.lineTo(sx1, sy1);
            anySeg = true;
            prevDrawn = cl[1] === vb;
          } else {
            prevDrawn = false;
          }
        } else {
          prevDrawn = false;
        }
        va = vb;
      }
      if (anySeg) ctx.stroke();
    }
    ctx.restore();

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

  function clearVolumeCache() {
    if (volumeAbort) { volumeAbort.abort(); volumeAbort = null; }
    volumeInflight = false;
    lastFetchKey = '';
    faceVolumes.clear();
  }

  function enter() {
    if (active) return;
    ensureHud();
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
      let changed = false;
      for (const [fi, vol] of faceVolumes) {
        if (vol.sheetId !== sid) continue;
        const face = shapeObj.faces[fi];
        if (type === 'stroke' && p && p.stroke && face) {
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
    },
    syncSolid() {
      if (!active) return;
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
