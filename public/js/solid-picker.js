// Shape picker UI (Flat + 5 Platonic solids) with live wireframe icons generated from solids.js.

import { SOLIDS, faceCount, getSolid, matMulVec, quatAxisAngle, quatMul, quatToMat } from '../shared/solids.js';
import { solidDisplayName } from './solid-state.js';

const ICON_M = quatToMat(quatMul(quatAxisAngle(1, 0, 0, 0.42), quatAxisAngle(0, 1, 0, -0.52)));
const OPTIONS = Object.freeze(['flat', ...SOLIDS]);

export function makeSolidSvg(name, size = 18) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '-12 -12 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');

  if (name === 'flat') {
    const r = document.createElementNS(ns, 'rect');
    r.setAttribute('x', '-8');
    r.setAttribute('y', '-6.5');
    r.setAttribute('width', '16');
    r.setAttribute('height', '13');
    r.setAttribute('rx', '2');
    svg.appendChild(r);
    return svg;
  }

  const s = getSolid(name);
  if (!s) return svg;
  const scale = 9.5 / s.radius;
  for (const f of s.faces) {
    if (matMulVec(ICON_M, f.n)[2] >= -0.02) continue;
    const pts = f.poly.map(([pu, pv]) => {
      const p3 = [
        f.c[0] + pu * f.U[0] + pv * f.V[0],
        f.c[1] + pu * f.U[1] + pv * f.V[1],
        f.c[2] + pu * f.U[2] + pv * f.V[2],
      ];
      const q = matMulVec(ICON_M, p3);
      return `${(q[0] * scale).toFixed(2)},${(q[1] * scale).toFixed(2)}`;
    });
    const poly = document.createElementNS(ns, 'polygon');
    poly.setAttribute('points', pts.join(' '));
    svg.appendChild(poly);
  }
  return svg;
}

export function renderSolidPickerPanel(container, { solid, faceIndex, onSelectSolid, onSelectFace, onTurn }) {
  container.textContent = '';

  const head = document.createElement('div');
  head.className = 'solid-picker-head';
  const title = document.createElement('p');
  title.className = 'family-title';
  title.textContent = 'Canvas Shape';
  head.appendChild(title);

  if (solid !== 'flat' && onTurn) {
    const turnBtn = document.createElement('button');
    turnBtn.type = 'button';
    turnBtn.className = 'solid-turn-btn';
    turnBtn.textContent = 'Turn (T)';
    turnBtn.addEventListener('click', () => onTurn());
    head.appendChild(turnBtn);
  }
  container.appendChild(head);

  const group = document.createElement('div');
  group.className = 'solid-grid';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'Canvas shape');

  for (const opt of OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'solid-opt' + (opt === solid ? ' active' : '');
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', opt === solid ? 'true' : 'false');
    btn.dataset.solid = opt;
    const lbl = document.createElement('span');
    lbl.className = 'solid-opt-name';
    lbl.textContent = solidDisplayName(opt);
    const meta = document.createElement('span');
    meta.className = 'solid-opt-meta';
    meta.textContent = opt === 'flat' ? '1 face' : `${faceCount(opt)} faces`;
    btn.append(makeSolidSvg(opt, 22), lbl, meta);
    btn.addEventListener('click', () => {
      if (onSelectSolid) onSelectSolid(opt);
    });
    group.appendChild(btn);
  }
  container.appendChild(group);

  if (solid !== 'flat' && onSelectFace) {
    const count = faceCount(solid);
    const facesHead = document.createElement('p');
    facesHead.className = 'family-title solid-faces-title';
    facesHead.textContent = `Faces (${count})`;
    container.appendChild(facesHead);

    const chips = document.createElement('div');
    chips.className = 'solid-face-chips';
    for (let i = 0; i < count; i++) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'solid-face-chip' + (i === faceIndex ? ' active' : '');
      chip.textContent = i === 0 ? 'Front' : String(i + 1);
      chip.setAttribute('aria-label', i === 0 ? 'Front face' : `Face ${i + 1} of ${count}`);
      chip.setAttribute('aria-current', i === faceIndex ? 'true' : 'false');
      chip.addEventListener('click', () => onSelectFace(i));
      chips.appendChild(chip);
    }
    container.appendChild(chips);
  }
}
