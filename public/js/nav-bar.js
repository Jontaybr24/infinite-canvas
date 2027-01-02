// Getting around, apart from the drawing tools: move, zoom, My Drawings, see all shapes, and the shapes of zoom-shapes.js over a face. volume-spinner.js turns the shape.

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

export function createNavBar({ onMove = null, onZoom, onShapes, onDrawings, onGuides, guides = false }) {
  const bar = document.createElement('div');
  bar.className = 'nav-bar ui-adaptive hidden';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Get around');
  const move = onMove ? navButton('hand', 'Move', 'Move the canvas instead of drawing (H, or hold Space)', onMove) : null;
  const zoomIn = navButton('plus', 'Zoom In', 'Zoom in (+)', () => onZoom(1));
  const zoomOut = navButton('minus', 'Zoom Out', 'Zoom out (−)', () => onZoom(-1));
  const shapes = navButton('shapes', 'Shapes', 'Fly out to all shapes (O)', onShapes);
  const drawings = navButton('place', 'Drawings', 'My Drawings: everything you drew on this canvas', onDrawings);
  const guide = navButton('guides', 'Guides', 'Show a 3D shape for every step of zoom', () => setGuides(onGuides()));
  const setGuides = (on) => { guide.classList.toggle('active', on); guide.setAttribute('aria-pressed', String(on)); };
  setGuides(guides);
  zoomIn.classList.add('nav-zoom');
  zoomOut.classList.add('nav-zoom');
  bar.append(...(move ? [move] : []), zoomIn, zoomOut, drawings, guide, shapes);
  document.body.append(bar);
  return {
    setMoveActive(on) {
      if (!move) return;
      move.classList.toggle('active', on);
      move.setAttribute('aria-pressed', String(on));
    },
    setMoveVisible(on) { if (move) move.classList.toggle('hidden', !on); },
    // Inside a space there are no other shapes; the same button leads out of it
    setInside(on) {
      shapes.querySelector('.nav-tool-label').textContent = on ? 'Out' : 'Shapes';
      shapes.setAttribute('aria-label', on ? 'Out' : 'Shapes');
      shapes.title = on ? 'Out of this space (O)' : 'Fly out to all shapes (O)';
    },
    setVisible(on) { bar.classList.toggle('hidden', !on); },
    updateContrast(dark) { bar.classList.toggle('on-dark', dark); },
  };
}
