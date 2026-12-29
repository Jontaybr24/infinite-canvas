// Main live canvas wiring: camera, renderer, input, toolbar, SSE.

import { createCamera, parseCoordsFromSearch } from './camera.js';
import { createRenderer } from './renderer.js';
import { createInput } from './input.js';
import { createToolbar } from './toolbar.js';
import { createNotices } from './notices.js';
import { createCoordsHud } from './coords-hud.js';
import { createDepthHud } from './depth-echoes.js';
import { bindNsfwToggle } from './nsfw-filter.js';
import { connectEvents, deleteStroke, fetchState, postStroke } from './net.js';

const stageEl = document.getElementById('stage');
const toolbarWrap = document.getElementById('toolbar-wrap');
const noticesWrap = document.getElementById('notices-wrap');
const coordsWrap = document.getElementById('coords-wrap');
const emptyEl = document.getElementById('empty-state');
const zoomHintEl = document.getElementById('zoom-hint');
const galleryLink = document.getElementById('gallery-link');
const nsfwToggle = document.getElementById('nsfw-toggle');

const camera = createCamera();
const initialCoords = parseCoordsFromSearch(window.location.search);
if (initialCoords) camera.setView(initialCoords.x, initialCoords.y, initialCoords.z);
const renderer = createRenderer(stageEl, camera);

bindNsfwToggle(nsfwToggle, (enabled) => {
  renderer.setNsfwFilterEnabled(enabled);
});

const UNDO_WINDOW_MS = 10 * 60 * 1000;
let currentCanvas = null;
let eventStream = null;
let localSeq = 1;
const ownStrokes = []; // { id, at }
let meState = { ink: 1_500_000, inkMax: 1_500_000, refillPerSec: 1_500_000 / 3600, at: Date.now() };

let input = null;
const toolbar = createToolbar(toolbarWrap, {
  onToggleHand() {
    if (input) input.setHandMode(!input.handMode);
  },
  onUndo() {
    handleUndo();
  },
});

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
    onCameraChange: () => updateZoomHint(),
    onCopied: (msg) => showToast(msg, 2400),
  })
  : null;

const depthHud = coordsWrap
  ? createDepthHud(coordsWrap, stageEl, camera, renderer, {
    canClickGlint: () => Boolean(!currentCanvas || currentCanvas.state !== 'open' || (input && input.handMode)),
    onCameraChange() {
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
  while (ownStrokes.length > 0 && ownStrokes[0].at < cutoff) ownStrokes.shift();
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
  if (coordsHud) coordsHud.updateContrast(darkTopLeft);
  if (depthHud) depthHud.updateContrast(darkTopLeft);
  if (galleryLink) galleryLink.classList.toggle('on-dark', darkTopRight);
  if (nsfwToggle) nsfwToggle.classList.toggle('on-dark', darkTopRight);
}

renderer.setContrastHandler(updateAdaptiveContrast);

function applyCanvas(canvas) {
  const switched = !currentCanvas || !canvas || currentCanvas.id !== canvas.id;
  currentCanvas = canvas;
  if (switched) ownStrokes.length = 0;
  const isOpen = Boolean(canvas && canvas.state === 'open');
  emptyEl.classList.toggle('hidden', Boolean(canvas));
  toolbar.setVisible(isOpen);
  if (input) input.setReadOnly(!isOpen);
  renderer.setCanvasId(canvas ? canvas.id : null);
  notices.setCanvas(canvas);
  pruneOwnStrokes();
  updateZoomHint();
  updateAdaptiveContrast();
}

async function handleStrokeComplete(payload) {
  if (!currentCanvas || currentCanvas.state !== 'open') return;
  const cid = currentCanvas.id;
  const localId = `local-${localSeq++}`;
  renderer.addOptimistic(localId, { id: -localSeq, ...payload });

  const res = await postStroke(cid, payload);
  if (res.data && res.data.me) updateMe(res.data.me);
  if (res.ok && res.data && res.data.stroke) {
    renderer.confirmOptimistic(localId, res.data.stroke);
    ownStrokes.push({ id: res.data.stroke.id, at: Date.now() });
    if (ownStrokes.length > 100) ownStrokes.shift();
    pruneOwnStrokes();
  } else {
    renderer.rejectOptimistic(localId);
    showToast(formatRefusal(res));
    if (res.status === 409 && currentCanvas && currentCanvas.id === cid) {
      loadInitialState();
    }
  }
}

async function handleUndo() {
  if (!currentCanvas || currentCanvas.state !== 'open') return;
  pruneOwnStrokes();
  const entry = ownStrokes.pop();
  pruneOwnStrokes();
  if (!entry) return;
  const res = await deleteStroke(entry.id);
  if (res.ok) {
    renderer.onRemove([entry.id], null);
    if (res.data && res.data.me) updateMe(res.data.me);
  } else if (res.data && res.data.error) {
    showToast(res.data.error);
  }
}

input = createInput(stageEl, camera, renderer, {
  readOnly: true,
  canDraw: () => Boolean(currentCanvas && currentCanvas.state === 'open'),
  getToolState: () => toolbar.getState(),
  onStrokeComplete: handleStrokeComplete,
  onUndo: handleUndo,
  onToggleBrushes: () => toolbar.toggleBrushes(),
  onStepSize: (dir) => toolbar.stepSize(dir),
  onHandChange: (active) => toolbar.setHandActive(active),
  onCameraChange() {
    updateZoomHint();
    if (coordsHud) coordsHud.sync();
  },
});

function attachEvents(canvasId) {
  if (eventStream) eventStream.close();
  eventStream = connectEvents(canvasId, {
    onReconnect() {
      renderer.onReconnect();
    },
    stroke(data) {
      if (data && data.stroke) renderer.onStroke(data.stroke, data.bbox);
      if (data) notices.updateProgress(data);
    },
    remove(data) {
      if (data && Array.isArray(data.ids)) renderer.onRemove(data.ids, data.bboxes);
      if (data) notices.updateProgress(data);
    },
    restore(data) {
      if (data && Array.isArray(data.strokes)) renderer.onRestore(data.strokes, data.bboxes);
      if (data) notices.updateProgress(data);
    },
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

async function loadInitialState() {
  const res = await fetchState();
  if (!res.ok || !res.data) return;
  if (res.data.me) updateMe(res.data.me);
  applyCanvas(res.data.canvas);
  attachEvents(res.data.canvas ? res.data.canvas.id : null);
}

window.addEventListener('resize', () => {
  renderer.resize();
  updateAdaptiveContrast();
});

loadInitialState();
