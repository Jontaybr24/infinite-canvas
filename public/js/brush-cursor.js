// Lightweight DOM brush-size hover ring (0 canvas redraws, never pollutes eyedropper sampling).

const BRUSH_FOOTPRINT = Object.freeze({
  pen: 1.2,
  fineliner: 0.85,
  marker: 1.0,
  highlighter: 1.15,
  dashed: 1.0,
  dotted: 1.15,
  'ink-brush': 1.7,
  calligraphy: 1.36,
  quill: 0.97,
  ribbon: 1.5,
  pencil: 1.1,
  crayon: 1.25,
  chalk: 1.1,
  charcoal: 1.3,
  'dry-bristle': 1.15,
  watercolor: 1.75,
  'wet-ink': 1.65,
  splatter: 2.6,
  spray: 3.0,
  neon: 2.8,
  stipple: 2.2,
  stars: 2.6,
});

export function brushCursorDiameter(sizePx, brushId = 'pen', least = 4) {
  const mult = BRUSH_FOOTPRINT[brushId] ?? 1.2;
  const raw = (Number(sizePx) || 6) * mult;
  return Math.max(least, Math.min(800, raw));
}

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
    boxSizing: 'content-box',
    borderRadius: '50%',
    border: '1.5px solid rgba(255, 255, 255, 0.92)',
    boxShadow: '0 0 0 1px rgba(15, 23, 42, 0.72), inset 0 0 0 1px rgba(15, 23, 42, 0.3)',
    willChange: 'transform, width, height',
  });
  document.body.appendChild(el);

  let visible = false;
  let lastX = 0;
  let lastY = 0;

  function applySize(sizePx, color, brushId) {
    const d = brushCursorDiameter(sizePx, brushId);
    el.style.width = `${d}px`;
    el.style.height = `${d}px`;
    el.style.backgroundColor = color ? `${color}16` : 'transparent';
  }

  return {
    show(sx, sy, sizePx, color, brushId) {
      lastX = sx;
      lastY = sy;
      applySize(sizePx, color, brushId);
      el.style.display = 'block';
      el.style.transform = `translate3d(${sx}px, ${sy}px, 0) translate(-50%, -50%)`;
      visible = true;
    },
    updateStyle(sizePx, color, brushId) {
      if (!visible) return;
      applySize(sizePx, color, brushId);
      el.style.transform = `translate3d(${lastX}px, ${lastY}px, 0) translate(-50%, -50%)`;
    },
    hide() {
      if (!visible) return;
      visible = false;
      el.style.display = 'none';
    },
  };
}
