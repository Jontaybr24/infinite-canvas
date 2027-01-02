// "My Drawings": everything somebody drew on this canvas, with a small picture of it. A tap goes there. Loaded on first use.

import { notifyPopoverOpen, onOtherPopoverOpen } from './hud-layout.js';
import { api } from './api.js';
import { button } from './space-place.js';
import { el, faceOf, placeRow, placeWords } from './spot-list.js';

const PICTURE = 52; // px
const STEPS = [[86_400_000, 'day'], [3_600_000, 'hour'], [60_000, 'minute']];

let open = null;
onOtherPopoverOpen('drawings', () => { if (open && window.innerWidth <= 640) open.close(); });

function timeAgo(at, now = Date.now()) {
  for (const [ms, name] of STEPS) {
    const n = Math.floor((now - at) / ms);
    if (n >= 1) return `${n} ${name}${n === 1 ? '' : 's'} ago`;
  }
  return 'just now';
}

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
export function openDrawingsPanel({ getSpot, isSignedIn, onGo, onClose = () => {} }) {
  if (open) { open.close(); return null; }
  notifyPopoverOpen('drawings');
  const panel = el('section', 'space-panel drawings-panel ui-adaptive');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'My Drawings');
  const head = el('div', 'space-head');
  const x = button('×', 'space-x');
  x.setAttribute('aria-label', 'Close');
  head.append(el('strong', '', 'My Drawings'), x);

  const status = el('p', 'account-empty places-status');
  status.setAttribute('role', 'status');
  const drawings = el('div', 'places-list');
  panel.append(head, status, drawings);
  document.body.append(panel);

  const say = (words) => { status.textContent = words; };

  async function go(place) {
    say('');
    if (await onGo(place) === false) { if (open === self) say('This drawing is not here anymore.'); return; }
    if (window.innerWidth <= 640) close(); // on a phone the panel would cover it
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
      drawings.append(placeRow(() => go(d), paint(d.picture), placeWords(timeAgo(d.at).replace(/^j/, 'J'), `${whereOf(d)} · ${d.marks} ${d.marks === 1 ? 'mark' : 'marks'}`)));
    }
    if (res.data.more) drawings.append(el('p', 'account-empty', 'These are your newest drawings.'));
    if (!isSignedIn()) drawings.append(el('p', 'account-empty', 'Without an account this list is only in this browser. Sign in to see what you drew with your account.'));
  }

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
  showDrawings();
  return self;
}
