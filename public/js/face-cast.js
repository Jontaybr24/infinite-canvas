// 3D drawings on the flat canvas: every mark in the air around a shape, and every Z-Axis line that starts
// on another face, is looked at straight through the face on screen and joins that face's own strokes.
// They are ordinary strokes for the tiles then, so zooming, Safe Mode, the time bar, the eraser and
// moderation all work with them. Nothing is stored twice: the picture is worked out from the 3D mark.

import { BRUSH_META_MAP } from '../shared/brushes/meta.js';
import { boxOf, boxesMeet, castOffset, claimPoly, claimsAround, lineTouches, padIn3D, padOf } from '../shared/claims.js';
import { decodePoints, fromBase64, measurePoints } from '../shared/codec.js';
import { parseSpaceKey, sheetKey } from '../shared/solids.js';
import { FACE_UNIT, getShape } from '../shared/space-layout.js';
import { placeInSpace, readDepths } from '../shared/space-math.js';
import { fetchFaceCast } from './net.js';

const RETRY_MS = 2000;
const SLICE_MS = 5; // longest piece of work before the screen gets its turn
const MAX_MARKS = 3000;
const FEW = 6; // so many new strokes are painted one by one, more of them together
const pause = () => new Promise((r) => { setTimeout(r, 0); });


const dot = (a, x, y, z) => a[0] * x + a[1] * y + a[2] * z;

// The same mark is another stroke on every face. The fraction keeps its place in time among the others.
export const castId = (id, face) => id + (face + 1) / 32;
export const sourceId = (id) => Math.floor(id);

function asStroke(src, face, pts) {
  const width = src.width;
  return {
    id: castId(src.id, face.index), brush: src.brush, color: src.color, opacity: src.opacity ?? 1, width, seed: src.seed >>> 0,
    ox: pts[0].x, oy: pts[0].y, q: src.q, t: src.t ?? null, f: src.f || 0,
    _pts: pts, _bbox: measurePoints(pts, width, BRUSH_META_MAP[src.brush]?.reach ?? 0.8),
  };
}

// A mark of the 3D brush as it is seen through a face.
export function castMark(raw, face, solid) {
  const pts = decodePoints(fromBase64(raw.pts), raw.ox, raw.oy, raw.q);
  const { xyz } = placeInSpace(pts, raw.view, readDepths(raw.view, raw.q, pts.length));
  const [dx, dy] = castOffset(solid, face.index, raw.view.a);
  return asStroke(raw, face, pts.map(({ p }, i) => ({
    x: dx + dot(face.U, xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2]), y: dy + dot(face.V, xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2]), p,
  })));
}

// A Z-Axis line of another face (see dive-layer.js): it runs from that face towards the center.
export function castDive(line, shape, face) {
  const from = shape.faces[line.face];
  const pts = Array.from({ length: line.count }, (_, i) => {
    const u = line.uv[i * 2] * FACE_UNIT, v = line.uv[i * 2 + 1] * FACE_UNIT;
    const depth = line.from + (line.to - line.from) * (line.count > 1 ? i / (line.count - 1) : 0);
    const at = [0, 1, 2].map((k) => from.c[k] * FACE_UNIT * (1 - depth) + u * from.U[k] + v * from.V[k]);
    return { x: dot(face.U, ...at), y: dot(face.V, ...at), p: 0.6 };
  });
  return asStroke({ ...line, width: line.width * FACE_UNIT }, face, pts);
}

// A claimed space shows what lies in its own body, but nothing that only passes in front of it or behind it.
export function isCovered(stroke, raw, face, claims) {
  const over = claims.filter((c) => boxesMeet(boxOf(c), stroke._bbox) && lineTouches(stroke._pts, padOf(stroke), claimPoly(c, face.index)));
  if (over.length === 0) return false;
  if (!raw.view) return true; // Z-Axis lines belong to their own face
  const pts = decodePoints(fromBase64(raw.pts), raw.ox, raw.oy, raw.q);
  const { xyz } = placeInSpace(pts, raw.view, readDepths(raw.view, raw.q, pts.length));
  return claimsAround(over, xyz, padIn3D(raw), { anchor: raw.view.a, faces: [face.index] }).length < over.length;
}

export function createFaceCast({ solidState, dives, tiles, onChange, claims = null, load = fetchFaceCast }) {
  let key = null; // the face the list is for
  let shape = null;
  let face = null;
  let sheet = null;
  let marks = new Map(); // id -> raw 3D stroke of `sheet`
  let all = false; // every mark of the sheet is here
  let region = '';
  let doubt = false; // after a lost connection only the server's answer counts
  let loading = null;
  let retryAt = 0;
  let list = new Map(); // cast id -> stroke on this face
  let made = new Map(); // everything worked out for this face so far
  let lines = null;
  let running = 0;
  let done = 0; // the last run that came to its end
  let covered = new Map(); // cast id -> is it hidden by a claimed space? Until the spaces change

  // Brings the strokes on the face in line with the marks and lines that are known now.
  async function refresh() {
    const run = ++running;
    const at = face;
    let since = performance.now();
    const next = new Map();
    const fresh = [];
    const flags = [];
    const keep = async (src, make) => {
      const id = castId(src.id, at.index);
      const anchor = String(src.view?.a ?? '');
      let s = made.get(id);
      if (!s || s._anchor !== anchor) {
        try { s = make(); } catch { return; /* damaged stroke */ }
        s._anchor = anchor;
        made.set(id, s);
        covered.delete(id);
      }
      if (taken.length > 0) {
        if (!covered.has(id)) covered.set(id, isCovered(s, src, at, taken));
        if (covered.get(id)) return;
      }
      next.set(id, s);
      const shown = list.get(id) === s;
      if (!shown) fresh.push(s);
      if (s.f !== (src.f || 0)) { if (shown) flags.push({ id, f: src.f || 0 }); else s.f = src.f || 0; }
      if (performance.now() - since > SLICE_MS) { await pause(); since = performance.now(); }
    };
    const own = shape;
    const taken = claims ? claims.on(own.name) : [];
    const from = lines;
    for (const raw of [...marks.values()]) { await keep(raw, () => castMark(raw, at, own.name)); if (run !== running) return; }
    for (const line of from || []) {
      if (line.face !== at.index) await keep(line, () => castDive(line, own, at));
      if (run !== running) return;
    }
    const gone = [...list].filter(([id, s]) => next.get(id) !== s).map(([id]) => id); // or shown at another place now
    for (const id of gone) if (!next.has(id) && !covered.get(id)) made.delete(id);
    list = next;
    for (const { id, f } of flags) next.get(id).f = f; // only now: a newer run may have taken over
    if (gone.length) tiles.applyRemove(gone, null);
    if (flags.length) tiles.applyFlags(flags, null);
    if (fresh.length > FEW) tiles.addStrokes(fresh); else for (const s of fresh) tiles.applyStroke(s, s._bbox);
    done = run;
    if (gone.length || flags.length || fresh.length) onChange();
  }

  function ask(view, vw, vh) {
    const span = Math.max(vw, vh) / view.zoom;
    const step = 2 ** Math.ceil(Math.log2(span));
    const x = Math.round(view.x / step * 2) * step / 2, y = Math.round(view.y / step * 2) * step / 2;
    const wanted = `${step}|${x}|${y}`;
    if (loading || all || wanted === region || performance.now() < retryAt) return;
    const at = { sheet, face };
    loading = at;
    load(sheet, { face: face.index, x, y, r: step }).then((res) => {
      if (loading !== at) return;
      loading = null;
      if (!res.ok || !res.data) throw new Error('not loaded');
      region = wanted;
      all = res.data.all;
      const known = marks;
      marks = new Map(res.data.strokes.map((s) => [s.id, s]));
      for (const [type, p] of at.late || []) apply(type, p);
      if (!all && !doubt) for (const [id, raw] of known) if (marks.size < MAX_MARKS && !marks.has(id)) marks.set(id, raw);
      doubt = false;
      refresh();
    }).catch(() => {
      if (loading === at) loading = null;
      retryAt = performance.now() + RETRY_MS;
      setTimeout(onChange, RETRY_MS + 20);
    });
  }

  function apply(type, p) {
    if (type === 'stroke' && p.stroke?.view) marks.set(p.stroke.id, p.stroke);
    else if (type === 'restore') { for (const s of p.strokes) if (s.view) marks.set(s.id, s); }
    else if (type === 'remove') for (const id of p.ids) marks.delete(id);
    else if (type === 'flags') for (const u of p.updates) { const raw = marks.get(u.id); if (raw) marks.set(u.id, { ...raw, f: u.f || 0 }); }
  }

  const blankOf = (solid, index) => (solidState.rootId == null ? null : `blank:${solidState.rootId}:${solid === 'flat' ? 'flat' : sheetKey(solid, index)}`);
  const activeId = () => solidState.activeSheetId() ?? blankOf(solidState.solid, solidState.faceIndex);

  function changesLines(solid, type, p) {
    if (solid === 'flat') return false;
    if (type === 'stroke') return Boolean(p.stroke?.dive);
    if (type === 'restore') return true;
    const ids = new Set(type === 'remove' ? p.ids : p.updates.map((u) => u.id));
    return dives.lines(solid).some((l) => ids.has(l.id));
  }

  return {
    // Tiles of a face nobody has drawn on are kept under this name
    blankId: () => blankOf(solidState.solid, solidState.faceIndex),
    // Called for every picture of the flat canvas: loads what is around, and turns to the face on screen.
    look(view, vw, vh) {
      const { solid, faceIndex } = solidState;
      const nextKey = `${solidState.rootId}|${solid}|${faceIndex}`;
      const nextSheet = solidState.spaceSheetId(solid);
      if (solidState.rootId == null) return;
      if (nextKey !== key || nextSheet !== sheet) {
        if (nextSheet !== sheet) { marks = new Map(); all = false; }
        if (nextKey !== key) { list = new Map(); made = new Map(); covered = new Map(); }
        key = nextKey;
        sheet = nextSheet;
        shape = getShape(solid);
        face = shape.faces[faceIndex];
        region = '';
        loading = null;
        lines = null;
        done = ++running;
        if (marks.size > 0) refresh();
      }
      if (solid !== 'flat') {
        dives.want(solid);
        const now = dives.lines(solid);
        if (now !== lines && (now.length > 0 || lines?.length > 0)) { lines = now; refresh(); }
      }
      if (sheet != null) ask(view, vw, vh);
    },
    // Strokes that belong into a tile of this canvas
    strokesFor: (canvasId) => (list.size > 0 && canvasId === activeId() ? list.values() : null),
    // Comes before the event reaches `dives`, which still knows what is about to go
    onLiveEvent(type, sheetId, p) {
      const place = solidState.placeOf(sheetId);
      const space = place ? null : parseSpaceKey(solidState.keyOfSheet(sheetId));
      const solid = space ? space.solid : place && place.solid;
      if (!solid || !p || (!space && !changesLines(solid, type, p))) return;
      if (space && sheetId === sheet) {
        apply(type, p);
        if (loading) (loading.late ||= []).push([type, p]);
        refresh();
      }
      // The other faces of the shape change too; their pictures are made again when somebody goes there
      getShape(solid).faces.forEach((f) => {
        const id = solidState.sheetIdFor(solid, f.index) ?? blankOf(solid, f.index);
        if (id !== activeId() && id !== sheetId) tiles.noteOtherSheet(id, null);
      });
      onChange();
    },
    reload() { region = ''; all = false; doubt = true; },
    // Marks may have got another place on the faces, and others are covered now
    claimsChanged() { if (shape) { covered = new Map(); loading = null; region = ''; all = false; doubt = true; refresh(); } },
    get size() { return list.size; },
    // All that is seen here has reached the tiles
    get isSettled() { return done === running && (sheet == null || (!loading && (all || region !== ''))); },
  };
}
