// Tile geometry, HiDPI offscreen rasterization, deep multi-level fallback pyramid, and prefetch planning.

import { Z_MAX, Z_MIN } from './camera.js';
import { partitionExcavation } from './depth-echoes.js';
import { applyMacroGradientShift } from './macro-shift.js';
import { drawStrokeIntoRect } from './stroke-store.js';

export const TILE_PX = 512;
export const TILE_CLIP = Object.freeze({ minx: 0, maxx: TILE_PX, miny: 0, maxy: TILE_PX });

export function boxesOverlap(a, b) {
  return a.maxx >= b.minx && a.minx <= b.maxx && a.maxy >= b.miny && a.miny <= b.maxy;
}

export function tileKey(cid, z, x, y) {
  return `${cid}:${z}:${x}:${y}`;
}

export function tileBoxCoords(z, x, y) {
  const worldSize = TILE_PX / (2 ** z);
  return {
    minx: x * worldSize,
    maxx: (x + 1) * worldSize,
    miny: y * worldSize,
    maxy: (y + 1) * worldSize,
  };
}

export function tilePixelRect(tx, ty, tileWorld, camera, vw, vh, dpr = 1) {
  const scale = camera.zoom * dpr;
  const halfW = vw * 0.5 * dpr;
  const halfH = vh * 0.5 * dpr;
  const x0 = Math.round((tx * tileWorld - camera.x) * scale + halfW);
  const y0 = Math.round((ty * tileWorld - camera.y) * scale + halfH);
  const x1 = Math.round(((tx + 1) * tileWorld - camera.x) * scale + halfW);
  const y1 = Math.round(((ty + 1) * tileWorld - camera.y) * scale + halfH);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// Merge separate SFW and NSFW layers for NSFW view: interleaves chronologically at matching
// scale while preserving multi-tier depth excavation so coarse NSFW never buries finer SFW art.
export function mergeSfwAndNsfwLayers(sfwStrokes, nsfwStrokes) {
  if (!nsfwStrokes || nsfwStrokes.length === 0) return sfwStrokes;
  if (!sfwStrokes || sfwStrokes.length === 0) return nsfwStrokes;
  const out = new Array(sfwStrokes.length + nsfwStrokes.length);
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < sfwStrokes.length && j < nsfwStrokes.length) {
    if (sfwStrokes[i].id <= nsfwStrokes[j].id) out[k++] = sfwStrokes[i++];
    else out[k++] = nsfwStrokes[j++];
  }
  while (i < sfwStrokes.length) out[k++] = sfwStrokes[i++];
  while (j < nsfwStrokes.length) out[k++] = nsfwStrokes[j++];
  return out;
}

export function renderTileToCanvas(canvas, res, tile, strokes, getMacroCanvas) {
  const tctx = canvas.getContext('2d');
  const resScale = res / TILE_PX;
  tctx.setTransform(1, 0, 0, 1, 0, 0);
  tctx.clearRect(0, 0, res, res);
  if (tile.empty || strokes.length === 0) return;

  const scale = 2 ** tile.z;
  const worldSize = TILE_PX / scale;
  const ox = tile.x * worldSize;
  const oy = tile.y * worldSize;
  const tBox = { minx: ox, maxx: ox + worldSize, miny: oy, maxy: oy + worldSize };
  tctx.setTransform(resScale, 0, 0, resScale, 0, 0);

  const part = partitionExcavation(strokes, tile.z, ox, oy);
  if (!part.hasBuried) {
    for (let i = 0; i < strokes.length; i++) {
      const s = strokes[i];
      if (s._bbox && !boxesOverlap(s._bbox, tBox)) continue;
      drawStrokeIntoRect(tctx, s, ox, oy, scale, TILE_CLIP);
    }
    return;
  }

  for (let i = 0; i < part.beforeMacro.length; i++) {
    const s = part.beforeMacro[i];
    if (s._bbox && !boxesOverlap(s._bbox, tBox)) continue;
    drawStrokeIntoRect(tctx, s, ox, oy, scale, TILE_CLIP);
  }

  const macro = getMacroCanvas(res);
  const mctx = macro.getContext('2d');
  for (let gi = 0; gi < part.macroGroups.length; gi++) {
    const grp = part.macroGroups[gi];
    mctx.setTransform(1, 0, 0, 1, 0, 0);
    mctx.clearRect(0, 0, res, res);
    mctx.setTransform(resScale, 0, 0, resScale, 0, 0);
    let anyMacro = false;
    for (let i = 0; i < grp.strokes.length; i++) {
      const s = grp.strokes[i];
      if (s._bbox && !boxesOverlap(s._bbox, tBox)) continue;
      drawStrokeIntoRect(mctx, s, ox, oy, scale, TILE_CLIP);
      anyMacro = true;
    }
    if (!anyMacro) continue;
    applyMacroGradientShift(
      mctx, res, grp.color, grp.fineL, ox, oy, worldSize, tile.z, grp.strength, tile.x, tile.y,
    );
    tctx.setTransform(1, 0, 0, 1, 0, 0);
    tctx.drawImage(macro, 0, 0);
  }
  tctx.setTransform(resScale, 0, 0, resScale, 0, 0);

  if (part.fineRevealAlpha > 0.01) {
    tctx.save();
    if (part.fineRevealAlpha < 0.995) tctx.globalAlpha = part.fineRevealAlpha;
    for (let i = 0; i < part.fineEmerged.length; i++) {
      const s = part.fineEmerged[i];
      if (s._bbox && !boxesOverlap(s._bbox, tBox)) continue;
      drawStrokeIntoRect(tctx, s, ox, oy, scale, TILE_CLIP);
    }
    tctx.restore();
  }
  for (let i = 0; i < part.afterMacro.length; i++) {
    const s = part.afterMacro[i];
    if (s._bbox && !boxesOverlap(s._bbox, tBox)) continue;
    drawStrokeIntoRect(tctx, s, ox, oy, scale, TILE_CLIP);
  }
}

export function drawFallbackTile(ctx, cid, z, x, y, dx, dy, dw, dh, dataTiles, rasterPool, getCanvas = null) {
  const pickCanvas = getCanvas || ((entry) => entry.canvas);
  let drew = false;
  let parent = null;
  let parentFactor = 1;
  let parentPx = 0;
  let parentPy = 0;

  // 1. Locate nearest cached ancestor (do not draw yet so we never double-composite under children!)
  const maxAnc = Math.min(10, z - Z_MIN);
  for (let dz = 1; dz <= maxAnc; dz++) {
    const pz = z - dz;
    const factor = 2 ** dz;
    const px = Math.floor(x / factor);
    const py = Math.floor(y / factor);
    const pKey = tileKey(cid, pz, px, py);
    const pData = dataTiles.get(pKey);
    if (pData && pData.empty && pData.complete) return false;
    const entry = rasterPool.get(pKey);
    if (entry && pickCanvas(entry)) {
      parent = entry;
      parentFactor = factor;
      parentPx = px;
      parentPy = py;
      break;
    }
  }

  const drawParentSlice = (qx, qy, qw, qh, u0, v0, uSpan, vSpan) => {
    if (!parent || qw <= 0 || qh <= 0) return;
    const pCanvas = pickCanvas(parent);
    if (!pCanvas) return;
    const sw = parent.res / parentFactor;
    const baseX = (x - parentPx * parentFactor) * sw;
    const baseY = (y - parentPy * parentFactor) * sw;
    ctx.drawImage(pCanvas, baseX + u0 * sw, baseY + v0 * sw, uSpan * sw, vSpan * sw, qx, qy, qw, qh);
    drew = true;
  };

  // 2. Draw finer cached children per quadrant; ONLY draw ancestor slice in uncovered quadrants
  //    (eliminates double-composited semi-transparent halo & opacity artifacts during zoom!).
  if (z < Z_MAX) {
    const cz = z + 1;
    const hw = Math.floor(dw / 2);
    const hh = Math.floor(dh / 2);
    for (let cy = 0; cy < 2; cy++) {
      const cdy = cy === 0 ? dy : dy + hh;
      const cdh = cy === 0 ? hh : dh - hh;
      if (cdh <= 0) continue;
      for (let cx = 0; cx < 2; cx++) {
        const cdx = cx === 0 ? dx : dx + hw;
        const cdw = cx === 0 ? hw : dw - hw;
        if (cdw <= 0) continue;
        const ntx = x * 2 + cx;
        const nty = y * 2 + cy;
        const child = rasterPool.get(tileKey(cid, cz, ntx, nty));
        const childCanvas = child ? pickCanvas(child) : null;
        if (childCanvas) {
          ctx.drawImage(childCanvas, 0, 0, child.res, child.res, cdx, cdy, cdw, cdh);
          drew = true;
          continue;
        }
        let hasAnyGrand = false;
        if (cz < Z_MAX) {
          for (let gy = 0; gy < 2 && !hasAnyGrand; gy++) {
            for (let gx = 0; gx < 2 && !hasAnyGrand; gx++) {
              const gc = rasterPool.get(tileKey(cid, cz + 1, ntx * 2 + gx, nty * 2 + gy));
              if (gc && pickCanvas(gc)) hasAnyGrand = true;
            }
          }
        }
        if (hasAnyGrand) {
          const ghw = Math.floor(cdw / 2);
          const ghh = Math.floor(cdh / 2);
          for (let gy = 0; gy < 2; gy++) {
            const gdy = gy === 0 ? cdy : cdy + ghh;
            const gdh = gy === 0 ? ghh : cdh - ghh;
            if (gdh <= 0) continue;
            for (let gx = 0; gx < 2; gx++) {
              const gdx = gx === 0 ? cdx : cdx + ghw;
              const gdw = gx === 0 ? ghw : cdw - ghw;
              if (gdw <= 0) continue;
              const gc = rasterPool.get(tileKey(cid, cz + 1, ntx * 2 + gx, nty * 2 + gy));
              const gcCanvas = gc ? pickCanvas(gc) : null;
              if (gcCanvas) {
                ctx.drawImage(gcCanvas, 0, 0, gc.res, gc.res, gdx, gdy, gdw, gdh);
                drew = true;
              } else {
                drawParentSlice(gdx, gdy, gdw, gdh, cx * 0.5 + gx * 0.25, cy * 0.5 + gy * 0.25, 0.25, 0.25);
              }
            }
          }
        } else {
          drawParentSlice(cdx, cdy, cdw, cdh, cx * 0.5, cy * 0.5, 0.5, 0.5);
        }
      }
    }
    return drew;
  }

  drawParentSlice(dx, dy, dw, dh, 0, 0, 1, 1);
  return drew;
}

export function planPrefetchTargets(camera, z, x0, x1, y0, y1, vw, vh, lastCam, now) {
  const targets = [];
  let vz = 0;
  let vx = 0;
  let vy = 0;
  if (lastCam && now > lastCam.t) {
    const dt = Math.max(0.016, (now - lastCam.t) * 0.001);
    vz = (camera.z - lastCam.z) / dt;
    vx = (camera.x - lastCam.x) / dt;
    vy = (camera.y - lastCam.y) / dt;
  }

  const frac = camera.z - z;
  // Zoom-in lead: prefetch center viewport at z+1 early before switching
  if (z < Z_MAX && (frac > 0.05 || vz > 0.08)) {
    const nz = z + 1;
    const tw = TILE_PX / (2 ** nz);
    const tl = camera.screenToWorld(vw * 0.15, vh * 0.15, vw, vh);
    const br = camera.screenToWorld(vw * 0.85, vh * 0.85, vw, vh);
    const cx = camera.x / tw;
    const cy = camera.y / tw;
    const nx0 = Math.floor(tl.x / tw);
    const nx1 = Math.floor(br.x / tw);
    const ny0 = Math.floor(tl.y / tw);
    const ny1 = Math.floor(br.y / tw);
    let count = 0;
    for (let ty = ny0; ty <= ny1 && count < 12; ty++) {
      for (let tx = nx0; tx <= nx1 && count < 12; tx++) {
        targets.push({ z: nz, x: tx, y: ty, priority: 1, distSq: (tx + 0.5 - cx) ** 2 + (ty + 0.5 - cy) ** 2 });
        count++;
      }
    }
  }

  // Zoom-out lead: prefetch parent tiles at z-1 before switching
  if (z > Z_MIN && (frac < -0.15 || vz < -0.12)) {
    const pz = z - 1;
    const px0 = Math.floor(x0 / 2);
    const px1 = Math.floor(x1 / 2);
    const py0 = Math.floor(y0 / 2);
    const py1 = Math.floor(y1 / 2);
    const cx = (px0 + px1) * 0.5;
    const cy = (py0 + py1) * 0.5;
    for (let ty = py0; ty <= py1; ty++) {
      for (let tx = px0; tx <= px1; tx++) {
        targets.push({ z: pz, x: tx, y: ty, priority: 1, distSq: (tx - cx) ** 2 + (ty - cy) ** 2 });
      }
    }
  }

  // Pan lead: 1-tile leading edge in travel direction
  const dirX = Math.abs(vx) > 1 ? Math.sign(vx) : 0;
  const dirY = Math.abs(vy) > 1 ? Math.sign(vy) : 0;
  const midX = (x0 + x1) * 0.5;
  const midY = (y0 + y1) * 0.5;
  if (dirX !== 0) {
    const tx = dirX > 0 ? x1 + 1 : x0 - 1;
    for (let ty = y0; ty <= y1; ty++) {
      targets.push({ z, x: tx, y: ty, priority: 2, distSq: (tx - midX) ** 2 + (ty - midY) ** 2 });
    }
  }
  if (dirY !== 0) {
    const ty = dirY > 0 ? y1 + 1 : y0 - 1;
    for (let tx = x0; tx <= x1; tx++) {
      targets.push({ z, x: tx, y: ty, priority: 2, distSq: (tx - midX) ** 2 + (ty - midY) ** 2 });
    }
  }
  return targets;
}

export function planViewTargets(targetX, targetY, targetZ, vw, vh) {
  const tz = Math.max(Z_MIN, Math.min(Z_MAX, Math.floor(targetZ + 0.62)));
  const zoom = 2 ** targetZ;
  const tw = TILE_PX / (2 ** tz);
  const halfW = (vw * 0.5) / zoom;
  const halfH = (vh * 0.5) / zoom;
  const x0 = Math.floor((targetX - halfW) / tw);
  const x1 = Math.floor((targetX + halfW) / tw);
  const y0 = Math.floor((targetY - halfH) / tw);
  const y1 = Math.floor((targetY + halfH) / tw);
  const cx = targetX / tw;
  const cy = targetY / tw;
  const targets = [];
  for (let ty = y0; ty <= y1 && targets.length < 12; ty++) {
    for (let tx = x0; tx <= x1 && targets.length < 12; tx++) {
      targets.push({ z: tz, x: tx, y: ty, priority: 1, distSq: (tx + 0.5 - cx) ** 2 + (ty + 0.5 - cy) ** 2 });
    }
  }
  return targets;
}
