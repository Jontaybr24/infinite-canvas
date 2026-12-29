// Live stroke moderation overlay for /admin/canvas/:id (open and closed canvases).

const stageEl = document.getElementById('stage');
const modBar = document.getElementById('mod-bar');
const boxBtn = document.getElementById('mod-box-btn');
const countEl = document.getElementById('mod-count');
const removeBtn = document.getElementById('mod-remove-btn');
const sessionBtn = document.getElementById('mod-session-btn');
const undoBtn = document.getElementById('mod-undo-btn');
const clearBtn = document.getElementById('mod-clear-btn');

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
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function hitTestTopmost(strokes, wx, wy, zoom) {
  const minTol = 8 / zoom;
  let best = null;
  for (const s of strokes) {
    const b = s._bbox;
    if (!b || wx < b.minx - minTol || wx > b.maxx + minTol || wy < b.miny - minTol || wy > b.maxy + minTol) {
      continue;
    }
    const pts = s._pts;
    if (!pts || pts.length === 0) continue;
    const tol = Math.max(s.width * 0.65, minTol);
    let hit = false;
    if (pts.length === 1) {
      hit = Math.hypot(wx - pts[0].x, wy - pts[0].y) <= tol;
    } else {
      for (let i = 1; i < pts.length; i++) {
        if (pointSegDist(wx, wy, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y) <= tol) {
          hit = true;
          break;
        }
      }
    }
    if (hit && (!best || s.id > best.id)) best = s;
  }
  return best;
}

function attachModeration({ canvas, camera, renderer }) {
  const selectedIds = new Set();
  const undoStack = []; // array of number[] removed batches
  let boxMode = false;
  let downScreen = null;
  let dragBox = null; // { x0, y0, x1, y1 } in screen px

  function syncUi() {
    const n = selectedIds.size;
    countEl.textContent = n === 0 ? 'Click a mark' : `${n} selected`;
    removeBtn.disabled = n === 0;
    sessionBtn.disabled = n !== 1;
    clearBtn.disabled = n === 0;
    undoBtn.disabled = undoStack.length === 0;
    boxBtn.classList.toggle('active', boxMode);
    renderer.scheduleDraw();
  }

  function drawOverlay(ctx, vw, vh) {
    const dark = renderer.sampleLuminance(vw * 0.5, Math.max(0, vh - 40)) < 0.45;
    modBar.classList.toggle('on-dark', dark);

    if (selectedIds.size > 0) {
      const strokes = renderer.getLoadedStrokes();
      ctx.save();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      for (const s of strokes) {
        if (!selectedIds.has(s.id) || !s._bbox) continue;
        const a = camera.worldToScreen(s._bbox.minx, s._bbox.miny, vw, vh);
        const b = camera.worldToScreen(s._bbox.maxx, s._bbox.maxy, vw, vh);
        ctx.strokeRect(a.x - 3, a.y - 3, Math.max(8, b.x - a.x + 6), Math.max(8, b.y - a.y + 6));
      }
      ctx.restore();
    }

    if (dragBox) {
      const x = Math.min(dragBox.x0, dragBox.x1);
      const y = Math.min(dragBox.y0, dragBox.y1);
      const w = Math.abs(dragBox.x1 - dragBox.x0);
      const h = Math.abs(dragBox.y1 - dragBox.y0);
      ctx.save();
      ctx.fillStyle = 'rgba(239, 68, 68, 0.12)';
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.5;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }
  }

  renderer.setOverlayDraw(drawOverlay);

  // Capture pointer events before input.js pan when box-selecting
  stageEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const rect = stageEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    downScreen = { x: sx, y: sy };

    if (boxMode || e.shiftKey) {
      e.stopImmediatePropagation();
      stageEl.setPointerCapture(e.pointerId);
      dragBox = { x0: sx, y0: sy, x1: sx, y1: sy };
      renderer.scheduleDraw();
    }
  }, true);

  stageEl.addEventListener('pointermove', (e) => {
    if (!dragBox) return;
    e.stopImmediatePropagation();
    const rect = stageEl.getBoundingClientRect();
    dragBox.x1 = e.clientX - rect.left;
    dragBox.y1 = e.clientY - rect.top;
    renderer.scheduleDraw();
  }, true);

  stageEl.addEventListener('pointerup', (e) => {
    const rect = stageEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const { vw, vh } = renderer.size;

    if (dragBox) {
      e.stopImmediatePropagation();
      const x0 = Math.min(dragBox.x0, dragBox.x1);
      const y0 = Math.min(dragBox.y0, dragBox.y1);
      const x1 = Math.max(dragBox.x0, dragBox.x1);
      const y1 = Math.max(dragBox.y0, dragBox.y1);
      dragBox = null;
      const w0 = camera.screenToWorld(x0, y0, vw, vh);
      const w1 = camera.screenToWorld(x1, y1, vw, vh);
      selectedIds.clear();
      for (const s of renderer.getLoadedStrokes()) {
        const b = s._bbox;
        if (b && b.maxx >= w0.x && b.minx <= w1.x && b.maxy >= w0.y && b.miny <= w1.y) {
          selectedIds.add(s.id);
        }
      }
      syncUi();
      return;
    }

    if (downScreen && Math.hypot(sx - downScreen.x, sy - downScreen.y) < 5) {
      const w = camera.screenToWorld(sx, sy, vw, vh);
      const hit = hitTestTopmost(renderer.getLoadedStrokes(), w.x, w.y, camera.zoom);
      selectedIds.clear();
      if (hit) selectedIds.add(hit.id);
      syncUi();
    }
    downScreen = null;
  }, true);

  boxBtn.addEventListener('click', () => {
    boxMode = !boxMode;
    syncUi();
  });

  clearBtn.addEventListener('click', () => {
    selectedIds.clear();
    syncUi();
  });

  removeBtn.addEventListener('click', async () => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    const res = await api('/admin/api/strokes/remove', 'POST', { ids });
    if (res.ok && res.data && res.data.removed.length > 0) {
      undoStack.push(res.data.removed);
      selectedIds.clear();
      syncUi();
    }
  });

  sessionBtn.addEventListener('click', async () => {
    if (selectedIds.size !== 1) return;
    const [strokeId] = Array.from(selectedIds);
    const cntRes = await api(`/admin/api/canvases/${canvas.id}/session-count/${strokeId}`);
    if (!cntRes.ok || !cntRes.data) return;
    const count = cntRes.data.count;
    if (!window.confirm(`Remove all ${count} marks by this visitor on this canvas?`)) return;
    const res = await api('/admin/api/strokes/remove', 'POST', {
      canvasId: canvas.id,
      bySessionOf: strokeId,
    });
    if (res.ok && res.data && res.data.removed.length > 0) {
      undoStack.push(res.data.removed);
      selectedIds.clear();
      syncUi();
    }
  });

  async function doUndo() {
    const batch = undoStack.pop();
    if (!batch || batch.length === 0) return;
    await api('/admin/api/strokes/restore', 'POST', { ids: batch });
    syncUi();
  }

  undoBtn.addEventListener('click', doUndo);
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      doUndo();
    }
  });

  syncUi();
}

if (window.__canvasViewer) {
  attachModeration(window.__canvasViewer);
} else {
  window.addEventListener('canvasviewer:ready', (e) => attachModeration(e.detail), { once: true });
}
