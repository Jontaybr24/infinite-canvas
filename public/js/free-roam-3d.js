// 3D Free Roam Camera View: flies freely in 3D perspective around any shape with nearby faces
// transposed relative to the scale and position where they were drawn so artists can sculpt 3D art.

import { backgroundAt } from '../shared/background.js';
import {
  computeTransposedFaceTransforms,
  createFreeRoamCamera,
  getFreeRoamShape,
} from '../shared/free-roam-math.js';
import { createFaceTextures } from './face-textures.js';
import { formatFaceLabel, solidDisplayName } from './solid-state.js';

function drawTexturedTriangle(ctx, img, x0, y0, x1, y1, x2, y2, u0, v0, u1, v1, u2, v2) {
  const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
  if (Math.abs(det) < 1e-6) return;
  // Zero-allocation inline centroid seam bleed (0.65 px)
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
    // Bilinear N x N perspective-subdivided quad grid (Cube & Flat)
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

  // Subdivided barycentric fan for triangles (Octahedron/Icosahedron) & pentagons (Dodecahedron)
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
  let faceTransforms = [];
  let hoveredFace = -1;
  let lastRpx = 260;
  let keysHeld = new Set();
  let lastKeyTick = 0;

  const ownsTextures = !sharedTextures;
  const textures = sharedTextures || createFaceTextures({
    onDirty: () => { if (active) renderer.scheduleDraw(); },
    getNsfwEnabled: () => renderer.isNsfwFilterEnabled(),
    getMaxTime: () => renderer.getMaxTime(),
  });

  // Sleek non-overlapping bottom HUD bar while Free Roam 3D is active
  let hudEl = null;
  let modeBtn = null;
  let infoEl = null;
  let landBtn = null;

  function ensureHud() {
    if (hudEl || typeof document === 'undefined') return;
    hudEl = document.createElement('div');
    hudEl.className = 'roam-bar ui-adaptive on-dark hidden';
    hudEl.setAttribute('role', 'toolbar');
    hudEl.setAttribute('aria-label', '3D Free Roam controls');

    infoEl = document.createElement('span');
    infoEl.className = 'roam-info mono';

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
    resetBtn.title = 'Reset 3D camera to active face';
    resetBtn.addEventListener('click', () => {
      if (roamCam) roamCam.resetToFace(solidState.faceIndex);
      renderer.scheduleDraw();
    });

    landBtn = document.createElement('button');
    landBtn.type = 'button';
    landBtn.className = 'tb-btn roam-btn active';
    landBtn.textContent = 'Land Here';
    landBtn.title = 'Land on the centered face to draw here (Enter)';
    landBtn.addEventListener('click', () => landAtCenter());

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'tb-btn roam-btn';
    exitBtn.textContent = 'Exit (Esc)';
    exitBtn.addEventListener('click', () => exit());

    hudEl.append(infoEl, modeBtn, resetBtn, landBtn, exitBtn);
    document.body.appendChild(hudEl);
  }

  function syncHud() {
    if (!hudEl) return;
    hudEl.classList.toggle('hidden', !active);
    if (!active) return;
    const shapeLabel = solidDisplayName(solidState.solid);
    const hoverLbl = hoveredFace >= 0 && solidState.solid !== 'flat'
      ? ` · ${formatFaceLabel(solidState.solid, hoveredFace)}`
      : '';
    infoEl.textContent = `3D Free Roam · ${shapeLabel}${hoverLbl}`;
    modeBtn.textContent = mode === 'transposed' ? 'Faces: Transposed' : 'Faces: World Origin';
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

  function draw(ctx, vw, vh, dpr, now) {
    if (!active || !roamCam || !shapeObj) return false;

    // Smooth WASD / Arrow / Q / E keyboard flight
    let keepAnimating = false;
    if (keysHeld.size > 0) {
      const dt = Math.min(0.05, Math.max(0.004, (now - (lastKeyTick || now)) * 0.001));
      lastKeyTick = now;
      const moveSpd = 2.4 * dt;
      const rotSpd = 1.65 * dt;
      let mr = 0, md = 0, mf = 0;
      if (keysHeld.has('w') || keysHeld.has('arrowup')) mf += moveSpd;
      if (keysHeld.has('s') || keysHeld.has('arrowdown')) mf -= moveSpd;
      if (keysHeld.has('d') || keysHeld.has('arrowright')) mr += moveSpd;
      if (keysHeld.has('a') || keysHeld.has('arrowleft')) mr -= moveSpd;
      if (keysHeld.has(' ')) md -= moveSpd;
      if (keysHeld.has('c')) md += moveSpd;
      if (mr || md || mf) roamCam.moveLocal(mr, md, mf);
      if (keysHeld.has('q')) roamCam.roll(-rotSpd);
      if (keysHeld.has('e')) roamCam.roll(rotSpd);
      keepAnimating = true;
    } else {
      lastKeyTick = 0;
    }

    // Deep studio hyperspace backdrop matching the canvas's current ambient hue
    const [br, bg, bb] = backgroundAt(camera.x, camera.y, camera.zoom);
    const darkBg = `rgb(${Math.round(br * 0.06 + 6)},${Math.round(bg * 0.07 + 9)},${Math.round(bb * 0.1 + 22)})`;
    ctx.fillStyle = darkBg;
    ctx.fillRect(0, 0, vw, vh);

    // Subtle 3D spatial reference grid fade
    const grad = ctx.createRadialGradient(vw * 0.5, vh * 0.5, 20, vw * 0.5, vh * 0.5, Math.max(vw, vh) * 0.72);
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.09)');
    grad.addColorStop(0.55, 'rgba(139, 92, 246, 0.04)');
    grad.addColorStop(1, 'rgba(2, 4, 14, 0.35)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, vw, vh);

    const M = roamCam.viewMatrix();
    lastRpx = Math.min(vw, vh) * 0.42;

    // Determine visible front-facing faces & sort back-to-front by view-space depth
    const drawList = [];
    const visIndices = [];
    const camOverrides = new Map();
    for (let i = 0; i < faceTransforms.length; i++) {
      const ft = faceTransforms[i];
      const relCam = [
        roamCam.state.pos[0] - ft.center3D[0],
        roamCam.state.pos[1] - ft.center3D[1],
        roamCam.state.pos[2] - ft.center3D[2],
      ];
      const facing = relCam[0] * ft.n[0] + relCam[1] * ft.n[1] + relCam[2] * ft.n[2];
      // For Flat shape allow inspecting both front and back smoothly; for closed solids cull backfaces
      if (shapeObj.name !== 'flat' && facing <= -0.05) continue;
      const vp = roamCam.worldToView(ft.center3D, M);
      if (vp[2] <= roamCam.state.near * 0.5) continue;
      drawList.push({ ft, vz: vp[2], facing: Math.abs(facing) / (Math.hypot(...relCam) || 1) });
      visIndices.push(ft.faceIndex);
      camOverrides.set(ft.faceIndex, ft.cam);
    }

    drawList.sort((a, b) => b.vz - a.vz);

    // Prepare bounded textures using each face's transposed (x, y, z) anchor
    if (textures.prepareVisible(shapeObj, visIndices, solidState, camera, lastRpx, 1.0, Math.min(dpr, 1.5), now, camOverrides)) {
      keepAnimating = true;
    }

    ctx.imageSmoothingEnabled = true;
    for (let i = 0; i < drawList.length; i++) {
      const { ft, vz, facing } = drawList[i];
      const tex = textures.get(ft.faceIndex, shapeObj.name);
      const sub = (dragMode || keysHeld.size > 0) ? 2 : (vz < 3.6 || ft.ring <= 1 ? 3 : 2);
      if (tex && tex.canvas) {
        drawPerspectiveFace(ctx, ft, tex, roamCam, vw, vh, M, sub);
      }

      // Project face outline for subtle shading + glowing seam edges
      const corners = [];
      let allInFront = true;
      for (let k = 0; k < ft.poly.length; k++) {
        const pr = roamCam.projectPoint(pt3OnFace(ft, ft.poly[k][0], ft.poly[k][1]), vw, vh, M);
        if (!pr) { allInFront = false; break; }
        corners.push(pr);
      }
      if (allInFront && corners.length >= 3) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(corners[0].sx, corners[0].sy);
        for (let k = 1; k < corners.length; k++) ctx.lineTo(corners[k].sx, corners[k].sy);
        ctx.closePath();

        // Subtle directional depth shading so 3D folds read clearly without muddying colors
        const shade = Math.max(0, Math.min(0.26, (1 - Math.min(1, facing)) * 0.28));
        if (shade > 0.01) {
          ctx.fillStyle = `rgba(6, 12, 30, ${shade.toFixed(3)})`;
          ctx.fill();
        }

        const isHovered = ft.faceIndex === hoveredFace;
        const isActive = ft.faceIndex === solidState.faceIndex;
        ctx.strokeStyle = isHovered
          ? 'rgba(56, 189, 248, 0.92)'
          : isActive
            ? 'rgba(167, 139, 250, 0.72)'
            : ft.ring === 1
              ? 'rgba(125, 211, 252, 0.36)'
              : 'rgba(148, 163, 184, 0.18)';
        ctx.lineWidth = isHovered ? 2.2 : isActive ? 1.6 : 1;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Subtle center reticle hint
    ctx.save();
    ctx.strokeStyle = 'rgba(186, 230, 253, 0.32)';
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

  // Pointer & touch gestures while Free Roam is active
  const pts = new Map();
  let dragMode = null; // 'orbit' | 'pan' | 'roll'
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
      if (e.button === 2 || e.button === 1) dragMode = 'pan';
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
      if (e.target === stageEl) {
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
    if (pts.size === 2 && twoState) {
      const [a, b] = Array.from(pts.values());
      const cx = (a.x + b.x) * 0.5;
      const cy = (a.y + b.y) * 0.5;
      const dist = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      roamCam.moveLocal(-(cx - twoState.cx) * 0.008, -(cy - twoState.cy) * 0.008, 0);
      roamCam.dolly(Math.log(twoState.dist / dist));
      let dAng = ang - twoState.ang;
      if (dAng > Math.PI) dAng -= Math.PI * 2;
      if (dAng < -Math.PI) dAng += Math.PI * 2;
      roamCam.roll(-dAng);
      twoState = { cx, cy, dist, ang };
      renderer.scheduleDraw();
      return;
    }
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) moved = true;

    if (dragMode === 'roll' || e.shiftKey) {
      roamCam.roll(dx * 0.008);
    } else if (dragMode === 'pan') {
      roamCam.moveLocal(-dx * 0.007, -dy * 0.007, 0);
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
    if (!moved && performance.now() - downTime < 260 && e.detail >= 2) {
      landAtScreen(e.clientX, e.clientY);
    }
  }

  function onWheel(e) {
    if (!active || !roamCam) return;
    e.preventDefault();
    const dy = Math.max(-140, Math.min(140, e.deltaY));
    roamCam.dolly(dy * 0.0018);
    renderer.scheduleDraw();
  }

  function onKeyDown(e) {
    if (!active) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const k = e.key.toLowerCase();
    if (k === 'escape') { e.preventDefault(); exit(); return; }
    if (k === 'enter') { e.preventDefault(); landAtCenter(); return; }
    if (['w', 'a', 's', 'd', 'q', 'e', 'c', ' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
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
    const hit = roamCam.pickFaceAt(sx, sy, vw, vh, faceTransforms, lastRpx);
    exit();
    if (hit && onLandAt) {
      onLandAt({ faceIndex: hit.faceIndex, x: hit.wx, y: hit.wy, z: hit.z });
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
    roamCam = createFreeRoamCamera(solidState.solid, solidState.faceIndex);
    recomputeTransforms();
    hoveredFace = solidState.faceIndex;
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
    detachListeners();
    if (typeof document !== 'undefined') document.body.classList.remove('free-roam-active');
    syncHud();
    renderer.setLiftedRenderer(null);
    textures.scheduleFree();
    if (onExit) onExit();
  }

  return {
    get isActive() { return active; },
    enter,
    exit,
    toggle() { if (active) exit(); else enter(); return active; },
    setNsfwFilterEnabled(en) { textures.setNsfwFilterEnabled(en); },
    setMaxTime(ts) { textures.setMaxTime(ts); },
    onLiveEvent(type, sid, p) { textures.applyLiveEvent(type, sid, p); },
    syncSolid() {
      if (!active) return;
      shapeObj = getFreeRoamShape(solidState.solid);
      roamCam = createFreeRoamCamera(solidState.solid, solidState.faceIndex);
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
