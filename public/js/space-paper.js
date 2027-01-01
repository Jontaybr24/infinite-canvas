// Paints the paper of a space: its color or gradient over a face, on the canvas, on the small picture that is seen
// from outside, and on the walls of the volume.

import { backgroundColorAt, cornerDist, gradientEnd } from '../shared/backgrounds.js';
import { getShape } from '../shared/space-layout.js';

const HUGE_PX = 2 ** 18; // a gradient this large on the screen is one color
const TINY_PX = 14; // so is one this small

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

export const facePoly = (solid, face, cx, cy, r) => getShape(solid).faces[face].poly.map(([u, v]) => [cx + u * r, cy + v * r]);
export const trace = (ctx, poly) => { ctx.beginPath(); for (const [x, y] of poly) ctx.lineTo(x, y); ctx.closePath(); };

// Around (0, 0) of `ctx` and not further than `half` pixels: the middle of the face is at (cx, cy), `r` is its inner
// radius in pixels. Without a face (-1) the paper fills everything.
export function paintPaper(ctx, { solid, bg }, face, { cx, cy, r, half }) {
  if (!bg) return;
  const poly = clipPoly(face < 0 ? [[-half, -half], [half, -half], [half, half], [-half, half]] : facePoly(solid, face, cx, cy, r), half);
  if (poly.length < 3) return;
  const corner = cornerDist(solid);
  const plain = (u, v) => `rgb(${backgroundColorAt(bg, u, v, corner).map(Math.round).join(',')})`;
  if (bg.colors.length === 1) ctx.fillStyle = bg.colors[0];
  else if (r < TINY_PX) ctx.fillStyle = plain(0, 0);
  else if (r > HUGE_PX) ctx.fillStyle = plain(-cx / r, -cy / r);
  else {
    const [ex, ey] = gradientEnd(bg, corner);
    const g = bg.type === 'radial' ? ctx.createRadialGradient(cx, cy, 0, cx, cy, corner * r)
      : ctx.createLinearGradient(cx - ex * r, cy - ey * r, cx + ex * r, cy + ey * r);
    bg.colors.forEach((c, i) => g.addColorStop(i / (bg.colors.length - 1), c));
    ctx.fillStyle = g;
  }
  trace(ctx, poly);
  ctx.fill();
}
