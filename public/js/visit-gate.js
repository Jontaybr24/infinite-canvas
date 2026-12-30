// 18+ question (asked only when somebody turns Safe Mode off), master announcements, and What's New unread mark.

export const AGE_STORAGE_KEY = 'ic_age_verified';
export const VISIT_POST_SEEN_KEY = 'ic_visit_post_seen';
export const WHATS_NEW_SEEN_KEY = 'ic_whats_new_seen_id';

export function getAgeStatus(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    if (!storage) return null;
    const v = storage.getItem(AGE_STORAGE_KEY);
    return v === 'over18' || v === 'under18' ? v : null;
  } catch {
    return null;
  }
}

export function setAgeStatus(val, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    if (!storage) return;
    storage.setItem(AGE_STORAGE_KEY, val);
  } catch { /* ignore */ }
}

function renderLines(parent, text) {
  const lines = String(text || '').split(/\r?\n/);
  let ul = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { ul = null; continue; }
    if (line.startsWith('- ') || line.startsWith('• ')) {
      if (!ul) { ul = document.createElement('ul'); ul.className = 'post-bullets'; parent.appendChild(ul); }
      const li = document.createElement('li'); li.textContent = line.slice(2).trim(); ul.appendChild(li);
    } else {
      ul = null;
      const p = document.createElement('p'); p.className = 'post-para'; p.textContent = line; parent.appendChild(p);
    }
  }
}

export function createVisitGate({ onAgeChoice, onToast, whatsNewLinkEl = null, showVisitPosts = true } = {}) {
  let activeModal = null;

  function onEscape(e) {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    closeModal();
  }

  function closeModal() {
    if (activeModal) { activeModal.remove(); activeModal = null; }
    window.removeEventListener('keydown', onEscape, true);
  }

  function showAgePrompt(afterOver18 = null) {
    closeModal();
    const backdrop = document.createElement('div');
    backdrop.className = 'gate-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'age-gate-title');

    const card = document.createElement('div');
    card.className = 'gate-card';
    card.innerHTML = `
      <p class="gate-kicker">Infinite Canvas // Safe Mode</p>
      <h2 id="age-gate-title">Are you 18 or older?</h2>
      <p class="gate-copy">Safe Mode hides drawings that are not safe for work. You must be 18 or older to turn it off.</p>
      <div class="gate-actions">
        <button type="button" class="gate-btn primary" data-choice="over18">Yes, I am 18+</button>
        <button type="button" class="gate-btn secondary" data-choice="under18">No, under 18</button>
        <button type="button" class="gate-btn secondary" data-choice="cancel">Cancel</button>
      </div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);
    activeModal = backdrop;

    const choose = (val) => {
      setAgeStatus(val);
      closeModal();
      if (onAgeChoice) onAgeChoice(val);
      if (val === 'over18' && afterOver18) afterOver18();
      if (val === 'under18' && onToast) onToast('Safe Mode is locked on for visitors under 18.', 3200);
    };
    card.querySelector('[data-choice="over18"]').addEventListener('click', () => choose('over18'));
    card.querySelector('[data-choice="under18"]').addEventListener('click', () => choose('under18'));
    card.querySelector('[data-choice="cancel"]').addEventListener('click', closeModal);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
    window.addEventListener('keydown', onEscape, true);
    card.querySelector('[data-choice="over18"]').focus();
  }

  function showAnnouncementModal(posts, latestVisitId) {
    closeModal();
    const backdrop = document.createElement('div');
    backdrop.className = 'gate-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'visit-post-title');

    const card = document.createElement('div');
    card.className = 'gate-card visit-post-card';
    const kicker = document.createElement('p');
    kicker.className = 'gate-kicker';
    kicker.textContent = posts.length === 1 && posts[0].version
      ? `Announcement // ${posts[0].version}`
      : 'Infinite Canvas // Announcement';

    const first = posts[0];
    const title = document.createElement('h2');
    title.id = 'visit-post-title';
    title.textContent = first.title;

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'visit-post-body';
    renderLines(bodyWrap, first.body);

    const actions = document.createElement('div');
    actions.className = 'gate-actions';
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'gate-btn primary';
    okBtn.textContent = 'Got it';
    const wnLink = document.createElement('a');
    wnLink.className = 'gate-btn secondary';
    wnLink.href = '/whats-new';
    wnLink.textContent = "What's New";
    actions.append(okBtn, wnLink);

    card.append(kicker, title, bodyWrap, actions);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);
    activeModal = backdrop;

    const dismiss = () => {
      try { localStorage.setItem(VISIT_POST_SEEN_KEY, String(latestVisitId)); } catch { /* ignore */ }
      closeModal();
    };
    okBtn.addEventListener('click', dismiss);
    wnLink.addEventListener('click', dismiss);
  }

  async function checkVisitPosts() {
    try {
      const res = await fetch('/api/posts', { credentials: 'same-origin' });
      if (!res.ok) return;
      const data = await res.json();
      if (whatsNewLinkEl && data.latestId) {
        let wnSeen = 0;
        try { wnSeen = Number(localStorage.getItem(WHATS_NEW_SEEN_KEY) || 0); } catch { wnSeen = 0; }
        whatsNewLinkEl.classList.toggle('has-unread', data.latestId > wnSeen);
      }
      if (!showVisitPosts) return;
      const visitPosts = data.visitPosts || [];
      if (visitPosts.length === 0) return;
      let seen = 0;
      try { seen = Number(localStorage.getItem(VISIT_POST_SEEN_KEY) || 0); } catch { seen = 0; }
      const unseen = visitPosts.filter((p) => p.id > seen);
      if (unseen.length > 0 && !activeModal) {
        showAnnouncementModal(unseen, data.latestVisitId || unseen[0].id);
      }
    } catch { /* ignore offline */ }
  }

  function start() {
    // Nobody is asked anything on arrival. Without a saved "18 or older", Safe Mode simply stays on.
    const age = getAgeStatus();
    if (age !== 'over18' && onAgeChoice) onAgeChoice(age || 'unknown');
    checkVisitPosts();
  }

  function guardSafeModeDisable(onAllow) {
    const age = getAgeStatus();
    if (age === 'over18') return true;
    if (age === 'under18') {
      if (onToast) onToast('Safe Mode stays on for visitors under 18.', 3000);
      return false;
    }
    showAgePrompt(onAllow);
    return false;
  }

  return { start, guardSafeModeDisable, showAgePrompt, checkVisitPosts };
}
