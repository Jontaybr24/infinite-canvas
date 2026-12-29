// Master dashboard logic (served only to authenticated master).

const msgEl = document.getElementById('status-msg');
const activeTitleEl = document.getElementById('active-title');
const activeFillEl = document.getElementById('active-fill');
const marksTodayEl = document.getElementById('marks-today');
const fillBarInner = document.getElementById('fill-bar-inner');
const openControls = document.getElementById('open-controls');
const schedForm = document.getElementById('schedule-form');
const schedInput = document.getElementById('sched-input');
const clearSchedBtn = document.getElementById('clear-sched-btn');
const moderateOpenLink = document.getElementById('moderate-open-link');
const closeNowBtn = document.getElementById('close-now-btn');
const startForm = document.getElementById('start-form');
const newTitleInput = document.getElementById('new-title');
const newClosesInput = document.getElementById('new-closes');
const rowsEl = document.getElementById('canvas-rows');
const logoutBtn = document.getElementById('logout-btn');

let currentOpen = null;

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

function setMsg(text) {
  msgEl.textContent = text || '';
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

async function refresh() {
  const res = await api('/admin/api/overview');
  if (!res.ok || !res.data) {
    setMsg('Could not load dashboard.');
    return;
  }
  const { openCanvas, canvases, strokesToday } = res.data;
  currentOpen = openCanvas;
  marksTodayEl.textContent = Number(strokesToday || 0).toLocaleString('en-US');

  if (openCanvas) {
    const pct = (openCanvas.fillRatio * 100).toFixed(1);
    activeTitleEl.textContent = openCanvas.title;
    activeFillEl.textContent = `${pct}% (${formatBytesMb(openCanvas.bytes)} / ${formatBytesMb(openCanvas.maxBytes)})`;
    fillBarInner.style.width = `${Math.min(100, openCanvas.fillRatio * 100)}%`;
    schedInput.value = toDatetimeLocal(openCanvas.closesAt);
    moderateOpenLink.href = `/admin/canvas/${openCanvas.id}`;
    openControls.classList.remove('hidden');
  } else {
    activeTitleEl.textContent = 'None';
    activeFillEl.textContent = '0%';
    fillBarInner.style.width = '0%';
    openControls.classList.add('hidden');
  }

  rowsEl.textContent = '';
  for (const c of canvases) {
    const tr = document.createElement('tr');
    const tdTitle = document.createElement('td');
    tdTitle.textContent = c.title;
    const tdState = document.createElement('td');
    tdState.textContent = c.state === 'open' ? 'Open' : `Closed (${c.closeReason || 'done'})`;
    const tdMarks = document.createElement('td');
    tdMarks.textContent = Number(c.strokeCount || 0).toLocaleString('en-US');
    const tdFill = document.createElement('td');
    tdFill.textContent = `${(c.fillRatio * 100).toFixed(1)}%`;
    const tdStart = document.createElement('td');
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

startForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = newTitleInput.value.trim();
  if (!title) return;
  if (currentOpen && !window.confirm(`Close "${currentOpen.title}" and start "${title}"?`)) {
    return;
  }
  const closesAt = parseDatetimeLocal(newClosesInput.value);
  const res = await api('/admin/api/canvases', 'POST', { title, closesAt });
  if (!res.ok) {
    setMsg(res.data?.error || 'Failed to start canvas.');
    return;
  }
  newTitleInput.value = '';
  newClosesInput.value = '';
  setMsg(`Started "${res.data.canvas.title}".`);
  refresh();
});

schedForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentOpen) return;
  const closesAt = parseDatetimeLocal(schedInput.value);
  if (!closesAt) {
    setMsg('Pick a future closing time.');
    return;
  }
  const res = await api(`/admin/api/canvases/${currentOpen.id}`, 'PATCH', { closesAt });
  if (!res.ok) {
    setMsg(res.data?.error || 'Could not set schedule.');
    return;
  }
  setMsg('Closing time saved.');
  refresh();
});

clearSchedBtn.addEventListener('click', async () => {
  if (!currentOpen) return;
  const res = await api(`/admin/api/canvases/${currentOpen.id}`, 'PATCH', { closesAt: null });
  if (!res.ok) {
    setMsg(res.data?.error || 'Could not clear schedule.');
    return;
  }
  setMsg('Closing time cleared.');
  refresh();
});

closeNowBtn.addEventListener('click', async () => {
  if (!currentOpen) return;
  if (!window.confirm(`Close "${currentOpen.title}" now? It cannot be reopened.`)) return;
  const res = await api(`/admin/api/canvases/${currentOpen.id}/close`, 'POST', {});
  if (!res.ok) {
    setMsg(res.data?.error || 'Could not close canvas.');
    return;
  }
  setMsg('Canvas closed.');
  refresh();
});

logoutBtn.addEventListener('click', async () => {
  await api('/admin/logout', 'POST', {});
  window.location.href = '/';
});

refresh();
