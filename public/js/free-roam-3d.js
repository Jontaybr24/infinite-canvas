// Unified-Mesh 3D Free Roam Camera View: renders all faces of the active Platonic solid as ONE
// watertight 3D mesh with full 6-DoF roam & zoom controls, plus a Face Snap tool that smoothly
// snaps the camera angle perpendicular to a chosen face and isolates ONLY that face's drawings.

import { backgroundAt } from '../shared/background.js';
import {
  computeTransposedFaceTransforms,
  createFreeRoamCamera,
  getFreeRoamShape,
  getUnifiedMesh,
} from '../shared/free-roam-math.js';
import { createFaceTextures } from './face-textures.js';
import { formatFaceLabel, solidDisplayName } from './solid-state.js';

const SNAP_ANIM_MS = 280;

function easeOutCubic(t) {
  const u = Math.max(0, Math.min(1, t));
  return 1 - (1 - u) ** 3;
}

function drawTexturedTriangle(ctx, img, x0, y0, x1, y1, x2, y2, u0, v0, u1, v1, u2, v2) {
  const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
  if (Math.abs(det) < 1e-6) return;
  // Zero-allocation inline centroid seam bleed (0.65 px) for watertight triangle joins
  const cx = (x0 + x1 + x2) * (1 / 3);
  const cy = (y0 + y1 + y2) * (1 / 3);
  const d0 = Math.hypot(x0 - cx, y0 - cy) || 1;
  const d1 = Math.hypot(x1 - cx, y1 - cy) || 1;
  const d2 = Math.hypot(x2 - cx, y2 - cy) || 1;
  const px0 = x0 + ((x0 - cx) / d0) * 0.65, py0 = y0 + ((y0 - cy) / d0) * 0.65;
  const px1 = x1 + ((x1 - cx) / d1) * 0.65, py1 = y1 + ((y1 - cy) / d1) * 0.65;
  const px2 = x2 + ((x2 - cx) / d2) * 0.65, py2 = y2 + ((y2 - cy) / d2) * 0.65;

  const inv = 1 / det;
  const a = ((x1 - x0) * (v2 - v0) - (x2 - x0) * (v1 - v0)) * inv;
  const b = ((y1 - y0) * (v2 - v0) - (y2 - y0) * (v1 - v0)) * inv;
  const c = ((x2 - x0) * (u1 - u0) - (x1 - x0) * (u2 - u0)) * inv;
  const d = ((y2 - y0) * (u1 - u0) - (y1 - y0) * (u2 - u0)) * inv;
  const e = x0 - a * u0 - c * v0;
  const f = y0 - b * u0 - d * v0;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(px0, py0);
  ctx.lineTo(px1, py1);
  ctx.lineTo(px2, py2);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

function pt3OnFace(ft, u, v) {
  return [
    ft.center3D[0] + u * ft.U[0] + v * ft.V[0],
    ft.center3D[1] + u * ft.U[1] + v * ft.V[1],
    ft.center3D[2] + u * ft.U[2] + v * ft.V[2],
  ];
}

function drawPerspectiveFace(ctx, ft, tex, roamCam, vw, vh, M, subdivisions) {
  const poly = ft.poly;
  const side = tex.side;
  const polyMaxR = tex.polyMaxR || 1;
  const toTex = (u, v) => [(u / (2 * polyMaxR) + 0.5) * side, (v / (2 * polyMaxR) + 0.5) * side];

  if (poly.length === 4) {
    const [p00, p10, p11, p01] = poly;
    const N = subdivisions;
    const grid = new Array((N + 1) * (N + 1));
    for (let j = 0; j <= N; j++) {
      const ty = j / N;
      for (let i = 0; i <= N; i++) {
        const tx = i / N;
        const u = (1 - ty) * ((1 - tx) * p00[0] + tx * p10[0]) + ty * ((1 - tx) * p01[0] + tx * p11[0]);
        const v = (1 - ty) * ((1 - tx) * p00[1] + tx * p10[1]) + ty * ((1 - tx) * p01[1] + tx * p11[1]);
        const pr = roamCam.projectPoint(pt3OnFace(ft, u, v), vw, vh, M);
        const [tu, tv] = toTex(u, v);
        grid[j * (N + 1) + i] = pr ? { sx: pr.sx, sy: pr.sy, tu, tv } : null;
      }
    }
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const a = grid[j * (N + 1) + i];
        const b = grid[j * (N + 1) + i + 1];
        const c = grid[(j + 1) * (N + 1) + i + 1];
        const d = grid[(j + 1) * (N + 1) + i];
        if (a && b && c) drawTexturedTriangle(ctx, tex.canvas, a.sx, a.sy, b.sx, b.sy, c.sx, c.sy, a.tu, a.tv, b.tu, b.tv, c.tu, c.tv);
        if (a && c && d) drawTexturedTriangle(ctx, tex.canvas, a.sx, a.sy, c.sx, c.sy, d.sx, d.sy, a.tu, a.tv, c.tu, c.tv, d.tu, d.tv);
      }
    }
    return;
  }

  const N = Math.max(2, Math.min(3, subdivisions));
  for (let k = 0; k < poly.length; k++) {
    const vA = [0, 0];
    const vB = poly[k];
    const vC = poly[(k + 1) % poly.length];
    const sample = (ia, ib) => {
      const wa = 1 - (ia + ib) / N;
      const wb = ia / N;
      const wc = ib / N;
      const u = wa * vA[0] + wb * vB[0] + wc * vC[0];
      const v = wa * vA[1] + wb * vB[1] + wc * vC[1];
      const pr = roamCam.projectPoint(pt3OnFace(ft, u, v), vw, vh, M);
      const [tu, tv] = toTex(u, v);
      return pr ? { sx: pr.sx, sy: pr.sy, tu, tv } : null;
    };
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N - i; j++) {
        const p0 = sample(i, j);
        const p1 = sample(i + 1, j);
        const p2 = sample(i, j + 1);
        if (p0 && p1 && p2) {
          drawTexturedTriangle(ctx, tex.canvas, p0.sx, p0.sy, p1.sx, p1.sy, p2.sx, p2.sy, p0.tu, p0.tv, p1.tu, p1.tv, p2.tu, p2.tv);
        }
        if (i + j + 1 < N) {
          const p3 = sample(i + 1, j + 1);
          if (p1 && p3 && p2) {
            drawTexturedTriangle(ctx, tex.canvas, p1.sx, p1.sy, p3.sx, p3.sy, p2.sx, p2.sy, p1.tu, p1.tv, p3.tu, p3.tv, p2.tu, p2.tv);
          }
        }
      }
    }
  }
}

export function createFreeRoamView({ stageEl, camera, renderer, solidState, sharedTextures = null, onExit, onLandAt }) {
  let active = false;
  let mode = 'transposed'; // 'transposed' | 'origin'
  let roamCam = null;
  let shapeObj = null;
  let meshObj = null;
  let faceTransforms = [];
  let hoveredFace = -1;
  let snappedFace = -1; // >= 0: snapped perpendicular to this face & isolating ONLY its drawings!
  let snapAnim = null;  // { fromPose, toPose, t0, dur, targetFace, isolating }
  let lastRpx = 260;
  const keysHeld = new Set();
  let lastKeyTick = 0;

  const ownsTextures = !sharedTextures;
  const textures = sharedTextures || createFaceTextures({
    onDirty: () => { if (active) renderer.scheduleDraw(); },
    getNsfwEnabled: () => renderer.isNsfwFilterEnabled(),
    getMaxTime: () => renderer.getMaxTime(),
  });

  // Sleek non-overlapping bottom HUD bar while 3D Free Roam is active
  let hudEl = null;
  let infoEl = null;
  let snapBtn = null;
  let modeBtn = null;
  let landBtn = null;

  function ensureHud() {
    if (hudEl || typeof document === 'undefined') return;
    hudEl = document.createElement('div');
    hudEl.className = 'roam-bar ui-adaptive on-dark hidden';
    hudEl.setAttribute('role', 'toolbar');
    hudEl.setAttribute('aria-label', '3D Free Roam controls');

    infoEl = document.createElement('span');
    infoEl.className = 'roam-info mono';

    snapBtn = document.createElement('button');
    snapBtn.type = 'button';
    snapBtn.className = 'tb-btn roam-btn';
    snapBtn.title = 'Snap camera angle to face and show only that face\'s drawings (F)';
    snapBtn.addEventListener('click', () => toggleSnapFace());

    const zoomOutBtn = document.createElement('button');
    zoomOutBtn.type = 'button';
    zoomOutBtn.className = 'tb-btn roam-btn mono';
    zoomOutBtn.textContent = '−';
    zoomOutBtn.setAttribute('aria-label', 'Zoom out 3D');
    zoomOutBtn.title = 'Zoom out (−)';
    zoomOutBtn.addEventListener('click', () => {
      if (roamCam) { roamCam.dolly(0.28); renderer.scheduleDraw(); }
    });

    const zoomInBtn = document.createElement('button');
    zoomInBtn.type = 'button';
    zoomInBtn.className = 'tb-btn roam-btn mono';
    zoomInBtn.textContent = '+';
    zoomInBtn.setAttribute('aria-label', 'Zoom in 3D');
    zoomInBtn.title = 'Zoom in (+)';
    zoomInBtn.addEventListener('click', () => {
      if (roamCam) { roamCam.dolly(-0.28); renderer.scheduleDraw(); }
    });

    modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = 'tb-btn roam-btn';
    modeBtn.title = 'Switch between scale/position-transposed nearby faces and world-origin alignment';
    modeBtn.addEventListener('click', () => {
      mode = mode === 'transposed' ? 'origin' : 'transposed';
      recomputeTransforms();
      textures.markAllDirty();
      syncHud();
      renderer.scheduleDraw();
    });

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'tb-btn roam-btn';
    resetBtn.textContent = 'Reset';
    resetBtn.title = 'Reset 3D mesh view and show all faces';
    resetBtn.addEventListener('click', () => {
      snappedFace = -1;
      snapAnim = null;
      if (roamCam) roamCam.resetToFace(solidState.faceIndex);
      syncHud();
      renderer.scheduleDraw();
    });

    landBtn = document.createElement('button');
    landBtn.type = 'button';
    landBtn.className = 'tb-btn roam-btn active';
    landBtn.textContent = 'Draw Here';
    landBtn.title = 'Land on the snapped/centered face to draw (Enter)';
    landBtn.addEventListener('click', () => landAtCenter());

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'tb-btn roam-btn';
    exitBtn.textContent = 'Exit';
    exitBtn.title = 'Exit 3D Free Roam (Esc)';
    exitBtn.addEventListener('click', () => exit());

    hudEl.append(infoEl, snapBtn, zoomOutBtn, zoomInBtn, modeBtn, resetBtn, landBtn, exitBtn);
    document.body.appendChild(hudEl);
  }

  function syncHud() {
    if (!hudEl) return;
    hudEl.classList.toggle('hidden', !active);
    if (!active) return;
    const shapeLabel = solidDisplayName(solidState.solid);
    if (snappedFace >= 0) {
      const fLbl = solidState.solid !== 'flat' ? ` · ${formatFaceLabel(solidState.solid, snappedFace)}` : '';
      infoEl.textContent = `Snapped${fLbl} (Isolated)`;
      snapBtn.textContent = 'All Faces (F)';
      snapBtn.classList.add('active', 'snap-active');
      snapBtn.setAttribute('aria-pressed', 'true');
    } else {
      const hoverLbl = hoveredFace >= 0 && solidState.solid !== 'flat'
        ? ` · ${formatFaceLabel(solidState.solid, hoveredFace)}`
        : '';
      infoEl.textContent = `3D Mesh · ${shapeLabel}${hoverLbl}`;
      snapBtn.textContent = 'Snap Face (F)';
      snapBtn.classList.remove('active', 'snap-active');
      snapBtn.setAttribute('aria-pressed', 'false');
    }
    modeBtn.textContent = mode === 'transposed' ? 'Transposed' : 'Origin';
    modeBtn.classList.toggle('active', mode === 'transposed');
  }

  function recomputeTransforms() {
    const activeCam = camera.getCoords();
    faceTransforms = computeTransposedFaceTransforms(
      solidState.solid,
      solidState.faceIndex,
      activeCam,
      solidState,
      mode,
    );
  }

  function snapToFace(targetIdx, preserveZoom = true) {
    if (!roamCam || !shapeObj) return;
    const safeIdx = Math.max(0, Math.min(shapeObj.faces.length - 1, targetIdx));
    const curDist = preserveZoom ? Math.min(roamCam.state.baseDist, roamCam.getDistance()) : roamCam.state.baseDist;
    const fromPose = roamCam.getPose();
    const toPose = roamCam.computeFacePose(safeIdx, curDist);
    snappedFace = safeIdx;
    hoveredFace = safeIdx;
    snapAnim = { fromPose, toPose, t0: performance.now(), dur: SNAP_ANIM_MS, targetFace: safeIdx, isolating: true };
    syncHud();
    renderer.scheduleDraw(true);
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
    const { vw, vh } = renderer.size;
    const hit = roamCam.pickFaceAt(vw * 0.5, vh * 0.5, vw, vh, faceTransforms, lastRpx);
    const target = hit ? hit.faceIndex : roamCam.getMostAlignedFace(faceTransforms);
    snapToFace(target, false);
  }

  function draw(ctx, vw, vh, dpr, now) {
    if (!active || !roamCam || !shapeObj || !meshObj) return false;

    let keepAnimating = false;

    // Smooth snap-to-face camera animation
    let otherFacesAlpha = snappedFace >= 0 ? 0 : 1;
    if (snapAnim) {
      const rawT = Math.min(1, (now - snapAnim.t0) / snapAnim.dur);
      const e = easeOutCubic(rawT);
      roamCam.slerpPose(snapAnim.fromPose, snapAnim.toPose, e);
      otherFacesAlpha = snapAnim.isolating ? Math.max(0, 1 - e * 1.45) : e;
      if (rawT >= 1) {
        roamCam.setPose(snapAnim.toPose);
        snapAnim = null;
        otherFacesAlpha = snappedFace >= 0 ? 0 : 1;
      } else {
        keepAnimating = true;
      }
    }

    // Smooth WASD / Arrow / Q / E / +/- keyboard flight & zoom
    if (keysHeld.size > 0) {
      const dt = Math.min(0.05, Math.max(0.004, (now - (lastKeyTick || now)) * 0.001));
      lastKeyTick = now;
      const distScale = Math.max(0.25, roamCam.getDistance() / roamCam.state.baseDist);
      const moveSpd = 2.4 * distScale * dt;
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
      if (keysHeld.has('+') || keysHeld.has('=')) { snapAnim = null; roamCam.dolly(-1.6 * dt); }
      if (keysHeld.has('-') || keysHeld.has('_')) { snapAnim = null; roamCam.dolly(1.6 * dt); }
      if (snappedFace < 0) {
        if (keysHeld.has('q')) roamCam.roll(-rotSpd);
        if (keysHeld.has('e')) roamCam.roll(rotSpd);
      }
      keepAnimating = true;
    } else {
      lastKeyTick = 0;
    }

    // Deep studio hyperspace backdrop matching current ambient canvas hue
    const [br, bg, bb] = backgroundAt(camera.x, camera.y, camera.zoom);
    const darkBg = `rgb(${Math.round(br * 0.06 + 6)},${Math.round(bg * 0.07 + 9)},${Math.round(bb * 0.1 + 22)})`;
    ctx.fillStyle = darkBg;
    ctx.fillRect(0, 0, vw, vh);

    const grad = ctx.createRadialGradient(vw * 0.5, vh * 0.5, 20, vw * 0.5, vh * 0.5, Math.max(vw, vh) * 0.72);
    grad.addColorStop(0, snappedFace >= 0 ? 'rgba(56, 189, 248, 0.13)' : 'rgba(56, 189, 248, 0.09)');
    grad.addColorStop(0.55, 'rgba(139, 92, 246, 0.05)');
    grad.addColorStop(1, 'rgba(2, 4, 14, 0.35)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, vw, vh);

    const M = roamCam.viewMatrix();
    lastRpx = Math.min(vw, vh) * 0.42;

    // Project every shared vertex of the unified watertight mesh ONCE per frame (0.00 px seams!)
    const projVerts = new Array(meshObj.verts3D.length);
    for (let i = 0; i < meshObj.verts3D.length; i++) {
      projVerts[i] = roamCam.projectPoint(meshObj.verts3D[i], vw, vh, M);
    }

    // Quantize 3D zoom boost to 0.5-stop steps so zooming in sharpens drawings without thrashing fetches
    const zoomBoost = Math.max(-2, Math.min(4, Math.round(roamCam.getZoomOffset() * 2) * 0.5));

    // Determine visible faces (when snapped & settled, isolate ONLY snappedFace and its drawings!)
    const drawList = [];
    const visIndices = [];
    const camOverrides = new Map();
    const visibleFaceSet = new Set();

    for (let i = 0; i < faceTransforms.length; i++) {
      const ft = faceTransforms[i];
      const isTarget = ft.faceIndex === snappedFace;
      if (snappedFace >= 0 && !isTarget && otherFacesAlpha <= 0.01) continue;

      const relCam = [
        roamCam.state.pos[0] - ft.center3D[0],
        roamCam.state.pos[1] - ft.center3D[1],
        roamCam.state.pos[2] - ft.center3D[2],
      ];
      const facing = relCam[0] * ft.n[0] + relCam[1] * ft.n[1] + relCam[2] * ft.n[2];
      if (shapeObj.name !== 'flat' && !isTarget && facing <= -0.05) continue;
      const vp = roamCam.worldToView(ft.center3D, M);
      if (vp[2] <= roamCam.state.near * 0.5) continue;

      const faceAlpha = snappedFace >= 0 ? (isTarget ? 1 : otherFacesAlpha) : 1;
      drawList.push({ ft, vz: vp[2], facing: Math.abs(facing) / (Math.hypot(...relCam) || 1), alpha: faceAlpha });
      visIndices.push(ft.faceIndex);
      visibleFaceSet.add(ft.faceIndex);
      const effZ = Math.max(-11, Math.min(11, ft.cam.z + (isTarget || snappedFace < 0 ? zoomBoost * 0.5 : 0)));
      camOverrides.set(ft.faceIndex, { x: ft.cam.x, y: ft.cam.y, z: effZ });
    }

    drawList.sort((a, b) => b.vz - a.vz);

    if (textures.prepareVisible(shapeObj, visIndices, solidState, camera, lastRpx, 1.0, Math.min(dpr, 1.5), now, camOverrides)) {
      keepAnimating = true;
    }

    ctx.imageSmoothingEnabled = true;
    for (let i = 0; i < drawList.length; i++) {
      const { ft, vz, facing, alpha } = drawList[i];
      const tex = textures.get(ft.faceIndex, shapeObj.name);
      const sub = (dragMode || keysHeld.size > 0 || snapAnim) ? 2 : (vz < 3.6 || ft.ring <= 1 ? 3 : 2);
      ctx.save();
      if (alpha < 0.995) ctx.globalAlpha = alpha;
      if (tex && tex.canvas) {
        if (snappedFace >= 0 && !snapAnim && ft.faceIndex === snappedFace) {
          // Exact single-call perpendicular projection when snapped: works cleanly at extreme close-up zoom
          // (zero near-plane corner dropout, zero triangle seams) and shows ONLY this face's drawings!
          const pO = roamCam.projectPoint(pt3OnFace(ft, 0, 0), vw, vh, M);
          const pU = roamCam.projectPoint(pt3OnFace(ft, 1, 0), vw, vh, M);
          const pV = roamCam.projectPoint(pt3OnFace(ft, 0, 1), vw, vh, M);
          if (pO && pU && pV) {
            const polyMaxR = tex.polyMaxR || 1;
            const side = tex.side;
            const duX = pU.sx - pO.sx, duY = pU.sy - pO.sy;
            const dvX = pV.sx - pO.sx, dvY = pV.sy - pO.sy;
            ctx.save();
            ctx.beginPath();
            for (let k = 0; k < ft.poly.length; k++) {
              const [pu, pv] = ft.poly[k];
              const sx = pO.sx + pu * duX + pv * dvX;
              const sy = pO.sy + pu * duY + pv * dvY;
              if (k === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
            }
            ctx.closePath();
            ctx.clip();
            const sToU = (2 * polyMaxR) / side;
            const a = duX * sToU, b = duY * sToU;
            const c = dvX * sToU, d = dvY * sToU;
            const e = pO.sx - a * (side * 0.5) - c * (side * 0.5);
            const f = pO.sy - b * (side * 0.5) - d * (side * 0.5);
            ctx.transform(a, b, c, d, e, f);
            ctx.drawImage(tex.canvas, 0, 0);
            ctx.restore();
          } else {
            drawPerspectiveFace(ctx, ft, tex, roamCam, vw, vh, M, 4);
          }
        } else {
          drawPerspectiveFace(ctx, ft, tex, roamCam, vw, vh, M, sub);
        }
      }

      // Use shared unified-mesh projected vertices for exact watertight shading & border highlights
      const vRing = meshObj.faceVerts[ft.faceIndex];
      let allInFront = true;
      for (let k = 0; k < vRing.length; k++) {
        if (!projVerts[vRing[k]]) { allInFront = false; break; }
      }
      if (allInFront && vRing.length >= 3) {
        ctx.beginPath();
        const p0 = projVerts[vRing[0]];
        ctx.moveTo(p0.sx, p0.sy);
        for (let k = 1; k < vRing.length; k++) {
          const pk = projVerts[vRing[k]];
          ctx.lineTo(pk.sx, pk.sy);
        }
        ctx.closePath();

        // Subtle directional shading when roaming the full unified mesh; zero darkening on an isolated snapped face
        if (snappedFace < 0) {
          const shade = Math.max(0, Math.min(0.24, (1 - Math.min(1, facing)) * 0.26));
          if (shade > 0.01) {
            ctx.fillStyle = `rgba(6, 12, 30, ${shade.toFixed(3)})`;
            ctx.fill();
          }
        }
        if (ft.faceIndex === snappedFace) {
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.92)';
          ctx.lineWidth = 2.2;
          ctx.stroke();
        } else if (ft.faceIndex === hoveredFace && snappedFace < 0) {
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Draw unified watertight mesh crease edges once across all visible shared edges
    if (otherFacesAlpha > 0.02 && meshObj.edges.length > 0) {
      ctx.save();
      ctx.globalAlpha = otherFacesAlpha;
      ctx.strokeStyle = 'rgba(148, 210, 255, 0.34)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      for (let i = 0; i < meshObj.edges.length; i++) {
        const ed = meshObj.edges[i];
        if (!visibleFaceSet.has(ed.faceA) && !visibleFaceSet.has(ed.faceB)) continue;
        const pa = projVerts[ed.a];
        const pb = projVerts[ed.b];
        if (!pa || !pb) continue;
        ctx.moveTo(pa.sx, pa.sy);
        ctx.lineTo(pb.sx, pb.sy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Subtle center reticle hint
    ctx.save();
    ctx.strokeStyle = snappedFace >= 0 ? 'rgba(56, 189, 248, 0.45)' : 'rgba(186, 230, 253, 0.32)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(vw * 0.5 - 7, vh * 0.5);
    ctx.lineTo(vw * 0.5 + 7, vh * 0.5);
    ctx.moveTo(vw * 0.5, vh * 0.5 - 7);
    ctx.lineTo(vw * 0.5, vh * 0.5 + 7);
    ctx.stroke();
    ctx.restore();

    return keepAnimating;
  }

  // Pointer & touch gestures while 3D Free Roam is active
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
        const hit = roamCam.pickFaceAt(e.clientX, e.clientY, vw, vh, faceTransforms, lastRpx);
        const nextHover = hit ? hit.faceIndex : -1;
        if (nextHover !== hoveredFace) {
          hoveredFace = nextHover;
          syncHud();
          renderer.scheduleDraw();
        }
      }
      return;
    }
    e.preventDefault();
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const distScale = Math.max(0.2, roamCam.getDistance() / roamCam.state.baseDist);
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
        landAtScreen(e.clientX, e.clientY);
      } else if (snappedFace < 0 && roamCam) {
        // Single-click any face on the unified mesh snaps directly to that face & isolates its drawings!
        const { vw, vh } = renderer.size;
        const hit = roamCam.pickFaceAt(e.clientX, e.clientY, vw, vh, faceTransforms, lastRpx);
        if (hit) snapToFace(hit.faceIndex, false);
      }
    }
  }

  function onWheel(e) {
    if (!active || !roamCam) return;
    e.preventDefault();
    snapAnim = null;
    const dy = Math.max(-140, Math.min(140, e.deltaY));
    roamCam.dolly(dy * 0.0018);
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

  function landAtScreen(sx, sy) {
    if (!roamCam) { exit(); return; }
    const { vw, vh } = renderer.size;
    const candidates = snappedFace >= 0
      ? faceTransforms.filter((ft) => ft.faceIndex === snappedFace)
      : faceTransforms;
    const hit = roamCam.pickFaceAt(sx, sy, vw, vh, candidates, lastRpx);
    const zoomOff = Math.max(-2, Math.min(4, roamCam.getZoomOffset()));
    const fallbackFace = snappedFace >= 0 ? snappedFace : roamCam.getMostAlignedFace(faceTransforms);
    exit();
    if (hit && onLandAt) {
      onLandAt({
        faceIndex: hit.faceIndex,
        x: hit.wx,
        y: hit.wy,
        z: Math.max(-11, Math.min(11, hit.z + zoomOff * 0.5)),
      });
    } else if (onLandAt) {
      const ft = faceTransforms.find((f) => f.faceIndex === fallbackFace) || faceTransforms[0];
      if (ft) onLandAt({ faceIndex: ft.faceIndex, x: ft.cam.x, y: ft.cam.y, z: ft.cam.z });
    }
  }

  function landAtCenter() {
    const { vw, vh } = renderer.size;
    landAtScreen(vw * 0.5, vh * 0.5);
  }

  function attachListeners() {
    stageEl.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    stageEl.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
  }

  function detachListeners() {
    stageEl.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    stageEl.removeEventListener('wheel', onWheel);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    pts.clear();
    keysHeld.clear();
    twoState = null;
    dragMode = null;
  }

  function enter() {
    if (active) return;
    ensureHud();
    shapeObj = getFreeRoamShape(solidState.solid);
    meshObj = getUnifiedMesh(solidState.solid);
    roamCam = createFreeRoamCamera(solidState.solid, solidState.faceIndex);
    recomputeTransforms();
    hoveredFace = solidState.faceIndex;
    snappedFace = -1;
    snapAnim = null;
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
    if (typeof document !== 'undefined') document.body.classList.remove('free-roam-active');
    syncHud();
    renderer.setLiftedRenderer(null);
    textures.scheduleFree();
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
    setNsfwFilterEnabled(en) { textures.setNsfwFilterEnabled(en); },
    setMaxTime(ts) { textures.setMaxTime(ts); },
    onLiveEvent(type, sid, p) { textures.applyLiveEvent(type, sid, p); },
    syncSolid() {
      if (!active) return;
      shapeObj = getFreeRoamShape(solidState.solid);
      meshObj = getUnifiedMesh(solidState.solid);
      roamCam = createFreeRoamCamera(solidState.solid, solidState.faceIndex);
      snappedFace = -1;
      snapAnim = null;
      recomputeTransforms();
      textures.markAllDirty();
      syncHud();
      renderer.scheduleDraw();
    },
    destroy() {
      exit();
      if (ownsTextures) textures.freeAll();
      if (hudEl) { hudEl.remove(); hudEl = null; }
    },
  };
}
