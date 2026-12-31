// Cards for one hidden drawing (sketch, reason, place, buttons), shared by the flagged list and the
// review requests in the moderation panel.

import { formatFaceKeyLabel } from '/js/solid-state.js';

function reasonLabel(item) {
  if (item.reason === 'hate_symbol') return 'Hate Symbol';
  if (item.reason === 'hate_text') return 'Hate Speech';
  if (item.reason === 'text') return 'Profanity (Auto-Safe)';
  if (item.reason === 'anatomy') return 'Explicit Anatomy';
  if (item.reason === 'shape') return 'Explicit Shape';
  if (item.reason === 'moderator') return 'Marked by a Moderator';
  return 'Flagged';
}

function drawThumbnail(canvas, item) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, w, h);

  // Subtle drafting grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = 1;
  for (let x = 24; x < w; x += 24) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 24; y < h; y += 24) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const b = item.bbox;
  const strokes = item.preview || [];
  if (!b || strokes.length === 0) return;

  const pad = 14;
  const bw = Math.max(1e-4, b.maxx - b.minx);
  const bh = Math.max(1e-4, b.maxy - b.miny);
  const scale = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
  const ox = (w - bw * scale) * 0.5 - b.minx * scale;
  const oy = (h - bh * scale) * 0.5 - b.miny * scale;

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    const pts = s.pts;
    if (!pts || pts.length === 0) continue;
    ctx.save();
    ctx.globalAlpha = Math.max(0.25, Math.min(1, s.opacity ?? 1));
    ctx.strokeStyle = s.color || '#18181b';
    ctx.fillStyle = s.color || '#18181b';
    const lw = Math.max(1.5, Math.min(10, (s.width || 2) * scale));
    ctx.lineWidth = lw;
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0][0] * scale + ox, pts[0][1] * scale + oy, lw * 0.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0][0] * scale + ox, pts[0][1] * scale + oy);
      for (let j = 1; j < pts.length; j++) {
        ctx.lineTo(pts[j][0] * scale + ox, pts[j][1] * scale + oy);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}

// actions: [{ label, busy, danger, title, run }]; `run` answers true when it worked.
export function buildCard(item, { portalBase, canvasId, onJump, note, actions = [] }) {
  const card = document.createElement('article');
  card.className = `flagged-card${item.category === 'hate' ? ' is-hate' : ''}`;

  const thumb = document.createElement('canvas');
  thumb.className = 'flagged-thumb';
  thumb.width = 200;
  thumb.height = 112;
  drawThumbnail(thumb, item);

  const meta = document.createElement('div');
  meta.className = 'flagged-meta';

  const badgeRow = document.createElement('div');
  badgeRow.className = 'flagged-badge-row';

  const badge = document.createElement('span');
  badge.className = `flagged-badge ${item.category === 'hate' ? 'hate' : 'nsfw'}`;
  badge.textContent = reasonLabel(item);

  const scoreEl = document.createElement('span');
  scoreEl.className = 'mono flagged-score';
  scoreEl.textContent = `${Math.round(item.score * 100)}% · ${item.strokeCount}m`;
  badgeRow.append(badge, scoreEl);

  if (item.face) {
    const faceTag = document.createElement('span');
    faceTag.className = 'flagged-badge face';
    faceTag.textContent = formatFaceKeyLabel(item.face);
    badgeRow.appendChild(faceTag);
  }

  const qStr = item.linkQuery
    || `?x=${encodeURIComponent(item.x)}&y=${encodeURIComponent(item.y)}&z=${encodeURIComponent(item.z)}`;
  const coordsUrl = `${portalBase}/canvas/${canvasId}${qStr}`;
  const coordLink = document.createElement('a');
  coordLink.className = 'flagged-coord-link mono';
  coordLink.href = coordsUrl;
  coordLink.textContent = `X ${Math.round(item.x)} · Y ${Math.round(item.y)} · Z ${Number(item.z).toFixed(1)}`;
  if (onJump) {
    coordLink.addEventListener('click', (e) => {
      e.preventDefault();
      onJump({ x: item.x, y: item.y, z: item.z, item });
    });
  }

  const noteEl = document.createElement('span');
  noteEl.className = 'card-hint';
  noteEl.textContent = note || '';

  const row = document.createElement('div');
  row.className = 'flagged-actions';
  const openLink = document.createElement('a');
  openLink.className = 'admin-btn secondary sm';
  openLink.href = coordsUrl;
  openLink.textContent = onJump ? 'Jump' : 'Inspect';
  if (onJump) {
    openLink.addEventListener('click', (e) => {
      e.preventDefault();
      onJump({ x: item.x, y: item.y, z: item.z, item });
    });
  }
  row.appendChild(openLink);

  for (const a of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `admin-btn ${a.danger ? 'danger' : 'secondary'} sm`;
    btn.textContent = a.label;
    if (a.title) btn.title = a.title;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = a.busy;
      if (!await a.run()) {
        btn.disabled = false;
        btn.textContent = a.label;
      }
    });
    row.appendChild(btn);
  }

  meta.append(badgeRow, coordLink, ...(note ? [noteEl] : []), row);
  card.append(thumb, meta);
  return card;
}
