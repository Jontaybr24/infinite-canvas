// The bar at the bottom of the 3D views. All shapes in sight: one button per shape. Inside the volume of one
// shape: step through its faces, paint in the air, or go to a face to draw. Turning is up to volume-spinner.js.

import { SHAPES, getShape } from '../shared/space-layout.js';
import { LAYOUT_EVENT } from './hud-layout.js';
import { icon, shapeIcon } from './icons.js';
import { formatFaceLabel, solidDisplayName } from './solid-state.js';

function button(label, title, onClick, { glyph = null, text = true, cls = '' } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `tb-btn ${cls}`.trim();
  b.title = title;
  if (glyph) b.append(glyph);
  if (text) {
    const t = document.createElement('span');
    t.className = 'tb-label';
    t.textContent = label;
    b.append(t);
  }
  b.setAttribute('aria-label', label);
  b.addEventListener('click', (e) => {
    if (e.detail > 0) b.blur(); // keeps the keyboard with the shape
    onClick();
  });
  return b;
}

const press = (b, on) => { b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); };
const setText = (b, text) => { b.querySelector('.tb-label').textContent = text; b.setAttribute('aria-label', text); };

function group(name, ...els) {
  const g = document.createElement('div');
  g.className = `tb-group ${name}`;
  g.append(...els);
  return g;
}

export function createSpaceHud(act) {
  const wrap = document.createElement('div');
  wrap.className = 'space-hud hidden';

  const shapes = document.createElement('div');
  shapes.className = 'toolbar on-dark space-shapes';
  shapes.setAttribute('role', 'toolbar');
  shapes.setAttribute('aria-label', 'Shapes');
  const shapeBtns = new Map(SHAPES.map((name) => {
    const n = getShape(name).faces.length;
    const b = button(solidDisplayName(name), `Open ${solidDisplayName(name)} (${n} ${n === 1 ? 'face' : 'faces'})`, () => act.open(name), { glyph: shapeIcon(name, 20), cls: 'space-shape' });
    return [name, b];
  }));
  shapes.append(...shapeBtns.values());

  const bar = document.createElement('div');
  bar.className = 'toolbar on-dark space-turn';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Turn the shape');
  const all = button('All Shapes', 'Fly out to all shapes (O)', act.overview, { glyph: icon('shapes') });
  const prev = button('Previous Face', 'Previous face ([)', () => act.step(-1), { glyph: icon('left'), text: false });
  const where = document.createElement('span');
  where.className = 'space-where';
  where.setAttribute('aria-live', 'polite');
  const next = button('Next Face', 'Next face (])', () => act.step(1), { glyph: icon('right'), text: false });
  const brush = act.toggleBrush ? button('3D Brush', 'Paint in the air between the faces (B)', act.toggleBrush, { glyph: icon('brush3d') }) : null;
  const draw = button(act.toggleBrush ? 'Draw Here' : 'Open Face', 'Draw on the face in front (Enter)', act.enter, { glyph: icon('enter'), cls: 'primary' });

  // While the 3D brush is on
  const planes = [
    ['free', 'Free Hand', 'Paint freely, facing you'],
    ['xy', 'X + Y', 'Paint along the face in front'],
    ['xz', 'X + Z', 'Paint along X and into the shape (hold Shift: swaps out Y)'],
    ['yz', 'Y + Z', 'Paint along Y and into the shape (hold Ctrl: swaps out X)'],
  ].map(([id, label, title]) => [id, button(label, title, () => act.setPlane(id))]);
  const depth = button('Z 0', 'How deep the brush is. Click for the middle of the shape (0)', act.resetDepth, { cls: 'space-depth' });
  const done = button('Done', 'Put the 3D brush away (B)', () => act.toggleBrush(), { cls: 'primary' });

  const faces = group('space-faces', prev, where, next);
  bar.append(
    group('space-nav', all), faces, ...(brush ? [group('space-mode', brush)] : []), group('space-planes', ...planes.map(([, b]) => b), depth),
    group('space-go', draw, done),
  );
  wrap.append(shapes, bar);
  document.body.append(wrap);
  // The shapes keep clear of this bar, however many rows it takes.
  let taken = 0;
  const measure = () => {
    const r = wrap.getBoundingClientRect();
    const next = Math.ceil(window.innerHeight - r.top);
    if (r.height === 0 || next === taken) return;
    taken = next;
    document.documentElement.style.setProperty('--space-bar-h', `${taken}px`);
    act.resized();
  };
  const watch = new ResizeObserver(measure);
  watch.observe(wrap);
  window.addEventListener(LAYOUT_EVENT, measure);

  return {
    el: wrap,
    sync({ isSpace, on, focus, last, face, painting, plane, depthText }) {
      wrap.classList.toggle('hidden', !on);
      if (!on) return;
      shapes.classList.toggle('hidden', Boolean(focus));
      bar.classList.toggle('hidden', !focus);
      bar.classList.toggle('painting', painting);
      setText(all, isSpace ? 'Out' : 'All Shapes');
      all.title = isSpace ? 'Out of this space (O)' : 'Fly out to all shapes (O)';
      if (!focus) {
        for (const [name, b] of shapeBtns) {
          b.classList.toggle('active', name === last);
          if (name === last) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
        }
        return;
      }
      const only = getShape(focus).faces.length === 1;
      where.textContent = only ? 'Flat' : formatFaceLabel(focus, face);
      prev.classList.toggle('hidden', only);
      next.classList.toggle('hidden', only);
      for (const [id, b] of planes) press(b, id === plane);
      setText(depth, depthText);
    },
    destroy() { watch.disconnect(); window.removeEventListener(LAYOUT_EVENT, measure); wrap.remove(); },
  };
}
