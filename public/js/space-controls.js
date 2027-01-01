// Pointer, wheel and keyboard for the dark space. A drag on a shape turns it, a drag beside it moves the
// view, a click goes into the face.

const CLICK_PX = 6;

export function createSpaceControls({ stageEl, view, renderer, solidState }) {
  const pts = new Map(); // pointer id -> { x, y }
  let drag = null; // { kind: 'turn' | 'pan', name, moved, x0, y0, click }
  let pinch = null;
  let spaceHeld = false;

  const local = (e) => {
    const r = stageEl.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  };
  function shapeUnder(sx, sy) {
    const near = view.shapeNear(sx, sy);
    return near && view.faceAt(near, sx, sy) >= 0 ? near : null;
  }

  function onDown(e) {
    if (!view.isOn || e.target !== stageEl) return;
    e.preventDefault();
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    if (e.isPrimary && e.pointerType === 'touch') for (const id of [...pts.keys()]) onUp({ pointerId: id, type: 'pointercancel' }); // they left without a word
    try { stageEl.setPointerCapture(e.pointerId); } catch { /* already gone */ }
    const { sx, sy } = local(e);
    pts.set(e.pointerId, { x: sx, y: sy });
    view.touch();
    if (view.landing) return;
    if (pts.size === 2) {
      drag = null;
      const [a, b] = [...pts.values()];
      pinch = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.hypot(a.x - b.x, a.y - b.y) };
      return;
    }
    if (pts.size > 2) return;
    const name = shapeUnder(sx, sy);
    const side = e.button !== 0 || spaceHeld;
    drag = { kind: name && !side ? 'turn' : 'pan', name, moved: false, x0: sx, y0: sy, click: e.button === 0 };
    stageEl.style.cursor = 'grabbing';
  }

  function turnBy(name, dx, dy) {
    const d = Math.hypot(dx, dy);
    if (d > 0.01) view.rotate(name, [dy / d, -dx / d, 0], d / Math.max(60, view.facePx(name) * 1.15));
  }

  function onMove(e) {
    if (!view.isOn) return;
    const { sx, sy } = local(e);
    if (!pts.has(e.pointerId)) {
      if (e.target !== stageEl) { view.setHover(null); return; }
      const name = view.flying ? null : view.shapeNear(sx, sy);
      const over = name && (view.faceAt(name, sx, sy) >= 0);
      view.setHover(over ? name : null);
      stageEl.style.cursor = over ? 'pointer' : 'grab';
      return;
    }
    const old = pts.get(e.pointerId);
    pts.set(e.pointerId, { x: sx, y: sy });
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const next = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
      view.pan(next.x - pinch.x, next.y - pinch.y);
      view.zoom(next.gap / Math.max(1, pinch.gap), next.x, next.y, true);
      pinch = next;
      return;
    }
    if (!drag) return;
    if (!drag.moved && Math.hypot(sx - drag.x0, sy - drag.y0) < CLICK_PX) return;
    drag.moved = true;
    const dx = sx - old.x, dy = sy - old.y;
    if (drag.kind === 'pan') view.pan(dx, dy); else turnBy(drag.name, dx, dy);
  }

  function onUp(e) {
    if (!pts.delete(e.pointerId) || !view.isOn) { pinch = null; drag = null; return; }
    if (pinch) {
      if (pts.size < 2) { pinch = null; view.recenter(); }
      return;
    }
    const d = drag;
    drag = null;
    if (!d) return;
    stageEl.style.cursor = 'grab';
    if (d.moved) {
      if (d.kind === 'turn') view.release(d.name); else view.recenter();
      return;
    }
    if (e.type === 'pointercancel' || !d.click) return;
    const { sx, sy } = local(e);
    const name = shapeUnder(sx, sy);
    if (name) view.enter(name);
  }

  function onWheel(e) {
    if (!view.isOn) return;
    e.preventDefault();
    const { sx, sy } = local(e);
    const step = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    if (view.flying) {
      if (step < -30 && !view.landing) view.goBack();
      return;
    }
    view.zoom(Math.exp(-step * (e.ctrlKey ? 0.01 : 0.0018)), sx, sy, e.ctrlKey);
  }

  function onKey(e) {
    if (!view.isOn || e.altKey || (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) return; // undo is the same everywhere: input.js does it
    const { vw, vh } = renderer.size;
    if (e.code === 'Space') { if (e.target.tagName === 'BUTTON') return; spaceHeld = true; }
    else if (e.key === 'Enter') { if (e.target.tagName === 'BUTTON') return; view.enter(solidState.solid); }
    else if (k === 'escape' || k === 'o') view.goBack();
    else if (k === '+' || k === '=') view.zoom(1.35, vw / 2, vh / 2);
    else if (k === '-') view.zoom(1 / 1.35, vw / 2, vh / 2);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation(); // the flat view listens for the same keys
  }
  const onKeyUp = (e) => { if (e.code === 'Space') spaceHeld = false; };
  const onLeave = () => { view.setHover(null); };

  stageEl.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  stageEl.addEventListener('pointerleave', onLeave);
  stageEl.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp);

  return {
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
