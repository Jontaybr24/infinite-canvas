// Everything that floats inside the shape in front: the marks of the 3D brush, the brush
// itself with its tools, the frame around a drawing somebody was sent to, and what a moderator picked.

import { FACE_UNIT, toScreen } from '../shared/space-layout.js';
import { SPACE_UNIT, spaceToPlane, viewBasis } from '../shared/space-math.js';
import { quatToMat } from '../shared/solids.js';
import { createSpaceLayer } from './space-layer.js';
import { marksAt, paintSpaceMark, spaceDepth, spaceStrength, traceMark } from './space-paint.js';

const PER_FACE = FACE_UNIT / SPACE_UNIT; // units of the marks in one face unit
const FAR = 65536; // seen from this far away nothing gets smaller with its distance
const SPOT_MS = 5000;

export function createSpaceAir({ view, renderer, solidState, host, onChange }) {
  const redraw = () => { if (view.isOn) renderer.scheduleDraw(); };
  const layer = createSpaceLayer({ sheetId: () => (view.focus ? solidState.spaceSheetId(view.focus) : null), shape: () => view.focus, onChange: redraw });
  let shown = null; // the shape whose marks are loaded
  let brush = null;
  let on = false;
  let wanted = false;
  let tool = null; // tool of the drag that is going on
  let spot = null;
  let picked = new Set();
  let watch = false; // looked at from inside, so the shape turns to glass
  let filter = null;
  let inside = false; // something floats inside the shape, so its faces let it shine through

  function cameraOf(cx, cy, px, M) {
    const { vw, vh } = renderer.size;
    const back = -FAR;
    return { M, pos: [M[6] * back, M[7] * back, M[8] * back], near: 1, camDist: FAR, fLen: (px / PER_FACE) * FAR, halfW: cx, halfH: cy, vw, vh };
  }
  function getFrame() {
    const name = view.focus;
    const { vw, vh } = renderer.size;
    const [cx, cy] = toScreen(view.camera, vw, vh, ...view.layout.centers[name]);
    const px = view.facePx(name);
    const q = view.turnOf(name);
    const M = quatToMat(q);
    return { name, cx, cy, px, q, M, camera: cameraOf(cx, cy, px, M) };
  }
  const visible = () => (filter ? layer.marks.filter((m) => !((filter.hideFlagged && m.f > 0) || (filter.maxTimeMs != null && m.t != null && m.t > filter.maxTimeMs))) : layer.marks);

  function sync() {
    const next = view.isOn ? view.focus : null;
    if (next === shown) return;
    if (on) setBrush(false);
    shown = next;
    spot = null;
    watch = false;
    inside = false;
    if (next) layer.start(); else layer.stop();
  }

  async function setBrush(next) {
    if (!host) return;
    wanted = next;
    if (next && !brush) {
      const { createSpaceBrush } = await import('./space-brush.js');
      if (!brush) brush = createSpaceBrush({ getFrame, getMarks: visible, host, onChange: () => { redraw(); if (onChange) onChange(); } });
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
    const hit = marksAt(visible(), sx, sy, getFrame().camera, isTouch ? 24 : 16)[0];
    if (hit && typeof hit.mark.id === 'number') host.erase(hit.mark.id);
  }

  // The space view asks for this once per frame.
  function paint({ name, M, cx, cy, px, vw, vh, now, filter: f, scene }) {
    filter = f;
    const cam = cameraOf(cx, cy, px, M);
    const reach = Math.min(vw, vh) * 1.2 * PER_FACE;
    if (!view.flying) layer.loadAround([0, 1, 2].map((k) => (M[k] * (vw / 2 - cx) + M[3 + k] * (vh / 2 - cy)) / px * PER_FACE), reach / px);
    else if (!view.landing) layer.loadAround([0, 0, 0], reach / view.restPx(name)); // ready when the shape arrives
    const busy = (brush && on && brush.tick(now)) | layer.tick(now);
    const list = visible().filter((m) => m.count > 0).map((m) => ({ m, z: spaceDepth(m, cam) }));
    const live = brush && brush.live();
    if (live) list.push({ m: live, z: spaceDepth(live, cam) });
    list.sort((a, b) => b.z - a.z);
    inside = list.length > 0;
    const paintPart = (ctx, isFront) => {
      for (const { m, z } of list) {
        if ((z < FAR) !== isFront) continue;
        const strength = spaceStrength(m, z, cam, (m.width3D * cam.fLen) / z);
        if (strength > 0.01) paintSpaceMark(ctx, m, cam, strength);
        if (picked.has(m.id)) traceMark(ctx, m, cam);
      }
      ctx.globalAlpha = 1;
    };
    if (busy) redraw();
    return {
      behind: list.some(({ z }) => z >= FAR) ? (ctx) => paintPart(ctx, false) : null,
      front: list.some(({ z }) => z < FAR) ? (ctx) => paintPart(ctx, true) : null,
      over(ctx) { // guides may reach past the shape, drawings never do
        if (spot) paintSpot(ctx, M, cx, cy, px, now);
        if (on && brush && host.tool() === 'draw') brush.paintGuide(ctx, { name, M, cx, cy, px }, scene.paintLevel);
      },
    };
  }

  function paintSpot(ctx, M, cx, cy, px, now) {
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
        ctx[i === 0 ? 'moveTo' : 'lineTo'](cx + s[0] * k, cy + s[1] * k);
      });
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  }

  const air = {
    get glass() { return on || watch; },
    get inside() { return inside; },
    paint,
    sync,
    marks: layer, // takes own marks that are still being saved, like the flat renderer does
    setBrush,
    get on() { return on; },
    get painting() { return Boolean(brush && brush.painting); },
    get plane() { return brush ? brush.plane : 'xy'; },
    get depth() { return brush ? brush.depth / FACE_UNIT : 0; },
    setPlane: (p) => brush.setPlane(p),
    resetDepth: () => brush.resetDepth(),
    // Pointer events of the space view while the brush is on
    down(e, sx, sy) {
      tool = host.tool();
      if (tool === 'hand') return false;
      if (tool === 'pick') { host.pick('preview', sx, sy, e.pointerType === 'touch'); return true; }
      if (!host.canDraw()) return false;
      if (tool === 'erase') { eraseAt(sx, sy, e.pointerType === 'touch'); return true; }
      if (view.flying) return true; // the shape is still on its way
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
    marksAtScreen: (sx, sy, isTouch) => (view.focus ? marksAt(visible(), sx, sy, getFrame().camera, isTouch ? 22 : 10).map((h) => h.mark.id) : []),
    setPicked(ids) { picked = new Set(ids); redraw(); },
    lookAt({ solid, view: v, x, y, z, bbox }) {
      view.lookAt(solid || 'flat', v.r, { x, y, z });
      sync();
      watch = true;
      if (bbox) { spot = { view: v, bbox, until: performance.now() + SPOT_MS }; setTimeout(redraw, SPOT_MS + 50); }
      redraw();
    },
    onLiveEvent: (type, sid, p) => layer.onLiveEvent(type, sid, p),
    reload() { layer.reload(); redraw(); },
    destroy() { layer.stop(); },
  };
  return air;
}
