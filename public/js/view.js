// Read-only viewer for one completed canvas (/gallery/:id). Starts at (0,0,0) unless ?x=&y=&z= is given.

import { createCamera, parseCoordsFromSearch } from './camera.js';
import { createRenderer } from './renderer.js';
import { createInput } from './input.js';
import { createCoordsHud } from './coords-hud.js';
import { createDepthHud } from './depth-echoes.js';
import { bindNsfwToggle } from './safe-mode.js';
import { initHudLayout, notifyPopoverOpen, onOtherPopoverOpen } from './hud-layout.js';
import { createTimeBar } from './time-bar.js';
import { createSolidState, parseSolidFromSearch, solidDisplayName } from './solid-state.js';
import { createVisitGate } from './visit-gate.js';
import { createAccountHud } from './account-hud.js';
import { initPwa } from './pwa.js';
import { connectEvents, fetchCanvas } from './net.js';

let solidPickerMod = null;
let solidPickerPromise = null;
function loadSolidPicker() {
  if (!solidPickerPromise) {
    solidPickerPromise = import('./solid-picker.js').then((m) => { solidPickerMod = m; return m; });
  }
  return solidPickerPromise;
}

function makeFlatSolidSvg(size = 15) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('aria-hidden', 'true');
  const r = document.createElementNS(ns, 'rect');
  r.setAttribute('x', '4'); r.setAttribute('y', '4'); r.setAttribute('width', '16'); r.setAttribute('height', '16'); r.setAttribute('rx', '2');
  svg.appendChild(r);
  return svg;
}

const stageEl = document.getElementById('stage');
const titleEl = document.getElementById('viewer-title');
const coordsWrap = document.getElementById('coords-wrap');
const emptyEl = document.getElementById('empty-state');
const topNav = document.querySelector('.top-nav');
const galleryLink = document.getElementById('gallery-link');
const liveLink = document.getElementById('live-link');
const nsfwToggle = document.getElementById('nsfw-toggle');
const timeBarWrap = document.getElementById('time-bar-wrap');
const contribBtn = document.getElementById('contributors-toggle');
const contribDrawer = document.getElementById('contributors-drawer');
const contribClose = document.getElementById('contributors-close');
const contribBody = document.getElementById('contributors-body');

const match = window.location.pathname.match(/\/(\d+)$/);
const canvasId = match ? Number(match[1]) : null;

initHudLayout();
const camera = createCamera();
const initialSolid = parseSolidFromSearch(window.location.search);
const solidState = createSolidState(initialSolid);
const initialCoords = parseCoordsFromSearch(window.location.search);
if (initialCoords) camera.setView(initialCoords.x, initialCoords.y, initialCoords.z);
const renderer = createRenderer(stageEl, camera);

let solidCtrl = null;
let contribPanel = null;
let accountHud = null;
let shapeBtn = null;
let shapePop = null;
let shapeOpen = false;
const faceChangeListeners = [];
const liftedListeners = [];

function syncShapeBtn() {
  if (!shapeBtn) return;
  shapeBtn.textContent = '';
  const lbl = document.createElement('span');
  lbl.className = 'shape-btn-lbl';
  lbl.textContent = solidDisplayName(solidState.solid);
  const svg = solidPickerMod ? solidPickerMod.makeSolidSvg(solidState.solid, 15) : makeFlatSolidSvg(15);
  shapeBtn.append(svg, lbl);
  if (!solidPickerMod && solidState.solid !== 'flat') {
    loadSolidPicker().then(() => syncShapeBtn()).catch(() => {});
  }
  shapeBtn.classList.toggle('active', shapeOpen || solidState.solid !== 'flat');
  shapeBtn.setAttribute('aria-expanded', String(shapeOpen));
}

function closeShapePop() {
  shapeOpen = false;
  if (shapePop) shapePop.classList.add('hidden');
  syncShapeBtn();
}

async function renderShapePop() {
  if (!shapePop) return;
  const mod = await loadSolidPicker();
  if (!shapeOpen) return;
  mod.renderSolidPickerPanel(shapePop, {
    solid: solidState.solid,
    faceIndex: solidState.faceIndex,
    onSelectSolid(nextSolid) {
      closeShapePop();
      ensureSolidController().then((c) => c.selectSolid(nextSolid, 0));
    },
    onSelectFace(nextFace) {
      closeShapePop();
      ensureSolidController().then((c) => c.snapToFace(nextFace));
    },
    onTurn: solidState.solid !== 'flat'
      ? () => { closeShapePop(); ensureSolidController().then((c) => c.toggleLiftOrLand()); }
      : null,
    onFreeRoam: () => { closeShapePop(); ensureSolidController().then((c) => c.toggleFreeRoam()); },
  });
}

function toggleShapePop() {
  if (!shapePop) return;
  if (shapeOpen) { closeShapePop(); return; }
  shapeOpen = true;
  notifyPopoverOpen('viewer-shape');
  renderShapePop();
  shapePop.classList.remove('hidden');
  syncShapeBtn();
}
onOtherPopoverOpen('viewer-shape', () => { if (shapeOpen) closeShapePop(); });

if (topNav) {
  shapeBtn = document.createElement('button');
  shapeBtn.type = 'button';
  shapeBtn.className = 'nav-link nav-toggle ui-adaptive viewer-shape-btn';
  shapeBtn.setAttribute('aria-label', 'Choose canvas shape');
  shapeBtn.title = 'Canvas shape (T)';
  shapeBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleShapePop(); });
  topNav.insertBefore(shapeBtn, topNav.firstChild);

  shapePop = document.createElement('div');
  shapePop.className = 'popover ui-adaptive viewer-shape-pop hidden';
  document.body.appendChild(shapePop);
  document.addEventListener('pointerdown', (e) => {
    if (shapeOpen && !shapePop.contains(e.target) && !shapeBtn.contains(e.target)) closeShapePop();
  });
  syncShapeBtn();
}

let nsfwCtl = null;
const visitGate = nsfwToggle
  ? createVisitGate({
    showVisitPosts: false,
    onAgeChoice(choice) {
      if (choice !== 'over18' && nsfwCtl) nsfwCtl.setEnabled(true, true);
    },
  })
  : null;

nsfwCtl = bindNsfwToggle(nsfwToggle, (enabled) => {
  renderer.setNsfwFilterEnabled(enabled);
  if (solidCtrl) solidCtrl.setNsfwFilterEnabled(enabled);
  if (contribPanel) contribPanel.setSafeMode(enabled);
}, visitGate ? { beforeDisable: (allow) => visitGate.guardSafeModeDisable(allow) } : {});
if (visitGate) {
  initPwa();
  visitGate.start();
  accountHud = createAccountHud(topNav, {
    getCurrentSpot() {
      if (!canvasId) return null;
      const c = camera.getCoords();
      return {
        canvasId,
        solid: solidState.solid,
        face: solidCtrl ? solidCtrl.getShareFace() : solidState.faceIndex,
        x: c.x,
        y: c.y,
        z: c.z,
      };
    },
    onJumpBookmark(bm) {
      jumpTo({ x: bm.x, y: bm.y, z: bm.z, solid: bm.solid, face: bm.face });
    },
  });
}

const coordsHud = coordsWrap
  ? createCoordsHud(coordsWrap, camera, renderer, {
    getFaceInfo: () => ({
      solid: solidState.solid,
      face: solidState.faceIndex,
      label: solidState.getFaceLabel(),
      shareSolid: solidState.getShareSolid(),
      shareFace: solidCtrl ? solidCtrl.getShareFace() : solidState.getShareFace(),
    }),
  })
  : null;
let glintClickEnabled = true;
const depthHud = coordsWrap
  ? createDepthHud(coordsWrap, stageEl, camera, renderer, {
    canClickGlint: () => glintClickEnabled && !(solidCtrl && solidCtrl.isLifted),
    onCameraChange() {
      if (coordsHud) coordsHud.sync();
    },
  })
  : null;
const timeBar = timeBarWrap
  ? createTimeBar(timeBarWrap, renderer, {
    onTimeChange(tsMs) {
      if (solidCtrl) solidCtrl.setMaxTime(tsMs);
    },
  })
  : null;

function syncActiveFace(announce = false) {
  renderer.setCanvasId(solidState.activeSheetId());
  syncShapeBtn();
  if (shapeOpen) renderShapePop();
  if (coordsHud) {
    coordsHud.sync();
    if (announce) coordsHud.announceFace();
  }
  updateContrast();
  for (const fn of faceChangeListeners) fn(solidState.solid, solidState.faceIndex);
}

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
        onLiftedChange() {
          for (const fn of liftedListeners) fn();
          if (coordsHud) coordsHud.sync();
        },
        onLandFace(_fi, announce) {
          syncActiveFace(announce);
        },
      });
      solidCtrl.setNsfwFilterEnabled(nsfwCtl.isEnabled());
      solidCtrl.syncRootCanvas();
      updateContrast();
      return solidCtrl;
    });
  }
  return solidCtrlPromise;
}
if (initialSolid.solid !== 'flat') ensureSolidController();

function updateContrast() {
  const { vw, vh } = renderer.size;
  const darkLeft = renderer.sampleLuminance(80, 30) < 0.45;
  const darkRight = renderer.sampleLuminance(Math.max(0, vw - 60), 30) < 0.45;
  const darkBottom = renderer.sampleLuminance(vw * 0.5, Math.max(0, vh - 40)) < 0.45;
  if (titleEl) titleEl.classList.toggle('on-dark', darkLeft);
  if (coordsHud) coordsHud.updateContrast(darkLeft);
  if (depthHud) depthHud.updateContrast(darkLeft);
  if (timeBar) timeBar.updateContrast(darkBottom);
  if (shapeBtn) shapeBtn.classList.toggle('on-dark', darkRight);
  if (shapePop) shapePop.classList.toggle('on-dark', darkRight);
  if (solidCtrl) solidCtrl.updateContrast(darkBottom);
  if (galleryLink) galleryLink.classList.toggle('on-dark', darkRight);
  if (liveLink) liveLink.classList.toggle('on-dark', darkRight);
  if (nsfwToggle) nsfwToggle.classList.toggle('on-dark', darkRight);
  if (contribBtn) contribBtn.classList.toggle('on-dark', darkRight);
  if (contribDrawer) contribDrawer.classList.toggle('on-dark', darkRight);
  if (accountHud) accountHud.updateContrast(darkRight);
}

renderer.setContrastHandler(updateContrast);

createInput(stageEl, camera, renderer, {
  readOnly: true,
  isLifted: () => Boolean(solidCtrl && solidCtrl.isLifted),
  onToggleTurn: () => {
    if (solidState.solid === 'flat') toggleShapePop();
    else ensureSolidController().then((c) => c.toggleLiftOrLand());
  },
  onToggleFreeRoam: () => {
    ensureSolidController().then((c) => c.toggleFreeRoam());
  },
  onCameraChange() {
    if (coordsHud) coordsHud.sync();
  },
});

let stream = null;

async function jumpTo({ x, y, z, solid, face, view, bbox }) {
  if (view) { (await ensureSolidController()).lookAt({ solid, view, x, y, z, bbox }); return; }
  const targetSolid = solid || 'flat';
  const targetFace = targetSolid === 'flat' ? 0 : (face || 0);
  if (solidState.solid !== targetSolid || solidState.faceIndex !== targetFace || (solidCtrl && solidCtrl.isLifted)) {
    const c = await ensureSolidController();
    await c.selectSolid(targetSolid, targetFace);
  }
  camera.setView(x, y, z);
  solidState.saveCamera(camera);
  renderer.scheduleDraw(true);
  if (coordsHud) coordsHud.sync();
}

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
  solidState.setRootCanvas(c);
  if (solidCtrl) solidCtrl.syncRootCanvas();
  renderer.setCanvasId(solidState.activeSheetId());
  if (timeBar) timeBar.setTimeRange(c.timeRange || null);
  if (contribBtn && contribDrawer && contribBody) {
    let contribLoading = null;
    const ensureContrib = () => {
      if (contribPanel) return Promise.resolve(contribPanel);
      if (!contribLoading) {
        contribLoading = import('./contributors-panel.js').then(({ createContributorsPanel }) => {
          contribPanel = createContributorsPanel(contribDrawer, contribBody, {
            onJump(target) {
              jumpTo(target);
              if (window.innerWidth <= 720) setContribOpen(false);
            },
          });
          contribPanel.setSafeMode(nsfwCtl.isEnabled());
          contribPanel.setCanvas(c.id);
          return contribPanel;
        });
      }
      return contribLoading;
    };
    const setContribOpen = async (open) => {
      if (open) {
        notifyPopoverOpen('contributors');
        const panel = await ensureContrib();
        panel.open();
      } else if (contribPanel) {
        contribPanel.close();
      } else {
        contribDrawer.classList.add('hidden');
      }
      contribBtn.setAttribute('aria-pressed', String(open));
      contribBtn.classList.toggle('active', open);
    };
    onOtherPopoverOpen('contributors', () => {
      if (!contribDrawer.classList.contains('hidden')) setContribOpen(false);
    });
    contribBtn.addEventListener('click', () => setContribOpen(contribDrawer.classList.contains('hidden')));
    if (contribClose) contribClose.addEventListener('click', () => setContribOpen(false));
    if (new URLSearchParams(window.location.search).get('contributors') === '1') setContribOpen(true);
  }
  syncShapeBtn();
  if (coordsHud) coordsHud.sync();
  updateContrast();

  stream = connectEvents(c.id, {
    onReconnect() {
      renderer.onReconnect();
      if (solidCtrl) solidCtrl.onReconnect();
    },
    sheet(data) {
      if (!data || !data.face || !Number.isInteger(data.id)) return;
      solidState.registerSheet(data.face, data.id);
      if (solidState.activeFaceKey() === data.face) renderer.attachCreatedSheetId(data.id);
      if (solidCtrl) solidCtrl.syncRootCanvas();
    },
    stroke(data) {
      if (data && data.stroke && solidState.isForActiveSheet(data.canvasId)) renderer.onStroke(data.stroke, data.bbox);
      else if (data && data.canvasId) renderer.onOtherSheet(data.canvasId, [data.bbox]);
      if (solidCtrl && data && data.stroke && data.canvasId) solidCtrl.onLiveEvent('stroke', data.canvasId, data);
    },
    remove(data) {
      if (data && Array.isArray(data.ids) && solidState.isForActiveSheet(data.canvasId)) renderer.onRemove(data.ids, data.bboxes);
      else if (data && data.canvasId) renderer.onOtherSheet(data.canvasId, data.bboxes);
      if (solidCtrl && data && Array.isArray(data.ids) && data.canvasId) solidCtrl.onLiveEvent('remove', data.canvasId, data);
    },
    restore(data) {
      if (data && Array.isArray(data.strokes) && solidState.isForActiveSheet(data.canvasId)) renderer.onRestore(data.strokes, data.bboxes);
      else if (data && data.canvasId) renderer.onOtherSheet(data.canvasId, data.bboxes);
      if (solidCtrl && data && Array.isArray(data.strokes) && data.canvasId) solidCtrl.onLiveEvent('restore', data.canvasId, data);
    },
    flags(data) {
      if (data && Array.isArray(data.updates) && solidState.isForActiveSheet(data.canvasId)) renderer.onFlags(data.updates, data.bboxes);
      else if (data && data.canvasId) renderer.onOtherSheet(data.canvasId, data.bboxes);
      if (solidCtrl && data && Array.isArray(data.updates) && data.canvasId) solidCtrl.onLiveEvent('flags', data.canvasId, data);
    },
  });

  // Expose viewer handles for optional companion overlays on private routes
  window.__canvasViewer = {
    canvas: c,
    camera,
    renderer,
    solidState,
    get solidCtrl() { return solidCtrl; },
    ensureSolidController,
    jumpTo,
    onLiftedChange(fn) { liftedListeners.push(fn); },
    onFaceChange(fn) { faceChangeListeners.push(fn); },
    setGlintClickEnabled(v) { glintClickEnabled = Boolean(v); },
    setNsfwFilterEnabled(v) { nsfwCtl.setEnabled(Boolean(v), false); },
  };
  if (initialCoords && window.location.search.includes('v=')) {
    const { viewFromQuery } = await import('../shared/space-math.js');
    const view = viewFromQuery(window.location.search);
    if (view) jumpTo({ ...initialCoords, solid: solidState.solid, view });
  }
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
