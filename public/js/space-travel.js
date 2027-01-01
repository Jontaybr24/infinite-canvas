// Into a space and out again. Its front face is exactly as large inside as it is seen from outside (goInside), so
// zooming in on it or tapping it goes on without a jump: a picture of the screen stays until the inside is there.

import { ZOOM_MAX } from './camera.js';
import { FACE_UNIT } from '../shared/space-layout.js';
import { SPACE_PX, goInside, goOutside, radiusAt } from '../shared/spaces.js';

const ENTER = 0.85; // of the shorter side of the screen: a space this large is entered while zooming in,
const FETCH = 0.3; // and from here on it is fetched
const OUTSIDE = 0.45; // as large it is after leaving
const GLIDE_MS = 420;
const COVER_MS = 1200; // longest wait for the drawings inside
const KEEP_MS = 4000;

// `open(canvas, { solid, face, view })` shows another canvas
export function createSpaceTravel({ camera, renderer, spaces, fetchCanvas, open, isBusy = () => false, onMove = () => {}, toast = () => {} }) {
  let going = false;
  let paused = false;
  let lastZ = camera.z;
  const kept = new Map(); // canvas id -> { at, answer }

  function get(id) {
    const old = kept.get(id);
    if (old && performance.now() - old.at < KEEP_MS) return old.answer;
    const answer = fetchCanvas(id).then((res) => (res.ok && res.data ? res.data.canvas : null)).catch(() => undefined); // null: gone, undefined: no connection
    kept.set(id, { at: performance.now(), answer });
    if (kept.size > 6) kept.delete(kept.keys().next().value);
    return answer;
  }
  async function getNow(id) {
    const canvas = await get(id);
    if (!canvas) { kept.delete(id); toast(canvas === null ? 'This space is not here anymore.' : 'No connection. Please try again.'); }
    return canvas || null;
  }

  // The screen as it is, until the next canvas has its drawings
  function cover() {
    const from = renderer.canvasEl;
    const el = Object.assign(document.createElement('canvas'), { width: from.width, height: from.height, className: 'stage-cover' });
    el.getContext('2d').drawImage(from, 0, 0);
    el.setAttribute('aria-hidden', 'true');
    from.after(el);
    const began = performance.now();
    return () => {
      const at = camera.getCoords();
      const wait = () => {
        const moved = Math.abs(camera.z - at.z) > 0.02 || Math.hypot(camera.x - at.x, camera.y - at.y) * camera.zoom > 4;
        if (!moved && performance.now() - began < COVER_MS && (performance.now() - began < 120 || !renderer.isSettled())) { requestAnimationFrame(wait); return; }
        el.classList.add('gone');
        setTimeout(() => el.remove(), 260);
      };
      wait();
    };
  }

  const sizeFor = (share) => { const { vw, vh } = renderer.size; return Math.log2((Math.min(vw, vh) * share) / SPACE_PX); };
  const glide = (v) => new Promise((done) => {
    let last = null;
    const check = () => { const now = `${camera.x}|${camera.y}|${camera.z}`; if (now === last) { done(); return; } last = now; setTimeout(check, 50); };
    camera.animateTo(v.x, v.y, v.z, { durationMs: GLIDE_MS, onFrame() { renderer.scheduleDraw(true); onMove(); } });
    setTimeout(check, 50);
  });

  async function enter(space, { fly = true } = {}) {
    if (going) return;
    going = true;
    try {
      get(space.home);
      if (fly) await glide({ x: space.x, y: space.y, z: Math.min(Math.log2(ZOOM_MAX), space.z + sizeFor(ENTER)) });
      const canvas = await getNow(space.home);
      if (!canvas) { spaces.load(); return; }
      const uncover = cover();
      toast(''); // what was said about it outside
      open(canvas, { solid: space.solid, face: spaces.frontOf(space), view: goInside(camera.getCoords(), space) });
      uncover();
    } finally { going = false; lastZ = camera.z; }
  }

  // Out to where it lies: the big canvas, or the space around it
  async function leave(words = '') {
    const { here } = spaces;
    if (going || !here) return;
    going = true;
    try {
      const outer = here.trail.at(-1)?.home ?? here.main;
      const canvas = await getNow(outer) || (outer === here.main ? null : await getNow(here.main));
      if (!canvas) return;
      const uncover = cover();
      spaces.keepFace();
      const isPlaced = here.outer !== null && canvas.id === outer;
      const { vw, vh } = renderer.size;
      const px = 2 * FACE_UNIT * camera.zoom;
      const around = { x: isPlaced ? here.x : 0, y: isPlaced ? here.y : 0, z: isPlaced ? Math.min(Math.log2(ZOOM_MAX), here.z + sizeFor(OUTSIDE)) : 0 };
      const isNear = isPlaced && px > Math.min(vw, vh) * 0.3 && px < Math.min(vw, vh) * 5 && Math.hypot(camera.x, camera.y) < FACE_UNIT * 1.5;
      open(canvas, { solid: isPlaced ? here.on : 'flat', face: isPlaced ? here.face : 0, view: isNear ? goOutside(camera.getCoords(), here) : around });
      uncover();
      if (isNear) await glide(around);
      if (words) toast(words);
    } finally { going = false; lastZ = camera.z; }
  }

  return {
    enter,
    leave,
    get isInside() { return Boolean(spaces.here); },
    // To any space by the id of its canvas, or to a canvas of the same site; false when it is not there
    async goTo(home, view = null) {
      if (going) return false;
      going = true;
      try {
        const canvas = await getNow(home);
        if (!canvas) return false;
        const uncover = cover();
        open(canvas, { solid: canvas.space?.solid ?? 'flat', face: 0, view: { x: 0, y: 0, z: Math.log2(Math.min(renderer.size.vw, renderer.size.vh) * ENTER / (2 * FACE_UNIT)), ...view } });
        uncover();
        return true;
      } finally { going = false; lastZ = camera.z; }
    },
    forget() { kept.clear(); },
    setPaused(v) { paused = v; },
    // After every move of the flat canvas
    look() {
      const closer = camera.z > lastZ + 1e-6;
      lastZ = camera.z;
      if (!closer || going || paused || isBusy() || spaces.list.length === 0) return;
      const space = spaces.at(camera.x, camera.y);
      if (!space) return;
      const { vw, vh } = renderer.size;
      const px = 2 * radiusAt(space.z) * camera.zoom;
      if (px > Math.min(vw, vh) * FETCH) get(space.home);
      if (px >= Math.min(Math.min(vw, vh) * ENTER, 2 * radiusAt(space.z) * ZOOM_MAX * 0.98)) enter(space, { fly: false });
    },
  };
}
