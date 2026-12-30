// Gallery page: lists completed canvases newest first with live-rendered home previews.

import { decodePoints, fromBase64 } from '../shared/codec.js';
import { drawStrokeToCtx } from '../shared/brushes/index.js';
import { bindNsfwToggle } from './safe-mode.js';
import { createVisitGate } from './visit-gate.js';
import { createAccountHud } from './account-hud.js';
import { initPwa } from './pwa.js';
import { fetchCanvases, fetchTile } from './net.js';

const listEl = document.getElementById('gallery-list');
const emptyEl = document.getElementById('gallery-empty');
const nsfwToggle = document.getElementById('nsfw-toggle');
const whatsNewLink = document.getElementById('whats-new-link');
const actionsEl = document.querySelector('.gallery-actions');
const previewCards = []; // { canvasEl, decoded, flaggedIds }
let nsfwEnabled = true;

let nsfwCtl = null;
const visitGate = createVisitGate({
  whatsNewLinkEl: whatsNewLink,
  showVisitPosts: false,
  onAgeChoice(choice) {
    if (choice === 'under18' && nsfwCtl) nsfwCtl.setEnabled(true, true);
  },
});

nsfwCtl = bindNsfwToggle(nsfwToggle, (enabled) => {
  nsfwEnabled = enabled;
  const paintQueue = [...previewCards];
  function flushNext() {
    const card = paintQueue.shift();
    if (!card) return;
    paintPreviewCard(card);
    if (paintQueue.length > 0) requestAnimationFrame(flushNext);
  }
  if (paintQueue.length > 0) requestAnimationFrame(flushNext);
}, {
  beforeDisable: (allow) => visitGate.guardSafeModeDisable(allow),
});
nsfwEnabled = nsfwCtl.isEnabled();
initPwa();
visitGate.start();
const galleryAcct = createAccountHud(actionsEl);
galleryAcct.updateContrast(true);

function formatDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatDateRange(c) {
  const a = formatDate(c.startedAt);
  const b = formatDate(c.closedAt);
  if (!b || a === b) return a;
  return `${a} \u2013 ${b}`;
}

function formatMarks(n) {
  const num = Number(n || 0);
  return `${num.toLocaleString('en-US')} ${num === 1 ? 'mark' : 'marks'}`;
}

function paintPreviewCard(card) {
  const { canvasEl, decoded, flaggedIds } = card;
  const w = 480;
  const h = 300;
  canvasEl.width = w;
  canvasEl.height = h;
  const ctx = canvasEl.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  const zoom = 0.45;
  const ox = -(w * 0.5) / zoom;
  const oy = -(h * 0.5) / zoom;

  for (let i = 0; i < decoded.length; i++) {
    const s = decoded[i];
    if (nsfwEnabled && flaggedIds.has(s.id)) continue;
    const local = s._pts.map((p) => ({
      x: (p.x - ox) * zoom,
      y: (p.y - oy) * zoom,
      p: p.p,
    }));
    drawStrokeToCtx(
      ctx,
      local,
      { color: s.color, opacity: s.opacity, width: s.width * zoom },
      s.brush,
      s.seed,
    );
  }
}

async function renderHomePreview(canvasEl, canvasId) {
  canvasEl.width = 480;
  canvasEl.height = 300;
  const ctx = canvasEl.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 480, 300);

  // Fetch the 4 tiles surrounding world (0,0) at z=-1 (covers [-1024, 1024] in world space)
  const z = -1;
  const coords = [[-1, -1], [0, -1], [-1, 0], [0, 0]];
  const responses = await Promise.all(
    coords.map(([tx, ty]) => fetchTile(canvasId, z, tx, ty).catch(() => null)),
  );

  const byId = new Map();
  for (const res of responses) {
    if (!res || !res.ok || !res.data || !Array.isArray(res.data.strokes)) continue;
    for (const s of res.data.strokes) {
      if (!byId.has(s.id)) byId.set(s.id, s);
    }
  }
  const strokes = Array.from(byId.values()).sort((a, b) => a.id - b.id);
  const decoded = [];

  for (const s of strokes) {
    try {
      const pts = decodePoints(s.ptsBytes || fromBase64(s.pts), s.ox, s.oy, s.q);
      decoded.push({ ...s, _pts: pts });
    } catch {
      // skip bad stroke
    }
  }

  const flaggedIds = new Set();
  for (let i = 0; i < decoded.length; i++) {
    if ((decoded[i].f || 0) > 0) flaggedIds.add(decoded[i].id);
  }
  const card = { canvasEl, decoded, flaggedIds };
  previewCards.push(card);
  paintPreviewCard(card);
}

async function loadGallery() {
  const res = await fetchCanvases();
  if (!res.ok || !res.data) return;
  const canvases = res.data.canvases || [];
  if (canvases.length === 0) {
    emptyEl.classList.remove('hidden');
    return;
  }

  for (const c of canvases) {
    const link = document.createElement('a');
    link.className = 'gallery-item';
    link.href = `/gallery/${c.id}`;

    const preview = document.createElement('canvas');
    preview.className = 'gallery-preview';
    preview.setAttribute('aria-label', `${c.title} preview`);

    const meta = document.createElement('div');
    meta.className = 'gallery-meta';
    const title = document.createElement('p');
    title.className = 'gallery-title';
    title.textContent = c.title;
    const sub = document.createElement('p');
    sub.className = 'gallery-sub';
    const artistsTxt = c.artistCount > 0 ? ` \u00b7 ${c.artistCount} ${c.artistCount === 1 ? 'artist' : 'artists'}` : '';
    sub.textContent = `${formatDateRange(c)} \u00b7 ${formatMarks(c.strokeCount)}${artistsTxt}`;

    const contribLink = document.createElement('a');
    contribLink.className = 'gallery-contrib-link';
    contribLink.href = `/gallery/${c.id}?contributors=1`;
    contribLink.textContent = 'View Contributors \u2192';
    contribLink.addEventListener('click', (e) => e.stopPropagation());

    meta.append(title, sub, contribLink);
    link.append(preview, meta);
    listEl.appendChild(link);

    renderHomePreview(preview, c.id);
  }
}

loadGallery();
