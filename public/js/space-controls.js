// Pointer, wheel and keyboard for the dark space. A drag on a shape turns it, a drag beside it moves the
// view, a click goes in. With the 3D brush on, one finger or the left button paints instead.

const CLICK_PX = 6;
const SPIN_FROM = 0.35; // part of the shape that has to be under the finger to turn it while in front

export function createSpaceControls({ stageEl, view, renderer, solidState, getBrush, onTap, onToggleBrush, onUndo, onHostKey, onMode }) {
  const pts = new Map(); // pointer id -> { x, y }
  let drag = null; // { kind: 'turn' | 'pan' | 'paint', name, moved, x, y, axis, speed, at }
  let pinch = null;
  let spaceHeld = false;

  const local = (e) => {
    const r = stageEl.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  };
  // The shape a pointer means: the one under it, or in front of all others the one in focus.
  function shapeUnder(sx, sy) {
    const near = view.shapeNear(sx, sy);
    if (near && view.faceAt(near, sx, sy) >= 0) return near;
    if (!near) return view.focus && view.facePx(view.focus) * 2 > Math.min(renderer.size.vw, renderer.size.vh) * SPIN_FROM ? view.focus : null;
    return view.focus && near !== view.focus ? null : near;
  }

  function onDown(e) {
    if (!view.isOn || e.target !== stageEl) return;
    e.preventDefault();
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    try { stageEl.setPointerCapture(e.pointerId); } catch { /* already gone */ }
    const { sx, sy } = local(e);
    pts.set(e.pointerId, { x: sx, y: sy });
    view.touch();
    if (view.landing) return;
    const brush = getBrush();
    if (pts.size === 2) {
      if (drag && drag.kind === 'paint' && brush) brush.cancel();
      drag = null;
      const [a, b] = [...pts.values()];
      pinch = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.hypot(a.x - b.x, a.y - b.y) };
      return;
    }
    if (pts.size > 2) return;
    if (brush && brush.on && e.button === 0 && !spaceHeld && brush.down(e, sx, sy)) {
      drag = { kind: 'paint' };
      return;
    }
    const name = shapeUnder(sx, sy);
    const side = e.button === 1 || (e.button === 2 && !(brush && brush.on)) || spaceHeld;
    drag = {
      kind: name && !side ? 'turn' : 'pan', name, moved: false, x: sx, y: sy, x0: sx, y0: sy,
      axis: null, speed: 0, at: performance.now(), click: e.button === 0,
    };
    stageEl.style.cursor = 'grabbing';
  }

  function turnBy(name, dx, dy) {
    const d = Math.hypot(dx, dy);
    if (d < 0.01) return null;
    const axis = [dy / d, -dx / d, 0];
    const angle = d / Math.max(60, view.facePx(name) * 1.15);
    view.rotate(name, axis, angle);
    return { axis, angle };
  }

  function onMove(e) {
    if (!view.isOn) return;
    const { sx, sy } = local(e);
    const brush = getBrush();
    if (!pts.has(e.pointerId)) {
      if (e.target !== stageEl) { view.setHover(null); if (brush && brush.on) brush.leave(); return; }
      if (brush && brush.on) { brush.hover(e, sx, sy); return; }
      const name = view.flying ? null : view.shapeNear(sx, sy);
      const over = name && (view.faceAt(name, sx, sy) >= 0);
      view.setHover(over && name !== view.focus ? name : null);
      stageEl.style.cursor = over ? 'pointer' : 'grab';
      return;
    }
    const old = pts.get(e.pointerId);
    pts.set(e.pointerId, { x: sx, y: sy });
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const next = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
      if (view.focus) turnBy(view.focus, next.x - pinch.x, next.y - pinch.y);
      else view.pan(next.x - pinch.x, next.y - pinch.y);
      view.zoom(next.gap / Math.max(1, pinch.gap), next.x, next.y, true);
      pinch = next;
      return;
    }
    if (!drag) return;
    if (drag.kind === 'paint') { brush.move(e, local); return; }
    if (!drag.moved && Math.hypot(sx - drag.x0, sy - drag.y0) < CLICK_PX) return;
    drag.moved = true;
    const dx = sx - old.x, dy = sy - old.y;
    if (drag.kind === 'pan') { view.pan(dx, dy); return; }
    const now = performance.now();
    const did = turnBy(drag.name, dx, dy);
    if (did) {
      const speed = did.angle / Math.max(4, now - drag.at);
      drag.speed = drag.speed * 0.5 + speed * 0.5;
      drag.axis = did.axis;
      drag.at = now;
    }
  }

  function onUp(e) {
    if (!pts.delete(e.pointerId) || !view.isOn) { pinch = null; drag = null; return; }
    if (pinch) {
      if (pts.size < 2) { pinch = null; if (view.focus) view.release(view.focus); else view.recenter(); }
      return;
    }
    const d = drag;
    drag = null;
    if (!d) return;
    const brush = getBrush();
    if (d.kind === 'paint') { if (brush) { if (e.type === 'pointercancel') brush.cancel(); else brush.up(e, local(e)); } return; }
    stageEl.style.cursor = 'grab';
    if (d.moved) {
      if (d.kind === 'turn') view.release(d.name, d.axis, performance.now() - d.at < 60 ? d.speed : 0);
      else view.recenter();
      return;
    }
    if (e.type === 'pointercancel' || !d.click) return;
    const { sx, sy } = local(e);
    if (onTap && onTap(sx, sy, e)) return;
    if (brush && brush.on) return;
    const name = view.shapeNear(sx, sy);
    const face = name ? view.faceAt(name, sx, sy) : -1;
    if (!name || (view.focus && face < 0)) return;
    if (!view.focus) view.enter(name);
    else if (name === view.focus) view.enter(name, face);
    else view.focusOn(name);
  }

  function onWheel(e) {
    if (!view.isOn) return;
    e.preventDefault();
    const { sx, sy } = local(e);
    const step = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    if (view.flying) {
      if (step < -30 && !view.landing && !view.focus) view.goBack();
      return;
    }
    const brush = getBrush();
    if (brush && brush.on && brush.wheel(step)) return;
    view.zoom(Math.exp(-step * (e.ctrlKey ? 0.01 : 0.0018)), sx, sy, e.ctrlKey);
  }

  const ARROWS = { arrowleft: [0, 1], arrowright: [0, -1], arrowup: [1, 0], arrowdown: [-1, 0] };
  function arrow(k) {
    const name = view.focus;
    if (!name || view.flying) return;
    const [x, y] = ARROWS[k];
    const axis = [x, -y, 0]; // the pressed direction comes to the front
    if (!view.locked || name === 'flat') { view.rotate(name, axis, 0.26); view.release(name); return; }
    const from = view.faceOf(name);
    for (let i = 0; i < 40 && view.faceOf(name) === from; i++) view.rotate(name, axis, 0.08);
    view.snapTo(name, view.faceOf(name));
  }

  function step(dir) {
    if (!view.focus || view.landing) return;
    const n = view.faceCount(view.focus);
    view.snapTo(view.focus, (view.faceOf(view.focus) + dir + n) % n);
  }

  function onKey(e) {
    if (!view.isOn || e.altKey || (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (k === 'z' && !e.shiftKey && onUndo) { e.preventDefault(); onUndo(); }
      return;
    }
    const brush = getBrush();
    const painting = Boolean(brush && brush.on);
    const { vw, vh } = renderer.size;
    if (e.code === 'Space') { if (e.target.tagName === 'BUTTON') return; spaceHeld = true; }
    else if (e.key === 'Enter') { if (e.target.tagName === 'BUTTON') return; view.enter(view.focus || solidState.solid); }
    else if (k === 'escape') { if (painting) onToggleBrush(); else view.goBack(); }
    else if (k === 'o') view.showAll();
    else if (k === 't') { if (view.focus) view.goBack(); else view.focusOn(solidState.solid); }
    else if (k === 'l') view.setLocked(!view.locked);
    else if (k === 'b' && onToggleBrush) onToggleBrush();
    else if (ARROWS[k]) arrow(k);
    else if (!painting && k === '[') step(-1);
    else if (!painting && k === ']') step(1);
    else if (k === '+' || k === '=') view.zoom(1.35, vw / 2, vh / 2);
    else if (k === '-') view.zoom(1 / 1.35, vw / 2, vh / 2);
    else if (painting && k === '0') brush.resetDepth();
    else if (!(painting && onHostKey && onHostKey(k))) return;
    e.preventDefault();
    e.stopImmediatePropagation(); // the flat view listens for the same keys
    if (onMode) onMode();
  }
  const onKeyUp = (e) => { if (e.code === 'Space') spaceHeld = false; };
  const onLeave = () => { view.setHover(null); getBrush()?.leave(); };

  stageEl.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  stageEl.addEventListener('pointerleave', onLeave);
  stageEl.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp);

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
    },
  };
}
