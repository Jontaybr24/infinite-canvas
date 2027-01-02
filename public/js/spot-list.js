// The saved spots under My Spaces in the menu (account-hud.js), and the rows that My Drawings (drawings-panel.js) uses too.

import { createSavedPlaces, placeHref } from './saved-places.js';
import { formatFaceLabel } from './solid-state.js';

const SHORT = 4; // spots before "Show All"

export function el(tag, className, words = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (words) node.textContent = words;
  return node;
}

export const faceOf = (p) => formatFaceLabel(p.solid, p.face) || 'Flat';

export function placeRow(onClick, ...parts) {
  const b = el('button', 'place-row');
  b.type = 'button';
  b.append(...parts);
  b.addEventListener('click', onClick);
  return b;
}

export function placeWords(first, second) {
  const box = el('span', 'place-words');
  box.append(el('b', '', first), el('small', '', second));
  return box;
}

const mainOf = (p) => p.mainId ?? p.canvasId;

// `getSpot()` and `onGo(place)` as in drawings-panel.js; a page without a canvas has neither, and every spot is a link there.
// `onDone()` runs once somebody is on the way to a spot.
export function createSpotList({ isSignedIn, getSpot = () => null, onGo, onDone = () => {} }) {
  const saved = createSavedPlaces({ isSignedIn });
  const box = el('section', 'spot-list');
  box.setAttribute('aria-label', 'Saved Spots');
  const rows = el('div', 'places-list');
  const status = el('p', 'account-empty places-status');
  status.setAttribute('role', 'status');
  box.append(el('span', 'family-title', 'Saved Spots'), rows, status);
  const say = (words) => { status.textContent = words; };
  let turn = 0;
  let all = [];
  let long = false;

  async function go(p, here) {
    say('');
    if (here && mainOf(p) === mainOf(here)) {
      if (await onGo({ ...p, home: p.canvasId, canvasId: undefined }) === false) { say('This spot is not here anymore.'); return; }
      onDone();
      return;
    }
    // Whoever is on the open canvas and has a spot elsewhere saved it on one that is finished by now
    window.location.assign(placeHref(here?.canvasState === 'open' ? { ...p, canvasState: 'done' } : p));
  }

  function line(p) {
    const here = getSpot();
    const numbers = `${faceOf(p)} · X ${Math.round(p.x)}, Y ${Math.round(p.y)}, Z ${Number(p.z.toFixed(1))}`;
    const del = el('button', 'report-btn space-x', '×');
    del.type = 'button';
    del.setAttribute('aria-label', `Delete ${p.label}`);
    del.addEventListener('click', async () => {
      del.disabled = true;
      const res = await saved.remove(p);
      if (!res.ok) { del.disabled = false; say(res.error || 'This spot could not be deleted.'); return; }
      say('');
      all = all.filter((other) => other !== p);
      show();
    });
    const out = el('div', 'place-line');
    out.append(placeRow(() => go(p, getSpot()), placeWords(p.label, here && mainOf(p) !== mainOf(here) ? `On another canvas · ${numbers}` : numbers)), del);
    return out;
  }

  function show() {
    rows.textContent = '';
    if (all.length === 0) rows.append(el('p', 'account-empty', 'None yet. The bookmark next to Share on the canvas saves the spot you are at.'));
    rows.append(...(long ? all : all.slice(0, SHORT)).map(line));
    if (!long && all.length > SHORT) {
      const more = el('button', 'account-sm-btn', `Show All ${all.length}`);
      more.type = 'button';
      more.addEventListener('click', () => { long = true; show(); });
      rows.append(more);
    }
  }

  return {
    el: box,
    async refresh() {
      const mine = ++turn;
      say('');
      long = false;
      const list = await saved.list();
      if (mine !== turn) return;
      all = list ?? [];
      if (list) show(); else rows.replaceChildren(el('p', 'account-empty', 'No connection. Your saved spots could not be loaded.'));
    },
  };
}
