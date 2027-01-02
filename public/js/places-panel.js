// "My Places": the spots somebody saved, and everything they drew on this canvas with a small picture of it. A tap goes
// there. Loaded on first use.

import { notifyPopoverOpen, onOtherPopoverOpen } from './hud-layout.js';
import { createSavedPlaces, placeHref } from './saved-places.js';
import { formatFaceLabel } from './solid-state.js';
import { button } from './space-place.js';
import { api } from './space-panel.js';

const PICTURE = 52; // px
const STEPS = [[86_400_000, 'day'], [3_600_000, 'hour'], [60_000, 'minute']];

let open = null;
onOtherPopoverOpen('places', () => { if (open && window.innerWidth <= 640) open.close(); });

function el(tag, className, words = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (words) node.textContent = words;
  return node;
}

export function timeAgo(at, now = Date.now()) {
  for (const [ms, name] of STEPS) {
    const n = Math.floor((now - at) / ms);
    if (n >= 1) return `${n} ${name}${n === 1 ? '' : 's'} ago`;
  }
  return 'just now';
}

const faceOf = (p) => formatFaceLabel(p.solid, p.face) || 'Flat';
const whereOf = (d) => [d.space, d.view ? `${faceOf(d).split(' · ')[0]} · In the Air` : faceOf(d)].filter(Boolean).join(' · ');

function paint(marks) {
  const canvas = el('canvas', 'place-picture');
  const k = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = canvas.height = PICTURE * k;
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  const xy = marks.flatMap((m) => m.slice(2));
  const middle = (i) => { const v = xy.filter((_, n) => n % 2 === i); return (v.reduce((a, b) => Math.min(a, b), 100) + v.reduce((a, b) => Math.max(a, b), 0)) / 2; };
  ctx.setTransform((k * (PICTURE - 12)) / 100, 0, 0, (k * (PICTURE - 12)) / 100, k * PICTURE / 2, k * PICTURE / 2);
  ctx.translate(-middle(0), -middle(1));
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const [color, width, x, y, ...rest] of marks) {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(3, Math.min(40, width));
    ctx.beginPath();
    ctx.moveTo(x, y);
    if (rest.length === 0) ctx.lineTo(x + 0.1, y);
    for (let i = 0; i < rest.length; i += 2) ctx.lineTo(rest[i], rest[i + 1]);
    ctx.stroke();
  }
  return canvas;
}

// `getSpot()` is where the person is now: { canvasId, mainId?, solid, face, x, y, z }. `onGo(place)` goes to
// { home, solid, face, view?, x, y, z, bbox?, canvasId } on this canvas or in a space on it; false when it is gone.
export function openPlacesPanel({ getSpot, isSignedIn, onGo, onClose = () => {} }) {
  if (open) { open.close(); return null; }
  notifyPopoverOpen('places');
  const saved = createSavedPlaces({ storage: { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) }, api, isSignedIn });
  const panel = el('section', 'space-panel places-panel ui-adaptive');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'My Places');
  const head = el('div', 'space-head');
  const x = button('×', 'space-x');
  x.setAttribute('aria-label', 'Close');
  head.append(el('strong', '', 'My Places'), x);

  const form = el('form', 'account-inline-form');
  const name = el('input', 'account-inp');
  name.type = 'text';
  name.maxLength = 64;
  name.placeholder = 'Name of this spot';
  name.setAttribute('aria-label', 'Name of this spot');
  const save = button('Save Spot', 'primary', 'submit');
  form.append(name, save);
  const status = el('p', 'account-empty places-status');
  status.setAttribute('role', 'status');
  const places = el('div', 'places-list');
  const drawings = el('div', 'places-list');
  panel.append(head, form, status, places, el('span', 'family-title', 'My Drawings'), drawings);
  document.body.append(panel);

  const say = (words) => { status.textContent = words; };
  const mainOf = (p) => p.mainId ?? p.canvasId;

  async function go(place) {
    say('');
    if (await onGo(place) === false) { if (open === self) say('This place is not here anymore.'); return; }
    if (window.innerWidth <= 640) close(); // on a phone the panel would cover it
  }
  function row(onClick, ...parts) {
    const b = el('button', 'place-row');
    b.type = 'button';
    b.append(...parts);
    b.addEventListener('click', onClick);
    return b;
  }
  function words(first, second) {
    const box = el('span', 'place-words');
    box.append(el('b', '', first), el('small', '', second));
    return box;
  }

  async function showPlaces() {
    const all = await saved.list();
    if (open !== self) return;
    places.textContent = '';
    if (all === null) { places.append(el('p', 'account-empty', 'No connection. Your saved spots could not be loaded.')); return; }
    if (all.length === 0) places.append(el('p', 'account-empty', 'Save a spot to find your way back to it.'));
    for (const p of all) {
      const line = el('div', 'place-line');
      const isHere = mainOf(p) === mainOf(getSpot() ?? {});
      const numbers = `${faceOf(p)} · X ${Math.round(p.x)}, Y ${Math.round(p.y)}, Z ${Number(p.z.toFixed(1))}`;
      const del = button('×', 'space-x');
      del.setAttribute('aria-label', `Delete ${p.label}`);
      del.addEventListener('click', async () => {
        del.disabled = true;
        const res = await saved.remove(p);
        if (open !== self) return;
        if (!res.ok) { del.disabled = false; say(res.error); return; }
        say('');
        showPlaces();
      });
      line.append(row(() => { if (isHere) go({ ...p, home: p.canvasId, canvasId: undefined }); else window.location.assign(placeHref(p)); },
        words(p.label, isHere ? numbers : `On another canvas · ${numbers}`)), del);
      places.append(line);
    }
  }

  async function showDrawings() {
    const spot = getSpot();
    if (!spot) return;
    drawings.append(el('p', 'account-empty', 'Loading…'));
    const res = await api('GET', `/api/canvases/${spot.canvasId}/my-drawings`);
    if (open !== self) return;
    drawings.textContent = '';
    if (!res.ok) { drawings.append(el('p', 'account-empty', res.data?.error || 'No connection. Please try again.')); return; }
    const list = res.data.drawings;
    if (list.length === 0) drawings.append(el('p', 'account-empty', 'Nothing yet. What you draw on this canvas shows up here.'));
    for (const d of list) {
      drawings.append(row(() => go(d), paint(d.picture), words(timeAgo(d.at).replace(/^j/, 'J'), `${whereOf(d)} · ${d.marks} ${d.marks === 1 ? 'mark' : 'marks'}`)));
    }
    if (res.data.more) drawings.append(el('p', 'account-empty', 'These are your newest drawings.'));
    if (!isSignedIn()) drawings.append(el('p', 'account-empty', 'Without an account this list is only in this browser. Sign in to see what you drew with your account.'));
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const spot = getSpot();
    if (!spot || save.disabled) return;
    save.disabled = true;
    const label = name.value.trim() || `${faceOf(spot)} (${Math.round(spot.x)}, ${Math.round(spot.y)})`;
    const res = await saved.add(spot, label);
    if (open !== self) return;
    save.disabled = false;
    if (!res.ok) { say(res.error); return; }
    name.value = '';
    say(`Saved: ${label}`);
    showPlaces();
  });

  function onKey(e) { if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); } }
  function close() {
    if (open !== self) return;
    open = null;
    window.removeEventListener('keydown', onKey, true);
    panel.remove();
    onClose();
  }
  x.addEventListener('click', close);
  window.addEventListener('keydown', onKey, true);
  const self = { close, setDark: (dark) => panel.classList.toggle('on-dark', dark) };
  open = self;
  showPlaces();
  showDrawings();
  return self;
}
