// Read-only viewer for one completed canvas (/gallery/:id). Starts at (0,0,0) unless ?x=&y=&z= is given.

import { createCamera, parseCoordsFromSearch } from './camera.js';
import { createRenderer } from './renderer.js';
import { createInput } from './input.js';
import { createCoordsHud } from './coords-hud.js';
import { createDepthHud } from './depth-echoes.js';
import { bindNsfwToggle } from './safe-mode.js';
import { initHudLayout, notifyPopoverOpen, onOtherPopoverOpen } from './hud-layout.js';
import { createTimeBar } from './time-bar.js';
import { createNavBar } from './nav-bar.js';
import { createFaceShapes } from './zoom-shapes.js';
import { createSolidState, formatFaceLabel, parseSolidFromSearch, solidDisplayName } from './solid-state.js';
import { createVisitGate } from './visit-gate.js';
import { createAccountHud } from './account-hud.js';
import { initPwa } from './pwa.js';
import { createSpaces } from './spaces.js';
import { createSpaceCrumb } from './space-crumb.js';
import { createSpaceTravel } from './space-travel.js';
import { connectEvents, fetchCanvas, fetchSpaces } from './net.js';

const stageEl = document.getElementById('stage');
const titleEl = document.getElementById('viewer-title');
const coordsWrap = document.getElementById('coords-wrap');
const emptyEl = document.getElementById('empty-state');
const topNav = document.querySelector('.top-nav');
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
let solidCtrl = null;
let current = null; // the canvas, or the inside of a space
const camera = createCamera();
const initialSolid = parseSolidFromSearch(window.location.search);
const solidState = createSolidState(initialSolid);
const initialCoords = parseCoordsFromSearch(window.location.search);
if (initialCoords) camera.setView(initialCoords.x, initialCoords.y, initialCoords.z);
const renderer = createRenderer(stageEl, camera);
const spaces = createSpaces({
  solidState,
  fetchSpaces,
  getFilter: () => ({ hideFlagged: renderer.isNsfwFilterEnabled(), maxTimeMs: renderer.getMaxTime() }),
  redraw: () => renderer.scheduleDraw(),
  onChange() {
    renderer.scheduleDraw();
    crumb.show(spaces.here, false);
    updateContrast();
  },
});
const travel = createSpaceTravel({
  camera, renderer, spaces, fetchCanvas, open: openCanvas,
  isBusy: () => Boolean(solidCtrl && solidCtrl.isLifted),
  onMove() { if (coordsHud) coordsHud.sync(); },
});
const crumb = createSpaceCrumb({ onOut: () => travel.leave() });
renderer.setSpaces(spaces);

let contribPanel = null;
let accountHud = null;
let drawingsPanel = null;
const faceChangeListeners = [];
const liftedListeners = [];
const canvasListeners = [];

const goFree = () => ensureSolidController().then((c) => c.setFree());
// To 0, 0, 0 on the first face. False on that face itself, where a plain glide is enough.
function goOrigin() {
  if (solidState.faceIndex === 0 && !(solidCtrl && solidCtrl.isLifted)) return false;
  ensureSolidController().then((c) => c.goOrigin());
  return true;
}
const showAllShapes = () => ensureSolidController().then((c) => c.showAll());
const faceShapes = createFaceShapes({ renderer, camera, solidState });
renderer.setOverlayDraw(faceShapes.paint);
const navBar = createNavBar({ onZoom: (dir) => input.zoomStep(dir), onShapes: showAllShapes, onDrawings: () => openDrawings(), onGuides: faceShapes.toggle, guides: faceShapes.on });
const inSpace = () => Boolean(solidCtrl && solidCtrl.isLifted);

// The face in front of the visitor, also while they turn a shape
function faceInFront() {
  const place = solidCtrl && solidCtrl.place;
  return place && place.solid ? place : { solid: solidState.solid, face: solidState.faceIndex };
}
function placeLabel() {
  const place = solidCtrl && solidCtrl.place;
  if (place && !place.solid) return 'All Shapes';
  const { solid, face } = faceInFront();
  return formatFaceLabel(solid, face) || solidDisplayName(solid);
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
  spaces.filterChanged();
  if (solidCtrl) solidCtrl.setNsfwFilterEnabled(enabled);
  if (contribPanel) contribPanel.setSafeMode(enabled);
}, visitGate ? { beforeDisable: (allow) => visitGate.guardSafeModeDisable(allow) } : {});
if (visitGate) {
  initPwa();
  visitGate.start();
  accountHud = createAccountHud(topNav, {
    onDrawings: openDrawings,
    spots: { getSpot: hereNow, onGo: goToPlace },
    onUserChange() { if (drawingsPanel) drawingsPanel.close(); },
    onReport: () => import('./report-mode.js')
      .then((m) => m.startReportMode({ stageEl, camera, renderer, solidState, getSpace: ensureSolidController, jumpTo })).catch(() => {}),
  });
}

const coordsHud = coordsWrap
  ? createCoordsHud(coordsWrap, camera, renderer, {
    getFaceInfo() {
      const { solid, face } = faceInFront();
      return { solid, face, label: placeLabel(), space: spaces.here?.home, shareSolid: solid === 'flat' ? null : solid, shareFace: face, open: solidCtrl && solidCtrl.freePlace };
    },
    onOrigin: goOrigin,
    mark: accountHud && { getSpot: hereNow, isSignedIn: () => accountHud.isSignedIn() }, // the list is in the menu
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
      spaces.filterChanged();
    },
  })
  : null;

function syncActiveFace(announce = false) {
  renderer.setCanvasId(solidState.activeSheetId());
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
        spaces,
        goOut() { if (!spaces.here) return false; travel.leave(); return true; },
        onLiftedChange() {
          navBar.setVisible(!inSpace());
          for (const fn of liftedListeners) fn();
          updateContrast();
        },
        onSync() {
          for (const fn of liftedListeners) fn();
          if (coordsHud) coordsHud.sync();
        },
        onMove() { if (coordsHud) coordsHud.sync(); },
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

function updateContrast() {
  const { vw, vh } = renderer.size;
  const isDark = (x, y) => (solidCtrl && solidCtrl.isDark) || renderer.sampleLuminance(Math.max(0, x), Math.max(0, y)) < 0.45;
  const darkLeft = isDark(80, 30);
  const darkRight = isDark(vw - 60, 30);
  const darkBottom = isDark(vw * 0.5, vh - 40);
  navBar.updateContrast(isDark(vw - 36, vh * 0.5));
  if (solidCtrl) solidCtrl.updateContrast(isDark(vw - 50, vh - 130));
  if (titleEl) titleEl.classList.toggle('on-dark', darkLeft);
  if (coordsHud) coordsHud.updateContrast(darkLeft);
  if (depthHud) depthHud.updateContrast(darkLeft);
  if (timeBar) timeBar.updateContrast(darkBottom);
  if (liveLink) liveLink.classList.toggle('on-dark', darkRight);
  if (nsfwToggle) nsfwToggle.classList.toggle('on-dark', darkRight);
  if (contribBtn) contribBtn.classList.toggle('on-dark', darkRight);
  if (contribDrawer) contribDrawer.classList.toggle('on-dark', darkRight);
  if (accountHud) accountHud.updateContrast(darkRight);
  if (drawingsPanel) drawingsPanel.setDark(darkRight);
  crumb.updateContrast(darkLeft);
}

renderer.setContrastHandler(updateContrast);

const input = createInput(stageEl, camera, renderer, {
  readOnly: true,
  isLifted: () => Boolean(solidCtrl && solidCtrl.isLifted),
  onFree: goFree,
  onAllShapes: showAllShapes,
  onZoomOutPastEnd: (factor, isNew) => ensureSolidController().then((c) => c.pastEnd(factor, isNew)),
  onOrigin: goOrigin,
  grab: (x, y) => spaces.grab(x, y),
  canGrab: (x, y) => spaces.graspable(x, y) !== null,
  onTap(x, y) {
    const space = spaces.at(x, y);
    if (space) travel.enter(space);
  },
  onCameraChange() {
    if (coordsHud) coordsHud.sync();
    travel.look();
  },
});

let stream = null;

async function jumpTo({ x, y, z, solid, face, view, bbox }) {
  if (view) { (await ensureSolidController()).lookAt({ solid, view, x, y, z, bbox }); return; }
  const targetSolid = solid || 'flat';
  const targetFace = targetSolid === 'flat' ? 0 : (face || 0);
  if (solidState.solid !== targetSolid || solidState.faceIndex !== targetFace || (solidCtrl && solidCtrl.isLifted)) {
    await (await ensureSolidController()).openFace(targetSolid, targetFace);
  }
  camera.setView(x, y, z);
  solidState.saveCamera(camera);
  renderer.scheduleDraw(true);
  if (coordsHud) coordsHud.sync();
}

// Where the person is, as a spot to save
function hereNow() {
  if (!current) return null;
  const { solid, face } = faceInFront();
  return { canvasId: current.id, ...(spaces.here ? { mainId: spaces.here.main } : {}), solid, face, ...camera.getCoords() };
}
async function goToPlace(p) {
  if (p.home !== current.id && !await travel.goTo(p.home)) return false;
  await jumpTo(p);
  return true;
}

// "My Drawings"
async function openDrawings() {
  if (!current) return;
  const { openDrawingsPanel } = await import('./drawings-panel.js').catch(() => ({}));
  if (!openDrawingsPanel) return;
  drawingsPanel = openDrawingsPanel({
    isSignedIn: () => Boolean(accountHud && accountHud.isSignedIn()),
    getSpot: hereNow,
    onGo: goToPlace,
    onClose() { drawingsPanel = null; },
  });
  updateContrast();
}

function listen(id) {
  if (stream) stream.close();
  stream = connectEvents(id, {
    reports: (news) => { if (accountHud) accountHud.onReports(news); },
    spaces: (news) => spaces.onNews(news),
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
}

// Another canvas on the same page: the inside of a space, or what lies around it
function openCanvas(canvas, { solid, face, view }) {
  if (solidCtrl) solidCtrl.dropViews();
  solidState.setSolid(solid, null, face);
  camera.setView(view.x, view.y, view.z);
  show(canvas);
  solidState.saveCamera(camera);
  renderer.scheduleDraw(true);
  listen(canvas.id);
  syncActiveFace(true);
  navBar.setInside(Boolean(spaces.here));
  for (const fn of canvasListeners) fn(canvas);
}
function show(canvas) {
  const switched = !current || current.id !== canvas.id;
  current = canvas;
  solidState.setRootCanvas(canvas);
  spaces.setRoot(canvas);
  if (solidCtrl) solidCtrl.syncRootCanvas();
  renderer.setCanvasId(solidState.activeSheetId(), { clearCache: switched });
  if (timeBar) timeBar.setTimeRange(canvas.timeRange || null);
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
  const linked = Number(new URLSearchParams(window.location.search).get('space'));
  const inside = linked ? (await fetchCanvas(linked).catch(() => null))?.data?.canvas : null;
  const isInside = inside?.space?.main === c.id;
  if (isInside) openCanvas(inside, { solid: inside.space.solid, face: initialSolid.solid === inside.space.solid ? initialSolid.face : 0, view: camera.getCoords() }); else show(c);
  if (contribBtn && contribDrawer && contribBody) {
    let contribLoading = null;
    const ensureContrib = () => {
      if (contribPanel) return Promise.resolve(contribPanel);
      if (!contribLoading) {
        contribLoading = import('./contributors-panel.js').then(({ createContributorsPanel }) => {
          contribPanel = createContributorsPanel(contribDrawer, contribBody, {
            async onJump(target) {
              if (spaces.here && !await travel.goTo(c.id)) return;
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
  navBar.setVisible(!inSpace());
  if (coordsHud) coordsHud.sync();
  updateContrast();
  // 3D drawings show on the flat faces too, so the space part comes as soon as the page is quiet
  (window.requestIdleCallback || setTimeout)(() => ensureSolidController().then((ctrl) => ctrl.preload()), { timeout: 3000 });

  if (!isInside) listen(c.id);

  // Expose viewer handles for optional companion overlays on private routes
  window.__canvasViewer = {
    get canvas() { return current; }, // also the inside of a space
    mainCanvas: c,
    goTo: (home, view) => (current.id === home ? Promise.resolve(true) : travel.goTo(home, view)),
    onCanvasChange(fn) { canvasListeners.push(fn); },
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
  if (initialCoords && /[?&][vr]=/.test(window.location.search)) { // the open volume, or a drawing in the air
    const { openViewFromQuery } = await import('../shared/space-math.js');
    const place = openViewFromQuery(window.location.search, solidState.solid, initialCoords);
    if (place && place.view) jumpTo(place); else if (place) (await ensureSolidController()).openVolume(place);
  }
  window.dispatchEvent(new CustomEvent('canvasviewer:ready', { detail: window.__canvasViewer }));
}

window.addEventListener('resize', () => {
  renderer.resize();
  if (solidCtrl) solidCtrl.resize();
  updateContrast();
});

window.addEventListener('beforeunload', () => {
  if (timeBar) timeBar.destroy();
  if (stream) stream.close();
});

init();
