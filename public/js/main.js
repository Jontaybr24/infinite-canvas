// Main live canvas wiring: camera, renderer, input, toolbar, SSE.

import { createCamera } from './camera.js';
import { createRenderer } from './renderer.js';
import { createInput } from './input.js';
import { createToolbar } from './toolbar.js';
import { connectEvents, deleteStroke, fetchState, postStroke } from './net.js';

const stageEl = document.getElementById('stage');
const toolbarWrap = document.getElementById('toolbar-wrap');
const emptyEl = document.getElementById('empty-state');
const zoomHintEl = document.getElementById('zoom-hint');
const galleryLink = document.getElementById('gallery-link');

const camera = createCamera();
const renderer = createRenderer(stageEl, camera);

let currentCanvas = null;
let eventStream = null;
let localSeq = 1;
const ownStrokeIds = [];

let input = null;
const toolbar = createToolbar(toolbarWrap, {
  onToggleHand() {
    if (input) input.setHandMode(!input.handMode);
  },
});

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
  const topRightLum = renderer.sampleLuminance(Math.max(0, vw - 50), 30);
  const darkBottom = bottomLum < 0.45;
  const darkTopRight = topRightLum < 0.45;
  toolbar.updateContrast(darkBottom);
  zoomHintEl.classList.toggle('on-dark', darkBottom);
  if (galleryLink) galleryLink.classList.toggle('on-dark', darkTopRight);
}

renderer.setContrastHandler(updateAdaptiveContrast);

function applyCanvas(canvas) {
  currentCanvas = canvas;
  const isOpen = Boolean(canvas && canvas.state === 'open');
  emptyEl.classList.toggle('hidden', Boolean(canvas));
  toolbar.setVisible(isOpen);
  if (input) input.setReadOnly(!isOpen);
  renderer.setCanvasId(canvas ? canvas.id : null);
  updateZoomHint();
  updateAdaptiveContrast();
}

async function handleStrokeComplete(payload) {
  if (!currentCanvas || currentCanvas.state !== 'open') return;
  const cid = currentCanvas.id;
  const localId = `local-${localSeq++}`;
  renderer.addOptimistic(localId, { id: -localSeq, ...payload });

  const res = await postStroke(cid, payload);
  if (res.ok && res.data && res.data.stroke) {
    renderer.confirmOptimistic(localId, res.data.stroke);
    ownStrokeIds.push(res.data.stroke.id);
    if (ownStrokeIds.length > 100) ownStrokeIds.shift();
  } else {
    renderer.rejectOptimistic(localId);
    if (res.status === 409 && currentCanvas && currentCanvas.id === cid) {
      loadInitialState();
    }
  }
}

async function handleUndo() {
  if (!currentCanvas || currentCanvas.state !== 'open') return;
  const id = ownStrokeIds.pop();
  if (id == null) return;
  const res = await deleteStroke(id);
  if (res.ok) renderer.onRemove([id], null);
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
  onCameraChange: updateZoomHint,
});

function attachEvents(canvasId) {
  if (eventStream) eventStream.close();
  eventStream = connectEvents(canvasId, {
    stroke(data) {
      if (data && data.stroke) renderer.onStroke(data.stroke, data.bbox);
    },
    remove(data) {
      if (data && Array.isArray(data.ids)) renderer.onRemove(data.ids, data.bboxes);
    },
    restore(data) {
      if (data && Array.isArray(data.strokes)) renderer.onRestore(data.strokes, data.bboxes);
    },
    closed(data) {
      if (data && data.canvas && currentCanvas && data.canvas.id === currentCanvas.id) {
        applyCanvas(data.canvas);
      }
    },
    started(data) {
      if (!currentCanvas && data && data.canvas) {
        applyCanvas(data.canvas);
        attachEvents(data.canvas.id);
      }
    },
  });
}

async function loadInitialState() {
  const res = await fetchState();
  if (!res.ok || !res.data) return;
  applyCanvas(res.data.canvas);
  attachEvents(res.data.canvas ? res.data.canvas.id : null);
}

window.addEventListener('resize', () => {
  renderer.resize();
  updateAdaptiveContrast();
});

loadInitialState();
