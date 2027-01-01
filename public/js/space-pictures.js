// What is in the spaces on a face, seen from outside: a picture of the front face of each, made like those of
// All Shapes (face-textures.js), with the marks of the 3D brush as that face shows them. Loaded on first use.

import { FACE_UNIT, getShape } from '../shared/space-layout.js';
import { castMark } from './face-cast.js';
import { createFaceTextures } from './face-textures.js';
import { fetchFaceBatch, fetchFaceCast } from './net.js';
import { paintPaper, trace } from './space-paper.js';

const BUDGET_MS = 6; // painting in one frame, all pictures together
const FINE_PX = 340; // a space this large on the screen gets the finer picture
const CARD_PX = 256; // pictures for the walls of the volume

const nameOf = (space) => `space-${space.id}`;
const airOf = (space) => space.sheets.find((s) => s.face === `${space.solid}-space`)?.id ?? null;
const frontOf = (space) => (space.solid === 'flat' ? space.home : space.sheets.find((s) => s.face === `${space.solid}-front`)?.id ?? null);

export function createSpacePictures({ getFilter, redraw }) {
  const known = new Map(); // name -> the space as it is now
  const cards = new Map(); // name -> { canvas, from, at, tex, gl }
  let calls = []; // requests of one moment become one
  let frame = 0;

  // 3D marks come with the strokes of the face they are seen on
  async function withAir(item) {
    const space = [...known.values()].find((s) => frontOf(s) === item.cid);
    const sheet = space && airOf(space);
    if (!sheet) return [];
    const res = await fetchFaceCast(sheet, { face: 0, x: 0, y: 0, r: item.span / 2 });
    if (!res.ok) return [];
    const face = getShape(space.solid).faces[0];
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
  const sheets = { sheetIdFor: (name) => { const s = known.get(name); return s ? frontOf(s) : null; } };
  const spanOf = (space) => Math.max(...getShape(space.solid).faces[0].poly.map(([u, v]) => Math.hypot(u, v))); // half of a picture, in inner radii

  return {
    // Brings the pictures of these spaces up to date: [{ space, px }], `px` of the real screen. More than one call a frame is fine.
    prepare(list, now) {
      const began = performance.now();
      let more = false;
      for (const { space, px } of list) {
        const name = nameOf(space);
        const old = known.get(name);
        known.set(name, space);
        if (old && (JSON.stringify(old.bg) !== JSON.stringify(space.bg) || airOf(old) !== airOf(space))) { textures.repaint(); if (airOf(old) !== airOf(space)) textures.markStale(frontOf(space)); }
        const left = Math.max(0, BUDGET_MS - (performance.now() - began));
        if (textures.prepareVisible({ name, faces: getShape(space.solid).faces }, [0], sheets, { unitPx: FACE_UNIT, hero: px > FINE_PX ? 0 : -1, now, budgetMs: left })) more = true;
      }
      if (more && !frame) frame = requestAnimationFrame(() => { frame = 0; redraw(); });
    },
    // Around (0, 0) of `ctx`: the front face of the space with its middle at (cx, cy) and `r` pixels from there to its edge
    paint(ctx, space, { cx, cy, r }, poly) {
      const e = textures.get(0, nameOf(space));
      if (!e || !e.painted) return false;
      const half = r * spanOf(space);
      ctx.save();
      trace(ctx, poly);
      ctx.clip();
      ctx.imageSmoothingQuality = 'medium';
      ctx.drawImage(e.canvas, cx - half, cy - half, half * 2, half * 2);
      ctx.restore();
      return true;
    },
    // The front face alone, as a bitmap and for the graphics card
    card(space, gl = null) {
      const name = nameOf(space);
      const e = textures.get(0, name);
      if (!e || !e.painted) return null;
      let c = cards.get(name);
      if (!c || c.from !== e || c.at !== e.version) {
        const canvas = c?.canvas ?? Object.assign(document.createElement('canvas'), { width: CARD_PX, height: CARD_PX });
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, CARD_PX, CARD_PX);
        ctx.save();
        ctx.translate(CARD_PX / 2, CARD_PX / 2);
        const r = CARD_PX / 2 / spanOf(space);
        this.paint(ctx, space, { cx: 0, cy: 0, r }, getShape(space.solid).faces[0].poly.map(([u, v]) => [u * r, v * r]));
        ctx.restore();
        if (c?.tex) c.gl.drop(c.tex);
        c = { canvas, from: e, at: e.version, tex: null, gl: null };
        cards.set(name, c);
      }
      if (gl && c.gl !== gl) { c.tex = gl.upload(c.canvas); c.gl = gl; }
      return { canvas: c.canvas, tex: c.tex, reach: spanOf(space) };
    },
    changed(space) { known.set(nameOf(space), space); textures.markStale(frontOf(space)); },
    filterChanged() { const f = getFilter(); textures.setNsfwFilterEnabled(f.hideFlagged); textures.setMaxTime(f.maxTimeMs); cards.clear(); },
    forgetCard() { for (const c of cards.values()) { c.tex = null; c.gl = null; } },
    clear() { textures.freeAll(); known.clear(); for (const c of cards.values()) if (c.tex) c.gl.drop(c.tex); cards.clear(); },
  };
}
