// Paints the dark space: stars, the shapes with the pictures on their faces, the Z-Axis lines inside
// them, their names, and the nested levels the 3D brush measures its depth with.

import { pointInPoly } from '../shared/solids.js';
import { silhouette } from '../shared/shape-bounds.js';
import { FACE_UNIT, bodyOf, getShape, lookRadius, onFace, projectFace, shapeScale, toScreen } from '../shared/space-layout.js';
import { solidDisplayName } from './solid-state.js';

const SPACE = '#060814';
const STARS = 230;
const EDGE = '186, 214, 255';

function makeStars(vw, vh, dpr) {
  const c = document.createElement('canvas');
  c.width = Math.ceil(vw * 1.12 * dpr);
  c.height = Math.ceil(vh * 1.12 * dpr);
  const ctx = c.getContext('2d', { alpha: false });
  ctx.fillStyle = SPACE;
  ctx.fillRect(0, 0, c.width, c.height);
  for (const [x, y, r, color] of [[0.24, 0.3, 0.55, 'rgba(56, 97, 251, 0.13)'], [0.8, 0.72, 0.5, 'rgba(147, 51, 234, 0.12)']]) {
    const g = ctx.createRadialGradient(x * c.width, y * c.height, 0, x * c.width, y * c.height, r * Math.max(c.width, c.height));
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(6, 8, 20, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, c.width, c.height);
  }
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < STARS; i++) {
    const big = rnd() ** 6;
    ctx.globalAlpha = 0.18 + rnd() * 0.6;
    ctx.fillStyle = rnd() < 0.8 ? '#dbe7ff' : '#d8b4fe';
    ctx.beginPath();
    ctx.arc(rnd() * c.width, rnd() * c.height, (0.5 + big * 1.3) * dpr, 0, 7);
    ctx.fill();
  }
  return c;
}

function makeGlow() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(128, 128, 60, 128, 128, 128);
  g.addColorStop(0, 'rgba(96, 165, 250, 0.3)');
  g.addColorStop(0.5, 'rgba(129, 140, 248, 0.09)');
  g.addColorStop(1, 'rgba(129, 140, 248, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return c;
}

// The last look at the canvas, and the same picture melting away at its edges: that one is laid over the
// face once the edges of the screen come into sight.
export function takeCover(stageEl, info) {
  const copy = (scale) => {
    const c = document.createElement('canvas');
    c.width = Math.ceil(stageEl.width * scale);
    c.height = Math.ceil(stageEl.height * scale);
    const ctx = c.getContext('2d');
    ctx.drawImage(stageEl, 0, 0, c.width, c.height);
    return [c, ctx];
  };
  const [canvas] = copy(1);
  const [faded, ctx] = copy(0.5);
  ctx.globalCompositeOperation = 'destination-in';
  for (const [x, y] of [[faded.width, 0], [0, faded.height]]) {
    const g = ctx.createLinearGradient(0, 0, x, y);
    for (const [at, a] of [[0, 0], [0.24, 1], [0.76, 1], [1, 0]]) g.addColorStop(at, `rgba(0, 0, 0, ${a})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, faded.width, faded.height);
  }
  return { ...info, canvas, faded, alpha: 1, soft: 1 };
}

export function createSpaceScene({ textures, dives, solidState, getFilter }) {
  let stars = null;
  let starsKey = '';
  let glow = null;

  const hidden = (item) => {
    const { hideFlagged, maxTimeMs } = getFilter();
    return (hideFlagged && item.f > 0) || (maxTimeMs != null && item.t != null && item.t > maxTimeMs);
  };

  function paintStars(ctx, vw, vh, dpr, cam) {
    const key = `${vw}x${vh}x${dpr}`;
    if (key !== starsKey) { stars = makeStars(vw, vh, dpr); starsKey = key; }
    const shift = (v, room) => Math.max(-room, Math.min(0, -room / 2 - v * 6)); // far away, so they hardly move
    ctx.drawImage(stars, shift(cam.x, vw * 0.12), shift(cam.y, vh * 0.12), vw * 1.12, vh * 1.12);
  }

  function outline(ctx, face, at, grow = 0) {
    ctx.beginPath();
    for (let i = 0; i < face.poly.length; i++) {
      const [u, v] = face.poly[i];
      const dx = u * at.ux + v * at.vx, dy = u * at.uy + v * at.vy;
      const k = grow ? 1 + grow / (Math.hypot(dx, dy) || 1) : 1;
      if (i === 0) ctx.moveTo(at.x + dx * k, at.y + dy * k);
      else ctx.lineTo(at.x + dx * k, at.y + dy * k);
    }
    ctx.closePath();
  }

  function paintPicture(ctx, tex, at, dpr) {
    const hs = tex.polyMaxR;
    ctx.setTransform(dpr * at.ux, dpr * at.uy, dpr * at.vx, dpr * at.vy, dpr * at.x, dpr * at.y);
    ctx.drawImage(tex.canvas, -hs, -hs, hs * 2, hs * 2);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // One shape. `glass` (0..1) lets the inside show through; `cover` is the last look at the canvas,
  // laid over its face while the person comes out of it or goes back in.
  function paintShape(ctx, name, { M, cam, bob = 0, dpr, vw, vh, now, hero = -1, glass = 0, cover = null, lit = 0, inside = null, budgetMs = 4 }) {
    const shape = getShape(name);
    const px = shapeScale(name) * cam.s;
    const [cx, cy] = toScreen(cam, vw, vh, cam.at[name][0], cam.at[name][1] + bob);
    const reach = shape.radius * px * 1.1;
    if (cx + reach < 0 || cx - reach > vw || cy + reach < 0 || cy - reach > vh) return false;

    if (lit > 0.01) {
      if (!glow) glow = makeGlow();
      const r = lookRadius(name) * cam.s * 1.7;
      ctx.globalAlpha = lit;
      ctx.drawImage(glow, cx - r, cy - r, r * 2, r * 2);
      ctx.globalAlpha = 1;
    }

    const flat = name === 'flat';
    const seen = [];
    const back = [];
    for (const face of shape.faces) {
      const at = projectFace(face, M, px, cx, cy, flat);
      if (at.facing > 0.008) seen.push({ face, at }); else if (at.facing < -0.008) back.push({ face, at });
    }
    const more = textures.prepareVisible(shape, seen.map((f) => f.face.index), solidState, {
      unitPx: FACE_UNIT, hero, now, budgetMs,
    });

    // Seen from behind: the empty back of the square, or the far walls of a shape made of glass
    if (flat || glass > 0.01) {
      for (const { face, at } of back) {
        outline(ctx, face, at);
        ctx.fillStyle = flat ? '#94a3b8' : `rgba(148, 163, 184, ${(0.1 * glass).toFixed(3)})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(${EDGE}, ${flat ? 0.5 : (0.3 * glass).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    // Nothing that is drawn in 3D leaves the shape into the space around it.
    const within = (paint) => {
      ctx.save();
      ctx.beginPath();
      silhouette(name, M).forEach(([x, y], i) => ctx[i === 0 ? 'moveTo' : 'lineTo'](cx + x * px, cy + y * px));
      ctx.closePath();
      ctx.clip();
      paint();
      ctx.restore();
    };
    if (inside && inside.behind) within(() => inside.behind(ctx));

    for (const { face, at } of seen) {
      const tex = textures.get(face.index, name, face.index === hero);
      ctx.save();
      outline(ctx, face, at, 0.6);
      ctx.clip();
      ctx.globalAlpha = 1 - glass * 0.62;
      if (tex) paintPicture(ctx, tex, at, dpr);
      if (cover && cover.name === name && cover.face === face.index && cover.soft > 0.01) {
        const k = 1 / cover.unitPx;
        ctx.setTransform(dpr * at.ux * k, dpr * at.uy * k, dpr * at.vx * k, dpr * at.vy * k, dpr * at.x, dpr * at.y);
        for (const [picture, alpha] of [[cover.faded, cover.soft], [cover.canvas, cover.alpha]]) {
          if (alpha < 0.01) continue;
          ctx.globalAlpha = alpha;
          ctx.drawImage(picture, -cover.vw / 2, -cover.vh / 2, cover.vw, cover.vh);
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      ctx.globalAlpha = 1;
      const shade = (1 - at.facing) * 0.42;
      if (shade > 0.01) { ctx.fillStyle = `rgba(6, 8, 20, ${shade.toFixed(3)})`; outline(ctx, face, at, 1); ctx.fill(); }
      ctx.restore();
      if (!cover || cover.alpha < 0.99) {
        outline(ctx, face, at);
        ctx.strokeStyle = `rgba(${EDGE}, 0.5)`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // Seen square-on a Z-Axis line lies on its own picture; it runs into the shape as that turns.
    const lines = dives.lines(name);
    if (lines.length > 0 && (!cover || cover.alpha < 0.5)) {
      within(() => {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const { face, at } of flat ? seen.concat(back) : seen) { // the square is a window from both sides
          const strength = Math.min(1, (Math.abs(at.facing) - 0.05) / 0.25);
          if (strength > 0.02) dives.paint(ctx, lines, face.index, at, px, strength, hidden);
        }
      });
    }
    if (inside && inside.front) within(() => inside.front(ctx));
    if (inside) inside.over(ctx);
    return more;
  }

  function paintName(ctx, name, M, cam, vw, vh, alpha, active) {
    if (alpha < 0.02) return;
    let low = 0; // the name keeps right below the shape, however it is turned
    for (const f of getShape(name).faces) {
      for (const [u, v] of f.poly) low = Math.max(low, M[3] * (f.c[0] + u * f.U[0] + v * f.V[0]) + M[4] * (f.c[1] + u * f.U[1] + v * f.V[1]) + M[5] * (f.c[2] + u * f.U[2] + v * f.V[2]));
    }
    const [cx, top] = toScreen(cam, vw, vh, cam.at[name][0], cam.at[name][1] + low * shapeScale(name) + 0.1);
    const count = getShape(name).faces.length;
    ctx.globalAlpha = alpha;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = active ? '#ffffff' : '#dbe4f5';
    const small = cam.s < 52;
    ctx.font = `600 ${small ? 11 : 13}px system-ui, sans-serif`;
    ctx.fillText(solidDisplayName(name), cx, top);
    if (!small) {
      ctx.fillStyle = '#9fb0cc';
      ctx.font = '12px system-ui, sans-serif';
      ctx.fillText(count === 1 ? '1 face' : `${count} faces`, cx, top + 17);
    }
    ctx.globalAlpha = 1;
  }

  // Edges of the nested copy of a shape that is `size` times as big as the shape itself.
  function paintLevel(ctx, name, M, px, x, y, size, color, width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    for (const face of bodyOf(name).faces) {
      outline(ctx, face, projectFace(face, M, px * size, x, y, false));
      ctx.stroke();
    }
  }

  // The face of a shape under a point of the screen, or -1.
  function faceAt(name, M, cam, vw, vh, sx, sy) {
    const px = shapeScale(name) * cam.s;
    const [cx, cy] = toScreen(cam, vw, vh, ...cam.at[name]);
    for (const face of getShape(name).faces) {
      const at = projectFace(face, M, px, cx, cy, false);
      if (at.facing > 0.02 && pointInPoly(...onFace(at, sx, sy), face.poly)) return face.index;
    }
    return -1;
  }

  return {
    faceAt, paintStars, paintShape, paintName, paintLevel, hidden,
    free() { stars = null; starsKey = ''; textures.scheduleFreeAfterLanding(); },
  };
}
