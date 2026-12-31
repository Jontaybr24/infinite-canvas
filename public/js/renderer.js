// Main stage renderer: coarse background grid, live preview, optimistic strokes, and tile composition.

import { backgroundAt } from '../shared/background.js';
import { drawStrokeToCtx } from '../shared/brushes/index.js';
import { createSmoothBackground } from './bg-smooth.js';
import { loadNsfwFilterPref } from './safe-mode.js';
import {
  createTileStore,
  decodeStrokePoints,
  drawStrokeIntoRect,
} from './tiles.js';

const FADE_MS = 500;
const GLINT_FRAME_MS = 24;
const MOVING_MS = 140;
const SETTLE_MS = 160;

export function createRenderer(canvasEl, camera) {
  const ctx = canvasEl.getContext('2d');
  const optimistic = []; // { localId, stroke, serverId, fadeStart }
  let liveStroke = null;
  let depthOverlayDraw = null;
  let overlayDraw = null;
  let liftedDraw = null;
  let liftedPaper = false;

  let canvasId = null;
  let cast = null; // 3D drawings seen on this face
  let claims = null; // claimed spaces
  let vw = 0;
  let vh = 0;
  let topBar = 64;
  let dpr = 1;

  const smoothBg = createSmoothBackground();
  let nsfwFilterEnabled = loadNsfwFilterPref();

  let rafId = 0;
  let dirty = true;
  let bgDirty = true;
  let settleTimer = 0;
  let overlayTimer = 0;
  let lastCameraMoveAt = 0;
  let onContrast = null;

  const tileStore = createTileStore(() => scheduleDraw());
  tileStore.setNsfwFilterEnabled(nsfwFilterEnabled);
  const sheetOrBlank = (id) => id ?? (cast && cast.blankId());
  let shownSheet = null; // faces nobody drew on all have the id null, but each is a sheet of its own

  function updateBackground(isMoving) {
    const changed = smoothBg.update(camera, vw, vh, dpr, bgDirty, isMoving);
    bgDirty = false;
    if (isMoving) { // the picture made at rest is finer
      clearTimeout(settleTimer);
      settleTimer = setTimeout(scheduleDraw, SETTLE_MS);
    }
    if (changed && onContrast) onContrast();
  }

  function drawFrame() {
    rafId = 0;
    if (!dirty) return;
    dirty = false;
    if (vw <= 0 || vh <= 0) return;

    const now = performance.now();
    if (liftedDraw) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (liftedPaper) { // the paper is the same on every face, so it stays while the volume turns
        updateBackground((now - lastCameraMoveAt) < MOVING_MS);
        smoothBg.draw(ctx, vw, vh, dpr);
        ctx.imageSmoothingEnabled = true;
      }
      if (liftedDraw(ctx, vw, vh, dpr, now)) scheduleDraw();
      return;
    }
    const isMoving = (now - lastCameraMoveAt) < MOVING_MS;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    updateBackground(isMoving);
    smoothBg.draw(ctx, vw, vh, dpr);
    ctx.imageSmoothingEnabled = true;
    if (claims) claims.paintBackgrounds(ctx, camera, vw, vh);
    if (cast) cast.look(camera, vw, vh);

    let keepAnimating = tileStore.drawVisible(ctx, camera, vw, vh, dpr, now, isMoving);

    // Optimistic strokes (camera-relative)
    const originX = camera.x - (vw * 0.5) / camera.zoom;
    const originY = camera.y - (vh * 0.5) / camera.zoom;

    for (let i = 0; i < optimistic.length; i++) { // oldest first, so newer marks lie on top
      const item = optimistic[i];
      let alphaMul = 1;
      if (item.fadeStart != null) {
        const t = (now - item.fadeStart) / FADE_MS;
        if (t >= 1) {
          optimistic.splice(i--, 1);
          continue;
        }
        alphaMul = 1 - t;
        keepAnimating = true;
      }
      ctx.save();
      ctx.globalAlpha = alphaMul;
      drawStrokeIntoRect(ctx, item.stroke, originX, originY, camera.zoom);
      ctx.restore();
    }

    // Live active stroke
    if (liveStroke && liveStroke.pts.length > 0) {
      const local = liveStroke.pts.map((pt) => ({
        x: (pt.x - originX) * camera.zoom,
        y: (pt.y - originY) * camera.zoom,
        p: pt.p,
      }));
      drawStrokeToCtx(
        ctx,
        local,
        {
          color: liveStroke.color,
          opacity: liveStroke.opacity,
          width: liveStroke.width * camera.zoom,
        },
        liveStroke.brush,
        liveStroke.seed,
      );
    }

    if (depthOverlayDraw && depthOverlayDraw(ctx, vw, vh, now) && !keepAnimating && !overlayTimer) {
      // Only the slow glints move: half the frames look the same and leave the device cooler.
      overlayTimer = setTimeout(() => { overlayTimer = 0; scheduleDraw(); }, GLINT_FRAME_MS);
    }
    if (claims) claims.paintOutlines(ctx, camera, vw, vh, topBar);
    if (overlayDraw) overlayDraw(ctx, vw, vh);
    if (keepAnimating) scheduleDraw();
  }

  function scheduleDraw(cameraMoved = false) {
    dirty = true;
    if (cameraMoved) {
      bgDirty = true;
      lastCameraMoveAt = performance.now();
    }
    if (!rafId) rafId = requestAnimationFrame(drawFrame);
  }

  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    vw = window.innerWidth;
    vh = window.innerHeight;
    topBar = document.querySelector('.hud-top')?.getBoundingClientRect().bottom || 64;
    canvasEl.width = Math.max(1, Math.round(vw * dpr));
    canvasEl.height = Math.max(1, Math.round(vh * dpr));
    bgDirty = true;
    scheduleDraw(true);
  }

  function setCanvasId(id, opts) {
    const sheet = sheetOrBlank(id);
    if (canvasId === id && shownSheet === sheet && !(opts && opts.clearCache)) return;
    shownSheet = sheet;
    canvasId = id;
    if (cast) cast.look(camera, vw, vh);
    tileStore.setCanvasId(sheet, opts);
    optimistic.length = 0;
    liveStroke = null;
    scheduleDraw(true);
  }

  function attachCreatedSheetId(id) {
    if (canvasId === id) return;
    canvasId = id;
    shownSheet = id;
    tileStore.setCanvasId(id);
    scheduleDraw();
  }

  function setNsfwFilterEnabled(enabled) {
    const next = Boolean(enabled);
    if (next === nsfwFilterEnabled) return;
    nsfwFilterEnabled = next;
    tileStore.setNsfwFilterEnabled(next);
    scheduleDraw();
  }

  function onStroke(stroke, bbox) {
    // Drop matching optimistic stroke if server copy arrived
    for (let i = optimistic.length - 1; i >= 0; i--) {
      if (optimistic[i].serverId === stroke.id) optimistic.splice(i, 1);
    }
    if (tileStore.applyStroke(stroke, bbox)) scheduleDraw();
  }

  function onRemove(ids, bboxes) {
    if (tileStore.applyRemove(ids, bboxes)) scheduleDraw();
  }

  function onRestore(strokes, bboxes) {
    if (tileStore.applyRestore(strokes, bboxes)) scheduleDraw();
  }

  function onFlags(updates, bboxes) {
    if (tileStore.applyFlags(updates, bboxes)) scheduleDraw();
  }

  function onOtherSheet(sheetId, bboxes) {
    tileStore.noteOtherSheet(sheetId, bboxes);
  }

  function addOptimistic(localId, stroke) {
    decodeStrokePoints(stroke);
    optimistic.push({ localId, stroke, serverId: null, fadeStart: null });
    scheduleDraw();
  }

  function confirmOptimistic(localId, serverStroke) {
    const idx = optimistic.findIndex((o) => o.localId === localId);
    if (idx >= 0) {
      optimistic[idx].serverId = serverStroke.id;
    }
    onStroke(serverStroke, null);
    const after = optimistic.findIndex((o) => o.localId === localId);
    if (after >= 0) optimistic.splice(after, 1);
    scheduleDraw();
  }

  function rejectOptimistic(localId) {
    const item = optimistic.find((o) => o.localId === localId);
    if (item) {
      item.fadeStart = performance.now();
      scheduleDraw();
    }
  }

  function dropOptimistic(localId) {
    const idx = optimistic.findIndex((o) => o.localId === localId);
    if (idx >= 0) optimistic.splice(idx, 1);
    scheduleDraw();
  }

  // Everything drawn that is on the screen right now, without the paper
  // `at`: a camera that looks somewhere else, `c`: a canvas to use again. `ready` when nothing is missing any more.
  function takeInk(at = camera, c = document.createElement('canvas'), moving = false) {
    c.width = canvasEl.width;
    c.height = canvasEl.height;
    const to = c.getContext('2d');
    to.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (cast && at !== camera) cast.look(at, vw, vh);
    tileStore.drawVisible(to, at, vw, vh, dpr, performance.now(), moving);
    for (const { stroke } of optimistic) drawStrokeIntoRect(to, stroke, at.x - vw / 2 / at.zoom, at.y - vh / 2 / at.zoom, at.zoom);
    return { canvas: c, ready: isSettled() };
  }
  const isSettled = () => shownSheet == null || (tileStore.isSettled() && (!cast || cast.isSettled));

  function sampleLuminance(sx, sy) {
    const w = camera.screenToWorld(sx, sy, vw, vh);
    const [r, g, b] = (claims && !liftedDraw && claims.colorAt(w.x, w.y)) || backgroundAt(w.x, w.y, camera.zoom);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  function getLoadedStrokes() {
    return tileStore.getLoadedStrokes();
  }

  function getVisibleEchoes() {
    return tileStore.getVisibleEchoes(camera, vw, vh);
  }

  function prefetchView(x, y, z) {
    tileStore.prefetchView(x, y, z, vw, vh, dpr);
  }

  function onReconnect() {
    tileStore.markStale();
    scheduleDraw();
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        tileStore.trimMemory();
      } else {
        scheduleDraw();
      }
    });
  }

  resize();

  return {
    resize,
    setCanvasId,
    attachCreatedSheetId,
    scheduleDraw,
    prefetchView,
    onReconnect,
    onStroke,
    onRemove,
    onRestore,
    onFlags,
    onOtherSheet,
    setLiveStroke(s) { liveStroke = s; scheduleDraw(); },
    addOptimistic,
    confirmOptimistic,
    rejectOptimistic,
    dropOptimistic,
    sampleLuminance,
    getLoadedStrokes,
    getVisibleEchoes,
    getMemoryStats: () => tileStore.getMemoryStats(),
    setContrastHandler(fn) { onContrast = fn; },
    setDepthOverlay(fn) { depthOverlayDraw = fn; scheduleDraw(); },
    setOverlayDraw(fn) { overlayDraw = fn; scheduleDraw(); },
    setClaims(c) { claims = c; scheduleDraw(); },
    // Made with the space view, after the page is already in use
    setCast(make) {
      cast = make(tileStore, scheduleDraw);
      tileStore.setExtra(cast.strokesFor);
      if (canvasId == null) { shownSheet = sheetOrBlank(null); tileStore.setCanvasId(shownSheet); }
      scheduleDraw();
      return cast;
    },
    // Something else takes the screen, on the paper of the canvas or on nothing
    setLiftedRenderer(fn, paper = false) { liftedDraw = fn || null; liftedPaper = Boolean(fn && paper); bgDirty = true; scheduleDraw(); },
    takeInk,
    isSettled, // everything the flat canvas shows has been painted
    getStrokesInSight: () => tileStore.getStrokesInSight(),
    setNsfwFilterEnabled,
    isNsfwFilterEnabled: () => nsfwFilterEnabled,
    setMaxTime(tsMs) { tileStore.setMaxTime(tsMs); scheduleDraw(); },
    getMaxTime: () => tileStore.getMaxTime(),
    get canvasEl() { return canvasEl; },
    get dpr() { return dpr; },
    get size() { return { vw, vh }; },
  };
}
