// Scale-aware excavation of buried drawings and subtle Depth Glint discovery HUD.

import { drawZoomFromQ } from '../shared/codec.js';
import { traceSmoothPath } from '../shared/brushes/rng.js';

function boxesOverlap(a, b) {
  return a && b && a.maxx >= b.minx && a.minx <= b.maxx && a.maxy >= b.miny && a.miny <= b.maxy;
}

export function partitionExcavation(strokes, tileZ) {
  if (!strokes || strokes.length < 2) return { hasBuried: false };
  const scale = 2 ** tileZ;
  const drawZs = new Float64Array(strokes.length);
  const macroCandidates = [];

  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    const dz = Math.log2(drawZoomFromQ(s.q));
    drawZs[i] = dz;
    if (tileZ - dz >= 2 && s.width * scale >= 32) {
      macroCandidates.push(i);
    }
  }
  if (macroCandidates.length === 0) return { hasBuried: false };

  const macroSet = new Set();
  const fineSet = new Set();
  let maxDepthDelta = 0;
  let minMacroDrawZ = Infinity;

  for (let mi = 0; mi < macroCandidates.length; mi++) {
    const mIdx = macroCandidates[mi];
    const m = strokes[mIdx];
    const mDz = drawZs[mIdx];
    let coveredAny = false;
    for (let i = 0; i < mIdx; i++) {
      const f = strokes[i];
      if (drawZs[i] >= mDz + 2 && boxesOverlap(f._bbox, m._bbox)) {
        fineSet.add(i);
        coveredAny = true;
      }
    }
    if (coveredAny) {
      macroSet.add(mIdx);
      if (tileZ - mDz > maxDepthDelta) maxDepthDelta = tileZ - mDz;
      if (mDz < minMacroDrawZ) minMacroDrawZ = mDz;
    }
  }
  if (fineSet.size === 0) return { hasBuried: false };

  // Keep finer strokes painted inside the same micro-drawing layered cleanly together
  for (let i = 0; i < strokes.length; i++) {
    if (fineSet.has(i) || macroSet.has(i)) continue;
    if (drawZs[i] < minMacroDrawZ + 2) continue;
    for (const mIdx of macroSet) {
      if (boxesOverlap(strokes[i]._bbox, strokes[mIdx]._bbox)) {
        fineSet.add(i);
        break;
      }
    }
  }

  let firstMacroIdx = strokes.length;
  for (const mIdx of macroSet) {
    if (mIdx < firstMacroIdx) firstMacroIdx = mIdx;
  }

  const beforeMacro = [];
  const macroLayer = [];
  const fineEmerged = [];
  const afterMacro = [];

  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (macroSet.has(i)) macroLayer.push(s);
    else if (fineSet.has(i)) fineEmerged.push(s);
    else if (i < firstMacroIdx) beforeMacro.push(s);
    else afterMacro.push(s);
  }

  const carveStrength = Math.min(0.92, 0.54 + Math.max(0, maxDepthDelta - 2) * 0.2);
  return { hasBuried: true, beforeMacro, macroLayer, fineEmerged, afterMacro, carveStrength };
}

export function drawExcavationMask(mctx, fineStrokes, decodeFn, ox, oy, scale, carveStrength) {
  mctx.save();
  mctx.globalCompositeOperation = 'destination-out';
  mctx.lineCap = 'round';
  mctx.lineJoin = 'round';
  mctx.strokeStyle = '#000';
  mctx.fillStyle = '#000';

  const passes = [
    { pad: 24, alpha: carveStrength * 0.45 },
    { pad: 12, alpha: carveStrength * 0.85 },
  ];

  for (const pass of passes) {
    mctx.globalAlpha = Math.max(0.05, Math.min(1, pass.alpha));
    for (let i = 0; i < fineStrokes.length; i++) {
      const s = fineStrokes[i];
      const pts = decodeFn(s);
      if (!pts || pts.length === 0) continue;
      const w = Math.max(2, s.width * scale) + pass.pad;
      if (pts.length === 1) {
        mctx.beginPath();
        mctx.arc((pts[0].x - ox) * scale, (pts[0].y - oy) * scale, w * 0.5, 0, Math.PI * 2);
        mctx.fill();
      } else {
        const local = new Array(pts.length);
        for (let k = 0; k < pts.length; k++) {
          local[k] = { x: (pts[k].x - ox) * scale, y: (pts[k].y - oy) * scale, p: pts[k].p };
        }
        mctx.lineWidth = w;
        traceSmoothPath(mctx, local);
        mctx.stroke();
      }
    }
  }
  mctx.restore();
}

export function computeLocalBuriedEchoes(strokes, tileZ, tileWorld) {
  if (!strokes || strokes.length < 2) return [];
  const buckets = new Map();
  const cellSize = Math.max(1e-6, tileWorld / 8);

  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (!s._bbox) continue;
    let coverMacroZ = null;
    for (let j = i + 1; j < strokes.length; j++) {
      const m = strokes[j];
      if (m.q >= s.q * 4 && boxesOverlap(s._bbox, m._bbox)) {
        const mz = Math.log2(drawZoomFromQ(m.q));
        if (coverMacroZ === null || mz < coverMacroZ) coverMacroZ = mz;
      }
    }
    if (coverMacroZ === null) continue;
    const cx = (s._bbox.minx + s._bbox.maxx) * 0.5;
    const cy = (s._bbox.miny + s._bbox.maxy) * 0.5;
    const key = `${Math.floor(cx / cellSize)}:${Math.floor(cy / cellSize)}`;
    const drawZ = Math.log2(drawZoomFromQ(s.q));
    const targetZ = Math.max(tileZ + 2, Math.min(10, Math.round(drawZ)));
    let b = buckets.get(key);
    if (!b) {
      b = { sx: 0, sy: 0, count: 0, targetZ, buried: true, macroDrawZ: coverMacroZ };
      buckets.set(key, b);
    }
    b.sx += cx;
    b.sy += cy;
    b.count += 1;
    if (targetZ > b.targetZ) b.targetZ = targetZ;
    if (coverMacroZ < b.macroDrawZ) b.macroDrawZ = coverMacroZ;
  }

  return Array.from(buckets.values()).slice(0, 8).map((b) => ({
    x: b.sx / b.count,
    y: b.sy / b.count,
    targetZ: b.targetZ,
    count: b.count,
    buried: true,
    macroDrawZ: b.macroDrawZ,
  }));
}

export function collectVisibleEchoes(rawEchoes, camera, vw, vh) {
  if (!rawEchoes || rawEchoes.length === 0) return [];
  const curZ = camera.z;
  const merged = [];

  for (let i = 0; i < rawEchoes.length; i++) {
    const e = rawEchoes[i];
    if (e.targetZ <= curZ + 1.2) continue;
    if (e.buried && e.macroDrawZ != null && curZ >= e.macroDrawZ + 2.5) continue;
    const scr = camera.worldToScreen(e.x, e.y, vw, vh);
    if (scr.x < 16 || scr.x > vw - 16 || scr.y < 16 || scr.y > vh - 16) continue;

    let hit = null;
    for (let j = 0; j < merged.length; j++) {
      if (Math.hypot(merged[j].sx - scr.x, merged[j].sy - scr.y) < 36) {
        hit = merged[j];
        break;
      }
    }
    if (hit) {
      hit.count += e.count || 1;
      if (e.targetZ > hit.targetZ) hit.targetZ = e.targetZ;
      if (e.buried) hit.buried = true;
    } else if (merged.length < 12) {
      merged.push({
        x: e.x,
        y: e.y,
        sx: scr.x,
        sy: scr.y,
        targetZ: e.targetZ,
        count: e.count || 1,
        buried: Boolean(e.buried),
      });
    }
  }
  return merged;
}

export function createDepthHud(containerEl, stageEl, camera, renderer, opts = {}) {
  let glintsEnabled = true;
  let visibleEchoes = [];
  let cycleIdx = 0;

  const pill = document.createElement('div');
  pill.className = 'depth-pill ui-adaptive hidden';

  const diveBtn = document.createElement('button');
  diveBtn.type = 'button';
  diveBtn.className = 'depth-dive';
  diveBtn.setAttribute('aria-label', 'Zoom into hidden drawing');
  const spark = document.createElement('span');
  spark.className = 'depth-spark';
  spark.setAttribute('aria-hidden', 'true');
  spark.textContent = '\u2726';
  const countLbl = document.createElement('span');
  countLbl.className = 'depth-count';
  diveBtn.append(spark, countLbl);

  const eyeBtn = document.createElement('button');
  eyeBtn.type = 'button';
  eyeBtn.className = 'depth-toggle';
  eyeBtn.textContent = 'Hide';
  eyeBtn.setAttribute('aria-label', 'Toggle hidden drawing markers');
  eyeBtn.setAttribute('aria-pressed', 'true');

  pill.append(diveBtn, eyeBtn);
  containerEl.appendChild(pill);

  function diveTo(echo) {
    if (renderer.prefetchView) renderer.prefetchView(echo.x, echo.y, echo.targetZ);
    camera.animateTo(echo.x, echo.y, echo.targetZ, {
      onFrame() {
        renderer.scheduleDraw(true);
        if (opts.onCameraChange) opts.onCameraChange();
      },
    });
  }

  diveBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.detail > 0) diveBtn.blur();
    if (visibleEchoes.length === 0) return;
    const echo = visibleEchoes[cycleIdx % visibleEchoes.length];
    cycleIdx = (cycleIdx + 1) % visibleEchoes.length;
    diveTo(echo);
  });

  eyeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.detail > 0) eyeBtn.blur();
    glintsEnabled = !glintsEnabled;
    eyeBtn.textContent = glintsEnabled ? 'Hide' : 'Show';
    eyeBtn.setAttribute('aria-pressed', String(glintsEnabled));
    renderer.scheduleDraw();
  });

  stageEl.addEventListener('click', (e) => {
    if (!glintsEnabled || visibleEchoes.length === 0) return;
    if (opts.canClickGlint && !opts.canClickGlint()) return;
    const rect = stageEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    for (const echo of visibleEchoes) {
      if (Math.hypot(echo.sx - sx, echo.sy - sy) <= 22) {
        diveTo(echo);
        break;
      }
    }
  });

  const reduceMotion = () => typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function drawOverlay(ctx, vw, vh, now) {
    visibleEchoes = collectVisibleEchoes(renderer.getVisibleEchoes(), camera, vw, vh);
    const n = visibleEchoes.length;
    pill.classList.toggle('hidden', n === 0);
    if (n === 0) return false;
    countLbl.textContent = n === 1 ? '1 hidden' : `${n} hidden`;
    diveBtn.title = `Zoom into hidden drawing (${n} in view)`;
    if (!glintsEnabled) return false;

    const anim = !reduceMotion();
    const t = anim ? (now * 0.0014) : 0.35;
    ctx.save();
    for (let i = 0; i < n; i++) {
      const e = visibleEchoes[i];
      const phase = (t + i * 0.37) % 1;
      const ringR = 6 + phase * 12;
      const ringAlpha = anim ? (1 - phase) * 0.55 : 0.4;

      // Expanding subtle lens ring (dual-toned so visible on black or white)
      ctx.beginPath();
      ctx.arc(e.sx, e.sy, ringR, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(15, 23, 42, ${(ringAlpha * 0.55).toFixed(3)})`;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.strokeStyle = `rgba(56, 189, 248, ${ringAlpha.toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Delicate 4-point star pinpoint
      const r = 4.2 + (anim ? Math.sin(t * Math.PI * 2 + i) * 0.7 : 0);
      ctx.beginPath();
      ctx.moveTo(e.sx, e.sy - r);
      ctx.lineTo(e.sx + r * 0.35, e.sy - r * 0.35);
      ctx.lineTo(e.sx + r, e.sy);
      ctx.lineTo(e.sx + r * 0.35, e.sy + r * 0.35);
      ctx.lineTo(e.sx, e.sy + r);
      ctx.lineTo(e.sx - r * 0.35, e.sy + r * 0.35);
      ctx.lineTo(e.sx - r, e.sy);
      ctx.lineTo(e.sx - r * 0.35, e.sy - r * 0.35);
      ctx.closePath();
      ctx.fillStyle = '#e0f2fe';
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.75)';
      ctx.lineWidth = 1.2;
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
    return anim;
  }

  renderer.setDepthOverlay(drawOverlay);

  return {
    updateContrast(isDark) {
      pill.classList.toggle('on-dark', isDark);
    },
  };
}
