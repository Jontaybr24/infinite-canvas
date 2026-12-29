// Slim bottom-center toolbar (brush selector, size, color, hand tool).

import { BRUSHES, getBrush } from '../shared/brushes/index.js';

const DEFAULT_COLOR = '#18181b';
const DEFAULT_SIZE = 6;
const SIZE_STEPS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 36, 52, 76, 110, 160];

export function createToolbar(containerEl, opts) {
  const state = {
    brush: 'pen',
    color: DEFAULT_COLOR,
    size: DEFAULT_SIZE,
    opacity: 1,
  };

  let openPanel = null; // null | 'brushes' | 'color'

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
  colorBtn.setAttribute('aria-label', 'Choose color');
  const colorDot = document.createElement('span');
  colorDot.className = 'color-dot';
  colorBtn.appendChild(colorDot);

  const sizeWrap = document.createElement('label');
  sizeWrap.className = 'size-wrap';
  const sizeInput = document.createElement('input');
  sizeInput.type = 'range';
  sizeInput.min = '1';
  sizeInput.max = '160';
  sizeInput.value = String(DEFAULT_SIZE);
  sizeInput.setAttribute('aria-label', 'Brush size');
  const sizeVal = document.createElement('span');
  sizeVal.className = 'size-val';
  sizeWrap.append(sizeInput, sizeVal);

  const handBtn = document.createElement('button');
  handBtn.type = 'button';
  handBtn.className = 'tb-btn';
  handBtn.textContent = 'Hand';
  handBtn.setAttribute('aria-label', 'Hand tool (pan)');

  bar.append(brushBtn, colorBtn, sizeWrap, handBtn);

  const popover = document.createElement('div');
  popover.className = 'popover ui-adaptive hidden';

  containerEl.append(popover, bar);

  function syncLabels() {
    const b = getBrush(state.brush);
    brushBtn.textContent = b.name;
    colorDot.style.backgroundColor = state.color;
    sizeInput.value = String(state.size);
    sizeVal.textContent = String(Math.round(state.size));
    brushBtn.classList.toggle('active', openPanel === 'brushes');
    colorBtn.classList.toggle('active', openPanel === 'color');
  }

  function closePanel() {
    openPanel = null;
    popover.classList.add('hidden');
    syncLabels();
  }

  function renderBrushPanel() {
    popover.textContent = '';
    const grid = document.createElement('div');
    grid.className = 'brush-grid';
    const lineBrushes = BRUSHES.filter((b) => b.family === 'line');
    for (const b of lineBrushes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'brush-item' + (b.id === state.brush ? ' active' : '');
      btn.textContent = b.name;
      btn.addEventListener('click', () => {
        state.brush = b.id;
        closePanel();
      });
      grid.appendChild(btn);
    }
    popover.appendChild(grid);
  }

  function renderColorPanel() {
    popover.textContent = '';
    const row = document.createElement('div');
    row.className = 'popover-row';
    const lbl = document.createElement('span');
    lbl.textContent = 'Color';
    const picker = document.createElement('input');
    picker.type = 'color';
    picker.value = state.color;
    picker.setAttribute('aria-label', 'Custom color');
    picker.addEventListener('input', () => {
      state.color = picker.value;
      syncLabels();
    });
    row.append(lbl, picker);
    popover.appendChild(row);
  }

  function togglePanel(name) {
    if (openPanel === name) {
      closePanel();
      return;
    }
    openPanel = name;
    if (name === 'brushes') renderBrushPanel();
    else if (name === 'color') renderColorPanel();
    popover.classList.remove('hidden');
    syncLabels();
  }

  brushBtn.addEventListener('click', () => togglePanel('brushes'));
  colorBtn.addEventListener('click', () => togglePanel('color'));
  sizeInput.addEventListener('input', () => {
    state.size = Number(sizeInput.value);
    syncLabels();
  });
  handBtn.addEventListener('click', () => {
    if (opts.onToggleHand) opts.onToggleHand();
  });

  syncLabels();

  return {
    getState() { return { ...state }; },
    setHandActive(active) { handBtn.classList.toggle('active', Boolean(active)); },
    toggleBrushes() { togglePanel('brushes'); },
    stepSize(dir) {
      let idx = SIZE_STEPS.findIndex((s) => s >= state.size);
      if (idx < 0) idx = SIZE_STEPS.length - 1;
      const next = Math.max(0, Math.min(SIZE_STEPS.length - 1, idx + dir));
      state.size = SIZE_STEPS[next];
      syncLabels();
    },
    setVisible(vis) {
      containerEl.classList.toggle('hidden', !vis);
      if (!vis) closePanel();
    },
    updateContrast(isDark) {
      bar.classList.toggle('on-dark', isDark);
      popover.classList.toggle('on-dark', isDark);
    },
  };
}
