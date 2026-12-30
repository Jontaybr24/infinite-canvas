// User-facing What's New & Patch Notes page with per-person unread highlighting.

import { initPwa } from './pwa.js';
import { createAccountHud } from './account-hud.js';

const SEEN_KEY = 'ic_whats_new_seen_id';
const listEl = document.getElementById('whats-new-list');
const statusEl = document.getElementById('whats-new-status');
const installBtn = document.getElementById('pwa-install-btn');
const actionsEl = document.querySelector('.gallery-actions');

initPwa(installBtn);
createAccountHud(actionsEl).updateContrast(true);

function renderBodySafe(parent, text) {
  const lines = String(text || '').split(/\r?\n/);
  let ul = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { ul = null; continue; }
    if (line.startsWith('- ') || line.startsWith('• ')) {
      if (!ul) {
        ul = document.createElement('ul');
        ul.className = 'post-bullets';
        parent.appendChild(ul);
      }
      const li = document.createElement('li');
      li.textContent = line.slice(2).trim();
      ul.appendChild(li);
    } else {
      ul = null;
      const p = document.createElement('p');
      p.className = 'post-para';
      p.textContent = line;
      parent.appendChild(p);
    }
  }
}

function fmtDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

async function load() {
  let prevSeen = 0;
  try { prevSeen = Number(localStorage.getItem(SEEN_KEY) || 0); } catch { prevSeen = 0; }

  const res = await fetch('/api/posts', { credentials: 'same-origin' });
  if (!res.ok) {
    statusEl.textContent = 'Could not load updates right now.';
    return;
  }
  const data = await res.json();
  const posts = data.posts || [];
  if (posts.length === 0) {
    statusEl.textContent = 'No updates posted yet.';
    return;
  }

  let newForUser = 0;
  for (const p of posts) {
    const isNew = p.id > prevSeen;
    if (isNew) newForUser += 1;

    const card = document.createElement('article');
    card.className = 'whats-new-card' + (isNew ? ' is-new' : '');

    const top = document.createElement('div');
    top.className = 'whats-new-badges';
    if (isNew) {
      const nb = document.createElement('span');
      nb.className = 'wn-badge new';
      nb.textContent = 'New for you';
      top.appendChild(nb);
    }
    if (p.version) {
      const vb = document.createElement('span');
      vb.className = 'wn-badge ver mono';
      vb.textContent = p.version;
      top.appendChild(vb);
    }
    const kb = document.createElement('span');
    kb.className = 'wn-badge kind';
    kb.textContent = p.kind === 'patch_note' ? 'Patch Notes' : 'Announcement';
    const dt = document.createElement('span');
    dt.className = 'wn-date mono';
    dt.textContent = fmtDate(p.publishedAt);
    top.append(kb, dt);

    const h2 = document.createElement('h2');
    h2.className = 'whats-new-title';
    h2.textContent = p.title;

    const body = document.createElement('div');
    body.className = 'whats-new-body';
    renderBodySafe(body, p.body);

    card.append(top, h2, body);
    listEl.appendChild(card);
  }

  statusEl.textContent = newForUser > 0
    ? `${newForUser} new update${newForUser === 1 ? '' : 's'} since your last visit.`
    : 'You are all caught up.';

  if (data.latestId > prevSeen) {
    try { localStorage.setItem(SEEN_KEY, String(data.latestId)); } catch { /* ignore */ }
  }
}

load();
