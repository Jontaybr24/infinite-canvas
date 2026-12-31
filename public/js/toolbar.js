// Slim bottom-center toolbar: 22-brush picker with rendered samples, color/opacity, size, ink level, undo, hand.

import { solidDisplayName } from './solid-state.js';
import { BRUSHES, BRUSH_FAMILIES, getBrush, makeRng } from '../shared/brushes/index.js';
import { notifyPopoverOpen, onOtherPopoverOpen } from './hud-layout.js';

let solidPickerMod = null;
let colorModsPromise = null;
let solidModPromise = null;

function makeFlatSolidSvg(size = 16) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('aria-hidden', 'true');
  const r = document.createElementNS(ns, 'rect');
  r.setAttribute('x', '4'); r.setAttribute('y', '4'); r.setAttribute('width', '16'); r.setAttribute('height', '16'); r.setAttribute('rx', '2');
  svg.appendChild(r);
  return svg;
}

function loadColorMods() {
  if (!colorModsPromise) {
    colorModsPromise = Promise.all([import('./color-picker.js'), import('./palette.js')]);
  }
  return colorModsPromise;
}

function loadSolidPickerMod() {
  if (!solidModPromise) {
    solidModPromise = import('./solid-picker.js').then((m) => { solidPickerMod = m; return m; });
  }
  return solidModPromise;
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

function makeIcon(pathD) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', pathD);
  svg.appendChild(p);
  return svg;
}

export function createToolbar(containerEl, opts) {
  const state = {
    brush: 'pen',
    color: DEFAULT_COLOR,
    size: DEFAULT_SIZE,
    opacity: 1,
  };
  const recentColors = [DEFAULT_COLOR];
  let openPanel = null; // null | 'brushes' | 'color' | 'solid'
  let colorPickerCtrl = null;
  let isDarkTheme = false;
  let handActive = false;
  let eraserActive = false;
  let pickerActive = false;
  let zAxisMode = 'off'; // 'off' | 'in' | 'out'
  let sizeLocked = false;
  let lockedWorldSize = null;
  let currentZoom = 1;
  let currentSolid = 'flat';
  let currentFaceIndex = 0;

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
  pickerBtn.append(makeIcon('M14.5 3.5l2 2-1.8 1.8 1 1-1.2 1.2-1-1-5.8 5.8-3.2.7.7-3.2 5.8-5.8-1-1 1.2-1.2 1 1 1.8-1.8z'));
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

  const lockIconUnlocked = 'M6.5 9V6.5a3.5 3.5 0 016.8-1.2M5 9h10a1.5 1.5 0 011.5 1.5v5A1.5 1.5 0 0115 17H5a1.5 1.5 0 01-1.5-1.5v-5A1.5 1.5 0 015 9z';
  const lockIconLocked = 'M6.5 9V6.5a3.5 3.5 0 017 0V9M5 9h10a1.5 1.5 0 011.5 1.5v5A1.5 1.5 0 0115 17H5a1.5 1.5 0 01-1.5-1.5v-5A1.5 1.5 0 015 9z';
  const sizeLockBtn = document.createElement('button');
  sizeLockBtn.type = 'button';
  sizeLockBtn.className = 'tb-btn size-lock-btn';
  sizeLockBtn.appendChild(makeIcon(lockIconUnlocked));
  sizeLockBtn.setAttribute('aria-label', 'Lock brush size to canvas when zooming');
  sizeLockBtn.setAttribute('aria-pressed', 'false');
  sizeLockBtn.title = 'Lock brush size to canvas when zooming (L)';

  const undoBtn = document.createElement('button');
  undoBtn.type = 'button';
  undoBtn.className = 'tb-btn tb-icon-btn';
  undoBtn.append(makeIcon('M7 7L3.5 10.5 7 14M4 10.5h7.5a4 4 0 010 8H9'), document.createTextNode('Undo'));
  undoBtn.disabled = true;
  undoBtn.setAttribute('aria-label', 'Undo last stroke');

  const zAxisBtn = document.createElement('button');
  zAxisBtn.type = 'button';
  zAxisBtn.className = 'tb-btn z-axis-btn';
  zAxisBtn.setAttribute('aria-label', 'Draw along Z-axis so scale drops with zoom');
  zAxisBtn.setAttribute('aria-pressed', 'false');

  const eraserBtn = document.createElement('button');
  eraserBtn.type = 'button';
  eraserBtn.className = 'tb-btn tb-icon-btn';
  eraserBtn.append(makeIcon('M12.5 4.5l4 4-6.5 6.5H6l-2.5-2.5 9-8zM8 15h8.5'), document.createTextNode('Erase'));
  eraserBtn.setAttribute('aria-label', 'Erase your own recent marks');
  eraserBtn.setAttribute('aria-pressed', 'false');
  eraserBtn.title = 'Erase your own recent marks (E)';

  const handBtn = document.createElement('button');
  handBtn.type = 'button';
  handBtn.className = 'tb-btn tb-icon-btn';
  handBtn.append(makeIcon('M10 3v8M7 5v6M13 5.5V11M15.5 8.5V12a5 5 0 01-5 5H9a4.5 4.5 0 01-4.5-4.5V9'), document.createTextNode('Hand'));
  handBtn.setAttribute('aria-label', 'Hand tool');
  handBtn.setAttribute('aria-pressed', 'false');

  const shapeBtn = document.createElement('button');
  shapeBtn.type = 'button';
  shapeBtn.className = 'tb-btn shape-btn';
  shapeBtn.setAttribute('aria-label', 'Choose canvas shape');
  shapeBtn.setAttribute('aria-expanded', 'false');
  shapeBtn.title = 'Canvas shape (T)';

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

  bar.append(brushBtn, colorBtn, pickerBtn, sizeWrap, sizeLockBtn, zAxisBtn, eraserBtn, undoBtn, handBtn, shapeBtn, inkMeter);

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
    zAxisBtn.textContent = zAxisMode === 'in' ? 'Z In' : zAxisMode === 'out' ? 'Z Out' : 'Z-Axis';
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
    shapeBtn.textContent = '';
    const shapeLbl = document.createElement('span');
    shapeLbl.className = 'shape-btn-lbl';
    shapeLbl.textContent = solidDisplayName(currentSolid);
    const svgEl = solidPickerMod ? solidPickerMod.makeSolidSvg(currentSolid, 16) : makeFlatSolidSvg(16);
    shapeBtn.append(svgEl, shapeLbl);
    if (!solidPickerMod && currentSolid !== 'flat') {
      loadSolidPickerMod().then(() => syncLabels()).catch(() => {});
    }
    shapeBtn.classList.toggle('active', openPanel === 'solid' || currentSolid !== 'flat');
    shapeBtn.setAttribute('aria-expanded', openPanel === 'solid' ? 'true' : 'false');
  }

  function setSizeLocked(next, zoom = currentZoom) {
    sizeLocked = Boolean(next);
    currentZoom = zoom > 0 ? zoom : currentZoom;
    lockedWorldSize = sizeLocked ? state.size / currentZoom : null;
    sizeLockBtn.textContent = '';
    sizeLockBtn.appendChild(makeIcon(sizeLocked ? lockIconLocked : lockIconUnlocked));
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

  async function renderSolidPanel() {
    const mod = await loadSolidPickerMod();
    if (openPanel !== 'solid') return;
    mod.renderSolidPickerPanel(popover, {
      solid: currentSolid,
      faceIndex: currentFaceIndex,
      onSelectSolid(nextSolid) {
        if (opts.onSelectSolid) opts.onSelectSolid(nextSolid);
        closePanel();
      },
      onSelectFace(nextFace) {
        if (opts.onSelectFace) opts.onSelectFace(nextFace);
        closePanel();
      },
      onTurn: opts.onTurnSolid ? () => { closePanel(); opts.onTurnSolid(); } : null,
      onFreeRoam: opts.onFreeRoam ? () => { closePanel(); opts.onFreeRoam(); } : null,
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
    else if (name === 'solid') renderSolidPanel();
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
  handBtn.addEventListener('click', (e) => {
    if (e.detail > 0) handBtn.blur();
    if (opts.onToggleHand) opts.onToggleHand();
  });
  shapeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.detail > 0) shapeBtn.blur();
    togglePanel('solid');
  });
  document.addEventListener('pointerdown', (e) => {
    if (openPanel && !containerEl.contains(e.target)) closePanel();
  });

  syncLabels();

  return {
    getState() { return { ...state }; },
    setHandActive(active) {
      handActive = Boolean(active);
      handBtn.classList.toggle('active', handActive);
      handBtn.setAttribute('aria-pressed', handActive ? 'true' : 'false');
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
    setInkRatio(ratio) {
      const clamped = Math.max(0, Math.min(1, ratio));
      const pct = Math.round(clamped * 100);
      inkFill.style.transform = `scaleX(${clamped.toFixed(3)})`;
      inkPct.textContent = `${pct}%`;
      inkMeter.classList.toggle('low', clamped < 0.25 && clamped >= 0.1);
      inkMeter.classList.toggle('empty', clamped < 0.1);
      inkMeter.setAttribute('aria-valuenow', String(pct));
      inkMeter.title = pct <= 0 ? 'Out of ink — refilling' : `Ink remaining: ${pct}%`;
    },
    toggleBrushes() { togglePanel('brushes'); },
    toggleShapePicker() { togglePanel('solid'); },
    closePanel,
    setSolidState(solid, faceIndex = 0) {
      currentSolid = solid || 'flat';
      currentFaceIndex = faceIndex || 0;
      syncLabels();
      if (openPanel === 'solid') renderSolidPanel();
    },
    setLifted(lifted) {
      bar.classList.toggle('is-lifted', Boolean(lifted));
      if (lifted && openPanel && openPanel !== 'solid') closePanel();
    },
    // The 3D brush uses the same tools, minus the ones that only make sense on a face.
    setInSpace(on) {
      bar.classList.toggle('in-space', Boolean(on));
      if (!on || openPanel === 'solid') closePanel();
    },
    stepSize(dir) {
      let idx = SIZE_STEPS.findIndex((s) => s >= state.size);
      if (idx < 0) idx = SIZE_STEPS.length - 1;
      const next = Math.max(0, Math.min(SIZE_STEPS.length - 1, idx + dir));
      state.size = SIZE_STEPS[next];
      if (sizeLocked) lockedWorldSize = state.size / currentZoom;
      syncLabels();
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
