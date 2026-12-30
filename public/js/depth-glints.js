// Subtle Depth Glint discovery HUD for buried and micro-scale drawings.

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

      ctx.beginPath();
      ctx.arc(e.sx, e.sy, ringR, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(15, 23, 42, ${(ringAlpha * 0.55).toFixed(3)})`;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.strokeStyle = `rgba(56, 189, 248, ${ringAlpha.toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.stroke();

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
