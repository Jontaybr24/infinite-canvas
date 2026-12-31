// The dark space around the canvases. Zoomed out, every shape floats here; one shape can be brought to
// the front and turned freely; going into a face lands on its canvas. This file holds the state and the
// flights between those three, and the turn from one face straight to another; space-scene.js paints, space-controls.js listens to pointer and keyboard.

import { faceInradiusPx, quatAxisAngle, quatMul, quatNorm, quatSlerp, quatToMat } from '../shared/solids.js';
import {
  FACE_UNIT, SHAPES, facing, faceCamera, focusCamera, frontFace, getShape, glideCamera, landingCamera, layoutSpace, shapeScale, tilted, zoomCameraAt,
} from '../shared/space-layout.js';
import { Z_MIN } from './camera.js';
import { createDiveLayer } from './dive-layer.js';
import { createSpaceScene, takeCover } from './space-scene.js';

const FLY_MS = 760;
const PAINT_MS = 4; // of each frame, for pictures of faces that are not ready yet
const ENTER_MS = 900;
const TURN_MS = 640;
const SNAP_MS = 380;
const FADE_MS = 280;
const IDLE_MS = 30_000;
const BOB_FRAME_MS = 34;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function createSpaceView({ stageEl, camera, renderer, solidState, textures, onChange, onLeave, onLand, onTurn = null }) {
  const dives = createDiveLayer({ solidState, onChange: () => renderer.scheduleDraw() });
  const filter = { hideFlagged: renderer.isNsfwFilterEnabled(), maxTimeMs: renderer.getMaxTime() };
  const scene = createSpaceScene({ textures, dives, solidState, getFilter: () => filter });

  let on = false;
  let focus = null; // the shape in front, or null with all shapes in sight
  let layout = null;
  let cam = null;
  let flight = null; // { a, b, qa, qb, name, start, ms, landing, dip, turning, next }
  let settle = null; // { name, qa, qb, start }
  let inertia = null; // { name, axis, speed, at }
  let zoomGoal = null; // { s, sx, sy }
  let home = null; // where the person came from: { name, face, view }
  let cover = null; // last look at that canvas
  let glass = 0;
  let dim = 0;
  let hovered = null;
  let seenAt = 0; // last touch or key
  let bobTimer = 0;
  let paintAt = 0;
  let after = null; // the face to turn to after landing
  let extra = null; // 3D brush: { paint({cx, cy, px, M, ...}) -> { behind, front }, glass }
  let fading = null;
  const turn = new Map(SHAPES.map((n) => [n, n === 'flat' ? facing(n, 0) : tilted(n, 0)]));
  const aim = new Map(SHAPES.map((n) => [n, 0])); // the face each shape shows to the person
  const glow = new Map(SHAPES.map((n) => [n, 0]));

  const size = () => renderer.size;
  const insets = () => {
    const css = getComputedStyle(document.documentElement);
    const px = (v) => parseFloat(css.getPropertyValue(v)) || 0;
    return { top: px('--hud-top-h') || 64, bottom: Math.max(76, px('--space-bar-h'), px('--hud-bottom-h')) };
  };
  let bars = null; // the room the bars took when the shapes were laid out
  const relayout = () => { const { vw, vh } = size(); bars = insets(); layout = layoutSpace(vw, vh, bars); };
  const focusCam = (name) => { const { vw, vh } = size(); return focusCamera(layout, name, vw, vh, bars); };
  const restCam = () => (focus ? focusCam(focus) : layout.home);
  const fullPx = () => { const { vw, vh } = size(); return faceInradiusPx(vw, vh); };
  // 0..1: how far the other shapes have sunk into the dark. Close to one shape nothing else is in sight.
  const veil = () => dim * (0.72 + 0.28 * clamp((cam.s / restCam().s - 0.68) / 0.22, 0, 1));
  const facePx = (name) => shapeScale(name) * cam.s;
  const redraw = () => renderer.scheduleDraw();
  const touch = () => { seenAt = performance.now(); redraw(); };
  const aimFrom = (name) => aim.set(name, frontFace(name, quatToMat(turn.get(name))));

  function fly(to, { name = null, q = null, ms = FLY_MS, landing = false, dip = 0, turning = false } = {}) {
    settle = null;
    inertia = null;
    zoomGoal = null;
    flight = { a: { ...cam }, b: to, name, qa: name && turn.get(name), qb: q, start: performance.now(), ms: calm() ? 1 : ms, landing, dip, turning, next: null };
    touch();
  }

  // Out of the canvas: it becomes the face of a shape that shrinks away.
  function leave(target) {
    if (on) return;
    if (onLeave) onLeave();
    dropFade();
    const { vw, vh } = size();
    const name = solidState.solid;
    const face = solidState.faceIndex;
    relayout();
    solidState.saveCamera(camera);
    home = { name, face, view: camera.getCoords() };
    cover = takeCover(stageEl, { name, face, unitPx: fullPx(), vw, vh });
    cam = faceCamera(layout, name, fullPx());
    turn.set(name, facing(name, face));
    aim.set(name, face);
    on = true;
    focus = target;
    dim = target ? 1 : 0;
    glass = 0;
    seenAt = performance.now();
    textures.cancelScheduledFree();
    renderer.setLiftedRenderer(draw);
    dives.want(name);
    fly(restCam(), { name, q: name === 'flat' ? null : tilted(name, face) });
    onChange();
  }

  function showAll() {
    if (!on) { leave(null); return; }
    const old = focus;
    focus = null;
    fly(layout.home, old && old !== 'flat' ? { name: old, q: tilted(old, aim.get(old)) } : old ? { name: old, q: facing(old, 0) } : {});
    onChange();
  }

  function focusOn(name) {
    if (!on) { leave(name); return; }
    focus = name;
    dives.want(name);
    fly(focusCam(name));
    onChange();
  }

  // Into a face: its canvas is chosen first, so that its tiles load while the camera is on its way.
  // Another face of the same shape opens at the same X, Y and Z.
  function enter(name, face = aim.get(name), turning = false) {
    if (!on || (flight && flight.landing)) return;
    const keep = home && home.name === name && (turning || home.view.z > Z_MIN + 0.5);
    const back = keep && home.face === face;
    if (!back && !turning) cover = null;
    home = { name, face, view: keep ? home.view : { x: 0, y: 0, z: 0 } };
    const { x, y, z } = home.view;
    solidState.setSolid(name, null, face);
    camera.setView(x, y, z);
    solidState.saveCamera(camera);
    renderer.setCanvasId(solidState.activeSheetId());
    renderer.prefetchView(x, y, z);
    aim.set(name, face);
    focus = name;
    hovered = null;
    const goal = back && cover ? faceCamera(layout, name, cover.unitPx) : landingCamera(layout, name, home.view);
    // A turn from face to face steps back far enough to show the shape turning.
    fly(goal, { name, q: facing(name, face), ms: turning ? TURN_MS : ENTER_MS, landing: true, dip: turning ? focusCam(name).s * 1.1 : 0, turning });
    onChange();
  }

  // From the canvas on screen straight to another face of the shape. A face picked on the way comes next.
  function turnTo(face) {
    if (flight && flight.turning) { flight.next = face; return; }
    if (on || face === solidState.faceIndex || !getShape(solidState.solid).faces[face]) return;
    leave(solidState.solid);
    enter(solidState.solid, face, true);
  }

  function goBack() {
    if (!on || (flight && flight.landing)) return;
    if (home.view.z <= Z_MIN + 0.5) home.view = { x: 0, y: 0, z: 0 };
    enter(home.name, home.face);
  }

  // The flat canvas takes over; the last picture of the space melts into it once its tiles are there.
  function land(next) {
    const melt = document.createElement('canvas');
    melt.className = 'space-melt';
    melt.width = stageEl.width;
    melt.height = stageEl.height;
    melt.getContext('2d').drawImage(stageEl, 0, 0);
    stageEl.after(melt);
    fading = { el: melt, timer: setTimeout(() => { melt.classList.add('gone'); fading.timer = setTimeout(dropFade, FADE_MS); }, 90) };
    close();
    if (onLand) onLand();
    if (next != null) turnTo(next);
  }

  function dropFade() {
    if (!fading) return;
    clearTimeout(fading.timer);
    fading.el.remove();
    fading.el.width = 0;
    fading = null;
  }

  function close() {
    on = false;
    focus = null;
    flight = settle = inertia = zoomGoal = cover = hovered = null;
    clearTimeout(bobTimer);
    bobTimer = 0;
    renderer.setLiftedRenderer(null);
    scene.free();
    onChange();
  }

  // Letting go: the shape in front swings out and stays as it is; among the others it turns back to a face.
  function release(name, axis = null, speed = 0) {
    aimFrom(name);
    if (focus !== name) snapTo(name, aim.get(name));
    else if (!calm() && axis && speed > 0.0004) inertia = { name, axis, speed: Math.min(speed, 0.0028), at: performance.now() };
    touch();
    onChange();
  }

  function snapTo(name, face) {
    if (flight && flight.landing) return;
    if (flight && flight.name === name) flight.qb = null;
    inertia = null;
    aim.set(name, face);
    const q = focus === name || name === 'flat' ? facing(name, face) : tilted(name, face);
    settle = { name, qa: turn.get(name), qb: q, start: performance.now(), ms: calm() ? 1 : SNAP_MS };
    touch();
    onChange();
  }

  function rotate(name, axis, angle) {
    if (flight && flight.landing) return;
    if (flight && flight.name === name) flight.qb = null; // the hand is stronger than the flight
    settle = inertia = null;
    turn.set(name, quatNorm(quatMul(quatAxisAngle(...axis, angle), turn.get(name))));
    const before = aim.get(name);
    aimFrom(name);
    touch();
    if (aim.get(name) !== before) onChange();
  }

  function advance(now) {
    let moving = false;
    if (flight) {
      const t = Math.min(1, (now - flight.start) / flight.ms);
      const k = ease(t);
      cam = glideCamera(flight.a, flight.b, k);
      if (flight.dip && cam.s > flight.dip) cam.s *= (flight.dip / cam.s) ** Math.sin(Math.PI * k);
      if (flight.qb) turn.set(flight.name, quatNorm(quatSlerp(flight.qa, flight.qb, flight.landing ? ease(Math.min(1, t * 1.25)) : k)));
      moving = true;
      if (t >= 1) {
        const { landing, next } = flight;
        cam = { ...flight.b };
        flight = null;
        if (landing) { after = next; return 'land'; }
        if (focus) dives.want(focus); else SHAPES.forEach(dives.want);
        onChange();
      }
    }
    if (settle) {
      const t = Math.min(1, (now - settle.start) / settle.ms);
      turn.set(settle.name, quatNorm(quatSlerp(settle.qa, settle.qb, 1 - (1 - t) ** 3)));
      if (t >= 1) settle = null;
      moving = true;
    }
    if (inertia) {
      const dt = Math.min(50, now - inertia.at);
      const { name, axis } = inertia;
      turn.set(name, quatNorm(quatMul(quatAxisAngle(...axis, inertia.speed * dt), turn.get(name))));
      inertia.at = now;
      inertia.speed *= Math.exp(-dt / 480);
      const before = aim.get(name);
      aimFrom(name);
      if (inertia.speed < 0.00005) inertia = null;
      if (!inertia || aim.get(name) !== before) onChange();
      moving = true;
    }
    const dt = Math.min(50, now - paintAt);
    paintAt = now;
    if (zoomGoal && !flight) {
      const { vw, vh } = size();
      const gap = Math.log(zoomGoal.s / cam.s);
      const done = Math.abs(gap) < 0.002;
      cam = zoomCameraAt(cam, done ? zoomGoal.s : cam.s * Math.exp(gap * (1 - Math.exp(-dt / 55))), vw, vh, zoomGoal.sx, zoomGoal.sy);
      if (done) zoomGoal = null;
      moving = true;
      zoomedTo();
    }
    const near = (v, goal, ms) => {
      if (Math.abs(goal - v) < 0.01 || calm()) return goal;
      moving = true;
      return v + (goal - v) * (1 - Math.exp(-dt / ms));
    };
    glass = near(glass, !focus || (flight && flight.landing) ? 0 : (extra?.glass ? 1 : extra?.inside ? 0.42 : 0), 110);
    dim = near(dim, focus ? 1 : 0, 140);
    for (const n of SHAPES) glow.set(n, near(glow.get(n), hovered === n || (!focus && !flight && n === solidState.solid) ? 1 : 0, 90));
    return moving;
  }

  // Zooming in on one of all shapes goes into it, zooming far out brings all shapes back.
  function zoomedTo() {
    const { vw, vh } = size();
    const name = focus ? null : shapeNear(vw / 2, vh / 2);
    if (name && facePx(name) > Math.min(0.62 * fullPx(), 520)) { enter(name); return; }
    if (focus && cam.s < restCam().s * 0.62) showAll();
  }

  function shapeNear(sx, sy) {
    let best = null;
    let least = 1.5 * cam.s;
    const { vw, vh } = size();
    const alone = focus && veil() > 0.95;
    for (const n of SHAPES) {
      if (alone && n !== focus) continue;
      const [x, y] = layout.centers[n];
      const d = Math.hypot(vw / 2 + (x - cam.x) * cam.s - sx, vh / 2 + (y - cam.y) * cam.s - sy);
      if (d < least) { least = d; best = n; }
    }
    return best;
  }

  let frames = 0;
  function draw(ctx, vw, vh, dpr, now) {
    const moving = advance(now);
    if (!on) return false;
    if (focus && onTurn) onTurn(turn.get(focus));
    const view = { ...cam, at: layout.centers };
    scene.paintStars(ctx, vw, vh, dpr, view);
    ctx.imageSmoothingEnabled = true;
    const floats = !focus && !flight && !calm() && now - seenAt < IDLE_MS;
    if (cover) {
      const near = facePx(cover.name) / cover.unitPx;
      cover.alpha = clamp((near - 0.86) / 0.13, 0, 1);
      cover.soft = clamp((near - 0.3) / 0.5, 0, 1);
    }
    const front = focus || (flight && flight.name) || (home && home.name);
    let more = Boolean(moving);
    const paintUntil = performance.now() + PAINT_MS; // for the pictures of all shapes together
    const served = SHAPES[frames++ % SHAPES.length]; // gets a moment even when the others used up the time
    const paint = (name) => {
      const M = quatToMat(turn.get(name));
      const px = facePx(name);
      const isFront = name === focus;
      const [cx, cy] = [vw / 2 + (view.at[name][0] - cam.x) * cam.s, vh / 2 + (view.at[name][1] - cam.y) * cam.s];
      const bob = floats ? Math.sin(now / 1400 + view.at[name][0] * 1.7) * 0.025 : 0;
      if (scene.paintShape(ctx, name, {
        M, cam: view, bob, dpr, vw, vh, now, cover, lit: glow.get(name), budgetMs: Math.max(name === served ? 1 : 0, paintUntil - performance.now()),
        hero: isFront && px > 300 ? aim.get(name) : -1,
        glass: isFront ? glass : 0,
        inside: isFront && extra ? extra.paint({ name, M, q: turn.get(name), cx, cy, px, vw, vh, now, filter, scene }) : null,
      })) more = true;
    };
    const dark = veil();
    if (dark < 0.995) for (const name of SHAPES) if (name !== front) paint(name);
    if (dark > 0.01 && dark < 0.995) {
      ctx.globalAlpha = dark;
      scene.paintStars(ctx, vw, vh, dpr, view);
      ctx.globalAlpha = 1;
    }
    const shown = (1 - dim) * clamp(2.6 - cam.s / layout.home.s, 0, 1);
    for (const name of SHAPES) scene.paintName(ctx, name, quatToMat(turn.get(name)), view, vw, vh, shown, name === solidState.solid);
    if (front) paint(front);
    if (moving === 'land') { land(after); return on; }
    if (floats && !more && !bobTimer) bobTimer = setTimeout(() => { bobTimer = 0; redraw(); }, BOB_FRAME_MS);
    return more;
  }

  const forget = () => { cover = null; dropFade(); }; // the kept picture may show what is gone now

  return {
    get isOn() { return on; },
    dives,
    get focus() { return focus; },
    get flying() { return Boolean(flight); },
    get turning() { return Boolean(flight && flight.turning); }, // on the way from face to face
    get landing() { return Boolean(flight && flight.landing); },
    get camera() { return cam; },
    get layout() { return layout; },
    faceOf: (name) => aim.get(name),
    turnOf: (name) => turn.get(name),
    facePx, restPx: (name) => shapeScale(name) * focusCam(name).s, shapeNear, touch, showAll, focusOn, enter, turnTo, goBack, rotate, release, snapTo,
    faceAt(name, sx, sy) { const { vw, vh } = size(); return scene.faceAt(name, quatToMat(turn.get(name)), { ...cam, at: layout.centers }, vw, vh, sx, sy); },
    setHover(name) { if (hovered !== name) { hovered = name; redraw(); } },
    setExtra(e) { extra = e; },
    hold() { settle = inertia = null; }, // stands still while somebody paints
    pan(dx, dy) {
      if (flight) return;
      zoomGoal = null;
      const room = 3.6;
      const [x, y] = focus ? layout.centers[focus] : [0, 0];
      cam = { ...cam, x: clamp(cam.x - dx / cam.s, x - room, x + room), y: clamp(cam.y - dy / cam.s, y - room, y + room) };
      touch();
    },
    zoom(factor, sx, sy, instant = false) {
      if (flight) return;
      const rest = restCam().s;
      const top = focus ? (FACE_UNIT * 12) / shapeScale(focus) : FACE_UNIT * 2;
      const s = clamp((zoomGoal ? zoomGoal.s : cam.s) * factor, rest * (focus ? 0.5 : 0.7), top);
      if (instant) {
        const { vw, vh } = size();
        zoomGoal = null;
        cam = zoomCameraAt(cam, s, vw, vh, sx, sy);
        zoomedTo();
      } else zoomGoal = { s, sx, sy };
      touch();
    },
    // After pinching or panning around all shapes: back to where everything is in sight.
    recenter() { if (!focus && !flight && cam.s < layout.home.s * 1.05) fly(layout.home, { ms: SNAP_MS }); },
    // Looks at a drawing in the air the way its artist did.
    lookAt(name, q, { x, y, z }) {
      if (!on) leave(name);
      focus = name;
      flight = settle = inertia = null;
      const px = FACE_UNIT * 2 ** z;
      const s = px / shapeScale(name);
      const [cx, cy] = layout.centers[name];
      cam = { x: cx + (x / FACE_UNIT) * shapeScale(name), y: cy + (y / FACE_UNIT) * shapeScale(name), s };
      turn.set(name, quatNorm(q));
      aimFrom(name);
      cover = null;
      dim = 1;
      touch();
      onChange();
    },
    // The bar grew or shrank: make room for it, unless the person has moved the view themselves.
    refit() {
      if (!on || (flight && flight.landing)) return;
      const old = restCam();
      const asked = flight ? flight.b : cam;
      const atRest = Math.abs(asked.s / old.s - 1) < 0.01 && Math.abs(asked.x - old.x) + Math.abs(asked.y - old.y) < 0.02;
      relayout();
      if (!atRest) return;
      if (flight) flight.b = restCam(); else fly(restCam(), { ms: SNAP_MS });
    },
    leaveNow() { dropFade(); if (on) close(); },
    resize() {
      if (!on) return;
      relayout();
      forget();
      if (flight && flight.landing) { flight.b = landingCamera(layout, focus, home.view); if (flight.dip) flight.dip = focusCam(focus).s * 1.1; return; }
      flight = zoomGoal = null;
      cam = { ...restCam() };
      redraw();
    },
    sheetsChanged() { dives.reload(); if (on) { if (focus) dives.want(focus); else SHAPES.forEach(dives.want); redraw(); } },
    setNsfwFilterEnabled(en) { filter.hideFlagged = Boolean(en); if (en) forget(); textures.setNsfwFilterEnabled(en); if (on) redraw(); },
    setMaxTime(ts) { filter.maxTimeMs = ts == null || !Number.isFinite(ts) ? null : Number(ts); forget(); textures.setMaxTime(ts); if (on) redraw(); },
    onLiveEvent(type, sid, p) {
      if (type === 'remove' || type === 'flags') forget();
      textures.applyLiveEvent(type, sid, p);
      dives.onLiveEvent(type, sid, p);
      if (on) redraw();
    },
    faceCount: (name) => getShape(name).faces.length,
    destroy() { dropFade(); if (on) close(); dives.clear(); },
  };
}
