// Flagged Drawings, Review Requests and Reports (Master & Moderator dashboards + canvas drawer).
// The lists change card by card, so the page never jumps while a moderator works through them.

import { buildCard } from './review-cards.js';
import { createReviewStore, describeItem, itemKey, planCards, signature } from './review-list.js';

const POLL_MS = 30_000; // new requests and reports show up without a reload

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

function el(tag, className, text = '') {
  const node = document.createElement(tag);
  if (tag === 'button') node.type = 'button';
  node.className = className;
  node.textContent = text;
  return node;
}

export function createFlaggedPanel(containerEl, opts = {}) {
  const portalBase = opts.portalBase || '/master';
  const canDelete = Boolean(opts.canDelete);
  let canvasTitle = '';
  let activeTab = 'hate'; // 'hate' | 'all' | 'reviews' | 'reports'
  let fresh = true; // nothing shown yet for this canvas
  const cards = new Map(); // key -> { node, sig } of the open tab

  const store = createReviewStore({
    api: (path, method, body) => apiJson(`${portalBase}/api${path}`, method, body),
    onDone(name, item, data) {
      if (name === 'delete' && opts.onDeleted) opts.onDeleted((data && data.removed) || item.strokeIds);
    },
  });

  const wrap = el('div', 'flagged-panel');
  const toolbar = el('div', 'flagged-tabs');
  const tabs = {};
  for (const name of ['hate', 'all', 'reviews', 'reports']) {
    tabs[name] = el('button', 'preset-btn');
    tabs[name].addEventListener('click', () => { activeTab = name; render(); });
  }
  const autoSafePill = el('span', 'card-hint');
  const refreshBtn = el('button', 'admin-btn secondary sm', 'Rescan');
  toolbar.append(...Object.values(tabs), autoSafePill, refreshBtn);
  const emptyEl = el('p', 'flagged-empty');
  const listEl = el('div', 'flagged-grid');
  wrap.append(toolbar, emptyEl, listEl);
  containerEl.textContent = '';
  containerEl.appendChild(wrap);

  function emptyText() {
    if (store.status === 'none') return 'Select a canvas to review flagged drawings.';
    if (store.status === 'loading') return 'Scanning canvas…';
    const name = canvasTitle || `Canvas #${store.canvasId}`;
    if (activeTab === 'reviews') return 'No artist is waiting for a second look.';
    if (activeTab === 'reports') return 'No reports are waiting.';
    if (store.status === 'failed') return 'Could not load the list. Press Rescan to try again.';
    return activeTab === 'hate'
      ? `No hate speech or hate symbols need inspection on "${name}".`
      : `No explicit visual drawings flagged on "${name}".`;
  }

  function renderTabs() {
    const count = Object.fromEntries(Object.keys(tabs).map((name) => [name, store.items(name).length]));
    tabs.hate.textContent = `Hate Speech & Symbols (${count.hate})`;
    tabs.all.textContent = `NSFW Visuals (${count.all})`;
    tabs.reviews.textContent = `Review Requests (${count.reviews})`;
    tabs.reports.textContent = `Reports (${count.reports})`;
    autoSafePill.textContent = store.autoSafe > 0 ? `Profanity: ${store.autoSafe} auto-safe` : 'Profanity: Auto-Safe';
    for (const name of Object.keys(tabs)) {
      tabs[name].classList.toggle('active', activeTab === name);
      tabs[name].setAttribute('aria-pressed', String(activeTab === name));
    }
    tabs.hate.classList.toggle('hate-alert', count.hate > 0);
    tabs.reviews.classList.toggle('has-requests', count.reviews > 0);
    tabs.reports.classList.toggle('has-requests', count.reports > 0);
    if (opts.onCounts) opts.onCounts({ hateCount: count.hate, totalCount: count.hate + count.all, reviewCount: count.reviews, reportCount: count.reports });
  }

  // Only the cards that changed are touched. A card that leaves hands the keyboard to the one after it.
  function renderList() {
    const items = store.items(activeTab);
    const { drop, add } = planCards(new Map([...cards].map(([key, c]) => [key, c.sig])), items);
    let focusAt = -1;
    for (const key of drop) {
      const { node } = cards.get(key);
      if (node.contains(document.activeElement) || node.dataset.acted) focusAt = [...listEl.children].indexOf(node);
      node.remove();
      cards.delete(key);
    }
    for (const item of add) cards.set(itemKey(item), { node: cardFor(item), sig: signature(item) });
    items.forEach((item, i) => {
      const { node } = cards.get(itemKey(item));
      if (listEl.children[i] !== node) listEl.insertBefore(node, listEl.children[i] || null);
    });
    emptyEl.textContent = emptyText();
    emptyEl.classList.toggle('hidden', items.length > 0);
    if (focusAt < 0 || (document.activeElement && document.activeElement !== document.body)) return;
    const next = listEl.children[Math.min(focusAt, listEl.children.length - 1)];
    (next ? next.querySelector('.flagged-actions a') : tabs[activeTab]).focus({ preventScroll: true });
  }

  function render() {
    // Start where there is something to see, but never change the tab under a working moderator
    if (fresh && store.status === 'ready') {
      fresh = false;
      if (store.items('hate').length === 0 && activeTab === 'hate') {
        activeTab = ['all', 'reports', 'reviews'].find((t) => store.items(t).length > 0) || 'hate';
      }
    }
    renderTabs();
    renderList();
  }

  function cardFor(item) {
    const action = (label, name, extra = {}) => ({
      label,
      busy: name === 'delete' ? 'Deleting…' : 'Saving…',
      ...extra,
      async run() {
        const card = cards.get(itemKey(item));
        if (card) card.node.dataset.acted = '1';
        const res = await store.act(name, item);
        if (card) delete card.node.dataset.acted;
        return res.ok || res.gone;
      },
    });
    const actions = [];
    if (item.reviewId) {
      actions.push(action('Show Again', 'approve', { title: 'Make this drawing visible in Safe Mode' }));
      actions.push(action('Keep Hidden', 'deny', { title: 'Safe Mode keeps hiding this drawing' }));
    } else if (item.reportId) {
      actions.push(action(item.hidden === 'all' ? 'Keep Hidden' : 'Hide', 'hide', { title: 'Safe Mode hides this drawing' }));
      actions.push(action('Dismiss', 'dismiss', { title: 'Nothing wrong with it. The report goes away.' }));
    } else {
      actions.push(action('Mark Safe', 'safe', { title: 'Mark this drawing safe permanently (persists across rescans)' }));
    }
    if (canDelete && !item.reviewId) actions.push(action('Delete', 'delete', { danger: true }));
    return buildCard(item, {
      portalBase,
      canvasId: store.canvasId,
      onJump: opts.onJump,
      note: item.reviewId || item.reportId ? describeItem(item) : '',
      notes: item.notes,
      actions,
    });
  }

  store.onChange(render);
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    refreshBtn.textContent = 'Scanning…';
    await store.refresh();
    refreshBtn.disabled = false;
    refreshBtn.textContent = 'Rescan';
  });
  setInterval(() => {
    if (store.status !== 'none' && !document.hidden) store.refresh({ flagged: store.status !== 'ready' });
  }, POLL_MS);
  render();

  return {
    store,
    setCanvas(id, title = '') {
      canvasTitle = title;
      if (id !== store.canvasId) fresh = true;
      store.setCanvas(id);
    },
    refresh: () => store.refresh(),
    showReports() { activeTab = 'reports'; fresh = false; render(); },
  };
}
