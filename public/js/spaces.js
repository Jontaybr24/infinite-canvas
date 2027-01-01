// The spaces of the canvas on screen: where they lie on its faces, what is seen of them from outside, and when the
// person is inside one, its paper and what they may do there. space-travel.js goes in and out, space-place.js
// places one, space-panel.js has the settings. The server has the last word on everything.

import { backgroundColorAt, cornerDist } from '../shared/backgrounds.js';
import { padOf } from '../shared/brushes/meta.js';
import { decodePoints, fromBase64 } from '../shared/codec.js';
import { pointInPoly } from '../shared/solids.js';
import { FACE_UNIT, getShape } from '../shared/space-layout.js';
import { footOf, isBehind, radiusAt, touchesSpace } from '../shared/spaces.js';
import { faceAt, paintBody, turnAt } from './space-body.js';
import { paintPaper, trace } from './space-paper.js';
import { createSpaceSpin } from './space-spin.js';
import { ownName } from './space-shapes.js';

const SMALLEST_PX = 4; // smaller spaces are not worth a dot
const PICTURE_PX = 40; // from here on a space shows what is in it,
const MAX_PICTURES = 12; // the largest ones
const MAX_OUTLINED = 200;
const NAMED_PX = 110;
const MARGIN = 40; // px around the screen where lines are still painted
const RELOAD_MS = 4000; // after news the pages ask again within this time, not all at once

export function createSpaces({ solidState, fetchSpaces, getFilter, redraw, onChange = () => {} }) {
  let list = [];
  let here = null; // the space the person is in, as GET /api/canvases/:id tells it
  let rootId = null;
  let asked = 0;
  let waiting = false;
  let later = 0;
  let draft = null; // paints the place somebody is about to choose
  let hidden = null; // the space that is being moved
  let pictures = null;
  let loading = null;
  let screen = { k: 1, side: 800 }; // as it was painted last

  const loadPictures = () => { loading ||= import('./space-pictures.js').then((m) => { pictures = m.createSpacePictures({ getFilter, redraw }); redraw(); }).catch(() => { loading = null; }); };
  const on = (solid, face) => list.filter((s) => s.on === solid && s.face === face && s.id !== hidden);
  const active = () => on(solidState.solid, solidState.faceIndex);
  const isMine = (s) => Boolean(s.role);

  const turnOf = (s) => (s.solid === 'flat' ? 0 : turnAt(radiusAt(s.z) * 2 * screen.k, screen.side));
  const spin = createSpaceSpin({ redraw, isCalm: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches });
  const poseOf = (s) => spin.poseOf(s, turnOf(s));
  const faceUnder = (s, x, y) => faceAt(s.solid, { cx: s.x, cy: s.y, r: radiusAt(s.z) }, poseOf(s), x, y);
  const atRest = (s) => ({ face: spin.frontOf(s), turn: 1, q: null });
  function set(next) { list = next; onChange(); }

  async function load(id = rootId) {
    clearTimeout(later);
    later = 0;
    if (id == null) return;
    const mine = ++asked;
    waiting = true;
    const res = await fetchSpaces(id).catch(() => null);
    if (mine !== asked) return;
    waiting = false;
    if (id === rootId && res && res.ok && res.data) set(res.data.spaces);
  }
  const reloadSoon = () => { if (!later) later = setTimeout(() => load(), 200 + Math.random() * RELOAD_MS); };

  function inSight(camera, vw, vh) {
    const w = (vw / 2 + MARGIN) / camera.zoom, h = (vh / 2 + MARGIN) / camera.zoom;
    return active().filter((s) => { const r = footOf(s); return Math.abs(s.x - camera.x) < w + r && Math.abs(s.y - camera.y) < h + r && radiusAt(s.z) * 2 * camera.zoom >= SMALLEST_PX; })
      .sort((a, b) => a.z - b.z || a.id - b.id).slice(0, MAX_OUTLINED);
  }

  function paintName(ctx, s, poly, top, vw, vh) {
    ctx.font = '600 12px system-ui, sans-serif';
    const label = s.role !== 'owner' ? s.name : `My ${ownName(s, list.filter((o) => o.role === 'owner'))}`;
    const w = ctx.measureText(label).width + 16;
    const y0 = Math.min(...poly.map((p) => p[1]));
    const corner = poly.filter((p) => p[1] < y0 + 2).reduce((m, p) => Math.min(m, p[0]), Infinity);
    const x = Math.max(12 - vw / 2, Math.min(vw / 2 - w - 12, corner + 6));
    const y = Math.max(top + 8 - vh / 2, y0 + 6);
    if (y > Math.max(...poly.map((p) => p[1])) - 24) return;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, 22, 11);
    ctx.fill();
    ctx.fillStyle = isMine(s) ? '#075985' : '#334155';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 8, y + 11.5);
  }

  return {
    load,
    get list() { return list; },
    get here() { return here; },
    get rootId() { return rootId; },
    // The canvas on screen is another one, or there is news about it
    setRoot(canvas) {
      const id = canvas ? canvas.id : null;
      here = canvas?.space ?? null;
      if (id !== rootId) { rootId = id; list = []; if (pictures) pictures.clear(); }
      load(id);
      onChange();
    },
    // Changes of the space the person is in, before the server has saved them
    editHere(change) { if (here) { here = { ...here, ...change }; onChange(); } },
    put(space) { set([...list.filter((s) => s.id !== space.id), space]); if (pictures) pictures.changed(space); },
    drop(id) { set(list.filter((s) => s.id !== id)); },
    // The server tells everybody the same. What it means for this person only the full list says.
    onNews(news) {
      if (waiting) reloadSoon(); // that answer may be older than the news
      if (news?.gone) { this.drop(news.gone); return; }
      if (!news?.space) { reloadSoon(); return; }
      const old = list.find((s) => s.id === news.space.id);
      if (old && news.touched && pictures) pictures.changed(news.space);
      const { role, draw, place } = old || {};
      set([...list.filter((s) => s !== old), { ...news.space, ...(role ? { role, draw, place } : {}) }]);
      if (!old) reloadSoon();
    },

    // The space at a spot of the face on screen, or null. `zoom`: only if a line drawn at that zoom would be in its way
    at(x, y, zoom = null) {
      return active().find((s) => {
        if (Math.hypot(x - s.x, y - s.y) > footOf(s) || (zoom !== null && isBehind(1 / (8 * zoom), s.z))) return false;
        return zoom !== null || faceUnder(s, x, y) !== null;
      }) || null;
    },
    // Takes hold of the space at a spot to turn it: { move(dx, dy), end() } in pixels of the screen, or null
    grab(x, y) {
      const s = this.graspable(x, y);
      return s && spin.grab(s, turnOf(s), radiusAt(s.z) * 2 * screen.k);
    },
    graspable(x, y) {
      const s = list.length > 0 && !draft ? this.at(x, y) : null;
      return s && radiusAt(s.z) * 2 * screen.k >= PICTURE_PX ? s : null;
    },
    frontOf: (s) => spin.frontOf(s),
    // Who comes out of a space sees the side they were on
    keepFace() { if (here && here.solid === solidState.solid) spin.show(here, solidState.faceIndex); },
    // The space a new mark would go across, or null. Marks of the 3D brush are never in the way.
    crossedBy(payload) {
      const some = payload.view ? [] : active().filter((s) => !isBehind(payload.q, s.z));
      if (some.length === 0) return null;
      const pts = decodePoints(fromBase64(payload.pts), payload.ox, payload.oy, payload.q);
      return some.find((s) => touchesSpace(pts, padOf(payload), s)) || null;
    },

    // ---- pictures ----
    paintPaper(ctx, camera, vw, vh) {
      if (!here?.bg || solidState.solid !== here.solid) return;
      ctx.save();
      ctx.translate(vw / 2, vh / 2);
      paintPaper(ctx, here, solidState.faceIndex, { cx: -camera.x * camera.zoom, cy: -camera.y * camera.zoom, r: FACE_UNIT * camera.zoom, half: Math.max(vw, vh) / 2 + MARGIN });
      ctx.restore();
    },
    // Over the drawings, because nothing but far larger paint goes on below a space. `top`: height of the bar above the canvas
    paint(ctx, camera, vw, vh, dpr, now, top = 64) {
      if (draft) draft(ctx, vw, vh);
      if (list.length === 0) return;
      const seen = inSight(camera, vw, vh);
      if (seen.length === 0) return;
      const k = camera.zoom;
      screen = { k, side: Math.min(vw, vh) };
      const sizeOf = (s) => radiusAt(s.z) * 2 * k;
      const shown = seen.filter((s) => sizeOf(s) >= PICTURE_PX).slice(0, MAX_PICTURES);
      if (shown.length > 0 && !pictures) loadPictures();
      if (pictures) pictures.prepare(shown.map((space) => ({ space, px: sizeOf(space) * dpr, pose: poseOf(space) })), now);
      const half = Math.max(vw, vh) / 2 + MARGIN;
      ctx.save();
      ctx.translate(vw / 2, vh / 2);
      ctx.lineJoin = 'round';
      for (const s of seen) {
        const at = { cx: (s.x - camera.x) * k, cy: (s.y - camera.y) * k, r: radiusAt(s.z) * k };
        const picture = shown.includes(s) && pictures ? (c, face, place, poly) => pictures.paint(c, s, face, place, poly) : null;
        const faces = paintBody(ctx, s, at, { pose: poseOf(s), half, picture });
        if (faces.length === 0) continue;
        for (const [style, width] of [['rgba(255, 255, 255, 0.8)', 3.5], [isMine(s) ? '#0284c7' : '#64748b', 1.5]]) for (const poly of faces) { trace(ctx, poly); ctx.strokeStyle = style; ctx.lineWidth = width; ctx.stroke(); }
        if (sizeOf(s) >= NAMED_PX) paintName(ctx, s, faces.flat(), top, vw, vh);
      }
      ctx.restore();
    },
    // The paper on the walls of the volume, or null
    paperFor: (solid) => (here?.bg && here.solid === solid ? here : null),
    // Spaces on a wall of the volume, `px(space)` wide each: [{ space, card() }]
    onWall(solid, face, px, dpr) {
      const some = on(solid, face).filter((s) => px(s) >= SMALLEST_PX).sort((a, b) => a.z - b.z).slice(0, MAX_PICTURES);
      if (some.length > 0 && !pictures) loadPictures();
      if (some.length > 0 && pictures) pictures.prepare(some.map((space) => ({ space, px: px(space) * dpr, pose: atRest(space) })), performance.now());
      return pictures ? some.map((space) => ({ space, card: (gl) => pictures.card(space, atRest(space), gl) })) : [];
    },
    forgetCard() { if (pictures) pictures.forgetCard(); },
    // Color of the paper, or of the one of a space, at a spot of the face on screen, or null
    colorAt(x, y) {
      const s = list.length > 0 ? this.at(x, y) : null;
      if (s) { const on = faceUnder(s, x, y); return s.bg ? backgroundColorAt(s.bg, on.u, on.v, cornerDist(s.solid)) : [248, 250, 252]; }
      if (!here?.bg || here.solid !== solidState.solid || !pointInPoly(x / FACE_UNIT, y / FACE_UNIT, getShape(here.solid).faces[solidState.faceIndex].poly)) return null;
      return backgroundColorAt(here.bg, x / FACE_UNIT, y / FACE_UNIT, cornerDist(here.solid));
    },
    filterChanged() { if (pictures) pictures.filterChanged(); },
    setDraft(fn) { draft = fn; redraw(); },
    hide(id) { hidden = id; redraw(); },
  };
}
