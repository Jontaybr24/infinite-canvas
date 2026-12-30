// Lightweight DOM brush-size hover ring (0 canvas redraws, never pollutes eyedropper sampling).

export function createBrushCursor() {
  if (typeof document === 'undefined') {
    return { show() {}, updateStyle() {}, hide() {} };
  }
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  Object.assign(el.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    zIndex: '40',
    pointerEvents: 'none',
    display: 'none',
    borderRadius: '50%',
    border: '1.5px solid rgba(255, 255, 255, 0.92)',
    boxShadow: '0 0 0 1px rgba(15, 23, 42, 0.72), inset 0 0 0 1px rgba(15, 23, 42, 0.35)',
    willChange: 'transform, width, height',
  });
  document.body.appendChild(el);

  let visible = false;
  let lastX = 0;
  let lastY = 0;

  function applySize(sizePx, color) {
    const d = Math.max(4, Math.min(400, Number(sizePx) || 6));
    el.style.width = `${d}px`;
    el.style.height = `${d}px`;
    el.style.backgroundColor = color ? `${color}18` : 'transparent';
  }

  return {
    show(sx, sy, sizePx, color) {
      lastX = sx;
      lastY = sy;
      applySize(sizePx, color);
      el.style.display = 'block';
      el.style.transform = `translate3d(${sx}px, ${sy}px, 0) translate(-50%, -50%)`;
      visible = true;
    },
    updateStyle(sizePx, color) {
      if (!visible) return;
      applySize(sizePx, color);
      el.style.transform = `translate3d(${lastX}px, ${lastY}px, 0) translate(-50%, -50%)`;
    },
    hide() {
      if (!visible) return;
      visible = false;
      el.style.display = 'none';
    },
  };
}
