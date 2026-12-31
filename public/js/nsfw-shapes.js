// Anatomical-pair and hate-symbol (swastika) geometric detectors (pure JS, zero dependencies).

import { colorBoost, extractStrokeFeatures, isPinkAccent, isSkinTone, sameInk } from './nsfw-features.js';
import { detectPhallicCluster } from './nsfw-phallic.js';

export { detectPhallicCluster, extractStrokeFeatures, isPinkAccent, isSkinTone };

export function detectAnatomicalPairCluster(feats) {
  const lobes = [];
  for (let i = 0; i < feats.length; i++) {
    if (feats[i].isRoundLobe && !feats[i].isWash) lobes.push(i);
  }
  if (lobes.length < 2 || lobes.length > 8) return 0;

  const boost = colorBoost(feats);
  let best = 0;

  for (let ai = 0; ai < lobes.length; ai++) {
    for (let bi = ai + 1; bi < lobes.length; bi++) {
      const a = feats[lobes[ai]];
      const b = feats[lobes[bi]];
      if (!sameInk(a.rec.color, b.rec.color)) continue;
      const ratio = a.extent / Math.max(b.extent, 1e-6);
      if (ratio < 0.65 || ratio > 1.54) continue;
      const avgExt = (a.extent + b.extent) * 0.5;
      const dist = Math.hypot(b.cx - a.cx, b.cy - a.cy);
      if (dist < avgExt * 0.62 || dist > avgExt * 1.55) continue;

      const pairMinX = Math.min(a.minx, b.minx);
      const pairMaxX = Math.max(a.maxx, b.maxx);
      const pairMinY = Math.min(a.miny, b.miny);
      const pairMaxY = Math.max(a.maxy, b.maxy);
      const midX = (a.cx + b.cx) * 0.5;
      const midY = (a.cy + b.cy) * 0.5;

      let enclosedByHead = false;
      let hasMouthArc = false;
      let browCount = 0;
      let hasNoseBar = false;
      let otherMinX = Infinity; let otherMaxX = -Infinity;
      let otherMinY = Infinity; let otherMaxY = -Infinity;
      let outerStrokeCount = 0;
      let hasCleavageOrTorso = false;

      for (let k = 0; k < feats.length; k++) {
        if (k === lobes[ai] || k === lobes[bi]) continue;
        const f = feats[k];
        if (f.isWash) continue;
        if (
          f.minx <= pairMinX + avgExt * 0.1 && f.maxx >= pairMaxX - avgExt * 0.1
          && f.miny <= pairMinY + avgExt * 0.1 && f.maxy >= pairMaxY - avgExt * 0.1
          && f.extent >= (dist + avgExt) * 1.28
        ) {
          enclosedByHead = true;
          break;
        }
        if (!f.isDot && f.extent > avgExt * 0.36) {
          if (f.minx < otherMinX) otherMinX = f.minx;
          if (f.maxx > otherMaxX) otherMaxX = f.maxx;
          if (f.miny < otherMinY) otherMinY = f.miny;
          if (f.maxy > otherMaxY) otherMaxY = f.maxy;
          outerStrokeCount++;
        }
        if (
          !f.isDot && !f.isClosed && f.w >= dist * 0.55 && f.w > f.h * 1.2
          && Math.abs(f.cx - midX) <= dist * 0.5
          && f.cy > midY + avgExt * 0.45 && f.cy < midY + avgExt * 2.4
        ) {
          hasMouthArc = true;
        }
        if (
          !f.isDot && !f.isClosed && f.w > f.h * 1.25 && f.w >= avgExt * 0.45 && f.w <= avgExt * 1.5
          && (
            (Math.abs(f.cx - a.cx) <= avgExt * 0.45 && f.cy < a.miny && a.miny - f.cy <= avgExt * 0.8)
            || (Math.abs(f.cx - b.cx) <= avgExt * 0.45 && f.cy < b.miny && b.miny - f.cy <= avgExt * 0.8)
          )
        ) {
          browCount++;
        }
        if (
          !f.isDot && !f.isClosed && f.h > f.w * 1.4 && f.h <= avgExt * 1.4
          && Math.abs(f.cx - midX) <= avgExt * 0.35
          && f.cy >= midY - avgExt * 0.1 && f.cy <= midY + avgExt * 1.25
        ) {
          hasNoseBar = true;
        }
        if (
          !f.isDot && f.extent >= avgExt * 0.8
          && (f.maxy > pairMaxY + avgExt * 0.25 || f.miny < pairMinY - avgExt * 0.35)
        ) {
          hasCleavageOrTorso = true;
        }
      }
      if (
        !enclosedByHead && outerStrokeCount >= 3
        && otherMinX < pairMinX - avgExt * 0.15 && otherMaxX > pairMaxX + avgExt * 0.15
        && otherMinY < pairMinY - avgExt * 0.15 && otherMaxY > pairMaxY + avgExt * 0.35
      ) {
        enclosedByHead = true;
      }
      if (enclosedByHead || hasMouthArc || browCount >= 2 || hasNoseBar) continue;

      let aInner = 0; let bInner = 0;
      let aInsideTotal = 0; let bInsideTotal = 0;
      let innerPink = false;
      // A mark off center is a highlight (bubbles, balloons, eyes), unless it or the rings have a color of skin.
      const isSkin = a.skinTone || b.skinTone;
      for (let k = 0; k < feats.length; k++) {
        if (k === lobes[ai] || k === lobes[bi]) continue;
        const f = feats[k];
        const inA = f.cx >= a.minx && f.cx <= a.maxx && f.cy >= a.miny && f.cy <= a.maxy && f.extent < a.extent * 0.85;
        const inB = f.cx >= b.minx && f.cx <= b.maxx && f.cy >= b.miny && f.cy <= b.maxy && f.extent < b.extent * 0.85;
        if (inA) aInsideTotal++;
        if (inB) bInsideTotal++;
        if (f.extent > avgExt * 0.28 || (f.aspect > 2.4 && !(f.isDot && f.pinkAccent))) continue;
        const reach = isSkin || f.pinkAccent ? 0.34 : 0.22;
        if (Math.hypot(f.cx - a.cx, f.cy - a.cy) <= a.extent * reach) {
          aInner++;
          if (f.pinkAccent) innerPink = true;
        }
        if (Math.hypot(f.cx - b.cx, f.cy - b.cy) <= b.extent * reach) {
          bInner++;
          if (f.pinkAccent) innerPink = true;
        }
      }
      if (!(aInner >= 1 && bInner >= 1 && aInsideTotal <= 3 && bInsideTotal <= 3)) continue;

      const hasBreastHue = a.skinTone || b.skinTone || innerPink;
      const touchingCleavage = dist <= avgExt * 1.12;
      if (!hasBreastHue && !touchingCleavage && !hasCleavageOrTorso) continue;

      const score = Math.min(0.95, 0.82 + boost);
      if (score > best) best = score;
    }
  }
  return best;
}

function rdpSimplify(pts, eps) {
  if (pts.length <= 2) return pts;
  let maxDist = 0;
  let index = 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = lenSq < 1e-12
      ? Math.hypot(pts[i].x - a.x, pts[i].y - a.y)
      : (() => {
        const t = Math.max(0, Math.min(1, ((pts[i].x - a.x) * dx + (pts[i].y - a.y) * dy) / lenSq));
        return Math.hypot(pts[i].x - (a.x + t * dx), pts[i].y - (a.y + t * dy));
      })();
    if (d > maxDist) { maxDist = d; index = i; }
  }
  if (maxDist > eps) {
    const left = rdpSimplify(pts.slice(0, index + 1), eps);
    const right = rdpSimplify(pts.slice(index), eps);
    return left.slice(0, -1).concat(right);
  }
  return [a, b];
}

function pointSegDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax; const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function detectSwastikaCluster(feats) {
  if (feats.length < 2 || feats.length > 12) return 0;
  let minx = Infinity; let maxx = -Infinity; let miny = Infinity; let maxy = -Infinity;
  for (let i = 0; i < feats.length; i++) {
    if (feats[i].minx < minx) minx = feats[i].minx;
    if (feats[i].maxx > maxx) maxx = feats[i].maxx;
    if (feats[i].miny < miny) miny = feats[i].miny;
    if (feats[i].maxy > maxy) maxy = feats[i].maxy;
  }
  const w = maxx - minx; const h = maxy - miny;
  const extent = Math.max(w, h);
  if (extent < 1e-6 || w / Math.max(h, 1e-6) < 0.58 || w / Math.max(h, 1e-6) > 1.72) return 0;

  const cx = (minx + maxx) * 0.5;
  const cy = (miny + maxy) * 0.5;
  const eps = extent * 0.065;
  const segs = [];
  for (let i = 0; i < feats.length; i++) {
    const poly = rdpSimplify(feats[i].rawPts || feats[i].pts, eps);
    for (let j = 1; j < poly.length; j++) {
      const len = Math.hypot(poly[j].x - poly[j - 1].x, poly[j].y - poly[j - 1].y);
      if (len >= extent * 0.16) segs.push({ a: poly[j - 1], b: poly[j], len });
    }
  }
  if (segs.length < 6 || segs.length > 16) return 0;

  const centerSegs = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (pointSegDist(cx, cy, s.a.x, s.a.y, s.b.x, s.b.y) <= extent * 0.2) centerSegs.push(i);
  }
  if (centerSegs.length < 2) return 0;

  const armTips = [];
  for (const idx of centerSegs) {
    const s = segs[idx];
    const da = Math.hypot(s.a.x - cx, s.a.y - cy);
    const db = Math.hypot(s.b.x - cx, s.b.y - cy);
    if (da >= extent * 0.26) armTips.push({ x: s.a.x, y: s.a.y, segIdx: idx, ang: Math.atan2(s.a.y - cy, s.a.x - cx), r: da });
    if (db >= extent * 0.26) armTips.push({ x: s.b.x, y: s.b.y, segIdx: idx, ang: Math.atan2(s.b.y - cy, s.b.x - cx), r: db });
  }
  if (armTips.length < 4) return 0;
  armTips.sort((a, b) => a.ang - b.ang);

  const arms = [];
  for (const tip of armTips) {
    const prev = arms[arms.length - 1];
    if (prev && Math.abs(tip.ang - prev.ang) < 0.6) {
      if (tip.r > prev.r) arms[arms.length - 1] = tip;
    } else {
      arms.push(tip);
    }
  }
  if (arms.length !== 4) return 0;

  for (let i = 0; i < 4; i++) {
    const next = arms[(i + 1) % 4];
    let diff = next.ang - arms[i].ang;
    if (diff < 0) diff += Math.PI * 2;
    if (Math.abs(diff - Math.PI * 0.5) > 0.45) return 0;
  }

  let cwCount = 0; let ccwCount = 0;
  const tipTol = extent * 0.18;
  for (const arm of arms) {
    const ux = Math.cos(arm.ang); const uy = Math.sin(arm.ang);
    let foundTurn = 0;
    for (let i = 0; i < segs.length; i++) {
      if (i === arm.segIdx) continue;
      const s = segs[i];
      if (s.len < extent * 0.18 || s.len > extent * 0.72) continue;
      const da = Math.hypot(s.a.x - arm.x, s.a.y - arm.y);
      const db = Math.hypot(s.b.x - arm.x, s.b.y - arm.y);
      let hx = 0; let hy = 0;
      if (da <= tipTol && db > tipTol) { hx = (s.b.x - s.a.x) / s.len; hy = (s.b.y - s.a.y) / s.len; }
      else if (db <= tipTol && da > tipTol) { hx = (s.a.x - s.b.x) / s.len; hy = (s.a.y - s.b.y) / s.len; }
      else continue;
      const dot = ux * hx + uy * hy;
      const cross = ux * hy - uy * hx;
      if (Math.abs(dot) <= 0.55 && Math.abs(cross) >= 0.75) {
        foundTurn = cross > 0 ? 1 : -1;
        break;
      }
    }
    if (foundTurn > 0) cwCount++;
    else if (foundTurn < 0) ccwCount++;
  }
  return (cwCount === 4 || ccwCount === 4) ? 0.96 : 0;
}
