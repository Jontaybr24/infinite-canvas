// Pictures that are filled instead of outlined. People hatch round parts, or dab them with a soft brush in
// several passes; what counts then is the area and not the single line.

import { parseHexRgb, sameInk } from './nsfw-features.js';

const HATCHES = 2; // fewer lines inside a ring mean something and stay
const MAX_AROUND = 150;
const near = (a, b) => Math.hypot(a.cx - b.cx, a.cy - b.cy);

// The drawing without the lines that only fill a ring, and these rings; null unless there are two of them
export function withoutHatching(feats) {
  const rings = feats.filter((f) => f.isRoundLobe && f.isClosed && !f.isWash && f.rCv < 0.25);
  const out = new Set();
  const hatched = new Set();
  for (const ring of rings) {
    const rx = ring.w * 0.5 * 1.3 + ring.width * 0.5;
    const ry = ring.h * 0.5 * 1.3 + ring.width * 0.5;
    const x = (ring.minx + ring.maxx) * 0.5;
    const y = (ring.miny + ring.maxy) * 0.5;
    const lines = feats.filter((f) => f !== ring && !f.isWash && !f.isRoundLobe && f.width <= ring.width * 2 && f.extent <= ring.extent * 1.4
      && f.extent >= ring.extent * 0.15 && f.pts.every((p) => ((p.x - x) / rx) ** 2 + ((p.y - y) / ry) ** 2 <= 1));
    if (lines.length < HATCHES || !lines.some((f) => f.extent >= ring.extent * 0.7)) continue;
    hatched.add(ring);
    for (const f of lines) out.add(f);
  }
  const [ring] = hatched;
  const isFlower = ring && feats.filter((f) => f.isRoundLobe && f.extent >= ring.extent * 0.5).length > 3;
  return hatched.size !== 2 || isFlower ? null : { lines: feats.filter((f) => !out.has(f)), hatched };
}

// Two hatched rings that touch, and one line that rises from the one and comes down on the other, as their
// strokes. Headphones, wheels and glasses have their round parts further apart.
export function findHatchedArch(feats, { lines, hatched }) {
  const [a, b] = hatched;
  const size = (a.extent + b.extent) * 0.5;
  const d = near(a, b);
  if (d > size * 1.2 || d < size * 0.5 || Math.min(a.extent, b.extent) < size * 0.75 || !sameInk(a.rec.color, b.rec.color)) return null;
  const [nx, ny] = [-(b.cy - a.cy) / d, (b.cx - a.cx) / d];
  const ends = (f) => [f.pts[0], f.pts[f.pts.length - 1]];
  const on = (p, ring) => ring.pts.some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= size * 0.2);
  for (const f of lines) {
    if (f === a || f === b || f.isWash || f.isDot || !sameInk(f.rec.color, a.rec.color) || f.pathLen < size * 2.2) continue;
    const [p, q] = ends(f);
    if (!(on(p, a) && on(q, b)) && !(on(p, b) && on(q, a))) continue;
    const high = f.pts.map((o) => (o.x - (a.cx + b.cx) / 2) * nx + (o.y - (a.cy + b.cy) / 2) * ny);
    const top = Math.max(...high.map(Math.abs));
    if (top < size * 1.3 || top > size * 4 || (Math.min(...high) < -size * 0.3 && Math.max(...high) > size * 0.3)) continue;
    const box = { minx: Math.min(a.minx, b.minx, f.minx), maxx: Math.max(a.maxx, b.maxx, f.maxx), miny: Math.min(a.miny, b.miny, f.miny), maxy: Math.max(a.maxy, b.maxy, f.maxy) };
    const pad = size * 0.25;
    return feats.filter((o) => o === a || o === b || o === f || (o.extent <= size * 1.2
      && o.minx >= box.minx - pad && o.maxx <= box.maxx + pad && o.miny >= box.miny - pad && o.maxy <= box.maxy + pad));
  }
  return null;
}

// How warm a color is: skin, pink and red, light or dark. Yellow, orange signs, grey and black are not.
function isFlesh(hex) {
  const rgb = parseHexRgb(hex);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return r >= 110 && r - g >= 25 && r - b >= 25 && b >= g * 0.4;
}

const brightness = (hex) => { const [r, g, b] = parseHexRgb(hex); return r * 0.3 + g * 0.59 + b * 0.11; };

// A round area without a hole, dabbed with a brush that is thick for its size
function isFilled(f) {
  const w = f.w + f.width;
  const h = f.h + f.width;
  return Math.max(w, h) <= Math.min(w, h) * 1.6 && f.width >= Math.max(w, h) * 0.3;
}

// Areas a soft or thick brush filled, passes over the same spot together: [{ cx, cy, r, color, feats }]
function spotsOf(feats) {
  const spots = [];
  for (const f of [...feats].sort((a, b) => b.extent + b.width - a.extent - a.width)) {
    if (!parseHexRgb(f.rec.color) || !isFilled(f)) continue;
    const w = f.w + f.width;
    const h = f.h + f.width;
    const spot = { cx: (f.minx + f.maxx) * 0.5, cy: (f.miny + f.maxy) * 0.5, r: (w + h) * 0.25, color: f.rec.color, feats: [f] };
    const same = spots.find((s) => sameInk(s.color, spot.color) && near(s, spot) <= s.r * 0.55 && spot.r >= s.r * 0.5);
    if (same) same.feats.push(f); else spots.push(spot);
  }
  return spots;
}

// Strokes by size and place, to ask what is around one
function placesOf(items) {
  const cells = new Map();
  const sizes = new Set();
  const size = (f) => Math.ceil(Math.log2(f.extent + f.width));
  for (const f of items) {
    const n = size(f);
    sizes.add(n);
    const cell = 2 ** n;
    const key = `${n} ${Math.floor(f.cx / cell)} ${Math.floor(f.cy / cell)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(f);
  }
  // Those with their middle in a box, from a thirtieth of the size of `like` up to one a little larger
  return (like, pad) => {
    const out = [];
    const top = size(like) + 1;
    for (let n = top - 6; n <= top; n++) {
      if (!sizes.has(n)) continue;
      const cell = 2 ** n;
      for (let x = Math.floor((like.minx - pad) / cell); x <= Math.floor((like.maxx + pad) / cell); x++) {
        for (let y = Math.floor((like.miny - pad) / cell); y <= Math.floor((like.maxy + pad) / cell); y++) {
          for (const f of cells.get(`${n} ${x} ${y}`) || []) {
            if (f.cx >= like.minx - pad && f.cx <= like.maxx + pad && f.cy >= like.miny - pad && f.cy <= like.maxy + pad) out.push(f);
          }
          if (out.length > MAX_AROUND) return null; // a crowd, no single drawing
        }
      }
    }
    return out;
  };
}

// Explicit drawings made of filled areas among all strokes: lists of their strokes
export function findFilled(items, focus = null) {
  const found = [];
  const used = new Set();
  let around = null;
  for (const f of items) {
    if (used.has(f) || !isFlesh(f.rec.color)) continue;
    const isDisc = (f.isWash || f.isDot) && isFilled(f);
    if (!isDisc && (!f.isClosed || f.isDot || f.isWash || f.pathLen < f.extent * 1.9)) continue;
    around ||= placesOf(items);
    const near = around(f, isDisc ? (f.extent + f.width) * 1.3 : 0);
    const hit = near && (isDisc ? findSoftPair(near) : findPointed(near));
    if (near && !focus) for (const o of near) o.letGo();
    if (!hit || hit.some((o) => used.has(o)) || (focus && !hit.some((o) => focus.has(o.id)))) continue;
    for (const o of hit) used.add(o);
    found.push(hit);
  }
  return found;
}

// Two discs of one size in a color of skin that touch, each with a smaller and darker spot near its middle.
// Returns their strokes or null.
function findSoftPair(feats) {
  const spots = spotsOf(feats);
  if (spots.length < 4 || spots.length > 40) return null;
  const discs = [];
  for (const s of spots) {
    if (!isFlesh(s.color) || !s.feats.some((f) => f.isWash || f.isDot)) continue;
    const inner = spots.filter((o) => o !== s && o.r <= s.r * 0.55 && near(o, s) <= s.r * 0.95);
    const tip = inner.find((o) => o.r >= s.r * 0.08 && near(o, s) <= s.r * 0.4 && isTip(o.color, s.color));
    if (tip && inner.length <= 3) discs.push({ ...s, inner });
  }
  for (let i = 0; i < discs.length; i++) {
    for (let k = i + 1; k < discs.length; k++) {
      const [a, b] = [discs[i], discs[k]];
      const r = (a.r + b.r) * 0.5;
      const d = near(a, b);
      if (!sameInk(a.color, b.color) || Math.abs(a.r - b.r) > r * 0.35 || d < r * 1.1 || d > r * 2.5) continue;
      // A third one like them makes a row of flowers or dots
      if (discs.some((c) => c !== a && c !== b && Math.abs(c.r - r) < r * 0.5 && Math.min(near(c, a), near(c, b)) < r * 4)) continue;
      return [...new Set([a, b].flatMap((s) => [...s.feats, ...s.inner.flatMap((o) => o.feats)]))];
    }
  }
  return null;
}

// Darker or redder than the skin around it, but no eye: black and white are none
function isTip(tip, skin) {
  const [r, g, b] = parseHexRgb(tip);
  const [, g2] = parseHexRgb(skin);
  return r - Math.max(g, b) >= 18 && r >= 60 && brightness(tip) < brightness(skin) - 8 && g < g2;
}

// Both sides bulge in the same place: the side of a cube does not
const isEven = ([a, b]) => Math.abs((a[1] - a[3]) / a[2] - (b[1] - b[3]) / b[2]) <= 0.45;

// Closed, and pointed at both ends of its long axis
export function axisOf(f) {
  if (!f.isClosed || f.isDot || f.isWash || f.pts.length < 16) return null;
  let far = null;
  for (const p of f.pts) for (const q of f.pts) {
    const len = Math.hypot(p.x - q.x, p.y - q.y);
    if (!far || len > far.len) far = { p, q, len };
  }
  const { p, q, len } = far;
  const ux = (q.x - p.x) / len;
  const uy = (q.y - p.y) / len;
  const wide = [0, 0, 0, 0, 0];
  const side = [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]];
  const ends = [0, 0];
  for (const o of f.pts) {
    const t = ((o.x - p.x) * ux + (o.y - p.y) * uy) / len;
    const v = (o.y - p.y) * ux - (o.x - p.x) * uy;
    const k = Math.min(4, Math.floor(t * 5));
    if (t < 0.1 || t > 0.9) ends[t < 0.5 ? 0 : 1] = Math.max(ends[t < 0.5 ? 0 : 1], Math.abs(v));
    side[v > 0 ? 1 : 0][k] = Math.max(side[v > 0 ? 1 : 0][k], Math.abs(v));
  }
  for (let k = 0; k < 5; k++) wide[k] = side[0][k] + side[1][k];
  const ratio = len / Math.max(wide[2], 1e-6);
  const even = Math.min(side[0][2], side[1][2]) >= wide[2] * 0.25;
  return ratio >= 1.6 && ratio <= 3.6 && even && Math.max(...ends) <= wide[2] * 0.32 && isEven(side) && wide[2] >= Math.max(wide[0], wide[4]) ? { p, ux, uy, len, wide: wide[2] } : null;
}

// A pointed shape in pink or red, filled with more of it, with a pink or red spot at one end and short lines
// along it. Veins of a leaf go to the sides and its stem goes on below; flames and fish have no such spot.
function findPointed(feats) {
  for (const f of feats) {
    if (!isFlesh(f.rec.color)) continue;
    const axis = axisOf(f);
    if (!axis) continue;
    const place = (x, y) => ({
      t: ((x - axis.p.x) * axis.ux + (y - axis.p.y) * axis.uy) / axis.len,
      v: ((y - axis.p.y) * axis.ux - (x - axis.p.x) * axis.uy) / axis.wide,
    });
    const isIn = (o) => o.pts.every((p) => { const { t, v } = place(p.x, p.y); return t > -0.06 && t < 1.06 && Math.abs(v) < 0.65; });
    const inside = feats.filter((o) => o !== f && isIn(o));
    const passes = feats.filter((o) => o !== f && !inside.includes(o) && o.extent > axis.len * 0.3
      && o.pts.some((p) => { const { t, v } = place(p.x, p.y); return t < -0.12 || t > 1.12 || Math.abs(v) > 0.85; })
      && o.pts.filter((p) => { const { t, v } = place(p.x, p.y); return t > 0.05 && t < 0.95 && Math.abs(v) < 0.4; }).length > o.pts.length * 0.3);
    if (passes.length > 0) continue; // a stem, a mast, a line through it
    const flesh = inside.filter((o) => isFlesh(o.rec.color));
    const spot = flesh.some((o) => {
      const { t, v } = place(o.cx, o.cy);
      return o.extent <= axis.len * 0.22 && Math.abs(v) < 0.2 && (t < 0.3 || t > 0.7) && !sameInk(o.rec.color, f.rec.color);
    });
    const along = inside.filter((o) => {
      if (isFlesh(o.rec.color) || o.width > axis.wide * 0.1) return false;
      const p = o.pts[0], q = o.pts[o.pts.length - 1];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      return len > axis.len * 0.08 && Math.abs((q.x - p.x) * axis.ux + (q.y - p.y) * axis.uy) > len * 0.8;
    });
    if (spot && flesh.length >= 2 && along.length >= 3 && along.length >= inside.length * 0.5) {
      return [f, ...feats.filter((o) => o !== f && o.extent < axis.len && o.pts.filter((p) => { const { t, v } = place(p.x, p.y); return t > -0.1 && t < 1.1 && Math.abs(v) < 0.65; }).length > o.pts.length * 0.4)];
    }
  }
  return null;
}
