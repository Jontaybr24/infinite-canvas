// Paints the volume: the walls with everything drawn on them, sheet by sheet and on past their edges, the marks of the 3D
// brush between them, the edges of the volume, and the smaller copies inside that show how deep things are.
// What `look` holds is described in volume-look.js. The frame of the volume stays as it is while the person zooms; the
// drawings grow from its middle until they are large on the walls at the back.

import { pointInPoly } from '../shared/solids.js';
import { bodyOf, FACE_UNIT, getShape } from '../shared/space-layout.js';
import { edgesOf, reachOf } from '../shared/volume-math.js';
import { facingOf, onPlane, onScreen, pieceAt, planeOf, shiftOf, toScreen, underSpot } from '../shared/volume-look.js';
import { cornerDist } from '../shared/claims.js';
import { drawStrokeToCtx } from '../shared/brushes/index.js';
import { fillClaim } from './claims.js';
import { linesFrom } from './dive-layer.js';
import { cornerSpot, paintFaceNumber } from './face-number.js';
import { faceNumber } from './solid-state.js';

const NUMBER = 0.3; // height of the numbers on the walls, in face units,
const NUMBER_PX = 36; // and at most this on the screen
const MAX_CLAIMS = 60; // backgrounds of claimed spaces on one wall
const INSIDE = [0.5, 0.25, 0.125]; // the smaller copies
const PAST_EDGE = 0.62; // strength of what lies beyond the edges
const FAR_WALLS = 0.9;
const BG_PX = 64;
const smooth = (v) => { const c = Math.max(0, Math.min(1, v)); return c * c * (3 - 2 * c); };
const lerp = (a, b, t) => a + (b - a) * t;

function outline(ctx, l, plane, poly, size) {
  ctx.beginPath();
  for (const [x, y] of onScreen(l, poly.map(([u, v]) => onPlane(plane, u * size, v * size)))) ctx.lineTo(x, y);
  ctx.closePath();
}

// Edges of the copy of a shape that is `size` times as big as the volume.
export function paintLevel(ctx, l, size, color, width) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  for (const face of bodyOf(l.name).faces) {
    outline(ctx, l, planeOf(l, face, size), face.poly, l.wall * size);
    ctx.stroke();
  }
}

// Walls seen from the side melt away. Those at the back show what is on them through the open volume.
export function strengthOf(facing, open, flat) {
  const s = smooth((Math.abs(facing) - 0.04) / 0.22);
  return facing > 0 || flat ? s : s * FAR_WALLS * open;
}

// Drawings the person has zoomed past dissolve on the walls in front, so that they are seen on those at the back.
// `z` is the zoom they were made at.
export function nearStrength(z, l) {
  if (z === undefined) return 1;
  return 1 - smooth((l.view.z + Math.log2(l.lens) - z - 0.3) / 1.2) * l.open;
}

const sides = new WeakMap(); // face -> its edges for the graphics card
function sidesOf(face) {
  if (!sides.has(face)) { const e = edgesOf(face); sides.set(face, Float32Array.from([0, 1, 2, 3, 4].flatMap((i) => e[Math.min(i, e.length - 1)]))); }
  return sides.get(face);
}

export function createVolumeScene({ dives, isHidden, claims = null, painter = () => null }) {
  const backgrounds = new Map(); // of claimed spaces, on the graphics card

  // One bitmap on its plane. A drawing lies as deep in the volume as it reaches out from the middle.
  function paintSheet(ctx, gl, l, face, set, sheet, alpha, dpr) {
    const { k, wall, pivot } = l;
    // Moved since the picture was made: further from the middle now, so nearer to the wall
    const reach = (sheet.reach + reachOf(face, set.x - pivot.x, set.y - pivot.y)) * k;
    const d = reach < wall ? reach / wall : 1;
    const plane = planeOf(l, face, d);
    const left = (set.x + sheet.x - pivot.x) * k, top = (set.y + sheet.y - pivot.y) * k;
    if (sheet.tex) {
      if (gl) gl.draw(sheet.tex, { plane, size: wall * d, sides: sidesOf(face), box: [left, top, sheet.w * k, sheet.h * k], alpha, out: PAST_EDGE, end: (set.span * k) / wall });
      return;
    }
    const { x, y, ux, uy, vx, vy } = pieceAt(l, plane, 0, 0);
    const s = (dpr * k) / sheet.px;
    // Paler past the edges of the volume, as the graphics card does it
    for (const [part, rule] of l.open > 0.02 ? [[alpha, 'nonzero'], [alpha * lerp(1, PAST_EDGE, l.open), 'evenodd']] : [[alpha, '']]) {
      ctx.save();
      if (rule) {
        outline(ctx, l, plane, face.poly, wall * d);
        if (rule === 'evenodd') ctx.rect(-1e4, -1e4, 3e4, 3e4);
        ctx.clip(rule);
      }
      ctx.globalAlpha = part;
      ctx.setTransform(ux * s, uy * s, vx * s, vy * s, dpr * (x + left * ux + top * vx), dpr * (y + left * uy + top * vy));
      ctx.drawImage(sheet.canvas, 0, 0);
      ctx.restore();
    }
  }

  function backgroundOf(gl, c) {
    const key = `${c.solid}|${JSON.stringify(c.bg)}`;
    if (!backgrounds.has(key)) {
      const canvas = Object.assign(document.createElement('canvas'), { width: BG_PX, height: BG_PX });
      const to = canvas.getContext('2d');
      const corner = cornerDist(c.solid);
      to.translate(BG_PX / 2, BG_PX / 2);
      fillClaim(to, { ...c, x: 0, y: 0, r: 1 }, -1, { ox: 0, oy: 0, scale: BG_PX / 2 / corner, half: BG_PX });
      if (backgrounds.size > 200) { for (const tex of backgrounds.values()) gl.drop(tex); backgrounds.clear(); }
      backgrounds.set(key, gl.upload(canvas));
    }
    return backgrounds.get(key);
  }

  // Backgrounds of claimed spaces. Like a drawing they lie as deep as they reach out from the middle.
  function paintClaims(ctx, gl, l, face, list, alpha, dpr) {
    const { k, wall, pivot } = l;
    const corner = cornerDist(l.name);
    const near = (wall / k) * lerp(1, 2, l.open) * corner;
    const seen = list.filter((c) => c.bg && c.r * k > 1.5 && Math.hypot(c.x - pivot.x, c.y - pivot.y) < near + c.r * corner);
    if (seen.length > MAX_CLAIMS) { seen.sort((a, b) => b.r - a.r || Math.hypot(a.x - pivot.x, a.y - pivot.y) - Math.hypot(b.x - pivot.x, b.y - pivot.y)); seen.length = MAX_CLAIMS; }
    for (const c of seen) {
      const d = Math.min(1, ((c.r + reachOf(face, c.x - pivot.x, c.y - pivot.y)) * k) / wall);
      const plane = planeOf(l, face, d);
      if (gl) {
        const x = (c.x - pivot.x) * k, y = (c.y - pivot.y) * k, r = c.r * k;
        const tex = backgroundOf(gl, c);
        if (tex) gl.draw(tex, { plane, size: wall * d, sides: sidesOf(face), box: [x - corner * r, y - corner * r, 2 * corner * r, 2 * corner * r], alpha, out: PAST_EDGE, end: 2.6, self: { x, y, r } });
        continue;
      }
      const { x, y, ux, uy, vx, vy } = pieceAt(l, plane, 0, 0);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.setTransform(dpr * ux, dpr * uy, dpr * vx, dpr * vy, dpr * x, dpr * y);
      fillClaim(ctx, c, face.index, { ox: pivot.x, oy: pivot.y, scale: k, half: wall * 4 });
      ctx.restore();
    }
  }

  // The flat canvas itself on its wall, as it was a moment ago or as it will be: { canvas, x, y, zoom, vw, vh, alpha }.
  // Only the closed volume shows it, and that is seen nearly straight on.
  function paintInk(ctx, l, face, ink, strength, dpr) {
    const { x, y, ux, uy, vx, vy } = pieceAt(l, planeOf(l, face), 0, 0);
    const s = (l.k / ink.zoom) * dpr;
    ctx.save();
    ctx.globalAlpha = strength * ink.alpha;
    ctx.setTransform(ux * s, uy * s, vx * s, vy * s, dpr * x, dpr * y);
    ctx.drawImage(ink.canvas, (ink.x - l.pivot.x) * ink.zoom - ink.vw / 2, (ink.y - l.pivot.y) * ink.zoom - ink.vh / 2, ink.vw, ink.vh);
    ctx.restore();
  }

  // Z-Axis lines run from the wall towards the middle of the open volume, deeper the closer up they were drawn. The more it
  // closes, the more they lie where the flat faces show them (castDive in face-cast.js).
  function paintLines(ctx, l, face, lines, facing, inkAlpha) {
    const { k, view, pivot, open } = l;
    const mine = lines.filter((line) => line.face === face.index && !isHidden(line));
    if (mine.length === 0) return;
    const inside = new Map(linesFrom(mine, face.index, view.z).map((line) => [line.id, line]));
    const home = shiftOf(l, null).map((v, i) => v - l.mid[i]); // they belong to 0, 0
    const square = smooth((1 - Math.abs(facing)) / 0.04); // looked at along the line there is nothing to see
    const strength = lerp(1 - inkAlpha, strengthOf(facing, 1, false), open) * square;
    if (strength < 0.01) return;
    ctx.save();
    for (const line of mine) {
      const deep = inside.get(line.id);
      const alpha = strength * (deep ? 1 : 1 - open);
      if (alpha < 0.01) continue;
      const pts = [];
      for (let i = 0; i < line.count; i++) {
        const t = line.count > 1 ? i / (line.count - 1) : 0;
        const u = line.uv[i * 2] * FACE_UNIT, v = line.uv[i * 2 + 1] * FACE_UNIT;
        const raw = 1 - (line.from + (line.to - line.from) * t);
        const p = [0, 1, 2].map((j) => (face.c[j] * FACE_UNIT * raw + face.U[j] * u + face.V[j] * v + home[j]) * k);
        const flat = [0, 3, 6].map((r) => l.M[r] * p[0] + l.M[r + 1] * p[1] + l.M[r + 2] * p[2]);
        let at = flat;
        if (open > 0 && deep) {
          const wall = onPlane(planeOf(l, face, 1 - (deep.from + (deep.to - deep.from) * t)), (u - pivot.x) * k, (v - pivot.y) * k);
          at = flat.map((n, j) => lerp(n, wall[j], open));
        }
        const [x, y, w] = toScreen(l, at);
        if (w < 0.1) break;
        pts.push({ x, y, p: 0.6 });
      }
      if (pts.length === 0) continue;
      ctx.globalAlpha = 1;
      drawStrokeToCtx(ctx, pts, { color: line.color, opacity: (line.opacity ?? 1) * alpha, width: Math.max(0.6 + 0.7 * open, line.width * FACE_UNIT * k) }, line.brush, line.seed);
    }
    ctx.restore();
  }

  // Only while the volume is open: square in front of the person the canvas stays free of them.
  function paintNumbers(ctx, l, faces, dpr) {
    const size = Math.min(NUMBER, NUMBER_PX / l.wall);
    for (const { face, plane, facing } of faces) {
      const alpha = smooth((facing - 0.12) / 0.3) * l.open;
      if (alpha < 0.02) continue;
      const { u, v } = cornerSpot(face, size * 0.75);
      if (toScreen(l, onPlane(plane, u * l.wall, v * l.wall))[2] < 0.1) continue; // behind the eye
      const at = pieceAt(l, plane, u * l.wall, v * l.wall);
      for (const key of ['ux', 'uy', 'vx', 'vy']) at[key] *= l.wall;
      ctx.globalAlpha = alpha * 0.85;
      paintFaceNumber(ctx, at, faceNumber(l.name, face.index), {
        size, dpr, color: l.dark ? '#e0e7ff' : '#27408b', halo: l.dark ? 'rgba(6, 8, 20, 0.7)' : 'rgba(255, 255, 255, 0.8)',
      });
    }
    ctx.globalAlpha = 1;
  }

  return {
    // `sets(face)` -> [{ set, alpha }] pictures of a face; `inks(face)` -> the flat canvas on it; `inside` = { marks(ctx), over(ctx) }
    paint(ctx, l, { dpr, now, vw, vh, sets, inks = () => [], inside = null, lit = -1, scale = dpr }) {
      const { name, open, dark, wall } = l;
      const flat = name === 'flat';
      const faces = getShape(name).faces.map((face) => ({ face, plane: planeOf(l, face), facing: flat ? Math.max(1e-6, Math.abs(facingOf(l, face))) : facingOf(l, face) }));
      faces.sort((a, b) => a.facing - b.facing);
      const front = faces[faces.length - 1].facing;
      const frame = Math.max(open, smooth((1 - front) / 0.12) * 0.55); // edges show while it turns
      const edge = dark ? '165, 192, 255' : '79, 114, 214';
      const lines = dives.lines(name);
      const claimed = claims ? claims.on(name) : [];
      const gl = painter();
      let more = false;

      const paintWalls = (some, near) => {
        if (some.length === 0) return;
        if (frame > 0.01) {
          for (const { face, plane, facing } of some) {
            outline(ctx, l, plane, face.poly, wall);
            const tint = (near ? 0.03 : 0.06 + 0.07 * (1 - Math.abs(facing))) * frame;
            ctx.fillStyle = face.index === lit ? `rgba(56, 189, 248, ${(0.14 * frame).toFixed(3)})` : dark ? `rgba(203, 217, 255, ${tint.toFixed(3)})` : `rgba(66, 84, 150, ${tint.toFixed(3)})`;
            ctx.fill();
          }
        }
        if (gl) gl.begin(l, vw, vh, scale);
        ctx.save();
        for (const { face, facing } of some) {
          const strength = strengthOf(facing, open, flat);
          if (strength < 0.01) continue;
          const covers = inks(face.index);
          if (claimed.length > 0) paintClaims(ctx, gl, l, face, claimed, strength * (near ? 1 - 0.72 * open : 1), dpr); // must not hide what is inside
          if (covers.some((ink) => ink.alpha > 0.995)) continue;
          for (const { set, alpha } of sets(face.index)) {
            const age = set.since ? Math.min(1, (now - set.since) / 140) : 1;
            if (age < 1) more = true;
            for (const sheet of set.sheets) {
              if (!sheet.canvas && !sheet.tex) continue;
              const a = strength * alpha * age * (near ? nearStrength(sheet.z, l) : 1);
              if (a > 0.01) paintSheet(ctx, gl, l, face, set, sheet, a, dpr);
            }
          }
        }
        ctx.restore();
        if (gl) gl.end(ctx, vw, vh);
        for (const { face, plane, facing } of some) {
          const strength = strengthOf(facing, open, flat);
          let ink = 0;
          for (const cover of inks(face.index)) { ink = Math.max(ink, cover.alpha); if (strength > 0.01) paintInk(ctx, l, face, cover, strength, dpr); }
          if (frame > 0.01) {
            outline(ctx, l, plane, face.poly, wall);
            ctx.lineWidth = near ? 1.4 : 1.2;
            ctx.strokeStyle = `rgba(${edge}, ${((near ? 0.62 : 0.72) * frame).toFixed(3)})`;
            ctx.stroke();
          }
          if (lines.length > 0) paintLines(ctx, l, face, lines, facing, ink);
        }
      };

      paintWalls(faces.filter((f) => f.facing <= 0), false);
      if (open > 0.02) {
        INSIDE.forEach((size, i) => {
          ctx.globalAlpha = open * (dark ? 0.36 : 0.3) * (1 - i * 0.22);
          paintLevel(ctx, l, size, dark ? '#c4b5fd' : '#7c5cd6', 1);
        });
        if (flat) paintLevel(ctx, l, 1, `rgb(${edge})`, 1);
        ctx.globalAlpha = 1;
      }
      paintWalls(faces.filter((f) => f.facing > 0), true);
      if (!flat) paintNumbers(ctx, l, faces, dpr);
      if (inside && inside.marks) inside.marks(ctx); // after the walls, or a painted wall would hide them from some sides
      if (inside && inside.over) inside.over(ctx);
      return more;
    },
    // The wall under a point of the screen that faces the person, or -1
    faceAt(l, sx, sy) {
      let best = -1;
      let most = 0.02;
      for (const face of getShape(l.name).faces) {
        const facing = facingOf(l, face);
        if (facing <= most) continue;
        const spot = underSpot(l, planeOf(l, face), sx, sy);
        if (spot && pointInPoly(spot[0] / l.wall, spot[1] / l.wall, face.poly)) { best = face.index; most = facing; }
      }
      return best;
    },
    forget() { backgrounds.clear(); }, // the graphics card has lost them
  };
}
