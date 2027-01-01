// Live stroke moderation overlay for /master/canvas/:id, /mod/canvas/:id, and /admin/canvas/:id.

import { createFlaggedPanel } from './flagged-panel.js';
import { createInspectBar } from './inspect-bar.js';
import { createSpacesPanel } from './spaces-panel.js';
import { findHitsAt, findStrokesInBox, traceStrokeHighlight } from './mod-hit.js';

const PORTAL_BASE = window.location.pathname.startsWith('/mod')
  ? '/mod'
  : window.location.pathname.startsWith('/master')
    ? '/master'
    : '/admin';
const IS_MASTER_PORTAL = PORTAL_BASE !== '/mod';

const stageEl = document.getElementById('stage');
const modBar = document.getElementById('mod-bar');
const eraseBtn = document.getElementById('mod-erase-btn');
const boxBtn = document.getElementById('mod-box-btn');
const multiBtn = document.getElementById('mod-multi-btn');
const nextBtn = document.getElementById('mod-next-btn');
const countEl = document.getElementById('mod-count');
const removeBtn = document.getElementById('mod-remove-btn');
const sessionBtn = document.getElementById('mod-session-btn');
const undoBtn = document.getElementById('mod-undo-btn');
const wholeBtn = document.getElementById('mod-whole-btn');
const nsfwBtn = document.getElementById('mod-nsfw-btn');
const safeBtn = document.getElementById('mod-safe-btn');
const clearBtn = document.getElementById('mod-clear-btn');
const flaggedBtn = document.getElementById('mod-flagged-btn');
const flaggedDrawer = document.getElementById('mod-flagged-drawer');
const flaggedClose = document.getElementById('mod-flagged-close');
const flaggedBody = document.getElementById('mod-flagged-body');

async function api(url, method = 'GET', body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { ok: res.ok, status: res.status, data };
}

function attachModeration(viewer) {
  const { mainCanvas: canvas, camera, renderer, onFaceChange, setGlintClickEnabled, setNsfwFilterEnabled } = viewer;
  if (setGlintClickEnabled) setGlintClickEnabled(false);
  // Off at first, so a moderator sees what may need work; the button shows what Safe Mode visitors see.
  let safeView = false;
  const applySafeView = () => {
    if (setNsfwFilterEnabled) setNsfwFilterEnabled(safeView);
    else if (renderer && typeof renderer.setNsfwFilterEnabled === 'function') renderer.setNsfwFilterEnabled(safeView);
  };
  applySafeView();
  const visibleStrokes = () => {
    const all = renderer.getLoadedStrokes();
    return safeView ? all.filter((s) => !s.f) : all;
  };
  const isLifted = () => Boolean(viewer.solidCtrl && viewer.solidCtrl.isLifted);
  const space = () => (viewer.solidCtrl && viewer.solidCtrl.isFocused ? viewer.solidCtrl : null); // one shape in front

  const selectedIds = new Set();
  const previewIds = new Set();
  const eraseSweepIds = new Set();
  const undoStack = []; // lists of removed ids, or { nsfw: ids }
  const activePointers = new Map();

  let eraseMode = false;
  let erasingActive = false;
  let eraserCursor = null; // { sx, sy, r } | null
  let boxMode = false;
  let multiMode = false;
  let hadMultiTouch = false;
  let downInfo = null;
  let dragBox = null;
  let lastTap = null; // { x, y, hits: stroke[], idx: number }
  let drawing = null; // { part, ids } of the marks that "Whole Drawing" just selected, when there are more around them
  let pendingSession = null; // { strokeId, count, timer }
  let flaggedPanel = null;
  let inspectBar = null;

  function syncUi() {
    const n = selectedIds.size;
    if (erasingActive) {
      countEl.textContent = eraseSweepIds.size > 0
        ? `Erasing ${eraseSweepIds.size}…`
        : 'Sweep marks to erase';
    } else if (dragBox) {
      countEl.textContent = `${previewIds.size} in box`;
    } else if (eraseMode) {
      countEl.textContent = 'Eraser active — drag to erase';
    } else if (n === 0) {
      countEl.textContent = boxMode ? 'Drag a box' : 'Tap a mark';
    } else {
      countEl.textContent = `${n} selected`;
    }
    removeBtn.disabled = n === 0;
    sessionBtn.disabled = n !== 1;
    clearBtn.disabled = n === 0;
    if (drawing && (n !== drawing.part.length || !drawing.part.every((id) => selectedIds.has(id)))) drawing = null;
    wholeBtn.disabled = n !== 1 && !drawing;
    wholeBtn.textContent = drawing ? 'More Around It' : 'Whole Drawing';
    nsfwBtn.disabled = n === 0;
    safeBtn.textContent = safeView ? 'Safe: On' : 'Safe: Off';
    safeBtn.setAttribute('aria-pressed', String(safeView));
    safeBtn.classList.toggle('active', safeView);
    undoBtn.disabled = undoStack.length === 0;
    if (eraseBtn) {
      eraseBtn.classList.toggle('active', eraseMode);
      eraseBtn.setAttribute('aria-pressed', String(eraseMode));
    }
    boxBtn.classList.toggle('active', boxMode);
    boxBtn.setAttribute('aria-pressed', String(boxMode));
    multiBtn.classList.toggle('active', multiMode);
    multiBtn.setAttribute('aria-pressed', String(multiMode));
    stageEl.style.cursor = eraseMode ? 'cell' : '';

    const canCycle = Boolean(lastTap && lastTap.hits.length > 1 && !multiMode && n === 1);
    nextBtn.classList.toggle('hidden', !canCycle);
    if (canCycle) {
      nextBtn.textContent = `Next ${lastTap.idx + 1}/${lastTap.hits.length}`;
    }
    if (n !== 1 || (pendingSession && !selectedIds.has(pendingSession.strokeId))) {
      clearSessionConfirm();
    }
    if (viewer.solidCtrl) {
      viewer.solidCtrl.setTapHandler(tapInSpace);
      viewer.solidCtrl.setPicked(selectedIds);
    }
    renderer.scheduleDraw();
  }

  // Beside a shape in front a tap selects a mark of the 3D brush; a tap beside every mark opens a face as usual.
  function tapInSpace(sx, sy, e) {
    const hits = space().marksAtScreen(sx, sy, e.pointerType === 'touch').map((id) => ({ id }));
    if (hits.length === 0) {
      if (selectedIds.size === 0) return false;
      selectedIds.clear();
      lastTap = null;
      syncUi();
      return true;
    }
    pickFrom(hits, sx, sy, multiMode || e.shiftKey || e.metaKey || e.ctrlKey);
    return true;
  }

  function clearSessionConfirm() {
    if (pendingSession) {
      clearTimeout(pendingSession.timer);
      pendingSession = null;
    }
    sessionBtn.classList.remove('confirming');
    sessionBtn.textContent = 'All by visitor';
  }

  function sweepEraseAt(sx, sy, isTouch) {
    const radiusPx = isTouch ? 26 : 18;
    eraserCursor = { sx, sy, r: radiusPx };
    const { vw, vh } = renderer.size;
    const w = camera.screenToWorld(sx, sy, vw, vh);
    const hits = findHitsAt(visibleStrokes(), w.x, w.y, camera.zoom, isTouch);
    for (const h of hits) eraseSweepIds.add(h.id);
  }

  function updateBoxPreview() {
    previewIds.clear();
    if (!dragBox) return;
    const { vw, vh } = renderer.size;
    const x0 = Math.min(dragBox.x0, dragBox.x1);
    const y0 = Math.min(dragBox.y0, dragBox.y1);
    const x1 = Math.max(dragBox.x0, dragBox.x1);
    const y1 = Math.max(dragBox.y0, dragBox.y1);
    const w0 = camera.screenToWorld(x0, y0, vw, vh);
    const w1 = camera.screenToWorld(x1, y1, vw, vh);
    for (const id of findStrokesInBox(visibleStrokes(), w0, w1, camera.zoom)) {
      previewIds.add(id);
    }
  }

  const topLinks = [...document.querySelectorAll('.top-nav .nav-link')];
  function paintContrast() {
    const { vw, vh } = renderer.size;
    const isDark = (x, y) => Boolean(viewer.solidCtrl && viewer.solidCtrl.isDark) || renderer.sampleLuminance(x, Math.max(0, y)) < 0.45;
    const darkTop = isDark(vw - 60, 30);
    modBar.classList.toggle('on-dark', isDark(vw * 0.5, vh - 40));
    for (const el of topLinks) el.classList.toggle('on-dark', darkTop);
  }

  function drawOverlay(ctx, vw, vh) {
    paintContrast();
    if (inspectBar) inspectBar.paint(ctx, vw, vh);

    if (selectedIds.size > 0 || previewIds.size > 0 || eraseSweepIds.size > 0) {
      const strokes = renderer.getLoadedStrokes();
      for (const s of strokes) {
        if (eraseSweepIds.has(s.id)) {
          traceStrokeHighlight(ctx, s, camera, vw, vh, '#f43f5e', 7, 3.2);
        } else if (selectedIds.has(s.id)) {
          traceStrokeHighlight(ctx, s, camera, vw, vh, '#ef4444', 6, 2.8);
        } else if (previewIds.has(s.id)) {
          traceStrokeHighlight(ctx, s, camera, vw, vh, '#f59e0b', 5, 2.2);
        }
      }
    }

    if (eraserCursor && eraseMode) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(eraserCursor.sx, eraserCursor.sy, eraserCursor.r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(244, 63, 94, 0.18)';
      ctx.fill();
      ctx.strokeStyle = '#f43f5e';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.stroke();
      ctx.restore();
    }

    if (dragBox) {
      const x = Math.min(dragBox.x0, dragBox.x1);
      const y = Math.min(dragBox.y0, dragBox.y1);
      const w = Math.abs(dragBox.x1 - dragBox.x0);
      const h = Math.abs(dragBox.y1 - dragBox.y0);
      ctx.save();
      ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 4]);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }
  }

  renderer.setOverlayDraw(drawOverlay);

  stageEl.addEventListener('pointerdown', (e) => {
    if (isLifted()) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const rect = stageEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    activePointers.set(e.pointerId, { x: sx, y: sy });

    // Never block 2-finger pinch/pan on mobile
    if (activePointers.size >= 2) {
      hadMultiTouch = true;
      downInfo = null;
      if (erasingActive) {
        erasingActive = false;
        eraseSweepIds.clear();
        syncUi();
      }
      if (dragBox) {
        dragBox = null;
        previewIds.clear();
        syncUi();
      }
      return;
    }

    hadMultiTouch = false;
    downInfo = { x: sx, y: sy, isTouch: e.pointerType === 'touch', pointerId: e.pointerId };

    if (eraseMode) {
      e.stopImmediatePropagation();
      stageEl.setPointerCapture(e.pointerId);
      erasingActive = true;
      eraseSweepIds.clear();
      sweepEraseAt(sx, sy, e.pointerType === 'touch');
      syncUi();
      return;
    }

    if (boxMode || e.shiftKey) {
      e.stopImmediatePropagation();
      stageEl.setPointerCapture(e.pointerId);
      dragBox = { x0: sx, y0: sy, x1: sx, y1: sy, additive: multiMode || e.shiftKey };
      previewIds.clear();
      syncUi();
    }
  }, true);

  stageEl.addEventListener('pointermove', (e) => {
    if (isLifted()) return;
    const rect = stageEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (erasingActive && activePointers.size < 2) {
      e.stopImmediatePropagation();
      sweepEraseAt(sx, sy, e.pointerType === 'touch');
      syncUi();
      return;
    }
    if (eraseMode && !erasingActive && activePointers.size === 0) {
      eraserCursor = { sx, sy, r: e.pointerType === 'touch' ? 26 : 18 };
      renderer.scheduleDraw();
    }
    if (!dragBox || activePointers.size >= 2) return;
    e.stopImmediatePropagation();
    dragBox.x1 = sx;
    dragBox.y1 = sy;
    updateBoxPreview();
    syncUi();
  }, true);

  stageEl.addEventListener('pointerleave', () => {
    if (eraserCursor && !erasingActive) {
      eraserCursor = null;
      renderer.scheduleDraw();
    }
  });

  async function commitEraseSweep() {
    const ids = Array.from(eraseSweepIds);
    eraseSweepIds.clear();
    erasingActive = false;
    if (ids.length === 0) {
      syncUi();
      return;
    }
    const res = await api(`${PORTAL_BASE}/api/strokes/remove`, 'POST', { ids });
    if (res.ok && res.data && res.data.removed.length > 0) {
      undoStack.push(res.data.removed);
      for (const id of res.data.removed) selectedIds.delete(id);
      if (flaggedPanel) flaggedPanel.refresh();
    }
    syncUi();
  }

  // Tapping the same spot again walks through the marks that lie there.
  function pickFrom(hits, sx, sy, additive) {
    if (hits.length === 0) {
      if (!additive) selectedIds.clear();
      lastTap = null;
    } else if (additive) {
      const topId = hits[0].id;
      if (selectedIds.has(topId)) selectedIds.delete(topId);
      else selectedIds.add(topId);
      lastTap = null;
    } else if (lastTap && Math.hypot(sx - lastTap.x, sy - lastTap.y) <= 24 && lastTap.hits.length > 1) {
      lastTap.idx = (lastTap.idx + 1) % lastTap.hits.length;
      selectedIds.clear();
      selectedIds.add(lastTap.hits[lastTap.idx].id);
    } else {
      lastTap = { x: sx, y: sy, hits, idx: 0 };
      selectedIds.clear();
      selectedIds.add(hits[0].id);
    }
    syncUi();
  }

  function finishPointer(e) {
    if (isLifted() && !activePointers.has(e.pointerId)) return;
    activePointers.delete(e.pointerId);
    const rect = stageEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const { vw, vh } = renderer.size;

    if (erasingActive) {
      e.stopImmediatePropagation();
      if (e.type === 'pointercancel') {
        erasingActive = false;
        eraseSweepIds.clear();
        syncUi();
      } else {
        commitEraseSweep();
      }
      downInfo = null;
      if (activePointers.size === 0) hadMultiTouch = false;
      return;
    }

    if (dragBox) {
      e.stopImmediatePropagation();
      updateBoxPreview();
      if (!dragBox.additive) selectedIds.clear();
      for (const id of previewIds) selectedIds.add(id);
      dragBox = null;
      previewIds.clear();
      lastTap = null;
      syncUi();
      if (activePointers.size === 0) hadMultiTouch = false;
      return;
    }

    const driftMax = downInfo && downInfo.isTouch ? 14 : 6;
    if (!hadMultiTouch && downInfo && downInfo.pointerId === e.pointerId
      && Math.hypot(sx - downInfo.x, sy - downInfo.y) <= driftMax) {
      const w = camera.screenToWorld(sx, sy, vw, vh);
      const hits = findHitsAt(visibleStrokes(), w.x, w.y, camera.zoom, downInfo.isTouch);
      pickFrom(hits, sx, sy, multiMode || e.shiftKey || e.metaKey || e.ctrlKey);
    }
    downInfo = null;
    if (activePointers.size === 0) hadMultiTouch = false;
  }

  stageEl.addEventListener('pointerup', finishPointer, true);
  stageEl.addEventListener('pointercancel', finishPointer, true);

  if (eraseBtn) {
    eraseBtn.addEventListener('click', (e) => {
      if (e.detail > 0) eraseBtn.blur();
      eraseMode = !eraseMode;
      if (eraseMode) boxMode = false;
      else eraserCursor = null;
      syncUi();
    });
  }

  boxBtn.addEventListener('click', (e) => {
    if (e.detail > 0) boxBtn.blur();
    boxMode = !boxMode;
    if (boxMode) {
      eraseMode = false;
      eraserCursor = null;
    }
    syncUi();
  });

  multiBtn.addEventListener('click', (e) => {
    if (e.detail > 0) multiBtn.blur();
    multiMode = !multiMode;
    syncUi();
  });

  nextBtn.addEventListener('click', (e) => {
    if (e.detail > 0) nextBtn.blur();
    if (!lastTap || lastTap.hits.length < 2) return;
    lastTap.idx = (lastTap.idx + 1) % lastTap.hits.length;
    selectedIds.clear();
    selectedIds.add(lastTap.hits[lastTap.idx].id);
    syncUi();
  });

  clearBtn.addEventListener('click', (e) => {
    if (e.detail > 0) clearBtn.blur();
    selectedIds.clear();
    lastTap = null;
    clearSessionConfirm();
    syncUi();
  });

  removeBtn.addEventListener('click', async (e) => {
    if (e.detail > 0) removeBtn.blur();
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    const res = await api(`${PORTAL_BASE}/api/strokes/remove`, 'POST', { ids });
    if (res.ok && res.data && res.data.removed.length > 0) {
      undoStack.push(res.data.removed);
      selectedIds.clear();
      lastTap = null;
      if (flaggedPanel) flaggedPanel.refresh();
      syncUi();
    }
  });

  safeBtn.addEventListener('click', () => {
    safeBtn.blur();
    safeView = !safeView;
    applySafeView();
    selectedIds.clear();
    lastTap = null;
    syncUi();
  });

  wholeBtn.addEventListener('click', async () => {
    wholeBtn.blur();
    // First what holds together with the mark, then everything by the same hand close by
    if (drawing) {
      for (const id of drawing.ids) selectedIds.add(id);
      drawing = null;
    } else {
      if (selectedIds.size !== 1) return;
      const [strokeId] = selectedIds;
      const res = await api(`${PORTAL_BASE}/api/strokes/${strokeId}/drawing`);
      if (!res.ok || !res.data || selectedIds.size !== 1 || !selectedIds.has(strokeId)) return;
      const { part, ids } = res.data;
      const marks = part.length > 1 ? part : ids;
      for (const id of marks) selectedIds.add(id);
      drawing = ids.length > marks.length ? res.data : null;
    }
    lastTap = null;
    syncUi();
  });

  nsfwBtn.addEventListener('click', async () => {
    nsfwBtn.blur();
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    const res = await api(`${PORTAL_BASE}/api/strokes/mark-nsfw`, 'POST', { canvasId: viewer.canvas.id, ids });
    if (!res.ok || !res.data || res.data.ids.length === 0) return;
    undoStack.push({ nsfw: res.data.ids, canvasId: viewer.canvas.id });
    selectedIds.clear();
    lastTap = null;
    if (flaggedPanel) flaggedPanel.refresh();
    syncUi();
    countEl.textContent = `${res.data.ids.length} hidden in Safe Mode`;
  });

  sessionBtn.addEventListener('click', async (e) => {
    if (e.detail > 0) sessionBtn.blur();
    if (selectedIds.size !== 1) return;
    const [strokeId] = Array.from(selectedIds);
    if (pendingSession && pendingSession.strokeId === strokeId) {
      clearSessionConfirm();
      const res = await api(`${PORTAL_BASE}/api/strokes/remove`, 'POST', {
        canvasId: viewer.canvas.id,
        bySessionOf: strokeId,
      });
      if (res.ok && res.data && res.data.removed.length > 0) {
        undoStack.push(res.data.removed);
        selectedIds.clear();
        lastTap = null;
        if (flaggedPanel) flaggedPanel.refresh();
        syncUi();
      }
      return;
    }

    const cntRes = await api(`${PORTAL_BASE}/api/canvases/${viewer.canvas.id}/session-count/${strokeId}`);
    if (!cntRes.ok || !cntRes.data) return;
    const count = cntRes.data.count;
    clearSessionConfirm();
    sessionBtn.classList.add('confirming');
    sessionBtn.textContent = `Confirm ${count}?`;
    pendingSession = {
      strokeId,
      count,
      timer: setTimeout(clearSessionConfirm, 5000),
    };
  });

  async function doUndo() {
    const batch = undoStack.pop();
    if (!batch) return;
    if (batch.nsfw) await api(`${PORTAL_BASE}/api/strokes/mark-safe`, 'POST', { canvasId: batch.canvasId, ids: batch.nsfw });
    else await api(`${PORTAL_BASE}/api/strokes/restore`, 'POST', { ids: batch });
    if (inspectBar && !batch.nsfw) inspectBar.restored(batch);
    if (flaggedPanel) flaggedPanel.refresh();
    syncUi();
  }

  undoBtn.addEventListener('click', (e) => {
    if (e.detail > 0) undoBtn.blur();
    doUndo();
  });

  window.addEventListener('keydown', (e) => {
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      doUndo();
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      eraseMode = !eraseMode;
      if (eraseMode) boxMode = false;
      else eraserCursor = null;
      syncUi();
    }
  });

  if (flaggedBtn && flaggedDrawer && flaggedBody) {
    flaggedPanel = createFlaggedPanel(flaggedBody, {
      portalBase: PORTAL_BASE,
      canDelete: IS_MASTER_PORTAL,
      onJump({ item }) {
        if (window.innerWidth <= 760) toggleDrawer(false); // there the drawer covers the canvas
        inspectBar.open(item);
      },
      onDeleted(ids) {
        if (ids && ids.length > 0) {
          undoStack.push(ids);
          syncUi();
        }
      },
      onCounts({ hateCount, totalCount, reviewCount, reportCount }) {
        const parts = [];
        if (hateCount > 0) parts.push(`${hateCount} Hate`);
        else if (totalCount > 0) parts.push(String(totalCount));
        if (reviewCount > 0) parts.push(`${reviewCount} to Review`);
        if (reportCount > 0) parts.push(`${reportCount} Reported`);
        flaggedBtn.textContent = parts.length > 0 ? `Flagged (${parts.join(', ')})` : 'Flagged';
        flaggedBtn.classList.toggle('has-hate', hateCount > 0);
      },
    });
    const spaces = createSpacesPanel({
      btn: document.getElementById('mod-spaces-btn'), drawer: document.getElementById('mod-spaces-drawer'),
      body: document.getElementById('mod-spaces-body'), closeBtn: document.getElementById('mod-spaces-close'),
      canvasId: canvas.id, viewer, base: PORTAL_BASE, api, onOpen: () => toggleDrawer(false),
    });
    inspectBar = createInspectBar({ store: flaggedPanel.store, viewer, canDelete: IS_MASTER_PORTAL, bottomEl: modBar });
    flaggedPanel.setCanvas(canvas.id, canvas.title);

    const toggleDrawer = (open) => {
      const next = open === undefined ? flaggedDrawer.classList.contains('hidden') : open;
      flaggedDrawer.classList.toggle('hidden', !next);
      document.body.classList.toggle('drawer-open', next);
      flaggedBtn.setAttribute('aria-pressed', String(next));
      flaggedBtn.classList.toggle('active', next);
      if (next) flaggedPanel.refresh();
    };
    flaggedBtn.addEventListener('click', () => {
      spaces.close();
      toggleDrawer();
      flaggedBtn.blur();
    });
    if (window.location.hash === '#reports') { flaggedPanel.showReports(); toggleDrawer(true); } // from a notification or the menu
    if (flaggedClose) {
      flaggedClose.addEventListener('click', () => toggleDrawer(false));
    }
  }

  viewer.onLiftedChange(() => { paintContrast(); syncUi(); });
  if (onFaceChange) {
    onFaceChange(() => { // also after going into a space or out of one
      selectedIds.clear();
      previewIds.clear();
      lastTap = null;
      dragBox = null;
      clearSessionConfirm();
      syncUi();
    });
  }

  syncUi();
}

if (window.__canvasViewer) {
  attachModeration(window.__canvasViewer);
} else {
  window.addEventListener('canvasviewer:ready', (e) => attachModeration(e.detail), { once: true });
}
