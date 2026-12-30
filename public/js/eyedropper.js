// Canvas eyedropper color picker: samples rendered pixels and shows a floating DOM loupe
// (kept off the 2D canvas so live sampling never reads the loupe itself).

export function rgbToHex(r, g, b) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)));
  return (
    '#'
    + clamp(r).toString(16).padStart(2, '0')
    + clamp(g).toString(16).padStart(2, '0')
    + clamp(b).toString(16).padStart(2, '0')
  );
}

export function sampleCanvasColor(canvasEl, sx, sy) {
  if (!canvasEl || typeof canvasEl.getContext !== 'function') return null;
  const ctx = canvasEl.getContext('2d');
  if (!ctx || typeof ctx.getImageData !== 'function') return null;
  const rect = typeof canvasEl.getBoundingClientRect === 'function'
    ? canvasEl.getBoundingClientRect()
    : { width: canvasEl.width, height: canvasEl.height };
  if (!(rect.width > 0) || !(rect.height > 0) || !(canvasEl.width > 0) || !(canvasEl.height > 0)) {
    return null;
  }
  const scaleX = canvasEl.width / rect.width;
  const scaleY = canvasEl.height / rect.height;
  const px = Math.max(0, Math.min(canvasEl.width - 1, Math.floor(sx * scaleX)));
  const py = Math.max(0, Math.min(canvasEl.height - 1, Math.floor(sy * scaleY)));
  try {
    const data = ctx.getImageData(px, py, 1, 1).data;
    return rgbToHex(data[0], data[1], data[2]);
  } catch {
    return null;
  }
}

export function createEyedropperLoupe() {
  if (typeof document === 'undefined') {
    return { show() {}, hide() {} };
  }
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  Object.assign(el.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    zIndex: '45',
    pointerEvents: 'none',
    display: 'none',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '5px',
    willChange: 'transform',
  });

  const swatch = document.createElement('div');
  Object.assign(swatch.style, {
    width: '36px',
    height: '36px',
    borderRadius: '50%',
    border: '3px solid #ffffff',
    boxShadow: '0 4px 16px rgba(2, 6, 23, 0.55), 0 0 0 1px rgba(15, 23, 42, 0.55)',
  });

  const pill = document.createElement('div');
  Object.assign(pill.style, {
    padding: '2px 7px',
    borderRadius: '999px',
    background: 'rgba(6, 10, 26, 0.88)',
    border: '1px solid rgba(56, 189, 248, 0.48)',
    color: '#e6f2ff',
    fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    fontSize: '10px',
    fontWeight: '600',
    letterSpacing: '0.03em',
    lineHeight: '1.3',
    boxShadow: '0 4px 12px rgba(2, 6, 23, 0.45)',
  });

  el.append(pill, swatch);
  document.body.appendChild(el);

  return {
    show(sx, sy, color, isTouch) {
      const hex = color || '#18181b';
      const lift = isTouch ? 74 : 52;
      const flipBelow = sy < lift + 36;
      const cy = flipBelow ? sy + lift : sy - lift;
      swatch.style.backgroundColor = hex;
      pill.textContent = hex.toUpperCase();
      el.style.flexDirection = flipBelow ? 'column-reverse' : 'column';
      el.style.display = 'flex';
      el.style.transform = `translate3d(${Math.round(sx)}px, ${Math.round(cy)}px, 0) translate(-50%, -50%)`;
    },
    hide() {
      el.style.display = 'none';
    },
  };
}
