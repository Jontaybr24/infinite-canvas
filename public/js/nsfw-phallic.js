// Scale- and rotation-invariant multi-stroke & silhouette phallic shape detector.

import { colorBoost, sameInk } from './nsfw-features.js';

const PLAIN_STROKES = 14;

// Two round parts made alike: with one pen and of about the same size
function isMatchingPair(a, b) {
  const ratio = a.extent / Math.max(b.extent, 1e-6);
  return ratio >= 0.55 && ratio <= 1.82 && sameInk(a.rec.color, b.rec.color);
}

function scoreShaftDirection(feats, skipA, skipB, mx, my, ax, ay, px, py, avgExt, twinSpan) {
  const proj = [];
  const matchedIdx = [];
  const maxCorridorV = twinSpan * 0.56;
  const maxCorridorU = avgExt * 5.2;

  for (let k = 0; k < feats.length; k++) {
    if (k === skipA || k === skipB) continue;
    const f = feats[k];
    if (f.isDot || f.isWash) continue;
    let sUMin = Infinity; let sUMax = -Infinity;
    let sVMin = Infinity; let sVMax = -Infinity;
    let sVSum = 0;
    const n = f.pts.length;
    for (let i = 0; i < n; i++) {
      const dx = f.pts[i].x - mx;
      const dy = f.pts[i].y - my;
      const u = dx * px + dy * py;
      const v = dx * ax + dy * ay;
      if (u < sUMin) sUMin = u;
      if (u > sUMax) sUMax = u;
      if (v < sVMin) sVMin = v;
      if (v > sVMax) sVMax = v;
      sVSum += v;
    }
    if (n === 0) continue;
    const sMeanV = sVSum / n;
    const sUSpan = sUMax - sUMin;
    const sVSpan = sVMax - sVMin;
    if (sUMax < avgExt * 0.95 || sUMin > avgExt * 1.05 || sUMin < -avgExt * 0.85) continue;
    if (sUMax > maxCorridorU) continue;
    if (sUSpan < sVSpan * 1.15) continue;
    if (Math.abs(sMeanV) > avgExt * 0.6) continue;
    if (sVSpan > twinSpan * 0.76) continue;
    if (sVMin < -maxCorridorV * 1.25 || sVMax > maxCorridorV * 1.25) continue;

    matchedIdx.push(k);
    for (let i = 0; i < n; i++) {
      const dx = f.pts[i].x - mx;
      const dy = f.pts[i].y - my;
      proj.push({ u: dx * px + dy * py, v: dx * ax + dy * ay, k });
    }
  }
  if (proj.length < 8) return { score: 0, coreIndices: null };

  let uMin = Infinity; let uMax = -Infinity;
  for (let i = 0; i < proj.length; i++) {
    if (proj[i].u < uMin) uMin = proj[i].u;
    if (proj[i].u > uMax) uMax = proj[i].u;
  }
  // The shaft starts between the round parts (an open arc has its center further out).
  const start = feats[skipA].isClosed && feats[skipB].isClosed ? 0.6 : 0.75;
  if (uMax < avgExt * 1.22 || uMin > avgExt * start || uMin < -avgExt * 0.82) return { score: 0, coreIndices: null };
  if (uMin < -uMax * 0.42) return { score: 0, coreIndices: null };

  let vMinBody = Infinity; let vMaxBody = -Infinity;
  let vSumBody = 0; let bodyCount = 0;
  const sliceMin = [Infinity, Infinity, Infinity, Infinity];
  const sliceMax = [-Infinity, -Infinity, -Infinity, -Infinity];
  const uBodyLo = uMax * 0.28;
  const uBodyHi = uMax * 0.88;
  const uBodySpan = Math.max(1e-6, uBodyHi - uBodyLo);

  for (let i = 0; i < proj.length; i++) {
    const { u, v } = proj[i];
    if (u >= uBodyLo && u <= uBodyHi) {
      if (v < vMinBody) vMinBody = v;
      if (v > vMaxBody) vMaxBody = v;
      vSumBody += v;
      bodyCount++;
      const si = Math.min(3, Math.max(0, Math.floor(((u - uBodyLo) / uBodySpan) * 4)));
      if (v < sliceMin[si]) sliceMin[si] = v;
      if (v > sliceMax[si]) sliceMax[si] = v;
    }
  }
  if (bodyCount < 4) return { score: 0, coreIndices: null };
  const shaftW = vMaxBody - vMinBody;
  const meanV = vSumBody / bodyCount;

  if (shaftW < avgExt * 0.24 || shaftW > twinSpan * 0.74 || shaftW > uMax * 0.72) return { score: 0, coreIndices: null };
  if ((uMax - Math.max(0, uMin)) / Math.max(shaftW, 1e-6) < 1.45) return { score: 0, coreIndices: null };
  if (Math.abs(meanV) > avgExt * 0.5) return { score: 0, coreIndices: null };
  if (!(vMinBody < meanV - avgExt * 0.08 && vMaxBody > meanV + avgExt * 0.08)) return { score: 0, coreIndices: null };

  let filledSlices = 0;
  for (let si = 0; si < 4; si++) {
    if (sliceMax[si] - sliceMin[si] >= avgExt * 0.16) filledSlices++;
  }
  if (filledSlices < 3) return { score: 0, coreIndices: null };
  // Strings of two balloons run together
  if (sliceMax[3] - sliceMin[3] < (sliceMax[0] - sliceMin[0]) * 0.4) return { score: 0, coreIndices: null };
  if (hasOwnStem()) return { score: 0, coreIndices: null };

  // Notes, cherries, flowers: another line like that rises from the outer side of a round part
  function hasOwnStem() {
    return feats.some((f, k) => {
      if (k === skipA || k === skipB || matchedIdx.includes(k) || f.isDot || f.isWash || f.isClosed) return false;
      const rel = f.pts.map((p) => [(p.x - mx) * px + (p.y - my) * py, (p.x - mx) * ax + (p.y - my) * ay]).sort((p, q) => p[0] - q[0]);
      const low = rel[0], high = rel[rel.length - 1];
      return low[0] < avgExt * 0.6 && low[0] > -avgExt * 0.7 && high[0] > avgExt * 1.2
        && Math.abs(low[1]) > twinSpan * 0.34 && Math.abs(low[1]) < twinSpan * 0.62 && Math.abs(high[1] - low[1]) < (high[0] - low[0]) * 0.6;
    });
  }

  const isFlower = feats.filter((f) => f.isRoundLobe).length > 4; // or the blades of a fan
  // Both sides of the shaft are drawn with one pen, in strokes longer than the round parts are wide.
  const drawnWith = (ink) => {
    let inkMin = Infinity; let inkMax = -Infinity; let inkLen = 0;
    for (let i = 0; i < proj.length; i++) {
      const { u, v, k } = proj[i];
      const f = feats[k];
      if ((f.isRoundLobe && f.aspect < 1.5 && (isFlower || f.rCv < 0.22)) || !sameInk(f.rec.color, ink)) continue;
      if (f.extent > inkLen) inkLen = f.extent;
      if (u < uBodyLo || u > uBodyHi) continue;
      if (v < inkMin) inkMin = v;
      if (v > inkMax) inkMax = v;
    }
    return inkLen >= avgExt * 1.2 && inkMax - inkMin >= shaftW * 0.6;
  };
  // Usually it is the pen of the round parts. Strings, stems, noodles, petals and tables next to two circles
  // fail here, so parts in different colors or sizes only count when the shaft is plain to see: straight, even
  // and standing right between two rings in a drawing of few lines.
  const a = feats[skipA];
  const b = feats[skipB];
  if (!isMatchingPair(a, b) || !drawnWith(a.rec.color)) {
    const widths = [0, 1, 2].map((si) => sliceMax[si] - sliceMin[si]);
    const isPlain = a.isRoundLobe && b.isRoundLobe && a.isClosed && b.isClosed
      && matchedIdx.length <= 4 && feats.length <= PLAIN_STROKES
      && uMin <= avgExt * 0.5 && uMax >= avgExt * 1.5 && Math.abs(meanV) <= avgExt * 0.25
      && shaftW <= (twinSpan - avgExt) * 0.85 && Math.max(...widths) <= Math.min(...widths) * 1.4
      && matchedIdx.some((k) => drawnWith(feats[k].rec.color));
    if (!isPlain) return { score: 0, coreIndices: null };
  }

  let hasTipClosure = false;
  const tipStartU = uMax * 0.68;
  for (let k = 0; k < feats.length; k++) {
    if (k === skipA || k === skipB) continue;
    const f = feats[k];
    if (f.isDot || f.isWash) continue;
    let tMinV = Infinity; let tMaxV = -Infinity; let tCount = 0;
    for (let i = 0; i < f.pts.length; i++) {
      const dx = f.pts[i].x - mx;
      const dy = f.pts[i].y - my;
      const u = dx * px + dy * py;
      if (u < tipStartU || u > uMax * 1.15) continue;
      const v = dx * ax + dy * ay;
      if (v < tMinV) tMinV = v;
      if (v > tMaxV) tMaxV = v;
      tCount++;
    }
    if (tCount >= 3 && tMinV < meanV - shaftW * 0.16 && tMaxV > meanV + shaftW * 0.16) {
      hasTipClosure = true;
      break;
    }
  }
  const lobeDist = Math.max(1e-6, twinSpan - avgExt);
  if (!hasTipClosure && shaftW > lobeDist * 0.82) return { score: 0, coreIndices: null };

  // Reject crossed/splayed scissor blades when there is no closed rounded tip
  if (!hasTipClosure && matchedIdx.length >= 2) {
    let crossedCount = 0;
    for (let mi = 0; mi < matchedIdx.length; mi++) {
      const f = feats[matchedIdx[mi]];
      const p0 = f.pts[0];
      const p1 = f.pts[f.pts.length - 1];
      const v0 = (p0.x - mx) * ax + (p0.y - my) * ay - meanV;
      const v1 = (p1.x - mx) * ax + (p1.y - my) * ay - meanV;
      if (v0 * v1 < -((shaftW * 0.14) ** 2)) crossedCount++;
    }
    if (crossedCount >= 2) return { score: 0, coreIndices: null };
  }

  // Reject tall letters between round ones ("noodle", "bald"): open lines standing on the same
  // baseline as both circles.
  if (!hasTipClosure && matchedIdx.length >= 2) {
    const baseOf = (f) => {
      let low = Infinity;
      for (let i = 0; i < f.pts.length; i++) {
        const u = (f.pts[i].x - mx) * px + (f.pts[i].y - my) * py;
        if (u < low) low = u;
      }
      return low;
    };
    const line = Math.max(baseOf(feats[skipA]), baseOf(feats[skipB]));
    if (matchedIdx.every((k) => Math.abs(baseOf(feats[k]) - line) <= avgExt * 0.16)) {
      return { score: 0, coreIndices: null };
    }
  }

  // Reject stripes on a wide closed body that the two circles sit outside of (bees, beetles)
  for (let k = 0; k < feats.length; k++) {
    if (k === skipA || k === skipB || matchedIdx.includes(k) || !feats[k].isClosed) continue;
    const body = feats[k];
    const inside = (x, y, slack) => Math.abs(x - body.cx) <= body.w * 0.5 + slack && Math.abs(y - body.cy) <= body.h * 0.5 + slack;
    if (Math.min(body.w, body.h) < shaftW * 1.6 || inside(feats[skipA].cx, feats[skipA].cy, 0) || inside(feats[skipB].cx, feats[skipB].cy, 0)) continue;
    if (matchedIdx.every((m) => feats[m].pts.every((q) => inside(q.x, q.y, shaftW * 0.1)))) {
      return { score: 0, coreIndices: null };
    }
  }

  // Reject striped bodies (bees, banded rockets, ladders) with >= 2 perpendicular interior stripes
  let interiorCrossStripes = 0;
  for (let k = 0; k < feats.length; k++) {
    if (k === skipA || k === skipB || matchedIdx.includes(k)) continue;
    const f = feats[k];
    if (f.isDot || f.isWash || f.isRoundLobe) continue;
    let cUMin = Infinity; let cUMax = -Infinity; let cVMin = Infinity; let cVMax = -Infinity;
    for (let i = 0; i < f.pts.length; i++) {
      const dx = f.pts[i].x - mx;
      const dy = f.pts[i].y - my;
      const u = dx * px + dy * py;
      const v = dx * ax + dy * ay;
      if (u < cUMin) cUMin = u;
      if (u > cUMax) cUMax = u;
      if (v < cVMin) cVMin = v;
      if (v > cVMax) cVMax = v;
    }
    const cUSpan = cUMax - cUMin;
    const cVSpan = cVMax - cVMin;
    if (
      cUMin >= uMax * 0.10 && cUMax <= uMax * 0.86
      && cVSpan >= shaftW * 0.52 && cUSpan <= cVSpan * 0.55
      && cVMin <= meanV && cVMax >= meanV
    ) {
      interiorCrossStripes++;
    }
  }
  if (interiorCrossStripes >= 2) return { score: 0, coreIndices: null };

  for (let k = 0; k < feats.length; k++) {
    if (k === skipA || k === skipB || matchedIdx.includes(k)) continue;
    const f = feats[k];
    if (!f.isRoundLobe || !f.isClosed) continue;
    const dx = f.cx - mx;
    const dy = f.cy - my;
    const u = dx * px + dy * py;
    const v = dx * ax + dy * ay;
    if (
      u >= uMax * 0.2 && u <= uMax * 0.82
      && Math.abs(v - meanV) <= shaftW * 0.42
      && f.extent >= shaftW * 0.22 && f.extent <= shaftW * 0.88
    ) {
      return { score: 0, coreIndices: null };
    }
  }

  return { score: 0.84, coreIndices: [skipA, skipB, ...matchedIdx] };
}

// Round like a circle or an ellipse, not a gem, a leaf or a sail.
function isSmoothlyRound(f) {
  if (!f.isClosed) return true;
  const n = f.pts.length;
  let xx = 0; let xy = 0; let yy = 0;
  for (let i = 0; i < n; i++) {
    const dx = f.pts[i].x - f.cx;
    const dy = f.pts[i].y - f.cy;
    xx += dx * dx; xy += dx * dy; yy += dy * dy;
  }
  const mid = (xx + yy) / 2;
  const dev = Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy);
  const long = Math.sqrt((mid + dev) / Math.max(mid - dev, 1e-12));
  return f.rCv <= (long - 1) * 0.3 + 0.12;
}

function detectMultiStrokePhallic(feats, boost) {
  const lobes = [];
  let curved = 0;
  for (let i = 0; i < feats.length; i++) {
    if (!feats[i].isCurvedLobe || feats[i].isWash) continue;
    curved++;
    if (isSmoothlyRound(feats[i])) lobes.push(i);
  }
  if (lobes.length < 2 || curved > 14) return { score: 0, coreIndices: null };

  let best = 0;
  let bestCore = null;
  for (let ai = 0; ai < lobes.length; ai++) {
    for (let bi = ai + 1; bi < lobes.length; bi++) {
      const a = feats[lobes[ai]];
      const b = feats[lobes[bi]];
      const ratio = a.extent / Math.max(b.extent, 1e-6);
      if (ratio < 0.45 || ratio > 2.2) continue;
      const avgExt = (a.extent + b.extent) * 0.5;
      const dist = Math.hypot(b.cx - a.cx, b.cy - a.cy);
      if (dist < avgExt * 0.42 || dist > avgExt * 1.95) continue;

      const ax = (b.cx - a.cx) / dist;
      const ay = (b.cy - a.cy) / dist;
      const px = -ay;
      const py = ax;
      const mx = (a.cx + b.cx) * 0.5;
      const my = (a.cy + b.cy) * 0.5;
      const twinSpan = dist + avgExt;

      const rPos = scoreShaftDirection(feats, lobes[ai], lobes[bi], mx, my, ax, ay, px, py, avgExt, twinSpan);
      const rNeg = scoreShaftDirection(feats, lobes[ai], lobes[bi], mx, my, ax, ay, -px, -py, avgExt, twinSpan);
      const pick = rPos.score >= rNeg.score ? rPos : rNeg;
      if (pick.score > 0) {
        const score = Math.min(0.98, pick.score + boost);
        if (score > best) { best = score; bestCore = pick.coreIndices; }
      }
    }
  }
  return { score: best, coreIndices: bestCore };
}

function touch(a, b) {
  const near = Math.max(a.extent, b.extent) * 0.08 + (a.width + b.width) / 2;
  return a.pts.some((p) => b.pts.some((q) => Math.abs(p.x - q.x) <= near && Math.abs(p.y - q.y) <= near));
}

function detectSilhouettePhallic(feats, boost) {
  const active = feats.filter((f) => !f.isWash);
  // Single/few-stroke continuous outlines only (complex multi-stroke figures use detectMultiStrokePhallic)
  if (active.length === 0 || active.length > 3) return 0;
  if (active.length > 1 && !active.every((f) => active.some((o) => o !== f && touch(f, o)))) return 0; // "Zzz", birds
  const pts = [];
  for (let i = 0; i < active.length; i++) {
    const p = active[i].pts;
    for (let j = 0; j < p.length; j++) {
      pts.push(p[j]);
      if (j + 1 < p.length) {
        // Interpolate midpoint samples so long segments never skip across profile bins
        pts.push({
          x: (p[j].x + p[j + 1].x) * 0.5,
          y: (p[j].y + p[j + 1].y) * 0.5,
        });
      }
    }
  }
  if (pts.length < 18) return 0;

  let mx = 0; let my = 0;
  for (let i = 0; i < pts.length; i++) { mx += pts[i].x; my += pts[i].y; }
  mx /= pts.length; my /= pts.length;

  let cxx = 0; let cxy = 0; let cyy = 0;
  for (let i = 0; i < pts.length; i++) {
    const dx = pts[i].x - mx; const dy = pts[i].y - my;
    cxx += dx * dx; cxy += dx * dy; cyy += dy * dy;
  }
  const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const ux = Math.cos(theta); const uy = Math.sin(theta);
  const vx = -uy; const vy = ux;

  const n = pts.length;
  const us = new Float64Array(n); const vs = new Float64Array(n);
  let uMin = Infinity; let uMax = -Infinity; let vMin = Infinity; let vMax = -Infinity;
  for (let i = 0; i < n; i++) {
    const dx = pts[i].x - mx; const dy = pts[i].y - my;
    const u = dx * ux + dy * uy; const v = dx * vx + dy * vy;
    us[i] = u; vs[i] = v;
    if (u < uMin) uMin = u; if (u > uMax) uMax = u;
    if (v < vMin) vMin = v; if (v > vMax) vMax = v;
  }
  const L = uMax - uMin; const W = vMax - vMin;
  if (L < 1e-6 || W < 1e-6 || L / W < 1.25 || L / W > 4.2) return 0;

  const B = 10;
  const bMin = new Float64Array(B).fill(Infinity);
  const bMax = new Float64Array(B).fill(-Infinity);
  const bCnt = new Int32Array(B);
  for (let i = 0; i < n; i++) {
    const idx = Math.min(B - 1, Math.max(0, Math.floor(((us[i] - uMin) / L) * B)));
    if (vs[i] < bMin[idx]) bMin[idx] = vs[i];
    if (vs[i] > bMax[idx]) bMax[idx] = vs[i];
    bCnt[idx]++;
  }
  const span = new Float64Array(B);
  for (let k = 0; k < B; k++) span[k] = bCnt[k] > 0 ? (bMax[k] - bMin[k]) : 0;

  const flipped = Math.max(span[7], span[8], span[9]) > Math.max(span[0], span[1], span[2]);
  const getSpan = (k) => span[flipped ? (B - 1 - k) : k];
  const getCnt = (k) => bCnt[flipped ? (B - 1 - k) : k];
  const getMin = (k) => bMin[flipped ? (B - 1 - k) : k];
  const getMax = (k) => bMax[flipped ? (B - 1 - k) : k];

  let shaftSum = 0; let shaftMin = Infinity; let shaftMax = 0; let shaftMidSum = 0;
  for (let k = 4; k <= 7; k++) {
    if (getCnt(k) < 1) return 0;
    const s = getSpan(k);
    shaftSum += s;
    if (s < shaftMin) shaftMin = s;
    if (s > shaftMax) shaftMax = s;
    shaftMidSum += (getMin(k) + getMax(k)) * 0.5;
  }
  const shaftMean = shaftSum / 4;
  const shaftCenterV = shaftMidSum / 4;
  if (shaftMean < L * 0.14 || shaftMin < L * 0.10 || shaftMax / Math.max(shaftMin, 1e-6) > 1.72) return 0;

  const baseSpan = Math.max(getSpan(0), getSpan(1), getSpan(2));
  const baseRatio = baseSpan / Math.max(shaftMean, 1e-6);
  if (baseRatio < 1.48 || baseRatio > 3.5 || getSpan(9) > shaftMean * 1.24) return 0;

  if (getSpan(8) < shaftMean * 0.72 && getSpan(9) < shaftMean * 0.42 && getSpan(7) > getSpan(8) * 1.18) return 0;
  if (getSpan(0) > getSpan(1) * 1.12 && getSpan(0) > getSpan(2) * 1.28) return 0;

  for (let i = 0; i < active.length; i++) {
    const f = active[i];
    if (!f.isRoundLobe || !f.isClosed) continue;
    const u = (f.cx - mx) * ux + (f.cy - my) * uy;
    const v = (f.cx - mx) * vx + (f.cy - my) * vy;
    const t = flipped ? (uMax - u) / L : (u - uMin) / L;
    if (t >= 0.32 && t <= 0.80 && Math.abs(v - shaftCenterV) <= shaftMean * 0.45 && f.extent <= shaftMean * 0.9) return 0;
  }
  if (active.length >= 2) {
    let tipCrosses = false;
    for (let i = 0; i < active.length; i++) {
      const f = active[i];
      let tMinV = Infinity; let tMaxV = -Infinity; let cnt = 0;
      for (let j = 0; j < f.pts.length; j++) {
        const u = (f.pts[j].x - mx) * ux + (f.pts[j].y - my) * uy;
        const t = flipped ? (uMax - u) / L : (u - uMin) / L;
        if (t < 0.72) continue;
        const v = (f.pts[j].x - mx) * vx + (f.pts[j].y - my) * vy;
        if (v < tMinV) tMinV = v; if (v > tMaxV) tMaxV = v; cnt++;
      }
      if (cnt >= 3 && tMinV < shaftCenterV - shaftMean * 0.16 && tMaxV > shaftCenterV + shaftMean * 0.16) {
        tipCrosses = true; break;
      }
    }
    if (!tipCrosses) return 0;
  }

  let leftLobeMinT = Infinity; let rightLobeMinT = Infinity; let centerMinT = Infinity;
  let leftReach = 0; let rightReach = 0;
  for (let i = 0; i < n; i++) {
    const t = flipped ? (uMax - us[i]) / L : (us[i] - uMin) / L;
    if (t > 0.36) continue;
    const dv = vs[i] - shaftCenterV;
    if (dv < -leftReach) leftReach = -dv;
    if (dv > rightReach) rightReach = dv;
    if (dv < -baseSpan * 0.13) { if (t < leftLobeMinT) leftLobeMinT = t; }
    else if (dv > baseSpan * 0.13) { if (t < rightLobeMinT) rightLobeMinT = t; }
    else if (Math.abs(dv) <= baseSpan * 0.08) { if (t < centerMinT) centerMinT = t; }
  }
  if (leftReach < shaftMean * 0.62 || rightReach < shaftMean * 0.62) return 0;
  if (Math.abs(leftReach - rightReach) / Math.max(baseSpan, 1e-6) > 0.32) return 0;

  const lobeFloor = Math.max(leftLobeMinT, rightLobeMinT);
  if (!(Number.isFinite(lobeFloor) && lobeFloor < 0.12 && centerMinT > lobeFloor + 0.018)) return 0;
  return Math.min(0.95, 0.78 + boost);
}

export function detectPhallicCluster(feats) {
  const boost = colorBoost(feats);
  const multi = detectMultiStrokePhallic(feats, boost);
  const sil = detectSilhouettePhallic(feats, boost);
  return multi.score >= sil ? multi : { score: sil, coreIndices: null };
}
