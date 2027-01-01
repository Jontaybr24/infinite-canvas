// What is in the spaces on a face, seen from outside: pictures of the faces that can be seen of each, made like those
// of All Shapes (face-textures.js), with the marks of the 3D brush as those faces show them. Loaded on first use.

import { FACE_UNIT, getShape } from '../shared/space-layout.js';
import { castMark } from './face-cast.js';
import { createFaceTextures } from './face-textures.js';
import { fetchFaceBatch, fetchFaceCast } from './net.js';
import { facesSeen, paintBody, reachOfBody } from './space-body.js';
import { paintPaper, trace } from './space-paper.js';
import { sheetKey } from '../shared/solids.js';

const BUDGET_MS = 6; // painting in one frame, all pictures together
const FINE_PX = 340; // a space this large on the screen gets the finer picture
const CARD_PX = 256; // pictures for the walls of the volume

const nameOf = (space) => `space-${space.id}`;
const airOf = (space) => space.sheets.find((s) => s.face === `${space.solid}-space`)?.id ?? null;
const sheetOf = (space, face) => (space.solid === 'flat' ? space.home : space.sheets.find((s) => s.face === sheetKey(space.solid, face))?.id ?? null);
const facesAt = (space, pose) => facesSeen(space.solid, { cx: 0, cy: 0, r: 1 }, pose).filter((f) => f.facing > 0).map((f) => f.face);

export function createSpacePictures({ getFilter, redraw }) {
  const known = new Map(); // name -> the space as it is now
  const cards = new Map(); // name -> { canvas, from, at, tex, gl }
  let calls = []; // requests of one moment become one
  let frame = 0;

  // 3D marks come with the strokes of the face they are seen on
  async function withAir(item) {
    let index = -1;
    const space = [...known.values()].find((s) => { index = getShape(s.solid).faces.findIndex((f) => sheetOf(s, f.index) === item.cid); return index >= 0; });
    const sheet = space && airOf(space);
    if (!sheet) return [];
    const res = await fetchFaceCast(sheet, { face: index, x: 0, y: 0, r: item.span / 2 });
    if (!res.ok) return [];
    const face = getShape(space.solid).faces[index];
    return res.data.strokes.flatMap((raw) => { try { return [castMark(raw, face, space.solid)]; } catch { return []; } });
  }
  async function askAll(mine) {
    try {
      const items = mine.flatMap((c) => c.items);
      const [res, ...air] = await Promise.all([fetchFaceBatch(items), ...items.map((it) => withAir(it).catch(() => []))]);
      if (res.ok) for (const found of res.data) found.extra = air[items.findIndex((it) => it.key === found.key)] || [];
      for (const c of mine) c.done(res.ok ? { ...res, data: res.data.filter((d) => c.items.some((it) => it.key === d.key)) } : res);
    } catch { for (const c of mine) c.done({ ok: false }); }
  }
  const ask = (items) => new Promise((done) => {
    calls.push({ items, done });
    if (calls.length === 1) queueMicrotask(() => { const mine = calls; calls = []; askAll(mine); });
  });

  const textures = createFaceTextures({
    onDirty: redraw,
    getNsfwEnabled: () => getFilter().hideFlagged,
    getMaxTime: () => getFilter().maxTimeMs,
    papers: {
      paintOnFace(ctx, name, face, side, span) {
        const space = known.get(name);
        if (!space) return;
        ctx.save();
        ctx.translate(side / 2, side / 2);
        paintPaper(ctx, space, face, { cx: 0, cy: 0, r: (FACE_UNIT * side) / span, half: side });
        ctx.restore();
      },
    },
    fetchFaceBatchFn: ask,
  });
  const sheets = { sheetIdFor: (name, face) => { const s = known.get(name); return s ? sheetOf(s, face) : null; } };
  const spanOf = (space, face = 0) => Math.max(...getShape(space.solid).faces[face].poly.map(([u, v]) => Math.hypot(u, v))); // half of a picture, in inner radii

  return {
    // Brings the pictures of these spaces up to date: [{ space, px, pose }], `px` of the real screen, `pose` from space-spin.js. More than one call a frame is fine.
    prepare(list, now) {
      const began = performance.now();
      let more = false;
      for (const { space, px, pose } of list) {
        const name = nameOf(space);
        const old = known.get(name);
        known.set(name, space);
        if (old && (JSON.stringify(old.bg) !== JSON.stringify(space.bg) || airOf(old) !== airOf(space))) { textures.repaint(); if (airOf(old) !== airOf(space)) for (const f of getShape(space.solid).faces) textures.markStale(sheetOf(space, f.index)); }
        // Faces nobody has drawn on are only paper
        const faces = facesAt(space, pose).filter((f) => space.solid === 'flat' || sheetOf(space, f) !== null);
        const left = Math.max(0, BUDGET_MS - (performance.now() - began));
        if (textures.prepareVisible({ name, faces: getShape(space.solid).faces }, faces, sheets, { unitPx: FACE_UNIT, hero: px > FINE_PX ? 0 : -1, now, budgetMs: left })) more = true;
      }
      if (more && !frame) frame = requestAnimationFrame(() => { frame = 0; redraw(); });
    },
    // What is drawn on a face that lies `at` a place (projectFace), inside `poly`
    paint(ctx, space, face, at, poly) {
      const e = textures.get(face, nameOf(space));
      if (!e || !e.painted) return false;
      const half = spanOf(space, face);
      ctx.save();
      trace(ctx, poly);
      ctx.clip();
      ctx.imageSmoothingQuality = 'medium';
      if (at.uy === 0 && at.vx === 0) ctx.drawImage(e.canvas, at.x - half * at.ux, at.y - half * at.vy, half * 2 * at.ux, half * 2 * at.vy);
      else { ctx.transform(at.ux, at.uy, at.vx, at.vy, at.x, at.y); ctx.drawImage(e.canvas, -half, -half, half * 2, half * 2); }
      ctx.restore();
      return true;
    },
    // The whole body, turned, as a bitmap and for the graphics card
    card(space, pose, gl = null) {
      const name = nameOf(space);
      const seen = facesAt(space, pose);
      const shown = seen.map((f) => textures.get(f, name)).filter((e) => e && e.painted);
      if (shown.length === 0 && seen.some((f) => sheetOf(space, f) !== null)) return null;
      const at = JSON.stringify([shown.map((e) => [e.side, e.version]), space.bg, airOf(space), pose.face]);
      const reach = reachOfBody(space.solid);
      let c = cards.get(name);
      if (!c || c.at !== at) {
        const canvas = c?.canvas ?? Object.assign(document.createElement('canvas'), { width: CARD_PX, height: CARD_PX });
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, CARD_PX, CARD_PX);
        ctx.save();
        ctx.translate(CARD_PX / 2, CARD_PX / 2);
        const edges = paintBody(ctx, space, { cx: 0, cy: 0, r: CARD_PX / 2 / reach }, { pose, half: CARD_PX, picture: (c2, face, place, poly) => this.paint(c2, space, face, place, poly) });
        if (space.solid !== 'flat') for (const poly of edges) { trace(ctx, poly); ctx.strokeStyle = '#64748b'; ctx.stroke(); }
        ctx.restore();
        if (c?.tex) c.gl.drop(c.tex);
        c = { canvas, at, tex: null, gl: null };
        cards.set(name, c);
      }
      if (gl && c.gl !== gl) { c.tex = gl.upload(c.canvas); c.gl = gl; }
      return { canvas: c.canvas, tex: c.tex, reach };
    },
    changed(space) { known.set(nameOf(space), space); for (const f of getShape(space.solid).faces) { const id = sheetOf(space, f.index); if (id !== null) textures.markStale(id); } },
    filterChanged() { const f = getFilter(); textures.setNsfwFilterEnabled(f.hideFlagged); textures.setMaxTime(f.maxTimeMs); cards.clear(); },
    forgetCard() { for (const c of cards.values()) { c.tex = null; c.gl = null; } },
    clear() { textures.freeAll(); known.clear(); for (const c of cards.values()) if (c.tex) c.gl.drop(c.tex); cards.clear(); },
  };
}
