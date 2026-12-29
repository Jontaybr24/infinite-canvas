// Read-only viewer for one completed canvas (/gallery/:id). Starts at (0,0), zoom 1.

import { createCamera } from './camera.js';
import { createRenderer } from './renderer.js';
import { createInput } from './input.js';
import { connectEvents, fetchCanvas } from './net.js';

const stageEl = document.getElementById('stage');
const titleEl = document.getElementById('viewer-title');
const emptyEl = document.getElementById('empty-state');
const galleryLink = document.getElementById('gallery-link');
const liveLink = document.getElementById('live-link');

const match = window.location.pathname.match(/\/(\d+)$/);
const canvasId = match ? Number(match[1]) : null;

const camera = createCamera();
const renderer = createRenderer(stageEl, camera);

function updateContrast() {
  const { vw } = renderer.size;
  const darkLeft = renderer.sampleLuminance(80, 30) < 0.45;
  const darkRight = renderer.sampleLuminance(Math.max(0, vw - 60), 30) < 0.45;
  if (titleEl) titleEl.classList.toggle('on-dark', darkLeft);
  if (galleryLink) galleryLink.classList.toggle('on-dark', darkRight);
  if (liveLink) liveLink.classList.toggle('on-dark', darkRight);
}

renderer.setContrastHandler(updateContrast);

createInput(stageEl, camera, renderer, {
  readOnly: true,
});

let stream = null;

async function init() {
  if (!canvasId) {
    emptyEl.classList.remove('hidden');
    return;
  }
  const res = await fetchCanvas(canvasId);
  if (!res.ok || !res.data || !res.data.canvas) {
    emptyEl.classList.remove('hidden');
    return;
  }
  const c = res.data.canvas;
  document.title = `${c.title} — Infinite Canvas`;
  if (titleEl) {
    titleEl.textContent = c.title;
    titleEl.classList.remove('hidden');
  }
  renderer.setCanvasId(c.id);
  updateContrast();

  stream = connectEvents(c.id, {
    stroke(data) {
      if (data && data.stroke) renderer.onStroke(data.stroke, data.bbox);
    },
    remove(data) {
      if (data && Array.isArray(data.ids)) renderer.onRemove(data.ids, data.bboxes);
    },
    restore(data) {
      if (data && Array.isArray(data.strokes)) renderer.onRestore(data.strokes, data.bboxes);
    },
  });

  // Expose viewer handles for optional companion overlays on private routes
  window.__canvasViewer = { canvas: c, camera, renderer };
  window.dispatchEvent(new CustomEvent('canvasviewer:ready', { detail: window.__canvasViewer }));
}

window.addEventListener('resize', () => {
  renderer.resize();
  updateContrast();
});

window.addEventListener('beforeunload', () => {
  if (stream) stream.close();
});

init();
