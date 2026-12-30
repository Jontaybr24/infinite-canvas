// Lifted 3D solid turning controller: quaternion M, orthographic projection, gestures, inertia, snapping, keys.
import { backgroundAt } from '../shared/background.js';
import {
  faceInradiusPx, faceTransform, fitScale, flatViewportTransform, getSolid, landingMatrix,
  matMulVec, matToQuat, pointInPoly, quatAxisAngle, quatMul, quatNorm, quatSlerp, quatToMat, screenToFace,
} from '../shared/solids.js';
import { createFaceTextures } from './face-textures.js';

const SNAP_DEG = 14, SNAP_MS = 220, HOP_MS = 320, LIFT_MS = 180, INERTIA_MS = 420, FADE_MS = 100;
const easeOut = (t) => 1 - (1 - t) ** 3;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2);
const reducedMotion = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function createSolidView({ stageEl, camera, renderer, solidState, sharedTextures = null, onStateChange, onLandFace }) {
  let lifted = false, q = [0, 0, 0, 1], k = 1, originFace = 0;
  let anim = null, inertia = null, snapCanvas = null, snapFace = 0, snapFade = null;
  const ownsTextures = !sharedTextures;
  const textures = sharedTextures || createFaceTextures({
    onDirty: () => { if (lifted) renderer.scheduleDraw(); },
    getNsfwEnabled: () => renderer.isNsfwFilterEnabled(),
    getMaxTime: () => renderer.getMaxTime(),
  });
  const curSolid = () => getSolid(solidState.solid);
  const notify = () => { if (onStateChange) onStateChange(); };

  function nearestFace(M, s) {
    let best = 0, bd = -Infinity;
    for (const f of s.faces) { const d = -matMulVec(M, f.n)[2]; if (d > bd) { bd = d; best = f.index; } }
    return { index: best, angleDeg: (Math.acos(Math.max(-1, Math.min(1, bd))) * 180) / Math.PI };
  }
  function hitFace(sx, sy) {
    const s = curSolid(); if (!s) return -1;
    const { vw, vh } = renderer.size, r = faceInradiusPx(vw, vh), M = quatToMat(q);
    for (const f of s.faces) {
      if (matMulVec(M, f.n)[2] >= -0.01) continue;
      const uv = screenToFace(sx, sy, f, M, k, vw, vh);
      if (uv && pointInPoly(uv.u, uv.v, f.poly, r)) return f.index;
    }
    return -1;
  }
  function captureFlat() {
    const src = renderer.canvasEl;
    if (!src || !src.width || !src.height) { snapCanvas = null; return; }
    if (!snapCanvas) snapCanvas = document.createElement('canvas');
    snapCanvas.width = src.width; snapCanvas.height = src.height;
    snapCanvas.getContext('2d').drawImage(src, 0, 0);
    snapFace = solidState.faceIndex;
  }
  function syncQ() {
    const s = curSolid();
    if (s) { q = matToQuat(landingMatrix(s.faces[solidState.faceIndex])); k = 1; }
  }
  function finishLand(tf) {
    anim = null; inertia = null; snapFade = null; snapCanvas = null; lifted = false;
    if (solidState.faceIndex !== tf) solidState.setFace(tf, camera);
    syncQ();
    renderer.setLiftedRenderer(null);
    textures.scheduleFreeAfterLanding();
    if (onLandFace) onLandFace(tf, true);
    notify();
  }
  function ensureLifted() {
    textures.cancelScheduledFree();
    if (lifted) return;
    originFace = solidState.faceIndex;
    solidState.saveCamera(camera);
    captureFlat();
    syncQ();
    lifted = true;
    renderer.setLiftedRenderer(drawFrame);
  }
  function beginLift(targetK) {
    const s = curSolid(); if (!s) return;
    const kFit = fitScale(s, renderer.size.vw, renderer.size.vh);
    ensureLifted();
    inertia = null;
    anim = { kind: 'lift', t0: performance.now(), dur: LIFT_MS, q0: [...q], q1: [...q], k0: k, k1: targetK ?? kFit };
    renderer.scheduleDraw(); notify();
  }
  function snapToFace(tf, dur) {
    const s = curSolid(); if (!s || tf < 0 || tf >= s.faces.length) return;
    const kFit = fitScale(s, renderer.size.vw, renderer.size.vh);
    const q1 = matToQuat(landingMatrix(s.faces[tf]));
    if (reducedMotion()) {
      captureFlat();
      if (solidState.faceIndex !== tf) solidState.setFace(tf, camera);
      if (onLandFace) onLandFace(tf, false);
      lifted = true; q = q1; k = 1; anim = null; inertia = null;
      snapFade = { t0: performance.now(), dur: FADE_MS, targetFace: tf };
      renderer.setLiftedRenderer(drawFrame); renderer.scheduleDraw(); notify();
      return;
    }
    const wasFlat = !lifted;
    ensureLifted();
    inertia = null;
    anim = { kind: wasFlat ? 'hop' : 'land', t0: performance.now(), dur: dur || (wasFlat ? HOP_MS : SNAP_MS), q0: [...q], q1, k0: k, k1: 1, kMid: kFit, targetFace: tf };
    renderer.scheduleDraw(); notify();
  }
  function toggleLiftOrLand() {
    const s = curSolid(); if (!s) return false;
    if (!lifted) { beginLift(); return true; }
    snapToFace(nearestFace(quatToMat(q), s).index, SNAP_MS);
    return true;
  }
  function applyDeltaQ(dq, liftNow = false) {
    const s = curSolid(); if (!s) return;
    if (!lifted && liftNow) { ensureLifted(); k = fitScale(s, renderer.size.vw, renderer.size.vh); }
    anim = null; inertia = null;
    q = quatNorm(quatMul(dq, q));
    renderer.scheduleDraw(); notify();
  }
  function releaseDrag(axis = null, speed = 0) {
    const s = curSolid(); if (!lifted || !s) return;
    const near = nearestFace(quatToMat(q), s);
    if (near.angleDeg <= SNAP_DEG && speed < 1.2) { snapToFace(near.index, SNAP_MS); return; }
    if (axis && speed > 0.08 && !reducedMotion()) {
      inertia = { ax: axis[0], ay: axis[1], az: axis[2], speed: Math.min(6, speed), t0: performance.now(), last: performance.now() };
      renderer.scheduleDraw();
    }
  }

  function stepAnim(now) {
    if (snapFade) { if ((now - snapFade.t0) >= snapFade.dur) { finishLand(snapFade.targetFace); return false; } return true; }
    if (anim) {
      const raw = Math.min(1, (now - anim.t0) / anim.dur);
      if (anim.kind === 'hop') {
        q = quatSlerp(anim.q0, anim.q1, easeInOut(raw));
        k = anim.k0 + (anim.kMid - anim.k0) * Math.sin(raw * Math.PI);
        if (raw >= 1) { finishLand(anim.targetFace); return false; }
      } else {
        const e = easeOut(raw);
        q = quatSlerp(anim.q0, anim.q1, e);
        k = anim.k0 + (anim.k1 - anim.k0) * e;
        if (raw >= 1) { if (anim.kind === 'land') { finishLand(anim.targetFace); return false; } anim = null; return false; }
      }
      return true;
    }
    if (inertia) {
      const el = now - inertia.t0;
      if (el >= INERTIA_MS) { inertia = null; return false; }
      const dt = Math.min(0.05, Math.max(0.001, (now - inertia.last) / 1000)), dec = 1 - el / INERTIA_MS;
      inertia.last = now;
      q = quatNorm(quatMul(quatAxisAngle(inertia.ax, inertia.ay, inertia.az, inertia.speed * dec * dec * dt), q));
      notify(); return true;
    }
    return false;
  }

  function drawFrame(ctx, vw, vh, dpr, now) {
    const keepAnim = stepAnim(now);
    if (!lifted) return false;
    const s = curSolid(); if (!s) return false;
    const r = faceInradiusPx(vw, vh), M = quatToMat(q);
    const [br, bg, bb] = backgroundAt(camera.x, camera.y, camera.zoom);

    if (snapFade) {
      const t = Math.min(1, (now - snapFade.t0) / snapFade.dur);
      textures.prepareVisible(s, [snapFade.targetFace], solidState, camera, r, 1, dpr, now);
      const tex = textures.get(snapFade.targetFace, s.name), tf = s.faces[snapFade.targetFace];
      ctx.fillStyle = `rgb(${br},${bg},${bb})`; ctx.fillRect(0, 0, vw, vh);
      if (tex) {
        const hs = tex.polyMaxR * r, ft = faceTransform(tf, landingMatrix(tf), 1, vw, vh);
        ctx.save(); ctx.setTransform(dpr * ft.a, dpr * ft.b, dpr * ft.c, dpr * ft.d, dpr * ft.e, dpr * ft.f);
        ctx.drawImage(tex.canvas, -hs, -hs, hs * 2, hs * 2); ctx.restore();
      }
      if (snapCanvas) { ctx.save(); ctx.globalAlpha = 1 - t; ctx.drawImage(snapCanvas, 0, 0, vw, vh); ctx.restore(); }
      return true;
    }

    const kFit = fitScale(s, vw, vh);
    ctx.fillStyle = `rgb(${Math.round(br * 0.72)},${Math.round(bg * 0.74)},${Math.round(bb * 0.78)})`;
    ctx.fillRect(0, 0, vw, vh);
    const vis = [];
    for (const f of s.faces) if (matMulVec(M, f.n)[2] < -0.01) vis.push(f.index);
    const more = textures.prepareVisible(s, vis, solidState, camera, r, k, dpr, now);
    const liftFrac = Math.max(0, Math.min(1, (1 - k) / Math.max(0.01, 1 - kFit)));
    const snapAlpha = Math.max(0, Math.min(1, 1 - liftFrac * 1.4));
    const darkBg = (0.2126 * br + 0.7152 * bg + 0.0722 * bb) < 115;

    for (let i = 0; i < vis.length; i++) {
      const fi = vis[i], face = s.faces[fi], t = faceTransform(face, M, k, vw, vh), tex = textures.get(fi, s.name);
      const pts = []; let cx = 0, cy = 0;
      for (const [pu, pv] of face.poly) {
        const sx = t.a * pu * r + t.c * pv * r + t.e, sy = t.b * pu * r + t.d * pv * r + t.f;
        pts.push([sx, sy]); cx += sx; cy += sy;
      }
      cx /= pts.length; cy /= pts.length;
      ctx.save(); ctx.beginPath();
      for (let p = 0; p < pts.length; p++) {
        const dx = pts[p][0] - cx, dy = pts[p][1] - cy, d = Math.hypot(dx, dy) || 1;
        const px = pts[p][0] + (dx / d) * 0.5, py = pts[p][1] + (dy / d) * 0.5;
        if (p === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath(); ctx.clip();
      if (tex) {
        const hs = tex.polyMaxR * r;
        ctx.setTransform(dpr * t.a, dpr * t.b, dpr * t.c, dpr * t.d, dpr * t.e, dpr * t.f);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(tex.canvas, -hs, -hs, hs * 2, hs * 2);
      }
      if (snapCanvas && fi === snapFace && snapAlpha > 0.01) {
        const ft = flatViewportTransform(face, M, k, vw, vh);
        ctx.setTransform(dpr * ft.a, dpr * ft.b, dpr * ft.c, dpr * ft.d, dpr * ft.e, dpr * ft.f);
        ctx.globalAlpha = snapAlpha; ctx.drawImage(snapCanvas, 0, 0, vw, vh); ctx.globalAlpha = 1;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const shade = Math.max(0, Math.min(0.20, (1 + matMulVec(M, face.n)[2]) * 0.24));
      if (shade > 0.002) { ctx.fillStyle = `rgba(0,0,0,${shade.toFixed(3)})`; ctx.fill(); }
      ctx.restore();
      const ea = liftFrac * 0.26;
      if (ea > 0.01) {
        ctx.beginPath();
        for (let p = 0; p < pts.length; p++) if (p === 0) ctx.moveTo(pts[p][0], pts[p][1]); else ctx.lineTo(pts[p][0], pts[p][1]);
        ctx.closePath();
        ctx.strokeStyle = darkBg ? `rgba(186,230,253,${ea.toFixed(3)})` : `rgba(15,23,42,${ea.toFixed(3)})`;
        ctx.lineWidth = 1; ctx.stroke();
      }
    }
    return keepAnim || more;
  }

  const ptrs = new Map();
  let dStart = null, dLast = null, moved = false, vAxis = null, vSpd = 0, lastTs = 0, twoF = null;
  function onDown(e) {
    if (!lifted) return;
    e.stopPropagation(); stageEl.setPointerCapture(e.pointerId);
    const rc = stageEl.getBoundingClientRect(), pt = { x: e.clientX - rc.left, y: e.clientY - rc.top };
    ptrs.set(e.pointerId, pt); anim = null; inertia = null;
    if (ptrs.size === 1) { dStart = pt; dLast = pt; moved = false; vAxis = null; vSpd = 0; lastTs = performance.now(); }
    else { const [a, b] = Array.from(ptrs.values()); twoF = { dist: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), ang: Math.atan2(b.y - a.y, b.x - a.x) }; moved = true; }
  }
  function onMove(e) {
    if (!lifted || !ptrs.has(e.pointerId)) return;
    e.stopPropagation();
    const rc = stageEl.getBoundingClientRect(), pt = { x: e.clientX - rc.left, y: e.clientY - rc.top }, s = curSolid();
    ptrs.set(e.pointerId, pt);
    if (!s) return;
    if (ptrs.size >= 2 && twoF) {
      const [a, b] = Array.from(ptrs.values()), dist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), ang = Math.atan2(b.y - a.y, b.x - a.x);
      const kFit = fitScale(s, renderer.size.vw, renderer.size.vh), nk = k * (dist / twoF.dist);
      q = quatNorm(quatMul(quatAxisAngle(0, 0, 1, ang - twoF.ang), q));
      twoF = { dist, ang };
      if (nk > kFit * 2.5) { const h = hitFace((a.x + b.x) * 0.5, (a.y + b.y) * 0.5); snapToFace(h >= 0 ? h : nearestFace(quatToMat(q), s).index, SNAP_MS); ptrs.clear(); twoF = null; return; }
      k = Math.max(kFit * 0.6, Math.min(kFit * 2.5, nk)); renderer.scheduleDraw(); notify(); return;
    }
    if (dLast) {
      const dx = pt.x - dLast.x, dy = pt.y - dLast.y;
      if (Math.hypot(pt.x - dStart.x, pt.y - dStart.y) > 6) moved = true;
      const radPx = Math.max(40, k * faceInradiusPx(renderer.size.vw, renderer.size.vh) * s.radius);
      const ax = e.shiftKey && Math.abs(dx) >= Math.abs(dy) ? 0 : dy, ay = e.shiftKey && Math.abs(dy) > Math.abs(dx) ? 0 : -dx, d = Math.hypot(ax, ay);
      if (d > 0.01) {
        const rad = d / radPx, now = performance.now(), dt = Math.max(0.008, (now - lastTs) / 1000);
        q = quatNorm(quatMul(quatAxisAngle(ax, ay, 0, rad), q));
        lastTs = now; vAxis = [ax / d, ay / d, 0]; vSpd = rad / dt; renderer.scheduleDraw(); notify();
      }
      dLast = pt;
    }
  }
  function onUp(e) {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) twoF = null;
    if (!lifted || ptrs.size > 0) return;
    const s = curSolid();
    if (!moved && s) { const rc = stageEl.getBoundingClientRect(), h = hitFace(e.clientX - rc.left, e.clientY - rc.top); if (h >= 0) snapToFace(h, SNAP_MS); }
    else if (s) releaseDrag(vAxis, vSpd);
    dStart = null; dLast = null;
  }
  function onWheel(e) {
    if (!lifted) return;
    e.preventDefault(); e.stopPropagation();
    const s = curSolid(); if (!s) return;
    const kFit = fitScale(s, renderer.size.vw, renderer.size.vh), nk = k * Math.exp(-(e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY) * 0.002);
    if (nk > kFit * 2.5) { const rc = stageEl.getBoundingClientRect(), h = hitFace(e.clientX - rc.left, e.clientY - rc.top); snapToFace(h >= 0 ? h : nearestFace(quatToMat(q), s).index, SNAP_MS); return; }
    anim = null; k = Math.max(kFit * 0.6, Math.min(kFit * 2.5, nk)); renderer.scheduleDraw();
  }
  function onKey(e) {
    if (!lifted || (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))) return;
    const s = curSolid(); if (!s) return;
    const step = (15 * Math.PI) / 180;
    if (e.key === 'ArrowLeft') { e.preventDefault(); applyDeltaQ(quatAxisAngle(0, 1, 0, step)); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); applyDeltaQ(quatAxisAngle(0, -1, 0, step)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); applyDeltaQ(quatAxisAngle(-1, 0, 0, step)); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); applyDeltaQ(quatAxisAngle(1, 0, 0, step)); }
    else if (e.key === 'Enter') { e.preventDefault(); snapToFace(nearestFace(quatToMat(q), s).index, SNAP_MS); }
    else if (e.key === 'Escape') { e.preventDefault(); snapToFace(originFace, SNAP_MS); }
  }
  stageEl.addEventListener('pointerdown', onDown); stageEl.addEventListener('pointermove', onMove);
  stageEl.addEventListener('pointerup', onUp); stageEl.addEventListener('pointercancel', onUp);
  stageEl.addEventListener('wheel', onWheel, { passive: false }); window.addEventListener('keydown', onKey);

  return {
    get isLifted() { return lifted; },
    getShareFace() { const s = curSolid(); return s ? (lifted ? nearestFace(quatToMat(q), s).index : solidState.faceIndex) : 0; },
    getHandleState() {
      const s = curSolid();
      if (!s) return { solid: 'flat', M: [1, 0, 0, 0, 1, 0, 0, 0, 1], lifted: false, activeFace: 0 };
      const M = lifted ? quatToMat(q) : landingMatrix(s.faces[solidState.faceIndex]);
      return { solid: solidState.solid, M, lifted, activeFace: lifted ? nearestFace(M, s).index : solidState.faceIndex };
    },
    beginLift, snapToFace, toggleLiftOrLand, applyDeltaQ, releaseDrag,
    syncSolid() {
      if (solidState.solid === 'flat') {
        if (lifted) { lifted = false; anim = null; inertia = null; snapFade = null; snapCanvas = null; renderer.setLiftedRenderer(null); }
        textures.freeAll();
      } else { syncQ(); textures.markAllDirty(); }
      notify();
    },
    setNsfwFilterEnabled(en) { snapCanvas = null; textures.setNsfwFilterEnabled(en); if (lifted) renderer.scheduleDraw(); },
    setMaxTime(ts) { snapCanvas = null; textures.setMaxTime(ts); if (lifted) renderer.scheduleDraw(); },
    onLiveEvent(type, sid, p) { if (type === 'remove' || type === 'flags') snapCanvas = null; textures.applyLiveEvent(type, sid, p); if (lifted) renderer.scheduleDraw(); },
    destroy() {
      stageEl.removeEventListener('pointerdown', onDown); stageEl.removeEventListener('pointermove', onMove);
      stageEl.removeEventListener('pointerup', onUp); stageEl.removeEventListener('pointercancel', onUp);
      stageEl.removeEventListener('wheel', onWheel); window.removeEventListener('keydown', onKey);
      if (ownsTextures) textures.freeAll();
    },
  };
}
