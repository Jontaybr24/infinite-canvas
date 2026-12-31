// Numbers on the faces of a shape, lying on them like on a die.

const EM = 100; // painted this big and scaled down, because tiny fonts are rounded

// `at` is the projection of the face (projectFace), `size` the height of the type and (u, v) the middle of the
// number, all in face units.
export function paintFaceNumber(ctx, at, number, { size, u = 0, v = 0, dpr, color, halo = null }) {
  const s = (size / EM) * dpr;
  ctx.save();
  ctx.setTransform(at.ux * s, at.uy * s, at.vx * s, at.vy * s, dpr * (at.x + u * at.ux + v * at.vx), dpr * (at.y + u * at.uy + v * at.vy));
  ctx.font = `700 ${EM}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  const low = EM * 0.36; // digits are about 0.72 em high
  const bar = number === 6 || number === 9; // or nobody could tell them apart once the shape is turned
  if (halo) {
    ctx.strokeStyle = halo;
    ctx.lineWidth = EM * 0.16;
    ctx.strokeText(String(number), 0, low);
    if (bar) ctx.strokeRect(-EM * 0.25, low + EM * 0.1, EM * 0.5, EM * 0.09);
  }
  ctx.fillStyle = color;
  ctx.fillText(String(number), 0, low);
  if (bar) ctx.fillRect(-EM * 0.25, low + EM * 0.1, EM * 0.5, EM * 0.09);
  ctx.restore();
}

// Where a number of radius `r` fits into the topmost corner of a face, away from the drawings in its middle.
export function cornerSpot(face, r) {
  let best = face.poly[0];
  for (const p of face.poly) if (p[1] < best[1] - 1e-6 || (p[1] < best[1] + 1e-6 && p[0] < best[0])) best = p;
  return { u: best[0] * (1 - r), v: best[1] * (1 - r) };
}
