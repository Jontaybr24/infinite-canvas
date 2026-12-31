// Getting around, apart from the drawing tools: move, zoom, turn the shape, see all shapes.

import { icon } from './icons.js';

function navButton(glyph, label, title, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tb-btn nav-tool';
  b.title = title;
  b.setAttribute('aria-label', label);
  const text = document.createElement('span');
  text.className = 'nav-tool-label';
  text.textContent = label;
  b.append(icon(glyph, 18), text);
  b.addEventListener('click', (e) => {
    if (e.detail > 0) b.blur();
    onClick();
  });
  return b;
}

export function createNavBar({ onMove = null, onZoom, onSpin, onShapes }) {
  const bar = document.createElement('div');
  bar.className = 'nav-bar ui-adaptive hidden';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Get around');
  const move = onMove ? navButton('hand', 'Move', 'Move the canvas instead of drawing (H, or hold Space)', onMove) : null;
  const zoomIn = navButton('plus', 'Zoom In', 'Zoom in (+)', () => onZoom(1));
  const zoomOut = navButton('minus', 'Zoom Out', 'Zoom out (−)', () => onZoom(-1));
  const spin = navButton('spin', 'Spin', 'Turn this shape in 3D (T)', onSpin);
  const shapes = navButton('shapes', 'Shapes', 'Fly out to all shapes (O)', onShapes);
  zoomIn.classList.add('nav-zoom');
  zoomOut.classList.add('nav-zoom');
  bar.append(...(move ? [move] : []), zoomIn, zoomOut, spin, shapes);
  document.body.append(bar);
  return {
    setMoveActive(on) {
      if (!move) return;
      move.classList.toggle('active', on);
      move.setAttribute('aria-pressed', String(on));
    },
    setMoveVisible(on) { if (move) move.classList.toggle('hidden', !on); },
    setVisible(on) { bar.classList.toggle('hidden', !on); },
    updateContrast(dark) { bar.classList.toggle('on-dark', dark); },
  };
}
