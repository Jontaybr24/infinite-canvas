// "Claim a Space": a frame in the middle of the screen shows the place, dragging the canvas moves it. Green means
// free on every face, red not; everything in the way is framed, also what lies on the other faces and in 3D.
// It starts at the nearest free place, and "Next Free Spot" goes on to another one. Loaded on first use.

import { CLAIM_SIZES, claimBox, claimPoly, castOffset, claimsOverlap, reachesCenter } from '../shared/claims.js';
import { getShape } from '../shared/space-layout.js';
import { glideView } from '../shared/volume-math.js';
import { faceNumber } from './solid-state.js';

const SIZE_NAMES = ['XS', 'S', 'M', 'L', 'XL'];
const FIRST_SIZE = CLAIM_SIZES[2];
const ASK_MS = 160; // the server is asked once the canvas has stood still this long
const GLIDE_MS = 550;
const COLORS = { free: '#16a34a', taken: '#e11d48', wait: '#64748b' };

let active = null;

export function button(label, className = '', type = 'button') { // an input, so that shortcuts leave its keys alone
  const node = document.createElement('input');
  node.type = type;
  node.className = `report-btn ${className}`.trim();
  node.value = label;
  return node;
}

export function startClaimMode({ stageEl, camera, renderer, solidState, claims, rootId, place, jumpTo, onMove = () => {}, onClaimed, onToast, hold = () => {}, isLifted = () => false }) {
  if (active) return active;
  document.querySelectorAll('.report-dock').forEach((n) => n.remove());
  let r = FIRST_SIZE;
  let seen = null; // the last answer: { key, ok, reason, marks, faces, space, owner }
  let asking = '';
  let timer = 0;
  let raf = 0;
  let flight = null;
  let busy = false;
  let notice = ''; // said instead of the state until the frame moves
  let noticeKey = '';

  const dock = document.createElement('form');
  dock.className = 'report-dock claim-dock ui-adaptive';
  dock.setAttribute('aria-label', 'Claim a Space');
  const state = document.createElement('p');
  state.className = 'report-hint claim-state';
  state.setAttribute('role', 'status');
  const help = document.createElement('p');
  help.className = 'claim-help';
  help.textContent = 'Drag the canvas to move the frame. You get the same place on every face and the 3D room between them. Your name is shown on it.';
  const sizes = document.createElement('div');
  sizes.className = 'claim-sizes';
  sizes.setAttribute('role', 'group');
  sizes.setAttribute('aria-label', 'Size');
  const sizeButtons = CLAIM_SIZES.map((size, i) => {
    const b = button(SIZE_NAMES[i], 'claim-size');
    b.setAttribute('aria-label', `Size ${SIZE_NAMES[i]}`);
    b.addEventListener('click', () => { r = size; syncSizes(); fit(); });
    sizes.append(b);
    return b;
  });
  const next = button('Next Free Spot');
  const cancel = button('Cancel');
  const claim = button('Claim', 'primary', 'submit');
  const buttons = document.createElement('div');
  buttons.className = 'report-buttons';
  buttons.append(next, cancel, claim);
  dock.append(state, help, sizes, buttons);
  document.body.append(dock);
  document.body.classList.add('reporting', 'claiming');

  const syncSizes = () => sizeButtons.forEach((b, i) => { b.classList.toggle('primary', CLAIM_SIZES[i] === r); b.setAttribute('aria-pressed', String(CLAIM_SIZES[i] === r)); });
  const here = () => ({ solid: solidState.solid, x: Math.round(camera.x), y: Math.round(camera.y), r });
  const keyOf = (p) => `${p.solid}|${p.x}|${p.y}|${p.r}`;

  // How far the canvas is zoomed when the whole frame is in sight above this form
  function zoomFor(solid) {
    const { vw, vh } = renderer.size;
    const box = claimBox({ solid, x: 0, y: 0, r }, solidState.faceIndex);
    const top = (document.querySelector('.hud-top')?.getBoundingClientRect().bottom || 60) + 10;
    const halfH = Math.max(60, Math.min(vh / 2 - top, dock.getBoundingClientRect().top - 12 - vh / 2));
    const size = Math.max(Math.abs(box.miny), Math.abs(box.maxy));
    return Math.log2(Math.min((vw / 2 - 20) / Math.max(Math.abs(box.minx), Math.abs(box.maxx)), halfH / size));
  }
  function glide(to) {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    flight = { from: camera.getCoords(), to, start: performance.now(), ms: calm ? 1 : GLIDE_MS };
  }
  const fit = () => glide({ x: Math.round(camera.x), y: Math.round(camera.y), z: zoomFor(solidState.solid) });

  async function ask(url) {
    const res = await fetch(url, { credentials: 'same-origin' }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    return { ok: Boolean(res && res.ok), status: res ? res.status : 0, data };
  }
  const query = (p) => `solid=${p.solid}&x=${p.x}&y=${p.y}&r=${p.r}`;

  // What is known without the server
  function atOnce(p) {
    if (reachesCenter(p)) return { ok: false, reason: 'center', marks: [], faces: [] };
    const other = claims.on(p.solid).find((c) => claimsOverlap(c, p));
    return other ? { ok: false, reason: 'claimed', owner: other.owner, marks: [], faces: [] } : null;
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
      const res = await ask(`/api/canvases/${rootId}/claims/check?${query(p)}`);
      if (active !== mode || asking !== key) return;
      asking = '';
      if (res.ok) seen = { ...res.data, key };
      else if (res.status === 429) timer = setTimeout(() => { asking = ''; }, 500);
      else { seen = { key, ok: false, reason: 'error', error: res.data?.error, marks: [], faces: [] }; }
      renderer.scheduleDraw();
    }, ASK_MS);
  }

  function describe(s, solid) {
    if (!s) return ['wait', 'Checking…'];
    const count = getShape(solid).faces.length;
    if (s.ok && s.unsigned) return ['free', 'Free, but your drawings without a name are inside: people may guess they are yours'];
    if (s.ok) return ['free', count > 1 ? `Free on all ${count} faces and in 3D` : 'This place is free'];
    if (s.reason === 'center') return ['taken', 'The middle of the canvas belongs to everybody'];
    if (s.reason === 'claimed') return ['taken', s.owner ? `${s.owner}'s space is here` : 'This place is claimed already'];
    if (s.reason !== 'drawings') return ['taken', s.error || 'No connection. Please try again.'];
    const faces = s.faces.map((f) => faceNumber(solid, f)).sort((a, b) => a - b);
    const words = [];
    if (faces.length > 0) words.push(count === 1 ? 'on the canvas' : faces.length === count ? 'on all faces' : `on ${faces.length > 1 ? `faces ${faces.slice(0, -1).join(', ')} and ${faces.at(-1)}` : `face ${faces[0]}`}`);
    if (s.space) words.push('in 3D');
    return ['taken', `Drawings are in the way ${words.join(' and ')}`];
  }

  // The frame and what is in its way, painted over the canvas
  function draw(ctx, vw, vh) {
    const p = here();
    const now = seen && seen.key === keyOf(p) ? seen : null;
    const [kind] = describe(now, p.solid);
    const k = camera.zoom;
    const at = (x, y) => [(x - camera.x) * k + vw / 2, (y - camera.y) * k + vh / 2];
    ctx.save();
    const poly = claimPoly(p, solidState.faceIndex).map(([x, y]) => at(x, y));
    // Everything outside the frame steps back a little
    ctx.beginPath();
    ctx.rect(0, 0, vw, vh);
    poly.slice().reverse().forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y));
    ctx.closePath();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.18)';
    ctx.fill('evenodd');
    ctx.beginPath();
    poly.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.closePath();
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = COLORS[kind];
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineJoin = 'round';
    for (const [color, width] of [['#ffffff', 7], [COLORS[kind], 3.5]]) { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(); }

    if (seen && seen.key.startsWith(`${p.solid}|`)) {
      for (const m of seen.marks) {
        let box = m.box;
        if (!box) { // floating in the volume: where it is seen on this face
          const { U, V } = getShape(p.solid).faces[solidState.faceIndex];
          const [dx, dy] = castOffset(p.solid, solidState.faceIndex, m.a);
          const x = dx + U[0] * m.at[0] + U[1] * m.at[1] + U[2] * m.at[2], y = dy + V[0] * m.at[0] + V[1] * m.at[1] + V[2] * m.at[2];
          box = [x - m.r, y - m.r, x + m.r, y + m.r];
        }
        const [x0, y0] = at(box[0], box[1]), [x1, y1] = at(box[2], box[3]);
        if (x1 < 0 || y1 < 0 || x0 > vw || y0 > vh || (x0 < 0 && y0 < 0 && x1 > vw && y1 > vh)) continue;
        const isHere = m.face === solidState.faceIndex;
        const [l, t, rr, b] = [Math.max(x0 - 4, -20), Math.max(y0 - 4, -20), Math.min(x1 + 4, vw + 20), Math.min(y1 + 4, vh + 20)];
        ctx.setLineDash(isHere ? [] : [5, 4]); // dashed: on another face or in the air
        ctx.beginPath();
        ctx.roundRect(l, t, Math.max(6, rr - l), Math.max(6, b - t), 6);
        ctx.fillStyle = `rgba(225, 29, 72, ${isHere ? 0.14 : 0.07})`;
        ctx.fill();
        ctx.lineWidth = isHere ? 2 : 1.4;
        ctx.strokeStyle = COLORS.taken;
        ctx.stroke();
      }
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
    if (isLifted()) { stop(); return; } // the volume was opened, where the frame cannot be seen
    const p = here();
    const key = keyOf(p);
    if (!flight) check();
    const [kind, words] = describe(seen && seen.key === key ? seen : null, p.solid);
    if (noticeKey && noticeKey !== key && !flight) { notice = ''; noticeKey = ''; }
    const text = busy ? 'Looking for a free place…' : notice || words;
    if (text !== lastText) { lastText = text; state.textContent = text; renderer.scheduleDraw(); }
    dock.dataset.kind = busy ? 'wait' : notice ? 'taken' : kind;
    claim.disabled = busy || Boolean(flight) || kind !== 'free';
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
      const step = r * 5;
      const dx = from.x / far, dy = from.y / far;
      start.x = Math.round(from.x + (dx * Math.cos(turn) - dy * Math.sin(turn)) * step);
      start.y = Math.round(from.y + (dx * Math.sin(turn) + dy * Math.cos(turn)) * step);
    }
    const res = await ask(`/api/canvases/${rootId}/claims/free?${query(start)}`);
    busy = false;
    if (active !== mode) return;
    if (res.ok && res.data.place) glide({ x: res.data.place.x, y: res.data.place.y, z: zoomFor(from.solid) });
    else {
      notice = res.ok ? 'No free place near here. Try a smaller size.' : res.data?.error || 'No connection. Please try again.';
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
    claims.setDraft(null);
    dock.remove();
    document.body.classList.remove('reporting', 'claiming');
    hold(false);
    renderer.scheduleDraw();
  }

  next.addEventListener('click', () => findFree(true));
  cancel.addEventListener('click', stop);
  dock.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (claim.disabled) return;
    busy = true;
    const p = here();
    const res = await fetch(`/api/canvases/${rootId}/claims`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    busy = false;
    if (active !== mode) return;
    if (res && res.ok) { stop(); claims.put(data.claim); onClaimed(data.claim); return; }
    if (data?.check) seen = { ...data.check, key: keyOf(p) };
    notice = data?.error || 'No connection. Please try again.';
    noticeKey = keyOf(p);
    if (res && res.status === 401) { stop(); onToast(notice); }
  });

  const mode = { stop };
  active = mode;
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  syncSizes();
  // From a shape that is being turned back to its face first
  Promise.resolve(place ? jumpTo({ ...camera.getCoords(), ...place }) : null).then(() => {
    if (active !== mode) return;
    hold(true);
    claims.setDraft(draw);
    follow(performance.now());
    findFree(false);
    cancel.focus({ preventScroll: true });
  });
  return mode;
}
