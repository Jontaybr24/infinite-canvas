// Anonymous Drawing Stats & Live Unique Painters dashboard widget (shared by /master, /admin, and /mod).

import { formatFaceKeyLabel } from '/js/solid-state.js';

function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function fmtInk(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(Math.round(v));
}

function fmtBucketTime(ts, range) {
  const d = new Date(ts);
  if (range === '24h') return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit' });
}

export function createStatsPanel(containerEl, { portalBase = '/mod' } = {}) {
  let canvasId = null;
  let range = '24h';
  let data = null;
  let hoverIdx = -1;
  let timer = 0;

  const wrap = document.createElement('div');
  wrap.className = 'stats-panel';

  const topRow = document.createElement('div');
  topRow.className = 'stats-controls';

  const liveBadge = document.createElement('span');
  liveBadge.className = 'live-painters-pill mono';
  liveBadge.innerHTML = '<span class="live-dot" aria-hidden="true"></span><span class="live-painters-text">0 live painters</span>';
  const liveText = liveBadge.querySelector('.live-painters-text');

  const rangeBtns = document.createElement('div');
  rangeBtns.className = 'preset-row';
  const ranges = [['24h', '24h'], ['7d', '7d'], ['canvas', 'Full Canvas']];
  const rangeMap = new Map();
  for (const [id, label] of ranges) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'preset-btn' + (id === range ? ' active' : '');
    b.textContent = label;
    b.addEventListener('click', () => {
      range = id;
      for (const [k, btn] of rangeMap) btn.classList.toggle('active', k === range);
      refresh();
    });
    rangeMap.set(id, b);
    rangeBtns.appendChild(b);
  }
  topRow.append(liveBadge, rangeBtns);

  const statGrid = document.createElement('div');
  statGrid.className = 'stat-grid';
  const mkStat = (label) => {
    const box = document.createElement('div');
    box.className = 'stat-box';
    const l = document.createElement('div'); l.className = 'stat-label'; l.textContent = label;
    const v = document.createElement('div'); v.className = 'stat-val mono'; v.textContent = '0';
    box.append(l, v);
    statGrid.appendChild(box);
    return v;
  };
  const vActive15m = mkStat('Active (15m)');
  const vCanvasUnique = mkStat('Unique Painters');
  const vReturning = mkStat('Returning (Anon)');
  const vTotalInk = mkStat('Total Ink');

  const chartCard = document.createElement('div');
  chartCard.className = 'ink-chart-wrap';
  const chartHead = document.createElement('div');
  chartHead.className = 'ink-chart-head';
  const chartTitle = document.createElement('span');
  chartTitle.className = 'field-lbl';
  chartTitle.textContent = 'Ink Over Time (Anonymous)';
  const chartTip = document.createElement('span');
  chartTip.className = 'mono card-hint';
  chartTip.textContent = 'Hover bars for detail';
  chartHead.append(chartTitle, chartTip);

  const chartCanvas = document.createElement('canvas');
  chartCanvas.className = 'ink-chart-canvas';
  chartCanvas.height = 156;
  chartCard.append(chartHead, chartCanvas);

  const metaStrip = document.createElement('div');
  metaStrip.className = 'stats-meta-strip';

  wrap.append(topRow, statGrid, chartCard, metaStrip);
  containerEl.textContent = '';
  containerEl.appendChild(wrap);

  function drawChart() {
    const rect = chartCanvas.getBoundingClientRect();
    const cssW = Math.max(240, Math.round(rect.width || 560));
    const cssH = 156;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    chartCanvas.width = Math.round(cssW * dpr);
    chartCanvas.height = Math.round(cssH * dpr);
    const ctx = chartCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const series = (data && Array.isArray(data.inkOverTime)) ? data.inkOverTime : [];
    const padL = 8, padR = 8, padT = 16, padB = 24;
    const w = cssW - padL - padR;
    const h = cssH - padT - padB;

    // Horizontal grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 3; i++) {
      const y = padT + (h * i) / 3;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + w, y); ctx.stroke();
    }

    if (series.length === 0) return;
    let maxInk = 1;
    for (const pt of series) if (pt.ink > maxInk) maxInk = pt.ink;

    const n = series.length;
    const slotW = w / n;
    const barW = Math.max(3, slotW * 0.62);

    // Area fill under curve
    const grad = ctx.createLinearGradient(0, padT, 0, padT + h);
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.34)');
    grad.addColorStop(1, 'rgba(124, 58, 237, 0.03)');
    ctx.beginPath();
    ctx.moveTo(padL + slotW * 0.5, padT + h);
    for (let i = 0; i < n; i++) {
      const cx = padL + (i + 0.5) * slotW;
      const cy = padT + h - (series[i].ink / maxInk) * h;
      ctx.lineTo(cx, cy);
    }
    ctx.lineTo(padL + (n - 0.5) * slotW, padT + h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Bars
    for (let i = 0; i < n; i++) {
      const pt = series[i];
      const bh = Math.max(pt.ink > 0 ? 2 : 0, (pt.ink / maxInk) * h);
      const x = padL + i * slotW + (slotW - barW) * 0.5;
      const y = padT + h - bh;
      ctx.fillStyle = i === hoverIdx ? '#38bdf8' : 'rgba(56, 189, 248, 0.68)';
      ctx.fillRect(x, y, barW, bh);
    }

    // X labels (start, mid, end)
    ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textBaseline = 'top';
    const idxs = [0, Math.floor((n - 1) / 2), n - 1];
    for (const idx of idxs) {
      const label = fmtBucketTime(series[idx].ts, range);
      const x = padL + (idx + 0.5) * slotW;
      ctx.textAlign = idx === 0 ? 'left' : idx === n - 1 ? 'right' : 'center';
      ctx.fillText(label, idx === 0 ? padL : idx === n - 1 ? padL + w : x, padT + h + 7);
    }
  }

  function renderMeta() {
    metaStrip.textContent = '';
    if (!data) return;
    if (data.topBrushes && data.topBrushes.length > 0) {
      const g = document.createElement('div');
      g.className = 'stats-chips';
      const lbl = document.createElement('span'); lbl.className = 'card-hint'; lbl.textContent = 'Top brushes:';
      g.appendChild(lbl);
      for (const b of data.topBrushes) {
        const chip = document.createElement('span');
        chip.className = 'stats-chip mono';
        chip.textContent = `${b.brush} (${fmtNum(b.strokes)})`;
        g.appendChild(chip);
      }
      metaStrip.appendChild(g);
    }
    if (data.faces && data.faces.length > 1) {
      const g = document.createElement('div');
      g.className = 'stats-chips';
      const lbl = document.createElement('span'); lbl.className = 'card-hint'; lbl.textContent = '3D Faces:';
      g.appendChild(lbl);
      for (const f of data.faces) {
        const chip = document.createElement('span');
        chip.className = 'stats-chip mono';
        chip.textContent = `${formatFaceKeyLabel(f.face)} · ${fmtNum(f.strokes)}m · ${f.painters}p`;
        g.appendChild(chip);
      }
      metaStrip.appendChild(g);
    }
  }

  function render() {
    if (!data) return;
    const lp = Number(data.livePainters || 0);
    liveText.textContent = `${fmtNum(lp)} live unique painter${lp === 1 ? '' : 's'}`;
    vActive15m.textContent = fmtNum(data.active15m);
    vCanvasUnique.textContent = fmtNum(data.canvasUniquePainters);
    vReturning.textContent = fmtNum(data.canvasReturningPainters);
    vTotalInk.textContent = fmtInk(data.totalInk);
    drawChart();
    renderMeta();
  }

  chartCanvas.addEventListener('pointermove', (e) => {
    const series = (data && data.inkOverTime) || [];
    if (series.length === 0) return;
    const rect = chartCanvas.getBoundingClientRect();
    const frac = Math.max(0, Math.min(0.9999, (e.clientX - rect.left - 8) / Math.max(1, rect.width - 16)));
    const idx = Math.floor(frac * series.length);
    if (idx !== hoverIdx) {
      hoverIdx = idx;
      const pt = series[idx];
      chartTip.textContent = `${fmtBucketTime(pt.ts, range)} · ${fmtInk(pt.ink)} ink · ${fmtNum(pt.strokes)} marks · ${pt.painters} painter${pt.painters === 1 ? '' : 's'}`;
      drawChart();
    }
  });
  chartCanvas.addEventListener('pointerleave', () => {
    hoverIdx = -1;
    chartTip.textContent = 'Hover bars for detail';
    drawChart();
  });

  async function refresh() {
    const qs = new URLSearchParams({ range });
    if (canvasId) qs.set('canvasId', String(canvasId));
    try {
      const res = await fetch(`${portalBase}/api/stats?${qs}`, { credentials: 'same-origin' });
      if (!res.ok) return;
      data = await res.json();
      render();
    } catch { /* ignore transient offline */ }
  }

  window.addEventListener('resize', drawChart);
  timer = setInterval(() => { if (!document.hidden) refresh(); }, 15_000);

  return {
    setCanvas(id) {
      canvasId = id;
      refresh();
    },
    refresh,
    destroy() {
      clearInterval(timer);
      window.removeEventListener('resize', drawChart);
    },
  };
}
