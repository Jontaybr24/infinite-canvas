// "My Spaces": the shapes somebody may place, and how far it is to the next one.

import { button } from './space-place.js';

export const shapeName = (solid) => solid[0].toUpperCase() + solid.slice(1);
// Several of the same shape are told apart by their number, here and on the canvas
export const ownName = (space, all) => (all.some((s) => s.id !== space.id && s.solid === space.solid) ? `${shapeName(space.solid)} ${space.id}` : shapeName(space.solid));

const millions = (ink) => String(Number((ink / 1e6).toFixed(ink < 1e7 ? 2 : 1)));

function el(tag, className, words = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = words;
  return node;
}

// One button for each shape
export function shapeButtons(shapes, onPick) {
  const row = el('div', 'space-kinds space-shapes');
  for (const solid of shapes) {
    const b = button(shapeName(solid));
    b.setAttribute('aria-label', `Place a ${shapeName(solid)}`);
    b.addEventListener('click', () => onPick(solid));
    row.append(b);
  }
  return row;
}

// `next`: { solid, have, price, least } from /my-spaces
export function nextShape({ solid, have, price, least }) {
  const box = el('div', 'space-next');
  const bar = el('div', 'space-bar');
  const fill = el('i', '');
  const share = Math.min(1, have / price);
  fill.style.width = `${(share * 100).toFixed(1)}%`;
  bar.append(fill);
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', `Ink toward the ${shapeName(solid)}`);
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-valuenow', String(Math.floor(share * 100)));
  const cheaper = price > least ? ` The more faces of your spaces you use, the less it takes, down to ${millions(least)} million.` : '';
  box.append(el('span', 'family-title', `Next Shape: ${shapeName(solid)}`), bar, el('p', 'account-empty', `${millions(have)} of ${millions(price)} million ink. Every mark you draw here counts, and in your own spaces it counts twice.${cheaper}`));
  return box;
}
