// Master Mission Control logic (served only to authenticated master).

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

let currentOpen = null;
let selectedDuration = 'none';
let closeArmed = false;
let closeArmTimer = 0;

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

async function refresh() {
  const res = await api('/admin/api/overview');
  if (!res.ok || !res.data) {
    setBanner('Could not load dashboard.', { isError: true });
    return;
  }
  const { openCanvas, canvases, strokesToday } = res.data;
  currentOpen = openCanvas;
  resetCloseArm();

  deckStack.classList.toggle('no-active', !openCanvas);
  marksTodayEl.textContent = Number(strokesToday || 0).toLocaleString('en-US');
  canvasCountEl.textContent = `${canvases.length} total`;

  if (openCanvas) {
    const pct = (openCanvas.fillRatio * 100).toFixed(1);
    liveBadge.textContent = 'Live';
    liveBadge.className = 'state-badge live';
    activeTitleEl.textContent = openCanvas.title;
    activeFillEl.textContent = `${pct}% (${formatBytesMb(openCanvas.bytes)})`;
    fillBarInner.style.width = `${Math.min(100, openCanvas.fillRatio * 100)}%`;
    schedInput.value = toDatetimeLocal(openCanvas.closesAt);
    moderateOpenLink.href = `/admin/canvas/${openCanvas.id}`;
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
    modLink.href = `/admin/canvas/${c.id}`;
    modLink.textContent = 'Moderate';
    tdAct.appendChild(modLink);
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
  const res = await api('/admin/api/canvases', 'POST', { title, closesAt });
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
  const res = await api(`/admin/api/canvases/${currentOpen.id}`, 'PATCH', { closesAt });
  if (!res.ok) {
    setBanner(res.data?.error || 'Could not save closing time.', { isError: true });
    return;
  }
  setBanner('Closing time updated.');
  refresh();
});

clearSchedBtn.addEventListener('click', async () => {
  if (!currentOpen) return;
  const res = await api(`/admin/api/canvases/${currentOpen.id}`, 'PATCH', { closesAt: null });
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
  const res = await api(`/admin/api/canvases/${currentOpen.id}/close`, 'POST', {});
  if (!res.ok) {
    setBanner(res.data?.error || 'Could not close canvas.', { isError: true });
    return;
  }
  setBanner('Canvas closed and archived in the Gallery.');
  refresh();
});

logoutBtn.addEventListener('click', async () => {
  await api('/admin/logout', 'POST', {});
  window.location.href = '/';
});

setInterval(tickActiveTimer, 1000);
refresh();
