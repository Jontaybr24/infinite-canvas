// The volume: all canvases of a shape at once, seen from inside. Every wall shows its canvas at the X, Y and Z
// the person is at, so a turn to another face ends exactly at the same spot of that canvas. This file holds
// where the person looks and the flights: open (Free), turn to a face, back into a face, to the origin.
// volume-layers.js makes the pictures, volume-scene.js paints, volume-controls.js listens.

import { quatAxisAngle, quatMul, quatNorm, quatSlerp, quatToMat } from '../shared/solids.js';
import { FACE_UNIT, bodyOf, facing, frontFace, getShape, projectFace, tilted } from '../shared/space-layout.js';
import { planeToSpace } from '../shared/space-math.js';
import { glideView, middleDrawing, middleOf, volumeSize } from '../shared/volume-math.js';
import { Z_MAX, Z_MIN } from './camera.js';
import { createVolumeScene } from './volume-scene.js';

const OPEN_MS = 520;
const LAND_MS = 560;
const TURN_MS = 600;
const HOME_MS = 1150;
const WAIT_MS = 260; // a turn waits this long for the pictures it needs
const REST_MS = 220;
const PAINT_MS = 6; // of each frame, for pictures that are not ready yet
const STILL_MS = 13; // while nothing moves
const MELT_MS = 260;
const KEEP_MS = 30_000;
const TAGS = { here: '', there: 'to:' };
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function createVolumeView({ stageEl, camera, renderer, solidState, layers, dives, getFilter, claims = null, onChange, onLeave, onLand, onTurn = null, onMove = null, onPastEnd = null }) {
  const isHidden = (item) => {
    const { hideFlagged, maxTimeMs } = getFilter();
    return (hideFlagged && item.f > 0) || (maxTimeMs != null && item.t != null && item.t > maxTimeMs);
  };
  const scene = createVolumeScene({ dives, isHidden, claims });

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
  let zoomGoal = null; // { z, sx, sy }
  let cover = null; // the canvas as it was on the screen, until its own pictures are ready
  let seen = null; // the view of the canvas as this file left it
  let extra = null; // 3D brush: { paint(frame) -> { marks, over }, ready, warm(mid, zoom) }
  let melting = null;
  let movedAt = 0;
  let paintAt = 0;
  let lit = -1;
  let warming = 0;
  let idle = 0; // the pictures are given back some time after the volume was closed

  const redraw = () => renderer.scheduleDraw();
  const zoom = () => camera.zoom;
  const moved = () => { movedAt = performance.now(); redraw(); };
  const dropCover = () => { if (cover && cover.canvas) cover.canvas.width = 0; cover = null; };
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
    return {
      name, M: quatToMat(q), k: zoom() * size.lens, wall, open, pivot, view: camera.getCoords(),
      cx: vw / 2 + off[0] * size.lens, cy: vh / 2 + off[1] * size.lens + ((bars.top - bars.bottom) / 2) * open,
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
      ...pivotOf(view), z: view.z, half: (size.wall + far * (1 - goal)) / z, crop: ((Math.hypot(vw, vh) / 2 + far) * 1.1) / z,
      scale: size.lens * renderer.dpr, still,
    };
  }

  const facingOf = (f, M) => (name === 'flat' ? 1 : projectFace(f, M, 1, 0, 0, false).facing);
  const facesSeen = (M, all) => getShape(name).faces.filter((f) => all || facingOf(f, M) > 0.04).map((f) => f.index);
  const many = () => ({ most: getShape(name).faces.length > 8 ? 3 : 4 });

  // The drawing in the middle of the screen becomes the middle of the volume.
  function findMiddle(strokes) {
    const { vw, vh } = renderer.size;
    const min = Math.min(vw, vh);
    const claimed = claims && claims.middle(solidState.solid, camera, vw, vh);
    if (claimed) return claimed;
    const k = zoom();
    const items = strokes.filter((s) => s._bbox && !isHidden(s)).map((s) => ({
      z: -3 - Math.log2(s.q),
      box: { minx: (s._bbox.minx - camera.x) * k, maxx: (s._bbox.maxx - camera.x) * k, miny: (s._bbox.miny - camera.y) * k, maxy: (s._bbox.maxy - camera.y) * k },
    }));
    return middleDrawing(items, min * 0.16, min * 0.85);
  }

  function lift() {
    if (on) return;
    if (onLeave) onLeave();
    dropMelt();
    name = solidState.solid;
    face = home = solidState.faceIndex;
    q = facing(name, face);
    open = 0;
    bars = null;
    lit = -1;
    const { vw, vh } = renderer.size;
    camera.setView(camera.x, camera.y, camera.z); // a zoom that still glides would pull the walls away from the middle
    cover = { face, canvas: renderer.takeInk(), x: camera.x, y: camera.y, zoom: zoom(), vw, vh };
    const strokes = renderer.getStrokesInSight() || []; // of what was painted last, so after the line above
    off = findMiddle(strokes);
    const p = pivotOf();
    mid = middleOf(name, p.x, p.y);
    seen = camera.getCoords();
    if (strokes.length > 0) layers.give(name, face, windowAt(camera.getCoords(), 0), strokes);
    solidState.saveCamera(camera);
    dives.want(name);
    on = true;
    clearTimeout(idle);
    paintAt = performance.now();
    renderer.setLiftedRenderer(draw, true);
  }

  // `to`: { q, open, view, off, mid }, what is left out stays as it is
  function fly(to, ms, { landing = false, bump = 0, needs = [] } = {}) {
    inertia = zoomGoal = null;
    flight = {
      from: { q, open, view: camera.getCoords(), off, mid }, to, landing, bump, needs, asked: performance.now(), start: 0, ms: calm() ? 1 : ms, next: null,
    };
    moved();
    onChange();
  }

  function setFree() {
    const fresh = !on;
    lift();
    if (flight && flight.landing) { flight.next = 'free'; return; }
    if (fresh || open < 1) fly({ q: tilted(name, face), open: 1 }, OPEN_MS, { needs: [face] });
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
    const end = view ? [0, 0] : off;
    const p = { x: at.x + end[0] / 2 ** at.z, y: at.y + end[1] / 2 ** at.z };
    fly({ q: facing(name, face), open: 0, view, off: end, mid: middleOf(name, p.x, p.y) }, ms, { landing: true, bump, needs: view ? [from] : [from, face] });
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

  // The flat canvas takes over; the last picture of the volume melts into it.
  function finish(next) {
    const el = document.createElement('canvas');
    el.className = 'space-melt';
    el.width = stageEl.width;
    el.height = stageEl.height;
    el.getContext('2d').drawImage(stageEl, 0, 0);
    stageEl.after(el);
    melting = { el, timer: setTimeout(() => { el.classList.add('gone'); melting.timer = setTimeout(dropMelt, MELT_MS); }, 60) };
    close();
    if (onLand) onLand();
    if (next === 'free') setFree(); else if (next != null) turnTo(next);
  }
  function dropMelt() {
    if (!melting) return;
    clearTimeout(melting.timer);
    melting.el.remove();
    melting.el.width = 0;
    melting = null;
  }
  function close() {
    on = false;
    flight = inertia = zoomGoal = null;
    dropCover();
    renderer.setLiftedRenderer(null);
    keepAWhile();
    onChange();
  }

  function keepAWhile() { clearTimeout(idle); idle = setTimeout(() => { if (!on) layers.clear(); }, KEEP_MS); }

  function aim() {
    const next = frontFace(name, quatToMat(q));
    if (next === face) return;
    face = next;
    onChange();
  }

  function rotate(axis, angle) {
    if (!on || (flight && flight.landing)) return;
    if (flight) flight.to.q = null; // the hand is stronger than the flight
    inertia = null;
    q = quatNorm(quatMul(quatAxisAngle(...axis, angle), q));
    aim();
    moved();
  }
  function release(axis = null, speed = 0) {
    if (!calm() && axis && speed > 0.0004) inertia = { axis, speed: Math.min(speed, 0.0028) };
    redraw();
  }

  // Moves everything by pixels of the screen; the wall in front follows the hand exactly.
  function pan(dx, dy) {
    if (!on || flight) return;
    const l = look();
    const at = projectFace(getShape(name).faces[face], l.M, l.k, 0, 0, name === 'flat');
    const det = at.ux * at.vy - at.vx * at.uy;
    if (Math.abs(det) < l.k * l.k * 0.05) return;
    const { x, y, z } = camera.getCoords();
    const mx = -(dx * at.vy - dy * at.vx) / det, my = -(dy * at.ux - dx * at.uy) / det;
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
    const before = zoom();
    const { x, y } = camera.getCoords();
    // The middle of the volume stays where it is, then the spot under the pointer is brought back to it.
    const p = pivotOf();
    camera.setView(x, y, z);
    const f = zoom() / before;
    camera.setView(p.x - off[0] / zoom(), p.y - off[1] / zoom(), z);
    const l = look();
    pan((sx - l.cx) * (1 - f), (sy - l.cy) * (1 - f));
    changedView();
  }

  function advance(now) {
    const dt = Math.min(50, now - paintAt);
    paintAt = now;
    if (flight) {
      const { from, to, landing, bump, needs } = flight;
      if (!flight.start) {
        const at = windowAt(from.view, 0);
        const ready = (!extra || extra.ready !== false) && needs.every((f) => layers.ready(name, f, at));
        if (!ready && now - flight.asked < WAIT_MS && !calm()) return true;
        if (cover && layers.ready(name, cover.face, at)) { layers.get(name, cover.face).since = 0; dropCover(); } // looks the same, so no fading
        flight.start = now;
      }
      const t = Math.min(1, (now - flight.start) / flight.ms);
      const e = ease(t);
      if (to.q) q = quatNorm(quatSlerp(from.q, to.q, bump ? ease(clamp((t - 0.12) / 0.76, 0, 1)) : e));
      open = lerp(from.open, to.open, e);
      if (bump) open += (Math.max(bump, open) - open) * Math.sin(Math.PI * t);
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
      if (t >= 1) {
        const { next } = flight;
        flight = null;
        movedAt = now;
        dropCover();
        if (landing) return { next };
        aim();
        onChange();
      }
      return true;
    }
    let moving = false;
    if (inertia) {
      q = quatNorm(quatMul(quatAxisAngle(...inertia.axis, inertia.speed * dt), q));
      inertia.speed *= Math.exp(-dt / 480);
      if (inertia.speed < 0.00005) inertia = null;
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
    const closed = windowAt(camera.getCoords(), 0);
    if (flight && flight.to.open === 0 && flight.from.open < 0.5) return [{ tag: TAGS.here, at: closed, list: first(flight.needs, facesSeen(M, false)) }];
    const at = windowAt(camera.getCoords(), 1, !flight && performance.now() - movedAt >= REST_MS);
    const near = flight ? flight.needs : [];
    const list = facesSeen(M, !flight || flight.to.open > 0).filter((f) => !near.includes(f));
    return [...(near.length > 0 ? [{ tag: TAGS.here, at: closed, list: near }] : []), { tag: TAGS.here, at, list: first([face], list) }];
  }

  function draw(ctx, vw, vh, dpr, now) {
    if (!flight) followView();
    const step = advance(now);
    if (!on) return false;
    seen = camera.getCoords();
    if (onTurn) onTurn(q);
    const l = look();
    let more = Boolean(step);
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
    if (scene.paint(ctx, l, { dpr, now, sets, cover: cover && { ...cover, alpha: fadeOf(Math.log2(cover.zoom) - l.view.z) }, inside, lit })) more = true;
    if (step && step.next !== undefined) { finish(step.next); return on; }
    return more;
  }

  const frameOf = (l) => {
    const m = [0, 3, 6].map((i) => dot(l.M.slice(i, i + 3), mid));
    return { name, body: bodyOf(name).name, cx: l.cx, cy: l.cy, px: l.k * FACE_UNIT, wall: l.wall, M: l.M, q, mid, at: { x: m[0], y: m[1], d: m[2] } };
  };

  return {
    get isOn() { return on; },
    get isFree() { return on && !(flight && flight.landing); },
    get focus() { return on ? name : null; }, // the shape around the person
    get face() { return face; },
    get flying() { return Boolean(flight); },
    get landing() { return Boolean(flight && flight.landing); },
    get turn() { return q; },
    get open() { return open; },
    get dark() { return renderer.sampleLuminance(renderer.size.vw / 2, renderer.size.vh / 2) < 0.45; },
    frame: () => frameOf(look()),
    setFree, land, turnTo, goOrigin, rotate, release, pan,
    goBack() { land(home); },
    // Stays open, but brings a face to the front
    show(to) { if (on && !(flight && flight.landing)) fly({ q: tilted(name, to), open: 1 }, OPEN_MS); },
    faceAt(sx, sy) { return scene.faceAt(look(), sx, sy); },
    setLit(f) { if (f !== lit) { lit = f; redraw(); } },
    setExtra(e) { extra = e; },
    hold() { inertia = zoomGoal = null; }, // stands still while somebody paints
    touch: redraw,
    paintLevel: scene.paintLevel,
    zoom(factor, sx, sy, instant = false) {
      if (!on || flight) return;
      const from = zoomGoal ? zoomGoal.z : camera.z;
      const z = from + Math.log2(factor);
      if (factor < 1 && camera.z <= Z_MIN + 0.003 && onPastEnd) { onPastEnd(factor); return; }
      if (instant) { zoomGoal = null; zoomTo(clamp(z, Z_MIN, Z_MAX), sx, sy); } else { zoomGoal = { z: clamp(z, Z_MIN, Z_MAX), sx, sy }; moved(); }
    },
    // Looks at a drawing in the air the way its artist did.
    lookAt(solid, turn, { x, y, z, d }) {
      if (on) close();
      if (solidState.solid !== solid) { solidState.setSolid(solid, camera, 0); if (onLand) onLand(); }
      lift();
      q = quatNorm(turn);
      open = 1;
      off = [0, 0];
      dropCover();
      mid = planeToSpace(quatToMat(q), x, y, d);
      face = home = frontFace(name, quatToMat(q));
      const { U, V } = getShape(name).faces[0]; // see middleOf
      const { vw, vh } = renderer.size;
      camera.setView(dot(U, mid), dot(V, mid), z - Math.log2(volumeSize(name, vw, vh, 1, room()).lens));
      changedView();
      onChange();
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
        if (strokes && !layers.get(name, here)) layers.give(name, here, at, strokes);
        const M = quatToMat(tilted(name, here));
        const list = getShape(name).faces.filter((f) => facingOf(f, M) > 0.2).map((f) => f.index);
        if (layers.prepare(name, [here, ...list.filter((f) => f !== here)], at, { fine: here, budgetMs: 4, ...many() })) warming = setTimeout(step, 20);
      };
      step();
      keepAWhile();
    },
    resize() { bars = null; if (on) { dropCover(); moved(); } },
    refit() { bars = null; if (on) redraw(); },
    leaveNow() {
      dropMelt();
      if (!on) return;
      solidState.setSolid(name, null, face);
      solidState.saveCamera(camera);
      renderer.setCanvasId(solidState.activeSheetId()); // or drawings of this face would end up on the one from before
      close();
    },
    markStale() { layers.markStale(); },
    filterChanged(hide) { dropCover(); if (hide) dropMelt(); layers.refresh(hide); if (on) moved(); },
    onLiveEvent(type, sid, p) {
      if (type === 'remove' || type === 'flags') { dropCover(); dropMelt(); }
      layers.onLiveEvent(type, sid, p);
      if (on) redraw();
    },
    destroy() { if (on) close(); clearTimeout(warming); clearTimeout(idle); dropMelt(); layers.clear(); },
  };
}
