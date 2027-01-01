// Bottom toolbar with the drawing tools, grouped by what they are for: how the brush looks, correcting,
// drawing into the depth, and the ink that is left. Getting around lives in nav-bar.js.

import { icon } from './icons.js';
import { BRUSHES, BRUSH_FAMILIES, getBrush, makeRng } from '../shared/brushes/index.js';
import { createSizeLoupe } from './size-loupe.js';
import { notifyPopoverOpen, onOtherPopoverOpen } from './hud-layout.js';

let colorModsPromise = null;
function loadColorMods() {
  if (!colorModsPromise) {
    colorModsPromise = Promise.all([import('./color-picker.js'), import('./palette.js')]);
  }
  return colorModsPromise;
}

const DEFAULT_COLOR = '#18181b';
const DEFAULT_SIZE = 6;
const SIZE_STEPS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 36, 52, 76, 110, 160];

function renderBrushSample(canvas, brush, color) {
  const w = 136;
  const h = 24;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  const pts = [];
  const n = 22;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const x = 10 + t * (w - 20);
    const y = h * 0.5 + Math.sin(t * Math.PI * 2) * 5;
    const p = 0.25 + 0.75 * Math.sin(t * Math.PI);
    pts.push({ x, y, p });
  }
  brush.draw(ctx, pts, { color, opacity: 0.95, width: 5.5 }, makeRng(1337));
}

function group(name, ...els) {
  const g = document.createElement('div');
  g.className = `tb-group ${name}`;
  g.append(...els);
  return g;
}

export function createToolbar(containerEl, opts) {
  const state = {
    brush: 'pen',
    color: DEFAULT_COLOR,
    size: DEFAULT_SIZE,
    opacity: 1,
  };
  const recentColors = [DEFAULT_COLOR];
  let openPanel = null; // null | 'brushes' | 'color'
  let colorPickerCtrl = null;
  let isDarkTheme = false;
  let handActive = false;
  let eraserActive = false;
  let pickerActive = false;
  let zAxisMode = 'off'; // 'off' | 'in' | 'out'
  let sizeLocked = false;
  let lockedWorldSize = null;
  let currentZoom = 1;

  const bar = document.createElement('div');
  bar.className = 'toolbar ui-adaptive';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Drawing tools');

  const brushBtn = document.createElement('button');
  brushBtn.type = 'button';
  brushBtn.className = 'tb-btn';
  brushBtn.setAttribute('aria-label', 'Choose brush');

  const colorBtn = document.createElement('button');
  colorBtn.type = 'button';
  colorBtn.className = 'tb-btn';
  colorBtn.setAttribute('aria-label', 'Choose color and opacity');
  const colorDot = document.createElement('span');
  colorDot.className = 'color-dot';
  colorBtn.appendChild(colorDot);

  const pickerBtn = document.createElement('button');
  pickerBtn.type = 'button';
  pickerBtn.className = 'tb-btn';
  pickerBtn.append(icon('picker'));
  pickerBtn.setAttribute('aria-label', 'Pick color from canvas');
  pickerBtn.setAttribute('aria-pressed', 'false');
  pickerBtn.title = 'Pick color from canvas (I)';

  const sizeWrap = document.createElement('label');
  sizeWrap.className = 'size-wrap';
  sizeWrap.title = 'Brush size';
  const sizeInput = document.createElement('input');
  sizeInput.type = 'range';
  sizeInput.min = '1';
  sizeInput.max = '160';
  sizeInput.value = String(DEFAULT_SIZE);
  sizeInput.setAttribute('aria-label', 'Brush size');
  const sizeVal = document.createElement('span');
  sizeVal.className = 'size-val';
  sizeWrap.append(sizeInput, sizeVal);

  const sizeLockBtn = document.createElement('button');
  sizeLockBtn.type = 'button';
  sizeLockBtn.className = 'tb-btn size-lock-btn';
  sizeLockBtn.append(icon('unlock'));
  sizeLockBtn.setAttribute('aria-label', 'Lock brush size to canvas when zooming');
  sizeLockBtn.setAttribute('aria-pressed', 'false');
  sizeLockBtn.title = 'Lock brush size to canvas when zooming (L)';

  const undoBtn = document.createElement('button');
  undoBtn.type = 'button';
  undoBtn.className = 'tb-btn tb-icon-btn';
  undoBtn.append(icon('undo'), document.createTextNode('Undo'));
  undoBtn.disabled = true;
  undoBtn.setAttribute('aria-label', 'Undo last stroke');

  const zAxisBtn = document.createElement('button');
  zAxisBtn.type = 'button';
  zAxisBtn.className = 'tb-btn z-axis-btn';
  zAxisBtn.append(icon('depth'), document.createTextNode('Z-Axis'));
  zAxisBtn.setAttribute('aria-label', 'Draw along Z-axis so scale drops with zoom');
  zAxisBtn.setAttribute('aria-pressed', 'false');

  const eraserBtn = document.createElement('button');
  eraserBtn.type = 'button';
  eraserBtn.className = 'tb-btn tb-icon-btn';
  eraserBtn.append(icon('erase'), document.createTextNode('Erase'));
  eraserBtn.setAttribute('aria-label', 'Erase your own recent marks');
  eraserBtn.setAttribute('aria-pressed', 'false');
  eraserBtn.title = 'Erase your own recent marks (E)';

  const inkMeter = document.createElement('div');
  inkMeter.className = 'ink-meter';
  inkMeter.setAttribute('role', 'meter');
  inkMeter.setAttribute('aria-label', 'Ink remaining');
  inkMeter.setAttribute('aria-valuemin', '0');
  inkMeter.setAttribute('aria-valuemax', '100');
  inkMeter.setAttribute('aria-valuenow', '100');
  const inkLabel = document.createElement('span');
  inkLabel.className = 'ink-label';
  inkLabel.textContent = 'Ink';
  const inkTrack = document.createElement('div');
  inkTrack.className = 'ink-track';
  const inkFill = document.createElement('div');
  inkFill.className = 'ink-fill';
  inkTrack.appendChild(inkFill);
  const inkPct = document.createElement('span');
  inkPct.className = 'ink-pct';
  inkPct.textContent = '100%';
  inkMeter.append(inkLabel, inkTrack, inkPct);

  bar.append(
    group('tb-look', brushBtn, colorBtn, pickerBtn, sizeWrap, sizeLockBtn),
    group('tb-fix', eraserBtn, undoBtn),
    group('tb-deep', zAxisBtn, inkMeter),
  );

  const popover = document.createElement('div');
  popover.className = 'popover ui-adaptive hidden';

  containerEl.append(popover, bar);

  function rememberColor(hex) {
    const clean = hex.toLowerCase();
    const idx = recentColors.indexOf(clean);
    if (idx >= 0) recentColors.splice(idx, 1);
    recentColors.unshift(clean);
    if (recentColors.length > 8) recentColors.pop();
  }

  function selectColor(hex, remember = true) {
    state.color = hex.toLowerCase();
    if (remember) rememberColor(state.color);
    syncLabels();
  }

  function isDrawModeActive() {
    return !handActive && !eraserActive && !pickerActive;
  }

  function formatSizeLabel(sz) {
    if (sz < 2) return `${Number(sz.toFixed(1))}px`;
    return `${Math.round(sz)}px`;
  }

  function syncLabels() {
    const b = getBrush(state.brush);
    brushBtn.textContent = b.name;
    colorDot.style.backgroundColor = state.color;
    colorDot.style.opacity = String(state.opacity);
    sizeInput.value = String(Math.max(1, Math.min(160, Math.round(state.size))));
    sizeVal.textContent = formatSizeLabel(state.size);
    sizeLockBtn.classList.toggle('active', sizeLocked);
    sizeLockBtn.setAttribute('aria-pressed', sizeLocked ? 'true' : 'false');
    sizeLockBtn.title = sizeLocked
      ? 'Brush size locked to canvas — click to unlock (L)'
      : 'Lock brush size to canvas when zooming (L)';
    zAxisBtn.lastChild.textContent = zAxisMode === 'in' ? 'Z In' : zAxisMode === 'out' ? 'Z Out' : 'Z-Axis';
    zAxisBtn.classList.toggle('active', zAxisMode !== 'off');
    zAxisBtn.classList.toggle('z-in', zAxisMode === 'in');
    zAxisBtn.classList.toggle('z-out', zAxisMode === 'out');
    zAxisBtn.setAttribute('aria-pressed', zAxisMode !== 'off' ? 'true' : 'false');
    zAxisBtn.title = zAxisMode === 'in'
      ? 'Z-Axis In: zooms in while drawing so scale drops with zoom — click for Z Out (Z)'
      : zAxisMode === 'out'
        ? 'Z-Axis Out: zooms out while drawing so scale grows with zoom — click to turn off (Z)'
        : 'Draw along the Z-axis so stroke scale drops with zoom (Z) — or scroll while drawing';
    brushBtn.classList.toggle('active', openPanel === 'brushes' || isDrawModeActive());
    brushBtn.setAttribute('aria-pressed', isDrawModeActive() ? 'true' : 'false');
    colorBtn.classList.toggle('active', openPanel === 'color');
  }

  const loupe = createSizeLoupe({ anchor: sizeWrap });
  let sizing = false; // the slider is being held
  const look = (stay) => loupe.show({ size: state.size, brush: state.brush, color: state.color, opacity: state.opacity }, stay);
  sizeInput.addEventListener('pointerdown', () => { sizing = true; look(true); });
  for (const end of ['pointerup', 'pointercancel']) window.addEventListener(end, () => { if (sizing) { sizing = false; look(false); } });
  sizeWrap.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') look(true); });
  sizeWrap.addEventListener('pointerleave', () => { if (!sizing) loupe.hide(); });

  function setSizeLocked(next, zoom = currentZoom) {
    sizeLocked = Boolean(next);
    currentZoom = zoom > 0 ? zoom : currentZoom;
    lockedWorldSize = sizeLocked ? state.size / currentZoom : null;
    sizeLockBtn.textContent = '';
    sizeLockBtn.append(icon(sizeLocked ? 'lock' : 'unlock'));
    syncLabels();
  }

  function closePanel() {
    openPanel = null;
    colorPickerCtrl = null;
    popover.classList.add('hidden');
    syncLabels();
  }

  function renderBrushPanel() {
    popover.textContent = '';
    const sampleColor = isDarkTheme ? '#f4f4f5' : '#18181b';
    for (const fam of BRUSH_FAMILIES) {
      const list = BRUSHES.filter((b) => b.family === fam.id);
      const group = document.createElement('div');
      group.className = 'family-group';
      const title = document.createElement('p');
      title.className = 'family-title';
      title.textContent = fam.label;
      const grid = document.createElement('div');
      grid.className = 'brush-grid';

      for (const b of list) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'brush-item' + (b.id === state.brush ? ' active' : '');
        const label = document.createElement('span');
        label.textContent = b.name;
        const sample = document.createElement('canvas');
        sample.className = 'brush-sample';
        renderBrushSample(sample, b, sampleColor);
        btn.append(label, sample);
        btn.addEventListener('click', () => {
          state.brush = b.id;
          if (opts.onSelectDrawTool) opts.onSelectDrawTool();
          closePanel();
        });
        grid.appendChild(btn);
      }
      group.append(title, grid);
      popover.appendChild(group);
    }
  }

  async function renderColorPanel() {
    popover.textContent = '';
    const [{ mountColorPicker }, { SWATCHES }] = await loadColorMods();
    if (openPanel !== 'color') return;
    popover.textContent = '';
    colorPickerCtrl = mountColorPicker(popover, {
      color: state.color,
      opacity: state.opacity,
      swatches: SWATCHES,
      recentColors,
      onColorChange(hex) {
        selectColor(hex, false);
      },
      onColorCommit(hex) {
        selectColor(hex, true);
        if (colorPickerCtrl) colorPickerCtrl.sync(null, null, recentColors);
      },
      onOpacityChange(nextOpacity) {
        state.opacity = nextOpacity;
        syncLabels();
      },
    });
  }

  function togglePanel(name) {
    if (openPanel === name) {
      closePanel();
      return;
    }
    openPanel = name;
    notifyPopoverOpen('toolbar');
    if (name === 'brushes') renderBrushPanel();
    else if (name === 'color') renderColorPanel();
    popover.classList.remove('hidden');
    syncLabels();
  }
  onOtherPopoverOpen('toolbar', () => { if (openPanel) closePanel(); });

  brushBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.detail > 0) brushBtn.blur();
    if (!isDrawModeActive()) {
      if (openPanel) closePanel();
      if (opts.onSelectDrawTool) opts.onSelectDrawTool();
      return;
    }
    togglePanel('brushes');
  });
  colorBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePanel('color'); });
  pickerBtn.addEventListener('click', (e) => {
    if (e.detail > 0) pickerBtn.blur();
    if (openPanel) closePanel();
    if (opts.onTogglePicker) opts.onTogglePicker();
  });
  sizeInput.addEventListener('input', () => {
    state.size = Number(sizeInput.value);
    if (sizeLocked) lockedWorldSize = state.size / currentZoom;
    syncLabels();
    look(sizing || sizeWrap.matches(':hover'));
    if (opts.onSizeChange) opts.onSizeChange(state.size);
  });
  sizeLockBtn.addEventListener('click', (e) => {
    if (e.detail > 0) sizeLockBtn.blur();
    setSizeLocked(!sizeLocked, currentZoom);
    if (opts.onSizeChange) opts.onSizeChange(state.size);
  });
  zAxisBtn.addEventListener('click', (e) => {
    if (e.detail > 0) zAxisBtn.blur();
    if (openPanel) closePanel();
    if (opts.onCycleZAxis) opts.onCycleZAxis();
  });
  eraserBtn.addEventListener('click', (e) => {
    if (e.detail > 0) eraserBtn.blur();
    if (opts.onToggleEraser) opts.onToggleEraser();
  });
  undoBtn.addEventListener('click', (e) => {
    if (e.detail > 0) undoBtn.blur();
    if (opts.onUndo) opts.onUndo();
  });
  document.addEventListener('pointerdown', (e) => {
    if (openPanel && !containerEl.contains(e.target)) closePanel();
  });

  syncLabels();

  return {
    getState() { return { ...state }; },
    setHandActive(active) {
      handActive = Boolean(active);
      syncLabels();
    },
    setEraserActive(active) {
      eraserActive = Boolean(active);
      eraserBtn.classList.toggle('active', eraserActive);
      eraserBtn.setAttribute('aria-pressed', eraserActive ? 'true' : 'false');
      syncLabels();
    },
    setPickerActive(active) {
      pickerActive = Boolean(active);
      pickerBtn.classList.toggle('active', pickerActive);
      pickerBtn.setAttribute('aria-pressed', pickerActive ? 'true' : 'false');
      syncLabels();
    },
    setZAxisMode(mode) {
      zAxisMode = mode === 'in' || mode === 'out' ? mode : 'off';
      syncLabels();
    },
    setColor(hex) {
      if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return;
      selectColor(hex, true);
      if (openPanel === 'color' && colorPickerCtrl) {
        colorPickerCtrl.sync(state.color, state.opacity, recentColors);
      }
    },
    setUndoEnabled(enabled) { undoBtn.disabled = !enabled; },
    // `isRoom`: in a space of one's own there is no ink, only room
    setInkRatio(ratio, isRoom = false) {
      const clamped = Math.max(0, Math.min(1, ratio));
      const pct = Math.round(clamped * 100);
      inkFill.style.transform = `scaleX(${clamped.toFixed(3)})`;
      inkPct.textContent = `${pct}%`;
      inkMeter.classList.toggle('low', clamped < 0.25 && clamped >= 0.1);
      inkMeter.classList.toggle('empty', clamped < 0.1);
      inkMeter.setAttribute('aria-valuenow', String(pct));
      inkLabel.textContent = isRoom ? 'Room' : 'Ink';
      inkMeter.setAttribute('aria-label', isRoom ? 'Room left in this space' : 'Ink remaining');
      inkMeter.title = isRoom ? `Room left in this space: ${pct}%` : pct <= 0 ? 'Out of ink — refilling' : `Ink remaining: ${pct}%`;
    },
    toggleBrushes() { togglePanel('brushes'); },
    closePanel,
    // The 3D brush uses the same tools, minus the ones that only make sense on a face.
    setInSpace(on) {
      bar.classList.toggle('in-space', Boolean(on));
      closePanel();
    },
    stepSize(dir) {
      let idx = SIZE_STEPS.findIndex((s) => s >= state.size);
      if (idx < 0) idx = SIZE_STEPS.length - 1;
      const next = Math.max(0, Math.min(SIZE_STEPS.length - 1, idx + dir));
      state.size = SIZE_STEPS[next];
      if (sizeLocked) lockedWorldSize = state.size / currentZoom;
      syncLabels();
      look(false);
      if (opts.onSizeChange) opts.onSizeChange(state.size);
    },
    toggleSizeLock(zoom) {
      setSizeLocked(!sizeLocked, zoom);
      if (opts.onSizeChange) opts.onSizeChange(state.size);
    },
    syncZoom(zoom) {
      if (!(zoom > 0)) return;
      currentZoom = zoom;
      if (!sizeLocked || lockedWorldSize == null) return;
      state.size = Math.max(0.05, Math.min(400, lockedWorldSize * currentZoom));
      syncLabels();
    },
    setVisible(vis) {
      containerEl.classList.toggle('hidden', !vis);
      if (!vis) loupe.hide();
      if (!vis) closePanel();
    },
    updateContrast(isDark) {
      const changed = isDarkTheme !== isDark;
      isDarkTheme = isDark;
      bar.classList.toggle('on-dark', isDark);
      popover.classList.toggle('on-dark', isDark);
      if (changed && openPanel === 'brushes') renderBrushPanel();
    },
  };
}
