// Scale-aware gradient shifting for buried drawings and subtle Depth Glint discovery HUD.

import { drawZoomFromQ } from '../shared/codec.js';
import { computeMacroShiftStrength, hexLightness } from './macro-shift.js';

function boxesOverlap(a, b) {
  return a && b && a.maxx >= b.minx && a.minx <= b.maxx && a.maxy >= b.miny && a.miny <= b.maxy;
}

function effectiveScaleZ(s) {
  const dz = Math.log2(drawZoomFromQ(s.q));
  // A massive blackout/wash brushstroke (>= 64 px wide at its own draw zoom, like a 160 px
  // covering stroke over 6 px pen lines) acts visually as a coarser macro layer.
  const screenWAtDraw = s.width * (2 ** dz);
  if (screenWAtDraw >= 64) {
    return dz - Math.log2(screenWAtDraw / 8);
  }
  return dz;
}

export function partitionExcavation(strokes, tileZ, tileOriginX = null, tileOriginY = null) {
  if (!strokes || strokes.length === 0) return { hasBuried: false };
  const n = strokes.length;
  const scale = 2 ** tileZ;
  const drawZs = new Float64Array(n);
  const macroCandidates = [];
  const macroMeta = new Map(); // mIdx -> { maxFineZ, fineLSum, fineCount, macroDz }
  let maxDrawZ = -Infinity;
  let minMacroDz = Infinity;
  let minMacroDrawZ = Infinity;

  for (let i = 0; i < n; i++) {
    const s = strokes[i];
    const dz = effectiveScaleZ(s);
    drawZs[i] = dz;
    if (dz > maxDrawZ) maxDrawZ = dz;
    if (tileZ - dz >= 1.15 && s.width * scale >= 16) {
      macroCandidates.push(i);
      if (dz < minMacroDz) minMacroDz = dz;
      // Pre-seed globally consistent cover metadata from server/StrokeStore so macro shifts
      // identically across EVERY tile it spans (zero tile-boundary grid seams!)
      if (s.cover && s.cover.fineZ >= dz + 1.0) {
        macroMeta.set(i, {
          maxFineZ: s.cover.fineZ,
          fineLSum: s.cover.fineL,
          fineCount: 1,
          macroDz: dz,
        });
        if (dz < minMacroDrawZ) minMacroDrawZ = dz;
      }
    }
  }
  if (macroCandidates.length === 0) return { hasBuried: false };

  const fineSet = new Set();
  const canHaveLocalBuried = maxDrawZ >= minMacroDz + 1.0;

  // Use exact overlap checks directly for <= 24 macros, or a properly anchored 8x8 spatial grid
  // when > 24 so dense 3,000-stroke tiles stay O(N) (< 1 ms) without any grid-clamping misses.
  const useGrid = macroCandidates.length > 24;
  let gOriginX = tileOriginX;
  let gOriginY = tileOriginY;
  let cellSize = Math.max(1e-6, (512 / scale) / 8);
  let grid = null;

  if (useGrid) {
    if (gOriginX === null || gOriginY === null) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < n; i++) {
        const b = strokes[i]._bbox;
        if (!b) continue;
        const cx = (b.minx + b.maxx) * 0.5;
        const cy = (b.miny + b.maxy) * 0.5;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
      }
      gOriginX = Number.isFinite(minX) ? minX : 0;
      gOriginY = Number.isFinite(minY) ? minY : 0;
      cellSize = Math.max(1e-6, Math.max(maxX - minX, maxY - minY, 512 / scale) / 8);
    }
    grid = new Array(64);
    for (let mi = 0; mi < macroCandidates.length; mi++) {
      const mIdx = macroCandidates[mi];
      const b = strokes[mIdx]._bbox;
      if (!b) continue;
      const cx0 = Math.max(0, Math.min(7, Math.floor((b.minx - gOriginX) / cellSize)));
      const cx1 = Math.max(0, Math.min(7, Math.floor((b.maxx - gOriginX) / cellSize)));
      const cy0 = Math.max(0, Math.min(7, Math.floor((b.miny - gOriginY) / cellSize)));
      const cy1 = Math.max(0, Math.min(7, Math.floor((b.maxy - gOriginY) / cellSize)));
      for (let cy = cy0; cy <= cy1; cy++) {
        const rowOff = cy * 8;
        for (let cx = cx0; cx <= cx1; cx++) {
          const ci = rowOff + cx;
          let list = grid[ci];
          if (!list) { list = []; grid[ci] = list; }
          list.push(mIdx);
        }
      }
    }
    // Keep the newest 24 macro candidates per cell so crowded tiles stay strictly O(N)
    for (let ci = 0; ci < 64; ci++) {
      const list = grid[ci];
      if (list && list.length > 24) {
        grid[ci] = list.slice(list.length - 24);
      }
    }
  }

  if (canHaveLocalBuried) {
    for (let i = 0; i < n; i++) {
      const dz = drawZs[i];
      if (dz < minMacroDz + 1.0) continue;
      const b = strokes[i]._bbox;
      if (!b) continue;
      let list = macroCandidates;
      if (useGrid) {
        const cx = Math.max(0, Math.min(7, Math.floor(((b.minx + b.maxx) * 0.5 - gOriginX) / cellSize)));
        const cy = Math.max(0, Math.min(7, Math.floor(((b.miny + b.maxy) * 0.5 - gOriginY) / cellSize)));
        list = grid[cy * 8 + cx];
        if (!list) continue;
      }
      let fineL = null;
      let matched = 0;
      for (let j = list.length - 1; j >= 0; j--) {
        const mIdx = list[j];
        if (mIdx <= i) break;
        const mDz = drawZs[mIdx];
        if (dz >= mDz + 1.0 && boxesOverlap(b, strokes[mIdx]._bbox)) {
          fineSet.add(i);
          if (mDz < minMacroDrawZ) minMacroDrawZ = mDz;
          if (!strokes[mIdx].cover) {
            if (fineL === null) fineL = hexLightness(strokes[i].color);
            let meta = macroMeta.get(mIdx);
            if (!meta) {
              meta = { maxFineZ: dz, fineLSum: 0, fineCount: 0, macroDz: mDz };
              macroMeta.set(mIdx, meta);
            }
            if (dz > meta.maxFineZ) meta.maxFineZ = dz;
            meta.fineLSum += fineL;
            meta.fineCount += 1;
          }
          matched++;
          // Allow up to 8 stacked covering scale layers (e.g. z=-10, -6, -3 over z=0) so every
          // intermediate cover shifts out of the way and buried ink pops cleanly from afar.
          if (matched >= 8) break;
        }
      }
    }
  }

  if (macroMeta.size === 0) return { hasBuried: false };

  // Keep finer strokes painted inside the same micro-drawing layered cleanly in front of shifted macros
  const activeMacros = Array.from(macroMeta.keys());
  for (let i = 0; i < n; i++) {
    if (fineSet.has(i) || macroMeta.has(i) || drawZs[i] < minMacroDrawZ + 1.0) continue;
    const b = strokes[i]._bbox;
    if (!b) continue;
    let list = activeMacros;
    if (useGrid) {
      const cx = Math.max(0, Math.min(7, Math.floor(((b.minx + b.maxx) * 0.5 - gOriginX) / cellSize)));
      const cy = Math.max(0, Math.min(7, Math.floor(((b.miny + b.maxy) * 0.5 - gOriginY) / cellSize)));
      list = grid[cy * 8 + cx];
      if (!list) continue;
    }
    for (let j = 0; j < list.length; j++) {
      const mIdx = list[j];
      if (macroMeta.has(mIdx) && drawZs[i] >= drawZs[mIdx] + 1.0 && boxesOverlap(b, strokes[mIdx]._bbox)) {
        fineSet.add(i);
        break;
      }
    }
  }

  let firstMacroIdx = n;
  for (const mIdx of activeMacros) {
    if (mIdx < firstMacroIdx) firstMacroIdx = mIdx;
  }

  const beforeMacro = [];
  const macroLayer = [];
  const macroGroupMap = new Map();
  const macroGroups = [];
  const fineEmerged = [];
  const afterMacro = [];

  let maxShiftStrength = 0;
  let maxZoomDepth = 0;

  for (let i = 0; i < n; i++) {
    const s = strokes[i];
    const meta = macroMeta.get(i);
    if (meta) {
      macroLayer.push(s);
      const scaleDiff = meta.maxFineZ - meta.macroDz;
      const zoomDepth = tileZ - meta.macroDz;
      const strength = computeMacroShiftStrength(scaleDiff, zoomDepth);
      const fineL = meta.fineCount > 0 ? meta.fineLSum / meta.fineCount : 0.2;
      if (strength > maxShiftStrength) maxShiftStrength = strength;
      if (zoomDepth > maxZoomDepth) maxZoomDepth = zoomDepth;

      // Batch covering strokes sharing the same scale tier, color, and shift bucket.
      // Grouping by scale tier lets us sort coarsest->finest so medium macros (e.g. z=-1)
      // always render ON TOP of giant screen-filling macros (e.g. z=-9) and never disappear!
      const tierZ = Math.round(meta.macroDz);
      const gKey = `${tierZ}|${s.color}|${Math.round(strength * 10)}|${fineL < 0.52 ? 0 : 1}`;
      let grp = macroGroupMap.get(gKey);
      if (!grp) {
        grp = {
          macroDz: meta.macroDz,
          firstId: s.id,
          color: s.color,
          fineL,
          strength,
          scaleDiff,
          strokes: [],
        };
        macroGroupMap.set(gKey, grp);
        macroGroups.push(grp);
      } else {
        if (meta.macroDz < grp.macroDz) grp.macroDz = meta.macroDz;
        if (s.id < grp.firstId) grp.firstId = s.id;
      }
      grp.strokes.push(s);
    } else if (fineSet.has(i)) {
      fineEmerged.push(s);
    } else if (i < firstMacroIdx) {
      beforeMacro.push(s);
    } else {
      afterMacro.push(s);
    }
  }

  // Coarsest (most zoomed-out) covering strokes go deepest; finer covering strokes sit above them
  macroGroups.sort((a, b) => (a.macroDz - b.macroDz) || (a.firstId - b.firstId));

  // Multi-tier scale stacking for emerged finer drawings: coarser emerged layers sit below
  // finer micro layers so stacked drawings across 3+ scales stay cleanly separated and legible.
  if (fineEmerged.length > 1) {
    fineEmerged.sort((a, b) => {
      const ta = Math.floor(effectiveScaleZ(a) / 1.5);
      const tb = Math.floor(effectiveScaleZ(b) / 1.5);
      return (ta - tb) || (a.id - b.id);
    });
  }

  const rawReveal = Math.max(0, Math.min(1, (maxZoomDepth - 0.75) / 1.15));
  const fineRevealAlpha = rawReveal * rawReveal * (3 - 2 * rawReveal);

  return {
    hasBuried: true,
    beforeMacro,
    macroLayer,
    macroGroups,
    fineEmerged,
    afterMacro,
    shiftStrength: maxShiftStrength,
    carveStrength: maxShiftStrength,
    fineRevealAlpha,
  };
}

export function computeLocalBuriedEchoes(strokes, tileZ, tileWorld) {
  if (!strokes || strokes.length < 2) return [];
  const n = strokes.length;
  let minQ = Infinity;
  let maxQ = 0;
  let gx0 = Infinity;
  let gy0 = Infinity;
  for (let i = 0; i < n; i++) {
    const s = strokes[i];
    if (s.q < minQ) minQ = s.q;
    if (s.q > maxQ) maxQ = s.q;
    if (s._bbox) {
      if (s._bbox.minx < gx0) gx0 = s._bbox.minx;
      if (s._bbox.miny < gy0) gy0 = s._bbox.miny;
    }
  }
  if (maxQ < minQ * 4) return [];

  const cellSize = Math.max(1e-6, tileWorld / 8);
  const baseX = Number.isFinite(gx0) ? gx0 : 0;
  const baseY = Number.isFinite(gy0) ? gy0 : 0;
  const macroThreshold = minQ * 4;
  const grid = new Array(64);

  for (let i = 0; i < n; i++) {
    const m = strokes[i];
    if (m.q < macroThreshold || !m._bbox) continue;
    const b = m._bbox;
    const cx0 = Math.max(0, Math.min(7, Math.floor((b.minx - baseX) / cellSize)));
    const cx1 = Math.max(0, Math.min(7, Math.floor((b.maxx - baseX) / cellSize)));
    const cy0 = Math.max(0, Math.min(7, Math.floor((b.miny - baseY) / cellSize)));
    const cy1 = Math.max(0, Math.min(7, Math.floor((b.maxy - baseY) / cellSize)));
    for (let cy = cy0; cy <= cy1; cy++) {
      const rowOff = cy * 8;
      for (let cx = cx0; cx <= cx1; cx++) {
        const ci = rowOff + cx;
        let list = grid[ci];
        if (!list) { list = []; grid[ci] = list; }
        list.push(i);
      }
    }
  }

  const buckets = new Map();
  const fineCeiling = maxQ * 0.25;

  for (let i = 0; i < n; i++) {
    const s = strokes[i];
    if (s.q > fineCeiling || !s._bbox) continue;
    const b = s._bbox;
    const cx = (b.minx + b.maxx) * 0.5;
    const cy = (b.miny + b.maxy) * 0.5;
    const gcx = Math.max(0, Math.min(7, Math.floor((cx - baseX) / cellSize)));
    const gcy = Math.max(0, Math.min(7, Math.floor((cy - baseY) / cellSize)));
    const list = grid[gcy * 8 + gcx];
    if (!list) continue;

    const needQ = s.q * 4;
    let coverMacroZ = null;
    for (let j = list.length - 1; j >= 0; j--) {
      const mIdx = list[j];
      if (mIdx <= i) break;
      const m = strokes[mIdx];
      if (m.q >= needQ && boxesOverlap(b, m._bbox)) {
        const mz = Math.log2(drawZoomFromQ(m.q));
        if (coverMacroZ === null || mz < coverMacroZ) coverMacroZ = mz;
      }
    }
    if (coverMacroZ === null) continue;

    const key = `${Math.floor(cx / cellSize)}:${Math.floor(cy / cellSize)}`;
    const drawZ = Math.log2(drawZoomFromQ(s.q));
    const targetZ = Math.max(tileZ + 2, Math.min(10, Math.round(drawZ)));
    let bk = buckets.get(key);
    if (!bk) {
      bk = { sx: 0, sy: 0, count: 0, targetZ, buried: true, macroDrawZ: coverMacroZ };
      buckets.set(key, bk);
    }
    bk.sx += cx;
    bk.sy += cy;
    bk.count += 1;
    if (targetZ > bk.targetZ) bk.targetZ = targetZ;
    if (coverMacroZ < bk.macroDrawZ) bk.macroDrawZ = coverMacroZ;
  }

  return Array.from(buckets.values()).slice(0, 8).map((bk) => ({
    x: bk.sx / bk.count,
    y: bk.sy / bk.count,
    targetZ: bk.targetZ,
    count: bk.count,
    buried: true,
    macroDrawZ: bk.macroDrawZ,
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
