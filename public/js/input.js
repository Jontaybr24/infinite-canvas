// Pointer, touch, trackpad, mouse wheel, and keyboard input handling.

import { encodePoints, simplifyPoints, toBase64 } from '../shared/codec.js';

const MAX_POINTS = 2000;
const MAX_DURATION_MS = 60_000;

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
  let spaceHeld = false;
  let readOnly = Boolean(opts.readOnly);

  const pointers = new Map(); // pointerId -> { x, y, type }
  let mode = 'idle'; // 'idle' | 'draw' | 'pan' | 'pinch'
  let drawPointerId = null;
  let panLast = null;
  let pinchState = null;

  let activePoints = null;
  let activeMeta = null;
  let lastSpeedP = 0.5;
  let lastMoveTime = 0;
  let lastScreenPt = null;

  function canDrawNow() {
    return !readOnly && !handMode && !spaceHeld && camera.canDraw() && (!opts.canDraw || opts.canDraw());
  }

  function updateCursor() {
    if (mode === 'pan' || mode === 'pinch') {
      canvasEl.style.cursor = 'grabbing';
    } else if (readOnly || handMode || spaceHeld || !camera.canDraw()) {
      canvasEl.style.cursor = 'grab';
    } else {
      canvasEl.style.cursor = 'crosshair';
    }
  }

  function cancelActiveStroke() {
    activePoints = null;
    activeMeta = null;
    drawPointerId = null;
    renderer.setLiveStroke(null);
  }

  function finishActiveStroke() {
    if (!activePoints || !activeMeta || activePoints.length === 0) {
      cancelActiveStroke();
      return;
    }
    const pts = activePoints;
    const meta = activeMeta;
    activePoints = null;
    activeMeta = null;
    drawPointerId = null;
    renderer.setLiveStroke(null);

    const tol = 0.3 / meta.drawZoom;
    const simplified = simplifyPoints(pts, tol).slice(0, MAX_POINTS);
    const ox = simplified[0].x;
    const oy = simplified[0].y;
    const q = 1 / (8 * meta.drawZoom);
    const bytes = encodePoints(simplified, ox, oy, q);
    const payload = {
      brush: meta.brush,
      color: meta.color,
      opacity: meta.opacity,
      width: meta.width,
      seed: meta.seed,
      ox,
      oy,
      q,
      pts: toBase64(bytes),
      startedAt: meta.startedAt,
    };
    if (opts.onStrokeComplete) opts.onStrokeComplete(payload);
  }

  function computePressure(e, sx, sy, now) {
    if (e.pointerType === 'pen' && e.pressure > 0) {
      return Math.max(0.05, Math.min(1, e.pressure));
    }
    if (!lastScreenPt) {
      lastScreenPt = { x: sx, y: sy };
      lastMoveTime = now;
      lastSpeedP = 0.65;
      return lastSpeedP;
    }
    const dt = Math.max(4, now - lastMoveTime);
    const speed = Math.hypot(sx - lastScreenPt.x, sy - lastScreenPt.y) / dt; // px/ms
    const target = Math.max(0.18, Math.min(0.95, 0.9 - speed * 0.45));
    lastSpeedP = lastSpeedP * 0.72 + target * 0.28;
    lastScreenPt = { x: sx, y: sy };
    lastMoveTime = now;
    return lastSpeedP;
  }

  function onPointerDown(e) {
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') {
      document.activeElement.blur();
    }
    if (e.button === 2) {
      // right-button pan
    }
    canvasEl.setPointerCapture(e.pointerId);
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    pointers.set(e.pointerId, { x: sx, y: sy, type: e.pointerType });

    // Second touch finger cancels started stroke and enters pinch/pan
    if (pointers.size >= 2) {
      if (mode === 'draw') cancelActiveStroke();
      const [p1, p2] = Array.from(pointers.values());
      mode = 'pinch';
      pinchState = {
        cx: (p1.x + p2.x) * 0.5,
        cy: (p1.y + p2.y) * 0.5,
        dist: Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
      };
      updateCursor();
      return;
    }

    const wantPan = e.button === 1 || e.button === 2 || !canDrawNow();
    if (wantPan) {
      mode = 'pan';
      panLast = { x: sx, y: sy };
      updateCursor();
      return;
    }

    // Begin drawing
    const style = opts.getToolState();
    const { vw, vh } = renderer.size;
    const w = camera.screenToWorld(sx, sy, vw, vh);
    lastScreenPt = null;
    const p = computePressure(e, sx, sy, performance.now());
    const worldWidth = Math.max(0.05, Math.min(400, style.size)) / camera.zoom;

    mode = 'draw';
    drawPointerId = e.pointerId;
    activePoints = [{ x: w.x, y: w.y, p }];
    activeMeta = {
      brush: style.brush,
      color: style.color,
      opacity: style.opacity,
      width: worldWidth,
      seed: randomSeed(),
      drawZoom: camera.zoom,
      startedAt: Date.now(),
    };
    renderer.setLiveStroke({ ...activeMeta, pts: activePoints });
    updateCursor();
  }

  function onPointerMove(e) {
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (pointers.has(e.pointerId)) {
      pointers.set(e.pointerId, { x: sx, y: sy, type: e.pointerType });
    }

    if (mode === 'pinch' && pointers.size >= 2 && pinchState) {
      const [p1, p2] = Array.from(pointers.values());
      const cx = (p1.x + p2.x) * 0.5;
      const cy = (p1.y + p2.y) * 0.5;
      const dist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const { vw, vh } = renderer.size;
      camera.panByScreen(cx - pinchState.cx, cy - pinchState.cy);
      camera.zoomAtScreen(dist / pinchState.dist, cx, cy, vw, vh);
      pinchState = { cx, cy, dist };
      renderer.scheduleDraw(true);
      if (opts.onCameraChange) opts.onCameraChange();
      return;
    }

    if (mode === 'pan' && panLast) {
      camera.panByScreen(sx - panLast.x, sy - panLast.y);
      panLast = { x: sx, y: sy };
      renderer.scheduleDraw(true);
      if (opts.onCameraChange) opts.onCameraChange();
      return;
    }

    if (mode === 'draw' && e.pointerId === drawPointerId && activePoints && activeMeta) {
      const now = performance.now();
      const { vw, vh } = renderer.size;
      const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
      const events = coalesced && coalesced.length > 0 ? coalesced : [e];
      for (const ce of events) {
        const cx = ce.clientX - rect.left;
        const cy = ce.clientY - rect.top;
        const w = camera.screenToWorld(cx, cy, vw, vh);
        const prev = activePoints[activePoints.length - 1];
        if (Math.hypot(w.x - prev.x, w.y - prev.y) * camera.zoom < 0.7) continue;
        const p = computePressure(ce, cx, cy, now);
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

  function onPointerUp(e) {
    pointers.delete(e.pointerId);
    if (mode === 'draw' && e.pointerId === drawPointerId) {
      finishActiveStroke();
      mode = 'idle';
    } else if (mode === 'pinch' && pointers.size < 2) {
      mode = 'idle';
      pinchState = null;
    } else if (mode === 'pan' && pointers.size === 0) {
      mode = 'idle';
      panLast = null;
    }
    updateCursor();
  }

  function onWheel(e) {
    e.preventDefault();
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const { vw, vh } = renderer.size;

    // Trackpad pinch sets ctrlKey; trackpad pan has smooth pixel deltas or horizontal delta.
    const isTrackpadPan = !e.ctrlKey && e.deltaMode === 0
      && (Math.abs(e.deltaX) > 0 || (Math.abs(e.deltaY) < 40 && Math.abs(e.deltaY) !== 0 && !Number.isInteger(e.deltaY / 100)));

    if (isTrackpadPan) {
      camera.panByScreen(-e.deltaX, -e.deltaY);
      renderer.scheduleDraw(true);
      updateCursor();
      if (opts.onCameraChange) opts.onCameraChange();
    } else if (e.ctrlKey) {
      // Trackpad pinch: 1:1 instant response
      const dy = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      camera.zoomAtScreen(Math.exp(-dy * 0.01), sx, sy, vw, vh);
      renderer.scheduleDraw(true);
      updateCursor();
      if (opts.onCameraChange) opts.onCameraChange();
    } else {
      // Discrete mouse wheel ticks: silky smooth interpolation around cursor
      const dy = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      camera.smoothZoomAtScreen(Math.exp(-dy * 0.0018), sx, sy, vw, vh, {
        onFrame() {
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
    const { vw, vh } = renderer.size;
    if (k === 'b' && opts.onToggleBrushes) { e.preventDefault(); opts.onToggleBrushes(); }
    else if (k === '[' && opts.onStepSize) { e.preventDefault(); opts.onStepSize(-1); }
    else if (k === ']' && opts.onStepSize) { e.preventDefault(); opts.onStepSize(1); }
    else if (k === 'h') { e.preventDefault(); setHandMode(!handMode); }
    else if (k === '0') {
      e.preventDefault();
      camera.home();
      renderer.scheduleDraw(true);
      updateCursor();
      if (opts.onCameraChange) opts.onCameraChange();
    } else if (k === '+' || k === '=') {
      e.preventDefault();
      camera.smoothZoomAtScreen(1.4, vw * 0.5, vh * 0.5, vw, vh, {
        onFrame() {
          renderer.scheduleDraw(true);
          updateCursor();
          if (opts.onCameraChange) opts.onCameraChange();
        },
      });
    } else if (k === '-') {
      e.preventDefault();
      camera.smoothZoomAtScreen(1 / 1.4, vw * 0.5, vh * 0.5, vw, vh, {
        onFrame() {
          renderer.scheduleDraw(true);
          updateCursor();
          if (opts.onCameraChange) opts.onCameraChange();
        },
      });
    }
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
    updateCursor();
    if (opts.onHandChange) opts.onHandChange(handMode);
  }

  canvasEl.addEventListener('pointerdown', onPointerDown);
  canvasEl.addEventListener('pointermove', onPointerMove);
  canvasEl.addEventListener('pointerup', onPointerUp);
  canvasEl.addEventListener('pointercancel', onPointerUp);
  canvasEl.addEventListener('wheel', onWheel, { passive: false });
  canvasEl.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  updateCursor();

  return {
    setReadOnly(val) {
      readOnly = Boolean(val);
      if (readOnly && mode === 'draw') cancelActiveStroke();
      updateCursor();
    },
    setHandMode,
    get handMode() { return handMode; },
    destroy() {
      canvasEl.removeEventListener('pointerdown', onPointerDown);
      canvasEl.removeEventListener('pointermove', onPointerMove);
      canvasEl.removeEventListener('pointerup', onPointerUp);
      canvasEl.removeEventListener('pointercancel', onPointerUp);
      canvasEl.removeEventListener('wheel', onWheel);
      canvasEl.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    },
  };
}
