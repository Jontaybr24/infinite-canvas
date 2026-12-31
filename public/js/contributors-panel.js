// Anonymous Gallery Contributors drawer (/gallery/:id): smart grouped drawings + Artist 1..N attribution.

import { formatFaceKeyLabel } from './solid-state.js';

function drawPreview(canvas, item) {
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, w, h);
  const b = item.bbox;
  const strokes = item.preview || [];
  if (!b || strokes.length === 0) return;

  const pad = 12;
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
    const lw = Math.max(1.4, Math.min(9, (s.width || 2) * scale));
    ctx.lineWidth = lw;
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0][0] * scale + ox, pts[0][1] * scale + oy, lw * 0.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0][0] * scale + ox, pts[0][1] * scale + oy);
      for (let j = 1; j < pts.length; j++) ctx.lineTo(pts[j][0] * scale + ox, pts[j][1] * scale + oy);
      ctx.stroke();
    }
    ctx.restore();
  }
}

export function createContributorsPanel(drawerEl, bodyEl, opts = {}) {
  let canvasId = null;
  let safeMode = true;
  let report = null;
  let loading = false;
  let filterMode = 'all'; // 'all' | 'collab'
  let selectedArtist = 0; // 0 = all, or artistNumber

  let paintGen = 0;
  let paintRaf = 0;

  function render() {
    paintGen += 1;
    if (paintRaf) { cancelAnimationFrame(paintRaf); paintRaf = 0; }
    bodyEl.textContent = '';
    if (loading) {
      const p = document.createElement('p');
      p.className = 'contrib-empty';
      p.textContent = 'Analyzing drawings and anonymous contributors…';
      bodyEl.appendChild(p);
      return;
    }
    if (!report) {
      const p = document.createElement('p');
      p.className = 'contrib-empty';
      p.textContent = 'No contributor data yet.';
      bodyEl.appendChild(p);
      return;
    }

    const summary = document.createElement('div');
    summary.className = 'contrib-summary';
    const mkPill = (num, lbl) => {
      const d = document.createElement('div');
      d.className = 'contrib-stat';
      d.innerHTML = `<span class="contrib-stat-num mono">${Number(num || 0).toLocaleString('en-US')}</span><span class="contrib-stat-lbl">${lbl}</span>`;
      return d;
    };
    summary.append(
      mkPill(report.totalArtists, 'Artists'),
      mkPill(report.totalDrawings, 'Drawings'),
      mkPill(report.collaborativeDrawings, 'Collabs'),
    );
    bodyEl.appendChild(summary);

    // Filter tabs
    const tabs = document.createElement('div');
    tabs.className = 'contrib-tabs';
    const mkTab = (id, label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'contrib-tab' + (filterMode === id && selectedArtist === 0 ? ' active' : '');
      b.textContent = label;
      b.addEventListener('click', () => { filterMode = id; selectedArtist = 0; render(); });
      return b;
    };
    tabs.append(
      mkTab('all', `All Drawings (${report.totalDrawings})`),
      mkTab('collab', `Collaborations (${report.collaborativeDrawings})`),
    );
    bodyEl.appendChild(tabs);

    // Anonymous Artist 1..N chips
    if (report.artists && report.artists.length > 0) {
      const artistsRow = document.createElement('div');
      artistsRow.className = 'contrib-artists';
      const maxShown = Math.min(report.artists.length, 40);
      for (let i = 0; i < maxShown; i++) {
        const a = report.artists[i];
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'contrib-artist-chip' + (selectedArtist === a.artistNumber ? ' active' : '');
        chip.textContent = a.repeatVisits > 1 ? `${a.label} · ${a.drawingCount}d ↻` : `${a.label} · ${a.drawingCount}d`;
        chip.title = `${a.label}: ${a.drawingCount} drawing${a.drawingCount === 1 ? '' : 's'}, ${a.strokeCount} marks${a.repeatVisits > 1 ? `, ${a.repeatVisits} sessions` : ''}`;
        chip.addEventListener('click', () => {
          selectedArtist = selectedArtist === a.artistNumber ? 0 : a.artistNumber;
          render();
        });
        artistsRow.appendChild(chip);
      }
      bodyEl.appendChild(artistsRow);
    }

    const filtered = (report.drawings || []).filter((d) => {
      if (selectedArtist > 0) return d.contributors.some((c) => c.artistNumber === selectedArtist);
      if (filterMode === 'collab') return d.isCollaborative;
      return true;
    });

    if (filtered.length === 0) {
      const p = document.createElement('p');
      p.className = 'contrib-empty';
      p.textContent = filterMode === 'collab'
        ? 'No multi-artist collaborative drawings found yet.'
        : 'No drawings match this filter.';
      bodyEl.appendChild(p);
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'contrib-grid';
    const pendingThumbs = [];
    for (const d of filtered) {
      const card = document.createElement('article');
      card.className = 'contrib-card' + (d.isCollaborative ? ' is-collab' : '');

      const thumb = document.createElement('canvas');
      thumb.className = 'contrib-thumb';
      thumb.width = 220;
      thumb.height = 120;
      pendingThumbs.push({ thumb, d });

      const meta = document.createElement('div');
      meta.className = 'contrib-meta';

      const top = document.createElement('div');
      top.className = 'contrib-card-top';
      const kindBadge = document.createElement('span');
      kindBadge.className = 'contrib-badge' + (d.isCollaborative ? ' collab' : '');
      kindBadge.textContent = `${d.kind} #${d.index}`;
      const marks = document.createElement('span');
      marks.className = 'mono contrib-marks';
      marks.textContent = `${d.strokeCount}m`;
      top.append(kindBadge, marks);
      if (d.face) {
        const fb = document.createElement('span');
        fb.className = 'contrib-badge face';
        fb.textContent = formatFaceKeyLabel(d.face);
        top.appendChild(fb);
      }

      const credits = document.createElement('div');
      credits.className = 'contrib-credits';
      for (const c of d.contributors) {
        const tag = document.createElement('span');
        tag.className = 'contrib-credit-pill';
        tag.textContent = d.contributors.length > 1 ? `${c.label} (${c.sharePct}%)` : c.label;
        credits.appendChild(tag);
      }

      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'contrib-jump-btn';
      jumpBtn.textContent = 'View on Canvas';
      jumpBtn.addEventListener('click', () => {
        if (opts.onJump) opts.onJump({ x: d.x, y: d.y, z: d.z, solid: d.solid, face: d.faceIndex, view: d.view, bbox: d.bbox });
      });

      meta.append(top, credits, jumpBtn);
      card.append(thumb, meta);
      grid.appendChild(card);
    }
    bodyEl.appendChild(grid);
    // Batch-paint preview thumbnails (4/frame) so opening Contributors with 120 drawings never hangs
    const gen = paintGen;
    let cursor = 0;
    const paintBatch = () => {
      paintRaf = 0;
      if (gen !== paintGen) return;
      const end = Math.min(pendingThumbs.length, cursor + 4);
      for (; cursor < end; cursor++) {
        drawPreview(pendingThumbs[cursor].thumb, pendingThumbs[cursor].d);
      }
      if (cursor < pendingThumbs.length) paintRaf = requestAnimationFrame(paintBatch);
    };
    if (pendingThumbs.length > 0) paintRaf = requestAnimationFrame(paintBatch);
  }

  async function refresh() {
    if (!canvasId) return;
    loading = true;
    render();
    try {
      const res = await fetch(`/api/canvases/${canvasId}/contributors?safe=${safeMode ? '1' : '0'}`, { credentials: 'same-origin' });
      report = res.ok ? await res.json() : null;
    } catch {
      report = null;
    }
    loading = false;
    render();
  }

  return {
    setCanvas(id) {
      canvasId = id;
      if (!drawerEl.classList.contains('hidden')) refresh();
    },
    setSafeMode(enabled) {
      const next = Boolean(enabled);
      if (next === safeMode) return;
      safeMode = next;
      if (!drawerEl.classList.contains('hidden')) refresh();
      else report = null;
    },
    open() {
      drawerEl.classList.remove('hidden');
      if (!report) refresh();
    },
    close() {
      drawerEl.classList.add('hidden');
    },
    refresh,
  };
}
