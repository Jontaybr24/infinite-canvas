// Pointer, touch, trackpad, mouse wheel, and keyboard input handling.

import { keepTurns } from '../shared/keep-turns.js';
import { encodePoints, simplifyPoints, toBase64 } from '../shared/codec.js';
import { keepPinch } from './own-pinch.js';
import { leanMark } from '../shared/lean.js';
import { brushCursorDiameter } from './brush-cursor.js';
import { ZOOM_MIN } from './camera.js';
import { createPenPressure } from './pen-pressure.js';

const MAX_POINTS = 2000;
const MAX_STROKE_BYTES = 8 * 1024 - 64; // stay safely under 8 KB server limit + row overhead
const MAX_DURATION_MS = 60_000;
export const Z_SLICE_OCTAVES = 0.18; // smallest width step between Z-axis slices (~12%)
export const Z_SLICE_MIN_MS = 260;
const Z_DIVE_RATE_OCTAVES_PER_SEC = 1.1;

// Two fingers on a trackpad move the canvas; they give small steps or sideways ones. A mouse wheel zooms.
export const isTrackpadPan = (e) => !e.ctrlKey && e.deltaMode === 0
  && (Math.abs(e.deltaX) > 0 || (Math.abs(e.deltaY) < 40 && Math.abs(e.deltaY) !== 0 && !Number.isInteger(e.deltaY / 100)));

export function shouldSliceZStroke(startZoom, curZoom, elapsedMs, stepOctaves = Z_SLICE_OCTAVES, minMs = Z_SLICE_MIN_MS) {
  if (!(startZoom > 0) || !(curZoom > 0)) return false;
  if (elapsedMs < minMs) return false;
  return Math.abs(Math.log2(curZoom / startZoom)) >= stepOctaves - 1e-9;
}

export function fitPointsToByteBudget(pts, ox, oy, q, baseTol, maxPoints = MAX_POINTS, maxBytes = MAX_STROKE_BYTES) {
  let tol = Math.max(1e-7, baseTol);
  let simplified = keepTurns(pts, simplifyPoints(pts, tol), tol);
  if (simplified.length > maxPoints) simplified = simplified.slice(0, maxPoints);
  let bytes = encodePoints(simplified, ox, oy, q);

  let guard = 0;
  while (bytes.length > maxBytes && simplified.length > 2 && guard < 12) {
    guard++;
    tol *= 1.75;
    let next = simplifyPoints(simplified, tol);
    if (next.length >= simplified.length * 0.92 && simplified.length > 4) {
      const step = Math.max(1.35, bytes.length / (maxBytes * 0.9));
      const dec = [simplified[0]];
      for (let idx = step; idx < simplified.length - 1; idx += step) {
        dec.push(simplified[Math.round(idx)]);
      }
      dec.push(simplified[simplified.length - 1]);
      next = dec;
    }
    simplified = next.length > maxPoints ? next.slice(0, maxPoints) : next;
    bytes = encodePoints(simplified, ox, oy, q);
  }
  return { simplified, bytes };
}

const newDive = () => (randomSeed() >>> 1) || 1;

function randomSeed() {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0];
  }
  return Math.floor(Math.random() * 0xffffffff) >>> 0;
}

export function createInput(canvasEl, camera, renderer, opts) {
  let handMode = false;
  let eraserMode = false;
  let pickerMode = false;
  let zAxisMode = 'off'; // 'off' | 'in' | 'out'
  let spaceHeld = false;
  let readOnly = Boolean(opts.readOnly);

  const pointers = new Map(); // pointerId -> { x, y, type }
  let mode = 'idle'; // 'idle' | 'draw' | 'erase' | 'pick' | 'pan' | 'pinch' | 'spin'
  let drawPointerId = null;
  let erasePointerId = null;
  let pickPointerId = null;
  let panLast = null;
  let pinchState = null;
  let refused = null; // a finger that came down where the person may not draw; it may still become a pinch
  let tap = null; // a short press that has not moved the canvas
  let held = null; // the space that is being turned
  let overSpace = false; // the mouse is over one that can be

  let activePoints = null;
  let activeMeta = null;
  let activeDive = 0; // shared by all slices of one stroke into the depth, 0 for an ordinary stroke
  let lastSliceAt = 0;
  let lastDrawScreen = null;
  let zDiveRaf = 0;
  let zDiveLastTime = 0;
  const pressure = createPenPressure();

  function isLiftedNow() {
    return Boolean(opts.isLifted && opts.isLifted());
  }

  function canPickNow() {
    return !readOnly && !isLiftedNow() && pickerMode && !handMode && !spaceHeld && (!opts.canDraw || opts.canDraw());
  }

  function canEraseNow() {
    return !readOnly && !isLiftedNow() && eraserMode && !handMode && !pickerMode && !spaceHeld && (!opts.canDraw || opts.canDraw());
  }

  function canDrawNow() {
    return !readOnly && !isLiftedNow() && !handMode && !eraserMode && !pickerMode && !spaceHeld && camera.canDraw() && (!opts.canDraw || opts.canDraw());
  }

  function updateCursor() {
    if (isLiftedNow()) {
      canvasEl.style.cursor = opts.liftedCursor ? opts.liftedCursor() : 'grab';
      return;
    }
    if (mode === 'pan' || mode === 'pinch' || mode === 'spin') {
      canvasEl.style.cursor = 'grabbing';
    } else if (overSpace) {
      canvasEl.style.cursor = 'pointer';
    } else if (canPickNow()) {
      canvasEl.style.cursor = 'crosshair';
    } else if (canEraseNow()) {
      canvasEl.style.cursor = 'cell';
    } else if (readOnly || handMode || spaceHeld || !camera.canDraw()) {
      canvasEl.style.cursor = 'grab';
    } else {
      const style = opts.getToolState ? opts.getToolState() : null;
      const ringD = style ? brushCursorDiameter(style.size, style.brush) : 24;
      canvasEl.style.cursor = ringD < 24 ? 'none' : 'crosshair';
    }
  }

  function stopZDiveLoop() {
    if (zDiveRaf) {
      cancelAnimationFrame(zDiveRaf);
      zDiveRaf = 0;
    }
    zDiveLastTime = 0;
  }

  function cancelActiveStroke() {
    stopZDiveLoop();
    activePoints = null;
    activeMeta = null;
    activeDive = 0;
    lastDrawScreen = null;
    drawPointerId = null;
    renderer.setLiveStroke(null);
  }

  function emitSlicePayload(pts, meta, dive) {
    const tol = 0.3 / meta.drawZoom;
    const q = 1 / (8 * meta.drawZoom);
    const { simplified, bytes } = fitPointsToByteBudget(pts, pts[0].x, pts[0].y, q, tol);
    const drawn = {
      brush: meta.brush, opacity: meta.opacity, width: meta.width, ox: pts[0].x, oy: pts[0].y, q, points: simplified,
    };
    // Sent the way it is kept for good, so that it never changes once it is drawn
    const lean = leanMark(drawn);
    const { opacity, width, ox, oy, q: step, pts: line } = lean.pts.length <= MAX_STROKE_BYTES ? lean : { ...drawn, pts: bytes };
    const payload = {
      brush: meta.brush, color: meta.color, opacity, width, seed: meta.seed, ox, oy, q: step,
      pts: toBase64(line), startedAt: meta.startedAt,
    };
    if (dive) payload.dive = dive;
    if (opts.onStrokeComplete) opts.onStrokeComplete(payload);
  }

  function finishActiveStroke() {
    stopZDiveLoop();
    if (!activePoints || !activeMeta || activePoints.length === 0) {
      cancelActiveStroke();
      return;
    }
    const pts = activePoints;
    const meta = activeMeta;
    const grp = activeDive;
    activePoints = null;
    activeMeta = null;
    activeDive = 0;
    lastDrawScreen = null;
    drawPointerId = null;
    renderer.setLiveStroke(null);
    emitSlicePayload(pts, meta, grp);
  }

  function onDrawZoomTick(now = performance.now()) {
    if (mode !== 'draw' || !activePoints || !activeMeta || !lastDrawScreen) return;
    const { vw, vh } = renderer.size;
    const w = camera.screenToWorld(lastDrawScreen.sx, lastDrawScreen.sy, vw, vh);
    const prev = activePoints[activePoints.length - 1];
    const p = prev ? prev.p : 0.65;
    if (!prev || Math.hypot(w.x - prev.x, w.y - prev.y) * camera.zoom >= 0.4) {
      activePoints.push({ x: w.x, y: w.y, p });
    }
    if (!camera.canDraw()) {
      finishActiveStroke();
      mode = 'idle';
      updateCursor();
      return;
    }
    if (shouldSliceZStroke(activeMeta.drawZoom, camera.zoom, now - lastSliceAt)) {
      if (!activeDive) activeDive = newDive();
      const finishPts = activePoints;
      const finishMeta = activeMeta;
      const nextZoom = camera.zoom;
      const nextWidth = Math.max(0.05, Math.min(400, finishMeta.baseScreenSize)) / nextZoom;
      emitSlicePayload(finishPts, finishMeta, activeDive);
      lastSliceAt = now;
      activePoints = [{ x: w.x, y: w.y, p }];
      activeMeta = {
        ...finishMeta,
        width: nextWidth,
        drawZoom: nextZoom,
        seed: randomSeed(),
        startedAt: Date.now(),
      };
    }
    renderer.setLiveStroke({ ...activeMeta, pts: activePoints });
  }

  function startZDiveLoop() {
    if (zDiveRaf || zAxisMode === 'off') return;
    zDiveLastTime = performance.now();
    const step = (now) => {
      zDiveRaf = 0;
      if (mode !== 'draw' || zAxisMode === 'off' || !activeMeta || !lastDrawScreen) return;
      const dt = Math.min(0.05, Math.max(0.004, (now - zDiveLastTime) * 0.001));
      zDiveLastTime = now;
      const dir = zAxisMode === 'in' ? 1 : -1;
      const factor = 2 ** (dir * Z_DIVE_RATE_OCTAVES_PER_SEC * dt);
      const { vw, vh } = renderer.size;
      const beforeZoom = camera.zoom;
      camera.zoomAtScreen(factor, lastDrawScreen.sx, lastDrawScreen.sy, vw, vh);
      if (Math.abs(camera.zoom - beforeZoom) > 1e-12) {
        renderer.scheduleDraw(true);
        if (opts.onCameraChange) opts.onCameraChange();
      }
      onDrawZoomTick(now);
      if (mode === 'draw' && zAxisMode !== 'off' && camera.canDraw()) {
        zDiveRaf = requestAnimationFrame(step);
      }
    };
    zDiveRaf = requestAnimationFrame(step);
  }

  // Zooming out further than the canvas goes leaves it, after a warning. Never in the middle of a stroke.
  function leftByZoomingOut(factor) {
    if (!opts.onZoomOutPastEnd || factor >= 1 || mode === 'draw' || camera.zoom > ZOOM_MIN * 1.002) return false;
    opts.onZoomOutPastEnd(factor, Boolean(pinchState?.isNew)); // only warns at first, so everything else goes on
    if (pinchState) pinchState.isNew = false;
    return isLiftedNow();
  }

  function startPinch() {
    const [p1, p2] = Array.from(pointers.values());
    pinchState = { cx: (p1.x + p2.x) * 0.5, cy: (p1.y + p2.y) * 0.5, dist: Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y)) };
  }

  const worldAt = (sx, sy) => { const w = camera.screenToWorld(sx, sy, renderer.size.vw, renderer.size.vh); return [w.x, w.y]; };
  const mayGrab = () => Boolean(opts.grab) && !spaceHeld && !canPickNow() && !canEraseNow();
  function letGo() { if (held) held.end(); held = null; }

  function onPointerDown(e) {
    if (isLiftedNow()) return;
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') {
      document.activeElement.blur();
    }
    if (e.button === 2) {
      // right-button pan
    }
    // The first finger: others that are still noted here left without a word, as when Safari showed its tabs
    if (e.isPrimary && e.pointerType === 'touch') for (const id of [...pointers.keys()]) onPointerCancel({ pointerId: id });
    canvasEl.setPointerCapture(e.pointerId);
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    pointers.set(e.pointerId, { x: sx, y: sy, type: e.pointerType });

    // Second touch finger cancels started stroke, erase, or pick and enters pinch/pan
    if (pointers.size >= 2) {
      refused = tap = null;
      letGo();
      if (mode === 'draw') cancelActiveStroke();
      if (mode === 'erase') {
        erasePointerId = null;
        if (opts.onEraseEnd) opts.onEraseEnd();
      }
      if (mode === 'pick') {
        pickPointerId = null;
        if (opts.onPickCancel) opts.onPickCancel();
      }
      mode = 'pinch';
      startPinch();
      pinchState.isNew = true;
      updateCursor();
      return;
    }

    held = e.button === 0 && mayGrab() ? opts.grab(...worldAt(sx, sy)) : null;
    if (held) {
      mode = 'spin';
      panLast = { x: sx, y: sy };
      tap = { x: sx, y: sy, at: Infinity }; // however long it takes
      if (opts.onDrawHover) opts.onDrawHover(null, null);
      updateCursor();
      return;
    }

    const wantPan = e.button === 1 || e.button === 2 || (!canPickNow() && !canEraseNow() && !canDrawNow());
    if (wantPan) {
      mode = 'pan';
      panLast = { x: sx, y: sy };
      tap = e.button === 0 ? { x: sx, y: sy, at: performance.now() } : null;
      if (opts.onDrawHover) opts.onDrawHover(null, null);
      updateCursor();
      return;
    }

    if (canPickNow()) {
      mode = 'pick';
      pickPointerId = e.pointerId;
      if (opts.onPickPreview) opts.onPickPreview(sx, sy, e.pointerType === 'touch');
      updateCursor();
      return;
    }

    if (canEraseNow()) {
      const { vw, vh } = renderer.size;
      const w = camera.screenToWorld(sx, sy, vw, vh);
      mode = 'erase';
      erasePointerId = e.pointerId;
      if (opts.onEraseMove) opts.onEraseMove(w.x, w.y, sx, sy, e.pointerType === 'touch', true);
      updateCursor();
      return;
    }

    // Begin drawing
    const style = opts.getToolState();
    const { vw, vh } = renderer.size;
    const w = camera.screenToWorld(sx, sy, vw, vh);
    if (opts.mayStartAt && !opts.mayStartAt(w.x, w.y)) {
      if (e.pointerType === 'touch') refused = { id: e.pointerId, sx, sy, x: w.x, y: w.y }; else opts.onRefused(w.x, w.y);
      return;
    }
    pressure.reset();
    const now = performance.now();
    const p = pressure.read(e, sx, sy, now);
    const baseScreenSize = Math.max(0.05, Math.min(400, style.size));
    const worldWidth = baseScreenSize / camera.zoom;

    mode = 'draw';
    drawPointerId = e.pointerId;
    lastDrawScreen = { sx, sy };
    lastSliceAt = now;
    activeDive = zAxisMode !== 'off' ? newDive() : 0;
    activePoints = [{ x: w.x, y: w.y, p }];
    activeMeta = {
      brush: style.brush,
      color: style.color,
      opacity: style.opacity,
      width: worldWidth,
      baseScreenSize,
      seed: randomSeed(),
      drawZoom: camera.zoom,
      startedAt: Date.now(),
    };
    renderer.setLiveStroke({ ...activeMeta, pts: activePoints });
    if (zAxisMode !== 'off') startZDiveLoop();
    updateCursor();
  }

  function onPointerMove(e) {
    if (isLiftedNow()) {
      if (opts.onDrawHover) opts.onDrawHover(null, null);
      return;
    }
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (pointers.has(e.pointerId)) {
      pointers.set(e.pointerId, { x: sx, y: sy, type: e.pointerType });
    }
    if (refused && refused.id === e.pointerId && Math.hypot(sx - refused.sx, sy - refused.sy) > 8) tellRefused();

    if (mode === 'pinch' && pointers.size >= 2 && pinchState) {
      const [p1, p2] = Array.from(pointers.values());
      const cx = (p1.x + p2.x) * 0.5;
      const cy = (p1.y + p2.y) * 0.5;
      const dist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const { vw, vh } = renderer.size;
      camera.panByScreen(cx - pinchState.cx, cy - pinchState.cy);
      if (leftByZoomingOut(dist / pinchState.dist)) return;
      camera.zoomAtScreen(dist / pinchState.dist, cx, cy, vw, vh);
      pinchState = { cx, cy, dist, isNew: pinchState.isNew };
      renderer.scheduleDraw(true);
      if (opts.onCameraChange) opts.onCameraChange();
      return;
    }

    if (mode === 'pan' && panLast) {
      if (tap && Math.hypot(sx - tap.x, sy - tap.y) > (e.pointerType === 'touch' ? 9 : 4)) tap = null;
      camera.panByScreen(sx - panLast.x, sy - panLast.y);
      panLast = { x: sx, y: sy };
      renderer.scheduleDraw(true);
      if (opts.onCameraChange) opts.onCameraChange();
      return;
    }

    if (mode === 'spin' && held) {
      if (tap && Math.hypot(sx - tap.x, sy - tap.y) <= (e.pointerType === 'touch' ? 9 : 4)) return;
      tap = null;
      held.move(sx - panLast.x, sy - panLast.y);
      panLast = { x: sx, y: sy };
      return;
    }

    if (mode === 'idle' && opts.grab) {
      const over = e.pointerType !== 'touch' && mayGrab() && opts.canGrab(...worldAt(sx, sy));
      if (over !== overSpace) { overSpace = over; updateCursor(); }
      if (over) { if (opts.onDrawHover) opts.onDrawHover(null, null); return; }
    }

    if (mode === 'pick' && e.pointerId === pickPointerId) {
      if (opts.onPickPreview) opts.onPickPreview(sx, sy, e.pointerType === 'touch');
      return;
    }

    if (mode === 'erase' && e.pointerId === erasePointerId) {
      const { vw, vh } = renderer.size;
      const w = camera.screenToWorld(sx, sy, vw, vh);
      if (opts.onEraseMove) opts.onEraseMove(w.x, w.y, sx, sy, e.pointerType === 'touch', false);
      return;
    }

    if (mode === 'idle' && canPickNow() && opts.onPickPreview) {
      opts.onPickPreview(sx, sy, e.pointerType === 'touch');
    }

    if (mode === 'idle' && canEraseNow() && opts.onEraseHover) {
      opts.onEraseHover(sx, sy, e.pointerType === 'touch');
    }

    if ((mode === 'idle' || mode === 'draw') && canDrawNow() && e.pointerType !== 'touch') {
      if (opts.onDrawHover) opts.onDrawHover(sx, sy);
    } else if (opts.onDrawHover && mode !== 'draw') {
      opts.onDrawHover(null, null);
    }

    if (mode === 'draw' && e.pointerId === drawPointerId && activePoints && activeMeta) {
      const now = performance.now();
      const { vw, vh } = renderer.size;
      lastDrawScreen = { sx, sy };
      const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
      const events = coalesced && coalesced.length > 0 ? coalesced : [e];
      for (const ce of events) {
        const cx = ce.clientX - rect.left;
        const cy = ce.clientY - rect.top;
        lastDrawScreen = { sx: cx, sy: cy };
        const w = camera.screenToWorld(cx, cy, vw, vh);
        const prev = activePoints[activePoints.length - 1];
        if (Math.hypot(w.x - prev.x, w.y - prev.y) * camera.zoom < 0.7) continue;
        const p = pressure.read(ce, cx, cy, now);
        activePoints.push({ x: w.x, y: w.y, p });
        if (activePoints.length >= MAX_POINTS) {
          finishActiveStroke();
          mode = 'idle';
          return;
        }
      }
      if (Date.now() - activeMeta.startedAt >= MAX_DURATION_MS - 500) {
        finishActiveStroke();
        mode = 'idle';
        return;
      }
      renderer.setLiveStroke({ ...activeMeta, pts: activePoints });
    }
  }

  function tellRefused() {
    const { x, y } = refused;
    refused = null;
    opts.onRefused(x, y);
  }

  function onPointerUp(e) {
    if (isLiftedNow() && !pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (refused && refused.id === e.pointerId) tellRefused();
    if (mode === 'draw' && e.pointerId === drawPointerId) {
      finishActiveStroke();
      mode = 'idle';
    } else if (mode === 'pick' && e.pointerId === pickPointerId) {
      const rect = canvasEl.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      pickPointerId = null;
      mode = 'idle';
      if (opts.onPickCommit) opts.onPickCommit(sx, sy);
    } else if (mode === 'erase' && e.pointerId === erasePointerId) {
      erasePointerId = null;
      mode = 'idle';
      if (opts.onEraseEnd) opts.onEraseEnd();
    } else if (mode === 'pinch' && pointers.size < 2) {
      mode = 'idle';
      pinchState = null;
    } else if (mode === 'pinch') {
      startPinch(); // of three fingers another two may be left
    } else if ((mode === 'pan' || mode === 'spin') && pointers.size === 0) {
      mode = 'idle';
      panLast = null;
      letGo();
      if (tap && opts.onTap && performance.now() - tap.at < 500 && !isLiftedNow()) {
        const { vw, vh } = renderer.size;
        const w = camera.screenToWorld(tap.x, tap.y, vw, vh);
        opts.onTap(w.x, w.y);
      }
      tap = null;
    }
    updateCursor();
  }

  function onPointerCancel(e) {
    pointers.delete(e.pointerId);
    refused = null;
    if (mode === 'draw' && e.pointerId === drawPointerId) {
      cancelActiveStroke();
      mode = 'idle';
    } else if (mode === 'pick' && e.pointerId === pickPointerId) {
      pickPointerId = null;
      mode = 'idle';
      if (opts.onPickCancel) opts.onPickCancel();
    } else if (mode === 'erase' && e.pointerId === erasePointerId) {
      erasePointerId = null;
      mode = 'idle';
      if (opts.onEraseEnd) opts.onEraseEnd();
    } else if (mode === 'pinch' && pointers.size < 2) {
      mode = 'idle';
      pinchState = null;
    } else if (mode === 'pinch') {
      startPinch(); // of three fingers another two may be left
    } else if ((mode === 'pan' || mode === 'spin') && pointers.size === 0) {
      mode = 'idle';
      panLast = null;
      letGo();
    }
    updateCursor();
  }

  function onWheel(e) {
    if (isLiftedNow()) return;
    e.preventDefault();
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const { vw, vh } = renderer.size;

    if (isTrackpadPan(e)) {
      camera.panByScreen(-e.deltaX, -e.deltaY);
      renderer.scheduleDraw(true);
      updateCursor();
      if (opts.onCameraChange) opts.onCameraChange();
    } else if (e.ctrlKey) {
      // Trackpad pinch sets ctrlKey: 1:1 instant response
      const dy = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      if (leftByZoomingOut(Math.exp(-dy * 0.01))) return;
      camera.zoomAtScreen(Math.exp(-dy * 0.01), sx, sy, vw, vh);
      if (mode === 'draw') onDrawZoomTick();
      renderer.scheduleDraw(true);
      updateCursor();
      if (opts.onCameraChange) opts.onCameraChange();
    } else {
      // Discrete mouse wheel ticks: silky smooth interpolation around cursor
      const dy = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      if (leftByZoomingOut(Math.exp(-dy * 0.0018))) return;
      camera.smoothZoomAtScreen(Math.exp(-dy * 0.0018), sx, sy, vw, vh, {
        onFrame() {
          if (mode === 'draw') onDrawZoomTick();
          renderer.scheduleDraw(true);
          updateCursor();
          if (opts.onCameraChange) opts.onCameraChange();
        },
      });
    }
  }

  function onKeyDown(e) {
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!spaceHeld) {
        spaceHeld = true;
        if (opts.onDrawHover) opts.onDrawHover(null, null);
        updateCursor();
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      if (opts.onUndo) opts.onUndo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const k = e.key.toLowerCase();
    if (isLiftedNow()) return;
    if (k === 't' && opts.onFree) { e.preventDefault(); opts.onFree(); return; }
    if (k === 'o' && opts.onAllShapes) { e.preventDefault(); opts.onAllShapes(); return; }
    if (k === 'b' && opts.onToggleBrushes) { e.preventDefault(); opts.onToggleBrushes(); }
    else if (k === '[' && opts.onStepSize) { e.preventDefault(); opts.onStepSize(-1); }
    else if (k === ']' && opts.onStepSize) { e.preventDefault(); opts.onStepSize(1); }
    else if (k === 'h') { e.preventDefault(); setHandMode(!handMode); }
    else if (k === 'e' && !readOnly) { e.preventDefault(); setEraserMode(!eraserMode); }
    else if (k === 'i' && !readOnly) { e.preventDefault(); setPickerMode(!pickerMode); }
    else if (k === 'z' && !readOnly) { e.preventDefault(); cycleZAxisMode(); }
    else if (k === 'l' && !readOnly && opts.onToggleSizeLock) { e.preventDefault(); opts.onToggleSizeLock(); }
    else if (k === 'escape' && pickerMode) { e.preventDefault(); setPickerMode(false); }
    else if (k === '0') {
      e.preventDefault();
      if (opts.onOrigin && opts.onOrigin()) return;
      camera.home();
      renderer.scheduleDraw(true);
      updateCursor();
      if (opts.onCameraChange) opts.onCameraChange();
    } else if (k === '+' || k === '=') {
      e.preventDefault();
      zoomStep(1);
    } else if (k === '-') {
      e.preventDefault();
      zoomStep(-1);
    }
  }

  function zoomStep(dir) {
    const factor = dir > 0 ? 1.4 : 1 / 1.4;
    if (leftByZoomingOut(factor)) return;
    const { vw, vh } = renderer.size;
    const atPen = mode === 'draw' && lastDrawScreen;
    camera.smoothZoomAtScreen(factor, atPen ? lastDrawScreen.sx : vw * 0.5, atPen ? lastDrawScreen.sy : vh * 0.5, vw, vh, {
      onFrame() {
        if (mode === 'draw') onDrawZoomTick();
        renderer.scheduleDraw(true);
        updateCursor();
        if (opts.onCameraChange) opts.onCameraChange();
      },
    });
  }

  function onKeyUp(e) {
    if (e.code === 'Space') {
      e.preventDefault();
      spaceHeld = false;
      updateCursor();
    }
  }

  function onContextMenu(e) {
    e.preventDefault();
  }

  function setHandMode(next) {
    handMode = Boolean(next);
    if (handMode && eraserMode) {
      eraserMode = false;
      if (opts.onEraserChange) opts.onEraserChange(false);
    }
    if (handMode && pickerMode) {
      pickerMode = false;
      if (opts.onPickerChange) opts.onPickerChange(false);
    }
    if (handMode && opts.onDrawHover) opts.onDrawHover(null, null);
    updateCursor();
    if (opts.onHandChange) opts.onHandChange(handMode);
  }

  function setEraserMode(next) {
    eraserMode = Boolean(next);
    if (eraserMode && handMode) {
      handMode = false;
      if (opts.onHandChange) opts.onHandChange(false);
    }
    if (eraserMode && pickerMode) {
      pickerMode = false;
      if (opts.onPickerChange) opts.onPickerChange(false);
    }
    if (eraserMode && opts.onDrawHover) opts.onDrawHover(null, null);
    if (!eraserMode && opts.onEraseEnd) opts.onEraseEnd();
    updateCursor();
    if (opts.onEraserChange) opts.onEraserChange(eraserMode);
  }

  function setPickerMode(next) {
    pickerMode = Boolean(next);
    if (pickerMode && handMode) {
      handMode = false;
      if (opts.onHandChange) opts.onHandChange(false);
    }
    if (pickerMode && eraserMode) {
      eraserMode = false;
      if (opts.onEraserChange) opts.onEraserChange(false);
    }
    if (pickerMode && opts.onDrawHover) opts.onDrawHover(null, null);
    if (!pickerMode && opts.onPickCancel) opts.onPickCancel();
    updateCursor();
    if (opts.onPickerChange) opts.onPickerChange(pickerMode);
  }

  function setZAxisMode(next) {
    const val = next === 'in' || next === 'out' ? next : 'off';
    zAxisMode = val;
    if (zAxisMode !== 'off') {
      if (handMode) setHandMode(false);
      if (eraserMode) setEraserMode(false);
      if (pickerMode) setPickerMode(false);
      if (mode === 'draw') startZDiveLoop();
    } else {
      stopZDiveLoop();
    }
    updateCursor();
    if (opts.onZAxisChange) opts.onZAxisChange(zAxisMode);
  }

  function cycleZAxisMode() {
    setZAxisMode(zAxisMode === 'off' ? 'in' : zAxisMode === 'in' ? 'out' : 'off');
  }

  function onPointerLeave() {
    if (mode === 'idle' && opts.onEraseHover) opts.onEraseHover(null, null, false);
    if (mode === 'idle' && opts.onPickCancel) opts.onPickCancel();
    if (mode === 'idle' && opts.onDrawHover) opts.onDrawHover(null, null);
  }

  canvasEl.addEventListener('pointerdown', onPointerDown);
  canvasEl.addEventListener('pointermove', onPointerMove);
  canvasEl.addEventListener('pointerup', onPointerUp);
  canvasEl.addEventListener('pointercancel', onPointerCancel);
  const letPinchGo = keepPinch(canvasEl);
  canvasEl.addEventListener('pointerleave', onPointerLeave);
  canvasEl.addEventListener('wheel', onWheel, { passive: false });
  canvasEl.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  updateCursor();

  return {
    setReadOnly(val) {
      readOnly = Boolean(val);
      if (readOnly && mode === 'draw') cancelActiveStroke();
      if (readOnly && eraserMode) setEraserMode(false);
      if (readOnly && pickerMode) setPickerMode(false);
      if (readOnly && zAxisMode !== 'off') setZAxisMode('off');
      updateCursor();
    },
    setHandMode,
    setEraserMode,
    setPickerMode,
    setZAxisMode,
    cycleZAxisMode,
    zoomStep,
    finishBeforeLift() {
      if (mode === 'draw') {
        finishActiveStroke();
        mode = 'idle';
      }
      if (mode === 'erase') {
        erasePointerId = null;
        mode = 'idle';
        if (opts.onEraseEnd) opts.onEraseEnd();
      }
      if (mode === 'pick') {
        pickPointerId = null;
        mode = 'idle';
        if (opts.onPickCancel) opts.onPickCancel();
      }
      if (opts.onDrawHover) opts.onDrawHover(null, null);
      pointers.clear();
      panLast = null;
      pinchState = null;
      updateCursor();
    },
    refreshCursor: updateCursor,
    get handMode() { return handMode; },
    get eraserMode() { return eraserMode; },
    get pickerMode() { return pickerMode; },
    get zAxisMode() { return zAxisMode; },
    destroy() {
      stopZDiveLoop();
      canvasEl.removeEventListener('pointerdown', onPointerDown);
      canvasEl.removeEventListener('pointermove', onPointerMove);
      canvasEl.removeEventListener('pointerup', onPointerUp);
      canvasEl.removeEventListener('pointercancel', onPointerCancel);
      letPinchGo();
      canvasEl.removeEventListener('pointerleave', onPointerLeave);
      canvasEl.removeEventListener('wheel', onWheel);
      canvasEl.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    },
  };
}
