// Shape picker UI (Flat + 5 Platonic solids) with wireframe icons generated from solids.js.
import { SOLIDS, faceCount, getSolid, matMulVec, quatAxisAngle, quatMul, quatToMat } from '../shared/solids.js';
import { solidDisplayName } from './solid-state.js';

const ICON_M = quatToMat(quatMul(quatAxisAngle(1, 0, 0, 0.42), quatAxisAngle(0, 1, 0, -0.52)));
const OPTIONS = ['flat', ...SOLIDS];
const NS = 'http://www.w3.org/2000/svg';

export function makeSolidSvg(name, size = 18) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '-12 -12 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (name === 'flat') {
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', '-8'); r.setAttribute('y', '-6.5');
    r.setAttribute('width', '16'); r.setAttribute('height', '13'); r.setAttribute('rx', '2');
    svg.appendChild(r);
    return svg;
  }
  const s = getSolid(name);
  if (!s) return svg;
  const sc = 9.5 / s.radius;
  for (const f of s.faces) {
    if (matMulVec(ICON_M, f.n)[2] >= -0.02) continue;
    const pts = f.poly.map(([pu, pv]) => {
      const q = matMulVec(ICON_M, [f.c[0] + pu * f.U[0] + pv * f.V[0], f.c[1] + pu * f.U[1] + pv * f.V[1], f.c[2] + pu * f.U[2] + pv * f.V[2]]);
      return `${(q[0] * sc).toFixed(1)},${(q[1] * sc).toFixed(1)}`;
    });
    const poly = document.createElementNS(NS, 'polygon');
    poly.setAttribute('points', pts.join(' '));
    svg.appendChild(poly);
  }
  return svg;
}

export function renderSolidPickerPanel(container, { solid, faceIndex, onSelectSolid, onSelectFace, onTurn, onFreeRoam }) {
  container.textContent = '';
  const head = document.createElement('div');
  head.className = 'solid-picker-head';
  const title = document.createElement('p');
  title.className = 'family-title';
  title.textContent = 'Canvas Shape';
  head.appendChild(title);
  const headActions = document.createElement('div');
  headActions.className = 'solid-head-actions';
  if (onFreeRoam) {
    const roamBtn = document.createElement('button');
    roamBtn.type = 'button';
    roamBtn.className = 'solid-turn-btn solid-roam-btn';
    roamBtn.textContent = '3D Roam (R)';
    roamBtn.title = 'Free roam 3D camera with nearby faces transposed by drawn scale & position';
    roamBtn.addEventListener('click', onFreeRoam);
    headActions.appendChild(roamBtn);
  }
  if (solid !== 'flat' && onTurn) {
    const turnBtn = document.createElement('button');
    turnBtn.type = 'button'; turnBtn.className = 'solid-turn-btn'; turnBtn.textContent = 'Turn (T)';
    turnBtn.addEventListener('click', onTurn);
    headActions.appendChild(turnBtn);
  }
  if (headActions.childElementCount > 0) head.appendChild(headActions);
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
    const lbl = document.createElement('span'); lbl.className = 'solid-opt-name'; lbl.textContent = solidDisplayName(opt);
    const meta = document.createElement('span'); meta.className = 'solid-opt-meta'; meta.textContent = opt === 'flat' ? '1 face' : `${faceCount(opt)} faces`;
    btn.append(makeSolidSvg(opt, 22), lbl, meta);
    btn.addEventListener('click', () => { if (onSelectSolid) onSelectSolid(opt); });
    group.appendChild(btn);
  }
  container.appendChild(group);

  if (solid !== 'flat' && onSelectFace) {
    const count = faceCount(solid);
    const fh = document.createElement('p'); fh.className = 'family-title solid-faces-title'; fh.textContent = `Faces (${count})`;
    const chips = document.createElement('div'); chips.className = 'solid-face-chips';
    for (let i = 0; i < count; i++) {
      const chip = document.createElement('button');
      chip.type = 'button'; chip.className = 'solid-face-chip' + (i === faceIndex ? ' active' : '');
      chip.textContent = i === 0 ? 'Front' : String(i + 1);
      chip.setAttribute('aria-label', i === 0 ? 'Front face' : `Face ${i + 1} of ${count}`);
      chip.setAttribute('aria-current', i === faceIndex ? 'true' : 'false');
      chip.addEventListener('click', () => onSelectFace(i));
      chips.appendChild(chip);
    }
    container.append(fh, chips);
  }
}
