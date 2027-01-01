// The bar over the canvas for the drawing a moderator inspects: what it is, the answers that fit, the one
// before and the one after, and an X. Opened by "Jump" in the drawer or by a link (?…&review=12).

import { buttonsFor, describeItem, fitView, itemKey, kindOf, reasonLabel, tabOf } from './review-list.js';

const TITLES = { review: 'Review Request', report: 'Report', flag: 'Hidden Drawing' };
const HIDDEN_TEXT = { all: 'Hidden in Safe Mode', some: 'Partly Hidden', none: 'Visible' };
const RESULTS = {
  approve: 'Approved. Everybody sees it again.',
  deny: 'Denied. It stays hidden in Safe Mode.',
  hide: 'Hidden in Safe Mode.',
  dismiss: 'Report dismissed.',
  safe: 'Marked safe. Everybody sees it.',
  nsfw: 'Hidden in Safe Mode.',
  delete: 'Deleted. Undo brings it back.',
};
const HIDDEN_AFTER = { approve: 'none', safe: 'none', deny: 'all', hide: 'all', nsfw: 'all' };
const LINK_KINDS = { review: 'reviews', report: 'reports', flag: null };

function el(tag, className, text = '') {
  const node = document.createElement(tag);
  if (tag === 'button') node.type = 'button';
  node.className = className;
  node.textContent = text;
  return node;
}

export function createInspectBar({ store, viewer, canDelete, bottomEl }) {
  const { camera, renderer, solidState } = viewer;
  // One entry per drawing gone through: { key, item, hidden, done, deleted, busy, text }
  let queue = [];
  let at = -1;
  let tab = 'hate';

  const bar = el('section', 'inspect-bar hidden');
  bar.setAttribute('aria-label', 'Drawing under review');
  bar.tabIndex = -1;
  const head = el('div', 'inspect-head');
  const title = el('strong', 'inspect-title');
  const state = el('span', 'inspect-state');
  const pos = el('span', 'inspect-pos');
  const prevBtn = el('button', 'inspect-icon', '‹');
  const nextBtn = el('button', 'inspect-icon', '›');
  const closeBtn = el('button', 'inspect-icon', '×');
  for (const [b, label] of [[prevBtn, 'Previous Drawing'], [nextBtn, 'Next Drawing'], [closeBtn, 'Close']]) { b.setAttribute('aria-label', label); b.title = label; }
  head.append(title, pos, prevBtn, nextBtn, closeBtn);
  const line = el('div', 'inspect-line');
  const what = el('span', 'inspect-text');
  line.append(state, what);
  const notes = el('div', 'inspect-notes');
  const result = el('p', 'inspect-result');
  result.setAttribute('role', 'status');
  const row = el('div', 'inspect-actions');
  bar.append(head, line, notes, result, row);
  document.body.appendChild(bar);

  const isOpen = () => !bar.classList.contains('hidden');
  const entryFor = (item) => ({ key: itemKey(item), item, hidden: item.hidden || 'all', done: false, deleted: false, busy: false, text: '' });
  const waiting = () => queue.filter((e) => !e.done).length;

  function nextWaiting() {
    for (let i = 1; i <= queue.length; i++) {
      const k = (at + i) % queue.length;
      if (!queue[k].done) return k;
    }
    return -1;
  }

  let painted = '';
  function render() {
    const e = queue[at];
    if (!e) return;
    const { item } = e;
    // A quiet refresh must not swap a button under a finger that is just pressing it
    const now = JSON.stringify([e.key, item && describeItem(item), item && item.notes, e.hidden, e.done, e.deleted, e.busy, e.text, at, queue.length, waiting()]);
    if (now === painted) return;
    painted = now;
    const focused = row.contains(document.activeElement) ? document.activeElement.dataset.act : null;
    title.textContent = item ? TITLES[kindOf(item)] : 'Nothing Here';
    state.textContent = item && !e.deleted ? HIDDEN_TEXT[e.hidden] : '';
    state.className = `inspect-state is-${e.hidden}`;
    state.classList.toggle('hidden', !item || e.deleted);
    pos.textContent = `${at + 1} of ${queue.length}`;
    prevBtn.disabled = at <= 0;
    nextBtn.disabled = at >= queue.length - 1;
    what.textContent = item ? describeItem(item) + (item.reviewId ? ` Hidden for: ${reasonLabel(item).replace(' (Auto-Safe)', '')}.` : '') : '';
    notes.textContent = '';
    for (const t of (item && item.notes) || []) notes.append(el('p', 'inspect-note', `“${t}”`));
    result.textContent = e.text;
    result.classList.toggle('hidden', !e.text);
    row.textContent = '';
    for (const b of buttonsFor(e, canDelete)) {
      const btn = el('button', `admin-btn ${b.danger ? 'danger' : b.main && !e.done ? 'primary' : 'secondary'}`, b.label);
      if (b.title) btn.title = b.title;
      btn.dataset.act = b.act;
      btn.disabled = e.busy;
      btn.addEventListener('click', () => run(e, b.act));
      row.append(btn);
    }
    if (e.done) {
      const left = waiting();
      const go = el('button', 'admin-btn primary inspect-next', left > 0 ? `Next (${left} left)` : 'All Done');
      go.dataset.act = 'next';
      go.addEventListener('click', () => { if (waiting() > 0) show(nextWaiting()); else close(); });
      row.append(go);
    }
    if (focused) [...row.children].find((b) => b.dataset.act === focused)?.focus({ preventScroll: true });
  }

  async function run(e, act) {
    if (e.busy) return;
    e.busy = true;
    render();
    const res = await store.act(act, e.item);
    e.busy = false;
    if (res.ok) {
      e.text = RESULTS[act];
      if (HIDDEN_AFTER[act]) e.hidden = HIDDEN_AFTER[act];
      e.deleted = act === 'delete';
      // "Mark Safe" on a report only changes the drawing; the report itself still wants an answer
      e.done ||= !(act === 'safe' && kindOf(e.item) === 'report');
    } else {
      e.text = res.error;
      e.done ||= res.gone;
    }
    render();
    renderer.scheduleDraw();
    const go = queue[at] === e && row.querySelector('.inspect-next');
    if (go) go.focus({ preventScroll: true });
  }

  // The part of the screen that no bar and no drawer covers
  function freePart() {
    const { vw, vh } = renderer.size;
    const top = bar.getBoundingClientRect().bottom + 12;
    const bottom = (bottomEl ? bottomEl.getBoundingClientRect().top : vh) - 12;
    const drawer = document.querySelector('.flagged-drawer:not(.hidden)');
    const side = drawer ? drawer.getBoundingClientRect().left : vw <= 760 ? vw - 96 : vw; // on a phone the small shape takes the right edge
    return { left: 0, right: side, top, bottom: Math.max(bottom, top + 60) };
  }

  async function look(item) {
    if (item.rootId && !await viewer.goTo(item.rootId)) return; // it may be inside a space, or outside of the one on screen
    const place = { solid: item.solid || 'flat', face: item.faceIndex || 0, bbox: item.bbox };
    if (item.view) { viewer.jumpTo({ ...place, view: item.view, x: item.x, y: item.y, z: item.z }); return; }
    const { vw, vh } = renderer.size;
    viewer.jumpTo({ ...place, ...fitView(item.bbox, freePart(), vw, vh) });
  }

  function show(i) {
    at = i;
    bar.classList.remove('hidden');
    render();
    if (queue[at] && queue[at].item && !queue[at].deleted) look(queue[at].item);
  }

  function open(item) {
    tab = tabOf(item);
    queue = store.items(tab).map(entryFor);
    let i = queue.findIndex((e) => e.key === itemKey(item));
    if (i < 0) { queue.unshift(entryFor(item)); i = 0; }
    show(i);
    bar.focus({ preventScroll: true });
  }

  function close() {
    if (!isOpen()) return;
    bar.classList.add('hidden');
    queue = [];
    at = -1;
    painted = '';
    // A reload should not bring the closed bar back
    const url = new URL(window.location.href);
    for (const kind of Object.keys(LINK_KINDS)) url.searchParams.delete(kind);
    if (url.href !== window.location.href) window.history.replaceState(null, '', url);
    renderer.scheduleDraw();
  }

  // The lists changed: new ones join at the end, and what others answered meanwhile says so.
  function sync() {
    if (!isOpen()) return;
    const now = new Map(store.items(tab).map((it) => [itemKey(it), it]));
    for (const e of queue) {
      const item = now.get(e.key);
      now.delete(e.key);
      if (e.busy || !e.item) continue;
      if (item) {
        if (e.done || item.hidden) e.hidden = item.hidden || 'all';
        Object.assign(e, { item, done: false, deleted: false });
      } else if (!e.done) {
        e.done = true;
        e.text = kindOf(e.item) === 'flag' ? 'Not in the list anymore.' : 'This one was already answered.';
      }
    }
    for (const item of now.values()) queue.push(entryFor(item));
    render();
  }

  // The address said which drawing to open; it may have been answered since.
  let link = null;
  const params = new URLSearchParams(window.location.search);
  for (const kind of Object.keys(LINK_KINDS)) {
    const id = Number(params.get(kind));
    if (!link && Number.isInteger(id) && id > 0) link = { kind, id };
  }
  store.onChange(() => {
    if (link && store.status === 'ready') {
      const item = store.find(`${link.kind}:${link.id}`);
      if (item) open(item);
      else {
        tab = LINK_KINDS[link.kind] || (store.items('hate').length > 0 ? 'hate' : 'all');
        queue = [{ key: '', item: null, hidden: 'none', done: true, deleted: false, busy: false, text: 'This one was already answered.' }, ...store.items(tab).map(entryFor)];
        show(0);
      }
      link = null;
    } else sync();
  });

  prevBtn.addEventListener('click', () => show(at - 1));
  nextBtn.addEventListener('click', () => show(at + 1));
  closeBtn.addEventListener('click', close);
  // Made before the space view, so this hears Escape before the shapes do
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  }, true);

  return {
    open,
    // "Undo" of the bar below brought deleted marks back
    restored(ids) {
      const back = new Set(ids);
      for (const e of queue) {
        if (e.deleted && e.item.strokeIds.some((id) => back.has(id))) Object.assign(e, { deleted: false, text: 'Back on the canvas.' });
      }
      render();
    },
    // The frame around the drawing, painted with the other marks over the canvas
    paint(ctx, vw, vh) {
      const e = queue[at];
      if (!e || !e.item || e.deleted || e.item.view || !solidState.isForActiveSheet(e.item.canvasId)) return;
      const b = e.item.bbox;
      const p0 = camera.worldToScreen(b.minx, b.miny, vw, vh);
      const p1 = camera.worldToScreen(b.maxx, b.maxy, vw, vh);
      ctx.save();
      ctx.setLineDash([9, 6]);
      for (const [color, width] of [['rgba(255, 255, 255, 0.92)', 6], ['#0284c7', 2.5]]) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.roundRect(p0.x - 14, p0.y - 14, p1.x - p0.x + 28, p1.y - p0.y + 28, 14);
        ctx.stroke();
      }
      ctx.restore();
    },
  };
}
