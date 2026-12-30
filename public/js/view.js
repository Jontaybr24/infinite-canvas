// Read-only viewer for one completed canvas (/gallery/:id). Starts at (0,0,0) unless ?x=&y=&z= is given.

import { createCamera, parseCoordsFromSearch } from './camera.js';
import { createRenderer } from './renderer.js';
import { createInput } from './input.js';
import { createCoordsHud } from './coords-hud.js';
import { createDepthHud } from './depth-echoes.js';
import { bindNsfwToggle } from './nsfw-filter.js';
import { createTimeBar } from './time-bar.js';
import { connectEvents, fetchCanvas } from './net.js';

const stageEl = document.getElementById('stage');
const titleEl = document.getElementById('viewer-title');
const coordsWrap = document.getElementById('coords-wrap');
const emptyEl = document.getElementById('empty-state');
const galleryLink = document.getElementById('gallery-link');
const liveLink = document.getElementById('live-link');
const nsfwToggle = document.getElementById('nsfw-toggle');
const timeBarWrap = document.getElementById('time-bar-wrap');

const match = window.location.pathname.match(/\/(\d+)$/);
const canvasId = match ? Number(match[1]) : null;

const camera = createCamera();
const initialCoords = parseCoordsFromSearch(window.location.search);
if (initialCoords) camera.setView(initialCoords.x, initialCoords.y, initialCoords.z);
const renderer = createRenderer(stageEl, camera);

const nsfwCtl = bindNsfwToggle(nsfwToggle, (enabled) => {
  renderer.setNsfwFilterEnabled(enabled);
});

const coordsHud = coordsWrap ? createCoordsHud(coordsWrap, camera, renderer) : null;
let glintClickEnabled = true;
const depthHud = coordsWrap
  ? createDepthHud(coordsWrap, stageEl, camera, renderer, {
    canClickGlint: () => glintClickEnabled,
    onCameraChange() {
      if (coordsHud) coordsHud.sync();
    },
  })
  : null;
const timeBar = timeBarWrap ? createTimeBar(timeBarWrap, renderer) : null;

function updateContrast() {
  const { vw, vh } = renderer.size;
  const darkLeft = renderer.sampleLuminance(80, 30) < 0.45;
  const darkRight = renderer.sampleLuminance(Math.max(0, vw - 60), 30) < 0.45;
  const darkBottom = renderer.sampleLuminance(vw * 0.5, Math.max(0, vh - 40)) < 0.45;
  if (titleEl) titleEl.classList.toggle('on-dark', darkLeft);
  if (coordsHud) coordsHud.updateContrast(darkLeft);
  if (depthHud) depthHud.updateContrast(darkLeft);
  if (timeBar) timeBar.updateContrast(darkBottom);
  if (galleryLink) galleryLink.classList.toggle('on-dark', darkRight);
  if (liveLink) liveLink.classList.toggle('on-dark', darkRight);
  if (nsfwToggle) nsfwToggle.classList.toggle('on-dark', darkRight);
}

renderer.setContrastHandler(updateContrast);

createInput(stageEl, camera, renderer, {
  readOnly: true,
  onCameraChange() {
    if (coordsHud) coordsHud.sync();
  },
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
  if (timeBar) timeBar.setTimeRange(c.timeRange || null);
  updateContrast();

  stream = connectEvents(c.id, {
    onReconnect() {
      renderer.onReconnect();
    },
    stroke(data) {
      if (data && data.stroke) renderer.onStroke(data.stroke, data.bbox);
    },
    remove(data) {
      if (data && Array.isArray(data.ids)) renderer.onRemove(data.ids, data.bboxes);
    },
    restore(data) {
      if (data && Array.isArray(data.strokes)) renderer.onRestore(data.strokes, data.bboxes);
    },
    flags(data) {
      if (data && Array.isArray(data.updates)) renderer.onFlags(data.updates, data.bboxes);
    },
  });

  // Expose viewer handles for optional companion overlays on private routes
  window.__canvasViewer = {
    canvas: c,
    camera,
    renderer,
    setGlintClickEnabled(v) { glintClickEnabled = Boolean(v); },
    setNsfwFilterEnabled(v) { nsfwCtl.setEnabled(Boolean(v), false); },
  };
  window.dispatchEvent(new CustomEvent('canvasviewer:ready', { detail: window.__canvasViewer }));
}

window.addEventListener('resize', () => {
  renderer.resize();
  updateContrast();
});

window.addEventListener('beforeunload', () => {
  if (timeBar) timeBar.destroy();
  if (stream) stream.close();
});

init();
