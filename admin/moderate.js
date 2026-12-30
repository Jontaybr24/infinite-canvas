// Live stroke moderation overlay for /master/canvas/:id, /mod/canvas/:id, and /admin/canvas/:id.

import { createFlaggedPanel } from './flagged-panel.js';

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

function pointSegDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function segmentHitsRect(ax, ay, bx, by, minx, miny, maxx, maxy) {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const tests = [[-dx, ax - minx], [dx, maxx - ax], [-dy, ay - miny], [dy, maxy - ay]];
  for (let i = 0; i < 4; i++) {
    const p = tests[i][0];
    const q = tests[i][1];
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return true;
}

function strokeDistanceToPoint(s, wx, wy) {
  const pts = s._pts;
  if (!pts || pts.length === 0) return Infinity;
  if (pts.length === 1) return Math.hypot(wx - pts[0].x, wy - pts[0].y);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const d = pointSegDist(wx, wy, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y);
    if (d < best) best = d;
  }
  return best;
}

function findHitsAt(strokes, wx, wy, zoom, isTouch) {
  const minTol = (isTouch ? 22 : 10) / zoom;
  const hits = [];
  for (const s of strokes) {
    const b = s._bbox;
    if (!b || wx < b.minx - minTol || wx > b.maxx + minTol || wy < b.miny - minTol || wy > b.maxy + minTol) {
      continue;
    }
    const d = strokeDistanceToPoint(s, wx, wy);
    const tol = Math.max(s.width * 0.55, minTol);
    if (d <= tol) {
      const nearCenter = d <= Math.max(minTol, s.width * 0.25) ? 0 : 1;
      const excess = Math.max(0, d - minTol * 0.4);
      hits.push({ stroke: s, nearCenter, excess });
    }
  }
  hits.sort((a, b) => (a.nearCenter - b.nearCenter)
    || (a.excess - b.excess)
    || (b.stroke.id - a.stroke.id));
  return hits.map((h) => h.stroke);
}

function strokeIntersectsBox(s, w0, w1, pad) {
  const pts = s._pts;
  if (!pts || pts.length === 0) return false;
  const minx = w0.x - pad;
  const maxx = w1.x + pad;
  const miny = w0.y - pad;
  const maxy = w1.y + pad;
  if (pts.length === 1) {
    return pts[0].x >= minx && pts[0].x <= maxx && pts[0].y >= miny && pts[0].y <= maxy;
  }
  for (let i = 1; i < pts.length; i++) {
    if (segmentHitsRect(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, minx, miny, maxx, maxy)) {
      return true;
    }
  }
  return false;
}

function findStrokesInBox(strokes, w0, w1, zoom) {
  const out = [];
  const tightCap = 10 / zoom;
  for (const s of strokes) {
    const b = s._bbox;
    if (!b || b.maxx < w0.x || b.minx > w1.x || b.maxy < w0.y || b.miny > w1.y) continue;
    if (strokeIntersectsBox(s, w0, w1, Math.min(s.width * 0.5, tightCap))) out.push(s.id);
  }
  if (out.length > 0) return out;
  for (const s of strokes) {
    const b = s._bbox;
    if (!b || b.maxx < w0.x || b.minx > w1.x || b.maxy < w0.y || b.miny > w1.y) continue;
    if (strokeIntersectsBox(s, w0, w1, Math.max(s.width * 0.5, 6 / zoom))) out.push(s.id);
  }
  return out;
}

function traceStrokeHighlight(ctx, s, camera, vw, vh, color, haloWidth, coreWidth) {
  const pts = s._pts;
  if (!pts || pts.length === 0) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (pts.length === 1) {
    const p = camera.worldToScreen(pts[0].x, pts[0].y, vw, vh);
    const r = Math.max(8, s.width * camera.zoom * 0.5 + 4);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = haloWidth;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = coreWidth;
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.beginPath();
  const p0 = camera.worldToScreen(pts[0].x, pts[0].y, vw, vh);
  ctx.moveTo(p0.x, p0.y);
  for (let i = 1; i < pts.length; i++) {
    const p = camera.worldToScreen(pts[i].x, pts[i].y, vw, vh);
    ctx.lineTo(p.x, p.y);
  }
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.lineWidth = haloWidth;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = coreWidth;
  ctx.stroke();
  ctx.restore();
}

function attachModeration({ canvas, camera, renderer, setGlintClickEnabled, setNsfwFilterEnabled }) {
  if (setGlintClickEnabled) setGlintClickEnabled(false);
  if (setNsfwFilterEnabled) setNsfwFilterEnabled(false);
  else if (renderer && typeof renderer.setNsfwFilterEnabled === 'function') {
    renderer.setNsfwFilterEnabled(false);
  }

  const selectedIds = new Set();
  const previewIds = new Set();
  const eraseSweepIds = new Set();
  const undoStack = [];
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
  let pendingSession = null; // { strokeId, count, timer }
  let flaggedPanel = null;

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
    renderer.scheduleDraw();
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
    const hits = findHitsAt(renderer.getLoadedStrokes(), w.x, w.y, camera.zoom, isTouch);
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
    for (const id of findStrokesInBox(renderer.getLoadedStrokes(), w0, w1, camera.zoom)) {
      previewIds.add(id);
    }
  }

  function drawOverlay(ctx, vw, vh) {
    const dark = renderer.sampleLuminance(vw * 0.5, Math.max(0, vh - 40)) < 0.45;
    modBar.classList.toggle('on-dark', dark);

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

  function finishPointer(e) {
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
      const hits = findHitsAt(renderer.getLoadedStrokes(), w.x, w.y, camera.zoom, downInfo.isTouch);
      const additive = multiMode || e.shiftKey || e.metaKey || e.ctrlKey;
      if (hits.length === 0) {
        if (!additive) selectedIds.clear();
        lastTap = null;
      } else if (additive) {
        const topId = hits[0].id;
        if (selectedIds.has(topId)) selectedIds.delete(topId);
        else selectedIds.add(topId);
        lastTap = null;
      } else if (lastTap && Math.hypot(sx - lastTap.x, sy - lastTap.y) <= 24 && lastTap.hits.length > 1) {
        const nextIdx = (lastTap.idx + 1) % lastTap.hits.length;
        lastTap.idx = nextIdx;
        selectedIds.clear();
        selectedIds.add(lastTap.hits[nextIdx].id);
      } else {
        lastTap = { x: sx, y: sy, hits, idx: 0 };
        selectedIds.clear();
        selectedIds.add(hits[0].id);
      }
      syncUi();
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

  sessionBtn.addEventListener('click', async (e) => {
    if (e.detail > 0) sessionBtn.blur();
    if (selectedIds.size !== 1) return;
    const [strokeId] = Array.from(selectedIds);
    if (pendingSession && pendingSession.strokeId === strokeId) {
      clearSessionConfirm();
      const res = await api(`${PORTAL_BASE}/api/strokes/remove`, 'POST', {
        canvasId: canvas.id,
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

    const cntRes = await api(`${PORTAL_BASE}/api/canvases/${canvas.id}/session-count/${strokeId}`);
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
    if (!batch || batch.length === 0) return;
    await api(`${PORTAL_BASE}/api/strokes/restore`, 'POST', { ids: batch });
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
      onJump({ x, y, z }) {
        camera.setView(x, y, z);
        renderer.scheduleDraw(true);
      },
      onDeleted(ids) {
        if (ids && ids.length > 0) {
          undoStack.push(ids);
          syncUi();
        }
      },
      onCounts({ hateCount, totalCount }) {
        flaggedBtn.textContent = hateCount > 0
          ? `Flagged (${hateCount} Hate)`
          : totalCount > 0
            ? `Flagged (${totalCount})`
            : 'Flagged';
        flaggedBtn.classList.toggle('has-hate', hateCount > 0);
      },
    });
    flaggedPanel.setCanvas(canvas.id, canvas.title);

    const toggleDrawer = (open) => {
      const next = open === undefined ? flaggedDrawer.classList.contains('hidden') : open;
      flaggedDrawer.classList.toggle('hidden', !next);
      flaggedBtn.setAttribute('aria-pressed', String(next));
      flaggedBtn.classList.toggle('active', next);
      if (next) flaggedPanel.refresh();
    };
    flaggedBtn.addEventListener('click', () => {
      toggleDrawer();
      flaggedBtn.blur();
    });
    if (flaggedClose) {
      flaggedClose.addEventListener('click', () => toggleDrawer(false));
    }
  }

  syncUi();
}

if (window.__canvasViewer) {
  attachModeration(window.__canvasViewer);
} else {
  window.addEventListener('canvasviewer:ready', (e) => attachModeration(e.detail), { once: true });
}
