// Dynamic non-overlapping HUD layout metrics (--hud-top-h / --hud-bottom-h) and popover mutual exclusion.

export const LAYOUT_EVENT = 'ic:hud-layout';
const POPOVER_EVENT = 'ic:popover-open';

export function notifyPopoverOpen(id) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(POPOVER_EVENT, { detail: id }));
}

export function onOtherPopoverOpen(myId, closeFn) {
  if (typeof window === 'undefined') return () => {};
  const handler = (e) => {
    if (e.detail !== myId) closeFn();
  };
  window.addEventListener(POPOVER_EVENT, handler);
  return () => window.removeEventListener(POPOVER_EVENT, handler);
}

export function initHudLayout() {
  if (typeof document === 'undefined') return () => {};
  const root = document.documentElement;
  const topEl = document.querySelector('.hud-top');
  const navEl = document.querySelector('.hud-top .top-nav');
  const bottomEls = Array.from(document.querySelectorAll('.toolbar-wrap, .time-bar-wrap, .mod-bar'));

  let raf = 0;
  function measure() {
    raf = 0;
    const topRect = topEl ? topEl.getBoundingClientRect() : null;
    const topH = topRect && topRect.height > 0 ? Math.ceil(topRect.bottom) : 64;
    // Panels hang right below the button that opens them, also when the other side of the top is taller
    const below = (el) => { const r = el && el.getBoundingClientRect(); return r && r.height > 0 ? Math.ceil(r.bottom) : topH; };
    const pill = topEl && topEl.querySelector('.coords-pill');
    let bottomH = 0;
    for (let i = 0; i < bottomEls.length; i++) {
      const el = bottomEls[i];
      if (el.classList.contains('hidden')) continue;
      // Measure bar height (exclude open popover above toolbar so handle stays anchored above bar)
      const bar = el.querySelector('.toolbar, .time-bar') || el;
      const r = bar.getBoundingClientRect();
      if (r.height > 0) {
        const occupied = Math.ceil(window.innerHeight - r.top);
        if (occupied > bottomH) bottomH = occupied;
      }
    }
    root.style.setProperty('--hud-top-h', `${topH}px`);
    root.style.setProperty('--hud-nav-h', `${below(navEl)}px`);
    root.style.setProperty('--hud-pill-h', `${below(pill)}px`);
    root.style.setProperty('--hud-bottom-h', `${Math.max(16, bottomH)}px`);
    window.dispatchEvent(new Event(LAYOUT_EVENT));
  }

  function schedule() {
    if (!raf) raf = requestAnimationFrame(measure);
  }

  let ro = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(schedule);
    if (topEl) ro.observe(topEl);
    if (navEl) ro.observe(navEl);
    for (const el of bottomEls) ro.observe(el);
  }
  window.addEventListener('resize', schedule, { passive: true });
  measure();

  return () => {
    if (ro) ro.disconnect();
    window.removeEventListener('resize', schedule);
    if (raf) cancelAnimationFrame(raf);
  };
}
