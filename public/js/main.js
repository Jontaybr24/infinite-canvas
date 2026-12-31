// Main live canvas wiring: camera, renderer, input, toolbar, SSE.

import { createCamera, parseCoordsFromSearch } from './camera.js';
import { createRenderer } from './renderer.js';
import { createInput } from './input.js';
import { createToolbar } from './toolbar.js';
import { createNotices } from './notices.js';
import { createCoordsHud } from './coords-hud.js';
import { createDepthHud } from './depth-echoes.js';
import { bindNsfwToggle } from './safe-mode.js';
import { initHudLayout } from './hud-layout.js';
import { brushCursorDiameter, createBrushCursor } from './brush-cursor.js';
import { createSolidState, parseSolidFromSearch } from './solid-state.js';
import { connectEvents, deleteStroke, fetchState, postStroke } from './net.js';
import { createStrokeOutbox } from './stroke-outbox.js';

let findEraserHitsFn = null;
let eraserModPromise = null;
function ensureEraserMod() {
  if (!eraserModPromise) {
    eraserModPromise = import('./eraser.js').then((m) => { findEraserHitsFn = m.findEraserHits; return m; });
  }
  return eraserModPromise;
}

let eyedropperMod = null;
let pickerLoupe = null;
let eyedropperPromise = null;
function ensureEyedropperMod() {
  if (!eyedropperPromise) {
    eyedropperPromise = import('./eyedropper.js').then((m) => {
      eyedropperMod = m;
      pickerLoupe = m.createEyedropperLoupe();
      return m;
    });
  }
  return eyedropperPromise;
}

// What the 3D brush borrows from the flat view: the toolbar, the tool modes and the way marks are sent.
const spaceHost = {
  getToolState: () => toolbar.getState(),
  tool: () => (input.handMode ? 'hand' : input.eraserMode ? 'erase' : input.pickerMode ? 'pick' : 'draw'),
  zAxis: () => input.zAxisMode,
  canDraw: () => Boolean(currentCanvas && currentCanvas.state === 'open'),
  onStroke: (payload) => handleStrokeComplete(payload),
  erase(id) { if (ownStrokeIds.has(id)) eraseOwnStrokeById(id); },
  hover(sx, sy) {
    const s = toolbar.getState();
    if (sx == null || spaceHost.tool() !== 'draw') brushCursor.hide();
    else brushCursor.show(sx, sy, s.size, s.color, s.brush);
  },
  pick(phase, sx, sy, isTouch) {
    if (phase === 'preview') pickPreview(sx, sy, isTouch);
    else if (phase === 'commit') pickCommit(sx, sy);
    else pickCancel();
  },
  // Shortcuts of the flat view that also help here
  key(k) {
    if (k === 'h') input.setHandMode(!input.handMode);
    else if (k === 'e') input.setEraserMode(!input.eraserMode);
    else if (k === 'i') input.setPickerMode(!input.pickerMode);
    else if (k === 'z') input.cycleZAxisMode();
    else if (k === '[' || k === ']') toolbar.stepSize(k === '[' ? -1 : 1);
    else return false;
    return true;
  },
  onMode(on) {
    toolbar.setInSpace(on);
    if (!on) { input.setHandMode(false); input.setEraserMode(false); input.setPickerMode(false); input.setZAxisMode('off'); }
    input.refreshCursor();
    if (on && !spaceHintShown) {
      spaceHintShown = true;
      showToast(matchMedia('(pointer: coarse)').matches
        ? 'Paint in the air with one finger. Turn with two.'
        : 'Paint in the air. Right-drag turns the view, scrolling while painting pushes the line deeper.', 6000);
    }
  },
  toast: (msg) => showToast(msg, 2600),
};
let spaceHintShown = false;

let solidCtrlPromise = null;
function ensureSolidController() {
  if (solidCtrl) return Promise.resolve(solidCtrl);
  if (!solidCtrlPromise) {
    solidCtrlPromise = import('./solid-controller.js').then(({ createSolidController }) => {
      solidCtrl = createSolidController({
        stageEl,
        camera,
        renderer,
        solidState,
        onBeforeLift() {
          if (input) input.finishBeforeLift();
          brushCursor.hide();
        },
        onLiftedChange(isLifted) {
          toolbar.setLifted(isLifted);
          if (isLifted) brushCursor.hide();
          if (input && input.refreshCursor) input.refreshCursor();
          if (coordsHud) coordsHud.sync();
        },
        onLandFace(_faceIdx, announce) {
          syncActiveSheet(announce);
        },
        spaceHost,
      });
      solidCtrl.setNsfwFilterEnabled(nsfwCtl.isEnabled());
      if (currentCanvas) solidCtrl.syncRootCanvas();
      updateAdaptiveContrast();
      return solidCtrl;
    });
  }
  return solidCtrlPromise;
}

const stageEl = document.getElementById('stage');
const toolbarWrap = document.getElementById('toolbar-wrap');
const noticesWrap = document.getElementById('notices-wrap');
const coordsWrap = document.getElementById('coords-wrap');
const emptyEl = document.getElementById('empty-state');
const zoomHintEl = document.getElementById('zoom-hint');
const topNav = document.querySelector('.top-nav');
const galleryLink = document.getElementById('gallery-link');
const whatsNewLink = document.getElementById('whats-new-link');
const nsfwToggle = document.getElementById('nsfw-toggle');

const camera = createCamera();
const initialSolid = parseSolidFromSearch(window.location.search);
const solidState = createSolidState(initialSolid);
const initialCoords = parseCoordsFromSearch(window.location.search);
if (initialCoords) camera.setView(initialCoords.x, initialCoords.y, initialCoords.z);
const renderer = createRenderer(stageEl, camera);

initHudLayout();
let nsfwCtl = null;
let visitGate = null;
let markGateReady = null;
const gateReady = new Promise((resolve) => { markGateReady = resolve; });
let accountHud = null;
let hiddenNotice = null;
let spotlight = null; // { bbox, sheetId, until }: where "Show Me" points

nsfwCtl = bindNsfwToggle(nsfwToggle, (enabled) => {
  renderer.setNsfwFilterEnabled(enabled);
  if (solidCtrl) solidCtrl.setNsfwFilterEnabled(enabled);
  if (hiddenNotice) hiddenNotice.setSafe(enabled);
}, {
  beforeDisable(allow) {
    if (visitGate) return visitGate.guardSafeModeDisable(allow);
    gateReady.then(() => { if (visitGate.guardSafeModeDisable(allow)) allow(); });
    return false;
  },
});

const UNDO_WINDOW_MS = 10 * 60 * 1000;
let currentCanvas = null;
let eventStream = null;
let localSeq = 1;
const outbox = createStrokeOutbox({ post: postStroke, remove: deleteStroke });
const ownStrokes = []; // { id (null until saved), at, sheetId, face, zGroupId, localId, sending }
const ownStrokeIds = new Set();
const erasingInFlight = new Set();
let eraserCursor = null; // { sx, sy, r } | null
const brushCursor = createBrushCursor();
let lastPickedColor = null;
let lastOwnOnlyToastAt = 0;
let meState = { ink: 1_500_000, inkMax: 1_500_000, refillPerSec: 1_500_000 / 3600, at: Date.now() };

let input = null;
let solidCtrl = null;
const toolbar = createToolbar(toolbarWrap, {
  onToggleHand() {
    if (input) input.setHandMode(!input.handMode);
  },
  onToggleEraser() {
    if (input) input.setEraserMode(!input.eraserMode);
  },
  onTogglePicker() {
    if (input) input.setPickerMode(!input.pickerMode);
  },
  onCycleZAxis() {
    if (input) input.cycleZAxisMode();
  },
  onSelectDrawTool() {
    if (input && input.handMode) input.setHandMode(false);
    if (input && input.eraserMode) input.setEraserMode(false);
    if (input && input.pickerMode) input.setPickerMode(false);
  },
  onUndo() {
    handleUndo();
  },
  onSizeChange() {
    const s = toolbar.getState();
    brushCursor.updateStyle(s.size, s.color, s.brush);
    if (input && input.refreshCursor) input.refreshCursor();
  },
  onSelectSolid(nextSolid) {
    ensureSolidController().then((c) => c.selectSolid(nextSolid, 0));
  },
  onSelectFace(nextFace) {
    ensureSolidController().then((c) => c.snapToFace(nextFace));
  },
  onTurnSolid() {
    ensureSolidController().then((c) => c.toggleLiftOrLand());
  },
  onFreeRoam() {
    ensureSolidController().then((c) => c.toggleFreeRoam());
  },
});

if (initialSolid.solid !== 'flat') ensureSolidController();

toolbar.setSolidState(solidState.solid, solidState.faceIndex);

function syncActiveSheet(announce = false) {
  renderer.setCanvasId(solidState.activeSheetId());
  toolbar.setSolidState(solidState.solid, solidState.faceIndex);
  toolbar.syncZoom(camera.zoom);
  updateZoomHint();
  updateAdaptiveContrast();
  if (coordsHud) {
    coordsHud.sync();
    if (announce) coordsHud.announceFace();
  }
}

const notices = createNotices(noticesWrap, {
  onOpenNew(nextCanvas) {
    camera.home();
    applyCanvas(nextCanvas);
    attachEvents(nextCanvas.id);
    if (coordsHud) coordsHud.sync();
  },
});

const coordsHud = coordsWrap
  ? createCoordsHud(coordsWrap, camera, renderer, {
    getFaceInfo: () => ({
      solid: solidState.solid,
      face: solidState.faceIndex,
      label: solidState.getFaceLabel(),
      shareSolid: solidState.getShareSolid(),
      shareFace: solidCtrl ? solidCtrl.getShareFace() : solidState.getShareFace(),
    }),
    onCameraChange() {
      toolbar.syncZoom(camera.zoom);
      updateZoomHint();
    },
    onCopied: (msg) => showToast(msg, 2400),
  })
  : null;

const depthHud = coordsWrap
  ? createDepthHud(coordsWrap, stageEl, camera, renderer, {
    canClickGlint: () => Boolean(!currentCanvas || currentCanvas.state !== 'open' || (input && input.handMode)),
    onCameraChange() {
      toolbar.syncZoom(camera.zoom);
      updateZoomHint();
      if (coordsHud) coordsHud.sync();
    },
  })
  : null;

function showToast(text, durationMs = 4500) {
  notices.showToast(text, durationMs);
}

function updateMe(me) {
  if (!me) return;
  meState = {
    ink: me.ink,
    inkMax: me.inkMax || 1_500_000,
    refillPerSec: me.refillPerSec || (1_500_000 / 3600),
    at: Date.now(),
  };
  tickInkMeter();
}

function currentInk() {
  const elapsedSec = Math.max(0, (Date.now() - meState.at) / 1000);
  return Math.min(meState.inkMax, meState.ink + elapsedSec * meState.refillPerSec);
}

function tickInkMeter() {
  toolbar.setInkRatio(currentInk() / meState.inkMax);
  pruneOwnStrokes();
}

function pruneOwnStrokes() {
  const cutoff = Date.now() - UNDO_WINDOW_MS;
  while (ownStrokes.length > 0 && ownStrokes[0].at < cutoff) {
    const expired = ownStrokes.shift();
    ownStrokeIds.delete(expired.id);
  }
  const canUndo = Boolean(currentCanvas && currentCanvas.state === 'open' && ownStrokes.length > 0);
  toolbar.setUndoEnabled(canUndo);
}

function formatRefusal(res) {
  const data = res.data || {};
  if (res.status === 409) return 'This canvas is complete.';
  if (data.reason === 'ink') {
    const mins = Math.max(1, Math.ceil((data.retryAfter || 60) / 60));
    return `Out of ink. More in ${mins} min.`;
  }
  if (data.reason === 'rate') return 'Slow down a moment.';
  if (data.reason === 'day_strokes' || data.reason === 'day_bytes') {
    return 'Daily limit reached. More tomorrow.';
  }
  return data.error || 'Could not save mark.';
}

setInterval(tickInkMeter, 1000);

function updateZoomHint() {
  if (!currentCanvas || currentCanvas.state !== 'open') {
    zoomHintEl.classList.add('hidden');
    return;
  }
  const hint = camera.zoomDrawHint();
  if (hint) {
    zoomHintEl.textContent = hint;
    zoomHintEl.classList.remove('hidden');
  } else {
    zoomHintEl.classList.add('hidden');
  }
}

function updateAdaptiveContrast() {
  const { vw, vh } = renderer.size;
  const bottomLum = renderer.sampleLuminance(vw * 0.5, Math.max(0, vh - 40));
  const topLeftLum = renderer.sampleLuminance(90, 30);
  const topMidLum = renderer.sampleLuminance(vw * 0.5, 32);
  const topRightLum = renderer.sampleLuminance(Math.max(0, vw - 50), 30);
  const darkBottom = bottomLum < 0.45;
  const darkTopLeft = topLeftLum < 0.45;
  const darkTop = topMidLum < 0.45;
  const darkTopRight = topRightLum < 0.45;
  toolbar.updateContrast(darkBottom);
  zoomHintEl.classList.toggle('on-dark', darkBottom);
  notices.updateContrast(darkTop);
  if (hiddenNotice) hiddenNotice.updateContrast(darkTop);
  if (coordsHud) coordsHud.updateContrast(darkTopLeft);
  if (depthHud) depthHud.updateContrast(darkTopLeft);
  if (galleryLink) galleryLink.classList.toggle('on-dark', darkTopRight);
  if (whatsNewLink) whatsNewLink.classList.toggle('on-dark', darkTopRight);
  if (nsfwToggle) nsfwToggle.classList.toggle('on-dark', darkTopRight);
  if (accountHud) accountHud.updateContrast(darkTopRight);
  if (solidCtrl) solidCtrl.updateContrast(darkBottom);
}

renderer.setContrastHandler(updateAdaptiveContrast);

function applyCanvas(canvas) {
  const switched = !currentCanvas || !canvas || currentCanvas.id !== canvas.id;
  currentCanvas = canvas;
  solidState.setRootCanvas(canvas);
  if (solidCtrl) solidCtrl.syncRootCanvas();
  if (switched) {
    ownStrokes.length = 0;
    ownStrokeIds.clear();
    erasingInFlight.clear();
  }
  const isOpen = Boolean(canvas && canvas.state === 'open');
  emptyEl.classList.toggle('hidden', Boolean(canvas));
  toolbar.setVisible(isOpen);
  if (input) input.setReadOnly(!isOpen);
  renderer.setCanvasId(solidState.activeSheetId(), { clearCache: switched });
  toolbar.setSolidState(solidState.solid, solidState.faceIndex);
  notices.setCanvas(canvas);
  pruneOwnStrokes();
  updateZoomHint();
  updateAdaptiveContrast();
  if (coordsHud) coordsHud.sync();
}

async function handleStrokeComplete(payload) {
  if (!currentCanvas || currentCanvas.state !== 'open') return;
  const rootId = currentCanvas.id;
  const inSpace = Boolean(payload.view); // painted in the air by the 3D brush
  const face = inSpace ? payload.face : solidState.activeFaceKey();
  const marks = inSpace ? solidCtrl.spaceMarks : renderer;
  const { zGroupId, ...wirePayload } = payload;
  const body = face ? { ...wirePayload, face } : wirePayload;
  const localId = `local-${localSeq++}`;
  marks.addOptimistic(localId, { id: -localSeq, ...wirePayload });
  if (hiddenNotice) hiddenNotice.postpone();

  const own = { id: null, at: Date.now(), sheetId: null, face, zGroupId: zGroupId || 0, localId, marks };
  own.sending = outbox.submit(rootId, body);
  ownStrokes.push(own);
  if (ownStrokes.length > 100) ownStrokeIds.delete(ownStrokes.shift().id);
  pruneOwnStrokes();

  const { status, res } = await own.sending.done;
  own.sending = null;
  if (res && res.data && res.data.me) updateMe(res.data.me);
  if (status === 'cancelled') return;
  if (status === 'saved') {
    const sheetId = res.data.canvasId || rootId;
    if (face && sheetId) {
      solidState.registerSheet(face, sheetId);
      if (solidState.activeFaceKey() === face) {
        renderer.attachCreatedSheetId(sheetId);
      }
    }
    if (inSpace) {
      marks.confirmOptimistic(localId, res.data.stroke);
      if (res.data.flagUpdates) solidCtrl.onLiveEvent('flags', sheetId, { updates: res.data.flagUpdates });
    } else if (solidState.isForActiveSheet(sheetId)) {
      renderer.confirmOptimistic(localId, res.data.stroke);
      if (Array.isArray(res.data.flagUpdates) && res.data.flagUpdates.length > 0) {
        renderer.onFlags(res.data.flagUpdates, null);
      }
    }
    own.id = res.data.stroke.id;
    own.at = Date.now();
    own.sheetId = sheetId;
    if (ownStrokes.includes(own)) ownStrokeIds.add(own.id);
  } else {
    const idx = ownStrokes.indexOf(own);
    if (idx >= 0) ownStrokes.splice(idx, 1);
    pruneOwnStrokes();
    marks.rejectOptimistic(localId);
    showToast(res ? formatRefusal(res) : 'No connection. That mark could not be saved.');
    if (res && res.status === 409 && currentCanvas && currentCanvas.id === rootId) {
      toolbar.syncZoom(camera.zoom);
      loadInitialState();
    }
  }
}

async function handleUndo() {
  if (!currentCanvas || currentCanvas.state !== 'open') return;
  pruneOwnStrokes();
  const first = ownStrokes.pop();
  if (!first) return;
  const batch = [first];
  ownStrokeIds.delete(first.id);
  if (first.zGroupId) {
    while (ownStrokes.length > 0 && ownStrokes[ownStrokes.length - 1].zGroupId === first.zGroupId) {
      const next = ownStrokes.pop();
      ownStrokeIds.delete(next.id);
      batch.push(next);
    }
  }
  pruneOwnStrokes();
  // The marks vanish at once; the server is told in the background.
  let failure = null;
  await Promise.all(batch.map(async (entry) => {
    if (entry.sending) {
      outbox.cancel(entry.sending);
      entry.marks.dropOptimistic(entry.localId);
      return;
    }
    if (solidState.isForActiveSheet(entry.sheetId)) renderer.onRemove([entry.id], null);
    else renderer.onOtherSheet(entry.sheetId, null);
    if (solidCtrl && entry.sheetId) solidCtrl.onLiveEvent('remove', entry.sheetId, { ids: [entry.id], bboxes: null });
    const res = await deleteStroke(entry.id).catch(() => null);
    if (res && res.ok) {
      if (res.data && res.data.me) updateMe(res.data.me);
    } else {
      failure = (res && res.data && res.data.error) || 'No connection. Undo did not go through.';
    }
  }));
  if (hiddenNotice && hiddenNotice.isShown()) hiddenNotice.refreshSoon(300);
  if (failure) {
    showToast(failure);
    renderer.onReconnect(); // load the true picture again
    if (solidCtrl) solidCtrl.onReconnect();
  } else if (!solidCtrl?.isFreeRoam && batch.some((entry) => entry.face !== solidState.activeFaceKey())) {
    showToast(first.marks === renderer ? 'Undone on another face' : 'Undone in free roam', 2600);
  }
}

renderer.setOverlayDraw((ctx, vw, vh) => {
  if (spotlight) drawSpotlight(ctx, vw, vh);
  if (!eraserCursor) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(eraserCursor.sx, eraserCursor.sy, eraserCursor.r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(244, 63, 94, 0.14)';
  ctx.fill();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = 'rgba(244, 63, 94, 0.85)';
  ctx.setLineDash([4, 3]);
  ctx.stroke();
  ctx.restore();
});

// A dashed frame around a spot, for a few seconds.
function drawSpotlight(ctx, vw, vh) {
  if (Date.now() > spotlight.until || !solidState.isForActiveSheet(spotlight.sheetId)) { spotlight = null; return; }
  const b = spotlight.bbox;
  const p0 = camera.worldToScreen(b.minx, b.miny, vw, vh);
  const p1 = camera.worldToScreen(b.maxx, b.maxy, vw, vh);
  ctx.save();
  ctx.setLineDash([8, 6]);
  for (const [color, width] of [['rgba(255, 255, 255, 0.9)', 5], ['#0284c7', 2]]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.roundRect(p0.x - 14, p0.y - 14, p1.x - p0.x + 28, p1.y - p0.y + 28, 14);
    ctx.stroke();
  }
  ctx.restore();
}

async function jumpToSpot({ solid, face, x, y, z }) {
  const targetSolid = solid || 'flat';
  const targetFace = targetSolid === 'flat' ? 0 : (face || 0);
  if (solidState.solid !== targetSolid || solidState.faceIndex !== targetFace || (solidCtrl && solidCtrl.isLifted)) {
    const c = await ensureSolidController();
    await c.selectSolid(targetSolid, targetFace);
  }
  camera.setView(x, y, z);
  solidState.saveCamera(camera);
  renderer.scheduleDraw(true);
  toolbar.syncZoom(camera.zoom);
  updateZoomHint();
  if (coordsHud) coordsHud.sync();
}

async function showOwnDrawing(d) {
  if (d.view) { (await ensureSolidController()).lookAt(d); return; }
  await jumpToSpot(d);
  spotlight = { bbox: d.bbox, sheetId: d.canvasId, until: Date.now() + 5000 };
  renderer.scheduleDraw();
  setTimeout(() => renderer.scheduleDraw(), 5100);
}

async function eraseOwnStrokeById(id) {
  if (erasingInFlight.has(id)) return;
  erasingInFlight.add(id);
  const res = await deleteStroke(id);
  erasingInFlight.delete(id);
  if (res.ok) {
    ownStrokeIds.delete(id);
    const idx = ownStrokes.findIndex((o) => o.id === id);
    if (idx >= 0) ownStrokes.splice(idx, 1);
    pruneOwnStrokes();
    if (res.data && res.data.canvasId && solidCtrl) solidCtrl.onLiveEvent('remove', res.data.canvasId, { ids: [id], bboxes: null });
    renderer.onRemove([id], null);
    if (res.data && res.data.me) updateMe(res.data.me);
  } else if (res.status === 403 || res.status === 404) {
    ownStrokeIds.delete(id);
    const idx = ownStrokes.findIndex((o) => o.id === id);
    if (idx >= 0) ownStrokes.splice(idx, 1);
    pruneOwnStrokes();
    if (res.data && res.data.error) showToast(res.data.error, 2600);
  }
}

function handleEraseMove(wx, wy, sx, sy, isTouch, isStart) {
  const radiusPx = isTouch ? 24 : 16;
  eraserCursor = { sx, sy, r: radiusPx };
  renderer.scheduleDraw();
  if (!currentCanvas || currentCanvas.state !== 'open') return;
  pruneOwnStrokes();
  if (!findEraserHitsFn) {
    ensureEraserMod();
    return;
  }
  const strokes = renderer.getLoadedStrokes();
  const ownHits = findEraserHitsFn(
    strokes,
    wx,
    wy,
    camera.zoom,
    radiusPx,
    (s) => ownStrokeIds.has(s.id) && !erasingInFlight.has(s.id),
  );
  if (ownHits.length > 0) {
    for (const h of ownHits) eraseOwnStrokeById(h.id);
    return;
  }
  if (isStart) {
    const anyHits = findEraserHitsFn(strokes, wx, wy, camera.zoom, radiusPx);
    const now = Date.now();
    if (anyHits.length > 0 && now - lastOwnOnlyToastAt > 3000) {
      lastOwnOnlyToastAt = now;
      showToast('You can only erase your own recent marks.', 2600);
    }
  }
}

function pickPreview(sx, sy, isTouch) {
  if (!eyedropperMod) { ensureEyedropperMod(); return; }
  const color = eyedropperMod.sampleCanvasColor(stageEl, sx, sy) || toolbar.getState().color;
  lastPickedColor = color;
  if (pickerLoupe) pickerLoupe.show(sx, sy, color, isTouch);
}

function pickCancel() {
  lastPickedColor = null;
  if (pickerLoupe) pickerLoupe.hide();
}

function pickCommit(sx, sy) {
  const color = (eyedropperMod && eyedropperMod.sampleCanvasColor(stageEl, sx, sy)) || lastPickedColor;
  pickCancel();
  if (color) toolbar.setColor(color);
  if (input) input.setPickerMode(false);
}

input = createInput(stageEl, camera, renderer, {
  readOnly: true,
  isLifted: () => Boolean(solidCtrl && solidCtrl.isLifted),
  liftedCursor() {
    if (!solidCtrl || !solidCtrl.isPainting3D) return 'grab';
    const tool = spaceHost.tool();
    if (tool !== 'draw') return tool === 'hand' ? 'grab' : tool === 'erase' ? 'cell' : 'crosshair';
    const s = toolbar.getState();
    return brushCursorDiameter(s.size, s.brush) < 24 ? 'none' : 'crosshair';
  },
  canDraw: () => Boolean(currentCanvas && currentCanvas.state === 'open'),
  getToolState: () => toolbar.getState(),
  onStrokeComplete: handleStrokeComplete,
  onUndo: handleUndo,
  onToggleBrushes: () => toolbar.toggleBrushes(),
  onToggleTurn: () => {
    if (solidState.solid === 'flat') toolbar.toggleShapePicker();
    else ensureSolidController().then((c) => c.toggleLiftOrLand());
  },
  onToggleFreeRoam: () => {
    ensureSolidController().then((c) => c.toggleFreeRoam());
  },
  onStepSize: (dir) => {
    toolbar.stepSize(dir);
  },
  onToggleSizeLock: () => {
    toolbar.toggleSizeLock(camera.zoom);
  },
  onDrawHover(sx, sy) {
    if (sx == null) {
      brushCursor.hide();
    } else {
      const s = toolbar.getState();
      brushCursor.show(sx, sy, s.size, s.color, s.brush);
    }
  },
  onHandChange: (active) => toolbar.setHandActive(active),
  onZAxisChange: (mode) => toolbar.setZAxisMode(mode),
  onEraserChange: (active) => {
    if (active) ensureEraserMod();
    toolbar.setEraserActive(active);
    if (!active && eraserCursor) {
      eraserCursor = null;
      renderer.scheduleDraw();
    }
  },
  onPickerChange: (active) => {
    if (active) ensureEyedropperMod();
    toolbar.setPickerActive(active);
    if (!active) {
      lastPickedColor = null;
      if (pickerLoupe) pickerLoupe.hide();
    }
  },
  onPickPreview: pickPreview,
  onPickCommit: pickCommit,
  onPickCancel: pickCancel,
  onEraseHover(sx, sy, isTouch) {
    eraserCursor = sx == null ? null : { sx, sy, r: isTouch ? 24 : 16 };
    renderer.scheduleDraw();
  },
  onEraseMove: handleEraseMove,
  onEraseEnd() {
    if (eraserCursor && (!input || !input.eraserMode)) {
      eraserCursor = null;
      renderer.scheduleDraw();
    }
  },
  onCameraChange() {
    toolbar.syncZoom(camera.zoom);
    const s = toolbar.getState();
    brushCursor.updateStyle(s.size, s.color, s.brush);
    if (input && input.refreshCursor) input.refreshCursor();
    updateZoomHint();
    if (!camera.canDraw()) brushCursor.hide();
    if (coordsHud) coordsHud.sync();
  },
});

function attachEvents(canvasId) {
  if (eventStream) eventStream.close();
  eventStream = connectEvents(canvasId, {
    onReconnect() {
      renderer.onReconnect();
      if (solidCtrl) solidCtrl.onReconnect();
      refreshCanvas();
    },
    sheet(data) {
      if (!data || !data.face || !Number.isInteger(data.id)) return;
      solidState.registerSheet(data.face, data.id);
      if (solidState.activeFaceKey() === data.face) {
        renderer.attachCreatedSheetId(data.id);
      }
      if (solidCtrl) solidCtrl.syncRootCanvas();
    },
    stroke(data) {
      if (data && data.stroke && solidState.isForActiveSheet(data.canvasId)) {
        renderer.onStroke(data.stroke, data.bbox);
      } else if (data && data.canvasId) {
        renderer.onOtherSheet(data.canvasId, [data.bbox]);
      }
      if (solidCtrl && data && data.stroke && data.canvasId) solidCtrl.onLiveEvent('stroke', data.canvasId, data);
      if (data) notices.updateProgress(data);
    },
    remove(data) {
      if (data && Array.isArray(data.ids) && solidState.isForActiveSheet(data.canvasId)) {
        renderer.onRemove(data.ids, data.bboxes);
      } else if (data && data.canvasId) {
        renderer.onOtherSheet(data.canvasId, data.bboxes);
      }
      if (solidCtrl && data && Array.isArray(data.ids) && data.canvasId) solidCtrl.onLiveEvent('remove', data.canvasId, data);
      if (data) notices.updateProgress(data);
    },
    restore(data) {
      if (data && Array.isArray(data.strokes) && solidState.isForActiveSheet(data.canvasId)) {
        renderer.onRestore(data.strokes, data.bboxes);
      } else if (data && data.canvasId) {
        renderer.onOtherSheet(data.canvasId, data.bboxes);
      }
      if (solidCtrl && data && Array.isArray(data.strokes) && data.canvasId) solidCtrl.onLiveEvent('restore', data.canvasId, data);
      if (data) notices.updateProgress(data);
    },
    flags(data) {
      if (data && Array.isArray(data.updates) && solidState.isForActiveSheet(data.canvasId)) {
        renderer.onFlags(data.updates, data.bboxes);
      } else if (data && data.canvasId) {
        renderer.onOtherSheet(data.canvasId, data.bboxes);
      }
      if (solidCtrl && data && Array.isArray(data.updates) && data.canvasId) solidCtrl.onLiveEvent('flags', data.canvasId, data);
    },
    'my-flags': () => { if (hiddenNotice) hiddenNotice.refreshSoon(); },
    status(data) {
      if (data && data.canvas && currentCanvas && data.canvas.id === currentCanvas.id) {
        currentCanvas = data.canvas;
        notices.setCanvas(data.canvas);
      }
    },
    closed(data) {
      if (data && data.canvas && currentCanvas && data.canvas.id === currentCanvas.id) {
        applyCanvas(data.canvas);
      }
    },
    started(data) {
      if (!data || !data.canvas) return;
      if (!currentCanvas) {
        applyCanvas(data.canvas);
        attachEvents(data.canvas.id);
      } else if (data.canvas.id !== currentCanvas.id) {
        notices.showNewStarted(data.canvas);
      }
    },
  });
}

// The canvas may have closed or gained faces while the connection was down.
async function refreshCanvas() {
  const res = await fetchState().catch(() => null);
  const canvas = res && res.ok && res.data ? res.data.canvas : null;
  if (!canvas || !currentCanvas) return;
  if (canvas.id === currentCanvas.id) applyCanvas(canvas);
  else notices.showNewStarted(canvas);
}

async function loadInitialState() {
  const res = await fetchState();
  if (!res.ok || !res.data) return;
  if (res.data.me) updateMe(res.data.me);
  applyCanvas(res.data.canvas);
  attachEvents(res.data.canvas ? res.data.canvas.id : null);
  openLinkedSpace();
}

// A link to a drawing in the air (?v=…) opens free roam where its artist stood.
let linkOpened = false;
async function openLinkedSpace() {
  if (linkOpened || !currentCanvas || !initialCoords || !window.location.search.includes('v=')) return;
  linkOpened = true;
  const { viewFromQuery } = await import('../shared/space-math.js');
  const view = viewFromQuery(window.location.search);
  if (view) (await ensureSolidController()).lookAt({ solid: solidState.solid, view, ...initialCoords });
}

window.addEventListener('resize', () => {
  renderer.resize();
  updateAdaptiveContrast();
});

toolbar.syncZoom(camera.zoom);
loadInitialState();

// Defer non-critical shell modules (age prompt, posts, corner account HUD, PWA) so first paint is instant
Promise.all([import('./visit-gate.js'), import('./account-hud.js'), import('./pwa.js'), import('./hidden-notice.js')]).then(
  ([{ createVisitGate }, { createAccountHud }, { initPwa }, { createHiddenNotice }]) => {
    visitGate = createVisitGate({
      whatsNewLinkEl: whatsNewLink,
      showVisitPosts: true,
      onToast: (msg, dur) => showToast(msg, dur),
      onAgeChoice(choice) {
        if (choice !== 'over18' && nsfwCtl) nsfwCtl.setEnabled(true, true);
      },
    });
    markGateReady();
    initPwa();
    accountHud = createAccountHud(topNav, {
      onToast: (msg, dur) => showToast(msg, dur),
      getCurrentSpot() {
        if (!currentCanvas) return null;
        const c = camera.getCoords();
        return {
          canvasId: currentCanvas.id,
          solid: solidState.solid,
          face: solidCtrl ? solidCtrl.getShareFace() : solidState.faceIndex,
          x: c.x,
          y: c.y,
          z: c.z,
        };
      },
      onJumpBookmark: jumpToSpot,
    });
    hiddenNotice = createHiddenNotice(noticesWrap, {
      getCanvasId: () => (currentCanvas ? currentCanvas.id : 0),
      isSafeOn: () => nsfwCtl.isEnabled(),
      onShow: showOwnDrawing,
      onToast: showToast,
    });
    hiddenNotice.refreshSoon(800);
    updateAdaptiveContrast();
    visitGate.start();
  },
).catch(() => {});
