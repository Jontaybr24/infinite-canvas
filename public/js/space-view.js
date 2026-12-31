// The dark space around the canvases. Zoomed out, every shape floats here with the outermost layer of its
// canvases on its faces; going into one lands on its canvas. This file holds the state and the flights out
// and in; space-scene.js paints, space-controls.js listens to pointer and keyboard. Turning a shape from
// inside, with all its canvases around the person, is volume-view.js.

import { faceInradiusPx, quatAxisAngle, quatMul, quatNorm, quatSlerp, quatToMat } from '../shared/solids.js';
import {
  FACE_UNIT, SHAPES, facing, faceCamera, frontFace, getShape, glideCamera, landingCamera, layoutSpace, shapeScale, tilted, zoomCameraAt,
} from '../shared/space-layout.js';
import { Z_MIN } from './camera.js';
import { createSpaceScene, takeCover } from './space-scene.js';

const FLY_MS = 760;
const PAINT_MS = 4; // of each frame, for pictures of faces that are not ready yet
const ENTER_MS = 900;
const SNAP_MS = 380;
const FADE_MS = 280;
const IDLE_MS = 30_000;
const BOB_FRAME_MS = 34;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function createSpaceView({ stageEl, camera, renderer, solidState, textures, dives, getFilter, onChange, onLeave, onLand }) {
  const scene = createSpaceScene({ textures, dives, solidState, getFilter });

  let on = false;
  let layout = null;
  let cam = null;
  let flight = null; // { a, b, qa, qb, name, start, ms, landing }
  let settle = null; // { name, qa, qb, start }
  let zoomGoal = null; // { s, sx, sy }
  let home = null; // where the person came from: { name, face, view }
  let cover = null; // last look at that canvas
  let hovered = null;
  let seenAt = 0; // last touch or key
  let bobTimer = 0;
  let paintAt = 0;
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
  const fullPx = () => { const { vw, vh } = size(); return faceInradiusPx(vw, vh); };
  const facePx = (name) => shapeScale(name) * cam.s;
  const redraw = () => renderer.scheduleDraw();
  const touch = () => { seenAt = performance.now(); redraw(); };
  const aimFrom = (name) => aim.set(name, frontFace(name, quatToMat(turn.get(name))));

  function fly(to, { name = null, q = null, ms = FLY_MS, landing = false } = {}) {
    settle = null;
    zoomGoal = null;
    flight = { a: { ...cam }, b: to, name, qa: name && turn.get(name), qb: q, start: performance.now(), ms: calm() ? 1 : ms, landing };
    touch();
  }

  // Out of the canvas: it becomes the face of a shape that shrinks away.
  function showAll() {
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
    seenAt = performance.now();
    textures.cancelScheduledFree();
    renderer.setLiftedRenderer(draw);
    dives.want(name);
    fly(layout.home, { name, q: name === 'flat' ? null : tilted(name, face) });
    onChange();
  }

  // Into a face: its canvas is chosen first, so that its tiles load while the camera is on its way. The
  // person lands where the picture on the face is: at the middle of the outermost layer.
  function enter(name, face = aim.get(name)) {
    if (!on || (flight && flight.landing)) return;
    const back = home && home.name === name && home.face === face && home.view.z > Z_MIN + 0.5;
    if (!back) cover = null;
    home = { name, face, view: back ? home.view : { x: 0, y: 0, z: solidState.outerZ(name, face) } };
    const { x, y, z } = home.view;
    solidState.setSolid(name, null, face);
    camera.setView(x, y, z);
    solidState.saveCamera(camera);
    renderer.setCanvasId(solidState.activeSheetId());
    renderer.prefetchView(x, y, z);
    aim.set(name, face);
    hovered = null;
    const goal = back && cover ? faceCamera(layout, name, cover.unitPx) : landingCamera(layout, name, onPicture(home));
    fly(goal, { name, q: facing(name, face), ms: ENTER_MS, landing: true });
    onChange();
  }

  // A view of a canvas, counted from the picture on its face
  function onPicture({ name, face, view }) {
    const z = solidState.outerZ(name, face);
    return { x: view.x * 2 ** z, y: view.y * 2 ** z, z: view.z - z };
  }

  function goBack() {
    if (!on || (flight && flight.landing)) return;
    enter(home.name, home.face);
  }

  // The flat canvas takes over; the last picture of the space melts into it once its tiles are there.
  function land() {
    const melt = document.createElement('canvas');
    melt.className = 'space-melt';
    melt.width = stageEl.width;
    melt.height = stageEl.height;
    melt.getContext('2d').drawImage(stageEl, 0, 0);
    stageEl.after(melt);
    fading = { el: melt, timer: setTimeout(() => { melt.classList.add('gone'); fading.timer = setTimeout(dropFade, FADE_MS); }, 90) };
    close();
    if (onLand) onLand();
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
    flight = settle = zoomGoal = cover = hovered = null;
    clearTimeout(bobTimer);
    bobTimer = 0;
    renderer.setLiftedRenderer(null);
    scene.free();
    onChange();
  }

  // Letting go: the shape turns back to the face that is closest.
  function release(name) {
    if (flight && flight.landing) return;
    aimFrom(name);
    if (flight && flight.name === name) flight.qb = null;
    settle = { name, qa: turn.get(name), qb: name === 'flat' ? facing(name, 0) : tilted(name, aim.get(name)), start: performance.now(), ms: calm() ? 1 : SNAP_MS };
    touch();
    onChange();
  }

  function rotate(name, axis, angle) {
    if (flight && flight.landing) return;
    if (flight && flight.name === name) flight.qb = null; // the hand is stronger than the flight
    settle = null;
    turn.set(name, quatNorm(quatMul(quatAxisAngle(...axis, angle), turn.get(name))));
    aimFrom(name);
    touch();
  }

  function advance(now) {
    let moving = false;
    if (flight) {
      const t = Math.min(1, (now - flight.start) / flight.ms);
      const k = ease(t);
      cam = glideCamera(flight.a, flight.b, k);
      if (flight.qb) turn.set(flight.name, quatNorm(quatSlerp(flight.qa, flight.qb, flight.landing ? ease(Math.min(1, t * 1.25)) : k)));
      moving = true;
      if (t >= 1) {
        const { landing } = flight;
        cam = { ...flight.b };
        flight = null;
        if (landing) return 'land';
        SHAPES.forEach(dives.want);
        onChange();
      }
    }
    if (settle) {
      const t = Math.min(1, (now - settle.start) / settle.ms);
      turn.set(settle.name, quatNorm(quatSlerp(settle.qa, settle.qb, 1 - (1 - t) ** 3)));
      if (t >= 1) settle = null;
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
    for (const n of SHAPES) glow.set(n, near(glow.get(n), hovered === n || (!flight && n === solidState.solid) ? 1 : 0, 90));
    return moving;
  }

  // Zooming in on a shape goes into it.
  function zoomedTo() {
    const { vw, vh } = size();
    const name = shapeNear(vw / 2, vh / 2);
    if (name && facePx(name) > Math.min(0.62 * fullPx(), 520)) enter(name);
  }

  function shapeNear(sx, sy) {
    let best = null;
    let least = 1.5 * cam.s;
    const { vw, vh } = size();
    for (const n of SHAPES) {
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
    const view = { ...cam, at: layout.centers };
    scene.paintStars(ctx, vw, vh, dpr, view);
    ctx.imageSmoothingEnabled = true;
    const floats = !flight && !calm() && now - seenAt < IDLE_MS;
    if (cover) {
      const near = facePx(cover.name) / cover.unitPx;
      cover.alpha = clamp((near - 0.86) / 0.13, 0, 1);
      cover.soft = clamp((near - 0.3) / 0.5, 0, 1);
    }
    const front = (flight && flight.name) || (home && home.name);
    let more = Boolean(moving);
    const paintUntil = performance.now() + PAINT_MS; // for the pictures of all shapes together
    const served = SHAPES[frames++ % SHAPES.length]; // gets a moment even when the others used up the time
    const paint = (name) => {
      const M = quatToMat(turn.get(name));
      const bob = floats ? Math.sin(now / 1400 + view.at[name][0] * 1.7) * 0.025 : 0;
      if (scene.paintShape(ctx, name, {
        M, cam: view, bob, dpr, vw, vh, now, cover, lit: glow.get(name), budgetMs: Math.max(name === served ? 1 : 0, paintUntil - performance.now()),
        hero: name === front && facePx(name) > 300 ? aim.get(name) : -1,
      })) more = true;
    };
    for (const name of SHAPES) if (name !== front) paint(name);
    const shown = clamp(2.6 - cam.s / layout.home.s, 0, 1);
    for (const name of SHAPES) scene.paintName(ctx, name, quatToMat(turn.get(name)), view, vw, vh, shown, name === solidState.solid);
    if (front) paint(front);
    if (moving === 'land') { land(); return on; }
    if (floats && !more && !bobTimer) bobTimer = setTimeout(() => { bobTimer = 0; redraw(); }, BOB_FRAME_MS);
    return more;
  }

  const forget = () => { cover = null; dropFade(); }; // the kept picture may show what is gone now

  return {
    get isOn() { return on; },
    get flying() { return Boolean(flight); },
    get landing() { return Boolean(flight && flight.landing); },
    get camera() { return cam; },
    turnOf: (name) => turn.get(name),
    facePx, shapeNear, touch, showAll, enter, goBack, rotate, release,
    faceAt(name, sx, sy) { const { vw, vh } = size(); return scene.faceAt(name, quatToMat(turn.get(name)), { ...cam, at: layout.centers }, vw, vh, sx, sy); },
    setHover(name) { if (hovered !== name) { hovered = name; redraw(); } },
    pan(dx, dy) {
      if (flight) return;
      zoomGoal = null;
      const room = 3.6;
      cam = { ...cam, x: clamp(cam.x - dx / cam.s, -room, room), y: clamp(cam.y - dy / cam.s, -room, room) };
      touch();
    },
    zoom(factor, sx, sy, instant = false) {
      if (flight) return;
      const s = clamp((zoomGoal ? zoomGoal.s : cam.s) * factor, layout.home.s * 0.7, FACE_UNIT * 2);
      if (instant) {
        const { vw, vh } = size();
        zoomGoal = null;
        cam = zoomCameraAt(cam, s, vw, vh, sx, sy);
        zoomedTo();
      } else zoomGoal = { s, sx, sy };
      touch();
    },
    // After pinching or panning around all shapes: back to where everything is in sight.
    recenter() { if (!flight && cam.s < layout.home.s * 1.05) fly(layout.home, { ms: SNAP_MS }); },
    // The bar grew or shrank: make room for it, unless the person has moved the view themselves.
    refit() {
      if (!on || (flight && flight.landing)) return;
      const old = layout.home;
      const asked = flight ? flight.b : cam;
      const atRest = Math.abs(asked.s / old.s - 1) < 0.01 && Math.abs(asked.x - old.x) + Math.abs(asked.y - old.y) < 0.02;
      relayout();
      if (!atRest) return;
      if (flight) flight.b = layout.home; else fly(layout.home, { ms: SNAP_MS });
    },
    leaveNow() { dropFade(); if (on) close(); },
    resize() {
      if (!on) return;
      relayout();
      forget();
      if (flight && flight.landing) { flight.b = landingCamera(layout, home.name, onPicture(home)); return; }
      flight = zoomGoal = null;
      cam = { ...layout.home };
      redraw();
    },
    sheetsChanged() { if (on) { SHAPES.forEach(dives.want); redraw(); } },
    setNsfwFilterEnabled(en) { if (en) forget(); textures.setNsfwFilterEnabled(en); if (on) redraw(); },
    setMaxTime(ts) { forget(); textures.setMaxTime(ts); if (on) redraw(); },
    onLiveEvent(type, sid, p) {
      if (type === 'stroke') solidState.noteStroke(sid, p.stroke);
      if (type === 'remove' || type === 'flags') forget();
      textures.applyLiveEvent(type, sid, p);
      if (on) redraw();
    },
    destroy() { dropFade(); if (on) close(); },
  };
}
