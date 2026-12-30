// Inline HSV 2D gradient + hue + opacity color picker (no native second dialog).

export function hexToHsv(hex) {
  const clean = typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#18181b';
  const r = parseInt(clean.slice(1, 3), 16) / 255;
  const g = parseInt(clean.slice(3, 5), 16) / 255;
  const b = parseInt(clean.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

export function hsvToHex(h, s, v) {
  const hh = ((Number(h) % 360) + 360) % 360;
  const ss = Math.max(0, Math.min(1, Number(s) || 0));
  const vv = Math.max(0, Math.min(1, Number(v) || 0));
  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 60) { r = c; g = x; }
  else if (hh < 120) { r = x; g = c; }
  else if (hh < 180) { g = c; b = x; }
  else if (hh < 240) { g = x; b = c; }
  else if (hh < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const toByte = (n) => Math.max(0, Math.min(255, Math.round((n + m) * 255))).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

export function parseHexInput(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(s)) return `#${s.toLowerCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`.toLowerCase();
  }
  return null;
}

function bindDrag(el, onMove, onEnd) {
  let activeId = null;
  const emit = (e) => {
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    onMove(nx, ny);
  };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    activeId = e.pointerId;
    if (el.setPointerCapture) el.setPointerCapture(e.pointerId);
    emit(e);
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== activeId) return;
    emit(e);
  });
  const end = (e) => {
    if (e.pointerId !== activeId) return;
    activeId = null;
    if (onEnd) onEnd();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

export function mountColorPicker(containerEl, opts) {
  let hsv = hexToHsv(opts.color);
  let opacity = Math.max(0.05, Math.min(1, Number(opts.opacity) || 1));

  const root = document.createElement('div');
  root.className = 'cp-root';

  // 2D Saturation x Value gradient box
  const svBox = document.createElement('div');
  svBox.className = 'cp-sv-box';
  svBox.setAttribute('role', 'slider');
  svBox.setAttribute('aria-label', 'Color saturation and brightness');
  const svThumb = document.createElement('div');
  svThumb.className = 'cp-sv-thumb';
  svBox.appendChild(svThumb);

  // Full-spectrum Hue slider bar
  const hueBar = document.createElement('div');
  hueBar.className = 'cp-bar cp-hue-bar';
  hueBar.setAttribute('role', 'slider');
  hueBar.setAttribute('aria-label', 'Hue');
  const hueThumb = document.createElement('div');
  hueThumb.className = 'cp-bar-thumb';
  hueBar.appendChild(hueThumb);

  // Opacity slider bar with live color gradient
  const alphaRow = document.createElement('div');
  alphaRow.className = 'cp-bar-row';
  const alphaBar = document.createElement('div');
  alphaBar.className = 'cp-bar cp-alpha-bar';
  alphaBar.setAttribute('role', 'slider');
  alphaBar.setAttribute('aria-label', 'Opacity');
  const alphaGrad = document.createElement('div');
  alphaGrad.className = 'cp-alpha-grad';
  const alphaThumb = document.createElement('div');
  alphaThumb.className = 'cp-bar-thumb';
  alphaBar.append(alphaGrad, alphaThumb);
  const alphaVal = document.createElement('span');
  alphaVal.className = 'size-val';
  alphaRow.append(alphaBar, alphaVal);

  // Live preview swatch + editable Hex input (no second OS color dialog)
  const hexRow = document.createElement('div');
  hexRow.className = 'cp-hex-row';
  const previewWrap = document.createElement('div');
  previewWrap.className = 'cp-preview-wrap';
  const previewFill = document.createElement('div');
  previewFill.className = 'cp-preview-fill';
  previewWrap.appendChild(previewFill);

  const hexInput = document.createElement('input');
  hexInput.type = 'text';
  hexInput.className = 'cp-hex-input';
  hexInput.maxLength = 7;
  hexInput.spellcheck = false;
  hexInput.autocomplete = 'off';
  hexInput.setAttribute('aria-label', 'Hex color code');
  hexRow.append(previewWrap, hexInput);

  // Curated swatches
  const swatchGrid = document.createElement('div');
  swatchGrid.className = 'cp-swatch-grid';
  const swatchButtons = [];
  for (const hex of opts.swatches || []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cp-swatch-btn';
    btn.style.backgroundColor = hex;
    btn.dataset.hex = hex.toLowerCase();
    btn.setAttribute('aria-label', `Color ${hex}`);
    btn.addEventListener('click', () => {
      hsv = hexToHsv(hex);
      updateVisuals();
      if (opts.onColorChange) opts.onColorChange(hex);
      if (opts.onColorCommit) opts.onColorCommit(hex);
    });
    swatchButtons.push(btn);
    swatchGrid.appendChild(btn);
  }

  // Recent colors row
  const recRow = document.createElement('div');
  recRow.className = 'recent-row';

  function renderRecent(list) {
    recRow.textContent = '';
    if (!list || list.length === 0) {
      recRow.classList.add('hidden');
      return;
    }
    recRow.classList.remove('hidden');
    const lbl = document.createElement('span');
    lbl.className = 'family-title';
    lbl.textContent = 'Recent';
    recRow.appendChild(lbl);
    for (const hex of list) {
      const rb = document.createElement('button');
      rb.type = 'button';
      rb.className = 'recent-swatch';
      rb.style.backgroundColor = hex;
      rb.setAttribute('aria-label', `Recent color ${hex}`);
      rb.addEventListener('click', () => {
        hsv = hexToHsv(hex);
        updateVisuals();
        if (opts.onColorChange) opts.onColorChange(hex);
        if (opts.onColorCommit) opts.onColorCommit(hex);
      });
      recRow.appendChild(rb);
    }
  }

  function updateVisuals() {
    const hex = hsvToHex(hsv.h, hsv.s, hsv.v);
    const pureHue = hsvToHex(hsv.h, 1, 1);

    svBox.style.backgroundColor = pureHue;
    svThumb.style.left = `${(hsv.s * 100).toFixed(2)}%`;
    svThumb.style.top = `${((1 - hsv.v) * 100).toFixed(2)}%`;
    svThumb.style.backgroundColor = hex;

    hueThumb.style.left = `${((hsv.h / 360) * 100).toFixed(2)}%`;
    hueThumb.style.backgroundColor = pureHue;

    alphaGrad.style.background = `linear-gradient(to right, transparent, ${hex})`;
    const alphaPct = Math.round(opacity * 100);
    alphaThumb.style.left = `${(((opacity - 0.05) / 0.95) * 100).toFixed(2)}%`;
    alphaThumb.style.backgroundColor = hex;
    alphaVal.textContent = `${alphaPct}%`;

    previewFill.style.backgroundColor = hex;
    previewFill.style.opacity = String(opacity);
    if (document.activeElement !== hexInput) {
      hexInput.value = hex.toUpperCase();
    }

    for (const btn of swatchButtons) {
      btn.classList.toggle('active', btn.dataset.hex === hex);
    }
  }

  bindDrag(
    svBox,
    (nx, ny) => {
      hsv.s = nx;
      hsv.v = 1 - ny;
      updateVisuals();
      if (opts.onColorChange) opts.onColorChange(hsvToHex(hsv.h, hsv.s, hsv.v));
    },
    () => {
      if (opts.onColorCommit) opts.onColorCommit(hsvToHex(hsv.h, hsv.s, hsv.v));
    },
  );

  bindDrag(
    hueBar,
    (nx) => {
      hsv.h = nx * 360;
      updateVisuals();
      if (opts.onColorChange) opts.onColorChange(hsvToHex(hsv.h, hsv.s, hsv.v));
    },
    () => {
      if (opts.onColorCommit) opts.onColorCommit(hsvToHex(hsv.h, hsv.s, hsv.v));
    },
  );

  bindDrag(
    alphaBar,
    (nx) => {
      opacity = Math.max(0.05, Math.min(1, 0.05 + nx * 0.95));
      updateVisuals();
      if (opts.onOpacityChange) opts.onOpacityChange(opacity);
    },
  );

  hexInput.addEventListener('input', () => {
    const parsed = parseHexInput(hexInput.value);
    if (!parsed) return;
    hsv = hexToHsv(parsed);
    updateVisuals();
    if (opts.onColorChange) opts.onColorChange(parsed);
  });

  hexInput.addEventListener('change', () => {
    const parsed = parseHexInput(hexInput.value);
    if (parsed) {
      hsv = hexToHsv(parsed);
      if (opts.onColorCommit) opts.onColorCommit(parsed);
    }
    hexInput.value = hsvToHex(hsv.h, hsv.s, hsv.v).toUpperCase();
    updateVisuals();
  });

  root.append(svBox, hueBar, alphaRow, hexRow, swatchGrid, recRow);
  containerEl.appendChild(root);
  renderRecent(opts.recentColors);
  updateVisuals();

  return {
    sync(nextColor, nextOpacity, nextRecent) {
      if (nextColor) hsv = hexToHsv(nextColor);
      if (nextOpacity != null) opacity = Math.max(0.05, Math.min(1, nextOpacity));
      if (nextRecent) renderRecent(nextRecent);
      updateVisuals();
    },
  };
}
