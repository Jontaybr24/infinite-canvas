// Reusable Flagged Drawings & Hate Symbols Review Panel (Master & Moderator dashboards + canvas drawer).

import { buildCard } from './review-cards.js';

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

export function createFlaggedPanel(containerEl, opts = {}) {
  const portalBase = opts.portalBase || '/master';
  const canDelete = Boolean(opts.canDelete);
  let activeCanvasId = null;
  let activeCanvasTitle = '';
  let activeTab = 'hate'; // 'hate' | 'all' | 'reviews'
  let report = null;
  let reviews = [];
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

  const reviewTab = document.createElement('button');
  reviewTab.type = 'button';
  reviewTab.className = 'preset-btn';

  const autoSafePill = document.createElement('span');
  autoSafePill.className = 'card-hint';
  autoSafePill.textContent = 'Profanity: Auto-Safe';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'admin-btn secondary sm';
  refreshBtn.textContent = 'Rescan';

  toolbar.append(hateTab, allTab, reviewTab, autoSafePill, refreshBtn);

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
    reviewTab.textContent = `Review Requests (${reviews.length})`;
    reviewTab.classList.toggle('active', activeTab === 'reviews');
    reviewTab.classList.toggle('has-requests', reviews.length > 0);

    if (opts.onCounts) opts.onCounts({ hateCount, totalCount, reviewCount: reviews.length });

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
    if (activeTab === 'reviews') {
      for (const item of reviews) listEl.appendChild(reviewCard(item));
      if (reviews.length === 0) {
        const p = document.createElement('p');
        p.className = 'flagged-empty';
        p.textContent = 'No artist is waiting for a second look.';
        listEl.appendChild(p);
      }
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

    for (const item of items) listEl.appendChild(flaggedCard(item));
  }

  async function act(path, body, onDone) {
    const res = await apiJson(`${portalBase}${path}`, 'POST', body);
    if (!res.ok && res.status !== 409) return false; // 409: another moderator was faster
    if (onDone) onDone(res.data);
    await refresh();
    return true;
  }

  function flaggedCard(item) {
    const canvasId = item.canvasId || activeCanvasId;
    const actions = [{
      label: 'Mark Safe',
      busy: 'Saving…',
      title: 'Mark this drawing safe permanently (persists across rescans)',
      run: () => act('/api/strokes/mark-safe', { canvasId, ids: item.strokeIds }, (data) => {
        if (opts.onMarkedSafe) opts.onMarkedSafe(data?.safeIds || item.strokeIds);
      }),
    }];
    if (canDelete) {
      actions.push({
        label: 'Delete',
        busy: 'Deleting…',
        danger: true,
        run: () => act('/api/strokes/remove', { ids: item.strokeIds }, (data) => {
          if (opts.onDeleted) opts.onDeleted(data?.removed || item.strokeIds);
        }),
      });
    }
    return buildCard(item, { portalBase, canvasId: activeCanvasId, onJump: opts.onJump, actions });
  }

  function reviewCard(item) {
    const answer = (decision) => () => act(`/api/reviews/${item.reviewId}`, { decision });
    return buildCard(item, {
      portalBase,
      canvasId: activeCanvasId,
      onJump: opts.onJump,
      note: 'The artist asks for a second look.',
      actions: [
        { label: 'Show Again', busy: 'Saving…', title: 'Make this drawing visible in Safe Mode', run: answer('approve') },
        { label: 'Keep Hidden', busy: 'Saving…', title: 'Safe Mode keeps hiding this drawing', run: answer('deny') },
      ],
    });
  }

  async function refresh() {
    if (!activeCanvasId) {
      report = null;
      renderList();
      return;
    }
    loading = true;
    renderList();
    const base = `${portalBase}/api/canvases/${activeCanvasId}`;
    const [res, asked] = await Promise.all([apiJson(`${base}/flagged`), apiJson(`${base}/reviews`)]);
    loading = false;
    reviews = asked.ok && asked.data ? asked.data.reviews : [];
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

  reviewTab.addEventListener('click', () => {
    activeTab = 'reviews';
    renderList();
  });

  refreshBtn.addEventListener('click', () => refresh());

  // New requests show up without a reload.
  setInterval(async () => {
    if (!activeCanvasId || loading || document.hidden) return;
    const id = activeCanvasId;
    const asked = await apiJson(`${portalBase}/api/canvases/${id}/reviews`).catch(() => null);
    if (!asked || !asked.ok || id !== activeCanvasId) return;
    const before = reviews.map((x) => x.reviewId).join();
    reviews = asked.data.reviews;
    if (before !== reviews.map((x) => x.reviewId).join()) renderList();
  }, 30_000);

  return {
    setCanvas(id, title = '') {
      activeCanvasId = id;
      activeCanvasTitle = title;
      refresh();
    },
    refresh,
  };
}
