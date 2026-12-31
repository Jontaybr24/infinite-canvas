// Everything that floats inside the volume: the marks of the 3D brush, the brush
// itself with its tools, the frame around a drawing somebody was sent to, and what a moderator picked.

import { FACE_UNIT } from '../shared/space-layout.js';
import { SPACE_UNIT, spaceToPlane, viewBasis } from '../shared/space-math.js';
import { createSpaceLayer, insideOf } from './space-layer.js';
import { paintLevel } from './volume-scene.js';
import { marksAt, paintSpaceMark, spaceDepth, spaceStrength, traceMark } from './space-paint.js';

const PER_FACE = FACE_UNIT / SPACE_UNIT; // units of the marks in one face unit
const FAR = 65536; // seen from this far away nothing gets smaller with its distance
const SPOT_MS = 5000;

export function createSpaceAir({ view, renderer, solidState, host, onChange }) {
  const redraw = () => { if (view.isOn) renderer.scheduleDraw(); };
  const layer = createSpaceLayer({ sheetId: () => (shown ? solidState.spaceSheetId(shown) : null), onChange: redraw });
  let shown = null; // the shape whose marks are loaded
  let brush = null;
  let on = false;
  let wanted = false;
  let tool = null; // tool of the drag that is going on
  let spot = null;
  let picked = new Set();
  let filter = null;

  // Looking straight on: seen from very far away nothing gets smaller with its distance.
  function getFrame() {
    const f = view.frame();
    const { vw, vh } = renderer.size;
    const pos = f.mid.map((v, k) => v / SPACE_UNIT - f.M[6 + k] * FAR);
    return { ...f, camera: { M: f.M, pos, near: 1, camDist: FAR, fLen: (f.px / PER_FACE) * FAR, halfW: f.cx, halfH: f.cy, vw, vh } };
  }
  // What can be seen, cut off at the walls
  function marksIn(f) {
    const mid = f.mid.map((v) => v / SPACE_UNIT);
    const unit = (f.wall / f.px) * PER_FACE;
    return visible().map((m) => insideOf(m, f.name, mid, unit)).filter((m) => m && m.count > 0);
  }
  const visible = () => (filter ? layer.marks.filter((m) => !((filter.hideFlagged && m.f > 0) || (filter.maxTimeMs != null && m.t != null && m.t > filter.maxTimeMs))) : layer.marks);

  function sync() {
    if (on && !view.isFree) setBrush(false);
    if (!view.isOn && shown) spot = null;
    // On the flat canvas the marks stay for a while: turning starts at once then
    show(view.isOn ? view.focus : shown === solidState.solid ? shown : null);
  }

  function show(next) {
    if (next === shown) return;
    shown = next;
    spot = null;
    if (next) layer.start(); else layer.stop();
  }

  async function setBrush(next) {
    if (!host) return;
    wanted = next;
    if (next && !brush) {
      const { createSpaceBrush } = await import('./space-brush.js');
      if (!brush) brush = createSpaceBrush({ getFrame, getMarks: () => marksIn(getFrame()), host, onChange: () => { redraw(); if (onChange) onChange(); } });
    }
    if (wanted !== next || on === next || (next && (!view.focus || view.landing))) return;
    if (!next && brush.painting) brush.finish();
    on = next;
    if (!on) { host.hover(null); brush.leave(); }
    host.onMode(on);
    if (onChange) onChange();
    view.touch();
  }

  function eraseAt(sx, sy, isTouch) {
    const at = getFrame();
    const hit = marksAt(marksIn(at), sx, sy, at.camera, isTouch ? 24 : 16)[0];
    if (hit && typeof hit.mark.id === 'number') host.erase(hit.mark.id);
  }

  function loadAround(mid, px) {
    const { vw, vh } = renderer.size;
    layer.loadAround(mid.map((v) => v / SPACE_UNIT), ((Math.hypot(vw, vh) * 1.1) / px) * PER_FACE);
  }

  // The volume asks for this once per frame.
  function paint({ now, filter: f, ...at }) {
    filter = f;
    const frame = getFrame();
    const cam = frame.camera;
    if (!view.flying || !layer.ready) loadAround(at.mid, at.px);
    const busy = (brush && on && brush.tick(now)) | layer.tick(now);
    const list = marksIn(frame).map((m) => ({ m, z: spaceDepth(m, cam) }));
    const live = brush && brush.live();
    if (live) list.push({ m: live, z: spaceDepth(live, cam) });
    list.sort((a, b) => b.z - a.z);
    const paintPart = (ctx, isFront) => {
      for (const { m, z } of list) {
        if ((z < FAR) !== isFront) continue;
        const strength = spaceStrength(m, z, cam, (m.width3D * cam.fLen) / z);
        if (strength > 0.01) paintSpaceMark(ctx, m, cam, strength, view.dark);
        if (picked.has(m.id)) traceMark(ctx, m, cam);
      }
      ctx.globalAlpha = 1;
    };
    if (busy) redraw();
    return {
      behind: (ctx) => paintPart(ctx, false),
      front: (ctx) => paintPart(ctx, true),
      over(ctx) {
        if (spot) paintSpot(ctx, frame, now);
        if (on && brush && host.tool() === 'draw') brush.paintGuide(ctx, frame, paintLevel);
      },
    };
  }

  function paintSpot(ctx, { M, cx, cy, px, at }, now) {
    if (now > spot.until) { spot = null; return; }
    const { bbox: b, view: v } = spot;
    const B = viewBasis(v);
    const k = px / FACE_UNIT;
    const pad = 14 / k;
    ctx.save();
    ctx.setLineDash([8, 6]);
    for (const [color, width] of [['rgba(255, 255, 255, 0.9)', 5], ['#0284c7', 2]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      [[b.minx - pad, b.miny - pad], [b.maxx + pad, b.miny - pad], [b.maxx + pad, b.maxy + pad], [b.minx - pad, b.maxy + pad]].forEach(([x, y], i) => {
        const p = [0, 1, 2].map((j) => B[j] * x + B[3 + j] * y + B[6 + j] * v.d);
        const s = spaceToPlane(M, p);
        ctx[i === 0 ? 'moveTo' : 'lineTo'](cx + (s[0] - at.x) * k, cy + (s[1] - at.y) * k);
      });
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  }

  const air = {
    get ready() { return layer.ready; },
    warm(mid, zoom) { show(solidState.solid); loadAround(mid, zoom * FACE_UNIT); },
    paint,
    sync,
    marks: layer, // takes own marks that are still being saved, like the flat renderer does
    setBrush,
    get on() { return on; },
    get painting() { return Boolean(brush && brush.painting); },
    get plane() { return brush ? brush.plane : 'xy'; },
    get depth() { return brush ? brush.depth : 0; }, // 0 = in the middle, 1 = as deep as a wall is away from it
    setPlane: (p) => brush.setPlane(p),
    resetDepth: () => brush.resetDepth(),
    // Pointer events of the space view while the brush is on
    down(e, sx, sy) {
      tool = host.tool();
      if (tool === 'hand') return false;
      if (tool === 'pick') { host.pick('preview', sx, sy, e.pointerType === 'touch'); return true; }
      if (!host.canDraw()) return false;
      if (tool === 'erase') { eraseAt(sx, sy, e.pointerType === 'touch'); return true; }
      if (view.flying) return true; // still on its way
      view.hold();
      return brush.begin(e, sx, sy);
    },
    move(e, toLocal) {
      const { sx, sy } = toLocal(e);
      if (tool === 'erase') eraseAt(sx, sy, e.pointerType === 'touch');
      else if (tool === 'pick') host.pick('preview', sx, sy, e.pointerType === 'touch');
      else { brush.move(e, toLocal); if (e.pointerType !== 'touch' && brush.tip) host.hover(brush.tip.sx, brush.tip.sy); }
    },
    up(e, { sx, sy }) {
      if (tool === 'pick') host.pick('commit', sx, sy);
      else if (tool === 'draw') { brush.finish(); if (e.pointerType === 'touch') brush.leave(); }
    },
    cancel() { if (tool === 'pick') host.pick('cancel'); else brush.cancel(); },
    hover(e, sx, sy) {
      const now = host.tool();
      if (now === 'pick') host.pick('preview', sx, sy, false);
      if (now !== 'draw') { brush.leave(); host.hover(null); return; }
      brush.hover(e, sx, sy);
      host.hover(brush.tip.sx, brush.tip.sy);
    },
    leave() { if (on) { brush.leave(); host.hover(null); } },
    wheel(step) { if (!brush.painting) return false; brush.scroll(-step * 0.5); return true; },
    marksAtScreen(sx, sy, isTouch) {
      if (!view.isOn) return [];
      const at = getFrame();
      return marksAt(marksIn(at), sx, sy, at.camera, isTouch ? 22 : 10).map((h) => h.mark.id);
    },
    setPicked(ids) { picked = new Set(ids); redraw(); },
    lookAt({ solid, view: v, x, y, z, bbox }) {
      view.lookAt(solid || 'flat', v.r, { x, y, z, d: v.d });
      sync();
      if (bbox) { spot = { view: v, bbox, until: performance.now() + SPOT_MS }; setTimeout(redraw, SPOT_MS + 50); }
      redraw();
    },
    onLiveEvent: (type, sid, p) => layer.onLiveEvent(type, sid, p),
    reload() { layer.reload(); redraw(); },
    destroy() { layer.stop(); },
  };
  return air;
}
