// A pinch belongs to the canvas. Safari would also take it for itself: to zoom the page, or, when the page cannot
// get any smaller, to show all tabs. `touch-action` alone does not stop that when one finger is on a button.

export function keepPinch(stageEl, doc = document) {
  // A page that got larger anyway (Safari does that for small text fields) can be pinched back outside of the canvas
  const isLarge = () => (doc.defaultView?.visualViewport?.scale ?? 1) > 1.01;
  const stop = (e) => {
    if (!e.cancelable || (e.type === 'touchmove' && e.target !== stageEl && e.touches.length < 2)) return;
    if (e.target === stageEl || !isLarge()) e.preventDefault();
  };
  const events = ['gesturestart', 'gesturechange', 'touchmove'];
  for (const name of events) doc.addEventListener(name, stop, { passive: false });
  return () => { for (const name of events) doc.removeEventListener(name, stop); };
}
