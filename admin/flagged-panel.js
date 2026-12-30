// Reusable Flagged Drawings & Hate Symbols Review Panel (Master & Moderator dashboards + canvas drawer).

import { formatFaceKeyLabel } from '/js/solid-state.js';

async function apiJson(url, method = 'GET', body) {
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

function reasonLabel(item) {
  if (item.reason === 'hate_symbol') return 'Hate Symbol';
  if (item.reason === 'hate_text') return 'Hate Speech';
  if (item.reason === 'text') return 'Profanity (Auto-Safe)';
  if (item.reason === 'anatomy') return 'Explicit Anatomy';
  if (item.reason === 'shape') return 'Explicit Shape';
  return 'Flagged';
}

function drawThumbnail(canvas, item) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, w, h);

  // Subtle drafting grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = 1;
  for (let x = 24; x < w; x += 24) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 24; y < h; y += 24) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const b = item.bbox;
  const strokes = item.preview || [];
  if (!b || strokes.length === 0) return;

  const pad = 14;
  const bw = Math.max(1e-4, b.maxx - b.minx);
  const bh = Math.max(1e-4, b.maxy - b.miny);
  const scale = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
  const ox = (w - bw * scale) * 0.5 - b.minx * scale;
  const oy = (h - bh * scale) * 0.5 - b.miny * scale;

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    const pts = s.pts;
    if (!pts || pts.length === 0) continue;
    ctx.save();
    ctx.globalAlpha = Math.max(0.25, Math.min(1, s.opacity ?? 1));
    ctx.strokeStyle = s.color || '#18181b';
    ctx.fillStyle = s.color || '#18181b';
    const lw = Math.max(1.5, Math.min(10, (s.width || 2) * scale));
    ctx.lineWidth = lw;
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0][0] * scale + ox, pts[0][1] * scale + oy, lw * 0.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0][0] * scale + ox, pts[0][1] * scale + oy);
      for (let j = 1; j < pts.length; j++) {
        ctx.lineTo(pts[j][0] * scale + ox, pts[j][1] * scale + oy);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}

export function createFlaggedPanel(containerEl, opts = {}) {
  const portalBase = opts.portalBase || '/master';
  const canDelete = Boolean(opts.canDelete);
  let activeCanvasId = null;
  let activeCanvasTitle = '';
  let activeTab = 'hate'; // 'hate' | 'all'
  let report = null;
  let loading = false;

  const wrap = document.createElement('div');
  wrap.className = 'flagged-panel';

  const toolbar = document.createElement('div');
  toolbar.className = 'flagged-tabs';

  const hateTab = document.createElement('button');
  hateTab.type = 'button';
  hateTab.className = 'preset-btn active';
  hateTab.textContent = 'Hate Speech & Symbols (0)';

  const allTab = document.createElement('button');
  allTab.type = 'button';
  allTab.className = 'preset-btn';
  allTab.textContent = 'NSFW Visuals (0)';

  const autoSafePill = document.createElement('span');
  autoSafePill.className = 'card-hint';
  autoSafePill.textContent = 'Profanity: Auto-Safe';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'admin-btn secondary sm';
  refreshBtn.textContent = 'Rescan';

  toolbar.append(hateTab, allTab, autoSafePill, refreshBtn);

  const listEl = document.createElement('div');
  listEl.className = 'flagged-grid';

  wrap.append(toolbar, listEl);
  containerEl.textContent = '';
  containerEl.appendChild(wrap);

  function renderList() {
    const allItems = report && Array.isArray(report.items) ? report.items : [];
    const hateItems = allItems.filter((it) => it.category === 'hate');
    const visualItems = allItems.filter((it) => it.category !== 'hate' && !it.autoSafe && it.reason !== 'text');
    const autoSafeCount = report ? (report.autoSafeCount ?? allItems.filter((it) => it.autoSafe || it.reason === 'text').length) : 0;
    const hateCount = hateItems.length;
    const totalCount = hateCount + visualItems.length;
    hateTab.textContent = `Hate Speech & Symbols (${hateCount})`;
    allTab.textContent = `NSFW Visuals (${visualItems.length})`;
    autoSafePill.textContent = autoSafeCount > 0
      ? `Profanity: ${autoSafeCount} auto-safe`
      : 'Profanity: Auto-Safe';
    hateTab.classList.toggle('active', activeTab === 'hate');
    hateTab.classList.toggle('hate-alert', hateCount > 0);
    allTab.classList.toggle('active', activeTab === 'all');

    if (opts.onCounts) opts.onCounts({ hateCount, totalCount });

    listEl.textContent = '';
    if (loading) {
      const p = document.createElement('p');
      p.className = 'flagged-empty';
      p.textContent = 'Scanning canvas…';
      listEl.appendChild(p);
      return;
    }
    if (!activeCanvasId) {
      const p = document.createElement('p');
      p.className = 'flagged-empty';
      p.textContent = 'Select a canvas to review flagged drawings.';
      listEl.appendChild(p);
      return;
    }
    const items = activeTab === 'hate' ? hateItems : visualItems;

    if (items.length === 0) {
      const p = document.createElement('p');
      p.className = 'flagged-empty';
      p.textContent = activeTab === 'hate'
        ? `No hate speech or hate symbols need inspection on "${activeCanvasTitle || `Canvas #${activeCanvasId}`}".`
        : `No explicit visual drawings flagged on "${activeCanvasTitle || `Canvas #${activeCanvasId}`}".`;
      listEl.appendChild(p);
      return;
    }

    for (const item of items) {
      const card = document.createElement('article');
      card.className = `flagged-card${item.category === 'hate' ? ' is-hate' : ''}`;

      const thumb = document.createElement('canvas');
      thumb.className = 'flagged-thumb';
      thumb.width = 200;
      thumb.height = 112;
      drawThumbnail(thumb, item);

      const meta = document.createElement('div');
      meta.className = 'flagged-meta';

      const badgeRow = document.createElement('div');
      badgeRow.className = 'flagged-badge-row';

      const badge = document.createElement('span');
      badge.className = `flagged-badge ${item.category === 'hate' ? 'hate' : 'nsfw'}`;
      badge.textContent = reasonLabel(item);

      const scoreEl = document.createElement('span');
      scoreEl.className = 'mono flagged-score';
      scoreEl.textContent = `${Math.round(item.score * 100)}% · ${item.strokeCount}m`;
      badgeRow.append(badge, scoreEl);

      if (item.face) {
        const faceTag = document.createElement('span');
        faceTag.className = 'flagged-badge face';
        faceTag.textContent = formatFaceKeyLabel(item.face);
        badgeRow.appendChild(faceTag);
      }

      const qStr = item.linkQuery
        || `?x=${encodeURIComponent(item.x)}&y=${encodeURIComponent(item.y)}&z=${encodeURIComponent(item.z)}`;
      const coordsUrl = `${portalBase}/canvas/${activeCanvasId}${qStr}`;
      const coordLink = document.createElement('a');
      coordLink.className = 'flagged-coord-link mono';
      coordLink.href = coordsUrl;
      coordLink.textContent = `X ${Math.round(item.x)} · Y ${Math.round(item.y)} · Z ${Number(item.z).toFixed(1)}`;
      if (opts.onJump) {
        coordLink.addEventListener('click', (e) => {
          e.preventDefault();
          opts.onJump({ x: item.x, y: item.y, z: item.z, item });
        });
      }

      const actions = document.createElement('div');
      actions.className = 'flagged-actions';

      const openLink = document.createElement('a');
      openLink.className = 'admin-btn secondary sm';
      openLink.href = coordsUrl;
      openLink.textContent = opts.onJump ? 'Jump' : 'Inspect';
      if (opts.onJump) {
        openLink.addEventListener('click', (e) => {
          e.preventDefault();
          opts.onJump({ x: item.x, y: item.y, z: item.z, item });
        });
      }
      actions.appendChild(openLink);

      const safeBtn = document.createElement('button');
      safeBtn.type = 'button';
      safeBtn.className = 'admin-btn secondary sm';
      safeBtn.textContent = 'Mark Safe';
      safeBtn.title = 'Mark this drawing safe permanently (persists across rescans)';
      safeBtn.addEventListener('click', async () => {
        safeBtn.disabled = true;
        safeBtn.textContent = 'Saving…';
        const res = await apiJson(`${portalBase}/api/strokes/mark-safe`, 'POST', {
          canvasId: item.canvasId || activeCanvasId,
          ids: item.strokeIds,
        });
        if (res.ok) {
          if (opts.onMarkedSafe) opts.onMarkedSafe(res.data?.safeIds || item.strokeIds);
          await refresh();
        } else {
          safeBtn.disabled = false;
          safeBtn.textContent = 'Mark Safe';
        }
      });
      actions.appendChild(safeBtn);

      if (canDelete) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'admin-btn danger sm';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', async () => {
          delBtn.disabled = true;
          delBtn.textContent = 'Deleting…';
          const res = await apiJson(`${portalBase}/api/strokes/remove`, 'POST', {
            ids: item.strokeIds,
          });
          if (res.ok) {
            if (opts.onDeleted) opts.onDeleted(res.data?.removed || item.strokeIds);
            await refresh();
          } else {
            delBtn.disabled = false;
            delBtn.textContent = 'Delete';
          }
        });
        actions.appendChild(delBtn);
      }

      meta.append(badgeRow, coordLink, actions);
      card.append(thumb, meta);
      listEl.appendChild(card);
    }
  }

  async function refresh() {
    if (!activeCanvasId) {
      report = null;
      renderList();
      return;
    }
    loading = true;
    renderList();
    const res = await apiJson(`${portalBase}/api/canvases/${activeCanvasId}/flagged`);
    loading = false;
    if (res.ok && res.data) {
      report = res.data;
      // Default to All Flagged if there are 0 hate symbols so reviewers immediately see active items
      if (report.hateCount === 0 && report.totalCount > 0 && activeTab === 'hate' && !opts.keepHateTab) {
        activeTab = 'all';
      }
    } else {
      report = null;
    }
    renderList();
  }

  hateTab.addEventListener('click', () => {
    activeTab = 'hate';
    renderList();
  });

  allTab.addEventListener('click', () => {
    activeTab = 'all';
    renderList();
  });

  refreshBtn.addEventListener('click', () => refresh());

  return {
    setCanvas(id, title = '') {
      activeCanvasId = id;
      activeCanvasTitle = title;
      refresh();
    },
    refresh,
  };
}
