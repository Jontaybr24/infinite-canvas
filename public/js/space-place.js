// Placing or moving a space: it stands still in the middle of the screen while the person drags the canvas below it,
// and zooming makes it smaller or larger there. Green means free; everything in the way is framed. It starts at the
// nearest free place, and "Next Free Spot" goes on to another one. Loaded on first use.

import { OPEN_CENTER, SPACE_Z_MAX, SPACE_Z_MIN, cleanSpot, radiusAt, reachesMiddle, spacesOverlap } from '../shared/spaces.js';
import { glideView } from '../shared/volume-math.js';
import { facesSeen, turnAt } from './space-body.js';
import { clipPoly, trace } from './space-paper.js';

const ASK_MS = 160; // the server is asked once the canvas has stood still this long
const GLIDE_MS = 550;
const START_Z = 1; // nobody wants a space so large that it only fits far out
const COLORS = { free: '#16a34a', taken: '#e11d48', wait: '#64748b' };

let active = null;

export function button(label, className = '', type = 'button') { // an input, so that shortcuts leave its keys alone
  const node = document.createElement('input');
  node.type = type;
  node.className = `report-btn ${className}`.trim();
  node.value = label;
  return node;
}

// `moving`: a space that exists already. `save(spot)` -> { ok, status, data }
export function startPlacing({ stageEl, camera, renderer, solidState, spaces, rootId, solid = 'flat', moving = null, save, onMove = () => {}, onPlaced, onStop = () => {}, hold = () => {}, isLifted = () => false }) {
  if (active) return active;
  document.querySelectorAll('.report-dock').forEach((n) => n.remove());
  let seen = null; // the last answer: { key, ok, reason, marks, owner }
  let asking = '';
  let timer = 0;
  let raf = 0;
  let flight = null;
  let busy = false;
  let notice = ''; // said instead of the state until the space moves
  let noticeKey = '';

  const dock = document.createElement('form');
  dock.className = 'report-dock place-dock ui-adaptive';
  dock.setAttribute('aria-label', moving ? 'Move My Space' : 'Place My Space');
  const state = document.createElement('p');
  state.className = 'report-hint place-state';
  state.setAttribute('role', 'status');
  const help = document.createElement('p');
  help.className = 'place-help';
  help.textContent = 'Drag the canvas to move it. Zoom in to make your space smaller, zoom out to make it larger.';
  const next = button('Next Free Spot');
  const cancel = button('Cancel');
  const place = button(moving ? 'Move Here' : 'Place Here', 'primary', 'submit');
  const buttons = document.createElement('div');
  buttons.className = 'report-buttons';
  buttons.append(next, cancel, place);
  dock.append(state, help, buttons);
  document.body.append(dock);
  document.body.classList.add('reporting', 'placing');

  const here = () => cleanSpot({ solid, on: solidState.solid, face: solidState.faceIndex, x: camera.x, y: camera.y, z: Math.max(SPACE_Z_MIN, Math.min(SPACE_Z_MAX, camera.z)) });
  const keyOf = (p) => `${p.on}|${p.face}|${p.x}|${p.y}|${p.z}`;

  function glide(to) {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    flight = { from: camera.getCoords(), to, start: performance.now(), ms: calm ? 1 : GLIDE_MS };
  }
  async function ask(url) {
    const res = await fetch(url, { credentials: 'same-origin' }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    return { ok: Boolean(res && res.ok), status: res ? res.status : 0, data };
  }
  const query = (p) => new URLSearchParams({ ...p, ...(moving ? { move: moving.id } : {}) });

  // What is known without the server
  function atOnce(p) {
    if (!spaces.here && reachesMiddle(p)) return { ok: false, reason: 'center', marks: [] };
    const other = spaces.list.find((s) => s.id !== moving?.id && s.on === p.on && s.face === p.face && spacesOverlap(s, p));
    return other ? { ok: false, reason: 'space', owner: other.owner, marks: [] } : null;
  }

  function check() {
    const p = here();
    const key = keyOf(p);
    if (seen && seen.key === key) return;
    const known = atOnce(p);
    if (known) { clearTimeout(timer); asking = ''; seen = { ...known, key }; return; }
    if (asking === key) return;
    asking = key;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const res = await ask(`/api/canvases/${rootId}/spaces/check?${query(p)}`);
      if (active !== mode || asking !== key) return;
      asking = '';
      if (res.ok) seen = { ...res.data, key };
      else if (res.status === 429) timer = setTimeout(() => { asking = ''; }, 500);
      else seen = { key, ok: false, reason: 'error', error: res.data?.error, marks: [] };
      renderer.scheduleDraw();
    }, ASK_MS);
  }

  function describe(s) {
    if (!s) return ['wait', 'Checking…'];
    if (s.ok) return ['free', 'This place is free'];
    if (s.reason === 'center') return ['taken', 'The middle of the canvas belongs to everybody'];
    if (s.reason === 'space') return ['taken', s.owner ? `${s.owner}'s space is here` : 'Another space is here'];
    if (s.reason === 'drawings') return ['taken', 'Drawings are in the way'];
    return ['taken', s.error || 'No connection. Please try again.'];
  }

  // The space and what is in its way, painted over the canvas
  function draw(ctx, vw, vh) {
    const p = here();
    const now = seen && seen.key === keyOf(p) ? seen : null;
    const [kind] = describe(now);
    const k = camera.zoom;
    ctx.save();
    ctx.translate(vw / 2, vh / 2);
    ctx.lineJoin = 'round';
    if (!spaces.here) { // where the middle that belongs to everybody ends
      const r = OPEN_CENTER * k;
      const at = Math.hypot(camera.x, camera.y) * k;
      if (r > 20 && at - r < Math.hypot(vw, vh) / 2) {
        ctx.beginPath();
        ctx.arc(-camera.x * k, -camera.y * k, r, 0, 7);
        ctx.setLineDash([6, 6]);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.8)';
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    const r = radiusAt(p.z) * k;
    const faces = facesSeen(solid, { cx: 0, cy: 0, r }, { turn: turnAt(r * 2, Math.min(vw, vh)) }).map((f) => clipPoly(f.poly, Math.max(vw, vh))).filter((f) => f.length > 2);
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = COLORS[kind];
    for (const poly of faces) { trace(ctx, poly); ctx.fill(); }
    ctx.globalAlpha = 1;
    for (const [color, width] of [['#ffffff', 7], [COLORS[kind], 3.5]]) for (const poly of faces) { trace(ctx, poly); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(); }
    for (const box of seen && seen.key.startsWith(`${p.on}|${p.face}|`) ? seen.marks : []) {
      const [x0, y0, x1, y1] = [(box[0] - camera.x) * k, (box[1] - camera.y) * k, (box[2] - camera.x) * k, (box[3] - camera.y) * k];
      const w = vw / 2 + 20, h = vh / 2 + 20;
      if (x1 < -w || y1 < -h || x0 > w || y0 > h || (x0 < -w && y0 < -h && x1 > w && y1 > h)) continue;
      const [l, t, r, b] = [Math.max(x0 - 4, -w), Math.max(y0 - 4, -h), Math.min(x1 + 4, w), Math.min(y1 + 4, h)];
      ctx.beginPath();
      ctx.roundRect(l, t, Math.max(6, r - l), Math.max(6, b - t), 6);
      ctx.fillStyle = 'rgba(225, 29, 72, 0.12)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = COLORS.taken;
      ctx.stroke();
    }
    ctx.restore();
  }

  let lastText = '';
  function follow(now) {
    raf = requestAnimationFrame(follow);
    if (flight) {
      const t = Math.min(1, (now - flight.start) / flight.ms);
      const v = glideView(flight.from, flight.to, 1 - (1 - Math.max(0, t)) ** 3);
      camera.setView(v.x, v.y, v.z);
      renderer.scheduleDraw(true);
      onMove();
      if (t >= 1) { flight = null; solidState.saveCamera(camera); }
    }
    if (isLifted() || spaces.rootId !== rootId) { stop(); return; }
    const key = keyOf(here());
    if (!flight) check();
    const [kind, words] = describe(seen && seen.key === key ? seen : null);
    if (noticeKey && noticeKey !== key && !flight) { notice = ''; noticeKey = ''; }
    const text = busy ? 'Looking for a free place…' : notice || words;
    if (text !== lastText) { lastText = text; state.textContent = text; renderer.scheduleDraw(); }
    dock.dataset.kind = busy ? 'wait' : notice ? 'taken' : kind;
    place.disabled = busy || Boolean(flight) || kind !== 'free';
    next.disabled = busy;
    const { vw, vh } = renderer.size;
    dock.classList.toggle('on-dark', renderer.sampleLuminance(vw * 0.5, vh - 40) < 0.45);
  }

  // `beyond`: not the place on screen, even if it is free
  async function findFree(beyond) {
    if (busy) return;
    busy = true;
    const from = here();
    const start = { ...from };
    if (beyond && seen && seen.key === keyOf(from) && seen.ok) { // go on in the same direction, away from the middle
      const far = Math.hypot(from.x, from.y) || 1;
      const turn = 0.9;
      const step = radiusAt(from.z) * 6;
      const dx = from.x / far, dy = from.y / far;
      start.x = from.x + (dx * Math.cos(turn) - dy * Math.sin(turn)) * step;
      start.y = from.y + (dx * Math.sin(turn) + dy * Math.cos(turn)) * step;
    }
    const res = await ask(`/api/canvases/${rootId}/spaces/free?${query(start)}`);
    busy = false;
    if (active !== mode) return;
    if (res.ok && res.data.place) glide({ x: res.data.place.x, y: res.data.place.y, z: res.data.place.z });
    else {
      notice = res.data?.error || (res.ok ? 'No free place near here. Zoom in for a smaller one.' : 'No connection. Please try again.');
      noticeKey = keyOf(here());
    }
  }

  function onDown(e) {
    if (e.target !== stageEl) return;
    flight = null;
    hold(true); // even if a shortcut or a button has changed the tool meanwhile
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); stop(); } else if (!dock.contains(e.target) && !['+', '=', '-', '0'].includes(e.key)) e.stopImmediatePropagation();
  }
  function stop() {
    if (active !== mode) return;
    active = null;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    window.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('keydown', onKey, true);
    spaces.setDraft(null);
    spaces.hide(null);
    dock.remove();
    document.body.classList.remove('reporting', 'placing');
    hold(false);
    onStop();
  }

  next.addEventListener('click', () => findFree(true));
  cancel.addEventListener('click', stop);
  dock.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (place.disabled) return;
    busy = true;
    const p = here();
    const { ok, data } = await save(p);
    busy = false;
    if (active !== mode) return;
    if (ok) { stop(); onPlaced(data.space); return; }
    if (data?.check) seen = { ...data.check, key: keyOf(p) };
    notice = data?.error || 'No connection. Please try again.';
    noticeKey = keyOf(p);
  });

  const mode = { stop };
  active = mode;
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  hold(true);
  if (moving) spaces.hide(moving.id);
  spaces.setDraft(draw);
  follow(performance.now());
  if (camera.z < SPACE_Z_MIN) glide({ x: camera.x, y: camera.y, z: START_Z });
  const first = () => { if (active !== mode) return; if (flight) setTimeout(first, 60); else if (!moving || atOnce(here())) findFree(false); };
  first();
  cancel.focus({ preventScroll: true });
  return mode;
}
