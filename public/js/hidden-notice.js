// Tells an artist, only while Safe Mode is on, that one of their own drawings was marked as not safe for
// work, and lets them ask for a second look. Nobody is ever told about other people's drawings.

const DISMISSED_KEY = 'ic_hidden_dismissed';
const SETTLE_MS = 2500; // wait until the person has stopped drawing for a moment
const ANSWER_SHOW_MS = 14_000;

// Which drawings are news to this person, and what the notice should say.
export function summarizeHidden(data, dismissedId = 0) {
  const drawings = (data && data.drawings) || [];
  const answers = (data && data.answers) || [];
  const fresh = drawings.filter((d) => d.state === 'hidden' && d.strokeIds[d.strokeIds.length - 1] > dismissedId);
  if (answers.length > 0) {
    const approved = answers.filter((a) => a.state === 'approved').length;
    const text = approved === answers.length
      ? (approved === 1 ? 'Good news: your drawing is visible in Safe Mode again.' : 'Good news: your drawings are visible in Safe Mode again.')
      : approved === 0
        ? 'A moderator checked your drawing. It stays hidden in Safe Mode.'
        : 'A moderator checked your drawings. Some of them stay hidden in Safe Mode.';
    return { kind: 'answer', text, fresh };
  }
  if (fresh.length > 0) {
    return {
      kind: 'hidden',
      text: fresh.length === 1
        ? 'Your drawing was marked as not safe for work. Safe Mode hides it.'
        : `${fresh.length} of your drawings were marked as not safe for work. Safe Mode hides them.`,
      fresh,
    };
  }
  return { kind: 'none', text: '', fresh };
}

export function createHiddenNotice(containerEl, { getCanvasId, isSafeOn, onShow, onToast }) {
  const pill = document.createElement('div');
  pill.className = 'notice-pill hidden-notice ui-adaptive hidden';
  pill.setAttribute('role', 'status');
  const text = document.createElement('span');
  const button = (label, cls = 'notice-btn') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    return b;
  };
  const showBtn = button('Show Me');
  const askBtn = button('Ask for Review');
  const closeBtn = button('\u00d7', 'notice-dismiss');
  closeBtn.setAttribute('aria-label', 'Dismiss notice');
  pill.append(text, showBtn, askBtn, closeBtn);
  containerEl.appendChild(pill);

  let summary = { kind: 'none', fresh: [] };
  let shownIdx = 0;
  let timer = null;
  let answerTimer = null;
  let requestNo = 0;

  const dismissKey = () => `${DISMISSED_KEY}_${getCanvasId()}`;
  const dismissedId = () => {
    try { return Number(localStorage.getItem(dismissKey())) || 0; } catch { return 0; }
  };
  const remember = () => {
    const newest = Math.max(0, ...summary.fresh.map((d) => d.strokeIds[d.strokeIds.length - 1]));
    try { localStorage.setItem(dismissKey(), String(Math.max(newest, dismissedId()))); } catch { /* private window */ }
  };
  const send = (path, body) => fetch(`/api/canvases/${getCanvasId()}/my-hidden${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });

  function hide() {
    pill.classList.add('hidden');
    if (answerTimer) { clearTimeout(answerTimer); answerTimer = null; }
  }

  function render() {
    if (summary.kind === 'none' || !isSafeOn()) { hide(); return; }
    text.textContent = summary.text;
    const news = summary.kind === 'hidden';
    showBtn.classList.toggle('hidden', !news);
    askBtn.classList.toggle('hidden', !news);
    askBtn.disabled = false;
    pill.classList.remove('hidden');
    if (!news && !answerTimer) answerTimer = setTimeout(closeAnswer, ANSWER_SHOW_MS);
  }

  async function load() {
    if (!isSafeOn() || !getCanvasId()) { hide(); return; }
    const no = ++requestNo;
    try {
      const res = await fetch(`/api/canvases/${getCanvasId()}/my-hidden`, { credentials: 'same-origin' });
      if (!res.ok || no !== requestNo) return;
      summary = summarizeHidden(await res.json(), dismissedId());
      shownIdx = 0;
      render();
    } catch { /* offline: the next event or visit tries again */ }
  }

  function closeAnswer() {
    hide();
    send('/seen').then(load, () => {});
  }

  showBtn.addEventListener('click', () => {
    const d = summary.fresh[shownIdx % summary.fresh.length];
    shownIdx++;
    if (d) onShow(d);
  });
  askBtn.addEventListener('click', async () => {
    askBtn.disabled = true;
    const ids = summary.fresh.flatMap((d) => d.strokeIds).slice(0, 400);
    const res = await send('/review', { ids }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    if (res && res.ok) {
      hide();
      onToast('Sent. A moderator will take a look.');
    } else {
      askBtn.disabled = false;
      onToast((data && data.error) || 'No connection. Please try again.');
    }
  });
  closeBtn.addEventListener('click', () => {
    if (summary.kind === 'answer') { closeAnswer(); return; }
    remember();
    hide();
  });

  function refreshSoon(delay = SETTLE_MS) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; load(); }, delay);
  }

  return {
    refreshSoon,
    // The person is still drawing: do not interrupt.
    postpone() { if (timer) refreshSoon(); },
    setSafe(on) {
      if (on) refreshSoon(200);
      else hide();
    },
    isShown: () => !pill.classList.contains('hidden'),
    updateContrast(dark) { pill.classList.toggle('on-dark', dark); },
  };
}
