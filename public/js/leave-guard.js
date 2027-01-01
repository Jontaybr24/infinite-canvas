// The outermost layer is the end of a canvas. Zooming out further does not leave at once: the first try only
// says what would happen, and a second one, made on purpose, goes. Moving around out there never leaves.

const PAUSE_MS = 380; // so long without zooming, and the next try is another one
const ARMED_MS = 6000;
const ENOUGH = 0.86; // a try has to zoom out at least this much; two fingers that only pan wobble less

export function createLeaveGuard({ onWarn, onLeave, clock = () => performance.now() }) {
  let last = -Infinity;
  let sum = 1;
  let warnedAt = -Infinity; // the try that was only warned about
  let ready = false; // the warning was there before this try began

  return {
    // For every bit of zooming out past the end; `factor` < 1. Returns true when it left.
    // `isNew`: fingers came down for this, so it is another try however fast it follows the one before.
    push(factor, isNew = false) {
      const now = clock();
      if (isNew || now - last > PAUSE_MS) { sum = 1; ready = now - warnedAt < ARMED_MS; }
      last = now;
      sum = Math.min(1, sum * factor);
      if (sum > ENOUGH) return false;
      if (ready) { this.reset(); onLeave(); return true; }
      if (now - warnedAt > ARMED_MS) { onWarn(true); warnedAt = now; } // counts for as long as it can be read
      return false;
    },
    // Back inside, or gone some other way
    reset() { if (warnedAt > 0) onWarn(false); last = warnedAt = -Infinity; sum = 1; ready = false; },
  };
}

// The words on the screen
export function createLeaveHint(text = 'This is the outermost layer. Zoom out once more to leave this canvas.') {
  const el = document.createElement('div');
  el.className = 'leave-hint';
  el.setAttribute('role', 'status');
  document.body.append(el);
  let timer = 0;
  return (on) => {
    clearTimeout(timer);
    el.textContent = on ? text : '';
    el.classList.toggle('open', on);
    if (on) timer = setTimeout(() => el.classList.remove('open'), ARMED_MS);
  };
}
