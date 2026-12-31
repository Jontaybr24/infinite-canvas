// Master Mission Control logic (served only to authenticated master at /master or /admin).

import { createFlaggedPanel } from './flagged-panel.js';
import { createStatsPanel } from './stats-panel.js';
import { createPostsPanel } from './posts-panel.js';
import { exportLink, setupImport } from './canvas-files.js';

const PORTAL_BASE = window.location.pathname.startsWith('/master') ? '/master' : '/admin';

const deckStack = document.getElementById('deck-stack');
const statusBanner = document.getElementById('status-banner');
const msgEl = document.getElementById('status-msg');
const statusOpenLink = document.getElementById('status-open-link');
const liveBadge = document.getElementById('live-badge');
const activeTitleEl = document.getElementById('active-title');
const activeFillEl = document.getElementById('active-fill');
const marksTodayEl = document.getElementById('marks-today');
const activeTimerEl = document.getElementById('active-timer');
const fillBarInner = document.getElementById('fill-bar-inner');
const openControls = document.getElementById('open-controls');
const copyLiveBtn = document.getElementById('copy-live-btn');
const schedForm = document.getElementById('schedule-form');
const schedInput = document.getElementById('sched-input');
const clearSchedBtn = document.getElementById('clear-sched-btn');
const moderateOpenLink = document.getElementById('moderate-open-link');
const closeNowBtn = document.getElementById('close-now-btn');
const startForm = document.getElementById('start-form');
const deployWarn = document.getElementById('deploy-warn');
const newTitleInput = document.getElementById('new-title');
const presetsWrap = document.getElementById('duration-presets');
const customCloseWrap = document.getElementById('custom-close-wrap');
const newClosesInput = document.getElementById('new-closes');
const rowsEl = document.getElementById('canvas-rows');
const canvasCountEl = document.getElementById('canvas-count');
const logoutBtn = document.getElementById('logout-btn');
const flaggedCanvasSelect = document.getElementById('flagged-canvas-select');
const flaggedMount = document.getElementById('master-flagged-panel');
const statsMount = document.getElementById('master-stats-panel');
const postsMount = document.getElementById('master-posts-panel');
const modInviteForm = document.getElementById('mod-invite-form');
const modInviteLabel = document.getElementById('mod-invite-label');
const modInviteOutput = document.getElementById('mod-invite-output');
const modInviteUrl = document.getElementById('mod-invite-url');
const modInviteCopy = document.getElementById('mod-invite-copy');
const modInvitesList = document.getElementById('mod-invites-list');
const modAccountsList = document.getElementById('mod-accounts-list');

let currentOpen = null;
let allCanvases = [];
let selectedDuration = 'none';
let closeArmed = false;
let closeArmTimer = 0;

const flaggedPanel = flaggedMount
  ? createFlaggedPanel(flaggedMount, {
    portalBase: PORTAL_BASE,
    canDelete: true,
    onDeleted(ids) {
      setBanner(`Deleted ${ids.length} flagged mark${ids.length === 1 ? '' : 's'}.`);
      refresh();
    },
  })
  : null;
const statsPanel = statsMount ? createStatsPanel(statsMount, { portalBase: PORTAL_BASE }) : null;
if (postsMount) {
  createPostsPanel(postsMount, {
    portalBase: PORTAL_BASE,
    onStatus(msg, isError) { setBanner(msg, { isError: Boolean(isError) }); },
  });
}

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

function setBanner(text, { isError = false, showOpen = false } = {}) {
  if (!text) {
    statusBanner.classList.add('hidden');
    return;
  }
  msgEl.textContent = text;
  statusBanner.classList.toggle('error', isError);
  statusOpenLink.classList.toggle('hidden', !showOpen);
  statusBanner.classList.remove('hidden');
}

function toDatetimeLocal(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseDatetimeLocal(val) {
  if (!val) return null;
  const ts = Date.parse(val);
  return Number.isFinite(ts) ? ts : null;
}

function formatBytesMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatRemaining(ms) {
  if (ms <= 0) return 'Closing…';
  const totalSec = Math.ceil(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function tickActiveTimer() {
  if (!currentOpen) {
    activeTimerEl.textContent = '—';
    return;
  }
  if (!currentOpen.closesAt) {
    activeTimerEl.textContent = 'Until full';
    return;
  }
  activeTimerEl.textContent = formatRemaining(currentOpen.closesAt - Date.now());
}

function resetCloseArm() {
  closeArmed = false;
  clearTimeout(closeArmTimer);
  closeNowBtn.classList.remove('confirming');
  closeNowBtn.textContent = 'Close Now';
}

function resolveDeployClosesAt() {
  if (selectedDuration === 'none') return null;
  if (selectedDuration === 'custom') return parseDatetimeLocal(newClosesInput.value);
  const ms = Number(selectedDuration);
  return Number.isFinite(ms) && ms > 0 ? Date.now() + ms : null;
}

async function refreshModerators() {
  if (!modAccountsList || !modInvitesList) return;
  const res = await api(`${PORTAL_BASE}/api/moderators`);
  if (!res.ok || !res.data) return;
  const { moderators = [], invites = [] } = res.data;

  modInvitesList.textContent = '';
  if (invites.length > 0) {
    const h = document.createElement('p');
    h.className = 'field-lbl';
    h.textContent = `Pending One-Time Invites (${invites.length})`;
    modInvitesList.appendChild(h);
    for (const inv of invites) {
      const row = document.createElement('div');
      row.className = 'mod-list-row';
      const info = document.createElement('span');
      info.textContent = `${inv.label || 'Unnamed invite'} · expires ${formatDate(inv.expiresAt)}`;
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'admin-btn secondary sm';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', async () => {
        await api(`${PORTAL_BASE}/api/moderators/invites/${inv.tokenHash}/cancel`, 'POST', {});
        refreshModerators();
      });
      row.append(info, cancelBtn);
      modInvitesList.appendChild(row);
    }
  }

  modAccountsList.textContent = '';
  const heading = document.createElement('p');
  heading.className = 'field-lbl';
  heading.textContent = `Moderator Accounts (${moderators.filter((m) => !m.revokedAt).length} active)`;
  modAccountsList.appendChild(heading);

  if (moderators.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'card-hint';
    empty.textContent = 'No moderators appointed yet. Generate a one-time link above to add one.';
    modAccountsList.appendChild(empty);
    return;
  }

  for (const mod of moderators) {
    const row = document.createElement('div');
    row.className = 'mod-list-row';
    const info = document.createElement('span');
    const nameEl = document.createElement('strong');
    nameEl.textContent = mod.username;
    const meta = document.createElement('span');
    meta.className = 'card-hint';
    meta.textContent = mod.revokedAt
      ? ` · Revoked ${formatDate(mod.revokedAt)}`
      : ` · Added ${formatDate(mod.createdAt)}`;
    info.append(nameEl, meta);
    row.appendChild(info);

    if (!mod.revokedAt) {
      const revBtn = document.createElement('button');
      revBtn.type = 'button';
      revBtn.className = 'admin-btn danger sm';
      revBtn.textContent = 'Revoke';
      revBtn.addEventListener('click', async () => {
        await api(`${PORTAL_BASE}/api/moderators/${mod.id}/revoke`, 'POST', {});
        setBanner(`Revoked moderator "${mod.username}".`);
        refreshModerators();
      });
      row.appendChild(revBtn);
    }
    modAccountsList.appendChild(row);
  }
}

async function refresh() {
  const res = await api(`${PORTAL_BASE}/api/overview`);
  if (!res.ok || !res.data) {
    setBanner('Could not load dashboard.', { isError: true });
    return;
  }
  const { openCanvas, canvases, strokesToday } = res.data;
  currentOpen = openCanvas;
  allCanvases = canvases || [];
  resetCloseArm();

  deckStack.classList.toggle('no-active', !openCanvas);
  marksTodayEl.textContent = Number(strokesToday || 0).toLocaleString('en-US');
  canvasCountEl.textContent = `${canvases.length} total`;

  if (flaggedCanvasSelect && flaggedPanel) {
    const prevId = Number(flaggedCanvasSelect.value) || (openCanvas ? openCanvas.id : canvases[0]?.id || 0);
    flaggedCanvasSelect.textContent = '';
    for (const c of canvases) {
      const opt = document.createElement('option');
      opt.value = String(c.id);
      opt.textContent = `${c.title} (${c.state === 'open' ? 'Live' : 'Closed'})`;
      if (c.id === prevId) opt.selected = true;
      flaggedCanvasSelect.appendChild(opt);
    }
    const sel = canvases.find((c) => c.id === Number(flaggedCanvasSelect.value)) || canvases[0];
    if (sel) {
      flaggedPanel.setCanvas(sel.id, sel.title);
      if (statsPanel) statsPanel.setCanvas(sel.id);
    } else if (statsPanel) {
      statsPanel.setCanvas(null);
    }
  }

  if (openCanvas) {
    const pct = (openCanvas.fillRatio * 100).toFixed(1);
    liveBadge.textContent = 'Live';
    liveBadge.className = 'state-badge live';
    activeTitleEl.textContent = openCanvas.title;
    activeFillEl.textContent = `${pct}% (${formatBytesMb(openCanvas.bytes)})`;
    fillBarInner.style.width = `${Math.min(100, openCanvas.fillRatio * 100)}%`;
    schedInput.value = toDatetimeLocal(openCanvas.closesAt);
    moderateOpenLink.href = `${PORTAL_BASE}/canvas/${openCanvas.id}`;
    openControls.classList.remove('hidden');
    deployWarn.textContent = `Deploying a new canvas closes "${openCanvas.title}" and archives it in the Gallery.`;
    deployWarn.classList.remove('hidden');
  } else {
    liveBadge.textContent = 'Standby';
    liveBadge.className = 'state-badge standby';
    activeTitleEl.textContent = 'None';
    activeFillEl.textContent = '0%';
    fillBarInner.style.width = '0%';
    openControls.classList.add('hidden');
    deployWarn.classList.add('hidden');
  }
  tickActiveTimer();

  rowsEl.textContent = '';
  for (const c of canvases) {
    const tr = document.createElement('tr');
    const tdTitle = document.createElement('td');
    tdTitle.textContent = c.title;
    const tdState = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = c.state === 'open' ? 'state-badge live' : 'state-badge closed';
    badge.textContent = c.state === 'open' ? 'Live' : (c.closeReason || 'Closed');
    tdState.appendChild(badge);
    const tdMarks = document.createElement('td');
    tdMarks.className = 'mono';
    tdMarks.textContent = Number(c.strokeCount || 0).toLocaleString('en-US');
    const tdFill = document.createElement('td');
    tdFill.className = 'mono';
    tdFill.textContent = `${(c.fillRatio * 100).toFixed(1)}%`;
    const tdStart = document.createElement('td');
    tdStart.className = 'mono';
    tdStart.textContent = formatDate(c.startedAt);

    const tdAct = document.createElement('td');
    const modLink = document.createElement('a');
    modLink.href = `${PORTAL_BASE}/canvas/${c.id}`;
    modLink.textContent = 'Moderate';
    tdAct.appendChild(modLink);
    tdAct.append(' · ', exportLink(PORTAL_BASE, c));
    if (c.state === 'closed') {
      tdAct.append(' · ');
      const viewLink = document.createElement('a');
      viewLink.href = `/gallery/${c.id}`;
      viewLink.textContent = 'View';
      tdAct.appendChild(viewLink);
    }

    tr.append(tdTitle, tdState, tdMarks, tdFill, tdStart, tdAct);
    rowsEl.appendChild(tr);
  }
  refreshModerators();
}

presetsWrap.addEventListener('click', (e) => {
  const btn = e.target.closest('.preset-btn');
  if (!btn) return;
  selectedDuration = btn.dataset.dur || 'none';
  for (const b of presetsWrap.querySelectorAll('.preset-btn')) {
    b.classList.toggle('active', b === btn);
  }
  const isCustom = selectedDuration === 'custom';
  customCloseWrap.classList.toggle('hidden', !isCustom);
  if (isCustom && !newClosesInput.value) {
    newClosesInput.value = toDatetimeLocal(Date.now() + 24 * 3600_000);
  }
});

startForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = newTitleInput.value.trim();
  if (!title) return;
  if (selectedDuration === 'custom' && !parseDatetimeLocal(newClosesInput.value)) {
    setBanner('Pick a future custom closing time.', { isError: true });
    return;
  }
  const shouldOpen = e.submitter?.dataset.open === '1';
  const closesAt = resolveDeployClosesAt();
  const res = await api(`${PORTAL_BASE}/api/canvases`, 'POST', { title, closesAt });
  if (!res.ok) {
    setBanner(res.data?.error || 'Failed to deploy canvas.', { isError: true });
    return;
  }
  if (shouldOpen) {
    window.location.href = '/';
    return;
  }
  newTitleInput.value = '';
  newClosesInput.value = '';
  setBanner(`Deployed "${res.data.canvas.title}" — live now.`, { showOpen: true });
  refresh();
});

setupImport({
  button: document.getElementById('import-btn'),
  input: document.getElementById('import-file'),
  portalBase: PORTAL_BASE,
  onStatus: (msg, isError) => setBanner(msg, { isError: Boolean(isError) }),
  onDone: refresh,
});

copyLiveBtn.addEventListener('click', async () => {
  const liveUrl = `${window.location.origin}/`;
  try {
    await navigator.clipboard.writeText(liveUrl);
    setBanner(`Copied ${liveUrl}`, { showOpen: true });
  } catch {
    setBanner(`Live URL: ${liveUrl}`, { showOpen: true });
  }
});

schedForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentOpen) return;
  const closesAt = parseDatetimeLocal(schedInput.value);
  if (!closesAt) {
    setBanner('Pick a future closing time.', { isError: true });
    return;
  }
  const res = await api(`${PORTAL_BASE}/api/canvases/${currentOpen.id}`, 'PATCH', { closesAt });
  if (!res.ok) {
    setBanner(res.data?.error || 'Could not save closing time.', { isError: true });
    return;
  }
  setBanner('Closing time updated.');
  refresh();
});

clearSchedBtn.addEventListener('click', async () => {
  if (!currentOpen) return;
  const res = await api(`${PORTAL_BASE}/api/canvases/${currentOpen.id}`, 'PATCH', { closesAt: null });
  if (!res.ok) {
    setBanner(res.data?.error || 'Could not remove timer.', { isError: true });
    return;
  }
  setBanner('Timer removed — canvas will close when full.');
  refresh();
});

closeNowBtn.addEventListener('click', async () => {
  if (!currentOpen) return;
  if (!closeArmed) {
    closeArmed = true;
    closeNowBtn.classList.add('confirming');
    closeNowBtn.textContent = 'Confirm Close';
    closeArmTimer = setTimeout(resetCloseArm, 4500);
    return;
  }
  resetCloseArm();
  const res = await api(`${PORTAL_BASE}/api/canvases/${currentOpen.id}/close`, 'POST', {});
  if (!res.ok) {
    setBanner(res.data?.error || 'Could not close canvas.', { isError: true });
    return;
  }
  setBanner('Canvas closed and archived in the Gallery.');
  refresh();
});

if (flaggedCanvasSelect && flaggedPanel) {
  flaggedCanvasSelect.addEventListener('change', () => {
    const c = allCanvases.find((x) => x.id === Number(flaggedCanvasSelect.value));
    if (c) {
      flaggedPanel.setCanvas(c.id, c.title);
      if (statsPanel) statsPanel.setCanvas(c.id);
    }
  });
}

if (modInviteForm) {
  modInviteForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const label = modInviteLabel ? modInviteLabel.value.trim() : '';
    const res = await api(`${PORTAL_BASE}/api/moderators/invite`, 'POST', { label, expiresInHours: 24 });
    if (!res.ok || !res.data) {
      setBanner(res.data?.error || 'Could not create invite.', { isError: true });
      return;
    }
    const fullUrl = `${window.location.origin}${res.data.invitePath}`;
    if (modInviteUrl) modInviteUrl.textContent = fullUrl;
    if (modInviteOutput) modInviteOutput.classList.remove('hidden');
    if (modInviteLabel) modInviteLabel.value = '';
    setBanner('One-time moderator invite link ready (expires in 24h).');
    refreshModerators();
  });
}

if (modInviteCopy && modInviteUrl) {
  modInviteCopy.addEventListener('click', async () => {
    const url = modInviteUrl.textContent || '';
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setBanner('Copied one-time moderator invite link.');
    } catch {
      setBanner(`Invite link: ${url}`);
    }
  });
}

logoutBtn.addEventListener('click', async () => {
  await api(`${PORTAL_BASE}/logout`, 'POST', {});
  window.location.href = '/';
});

setInterval(tickActiveTimer, 1000);
refresh();
