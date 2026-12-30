// 4th-dimension Time Scrubber for completed gallery canvases (/gallery/:id).

const SPEEDS = [1, 4, 16];
const BASE_PLAY_DURATION_MS = 18_000;

function formatTimeStamp(tsMs) {
  if (!Number.isFinite(tsMs)) return '';
  const d = new Date(tsMs);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function makeSvgIcon(pathD) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', pathD);
  svg.appendChild(p);
  return svg;
}

const PLAY_PATH = 'M6 4.5l10 5.5-10 5.5z';
const PAUSE_PATH = 'M5.5 4.5h3.2v11H5.5zM11.3 4.5h3.2v11h-3.2z';

export function createTimeBar(containerEl, renderer, opts = {}) {
  let minAt = 0;
  let maxAt = 0;
  let hasData = false;
  let frac = 1; // 0..1 (1 = full canvas / live end)
  let playing = false;
  let speedIdx = 0;
  let rafId = 0;
  let lastFrameMs = 0;

  const bar = document.createElement('div');
  bar.className = 'time-bar ui-adaptive';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Canvas time travel');

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'tb-btn time-play-btn';
  playBtn.setAttribute('aria-label', 'Play canvas history');
  playBtn.appendChild(makeSvgIcon(PLAY_PATH));

  const speedBtn = document.createElement('button');
  speedBtn.type = 'button';
  speedBtn.className = 'tb-btn time-speed-btn';
  speedBtn.textContent = '1x';
  speedBtn.title = 'Playback speed';
  speedBtn.setAttribute('aria-label', 'Change playback speed');

  const sliderWrap = document.createElement('div');
  sliderWrap.className = 'time-slider-wrap';

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.className = 'time-slider';
  slider.min = '0';
  slider.max = '1000';
  slider.step = '1';
  slider.value = '1000';
  slider.setAttribute('aria-label', 'Scrub canvas through time');

  const readout = document.createElement('span');
  readout.className = 'time-readout';
  readout.textContent = 'Now';

  sliderWrap.append(slider, readout);

  const endBtn = document.createElement('button');
  endBtn.type = 'button';
  endBtn.className = 'tb-btn time-end-btn';
  endBtn.textContent = 'End';
  endBtn.title = 'Jump to final state';
  endBtn.setAttribute('aria-label', 'Jump to final state');

  bar.append(playBtn, speedBtn, sliderWrap, endBtn);
  containerEl.appendChild(bar);

  function syncPlayButton() {
    playBtn.textContent = '';
    playBtn.appendChild(makeSvgIcon(playing ? PAUSE_PATH : PLAY_PATH));
    playBtn.setAttribute('aria-label', playing ? 'Pause canvas history' : 'Play canvas history');
    playBtn.classList.toggle('active', playing);
  }

  function applyFrac(nextFrac) {
    frac = Math.max(0, Math.min(1, nextFrac));
    slider.value = String(Math.round(frac * 1000));
    endBtn.classList.toggle('active', frac >= 0.999);
    if (!hasData || frac >= 0.999) {
      readout.textContent = hasData ? `End · ${formatTimeStamp(maxAt)}` : 'End';
      renderer.setMaxTime(null);
      if (opts.onTimeChange) opts.onTimeChange(null);
      return;
    }
    const span = Math.max(1000, maxAt - minAt);
    const startBase = maxAt - minAt < 1000 ? minAt - 1000 : minAt;
    const targetTs = Math.floor(startBase + span * frac);
    const pct = Math.round(frac * 100);
    readout.textContent = `${pct}% · ${formatTimeStamp(Math.max(minAt, targetTs))}`;
    renderer.setMaxTime(targetTs);
    if (opts.onTimeChange) opts.onTimeChange(targetTs);
  }

  function stopPlayback() {
    if (!playing) return;
    playing = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    syncPlayButton();
  }

  function stepFrame(now) {
    if (!playing) return;
    const dt = lastFrameMs ? Math.min(100, now - lastFrameMs) : 16;
    lastFrameMs = now;
    const speed = SPEEDS[speedIdx] || 1;
    const delta = (dt / BASE_PLAY_DURATION_MS) * speed;
    const next = frac + delta;
    if (next >= 1) {
      applyFrac(1);
      stopPlayback();
      return;
    }
    applyFrac(next);
    rafId = requestAnimationFrame(stepFrame);
  }

  function togglePlay() {
    if (!hasData) return;
    if (playing) {
      stopPlayback();
    } else {
      if (frac >= 0.995) applyFrac(0);
      playing = true;
      lastFrameMs = 0;
      syncPlayButton();
      rafId = requestAnimationFrame(stepFrame);
    }
  }

  playBtn.addEventListener('click', () => {
    togglePlay();
    playBtn.blur();
  });

  speedBtn.addEventListener('click', () => {
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    speedBtn.textContent = `${SPEEDS[speedIdx]}x`;
    speedBtn.blur();
  });

  slider.addEventListener('input', () => {
    stopPlayback();
    applyFrac(Number(slider.value) / 1000);
  });

  endBtn.addEventListener('click', () => {
    stopPlayback();
    applyFrac(1);
    endBtn.blur();
  });

  // Scroll wheel anywhere on the time bar smoothly scrubs time
  bar.addEventListener('wheel', (e) => {
    if (!hasData) return;
    e.preventDefault();
    e.stopPropagation();
    stopPlayback();
    const dir = (e.deltaY || e.deltaX) > 0 ? 1 : -1;
    applyFrac(frac + dir * 0.025);
  }, { passive: false });

  function setTimeRange(range) {
    if (!range || !Number.isFinite(range.minAt) || !Number.isFinite(range.maxAt)) {
      hasData = false;
      containerEl.classList.add('hidden');
      renderer.setMaxTime(null);
      return;
    }
    minAt = range.minAt;
    maxAt = Math.max(range.minAt, range.maxAt);
    hasData = true;
    containerEl.classList.remove('hidden');
    applyFrac(frac);
    if (opts.onReady) opts.onReady();
  }

  function updateContrast(isDark) {
    bar.classList.toggle('on-dark', isDark);
  }

  function destroy() {
    stopPlayback();
    renderer.setMaxTime(null);
  }

  return {
    setTimeRange,
    updateContrast,
    togglePlay,
    destroy,
  };
}
