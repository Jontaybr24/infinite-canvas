// "Report a Drawing": tap a mark, see its whole drawing framed, choose a reason and send. Loaded on first
// use. While it is on nothing can be drawn; dragging moves the canvas and Escape or Cancel ends it.

import { strokeDistanceToPoint } from './eraser.js';

const REASONS = [
  ['nudity', 'Nudity or Sex'], ['hate', 'Hate'], ['gore', 'Gore'], ['harassment', 'Harassment'], ['other', 'Something Else'],
];
const SIZES = [['mark', 'One Line'], ['part', 'This Drawing'], ['drawing', 'All Around It']];
const NOTE_MAX = 200;
const THANKS_MS = 4500;
const DRIFT_PX = { touch: 14, mouse: 6 };

// The mark a person means with a tap: one that lies under the finger before one beside it, fine art before
// the large strokes below it, and the newest of similar ones.
export function markAt(strokes, wx, wy, zoom, isTouch) {
  const reach = (isTouch ? 24 : 14) / zoom;
  let best = null;
  for (const s of strokes) {
    const b = s._bbox;
    if (!b || wx < b.minx - reach || wx > b.maxx + reach || wy < b.miny - reach || wy > b.maxy + reach) continue;
    const beside = Math.max(0, strokeDistanceToPoint(s, wx, wy) - Math.max(s.width * 0.55, reach * 0.4));
    if (beside > reach * 0.6) continue;
    const size = Math.floor(Math.log2(Math.max(1e-6, s.width)) / 2);
    const better = !best || beside < best.beside
      || (beside === best.beside && (size < best.size || (size === best.size && s.id > best.stroke.id)));
    if (better) best = { stroke: s, beside, size };
  }
  return best && best.stroke;
}

// Every control is an input: the drawing shortcuts leave keys alone while one of those has the focus.
function input(type, className, value = '') {
  const node = document.createElement('input');
  node.type = type;
  node.className = className;
  node.value = value;
  return node;
}
function text(tag, className, words) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = words;
  return node;
}

let active = null;

// hold(on): the page stops (or allows) drawing. jumpTo and getSpace are the page's own.
export function startReportMode({ stageEl, camera, renderer, solidState, getSpace, jumpTo, hold = () => {} }) {
  if (active) return active;
  document.querySelectorAll('.report-dock').forEach((n) => n.remove()); // an old "Thank you"
  let space = null;
  let chosen = null; // { id, bbox, sheetId, inSpace, size, sizes }
  let wanted = 'part'; // the size somebody chose stays for the next tap
  let asked = 0;
  let sending = false;
  const down = new Map();
  let tap = null;

  const dock = document.createElement('form');
  dock.className = 'report-dock ui-adaptive';
  dock.setAttribute('aria-label', 'Report a Drawing');
  const hint = text('p', 'report-hint', 'Tap the drawing you want to report');
  hint.setAttribute('role', 'status');
  const details = document.createElement('div');
  details.className = 'report-details hidden';
  const choices = (name, list) => {
    const set = document.createElement('fieldset');
    set.className = 'report-reasons';
    for (const [value, label] of list) {
      const lbl = document.createElement('label');
      lbl.className = 'report-reason';
      const radio = input('radio', 'report-radio', value);
      radio.name = name;
      lbl.append(radio, text('span', '', label));
      set.append(lbl);
    }
    return set;
  };
  const sizes = choices('size', SIZES);
  sizes.classList.add('report-sizes');
  sizes.setAttribute('aria-label', 'How much of it?');
  const reasons = choices('reason', REASONS);
  reasons.prepend(text('legend', 'report-legend', 'What is wrong with it?'));
  const note = input('text', 'account-inp report-note');
  note.maxLength = NOTE_MAX;
  note.placeholder = 'Say more, if you like';
  note.setAttribute('aria-label', 'Say more, if you like (up to 200 characters)');
  note.autocomplete = 'off';
  details.append(sizes, reasons, note);
  const buttons = document.createElement('div');
  buttons.className = 'report-buttons';
  const cancel = input('button', 'report-btn', 'Cancel');
  const send = input('submit', 'report-btn primary hidden', 'Send');
  buttons.append(cancel, send);
  dock.append(hint, details, buttons);

  const frame = document.createElement('div');
  frame.className = 'report-frame hidden';
  document.body.append(frame, dock);
  document.body.classList.add('reporting');

  const say = (words) => { hint.textContent = words; };
  const reasonOf = () => reasons.querySelector(':checked')?.value || '';
  const syncSend = () => { send.disabled = sending || !chosen || !reasonOf(); };
  const lifted = () => Boolean(space && space.isLifted);

  function forget() {
    chosen = null;
    asked++;
    details.classList.add('hidden');
    send.classList.add('hidden');
    if (space) space.setPicked([]);
    syncSend();
  }

  // If the frame does not fit between the header and this form, move the canvas so that it does.
  function bringIntoView(b) {
    const { vw, vh } = renderer.size;
    const top = (document.querySelector('.hud-top')?.getBoundingClientRect().bottom || 60) + 24;
    const bottom = Math.max(top + 80, dock.getBoundingClientRect().top - 24);
    const p0 = camera.worldToScreen(b.minx, b.miny, vw, vh);
    const p1 = camera.worldToScreen(b.maxx, b.maxy, vw, vh);
    if (p0.x > 16 && p1.x < vw - 16 && p0.y > top && p1.y < bottom) return;
    const zoom = Math.min(camera.zoom, (vw * 0.8) / Math.max(1e-4, b.maxx - b.minx), ((bottom - top) * 0.9) / Math.max(1e-4, b.maxy - b.miny));
    jumpTo({
      x: (b.minx + b.maxx) / 2, y: (b.miny + b.maxy) / 2 + (vh / 2 - (top + bottom) / 2) / zoom, z: Math.log2(zoom),
      solid: solidState.solid, face: solidState.faceIndex,
    });
  }

  function setSize(size) {
    const frameOf = chosen.sizes.find((s) => s.size === size);
    chosen.size = size;
    if (frameOf.bbox) chosen.bbox = frameOf.bbox;
    if (chosen.inSpace) space.lookAt(frameOf); else if (chosen.bbox) bringIntoView(chosen.bbox);
  }

  async function choose(id, markBox) {
    forget();
    const mine = asked;
    say('One moment…');
    let res = null;
    let data = null;
    try {
      res = await fetch(`/api/strokes/${id}/outline`, { credentials: 'same-origin' });
      data = await res.json();
    } catch { /* offline */ }
    if (mine !== asked || active !== mode) return;
    if (!res || !res.ok) {
      say(res && res.status === 404 ? 'That mark is gone. Tap another one.' : (res && data && data.error) || 'No connection. Tap it again.');
      return;
    }
    const inSpace = lifted();
    // A drawing in the air seen on a flat face has no frame of its own there: frame the tapped mark
    const flatAir = Boolean(data.view) && !inSpace;
    chosen = { id, inSpace, bbox: markBox, sheetId: solidState.activeSheetId(), sizes: flatAir ? [{ size: 'drawing' }] : data.sizes };
    const has = SIZES.map(([size]) => size).filter((size) => chosen.sizes.some((s) => s.size === size));
    const size = has.findLast((s) => SIZES.findIndex(([v]) => v === s) <= SIZES.findIndex(([v]) => v === wanted)) || has[0];
    sizes.classList.toggle('hidden', has.length < 2);
    for (const radio of sizes.querySelectorAll('input')) {
      radio.parentElement.classList.toggle('hidden', !has.includes(radio.value));
      radio.checked = radio.value === size;
    }
    say('Is this the drawing? If not, tap another one.');
    details.classList.remove('hidden');
    send.classList.remove('hidden');
    syncSend();
    if (inSpace) space.setPicked([id]);
    setSize(size);
    (reasons.querySelector(':checked') || reasons.querySelector('input')).focus({ preventScroll: true });
  }

  const tapInSpace = (sx, sy, e) => {
    const [id] = space.marksAtScreen(sx, sy, e.pointerType === 'touch');
    if (id == null) return false; // a tap beside every mark opens the face, as always
    choose(id, null);
    return true;
  };

  function onDown(e) {
    if (e.target !== stageEl) return;
    hold(true); // even if a shortcut or a button has changed the tool meanwhile
    down.set(e.pointerId, true);
    const mouse = e.pointerType === 'mouse';
    tap = down.size === 1 && (!mouse || e.button === 0) && !lifted()
      ? { id: e.pointerId, x: e.clientX, y: e.clientY, touch: !mouse } : null;
  }
  function onUp(e) {
    const known = down.delete(e.pointerId);
    const t = tap;
    if (t && t.id === e.pointerId) tap = null;
    if (known) setTimeout(() => { if (active === mode && !dock.contains(document.activeElement)) cancel.focus({ preventScroll: true }); });
    if (e.type === 'pointercancel' || !t || t.id !== e.pointerId || lifted()) return;
    if (Math.hypot(e.clientX - t.x, e.clientY - t.y) > (t.touch ? DRIFT_PX.touch : DRIFT_PX.mouse)) return;
    const r = stageEl.getBoundingClientRect();
    const { vw, vh } = renderer.size;
    const w = camera.screenToWorld(t.x - r.left, t.y - r.top, vw, vh);
    const until = renderer.getMaxTime();
    const seen = renderer.getLoadedStrokes().filter((s) => !(s.f && renderer.isNsfwFilterEnabled()) && !(until != null && s.t > until));
    const mark = markAt(seen, w.x, w.y, camera.zoom, t.touch);
    if (mark) choose(mark.id, mark._bbox);
    else if (!chosen) say('Nothing there. Tap right on the drawing.');
  }
  // A click on the canvas means something else on some pages
  const onClick = (e) => { if (e.target === stageEl) { e.preventDefault(); e.stopImmediatePropagation(); } };
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      stop();
    } else if (!dock.contains(e.target) && !lifted() && !['+', '=', '-', '0'].includes(e.key)) {
      e.stopImmediatePropagation(); // no tool may start by a shortcut
    }
  }

  let raf = 0;
  function follow() {
    raf = requestAnimationFrame(follow);
    const { vw, vh } = renderer.size;
    const on = Boolean(chosen && chosen.bbox && !chosen.inSpace && !lifted() && chosen.sheetId === solidState.activeSheetId());
    frame.classList.toggle('hidden', !on);
    if (on) {
      const p0 = camera.worldToScreen(chosen.bbox.minx, chosen.bbox.miny, vw, vh);
      const p1 = camera.worldToScreen(chosen.bbox.maxx, chosen.bbox.maxy, vw, vh);
      frame.style.transform = `translate(${p0.x - 12}px, ${p0.y - 12}px)`;
      frame.style.width = `${p1.x - p0.x + 24}px`;
      frame.style.height = `${p1.y - p0.y + 24}px`;
    }
    dock.classList.toggle('on-dark', lifted() || renderer.sampleLuminance(vw * 0.5, vh - 40) < 0.45);
  }

  function stop(keepDock = false) {
    if (active !== mode) return;
    active = null;
    cancelAnimationFrame(raf);
    window.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('pointercancel', onUp, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKey, true);
    if (space) { space.setTapHandler(null); space.setPicked([]); }
    frame.remove();
    if (!keepDock) dock.remove();
    document.body.classList.remove('reporting');
    hold(false);
  }

  dock.addEventListener('change', syncSend);
  sizes.addEventListener('change', (e) => { wanted = e.target.value; setSize(wanted); });
  cancel.addEventListener('click', () => stop());
  dock.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (send.disabled) return;
    const mine = asked;
    sending = true;
    syncSend();
    let res = null;
    let data = null;
    try {
      res = await fetch('/api/reports', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ strokeId: chosen.id, size: chosen.size, reason: reasonOf(), note: note.value.trim() }),
      });
      data = await res.json();
    } catch { /* offline */ }
    sending = false;
    syncSend();
    if (active !== mode) return;
    if (res && res.ok) {
      stop(true);
      details.remove();
      buttons.remove();
      dock.classList.add('done');
      say('Thank you. A moderator will take a look.');
      setTimeout(() => dock.remove(), THANKS_MS);
    } else if (mine === asked) {
      if (res && res.status === 404) { forget(); say('That drawing is gone. Tap another one.'); } else say((data && data.error) || 'No connection. Please try again.');
    }
  });

  const mode = { stop: () => stop() };
  active = mode;
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKey, true);
  hold(true);
  syncSend();
  follow();
  cancel.focus({ preventScroll: true });
  getSpace().then((ctrl) => {
    if (active !== mode) return;
    space = ctrl;
    space.setTapHandler(tapInSpace);
  }, () => {});
  return mode;
}
