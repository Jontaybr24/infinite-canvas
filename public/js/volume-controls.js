// Pointer, wheel and keyboard inside the volume. A drag turns it, two fingers (or the right button) move
// around, the wheel zooms, a click on a wall goes into that canvas. With the 3D brush on, one finger or the
// left button paints, and two fingers turn.
// In Fly a drag looks around, two fingers move the person, and the wheel, a pinch and held keys fly.

import { isTrackpadPan } from './input.js';
import { faceStep } from './solid-state.js';

const CLICK_PX = 6;
const TURN_PX = 260; // so far a drag goes for one radian
const PINCH = 0.8; // how far fingers that move apart to twice the distance fly
const WHEEL = 0.0011; // and one pixel of the wheel; 1 = the way to the middle in Free
// Held in Fly: right, down, ahead
const FLY_KEYS = {
  KeyW: [0, 0, 1], KeyS: [0, 0, -1], KeyA: [-1, 0, 0], KeyD: [1, 0, 0], KeyE: [0, -1, 0], KeyQ: [0, 1, 0],
  ArrowUp: [0, 0, 1], ArrowDown: [0, 0, -1], ArrowLeft: [-1, 0, 0], ArrowRight: [1, 0, 0],
};
const ARROWS = { arrowleft: [0, 1, 0], arrowright: [0, -1, 0], arrowup: [1, 0, 0], arrowdown: [-1, 0, 0] };

export function createVolumeControls({ stageEl, view, renderer, getBrush, onTap, onToggleBrush, onHostKey, onMode, onAllShapes, onOrigin }) {
  const pts = new Map(); // pointer id -> { x, y }
  let drag = null; // { kind: 'turn' | 'pan' | 'paint', moved, x0, y0, axis, speed, at, click }
  let pinch = null;
  let spaceHeld = false;
  const held = new Set(); // keys that fly
  let fast = false;

  const local = (e) => {
    const r = stageEl.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  };
  const brushOn = () => { const b = getBrush(); return b && b.on ? b : null; };
  const strokeGoesOn = () => Boolean(brushOn() && getBrush().painting); // turning or zooming would tear the line
  function steer() {
    const dir = [0, 0, 0];
    if (!strokeGoesOn()) for (const code of held) FLY_KEYS[code].forEach((v, i) => { dir[i] += v; });
    view.steer(dir, fast && !brushOn()); // with the brush on, Shift chooses its axes
  }
  function letGo() { if (held.size === 0) return; held.clear(); steer(); }

  function startPinch() {
    const [a, b] = [...pts.values()];
    pinch = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  }

  function onDown(e) {
    if (!view.isOn || e.target !== stageEl) return;
    e.preventDefault();
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    if (e.isPrimary && e.pointerType === 'touch') for (const id of [...pts.keys()]) onUp({ pointerId: id, type: 'pointercancel' }); // they left without a word
    try { stageEl.setPointerCapture(e.pointerId); } catch { /* already gone */ }
    const { sx, sy } = local(e);
    pts.set(e.pointerId, { x: sx, y: sy });
    if (view.landing) return;
    if (!view.flies) view.hold();
    const brush = brushOn();
    if (pts.size === 2) {
      if (drag && drag.kind === 'paint') getBrush().cancel();
      drag = null;
      startPinch();
      pinch.isNew = true;
      return;
    }
    if (pts.size > 2) return;
    if (brush && e.button === 0 && !spaceHeld && brush.down(e, sx, sy)) { drag = { kind: 'paint' }; if (view.flies) steer(); return; }
    const pan = e.button === 1 || spaceHeld || (e.button === 2 && !brush);
    drag = { kind: pan ? 'pan' : 'turn', moved: false, x0: sx, y0: sy, axis: null, speed: 0, at: performance.now(), click: e.button === 0 };
    stageEl.style.cursor = 'grabbing';
  }

  function turnBy(dx, dy) {
    const d = Math.hypot(dx, dy);
    if (d < 0.01) return null;
    if (view.flies) { view.lookAround(dx, dy); return null; }
    const axis = [dy / d, -dx / d, 0];
    view.rotate(axis, d / TURN_PX);
    return { axis, angle: d / TURN_PX };
  }

  function onMove(e) {
    if (!view.isOn) return;
    const { sx, sy } = local(e);
    const brush = brushOn();
    if (!pts.has(e.pointerId)) {
      if (e.target !== stageEl) { view.setLit(-1); if (brush) brush.leave(); return; }
      if (brush) { view.setLit(-1); brush.hover(e, sx, sy); return; }
      const face = view.flying ? -1 : view.faceAt(sx, sy);
      view.setLit(face);
      stageEl.style.cursor = face >= 0 ? 'pointer' : 'grab';
      return;
    }
    const old = pts.get(e.pointerId);
    pts.set(e.pointerId, { x: sx, y: sy });
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const next = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
      if (brush && !view.flies) turnBy(next.x - pinch.x, next.y - pinch.y); else view.pan(next.x - pinch.x, next.y - pinch.y, next.x, next.y);
      if (view.flies) view.step([0, 0, Math.log2(next.gap / pinch.gap) * PINCH], true); else next.isNew = !view.zoom(next.gap / pinch.gap, next.x, next.y, true, pinch.isNew) && pinch.isNew;
      pinch = next;
      return;
    }
    if (!drag) return;
    if (drag.kind === 'paint') { getBrush().move(e, local); return; }
    if (!drag.moved && Math.hypot(sx - drag.x0, sy - drag.y0) < CLICK_PX) return;
    drag.moved = true;
    view.setLit(-1);
    const dx = sx - old.x, dy = sy - old.y;
    if (drag.kind === 'pan') { view.pan(dx, dy, sx, sy); return; }
    const now = performance.now();
    const did = turnBy(dx, dy);
    if (did) {
      drag.speed = drag.speed * 0.5 + (did.angle / Math.max(4, now - drag.at)) * 0.5;
      drag.axis = did.axis;
      drag.at = now;
    }
  }

  function onUp(e) {
    if (!pts.delete(e.pointerId) || !view.isOn) { pinch = null; drag = null; return; }
    if (pinch) { if (pts.size < 2) pinch = null; else startPinch(); return; } // of three fingers another two may be left
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.kind === 'paint') { const b = getBrush(); if (e.type === 'pointercancel') b.cancel(); else b.up(e, local(e)); if (view.flies) steer(); return; }
    stageEl.style.cursor = 'grab';
    if (d.moved) {
      if (d.kind === 'turn') view.release(d.axis, performance.now() - d.at < 60 ? d.speed : 0);
      return;
    }
    if (e.type === 'pointercancel' || !d.click || view.flying) return;
    const { sx, sy } = local(e);
    if ((onTap && onTap(sx, sy, e)) || brushOn()) return;
    const face = view.faceAt(sx, sy);
    if (face >= 0) view.land(face);
  }

  function onWheel(e) {
    if (!view.isOn) return;
    e.preventDefault();
    const { sx, sy } = local(e);
    const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1;
    const step = e.deltaY * unit;
    const brush = brushOn();
    if (brush && brush.wheel(step)) return;
    if (view.flies && (e.ctrlKey || !isTrackpadPan(e))) { view.step([0, 0, -step * (e.ctrlKey ? 0.008 : WHEEL)]); return; }
    if (isTrackpadPan(e)) { view.pan(-e.deltaX, -e.deltaY, sx, sy); return; }
    view.zoom(Math.exp(-step * (e.ctrlKey ? 0.01 : 0.0018)), sx, sy, e.ctrlKey);
  }

  function step(dir) {
    if (!view.isFree || strokeGoesOn()) return;
    view.show(faceStep(view.focus, view.face, dir));
  }

  const isSwap = (e) => e.key === 'Shift' || e.key === 'Control' || e.key === 'Meta'; // these change the plane of the brush
  function onKey(e) {
    if (isSwap(e) && brushOn()) getBrush().keys(e);
    if (e.altKey || e.metaKey) letGo(); // the system may swallow that a key comes up again
    if (view.flies && e.key === 'Shift') { fast = true; steer(); }
    if (!view.isFree || e.altKey || e.ctrlKey || e.metaKey) return; // undo is the same everywhere: input.js does it
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    const painting = Boolean(brushOn());
    const { vw, vh } = renderer.size;
    if (e.code === 'Space') { if (e.target.tagName === 'BUTTON') return; spaceHeld = true; }
    else if (view.flies && FLY_KEYS[e.code]) { held.add(e.code); fast = e.shiftKey; steer(); }
    else if (view.flies && k === 'f') view.land();
    else if (e.key === 'Enter') { if (e.target.tagName === 'BUTTON') return; view.land(); }
    else if (k === 'escape') { if (painting) onToggleBrush(); else view.goBack(); }
    else if (k === 'o') onAllShapes();
    else if (k === 't') view.land();
    else if (k === 'b' && onToggleBrush) onToggleBrush();
    else if (strokeGoesOn() && (ARROWS[k] || k === '+' || k === '=' || k === '-')) { /* not now */ }
    else if (ARROWS[k]) { view.rotate(ARROWS[k].map((v, i) => (i === 1 ? -v : v)), 0.26); view.release(); }
    else if (!painting && k === '[') step(-1);
    else if (!painting && k === ']') step(1);
    else if (k === '+' || k === '=') view.zoom(1.35, vw / 2, vh / 2);
    else if (k === '-') view.zoom(1 / 1.35, vw / 2, vh / 2);
    else if (k === '0') { if (painting) getBrush().resetDepth(); else if (view.flies) view.comeBack(); else onOrigin(); }
    else if (!(painting && onHostKey && onHostKey(k))) return;
    e.preventDefault();
    e.stopImmediatePropagation(); // the flat view listens for the same keys
    if (onMode) onMode();
  }
  const onKeyUp = (e) => {
    if (e.code === 'Space') spaceHeld = false;
    if (isSwap(e) && brushOn()) getBrush().keys(e);
    if (e.key === 'Shift' && fast) { fast = false; steer(); }
    if (held.delete(e.code)) steer();
  };
  const onLeave = () => { if (!view.isOn) return; view.setLit(-1); getBrush()?.leave(); };

  stageEl.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  stageEl.addEventListener('pointerleave', onLeave);
  stageEl.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', letGo);

  return {
    step,
    destroy() {
      stageEl.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      stageEl.removeEventListener('pointerleave', onLeave);
      stageEl.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', letGo);
    },
  };
}
