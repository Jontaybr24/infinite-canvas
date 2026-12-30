// Moderator Dashboard (/mod) — read-only canvas overview, Flagged/Hate review panel, and moderation links.

import { createFlaggedPanel } from './flagged-panel.js';
import { createStatsPanel } from './stats-panel.js';

const identityEl = document.getElementById('mod-identity');
const statusBanner = document.getElementById('status-banner');
const statusMsg = document.getElementById('status-msg');
const rowsEl = document.getElementById('canvas-rows');
const canvasCountEl = document.getElementById('canvas-count');
const canvasSelect = document.getElementById('flagged-canvas-select');
const flaggedMount = document.getElementById('mod-flagged-panel');
const statsMount = document.getElementById('mod-stats-panel');
const logoutBtn = document.getElementById('mod-logout-btn');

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

function setBanner(text, isError = false) {
  if (!text) {
    statusBanner.classList.add('hidden');
    return;
  }
  statusMsg.textContent = text;
  statusBanner.classList.toggle('error', isError);
  statusBanner.classList.remove('hidden');
}

const flaggedPanel = createFlaggedPanel(flaggedMount, {
  portalBase: '/mod',
  canDelete: false,
});
const statsPanel = statsMount ? createStatsPanel(statsMount, { portalBase: '/mod' }) : null;

let allCanvases = [];

async function refresh() {
  const res = await api('/mod/api/overview');
  if (!res.ok || !res.data) {
    setBanner('Could not load moderator overview.', true);
    return;
  }
  const { username, role, openCanvas, canvases } = res.data;
  allCanvases = canvases || [];
  if (identityEl) {
    identityEl.textContent = `${role === 'master' ? 'Master' : 'Mod'}: ${username}`;
  }
  canvasCountEl.textContent = `${allCanvases.length} total`;

  const prevSelected = Number(canvasSelect.value) || (openCanvas ? openCanvas.id : allCanvases[0]?.id || 0);
  canvasSelect.textContent = '';
  for (const c of allCanvases) {
    const opt = document.createElement('option');
    opt.value = String(c.id);
    opt.textContent = `${c.title} (${c.state === 'open' ? 'Live' : 'Closed'})`;
    if (c.id === prevSelected) opt.selected = true;
    canvasSelect.appendChild(opt);
  }

  const targetCanvas = allCanvases.find((c) => c.id === Number(canvasSelect.value)) || allCanvases[0];
  if (targetCanvas) {
    flaggedPanel.setCanvas(targetCanvas.id, targetCanvas.title);
    if (statsPanel) statsPanel.setCanvas(targetCanvas.id);
  } else if (statsPanel) {
    statsPanel.setCanvas(null);
  }

  rowsEl.textContent = '';
  for (const c of allCanvases) {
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

    const tdAct = document.createElement('td');
    const modLink = document.createElement('a');
    modLink.href = `/mod/canvas/${c.id}`;
    modLink.textContent = 'Moderate';
    tdAct.appendChild(modLink);
    if (c.state === 'closed') {
      tdAct.append(' · ');
      const viewLink = document.createElement('a');
      viewLink.href = `/gallery/${c.id}`;
      viewLink.textContent = 'View';
      tdAct.appendChild(viewLink);
    }

    tr.append(tdTitle, tdState, tdMarks, tdFill, tdAct);
    rowsEl.appendChild(tr);
  }
}

canvasSelect.addEventListener('change', () => {
  const c = allCanvases.find((x) => x.id === Number(canvasSelect.value));
  if (c) {
    flaggedPanel.setCanvas(c.id, c.title);
    if (statsPanel) statsPanel.setCanvas(c.id);
  }
});

logoutBtn.addEventListener('click', async () => {
  await api('/mod/logout', 'POST', {});
  window.location.href = '/';
});

refresh();
