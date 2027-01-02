// The volume: all canvases of a shape at once, seen from inside. Every wall shows its canvas at the X, Y and Z
// the person is at, so a turn to another face ends exactly at the same spot of that canvas. This file holds
// where the person looks and the flights: open (Free), turn to a face, back into a face, to the origin.
// In Fly the eye goes anywhere: volume-fly.js.
// volume-layers.js makes the pictures, volume-scene.js paints, volume-ends.js hides where the flat canvas takes over, and
// volume-controls.js listens.

import { quatAxisAngle, quatMul, quatNorm, quatSlerp, quatToMat } from '../shared/solids.js';
import { FACE_UNIT, bodyOf, facing, frontFace, getShape, projectFace, tilted } from '../shared/space-layout.js';
import { planeToSpace, spaceToPlane } from '../shared/space-math.js';
import { bendAt, frameOfFace, planeOf, underSpot } from '../shared/volume-look.js';
import { glideView, middleDrawing, middleOf, volumeSize } from '../shared/volume-math.js';
import { Z_MAX, Z_MIN } from './camera.js';
import { FADE_MS, createFlatEnds } from './volume-ends.js';
import { createFly, nearestFace } from './volume-fly.js';
import { createVolumeScene } from './volume-scene.js';

const OPEN_MS = 520;
const LAND_MS = 560;
const TURN_MS = 600;
const HOME_MS = 1150;
const WAIT_MS = 90; // a flight waits this long for the pictures it needs before it starts,
const SLOW_MS = 2600; // and half way it slows down for at most so long, or the new wall would arrive empty and fill up later
const REST_MS = 220;
const PAINT_MS = 6; // of each frame, for pictures that are not ready yet
const STILL_MS = 13; // while nothing moves
const ARRIVE_MS = 500; // a landing waits this long for the flat canvas
const FRAME_MS = 130; // 3D drawings of other places follow the wall in front this fast
const DRAFT = 0.6; // resolution while things move, on machines without a graphics card
const KEEP_MS = 30_000;
const TAGS = { here: '', there: 'to:' };
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function createVolumeView({ stageEl, camera, renderer, solidState, layers, dives, getFilter, spaces = null, onChange, onLeave, onLand, onTurn = null, onMove = null, onPastEnd = null, painter = () => null }) {
  const isHidden = (item) => {
    const { hideFlagged, maxTimeMs } = getFilter();
    return (hideFlagged && item.f > 0) || (maxTimeMs != null && item.t != null && item.t > maxTimeMs);
  };
  const scene = createVolumeScene({ dives, isHidden, spaces, painter });
  const ends = createFlatEnds({ stageEl, renderer, camera });

  let on = false;
  let name = 'flat';
  let face = 0; // the wall in front
  let home = 0; // the wall the person came from
  let q = [0, 0, 0, 1];
  let open = 0; // 0 = inside, one wall fills the screen; 1 = all of it in sight
  let off = [0, 0]; // from the middle of the screen to the middle of the volume, in pixels of the canvas zoom
  let mid = [0, 0, 0]; // which point of space is there, for the marks of the 3D brush
  let flight = null;
  let inertia = null;
  let flies = false; // the person has chosen Fly;
  let fly = null; // where the eye is, also while it is on its way back to its place in front
  let zoomGoal = null; // { z, sx, sy }
  let frame = []; // the directions of a wall, for 3D drawings of other places (shiftOf in volume-look.js),
  let frameFace = 0; // and which wall that is
  let seen = null; // the view of the canvas as this file left it
  let extra = null; // 3D brush: { paint(frame) -> { marks, over }, ready, warm(mid, zoom) }
  let movedAt = 0;
  let paintAt = 0;
  let lit = -1;
  let warming = 0;
  let idle = 0; // the pictures are given back some time after the volume was closed

  const redraw = () => renderer.scheduleDraw();
  const zoom = () => camera.zoom;
  const moved = () => { movedAt = performance.now(); redraw(); };
  const pivotOf = (view = camera) => ({ x: view.x + off[0] / 2 ** view.z, y: view.y + off[1] / 2 ** view.z });
  const insets = () => {
    const css = getComputedStyle(document.documentElement);
    const px = (v) => parseFloat(css.getPropertyValue(v)) || 0;
    return { top: px('--hud-top-h') || 64, bottom: Math.max(76, px('--space-bar-h'), px('--hud-bottom-h')) };
  };
  let bars = null;
  const room = () => { bars ||= insets(); return Math.max(160, renderer.size.vh - bars.top - bars.bottom); };

  function look() {
    const { vw, vh } = renderer.size;
    const size = volumeSize(name, vw, vh, open, room());
    const wall = (size.wall + Math.hypot(...off) * (1 - open)) * size.lens;
    const pivot = pivotOf();
    const M = quatToMat(q);
    const k = zoom() * size.lens;
    const bend = painter() ? bendAt(name, wall, open) : 0;
    const shift = fly ? fly.shift(M, bend) : [0, 0, 0];
    return {
      name, M, k, wall, open, pivot, view: camera.getCoords(), lens: size.lens, frame, bend, shift, near: fly && bend ? fly.near : 1,
      mid: shift.some(Boolean) ? mid.map((v, i) => v - (M[i] * shift[0] + M[3 + i] * shift[1] + M[6 + i] * shift[2]) / k) : mid,
      cx: vw / 2 + off[0] * (1 - open), cy: vh / 2 + off[1] * (1 - open) + ((bars.top - bars.bottom) / 2) * open,
      dark: renderer.sampleLuminance(vw / 2, vh / 2) < 0.45,
    };
  }

  // What the pictures have to show around a view of the canvas
  function windowAt(view, goal, still = false) {
    const { vw, vh } = renderer.size;
    const z = 2 ** view.z;
    const size = volumeSize(name, vw, vh, goal, room());
    const far = Math.hypot(...off);
    return {
      ...pivotOf(view), z: view.z, half: (size.wall + far * (1 - goal)) / z, still,
      body: volumeSize(name, vw, vh, 1, room()).wall / z, // the open volume: what is sorted by it lies as deep in every picture
      // Open, the walls go on past their edges, and what is close to the eye is larger
      ...(goal ? { crop: Infinity, spare: getShape(name).faces.length > 8 ? 2 : 2.6, scale: size.lens * renderer.dpr * 1.25 }
        : { crop: ((Math.hypot(vw, vh) / 2 + far) * 1.1) / z, scale: renderer.dpr }),
    };
  }

  const facingOf = (f, M) => (name === 'flat' ? 1 : projectFace(f, M, 1, 0, 0, false).facing);
  const facesSeen = (M, all) => getShape(name).faces.filter((f) => all || facingOf(f, M) > 0.04).map((f) => f.index);
  const many = () => ({ most: getShape(name).faces.length > 8 ? 4 : 6 });

  // How far from the middle of the volume the drawings on the screen are known in every direction
  const inSight = () => { const { vw, vh } = renderer.size; return Math.max(0, Math.min(vw / 2 - Math.abs(off[0]), vh / 2 - Math.abs(off[1]))) / zoom(); };

  // The drawing in the middle of the screen becomes the middle of the volume.
  function findMiddle(strokes) {
    const { vw, vh } = renderer.size;
    const min = Math.min(vw, vh);
    const k = zoom();
    const items = strokes.filter((s) => s._bbox && !isHidden(s)).map((s) => ({
      z: -3 - Math.log2(s.q),
      box: { minx: (s._bbox.minx - camera.x) * k, maxx: (s._bbox.maxx - camera.x) * k, miny: (s._bbox.miny - camera.y) * k, maxy: (s._bbox.maxy - camera.y) * k },
    }));
    return middleDrawing(items, min * 0.16, min * 0.85);
  }

  // `linked`: a link says where the middle is, so a picture made around another one is of no use
  function lift(linked = false) {
    if (on) return;
    if (onLeave) onLeave();
    ends.dropMelt();
    name = solidState.solid;
    face = home = solidState.faceIndex;
    frameFace = face;
    frame = frameOfFace(name, face);
    q = facing(name, face);
    open = 0;
    bars = null;
    lit = -1;
    camera.setView(camera.x, camera.y, camera.z); // a zoom that still glides would pull the walls away from the middle
    ends.lift(face);
    const strokes = renderer.getStrokesInSight() || []; // of what was painted last, so after the line above
    off = linked ? [0, 0] : findMiddle(strokes);
    const p = pivotOf();
    mid = middleOf(name, p.x, p.y);
    seen = camera.getCoords();
    if (strokes.length > 0 && !linked) layers.give(name, face, windowAt(camera.getCoords(), 0), strokes, many().most, inSight());
    solidState.saveCamera(camera);
    dives.want(name);
    on = true;
    clearTimeout(idle);
    paintAt = performance.now();
    renderer.setLiftedRenderer(draw, true);
  }

  // `to`: { q, open, view, off, mid }, what is left out stays as it is
  function travel(to, ms, { landing = false, bump = 0, needs = [] } = {}) {
    inertia = zoomGoal = null;
    flight = {
      from: { q, open, view: camera.getCoords(), off, mid, frame, loose: fly ? fly.loose : 0 }, to, landing, bump, needs, asked: performance.now(), start: 0, done: 0, overAt: 0, ms: calm() ? 1 : ms, next: null,
    };
    moved();
    onChange();
  }

  // `air`: Fly instead of Free. Going over to it nothing moves; coming back, the eye returns to its place in front.
  function setFree(air = false) {
    const fresh = !on;
    lift();
    if (flight && flight.landing) { flight.next = air ? 'fly' : 'free'; return; }
    const changed = flies !== air;
    flies = air && Boolean(painter());
    if (flies && !fly) { fly = createFly({ q }); if (fresh || flight) fly.loose = 0; }
    if (fresh || open < 1) travel({ q: tilted(name, face), open: 1 }, OPEN_MS);
    else if (changed && !flies && fly) travel({ open: 1 }, OPEN_MS);
    else if (changed) { aim(); moved(); onChange(); }
  }

  // Into a wall: its canvas is chosen first, so that its tiles load while the volume turns.
  function land(to = face, view = null, { ms = LAND_MS, bump = 0 } = {}) {
    if (!on || (flight && flight.landing)) return;
    const from = face;
    face = to;
    solidState.setSolid(name, null, face);
    const at = view || camera.getCoords();
    const goal = { ...at };
    solidState.saveCamera(goal);
    renderer.setCanvasId(solidState.activeSheetId());
    renderer.prefetchView(at.x, at.y, at.z);
    ends.aim(face, at);
    frameFace = face;
    const end = view ? [0, 0] : off;
    const p = { x: at.x + end[0] / 2 ** at.z, y: at.y + end[1] / 2 ** at.z };
    travel({ q: facing(name, face), open: 0, view, off: end, frame: frameOfFace(name, face), mid: middleOf(name, p.x, p.y) }, ms, { landing: true, bump, needs: view ? [from] : open < 0.5 ? [face] : [] });
  }

  // From the canvas on screen straight to another face. A face picked on the way comes next.
  function turnTo(to) {
    if (!getShape(solidState.solid).faces[to]) return;
    if (flight && flight.landing) { flight.next = to; return; }
    if (on) { land(to); return; }
    if (to === solidState.faceIndex) return;
    lift();
    land(to, null, { ms: TURN_MS });
  }

  // Out of this face, around, and into the first one at 0, 0, 0. False when the person is on it already.
  function goOrigin() {
    if (flight && flight.landing) return true;
    if (!on && (solidState.solid === 'flat' || solidState.faceIndex === 0)) return false;
    lift();
    land(0, { x: 0, y: 0, z: 0 }, { ms: HOME_MS, bump: 0.92 });
    return true;
  }

  function finish(next) {
    ends.melt();
    close();
    if (onLand) onLand();
    if (next === 'free' || next === 'fly') setFree(next === 'fly'); else if (next != null) turnTo(next);
  }
  function close() {
    on = flies = false;
    flight = inertia = zoomGoal = fly = null;
    ends.drop();
    renderer.setLiftedRenderer(null);
    keepAWhile();
    onChange();
  }

  function keepAWhile() { clearTimeout(idle); idle = setTimeout(() => { if (!on) layers.clear(); }, KEEP_MS); }

  function aim() {
    const M = quatToMat(q);
    const next = flies ? nearestFace(name, fly.eye, M) : frontFace(name, M);
    if (next === face) return;
    face = next;
    if (!flies) frameFace = next; // or 3D drawings would wander about while somebody flies past them
    onChange();
  }

  function rotate(axis, angle) {
    if (!on || (flight && flight.landing)) return;
    if (flight) flight.to.q = null; // the hand is stronger than the flight
    inertia = null;
    spin(axis, angle);
    aim();
    moved();
  }
  // The volume turns where it is in sight
  function spin(axis, angle) {
    const before = q;
    q = quatNorm(quatMul(quatAxisAngle(...axis, angle), q));
    if (fly) fly.orbit(before, q);
  }
  // Fly: a drag by pixels of the screen looks around, and a step goes right, down and ahead, 1 = the way to the middle in Free
  function lookAround(dx, dy) {
    if (!flies || flight) return;
    const { bend } = look();
    q = fly.look(q, dx * bend, dy * bend);
    aim();
    moved();
  }
  function step(by, instant = false) {
    if (!flies || flight) return;
    fly.nudge(q, by, instant || calm());
    aim();
    moved();
  }
  function release(axis = null, speed = 0) {
    if (!calm() && axis && speed > 0.0004) inertia = { axis, speed: Math.min(speed, 0.0028) };
    redraw();
  }

  // Moves everything by pixels of the screen; the wall in front follows the hand, which is at (sx, sy) now.
  function pan(dx, dy, sx, sy) {
    if (!on || flight) return;
    const l = look();
    if (flies) { step([-dx * l.bend, -dy * l.bend, 0], true); return; }
    const plane = planeOf(l, getShape(name).faces[face]);
    const spot = (x, y) => underSpot(l, plane, x, y);
    let a = sx === undefined ? null : spot(sx - dx, sy - dy);
    let b = a && spot(sx, sy);
    const far = (p) => !p || Math.max(Math.abs(p[0]), Math.abs(p[1])) > l.wall * 2.5; // far out a small move would be a huge one
    if (far(a) || far(b)) { a = spot(l.cx - dx / 2, l.cy - dy / 2); b = spot(l.cx + dx / 2, l.cy + dy / 2); }
    if (!a || !b) return;
    frameFace = face;
    shiftBy((a[0] - b[0]) / l.k, (a[1] - b[1]) / l.k);
  }
  function shiftBy(mx, my) {
    const { x, y, z } = camera.getCoords();
    camera.setView(x + mx, y + my, z);
    const to = middleOf(name, mx, my);
    mid = mid.map((v, i) => v + to[i]);
    changedView();
  }
  function changedView() {
    renderer.scheduleDraw(true);
    movedAt = performance.now();
    seen = camera.getCoords();
    if (onMove) onMove();
  }
  // Somebody else moved the canvas (X, Y, Z typed in, a new canvas): the marks in the air come along.
  function followView() {
    const v = camera.getCoords();
    if (v.x === seen.x && v.y === seen.y && v.z === seen.z) return;
    const p = pivotOf();
    mid = middleOf(name, p.x, p.y);
    movedAt = performance.now();
  }

  function zoomTo(z, sx, sy) {
    const l = look();
    const p = pivotOf();
    camera.setView(camera.x, camera.y, z); // which knows how far it goes
    camera.setView(p.x - off[0] / zoom(), p.y - off[1] / zoom(), z);
    // The middle of the volume stays where it is, and then the spot of the wall under the pointer.
    const spot = flies ? null : underSpot(l, planeOf(l, getShape(name).faces[face]), sx, sy);
    const by = 1 / l.k - 1 / (zoom() * l.lens);
    if (spot) { const most = l.wall * 1.5; shiftBy(clamp(spot[0], -most, most) * by, clamp(spot[1], -most, most) * by); } else changedView();
  }

  // Is there nothing to see yet on the wall that will fill the screen, or that is about to move away from it?
  function missing(from, to, landing) {
    if (!landing) return !layers.get(name, face);
    const shut = to.view || from.open < 0.5;
    return !ends.ready && !layers.ready(name, face, windowAt(to.view || from.view, shut ? 0 : 1), to.view ? TAGS.there : TAGS.here);
  }

  function advance(now) {
    const dt = Math.min(50, now - paintAt);
    const late = Math.min(120, now - paintAt); // on a slow machine a held key still flies as far
    paintAt = now;
    if (flight) {
      const { from, to, landing, bump, needs } = flight;
      if (!flight.start) {
        const at = windowAt(from.view, 0);
        const ready = (!extra || extra.ready !== false) && needs.every((f) => layers.ready(name, f, at));
        if (!ready && now - flight.asked < WAIT_MS && !calm()) return true;
        flight.start = now - dt;
      }
      const empty = now - flight.start < SLOW_MS && (landing || (from.open < 0.1 && to.open === 1)) && missing(from, to, landing);
      flight.waits = empty && flight.done > 0.3; // then there is time to paint for it
      flight.done += (dt / flight.ms) * (empty ? clamp(((landing ? 0.5 : 0.3) - flight.done) / 0.2, 0.02, 1) : 1);
      const t = Math.min(1, flight.done);
      const e = ease(t);
      if (to.q) q = quatNorm(quatSlerp(from.q, to.q, bump ? ease(clamp((t - 0.12) / 0.76, 0, 1)) : e));
      open = lerp(from.open, to.open, e);
      if (bump) open += (Math.max(bump, open) - open) * Math.sin(Math.PI * t);
      if (to.frame) frame = from.frame.map((v, i) => lerp(v, to.frame[i], e));
      if (to.off) off = off.map((_, i) => lerp(from.off[i], to.off[i], e));
      if (to.view) {
        const v = glideView(from.view, to.view, e);
        camera.setView(v.x, v.y, v.z);
        if (to.mid) {
          const [a, b] = [0, 2].map((i) => glideView({ x: from.mid[i], y: from.mid[i + 1] ?? 0, z: from.view.z }, { x: to.mid[i], y: to.mid[i + 1] ?? 0, z: to.view.z }, e));
          mid = [a.x, a.y, b.x];
        }
        if (onMove) onMove();
      } else if (to.mid) mid = mid.map((_, i) => lerp(from.mid[i], to.mid[i], e));
      if (fly) { const s = clamp(e / 0.6, 0, 1); fly.loose = from.loose * (1 - s * s * (3 - 2 * s)); } // in its place before the wall turns into the flat canvas
      if (t >= 1) flight.overAt ||= now;
      ends.tick(now, e, !flight.waits && t < 1); // at the end nothing moves any more: all the time for the flat canvas
      if (t >= 1 && landing && !ends.arrived && now < flight.overAt + ARRIVE_MS + (ends.ready ? FADE_MS : 0)) return true;
      if (t >= 1) {
        const { next } = flight;
        flight = null;
        movedAt = now;
        if (landing) return { next };
        if (flies) fly.seat(q); else fly = null;
        aim();
        onChange();
      }
      return true;
    }
    let moving = ends.tick(now, 1);
    const goal = frameOfFace(name, frameFace);
    if (goal.some((v, i) => Math.abs(v - frame[i]) > 1e-4)) {
      const by = calm() ? 1 : 1 - Math.exp(-dt / FRAME_MS);
      frame = frame.map((v, i) => lerp(v, goal[i], by));
      moving = true;
    } else frame = goal;
    if (inertia) {
      spin(inertia.axis, inertia.speed * dt);
      inertia.speed *= Math.exp(-dt / 480);
      if (inertia.speed < 0.00005) inertia = null;
      aim();
      movedAt = now;
      moving = true;
    }
    if (fly && !painter()) { flies = false; fly = null; onChange(); } // without the graphics card nothing is near or far
    if (fly && fly.moving) {
      fly.step(q, late, calm());
      aim();
      movedAt = now;
      moving = true;
    }
    if (zoomGoal) {
      const gap = zoomGoal.z - camera.z;
      const done = Math.abs(gap) < 0.002;
      const { sx, sy } = zoomGoal;
      const z = done ? zoomGoal.z : camera.z + gap * (1 - Math.exp(-dt / 45));
      if (done) zoomGoal = null;
      zoomTo(z, sx, sy);
      moving = true;
    }
    return moving || now - movedAt < REST_MS;
  }

  // Free at once, without a flight
  function openUp(solid, turn, eye) {
    if (on) close();
    if (solidState.solid !== solid) { solidState.setSolid(solid, camera, 0); if (onLand) onLand(); }
    lift(true);
    ends.drop();
    q = quatNorm(turn);
    open = 1;
    off = [0, 0];
    const linked = face;
    face = home = frameFace = frontFace(name, quatToMat(q));
    if (!eye || !painter()) return;
    flies = true;
    frameFace = linked;
    fly = createFly({ q, eye });
    face = nearestFace(name, fly.eye, quatToMat(q));
  }
  function settleAt(x, y, z) {
    frame = frameOfFace(name, frameFace);
    camera.setView(x, y, z);
    changedView();
    onChange();
  }

  const fadeOf = (dz) => 1 - clamp((Math.abs(dz) - 1.2) / 1.6, 0, 1); // pictures that are much too small or too big by now
  const first = (some, list) => [...new Set([...some, ...list])]; // the most needed pictures are made first
  // Which pictures are needed now: [{ tag, at, list }]
  function wanted(M) {
    if (flight && flight.to.view) { // far away: where it starts and where it ends
      return [
        { tag: TAGS.here, at: windowAt(flight.from.view, 0), list: flight.needs, ms: 2 },
        { tag: TAGS.there, at: { ...windowAt(flight.to.view, 0), x: 0, y: 0 }, list: first([0], facesSeen(M, false)), ms: 6 },
      ];
    }
    if (flight && flight.to.open === 0 && flight.from.open < 0.5) return [{ tag: TAGS.here, at: windowAt(camera.getCoords(), 0), list: flight.waits ? [face] : first(flight.needs, facesSeen(M, false)) }];
    // Opening, what is on the page already makes the first picture of the wall in front, and a wider one follows.
    // Closing, the pictures stay, for the flat canvas itself comes onto the wall.
    if (flight && flight.to.open === 1 && !layers.get(name, face)) return [{ tag: TAGS.here, at: windowAt(camera.getCoords(), 0), list: [face] }];
    const at = windowAt(camera.getCoords(), 1, !flight && performance.now() - movedAt >= REST_MS);
    return [{ tag: TAGS.here, at, list: first([face], facesSeen(M, !flight || flight.to.open > 0)) }];
  }

  function draw(ctx, vw, vh, dpr, now) {
    if (!flight) followView();
    const step = advance(now);
    if (!on) return false;
    seen = camera.getCoords();
    if (onTurn) onTurn(q);
    const l = look();
    let more = Boolean(step);
    if (ends.startFace >= 0 && layers.get(name, ends.startFace)) ends.fadeStart(now);
    const jobs = wanted(l.M);
    jobs.forEach(({ tag, at, list, ms = (step ? PAINT_MS : STILL_MS) / jobs.length }) => {
      if (layers.prepare(name, list, at, { fine: face, budgetMs: ms, tag, ...many() })) more = true;
    });
    const sets = (f) => [...new Set(jobs.map((j) => j.tag))].flatMap((tag) => {
      const set = layers.get(name, f, tag);
      if (!set || !set.sheets) return [];
      const alpha = fadeOf(set.z - l.view.z);
      return alpha > 0 ? [{ set, alpha }] : [];
    });
    const inside = extra ? extra.paint({ ...frameOf(l), vw, vh, now, filter: getFilter() }) : null;
    const gl = painter();
    const inks = (f) => ends.on(f).map((ink) => ({ ...ink, alpha: ink.alpha * fadeOf(Math.log2(ink.zoom) - l.view.z) }));
    if (scene.paint(ctx, l, { dpr, now, vw, vh, sets, inks, inside, lit, scale: gl && gl.soft && step ? dpr * DRAFT : dpr })) more = true;
    if (step && step.next !== undefined) { finish(step.next); return on; }
    return more;
  }

  const frameOf = (l) => {
    const m = [0, 3, 6].map((i) => dot(l.M.slice(i, i + 3), l.mid));
    return { name, body: bodyOf(name).name, cx: l.cx, cy: l.cy, px: l.k * FACE_UNIT, wall: l.wall, M: l.M, q, mid: l.mid, at: { x: m[0], y: m[1], d: m[2] }, look: l, fade: 1 - ends.strength };
  };

  return {
    get isOn() { return on; },
    get isFree() { return on && !(flight && flight.landing); },
    get focus() { return on ? name : null; }, // the shape around the person
    get flies() { return flies && this.isFree; },
    get face() { return face; },
    get flying() { return Boolean(flight); },
    get landing() { return Boolean(flight && flight.landing); },
    get turn() { return q; },
    get open() { return open; },
    get dark() { return renderer.sampleLuminance(renderer.size.vw / 2, renderer.size.vh / 2) < 0.45; },
    frame: () => frameOf(look()),
    setFree, land, turnTo, goOrigin, rotate, release, pan, lookAround, step,
    steer(dir, fast) { if (fly && flies) { fly.steer(dir, fast); redraw(); } },
    // Fly: in front of the face it is closest to, with the volume in the middle
    comeBack() { this.show(face); },
    goBack() { land(home); },
    // Stays open, but brings a face to the front
    show(to) { if (on && !(flight && flight.landing)) { frameFace = to; travel({ q: tilted(name, to), open: 1, frame: frameOfFace(name, to) }, OPEN_MS); } },
    faceAt(sx, sy) { return scene.faceAt(look(), sx, sy); },
    setLit(f) { if (f !== lit) { lit = f; redraw(); } },
    setExtra(e) { extra = e; },
    hold() { inertia = zoomGoal = null; if (fly) fly.stop(); }, // stands still while somebody paints
    touch: redraw,
    forgetCard: scene.forget,
    zoom(factor, sx, sy, instant = false, isNew = false) {
      if (!on || flight) return;
      const from = zoomGoal ? zoomGoal.z : camera.z;
      const z = from + Math.log2(factor);
      if (!flies && factor < 1 && camera.z <= Z_MIN + 0.003 && onPastEnd) { onPastEnd(factor, isNew); return isNew; }
      if (instant) { zoomGoal = null; zoomTo(clamp(z, Z_MIN, Z_MAX), sx, sy); } else { zoomGoal = { z: clamp(z, Z_MIN, Z_MAX), sx, sy }; moved(); }
    },
    // Looks at a drawing in the air the way its artist did.
    lookAt(solid, turn, { x, y, z, d, eye }) {
      openUp(solid, turn, eye);
      mid = planeToSpace(quatToMat(q), x, y, d);
      frameFace = 0; // as in middleOf
      const { U, V } = getShape(name).faces[0];
      const { vw, vh } = renderer.size;
      settleAt(dot(U, mid), dot(V, mid), z - Math.log2(volumeSize(name, vw, vh, 1, room()).lens));
    },
    // The view of a link: turned like this, with X, Y in the middle
    openAt(solid, turn, { x, y, z, eye }) {
      openUp(solid, turn, eye);
      mid = middleOf(name, x, y);
      settleAt(x, y, z);
    },
    // What a link needs to show the same again, in Fly with `eye`: { solid, face, turn, x, y, z }, or { solid, view, x, y, z } for a look at a drawing
    // in the air away from the middle. In Fly the face is the one 3D drawings of other places are lined up with; the nearest one follows from the eye.
    get place() {
      const { x, y } = pivotOf();
      const { z } = camera;
      const eye = flies ? fly.eye : undefined;
      const at = middleOf(name, x, y);
      if (Math.hypot(...at.map((v, i) => v - mid[i])) * zoom() < 2) return { solid: name, face: flies ? frameFace : face, turn: q, x, y, z, eye };
      const p = spaceToPlane(quatToMat(q), mid);
      return { solid: name, view: { r: q, d: p[2] }, x: p[0], y: p[1], z: Math.log2(look().k), eye };
    },
    // Makes the pictures of the walls around this one before somebody asks for them.
    warm() {
      if (on || warming || solidState.rootId == null) return;
      const started = performance.now();
      const step = () => {
        warming = 0;
        if (on || performance.now() - started > 2500) return;
        name = solidState.solid;
        off = findMiddle(renderer.getStrokesInSight() || []);
        const at = windowAt(camera.getCoords(), 0);
        if (extra) extra.warm(middleOf(name, at.x, at.y), zoom());
        const here = solidState.faceIndex;
        const strokes = renderer.getStrokesInSight();
        if (strokes && !layers.get(name, here)) layers.give(name, here, at, strokes, many().most, inSight());
        const M = quatToMat(tilted(name, here));
        const list = getShape(name).faces.filter((f) => facingOf(f, M) > 0.2).map((f) => f.index);
        if (layers.prepare(name, [here, ...list.filter((f) => f !== here)], at, { fine: here, budgetMs: 4, ...many() })) warming = setTimeout(step, 20);
      };
      step();
      keepAWhile();
    },
    resize() { bars = null; ends.forget(); if (on) moved(); },
    refit() { bars = null; if (on) redraw(); },
    leaveNow() {
      ends.dropMelt();
      if (!on) return;
      solidState.setSolid(name, null, face);
      solidState.saveCamera(camera);
      renderer.setCanvasId(solidState.activeSheetId()); // or drawings of this face would end up on the one from before
      close();
    },
    markStale() { layers.markStale(); },
    filterChanged(hide) { ends.forget(); layers.refresh(hide); if (on) moved(); },
    onLiveEvent(type, sid, p) {
      if (type === 'remove' || type === 'flags') ends.forget();
      layers.onLiveEvent(type, sid, p);
      if (on) redraw();
    },
    destroy() { if (on) close(); clearTimeout(warming); clearTimeout(idle); ends.dropMelt(); layers.clear(); },
  };
}
