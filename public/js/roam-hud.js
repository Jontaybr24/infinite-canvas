// Bottom bar of the 3D free roam view. While the 3D brush is on it shrinks to what a painter needs and
// sits above the normal drawing toolbar.

import { formatFaceLabel, solidDisplayName } from './solid-state.js';

function button(text, title, onClick, { mono = false, label = '' } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `tb-btn roam-btn${mono ? ' mono' : ''}`;
  b.textContent = text;
  b.title = title;
  if (label) b.setAttribute('aria-label', label);
  b.addEventListener('click', (e) => {
    if (e.detail > 0) b.blur(); // keeps the space bar for flying
    onClick();
  });
  return b;
}

function press(b, on) {
  b.classList.toggle('active', on);
  b.setAttribute('aria-pressed', String(on));
}

export function createRoamHud(act) {
  const bar = document.createElement('div');
  bar.className = 'roam-bar ui-adaptive on-dark hidden';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '3D Free Roam controls');

  const info = document.createElement('span');
  info.className = 'roam-info mono';
  const prev = button('‹', 'Snap to previous face ([)', () => act.stepFace(-1), { mono: true, label: 'Snap to previous face' });
  const snap = button('Snap Face', "Snap camera perpendicular to a face and show only that face's drawings (F)", act.toggleSnap);
  const next = button('›', 'Snap to next face (])', () => act.stepFace(1), { mono: true, label: 'Snap to next face' });
  const out = button('−', 'Zoom out toward outer surface (−)', () => act.zoom(0.35), { mono: true, label: 'Zoom out toward outer surface' });
  const into = button('+', 'Zoom in toward center (+)', () => act.zoom(-0.35), { mono: true, label: 'Zoom in toward center' });
  const grid = button('Grid', 'Toggle 3D shape volume wireframe guides (G)', act.toggleGuides);
  const planes = button('Past Edges', 'Also show art that lies past the edges of each face (P)', act.togglePlanes);
  const reset = button('Reset', 'Reset 3D camera to full volume view', act.reset);
  const brush = button('3D Brush', 'Paint in the air (B)', act.toggleBrush);
  const land = button('Draw Here', 'Land on this face at current zoom to draw (Enter)', act.land);
  land.classList.add('active');
  const exit = button('Exit', 'Exit 3D Free Roam (Esc)', act.exit);

  const group = (name, ...els) => {
    const g = document.createElement('span');
    g.className = `roam-group ${name}`;
    g.append(...els);
    return g;
  };
  bar.append(
    info,
    group('roam-faces', prev, snap, next),
    group('roam-zoom', out, into),
    group('roam-look', grid, planes, reset),
    group('roam-draw', ...(act.toggleBrush ? [brush] : []), land, exit),
  );
  document.body.appendChild(bar);

  return {
    hide() { bar.classList.add('hidden'); },
    sync({ solid, zoom, hoveredFace, snappedFace, showGuides, wholePlanes, multiFace, brushOn }) {
      bar.classList.remove('hidden');
      bar.classList.toggle('painting', brushOn);
      const zTag = `Z ${zoom >= 0 ? '+' : ''}${zoom.toFixed(1)}`;
      const snapped = snappedFace >= 0;
      const name = (f) => (solid === 'flat' ? '' : formatFaceLabel(solid, f));
      info.textContent = snapped
        ? `${name(snappedFace) || 'Origin'} only · ${zTag}`
        : `${(hoveredFace >= 0 && name(hoveredFace)) || solidDisplayName(solid)} · ${zTag}`;
      prev.classList.toggle('hidden', !multiFace);
      next.classList.toggle('hidden', !multiFace);
      snap.textContent = snapped ? 'All Faces' : 'Snap Face';
      snap.classList.toggle('snap-active', snapped);
      press(snap, snapped);
      press(grid, showGuides);
      press(planes, wholePlanes);
      planes.disabled = snapped || !multiFace;
      press(brush, brushOn);
      brush.textContent = brushOn ? 'Done' : '3D Brush';
    },
    destroy() { bar.remove(); },
  };
}
