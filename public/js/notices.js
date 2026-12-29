// Closing-soon, complete, new-canvas, and toast notices with dismiss & threshold re-show.

export function fillTier(fillRatio) {
  if (fillRatio >= 0.97) return 2;
  if (fillRatio >= 0.90) return 1;
  return 0;
}

export function timeTier(msLeft) {
  if (msLeft == null || msLeft < 0) return 0;
  if (msLeft <= 60_000) return 4;
  if (msLeft <= 10 * 60_000) return 3;
  if (msLeft <= 60 * 60_000) return 2;
  if (msLeft <= 24 * 60 * 60_000) return 1;
  return 0;
}

export function formatCountdown(msLeft) {
  const sec = Math.max(1, Math.ceil(msLeft / 1000));
  if (sec < 60) return `${sec} s`;
  const totalMin = Math.ceil(sec / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h} h ${m} min` : `${h} h`;
}

export function createNotices(containerEl, opts = {}) {
  let canvas = null;
  let pendingNewCanvas = null;
  let dismissedFillTier = 0;
  let dismissedTimeTier = 0;
  let isDark = false;
  let toastText = '';
  let toastTimer = null;

  const closingPill = document.createElement('div');
  closingPill.className = 'notice-pill ui-adaptive hidden';
  closingPill.setAttribute('role', 'status');
  const closingText = document.createElement('span');
  const closingDismiss = document.createElement('button');
  closingDismiss.type = 'button';
  closingDismiss.className = 'notice-dismiss';
  closingDismiss.textContent = '\u00d7';
  closingDismiss.setAttribute('aria-label', 'Dismiss notice');
  closingPill.append(closingText, closingDismiss);

  const completePill = document.createElement('div');
  completePill.className = 'notice-pill ui-adaptive hidden';
  completePill.setAttribute('role', 'status');
  completePill.textContent = 'This canvas is complete.';

  const startedPill = document.createElement('div');
  startedPill.className = 'notice-pill ui-adaptive hidden';
  startedPill.setAttribute('role', 'status');
  const startedText = document.createElement('span');
  startedText.textContent = 'A new canvas has started.';
  const startedBtn = document.createElement('button');
  startedBtn.type = 'button';
  startedBtn.className = 'notice-btn';
  startedBtn.textContent = 'Open';
  startedPill.append(startedText, startedBtn);

  const toastPill = document.createElement('div');
  toastPill.className = 'notice-pill ui-adaptive hidden';
  toastPill.setAttribute('role', 'status');

  containerEl.append(startedPill, completePill, closingPill, toastPill);

  function applyContrast() {
    for (const el of [closingPill, completePill, startedPill, toastPill]) {
      el.classList.toggle('on-dark', isDark);
    }
  }

  function render() {
    const now = Date.now();

    // Complete notice
    const isClosed = Boolean(canvas && canvas.state === 'closed');
    completePill.classList.toggle('hidden', !isClosed);

    // New canvas started notice
    startedPill.classList.toggle('hidden', !pendingNewCanvas);

    // Closing soon notice (only while open)
    if (canvas && canvas.state === 'open') {
      const fRatio = canvas.maxBytes > 0 ? canvas.bytes / canvas.maxBytes : 0;
      const fTier = fillTier(fRatio);
      const msLeft = canvas.closesAt != null ? Math.max(0, canvas.closesAt - now) : null;
      const tTier = msLeft != null && canvas.closesAt > now ? timeTier(msLeft) : 0;

      const showFill = fTier > 0 && fTier > dismissedFillTier;
      const showTime = tTier > 0 && tTier > dismissedTimeTier;

      if (showFill || showTime) {
        const parts = [];
        if (showTime) parts.push(`This canvas closes in ${formatCountdown(msLeft)}.`);
        if (showFill) {
          const pctLeft = Math.max(1, Math.ceil((1 - fRatio) * 100));
          parts.push(`This canvas is almost full: ${pctLeft}% left.`);
        }
        closingText.textContent = parts.join(' ');
        closingPill.classList.remove('hidden');
      } else {
        closingPill.classList.add('hidden');
      }
    } else {
      closingPill.classList.add('hidden');
    }

    toastPill.textContent = toastText;
    toastPill.classList.toggle('hidden', !toastText);
  }

  closingDismiss.addEventListener('click', () => {
    if (!canvas || canvas.state !== 'open') return;
    const fRatio = canvas.maxBytes > 0 ? canvas.bytes / canvas.maxBytes : 0;
    dismissedFillTier = Math.max(dismissedFillTier, fillTier(fRatio));
    if (canvas.closesAt != null) {
      dismissedTimeTier = Math.max(dismissedTimeTier, timeTier(Math.max(0, canvas.closesAt - Date.now())));
    }
    render();
  });

  startedBtn.addEventListener('click', () => {
    const next = pendingNewCanvas;
    pendingNewCanvas = null;
    render();
    if (next && opts.onOpenNew) opts.onOpenNew(next);
  });

  const ticker = setInterval(render, 1000);

  return {
    setCanvas(nextCanvas) {
      const changed = !canvas || !nextCanvas || canvas.id !== nextCanvas.id;
      canvas = nextCanvas ? { ...nextCanvas } : null;
      if (changed) {
        dismissedFillTier = 0;
        dismissedTimeTier = 0;
      }
      if (pendingNewCanvas && canvas && pendingNewCanvas.id === canvas.id) {
        pendingNewCanvas = null;
      }
      render();
    },
    updateProgress({ bytes, strokeCount, fillRatio }) {
      if (!canvas) return;
      if (bytes != null) canvas.bytes = bytes;
      if (strokeCount != null) canvas.strokeCount = strokeCount;
      if (fillRatio != null) canvas.fillRatio = fillRatio;
      render();
    },
    showNewStarted(nextCanvas) {
      pendingNewCanvas = nextCanvas;
      render();
    },
    showToast(text, durationMs = 4500) {
      toastText = text;
      render();
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastText = '';
        render();
      }, durationMs);
    },
    updateContrast(dark) {
      isDark = Boolean(dark);
      applyContrast();
    },
    destroy() {
      clearInterval(ticker);
      if (toastTimer) clearTimeout(toastTimer);
    },
  };
}
