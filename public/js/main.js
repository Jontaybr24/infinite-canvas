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
import { createNavBar } from './nav-bar.js';
import { createFaceShapes } from './zoom-shapes.js';
import { createSolidState, formatFaceLabel, parseSolidFromSearch, solidDisplayName } from './solid-state.js';
import { createOwnMarks } from './own-marks.js';
import { connectEvents, deleteStroke, fetchCanvas, fetchOwnMarks, fetchSpaces, fetchState, postStroke } from './net.js';
import { createSpaces } from './spaces.js';
import { shapeName } from './space-shapes.js';
import { createSpaceCrumb } from './space-crumb.js';
import { createSpaceTravel } from './space-travel.js';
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
  canDraw: () => mayDraw(),
  onStroke: (payload, line) => handleStrokeComplete(payload, line),
  erase(id) { if (mayErase(id)) eraseOwnStrokeById(id); else ownMarks.find([id]).then((mine) => mine.forEach(eraseOwnStrokeById)); },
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
    if (solidCtrl) solidCtrl.refreshTools();
    return true;
  },
  onMode(on) {
    if (!on) { input.setHandMode(false); input.setEraserMode(false); input.setPickerMode(false); input.setZAxisMode('off'); }
    input.refreshCursor();
    if (on && !spaceHintShown) {
      spaceHintShown = true;
      showToast(matchMedia('(pointer: coarse)').matches
        ? 'Paint in the air with one finger. Turn the volume with two.'
        : 'Paint freely, or hold Ctrl to swap out X and Shift to swap out Y: the brush then goes along Z. Turn the volume with the small shape in the corner.', 7000);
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
          toolbar.setInSpace(isLifted);
          brushCursor.hide();
          navBar.setVisible(Boolean(currentCanvas) && !isLifted);
          input.refreshCursor();
          updateZoomHint();
          updateAdaptiveContrast();
        },
        onSync: () => coordsHud && coordsHud.sync(),
        onMove() {
          toolbar.syncZoom(camera.zoom);
          if (coordsHud) coordsHud.sync();
        },
        onLandFace(_faceIdx, announce) {
          syncActiveSheet(announce);
        },
        spaces,
        goOut() { if (!spaces.here) return false; travel.leave(); return true; },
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
const whatsNewLink = document.getElementById('whats-new-link');
const nsfwToggle = document.getElementById('nsfw-toggle');

let currentCanvas = null; // the big one, or the inside of a space
const camera = createCamera();
const LAST_SHAPE_KEY = 'ic-last-shape';
const bareVisit = !/[?&](s|x|y|z|v|r|space)=/.test(window.location.search);
// Without a link to a place, a visitor starts on the shape they drew on last, at its origin.
function lastShape() {
  try { return parseSolidFromSearch(`?s=${localStorage.getItem(LAST_SHAPE_KEY) || ''}`); } catch { return { solid: 'flat', face: 0 }; }
}
const initialSolid = bareVisit ? lastShape() : parseSolidFromSearch(window.location.search);
const solidState = createSolidState(initialSolid);
const initialCoords = parseCoordsFromSearch(window.location.search);
if (initialCoords) camera.setView(initialCoords.x, initialCoords.y, initialCoords.z);
const renderer = createRenderer(stageEl, camera);
const spaces = createSpaces({
  solidState,
  fetchSpaces,
  getFilter: () => ({ hideFlagged: renderer.isNsfwFilterEnabled(), maxTimeMs: null }),
  redraw: () => renderer.scheduleDraw(),
  onChange() {
    renderer.scheduleDraw();
    if (currentCanvas) crumb.show(spaces.here, currentCanvas.state === 'open');
    updateAdaptiveContrast();
  },
});
let spacePanel = null;
let drawingsPanel = null;
const travel = createSpaceTravel({
  camera, renderer, spaces, fetchCanvas, open: openCanvas, toast: (msg) => showToast(msg),
  isBusy: () => Boolean(solidCtrl && solidCtrl.isLifted),
  onMove() { toolbar.syncZoom(camera.zoom); if (coordsHud) coordsHud.sync(); },
});
const crumb = createSpaceCrumb({ onOut: () => travel.leave(), onSettings: () => openSpaces() });
renderer.setSpaces(spaces);
// In a space only its owner and the people on the list may draw, unless it is public
const mayDraw = () => Boolean(currentCanvas && currentCanvas.state === 'open' && (!spaces.here || spaces.here.draw));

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
  spaces.filterChanged();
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
let eventStream = null;
let localSeq = 1;
const outbox = createStrokeOutbox({ post: postStroke, remove: deleteStroke });
const ownStrokes = []; // { id (null until saved), at, sheetId, face, dive, localId, sending }; one `dive` is undone in one go
const ownStrokeIds = new Set(); // drawn on this page in the last ten minutes
const ownMarks = createOwnMarks({ fetchOwn: fetchOwnMarks, isSignedIn: () => Boolean(accountHud?.isSignedIn()) });
const mayErase = (id) => ownStrokeIds.has(id) || ownMarks.has(id) || Boolean(spaces.here?.role);
const erasingInFlight = new Set();
const strokesElsewhere = new Map(); // canvas id -> ownStrokes there, for somebody who goes into a space and comes back
let eraserCursor = null; // { sx, sy, r } | null
const brushCursor = createBrushCursor();
let lastPickedColor = null;
let lastOwnOnlyToastAt = 0;
let meState = { ink: 1_500_000, inkMax: 1_500_000, refillPerSec: 1_500_000 / 3600, at: Date.now() };

let input = null;
let solidCtrl = null;
const faceShapes = createFaceShapes({ renderer, camera, solidState });
const navBar = createNavBar({
  onMove: () => input.setHandMode(!input.handMode),
  onZoom: (dir) => input.zoomStep(dir),
  onShapes: () => showAllShapes(),
  onDrawings: () => openDrawings(),
  onGuides: () => faceShapes.toggle(),
  guides: faceShapes.on,
});
const goFree = () => ensureSolidController().then((c) => c.setFree());
// To 0, 0, 0 on the first face. False on that face itself, where a plain glide is enough.
function goOrigin() {
  if (solidState.faceIndex === 0 && !(solidCtrl && solidCtrl.isLifted)) return false;
  ensureSolidController().then((c) => c.goOrigin());
  return true;
}
const showAllShapes = () => ensureSolidController().then((c) => c.showAll());

const toolbar = createToolbar(toolbarWrap, {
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
});

function syncActiveSheet(announce = false) {
  renderer.setCanvasId(solidState.activeSheetId());
  if (!spaces.here) try { localStorage.setItem(LAST_SHAPE_KEY, solidState.solid); } catch { /* private window */ }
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

// The face in front of the visitor, also while they turn a shape
function faceInFront() {
  const place = solidCtrl && solidCtrl.place;
  return place && place.solid ? place : { solid: solidState.solid, face: solidState.faceIndex };
}
// Where the visitor is: a face, a shape they turn, or all shapes at once
function placeLabel() {
  const place = solidCtrl && solidCtrl.place;
  if (place && !place.solid) return 'All Shapes';
  const { solid, face } = faceInFront();
  return formatFaceLabel(solid, face) || solidDisplayName(solid);
}

const coordsHud = coordsWrap
  ? createCoordsHud(coordsWrap, camera, renderer, {
    getFaceInfo() {
      const { solid, face } = faceInFront();
      return { solid, face, label: placeLabel(), space: spaces.here?.home, shareSolid: solid === 'flat' ? null : solid, shareFace: face, open: solidCtrl && solidCtrl.freePlace };
    },
    onCameraChange() {
      toolbar.syncZoom(camera.zoom);
      updateZoomHint();
    },
    onCopied: (msg) => showToast(msg, 2400),
    onOrigin: goOrigin,
    mark: {
      getSpot: hereNow,
      isSignedIn: () => Boolean(accountHud && accountHud.isSignedIn()),
      onSaved: (name) => showToast(`Saved: ${name}. It is in the menu.`, 2400),
    },
  })
  : null;

const depthHud = coordsWrap
  ? createDepthHud(coordsWrap, stageEl, camera, renderer, {
    canClickGlint: () => !(solidCtrl && solidCtrl.isLifted) && Boolean(!currentCanvas || currentCanvas.state !== 'open' || (input && input.handMode)),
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
  const own = spaces.here?.role; // no ink in there, only room
  toolbar.setInkRatio(own ? 1 - Math.min(1, ((spaces.here.used || 0) + (spaces.here.others || 0)) / Math.max(1, spaces.here.room)) : currentInk() / meState.inkMax, Boolean(own));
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
  if (data.reason === 'space_full' || data.reason === 'space' || data.reason === 'private') return data.error;
  if (res.status === 409) return spaces.here ? data.error : 'This canvas is complete.';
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
  if (!currentCanvas || currentCanvas.state !== 'open' || (solidCtrl && solidCtrl.isLifted)) {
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
  const inSpace = Boolean(solidCtrl && solidCtrl.isDark);
  const isDark = (x, y) => inSpace || renderer.sampleLuminance(Math.max(0, x), Math.max(0, y)) < 0.45;
  const darkBottom = isDark(vw * 0.5, vh - 40);
  const darkTopLeft = isDark(90, 30);
  const darkTop = isDark(vw * 0.5, 32);
  const darkTopRight = isDark(vw - 50, 30);
  navBar.updateContrast(isDark(vw - 36, vh * 0.5));
  if (solidCtrl) solidCtrl.updateContrast(isDark(vw - 50, vh - 130));
  toolbar.updateContrast(darkBottom);
  zoomHintEl.classList.toggle('on-dark', darkBottom);
  notices.updateContrast(darkTop);
  if (hiddenNotice) hiddenNotice.updateContrast(darkTop);
  if (coordsHud) coordsHud.updateContrast(darkTopLeft);
  if (depthHud) depthHud.updateContrast(darkTopLeft);
  if (nsfwToggle) nsfwToggle.classList.toggle('on-dark', darkTopRight);
  if (accountHud) accountHud.updateContrast(darkTopRight);
  if (spacePanel) spacePanel.setDark(darkTopRight);
  if (drawingsPanel) drawingsPanel.setDark(darkTopRight);
  crumb.updateContrast(darkTopLeft);
}

renderer.setContrastHandler(updateAdaptiveContrast);

function applyCanvas(canvas) {
  const switched = !currentCanvas || !canvas || currentCanvas.id !== canvas.id;
  if (switched && currentCanvas && ownStrokes.length > 0) {
    strokesElsewhere.set(currentCanvas.id, [...ownStrokes]);
    if (strokesElsewhere.size > 20) strokesElsewhere.delete(strokesElsewhere.keys().next().value);
  }
  currentCanvas = canvas;
  solidState.setRootCanvas(canvas);
  spaces.setRoot(canvas);
  if (solidCtrl) solidCtrl.syncRootCanvas();
  if (switched) {
    ownStrokes.length = 0;
    ownStrokeIds.clear();
    erasingInFlight.clear();
    for (const own of (canvas && strokesElsewhere.get(canvas.id)) || []) { ownStrokes.push(own); if (own.id !== null) ownStrokeIds.add(own.id); }
    if (canvas) strokesElsewhere.delete(canvas.id);
    if (spacePanel) spacePanel.close();
  }
  const isOpen = mayDraw();
  document.body.classList.toggle('inside-space', Boolean(spaces.here));
  navBar.setInside(Boolean(spaces.here));
  emptyEl.classList.toggle('hidden', Boolean(canvas));
  toolbar.setVisible(isOpen);
  navBar.setVisible(Boolean(canvas) && !(solidCtrl && solidCtrl.isLifted));
  navBar.setMoveVisible(isOpen);
  if (input) input.setReadOnly(!isOpen);
  renderer.setCanvasId(solidState.activeSheetId(), { clearCache: switched });
  notices.setCanvas(canvas);
  pruneOwnStrokes();
  updateZoomHint();
  updateAdaptiveContrast();
  if (coordsHud) coordsHud.sync();
}

// Another canvas on the same page: the inside of a space, or what lies around it
function openCanvas(canvas, { solid, face, view }) {
  if (solidCtrl) solidCtrl.dropViews();
  input.finishBeforeLift();
  brushCursor.hide();
  solidState.setSolid(solid, null, face);
  camera.setView(view.x, view.y, view.z);
  applyCanvas(canvas);
  solidState.saveCamera(camera);
  renderer.scheduleDraw(true);
  attachEvents(canvas.id);
  toolbar.syncZoom(camera.zoom);
  if (coordsHud) { coordsHud.sync(); coordsHud.announceFace(); }
}

async function handleStrokeComplete(payload, line = 0) {
  if (!mayDraw()) return;
  const rootId = currentCanvas.id;
  const inSpace = Boolean(payload.view); // painted in the air by the 3D brush
  const face = inSpace ? payload.face : solidState.activeFaceKey();
  const marks = inSpace ? solidCtrl.spaceMarks : renderer;
  const crossed = spaces.crossedBy(payload);
  const body = face ? { ...payload, face } : payload;
  const localId = `local-${localSeq++}`;
  marks.addOptimistic(localId, { id: -localSeq, ...payload });
  if (crossed) { // it fades away again
    marks.rejectOptimistic(localId);
    showToast(`${crossed.name} is here. Tap it to go inside.`, 3200);
    return;
  }
  if (hiddenNotice) hiddenNotice.postpone();

  const own = { id: null, at: Date.now(), sheetId: null, face, dive: payload.dive || line, localId, marks };
  own.sending = outbox.submit(rootId, body);
  ownStrokes.push(own);
  if (ownStrokes.length > 100) ownStrokeIds.delete(ownStrokes.shift().id);
  pruneOwnStrokes();

  const { status, res } = await own.sending.done;
  own.sending = null;
  if (res && res.data && res.data.me) updateMe(res.data.me);
  if (status === 'cancelled') return;
  if (!currentCanvas || currentCanvas.id !== rootId) { // gone into a space or out of one meanwhile
    own.id = status === 'saved' ? res.data.stroke.id : null;
    own.sheetId = status === 'saved' ? res.data.canvasId || rootId : null;
    const list = strokesElsewhere.get(rootId);
    if (status !== 'saved' && list) strokesElsewhere.set(rootId, list.filter((o) => o !== own));
    if (status !== 'saved') showToast('A mark could not be saved.');
    return;
  }
  if (status === 'saved') {
    const sheetId = res.data.canvasId || rootId;
    if (face && sheetId) {
      solidState.registerSheet(face, sheetId);
      if (solidState.activeFaceKey() === face) {
        renderer.attachCreatedSheetId(sheetId);
      }
    }
    if (inSpace) {
      marks.confirmOptimistic(localId, res.data.stroke, sheetId);
      if (res.data.flagUpdates) solidCtrl.onLiveEvent('flags', sheetId, { updates: res.data.flagUpdates });
    } else if (solidState.isForActiveSheet(sheetId)) {
      renderer.confirmOptimistic(localId, res.data.stroke);
      if (Array.isArray(res.data.flagUpdates) && res.data.flagUpdates.length > 0) {
        renderer.onFlags(res.data.flagUpdates, null);
      }
    }
    if (res.data.unlocked) showToast(`You unlocked the ${res.data.unlocked.map(shapeName).join(' and the ')}! Place it from My Spaces.`, 7000);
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
    if (res && res.status === 403 && spaces.here) refreshCanvas(); // no longer on the list
    if (res && res.status === 409 && !['space', 'space_full'].includes(res.data?.reason)) {
      toolbar.syncZoom(camera.zoom);
      if (spaces.here) refreshCanvas(); else loadInitialState();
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
  if (first.dive) {
    while (ownStrokes.length > 0 && ownStrokes[ownStrokes.length - 1].dive === first.dive) {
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
  } else if (!solidCtrl?.isLifted && batch.some((entry) => entry.face !== solidState.activeFaceKey())) {
    showToast(first.marks === renderer ? 'Undone on another face' : 'Undone in the air', 2600);
  }
}

renderer.setOverlayDraw((ctx, vw, vh) => {
  faceShapes.paint(ctx, vw, vh);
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
    await (await ensureSolidController()).openFace(targetSolid, targetFace);
  }
  camera.setView(x, y, z);
  solidState.saveCamera(camera);
  renderer.scheduleDraw(true);
  toolbar.syncZoom(camera.zoom);
  updateZoomHint();
  if (coordsHud) coordsHud.sync();
}

// Somebody who had to sign in first comes back with ?my-space=1
let wantsSpace = new URLSearchParams(window.location.search).has('my-space');
let wantsDrawings = new URLSearchParams(window.location.search).has('my-drawings'); // from the menu of another page
if (wantsSpace || wantsDrawings) {
  const url = new URL(window.location.href);
  url.searchParams.delete('my-space');
  url.searchParams.delete('my-drawings');
  window.history.replaceState(null, '', url.pathname + url.search);
}

// Where the person is, as a spot to save
function hereNow() {
  if (!currentCanvas) return null;
  const { solid, face } = faceInFront();
  return { canvasId: currentCanvas.id, canvasState: 'open', ...(spaces.here ? { mainId: spaces.here.main } : {}), solid, face, ...camera.getCoords() };
}
async function goToPlace(p) {
  if (p.home !== currentCanvas.id && !await travel.goTo(p.home)) return false;
  await (p.bbox ? showOwnDrawing(p) : jumpToSpot(p));
  return true;
}

// "My Drawings"
async function openDrawings() {
  if (!currentCanvas || !accountHud) return;
  try {
    const { openDrawingsPanel } = await import('./drawings-panel.js');
    if (spacePanel) spacePanel.close();
    drawingsPanel = openDrawingsPanel({
      isSignedIn: accountHud.isSignedIn,
      getSpot: hereNow,
      onGo: goToPlace,
      onClose() { drawingsPanel = null; },
    });
    updateAdaptiveContrast();
  } catch { showToast('No connection. Please try again.'); }
}

// "My Spaces": the space the person has on this canvas, or the way to one
async function openSpaces() {
  if (!currentCanvas || currentCanvas.state !== 'open') return;
  const signIn = () => {
    const url = new URL(window.location.href);
    url.searchParams.set('my-space', '1');
    window.location.href = `/login?next=${encodeURIComponent(url.pathname + url.search)}`;
  };
  if (!accountHud.isSignedIn()) { signIn(); return; }
  try {
    const { openSpacePanel } = await import('./space-panel.js');
    if (drawingsPanel) drawingsPanel.close();
    spacePanel = openSpacePanel({
      rootId: currentCanvas.id, spaces, onSignIn: signIn, onToast: showToast, onPlace: placeSpace,
      onGo: (space) => travel.goTo(space.home),
      onEdit: (space) => { if (spaces.here?.id === space.id) spaces.editHere({ bg: space.bg, isPublic: space.isPublic }); else if (spaces.list.some((s) => s.id === space.id)) spaces.put(space); },
    });
    updateAdaptiveContrast();
  } catch { showToast('No connection. Please try again.'); }
}
async function placeSpace(moving, solid = 'flat') {
  const [{ startPlacing }, { api }] = await Promise.all([import('./space-place.js'), import('./api.js')]);
  if (spaces.here && !spaces.here.place) { showToast('You cannot place a space inside this one. Go out to the canvas first.'); return; }
  if (solidCtrl && solidCtrl.isLifted) await solidCtrl.openFace(...Object.values(faceInFront()).slice(0, 2));
  const rootId = currentCanvas.id;
  travel.setPaused(true);
  startPlacing({
    stageEl, camera, renderer, solidState, spaces, rootId, moving, solid: moving?.solid ?? solid, hold: (on) => input.setHandMode(on),
    save: (spot) => (moving ? api('POST', `/api/spaces/${moving.id}/place`, { root: rootId, ...spot }) : api('POST', `/api/canvases/${rootId}/spaces`, spot)),
    isLifted: () => Boolean(solidCtrl && solidCtrl.isLifted),
    onMove() {
      toolbar.syncZoom(camera.zoom);
      if (coordsHud) coordsHud.sync();
    },
    onStop: () => travel.setPaused(false),
    onPlaced(space) {
      spaces.put(space);
      showToast(moving ? 'Your space lies here now.' : 'This space is yours. Zoom in or tap it to go inside and draw.', 5000);
    },
  });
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
    ownMarks.forget(id);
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
  const hits = findEraserHitsFn(strokes, wx, wy, camera.zoom, radiusPx, (s) => !erasingInFlight.has(s.id)).map((s) => s.id);
  const sure = hits.filter(mayErase);
  sure.forEach(eraseOwnStrokeById);
  const rest = hits.filter((id) => !sure.includes(id));
  if (rest.length === 0) return;
  ownMarks.find(rest).then((mine) => {
    mine.forEach(eraseOwnStrokeById);
    const now = Date.now();
    if (!isStart || sure.length > 0 || mine.length > 0 || now - lastOwnOnlyToastAt <= 3000) return;
    lastOwnOnlyToastAt = now;
    showToast(accountHud?.isSignedIn() ? 'You can only erase your own marks.' : 'You can only erase your own recent marks.', 2600);
  });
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

// A tap on a space leads into it
function tapSpace(x, y) {
  const space = spaces.at(x, y);
  if (space && !document.body.classList.contains('reporting')) travel.enter(space);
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
  canDraw: mayDraw,
  mayStartAt: (x, y) => !spaces.at(x, y, camera.zoom),
  grab: (x, y) => spaces.grab(x, y),
  canGrab: (x, y) => spaces.graspable(x, y) !== null,
  onRefused: tapSpace,
  onTap: tapSpace,
  getToolState: () => toolbar.getState(),
  onStrokeComplete: (payload) => handleStrokeComplete(payload),
  onUndo: handleUndo,
  onToggleBrushes: () => toolbar.toggleBrushes(),
  onFree: goFree,
  onAllShapes: showAllShapes,
  onZoomOutPastEnd: (factor, isNew) => ensureSolidController().then((c) => c.pastEnd(factor, isNew)),
  onOrigin: goOrigin,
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
  onHandChange(active) {
    toolbar.setHandActive(active);
    navBar.setMoveActive(active);
  },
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
    travel.look();
  },
});

// How full the space is that the person is in
function noteRoom(data) {
  if (spaces.here && data && data.bytes != null) { spaces.here.used = Math.max(0, data.bytes - (spaces.here.guestBytes || 0)); tickInkMeter(); }
}

function attachEvents(canvasId) {
  if (eventStream) eventStream.close();
  eventStream = connectEvents(canvasId, {
    reports: (news) => { if (accountHud) accountHud.onReports(news); },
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
      noteRoom(data);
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
    spaces: (news) => spaces.onNews(news),
    // About the space the person is in
    space(news) {
      if (news?.gone) { travel.forget(); travel.leave('The space you were in was given back.'); } else refreshCanvas();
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
  if (!currentCanvas) return;
  const { id } = currentCanvas;
  const res = await (spaces.here ? fetchCanvas(id) : fetchState()).catch(() => null);
  const canvas = res && res.ok && res.data ? res.data.canvas : null;
  if (!currentCanvas || currentCanvas.id !== id) return;
  if (spaces.here && res && res.status === 404) { travel.leave('The space you were in was given back.'); return; }
  if (!canvas) return;
  if (canvas.id === currentCanvas.id) applyCanvas(canvas);
  else notices.showNewStarted(canvas);
}

async function loadInitialState() {
  const res = await fetchState();
  if (!res.ok || !res.data) return;
  if (res.data.me) updateMe(res.data.me);
  const { canvas } = res.data;
  const linked = !linkOpened && canvas && Number(new URLSearchParams(window.location.search).get('space'));
  const inside = linked ? await fetchCanvas(linked).catch(() => null) : null;
  const there = inside?.data?.canvas;
  if (there?.space?.main === canvas?.id && there) {
    openCanvas(there, { solid: there.space.solid, face: initialSolid.solid === there.space.solid ? initialSolid.face : 0, view: camera.getCoords() });
  } else {
    applyCanvas(canvas);
    attachEvents(canvas ? canvas.id : null);
    if (linked) { camera.home(); showToast('This space is not here anymore.'); }
  }
  openLinkedVolume();
}

// A link to the open volume shows it turned the same way, one to a drawing in the air as its artist saw it.
let linkOpened = false;
async function openLinkedVolume() {
  if (linkOpened) return;
  if (currentCanvas && !(initialCoords && /[?&][vr]=/.test(window.location.search))) linkOpened = true;
  if (!currentCanvas || !initialCoords || !/[?&][vr]=/.test(window.location.search)) return;
  linkOpened = true;
  const { openViewFromQuery } = await import('../shared/space-math.js');
  const place = openViewFromQuery(window.location.search, solidState.solid, initialCoords);
  if (!place) return;
  const ctrl = await ensureSolidController();
  if (place.view) ctrl.lookAt(place); else ctrl.openVolume(place);
}

window.addEventListener('resize', () => {
  renderer.resize();
  if (solidCtrl) solidCtrl.resize();
  updateAdaptiveContrast();
});

toolbar.syncZoom(camera.zoom);
const currentReady = loadInitialState();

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
      onDrawings: openDrawings,
      spots: { getSpot: hereNow, onGo: goToPlace },
      onUserChange(who) {
        if (!who && spacePanel) spacePanel.close();
        if (drawingsPanel) drawingsPanel.close(); // somebody else's list now
        currentReady.then(() => {
          travel.forget();
          if (spaces.here) refreshCanvas(); else spaces.load();
          if (who && wantsSpace) openSpaces();
          wantsSpace = false;
          if (wantsDrawings) openDrawings();
          wantsDrawings = false;
        });
      },
      spaceLabel: () => (currentCanvas && currentCanvas.state === 'open' ? 'My Spaces' : ''),
      onSpace: openSpaces,
      onReport: () => import('./report-mode.js').then((m) => m.startReportMode({
        stageEl, camera, renderer, solidState, getSpace: ensureSolidController, jumpTo: jumpToSpot, hold: (on) => input.setHandMode(on),
      })).catch(() => showToast('No connection. Please try again.')),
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
    // The way out of the canvas is fetched while nothing else is going on, so leaving never waits.
    (window.requestIdleCallback || setTimeout)(() => ensureSolidController().then((c) => c.preload()), { timeout: 4000 });
  },
).catch(() => {});
