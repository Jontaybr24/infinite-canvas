// What waits for a moderator on one canvas (hidden drawings, review requests, reports), and the answers.
// No page elements in here: the panel and the inspect bar both show what this keeps.

export const REPORT_LABELS = {
  nudity: 'Nudity or Sex', hate: 'Hate', gore: 'Gore', harassment: 'Harassment', other: 'Something Else',
};
const FLAG_LABELS = {
  hate_symbol: 'Hate Symbol', hate_text: 'Hate Speech', text: 'Profanity (Auto-Safe)', anatomy: 'Explicit Anatomy',
  shape: 'Explicit Shape', moderator: 'Marked by a Moderator',
};
const TAB_OF = { review: 'reviews', report: 'reports' };

export const kindOf = (item) => (item.reviewId ? 'review' : item.reportId ? 'report' : 'flag');
export const tabOf = (item) => TAB_OF[kindOf(item)] || (item.category === 'hate' ? 'hate' : 'all');
// Also what the address of the canvas page carries: ?…&review=12
export const itemRef = (item) => [kindOf(item), item.reviewId || item.reportId || item.strokeIds[0]];
export const itemKey = (item) => itemRef(item).join(':');

export function reasonLabel(item) {
  if (item.reportId) return REPORT_LABELS[item.reasons[0]?.reason] || 'Report';
  return FLAG_LABELS[item.reason] || 'Flagged';
}

export function describeItem(item) {
  if (item.reviewId) return 'The artist asks for a second look.';
  if (!item.reportId) return item.reason === 'moderator' ? 'Marked by a moderator.' : `Found by Safe Mode: ${reasonLabel(item)}.`;
  const why = item.reasons.map((r) => `${REPORT_LABELS[r.reason] || r.reason}${item.people > 1 ? ` (${r.count})` : ''}`).join(', ');
  return `Reported by ${item.people === 1 ? '1 person' : `${item.people} people`}: ${why}`;
}

// Which cards have to go and which are new when a list changes. `shown` is a Map of key -> signature.
export const signature = (item) => JSON.stringify([item.reason, item.strokeCount, item.score, item.people, item.reasons, item.notes, item.hidden, item.bbox]);
export function planCards(shown, items) {
  const next = new Map(items.map((it) => [itemKey(it), signature(it)]));
  return {
    drop: [...shown.keys()].filter((key) => next.get(key) !== shown.get(key)),
    add: items.filter((it) => shown.get(itemKey(it)) !== next.get(itemKey(it))),
  };
}

// Camera for a drawing in the middle of a free part of the screen, given as { left, top, right, bottom }.
export function fitView(bbox, free, vw, vh) {
  const w = Math.max(40, free.right - free.left);
  const h = Math.max(40, free.bottom - free.top);
  const zoom = Math.min(2 ** 12, Math.max(2 ** -12, Math.min(
    (w * 0.62) / Math.max(1e-4, bbox.maxx - bbox.minx),
    (h * 0.62) / Math.max(1e-4, bbox.maxy - bbox.miny),
  )));
  return {
    x: (bbox.minx + bbox.maxx) / 2 - ((free.left + free.right) / 2 - vw / 2) / zoom,
    y: (bbox.miny + bbox.maxy) / 2 - ((free.top + free.bottom) / 2 - vh / 2) / zoom,
    z: Math.log2(zoom),
  };
}

// The buttons for a drawing. `entry` is { item, hidden: 'all'|'some'|'none', done, deleted }.
export function buttonsFor({ item, hidden, done, deleted }, canDelete) {
  if (!item || deleted) return [];
  const kind = kindOf(item);
  const out = [];
  if (!done && kind === 'review') {
    out.push({ act: 'approve', label: 'Approve', title: 'Show the drawing again in Safe Mode', main: true });
    out.push({ act: 'deny', label: 'Deny', title: 'Safe Mode keeps hiding the drawing' });
  } else {
    if (!done && kind === 'report') {
      out.push({ act: 'hide', label: hidden === 'all' ? 'Keep Hidden' : 'Hide in Safe Mode', main: true });
      out.push({ act: 'dismiss', label: 'Dismiss Report', title: 'Nothing wrong with it. The report goes away.' });
    }
    if (hidden !== 'none') out.push({ act: 'safe', label: 'Mark Safe', title: 'Show the drawing in Safe Mode' });
    else if (done || kind !== 'report') out.push({ act: 'nsfw', label: 'Mark NSFW', title: 'Hide the drawing in Safe Mode' });
  }
  if (canDelete) out.push({ act: 'delete', label: 'Delete', title: 'Take the drawing off the canvas', danger: true });
  return out;
}

const seenMarks = (it) => ({ marks: it.strokeCount, newest: it.strokeIds.at(-1) });
const ACTS = {
  approve: (it) => [`/reviews/${it.reviewId}`, { decision: 'approve' }],
  deny: (it) => [`/reviews/${it.reviewId}`, { decision: 'deny' }],
  hide: (it) => [`/reports/${it.reportId}`, { decision: 'hide', ...seenMarks(it) }],
  dismiss: (it) => [`/reports/${it.reportId}`, { decision: 'dismiss', ...seenMarks(it) }],
  safe: (it) => ['/strokes/mark-safe', { canvasId: it.canvasId, ids: it.strokeIds }],
  nsfw: (it) => ['/strokes/mark-nsfw', { canvasId: it.canvasId, ids: it.strokeIds }],
  delete: (it) => ['/strokes/remove', { ids: it.strokeIds }],
};

// `api(path, method, body)` answers { ok, status, data }; paths start behind …/api.
export function createReviewStore({ api, onDone }) {
  const listeners = [];
  const empty = () => ({ hate: [], all: [], reviews: [], reports: [], autoSafe: 0 });
  let canvasId = null;
  let lists = empty();
  let status = 'none'; // 'none' (no canvas) | 'loading' (nothing to show yet) | 'ready' | 'failed'
  let run = 0; // answers to older questions are thrown away
  let owed = false; // an answer about the hidden drawings is still to come
  const changed = () => { for (const fn of listeners) fn(); };

  // Asks the server again. What is on screen stays there until the answer is in, and if none comes.
  async function refresh({ flagged = true } = {}) {
    if (canvasId == null) return;
    flagged ||= owed;
    owed = flagged;
    const mine = ++run;
    const ask = (what) => api(`/canvases/${canvasId}/${what}`).catch(() => null);
    const [fl, rv, rp] = await Promise.all([flagged ? ask('flagged') : null, ask('reviews'), ask('reports')]);
    if (mine !== run) return;
    owed = false;
    const next = { ...lists };
    if (fl && fl.ok && fl.data) {
      const items = fl.data.items || [];
      const isText = (it) => it.category !== 'hate' && (it.autoSafe || it.reason === 'text');
      next.hate = items.filter((it) => it.category === 'hate');
      next.all = items.filter((it) => it.category !== 'hate' && !isText(it));
      next.autoSafe = items.filter(isText).length;
    }
    if (rv && rv.ok && rv.data) next.reviews = rv.data.reviews;
    if (rp && rp.ok && rp.data) next.reports = rp.data.reports;
    lists = next;
    if (flagged && status !== 'ready') status = fl && fl.ok ? 'ready' : 'failed';
    changed();
  }

  function takeOut(item) {
    const key = itemKey(item);
    const tab = tabOf(item);
    lists = { ...lists, [tab]: lists[tab].filter((it) => itemKey(it) !== key) };
  }

  // Answers { ok } or { ok: false, gone, error }; `gone` means somebody else was faster.
  async function act(name, item) {
    const [path, body] = ACTS[name](item);
    const res = await api(path, 'POST', body).catch(() => null);
    run++; // lists asked for before this answer would bring the card back
    // The server knows no such address when nobody is signed in: then nothing was answered
    const signedOut = Boolean(res && res.status === 404 && (!res.data || res.data.error === 'Not found'));
    const error = signedOut ? 'You are signed out. Please sign in again.' : (res && res.data && res.data.error) || 'No connection. Please try again.';
    const grown = Boolean(res && res.data && res.data.reason === 'grown');
    const gone = Boolean(res && !grown && !signedOut && (res.status === 409 || res.status === 404));
    const ok = Boolean(res && res.ok);
    const answered = ok && !(name === 'nsfw' || (name === 'safe' && kindOf(item) !== 'flag'));
    if (answered || gone) { takeOut(item); changed(); }
    if (ok && onDone) onDone(name, item, res.data);
    refresh();
    return ok ? { ok } : { ok, gone, error };
  }

  return {
    refresh,
    act,
    items: (tab) => lists[tab],
    find: (key) => Object.values(lists).flat().find((it) => typeof it === 'object' && itemKey(it) === key) || null,
    get autoSafe() { return lists.autoSafe; },
    get status() { return status; },
    get canvasId() { return canvasId; },
    onChange(fn) { listeners.push(fn); },
    setCanvas(id) {
      if (id !== canvasId) {
        canvasId = id;
        lists = empty();
        status = id == null ? 'none' : 'loading';
        run++;
        changed();
      }
      return refresh();
    },
  };
}
