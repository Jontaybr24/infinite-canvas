// Paints the volume: the walls with everything drawn on them, sheet by sheet, the marks of the 3D brush
// between them, the edges, and the smaller copies inside that show how deep things are.
//
// `look` describes one view: { name, M, k, wall, cx, cy, view, pivot, open, dark }. `k` is how many pixels of
// the screen one pixel of the canvas gets, `wall` how far a wall reaches from its middle on the screen, (cx, cy)
// where the middle of the volume is, and `pivot` the spot of every canvas that lies there.

import { pointInPoly } from '../shared/solids.js';
import { silhouette } from '../shared/shape-bounds.js';
import { FACE_UNIT, bodyOf, getShape, onFace, projectFace } from '../shared/space-layout.js';
import { reachOf } from '../shared/volume-math.js';
import { cornerDist } from '../shared/claims.js';
import { fillClaim } from './claims.js';
import { linesFrom } from './dive-layer.js';
import { cornerSpot, paintFaceNumber } from './face-number.js';
import { faceNumber } from './solid-state.js';

const NUMBER = 0.3; // height of the numbers on the walls, in face units,
const NUMBER_PX = 36; // and at most this on the screen
const MAX_CLAIMS = 60; // backgrounds of claimed spaces on one wall
const smooth = (v) => { const c = Math.max(0, Math.min(1, v)); return c * c * (3 - 2 * c); };

// `grow`: so many pixels further out, for lines that lie on the edge
export function faceOutline(ctx, face, at, grow = 0) {
  ctx.beginPath();
  for (const [u, v] of face.poly) {
    const dx = u * at.ux + v * at.vx, dy = u * at.uy + v * at.vy;
    const s = grow ? 1 + grow / (Math.hypot(dx, dy) || 1) : 1;
    ctx.lineTo(at.x + dx * s, at.y + dy * s);
  }
  ctx.closePath();
}

// Edges of the copy of a shape whose walls are `px` away from their middle.
export function paintLevel(ctx, name, M, px, x, y, size, color, width) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  for (const face of bodyOf(name).faces) {
    faceOutline(ctx, face, projectFace(face, M, px * size, x, y, false));
    ctx.stroke();
  }
}

// Near walls are seen in full, far ones fainter and only once the volume is open, edges not at all.
export function strengthOf(facing, open, flat) {
  const s = smooth((Math.abs(facing) - 0.04) / 0.22);
  return facing > 0 || flat ? s : s * 0.5 * open;
}

export function createVolumeScene({ dives, isHidden, claims = null }) {
  // One bitmap on its plane. A drawing lies as deep in the volume as it reaches out from the middle.
  function paintSheet(ctx, look, face, at, set, sheet, dpr) {
    const { k, wall, pivot } = look;
    // Moved since the picture was made: further from the middle now, so nearer to the wall
    const reach = (sheet.reach + reachOf(face, set.x - pivot.x, set.y - pivot.y)) * k;
    const d = reach < wall ? reach / wall : 1;
    const x = look.cx + (at.x - look.cx) * d, y = look.cy + (at.y - look.cy) * d;
    const ux = (at.ux / wall) * k, uy = (at.uy / wall) * k, vx = (at.vx / wall) * k, vy = (at.vy / wall) * k;
    const left = set.x + sheet.x - pivot.x, top = set.y + sheet.y - pivot.y;
    ctx.save();
    faceOutline(ctx, face, { x, y, ux: at.ux * d, uy: at.uy * d, vx: at.vx * d, vy: at.vy * d }, 1.5);
    ctx.clip();
    ctx.setTransform(
      (dpr * ux) / sheet.px, (dpr * uy) / sheet.px, (dpr * vx) / sheet.px, (dpr * vy) / sheet.px,
      dpr * (x + left * ux + top * vx), dpr * (y + left * uy + top * vy),
    );
    ctx.drawImage(sheet.canvas, 0, 0);
    ctx.restore();
  }

  // Backgrounds of claimed spaces. Like a drawing they lie as deep as they reach out from the middle.
  function paintClaims(ctx, look, face, at, list, dpr) {
    const { k, wall, pivot } = look;
    const near = (wall / k) * cornerDist(look.name);
    const seen = list.filter((c) => c.bg && c.r * k > 1.5 && Math.hypot(c.x - pivot.x, c.y - pivot.y) < near + c.r * cornerDist(look.name));
    if (seen.length > MAX_CLAIMS) { seen.sort((a, b) => b.r - a.r || Math.hypot(a.x - pivot.x, a.y - pivot.y) - Math.hypot(b.x - pivot.x, b.y - pivot.y)); seen.length = MAX_CLAIMS; }
    for (const c of seen) {
      const d = Math.min(1, ((c.r + reachOf(face, c.x - pivot.x, c.y - pivot.y)) * k) / wall);
      ctx.save();
      if (d === 1) { faceOutline(ctx, face, at, 0.5); ctx.clip(); } // the others end inside their copy of the wall anyway
      ctx.setTransform(
        (dpr * at.ux) / wall, (dpr * at.uy) / wall, (dpr * at.vx) / wall, (dpr * at.vy) / wall,
        dpr * (look.cx + (at.x - look.cx) * d), dpr * (look.cy + (at.y - look.cy) * d),
      );
      fillClaim(ctx, c, face.index, { ox: pivot.x, oy: pivot.y, scale: k, half: wall * 4 });
      ctx.restore();
    }
  }

  // The canvas as it was on the screen a moment ago, on its wall
  function paintCover(ctx, look, at, cover, dpr) {
    const { k, wall, pivot } = look;
    const s = k / cover.zoom / wall;
    ctx.save();
    ctx.setTransform(dpr * at.ux * s, dpr * at.uy * s, dpr * at.vx * s, dpr * at.vy * s, dpr * at.x, dpr * at.y);
    const x = (cover.x - pivot.x) * cover.zoom - cover.vw / 2, y = (cover.y - pivot.y) * cover.zoom - cover.vh / 2;
    ctx.drawImage(cover.canvas, x, y, cover.vw, cover.vh);
    ctx.restore();
  }

  // Z-Axis lines run from the wall towards the middle, deeper the closer up they were drawn.
  function paintLines(ctx, look, face, at, lines, strength) {
    const { k, view, pivot } = look;
    const px = k * FACE_UNIT;
    const list = linesFrom(lines, face.index, view.z);
    if (list.length === 0) return;
    ctx.save(); // they may have been drawn beside this window
    ctx.beginPath();
    for (const [x, y] of silhouette(bodyOf(look.name).name, look.M)) ctx.lineTo(look.cx + x * look.wall, look.cy + y * look.wall);
    ctx.closePath();
    ctx.clip();
    const s = px / look.wall;
    const ux = at.ux * s, uy = at.uy * s, vx = at.vx * s, vy = at.vy * s;
    const u = pivot.x / FACE_UNIT, v = pivot.y / FACE_UNIT;
    dives.paint(ctx, list, face.index, {
      x: at.x - u * ux - v * vx, y: at.y - u * uy - v * vy, ux, uy, vx, vy, dx: look.cx - at.x, dy: look.cy - at.y,
    }, px, strength, isHidden, look.dark);
    ctx.restore();
  }

  // Only while the volume is open: square in front of the person the canvas stays free of them.
  function paintNumbers(ctx, look, faces, dpr) {
    const size = Math.min(NUMBER, NUMBER_PX / look.wall);
    for (const { face, at } of faces) {
      const alpha = smooth((at.facing - 0.12) / 0.3) * look.open;
      if (alpha < 0.02) continue;
      ctx.globalAlpha = alpha * 0.85;
      paintFaceNumber(ctx, at, faceNumber(look.name, face.index), {
        ...cornerSpot(face, size * 0.75), size, dpr,
        color: look.dark ? '#e0e7ff' : '#27408b', halo: look.dark ? 'rgba(6, 8, 20, 0.7)' : 'rgba(255, 255, 255, 0.8)',
      });
    }
    ctx.globalAlpha = 1;
  }

  return {
    // `sets(face)` -> [{ set, alpha }] pictures of a face; `inside` = { marks(ctx), over(ctx) }
    paint(ctx, look, { dpr, now, sets, cover = null, inside = null, lit = -1 }) {
      const { name, M, wall, cx, cy, open, dark } = look;
      const shape = getShape(name);
      const flat = name === 'flat';
      const faces = shape.faces.map((face) => { const at = projectFace(face, M, wall, cx, cy, flat); return { face, at }; });
      faces.sort((a, b) => a.at.facing - b.at.facing);
      const front = faces[faces.length - 1].at.facing;
      const frame = Math.max(open, smooth((1 - (flat ? Math.abs(front) : front)) / 0.12) * 0.55); // edges show while it turns
      const edge = dark ? '165, 192, 255' : '79, 114, 214';
      const lines = dives.lines(name);
      const claimed = claims ? claims.on(name) : [];
      let more = false;

      const paintFace = ({ face, at }) => {
        const { facing } = at;
        if (frame > 0.01) {
          faceOutline(ctx, face, at);
          const near = facing > 0;
          const tint = (near ? 0.035 : 0.05 + 0.07 * (1 - Math.abs(facing))) * frame;
          ctx.fillStyle = face.index === lit ? `rgba(56, 189, 248, ${(0.14 * frame).toFixed(3)})` : dark ? `rgba(203, 217, 255, ${tint.toFixed(3)})` : `rgba(66, 84, 150, ${tint.toFixed(3)})`;
          ctx.fill();
          ctx.lineWidth = near ? 1.3 : 1;
          ctx.strokeStyle = `rgba(${edge}, ${((near ? 0.8 : 0.42) * frame).toFixed(3)})`;
          ctx.stroke();
        }
        const strength = strengthOf(facing, open, flat);
        if (strength < 0.01) return;
        if (claimed.length > 0) { // the near walls of an open volume must not hide what is inside
          ctx.globalAlpha = strength * (facing > 0 ? 1 - 0.72 * open : 1);
          paintClaims(ctx, look, face, at, claimed, dpr);
          ctx.globalAlpha = 1;
        }
        if (cover && cover.face === face.index) { ctx.globalAlpha = strength * cover.alpha; paintCover(ctx, look, at, cover, dpr); ctx.globalAlpha = 1; } else {
          for (const { set, alpha } of sets(face.index)) {
            const age = set.since ? Math.min(1, (now - set.since) / 140) : 1;
            if (age < 1) more = true;
            if (alpha * age < 0.01) continue;
            for (const sheet of set.sheets) {
              if (!sheet.canvas) continue;
              ctx.globalAlpha = strength * alpha * age;
              paintSheet(ctx, look, face, at, set, sheet, dpr);
            }
          }
          ctx.globalAlpha = 1;
        }
        if (lines.length > 0 && Math.abs(facing) < 0.9999) paintLines(ctx, look, face, at, lines, strength);
      };

      for (const f of faces) if (f.at.facing <= 0) paintFace(f);
      if (open > 0.02) {
        ctx.globalAlpha = open * (dark ? 0.32 : 0.26);
        paintLevel(ctx, name, M, wall, cx, cy, 0.5, dark ? '#c4b5fd' : '#7c5cd6', 1);
        if (flat) paintLevel(ctx, name, M, wall, cx, cy, 1, `rgb(${edge})`, 1);
        ctx.globalAlpha = 1;
      }
      for (const f of faces) if (f.at.facing > 0) paintFace(f);
      if (!flat) paintNumbers(ctx, look, faces, dpr);
      if (inside && inside.marks) inside.marks(ctx); // after the walls, or a painted wall would hide them from some sides
      if (inside && inside.over) inside.over(ctx);
      return more;
    },
    // The wall under a point of the screen that faces the person, or -1
    faceAt({ name, M, wall, cx, cy }, sx, sy) {
      for (const face of getShape(name).faces) {
        const at = projectFace(face, M, wall, cx, cy, false);
        if (at.facing > 0.02 && pointInPoly(...onFace(at, sx, sy), face.poly)) return face.index;
      }
      return -1;
    },
    paintLevel,
  };
}
