// The bar at the bottom of the space view. All shapes in sight: one button per shape. One shape in
// focus: turn it, step through its faces, lock or unlock snapping, paint in the air, or go in to draw.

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
  const lock = button('Snap', '', act.toggleLock, { glyph: icon('lock'), cls: 'space-lock' });
  const brush = act.toggleBrush ? button('3D Brush', 'Paint in the air around the shape (B)', act.toggleBrush, { glyph: icon('brush3d') }) : null;
  const draw = button(act.toggleBrush ? 'Draw Here' : 'Open Face', 'Go into this face (Enter)', act.enter, { glyph: icon('enter'), cls: 'primary' });

  // While the 3D brush is on
  const planes = [
    ['xy', 'X + Y', 'Paint sideways and up'],
    ['xz', 'X + Depth', 'Paint sideways and into the depth (hold Shift)'],
    ['yz', 'Y + Depth', 'Paint up and into the depth (hold Ctrl)'],
  ].map(([id, label, title]) => [id, button(label, title, () => act.setPlane(id))]);
  const depth = button('Depth 0', 'Back to the middle of the shape', act.resetDepth, { cls: 'space-depth' });
  const turn = button('Turn', 'Turn the shape instead of painting (H)', act.toggleTurn, { glyph: icon('spin') });
  const done = button('Done', 'Put the 3D brush away (B)', () => act.toggleBrush(), { cls: 'primary' });

  const faces = group('space-faces', prev, where, next);
  bar.append(
    group('space-nav', all), faces, group('space-mode', lock, ...(brush ? [brush] : [])), group('space-planes', ...planes.map(([, b]) => b), depth),
    group('space-go', turn, draw, done),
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
    sync({ on, focus, last, face, locked, painting, plane, turning, depthText }) {
      wrap.classList.toggle('hidden', !on);
      if (!on) return;
      shapes.classList.toggle('hidden', Boolean(focus));
      bar.classList.toggle('hidden', !focus);
      bar.classList.toggle('painting', painting);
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
      lock.replaceChild(icon(locked ? 'lock' : 'unlock'), lock.firstChild);
      setText(lock, locked ? 'Snap' : 'Unlocked');
      lock.title = locked ? 'Snap: the nearest face turns to the front when you let go (L)' : 'Unlocked: the shape stays the way you turn it (L)';
      press(lock, locked);
      for (const [id, b] of planes) press(b, id === plane);
      setText(depth, depthText);
      press(turn, turning);
    },
    destroy() { watch.disconnect(); window.removeEventListener(LAYOUT_EVENT, measure); wrap.remove(); },
  };
}
