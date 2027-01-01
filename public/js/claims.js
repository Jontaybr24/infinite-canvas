// The claimed spaces of the canvas on screen: who has which, their backgrounds and outlines on the flat canvas and
// on the walls of the volume, and what the person may draw or erase there. The server has the last word;
// asking here first saves people a drawing that would be refused. claim-mode.js claims, claim-panel.js edits.

import {
  backgroundColorAt, boxOf, boxesMeet, claimPoly, claimsAround, cornerDist, everyFace, gradientEnd, insidePoly, lineTouches, padIn3D, padOf,
} from '../shared/claims.js';
import { decodePoints, fromBase64 } from '../shared/codec.js';
import { parseSpaceKey } from '../shared/solids.js';
import { frontFace } from '../shared/space-layout.js';
import { placeInSpace, readDepths, viewBasis } from '../shared/space-math.js';
import { strokePoints } from './eraser.js';

const HUGE_PX = 2 ** 18; // a gradient this large on the screen is one color
const TINY_PX = 14; // so is one this small
const NEAR_BOX = 40; // px around the screen where lines are still painted
const MAX_PAINTED = 300; // backgrounds on one picture, the largest ones
const MAX_OUTLINED = 150;
const RELOAD_MS = 4000; // after news the pages ask again within this time, not all at once

// Keeps the part of a convex polygon inside a square of half size `half`; the browser is bad at huge numbers.
export function clipPoly(poly, half) {
  let out = poly;
  for (const [k, sign] of [[0, 1], [0, -1], [1, 1], [1, -1]]) {
    const inside = (p) => p[k] * sign <= half;
    out = out.flatMap((p, i) => {
      const next = out[(i + 1) % out.length];
      const list = inside(p) ? [p] : [];
      if (inside(p) !== inside(next)) {
        const t = (half * sign - p[k]) / (next[k] - p[k]);
        list.push([p[0] + (next[0] - p[0]) * t, p[1] + (next[1] - p[1]) * t]);
      }
      return list;
    });
  }
  return out;
}

const path = (ctx, poly) => { ctx.beginPath(); for (const [x, y] of poly) ctx.lineTo(x, y); ctx.closePath(); };

// Paints around (0, 0) of `ctx`, where X, Y = (ox, oy) is, `scale` pixels per unit and not further than `half` pixels.
// Without a face (-1) the background fills everything.
export function fillClaim(ctx, claim, face, { ox, oy, scale, half }) {
  const { bg } = claim;
  if (!bg) return;
  const all = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => [ox + (x * half) / scale, oy + (y * half) / scale]);
  const poly = clipPoly((face < 0 ? all : claimPoly(claim, face)).map(([x, y]) => [(x - ox) * scale, (y - oy) * scale]), half);
  if (poly.length < 3) return;
  const r = claim.r * scale;
  const cx = (claim.x - ox) * scale, cy = (claim.y - oy) * scale;
  const corner = cornerDist(claim.solid);
  if (bg.colors.length === 1) ctx.fillStyle = bg.colors[0];
  else if (r < TINY_PX) ctx.fillStyle = `rgb(${backgroundColorAt(bg, 0, 0, corner).map(Math.round).join(',')})`;
  else if (r > HUGE_PX) ctx.fillStyle = `rgb(${backgroundColorAt(bg, -cx / r, -cy / r, corner).map(Math.round).join(',')})`;
  else {
    const [ex, ey] = gradientEnd(bg, corner);
    const g = bg.type === 'radial' ? ctx.createRadialGradient(cx, cy, 0, cx, cy, corner * r)
      : ctx.createLinearGradient(cx - ex * r, cy - ey * r, cx + ex * r, cy + ey * r);
    bg.colors.forEach((c, i) => g.addColorStop(i / (bg.colors.length - 1), c));
    ctx.fillStyle = g;
  }
  path(ctx, poly);
  ctx.fill();
}

export function createClaims({ solidState, fetchClaims, onChange = () => {} }) {
  let list = [];
  let rootId = null;
  let asked = 0;
  let latest = null; // the newest answer on its way
  let waiting = false;
  let draft = null; // paints the place somebody is about to claim
  let later = 0;

  const on = (solid) => list.filter((c) => c.solid === solid);
  const near = (c, b) => boxesMeet(boxOf(c), b);
  const isMember = (c) => Boolean(c.role);
  function boxAround(pts, pad) {
    const b = { minx: Infinity, maxx: -Infinity, miny: Infinity, maxy: -Infinity };
    for (const { x, y } of pts) { b.minx = Math.min(b.minx, x - pad); b.maxx = Math.max(b.maxx, x + pad); b.miny = Math.min(b.miny, y - pad); b.maxy = Math.max(b.maxy, y + pad); }
    return b;
  }

  const placesOf = (some) => some.map((c) => `${c.id}|${c.solid}|${c.x}|${c.y}|${c.r}`).sort().join();
  function set(next) {
    const moved = placesOf(next) !== placesOf(list);
    list = next;
    onChange(moved); // false: only colors, people or names
  }

  function load(id = rootId) { latest = ask(id); return latest; }
  async function ask(id) {
    if (id !== rootId) { rootId = id; if (list.length > 0) set([]); }
    clearTimeout(later);
    later = 0;
    if (id == null) return;
    const mine = ++asked;
    waiting = true;
    const res = await fetchClaims(id).catch(() => null);
    if (mine !== asked) { await latest; return; }
    waiting = false;
    if (id === rootId && res && res.ok && res.data) set(res.data.claims);
  }

  // Claims a line touches on a face
  function touching(solid, face, pts, pad) {
    const some = on(solid);
    if (some.length === 0) return some;
    const box = boxAround(pts, pad);
    return some.filter((c) => near(c, box) && lineTouches(pts, pad, claimPoly(c, face)));
  }
  // Claims a 3D mark { pts, ox, oy, q, width, view } lies in
  function around(solid, raw) {
    const some = on(solid);
    if (some.length === 0) return some;
    const pts = decodePoints(fromBase64(raw.pts), raw.ox, raw.oy, raw.q);
    const { xyz } = placeInSpace(pts, raw.view, readDepths(raw.view, raw.q, pts.length));
    return claimsAround(some, xyz, padIn3D(raw), { anchor: raw.view.a, faces: [frontFace(solid, viewBasis(raw.view))] });
  }

  const viewOf = (camera, vw, vh) => ({ ox: camera.x, oy: camera.y, scale: camera.zoom, half: Math.max(vw, vh) / 2 + NEAR_BOX });
  const inSight = (camera, vw, vh) => {
    const w = (vw / 2 + NEAR_BOX) / camera.zoom, h = (vh / 2 + NEAR_BOX) / camera.zoom;
    const box = { minx: camera.x - w, maxx: camera.x + w, miny: camera.y - h, maxy: camera.y + h };
    return on(solidState.solid).filter((c) => near(c, box));
  };
  const largest = (some, n) => (some.length <= n ? some : some.sort((a, b) => b.r - a.r || a.id - b.id).slice(0, n));

  function paintNames(ctx, camera, vw, vh, top) {
    const at = viewOf(camera, vw, vh);
    ctx.save();
    ctx.translate(vw / 2, vh / 2);
    ctx.lineJoin = 'round';
    for (const c of largest(inSight(camera, vw, vh).filter((k) => k.r * 2 * at.scale >= 6), MAX_OUTLINED)) {
      const px = c.r * 2 * at.scale;
      const poly = clipPoly(claimPoly(c, solidState.faceIndex).map(([x, y]) => [(x - at.ox) * at.scale, (y - at.oy) * at.scale]), at.half);
      if (poly.length < 3) continue;
      path(ctx, poly);
      const color = isMember(c) ? '#0284c7' : '#64748b';
      for (const [style, width] of [['rgba(255, 255, 255, 0.75)', 3.5], [color, 1.5]]) { ctx.strokeStyle = style; ctx.lineWidth = width; ctx.stroke(); }
      if (px < 70) continue;
      // The name stays in sight while any of the space is
      const label = c.role === 'owner' ? 'My Space' : c.owner ? `${c.owner}'s Space` : 'Claimed Space';
      ctx.font = '600 12px system-ui, sans-serif';
      const w = ctx.measureText(label).width + 16;
      const y0 = Math.min(...poly.map((p) => p[1]));
      const corner = poly.filter((p) => p[1] < y0 + 2).reduce((m, p) => Math.min(m, p[0]), Infinity);
      const x = Math.max(12 - vw / 2, Math.min(vw / 2 - w - 12, corner + 6));
      const y = Math.max(top + 8 - vh / 2, y0 + 6);
      if (y > Math.max(...poly.map((p) => p[1])) - 24) continue;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.beginPath();
      ctx.roundRect(x, y, w, 22, 11);
      ctx.fill();
      ctx.fillStyle = isMember(c) ? '#075985' : '#334155';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + 8, y + 11.5);
    }
    ctx.restore();
  }

  return {
    load, on, touching, around, isMember,
    get list() { return list; },
    get own() { return list.find((c) => c.role === 'owner') || null; },
    // One claim as the server has just answered, or as it is being edited
    put(claim) { set([...list.filter((c) => c.id !== claim.id), claim]); },
    drop(id) { set(list.filter((c) => c.id !== id)); },
    // The server tells what changed for everybody. What it means for this person only the full list says.
    onNews(news, signedIn) {
      if (waiting) this.reloadSoon(); // that answer may be older than the news
      if (news?.gone) { this.drop(news.gone); return; }
      if (!news?.claim) { this.reloadSoon(); return; }
      const old = list.find((c) => c.id === news.claim.id);
      this.put({ ...news.claim, ...(old?.role ? { role: old.role } : {}), ...(old?.guests ? { guests: old.guests } : {}) });
      if (news.people && signedIn) this.reloadSoon();
    },
    reloadSoon() { if (!later) later = setTimeout(() => load(), 200 + Math.random() * RELOAD_MS); },
    setDraft(fn) { draft = fn; },

    // The claim that keeps the person from drawing `payload` on this face or in the air, or null
    refuses(payload) {
      if (list.length === 0) return null;
      const space = payload.view ? parseSpaceKey(payload.face) : null;
      const touched = space ? around(space.solid, payload)
        : touching(solidState.solid, solidState.faceIndex, decodePoints(fromBase64(payload.pts), payload.ox, payload.oy, payload.q), padOf(payload));
      return touched.find((c) => !isMember(c)) || null;
    },
    refusesAt(x, y) {
      return on(solidState.solid).find((c) => !isMember(c) && insidePoly(x, y, claimPoly(c, solidState.faceIndex))) || null;
    },
    // May the person erase this stroke of the canvas on screen because it lies in a space of theirs?
    mayErase(stroke) {
      return on(solidState.solid).some((c) => isMember(c) && near(c, stroke._bbox) && lineTouches(strokePoints(stroke), padOf(stroke), claimPoly(c, solidState.faceIndex)));
    },
    // The same for a mark in the air: `points` = [x, y, z, ...] of space
    mayEraseInAir: (solid, points, mark) => claimsAround(on(solid).filter(isMember), points, padIn3D(mark), { anchor: mark.anchor, faces: everyFace(solid) }).length > 0,

    paintBackgrounds(ctx, camera, vw, vh) {
      if (list.length === 0) return;
      const some = largest(inSight(camera, vw, vh).filter((c) => c.bg && c.r * camera.zoom > 1), MAX_PAINTED);
      if (some.length === 0) return;
      ctx.save();
      ctx.translate(vw / 2, vh / 2);
      for (const c of some) fillClaim(ctx, c, solidState.faceIndex, viewOf(camera, vw, vh));
      ctx.restore();
    },
    // On the small picture of a face, `span` units wide around 0, 0
    paintOnFace(ctx, solid, face, side, span) {
      ctx.save();
      ctx.translate(side / 2, side / 2);
      for (const c of on(solid)) fillClaim(ctx, c, face, { ox: 0, oy: 0, scale: side / span, half: side });
      ctx.restore();
    },
    // `top`: the height of the bar above the canvas
    paintOutlines(ctx, camera, vw, vh, top = 64) {
      if (list.length > 0) paintNames(ctx, camera, vw, vh, top);
      if (draft) draft(ctx, vw, vh);
    },
    // Color of a background at a spot of the canvas on screen, or null
    colorAt(x, y) {
      if (list.length === 0) return null;
      const c = on(solidState.solid).find((k) => k.bg && insidePoly(x, y, claimPoly(k, solidState.faceIndex)));
      return c ? backgroundColorAt(c.bg, (x - c.x) / c.r, (y - c.y) / c.r, cornerDist(c.solid)) : null;
    },
    // The volume turns around a space that fills a good part of the screen, so its walls close to its own body
    middle(solid, camera, vw, vh) {
      const min = Math.min(vw, vh);
      for (const c of on(solid)) {
        const size = c.r * 2 * camera.zoom;
        const off = [(c.x - camera.x) * camera.zoom, (c.y - camera.y) * camera.zoom];
        if (size > min * 0.2 && size < min * 2.5 && Math.hypot(...off) < Math.max(min * 0.16, size * 0.3)) return off;
      }
      return null;
    },
  };
}
