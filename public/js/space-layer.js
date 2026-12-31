// The marks of the 3D brush around the shape that is being turned: loading, live changes, and own marks
// that are still on their way to the server. They belong to no face, so only the space view shows them.

import { decodePoints, drawZoomFromQ, fromBase64 } from '../shared/codec.js';
import { cutToShape } from '../shared/shape-bounds.js';
import { bodyOf } from '../shared/space-layout.js';
import { SPACE_UNIT, placeInSpace, readDepths } from '../shared/space-math.js';
import { fetchSpace } from './net.js';

const RETRY_MS = 1500;
const FADE_MS = 260;

// One mark, ready to paint. Positions are in units of SPACE_UNIT.
export function makeSpaceMark(raw, points, depths) {
  const { xyz, center, radius } = placeInSpace(points, raw.view, depths);
  const p3 = new Float64Array(xyz.length);
  const p = new Float32Array(points.length);
  for (let i = 0; i < xyz.length; i++) p3[i] = xyz[i] / SPACE_UNIT;
  for (let i = 0; i < points.length; i++) p[i] = points[i].p;
  return {
    id: raw.id,
    brush: raw.brush,
    color: raw.color,
    opacity: raw.opacity ?? 1,
    seed: raw.seed >>> 0,
    width3D: raw.width / SPACE_UNIT,
    drawZ: Math.log2(drawZoomFromQ(raw.q)),
    t: raw.t ?? null,
    f: raw.f || 0,
    p3,
    p,
    count: p.length,
    starts: null, // 1 where the line comes back into the volume, see insideOf()
    cx: center[0] / SPACE_UNIT,
    cy: center[1] / SPACE_UNIT,
    cz: center[2] / SPACE_UNIT,
    radius: radius / SPACE_UNIT,
    deep: Boolean(depths),
  };
}

// The part of a mark that lies in the volume around `mid` whose walls are `unit` away from it, both in units
// of SPACE_UNIT. The answer is kept until the volume has moved.
export function insideOf(m, name, mid, unit) {
  const { centerDist, radius } = bodyOf(name);
  const far = Math.hypot(m.cx - mid[0], m.cy - mid[1], m.cz - mid[2]);
  if (far + m.radius <= centerDist * unit) return m;
  if (far - m.radius > radius * unit) return null;
  const key = `${name}|${mid.join()}|${unit}`;
  if (m.cutKey !== key) {
    m.cutKey = key;
    m.cut = null; // the copy below must not hold on to the one before
    const cut = cutToShape(name, m.p3.map((v, i) => v - mid[i % 3]), m.p, unit);
    m.cut = cut ? { ...m, p3: cut.xyz.map((v, i) => v + mid[i % 3]), p: cut.p, starts: cut.starts, count: cut.p.length } : m;
  }
  return m.cut === m || m.cut.count > 0 ? m.cut : null;
}

function decodeMark(raw) {
  const points = decodePoints(fromBase64(raw.pts), raw.ox, raw.oy, raw.q);
  return makeSpaceMark(raw, points, readDepths(raw.view, raw.q, points.length));
}

export function createSpaceLayer({ sheetId, onChange }) {
  let marks = [];
  let lastKey = '';
  let loading = null; // AbortController of the request on its way
  let late = [];
  let retryTimer = 0;
  let version = 0;
  let live = false;

  function changed() {
    version++;
    onChange();
  }

  function add(raw) {
    if (marks.some((m) => m.id === raw.id)) return;
    try { marks.push(decodeMark(raw)); } catch { /* damaged stroke */ }
  }

  function apply(type, p) {
    if (type === 'stroke' && p.stroke && p.stroke.view) add(p.stroke);
    else if (type === 'remove') {
      const gone = new Set(p.ids);
      marks = marks.filter((m) => !gone.has(m.id));
    } else if (type === 'restore') p.strokes.forEach(add);
    else if (type === 'flags') {
      const f = new Map(p.updates.map((u) => [u.id, u.f || 0]));
      for (const m of marks) if (f.has(m.id)) m.f = f.get(m.id);
    }
  }

  // Loads what lies around `pivot`; asks again only when the camera has really moved on.
  function loadAround(pivot, dist) {
    const sid = sheetId();
    if (sid == null || loading) return;
    const level = Math.round(Math.log2(dist) * 2) / 2;
    const step = (2 ** level) * 0.75;
    const at = pivot.map((v) => Math.round(v / step) * step * SPACE_UNIT);
    const key = `${sid}|${level}|${at.join()}`;
    if (key === lastKey) return;
    lastKey = key;
    const ctl = new AbortController();
    loading = ctl;
    fetchSpace(sid, { x: at[0], y: at[1], z: at[2], dist: (2 ** level) * SPACE_UNIT }, ctl.signal).then((res) => {
      if (loading !== ctl) return;
      loading = null;
      const missed = late;
      late = [];
      if (!res.ok || !res.data) throw new Error('not loaded');
      const known = new Map(marks.map((m) => [m.id, m]));
      const own = marks.filter((m) => typeof m.id === 'string');
      marks = [];
      for (const raw of res.data.strokes) {
        const have = known.get(raw.id);
        if (have) { have.f = raw.f || 0; marks.push(have); } else add(raw);
      }
      marks.push(...own);
      for (const [type, p] of missed) apply(type, p);
      changed();
    }).catch(() => {
      if (ctl.signal.aborted) return;
      loading = null;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { if (live) { lastKey = ''; onChange(); } }, RETRY_MS);
    });
  }

  function clear() {
    if (loading) { loading.abort(); loading = null; }
    clearTimeout(retryTimer);
    marks = [];
    late = [];
    lastKey = '';
    version++;
  }

  return {
    get marks() { return marks; },
    get version() { return version; },
    // Everything around the place looked at is here (or there is nothing to load)
    get ready() { return sheetId() == null || (lastKey !== '' && !loading); },
    loadAround,
    start() { clear(); live = true; },
    stop() { clear(); live = false; },
    reload() { lastKey = ''; },
    onLiveEvent(type, sid, p) {
      if (!live || sid == null || sid !== sheetId() || !p) return;
      if (loading) late.push([type, p]);
      apply(type, p);
      changed();
    },
    // Fading out a refused mark; returns true while something still fades.
    tick(now) {
      let fading = false;
      for (let i = marks.length - 1; i >= 0; i--) {
        const m = marks[i];
        if (m.fadeAt == null) continue;
        m.fade = 1 - (now - m.fadeAt) / FADE_MS;
        if (m.fade <= 0) marks.splice(i, 1);
        fading = true;
      }
      if (fading) version++;
      return fading;
    },
    // Same names as in the flat view, so both kinds of marks are sent by the same code.
    addOptimistic(localId, raw) {
      if (!live) return;
      try { marks.push(decodeMark({ ...raw, id: localId })); } catch { return; }
      changed();
    },
    confirmOptimistic(localId, saved, sid = sheetId()) {
      const mine = marks.find((m) => m.id === localId);
      if (!mine) { if (live && sid === sheetId()) { add(saved); changed(); } return; }
      if (marks.some((m) => m.id === saved.id)) marks = marks.filter((m) => m !== mine);
      else { mine.id = saved.id; mine.t = saved.t ?? null; mine.f = saved.f || 0; mine.cutKey = ''; }
      changed();
    },
    rejectOptimistic(localId) {
      const mine = marks.find((m) => m.id === localId);
      if (mine) { mine.fadeAt = performance.now(); changed(); }
    },
    dropOptimistic(localId) {
      marks = marks.filter((m) => m.id !== localId);
      changed();
    },
  };
}
