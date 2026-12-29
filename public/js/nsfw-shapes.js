// Scale- and rotation-invariant geometric NSFW shape detectors (pure JS, zero dependencies).

function parseHexRgb(hex) {
  if (typeof hex !== 'string' || hex.length < 7 || hex[0] !== '#') return null;
  const v = parseInt(hex.slice(1, 7), 16);
  if (Number.isNaN(v)) return null;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function isSkinTone(hex) {
  const rgb = parseHexRgb(hex);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  if (r < 115 || g < 62 || b < 36) return false;
  if (r <= g || g <= b) return false;
  const rg = r - g;
  const gb = g - b;
  const rb = r - b;
  return rg >= 10 && rg <= 95 && rb >= 22 && rb <= 145 && gb >= 4 && gb <= 80;
}

export function isPinkAccent(hex) {
  const rgb = parseHexRgb(hex);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return r >= 165 && r - g >= 35 && r - b >= 18 && b >= g * 0.72 && g <= 185;
}

export function getStrokePoints(rec) {
  if (rec._relPts && rec._ptCount > 0) {
    const rel = rec._relPts;
    const n = rec._ptCount;
    const ox = rec.ox || 0;
    const oy = rec.oy || 0;
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const j = i * 3;
      out[i] = { x: ox + rel[j], y: oy + rel[j + 1] };
    }
    return out;
  }
  if (Array.isArray(rec._pts) && rec._pts.length > 0) return rec._pts;
  return [];
}

export function resampleUniform(pts, maxSamples = 48, minSamples = 24) {
  const n = pts.length;
  if (n <= 1) return pts.slice();
  const cum = new Float64Array(n);
  let total = 0;
  for (let i = 1; i < n; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    cum[i] = total;
  }
  if (total < 1e-9) return [pts[0]];
  const count = Math.max(minSamples, Math.min(maxSamples, Math.ceil(n * 1.5)));
  const out = new Array(count);
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const target = (total * k) / (count - 1);
    while (seg < n - 2 && cum[seg + 1] < target) seg++;
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 1e-9 ? (target - cum[seg]) / segLen : 0;
    out[k] = {
      x: pts[seg].x + (pts[seg + 1].x - pts[seg].x) * t,
      y: pts[seg].y + (pts[seg + 1].y - pts[seg].y) * t,
    };
  }
  return out;
}

export function extractStrokeFeatures(rec) {
  const raw = getStrokePoints(rec);
  const pts = resampleUniform(raw, 48);
  let minx = Infinity;
  let maxx = -Infinity;
  let miny = Infinity;
  let maxy = -Infinity;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minx) minx = p.x;
    if (p.x > maxx) maxx = p.x;
    if (p.y < miny) miny = p.y;
    if (p.y > maxy) maxy = p.y;
    sx += p.x;
    sy += p.y;
  }
  if (!Number.isFinite(minx)) {
    const b = rec._bbox || { minx: 0, maxx: 0, miny: 0, maxy: 0 };
    minx = b.minx; maxx = b.maxx; miny = b.miny; maxy = b.maxy;
  }
  const w = Math.max(0, maxx - minx);
  const h = Math.max(0, maxy - miny);
  const extent = Math.max(w, h, rec.width || 0, 1e-6);
  const cx = pts.length > 0 ? sx / pts.length : (minx + maxx) * 0.5;
  const cy = pts.length > 0 ? sy / pts.length : (miny + maxy) * 0.5;

  let pathLen = 0;
  for (let i = 1; i < pts.length; i++) {
    pathLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const endDist = pts.length >= 2
    ? Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y)
    : 0;

  let rSum = 0;
  for (let i = 0; i < pts.length; i++) {
    rSum += Math.hypot(pts[i].x - cx, pts[i].y - cy);
  }
  const meanR = pts.length > 0 ? rSum / pts.length : 0;
  let rVar = 0;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - cx, pts[i].y - cy) - meanR;
    rVar += d * d;
  }
  const rCv = meanR > 1e-6 ? Math.sqrt(rVar / Math.max(1, pts.length)) / meanR : 1;

  const spanMin = Math.max(Math.min(w, h), 1e-6);
  const spanMax = Math.max(w, h, 1e-6);
  const aspect = spanMax / spanMin;
  // Midpoint sagitta ratio: distinguishes curved arcs (90-180 deg) from straight diagonals
  let maxSagitta = 0;
  if (pts.length >= 3 && endDist > 1e-6) {
    const p0 = pts[0];
    const p1 = pts[pts.length - 1];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    for (let i = 1; i < pts.length - 1; i++) {
      const dist = Math.abs((pts[i].x - p0.x) * dy - (pts[i].y - p0.y) * dx) / endDist;
      if (dist > maxSagitta) maxSagitta = dist;
    }
  }
  const sagittaRatio = endDist > 1e-6 ? maxSagitta / endDist : 0;

  const isClosed = pathLen > 1e-6 && (endDist / pathLen <= 0.28 || endDist <= extent * 0.44);
  const isDot = pts.length <= 2 || (Math.max(w, h) <= (rec.width || 1) * 2.2 && pathLen <= (rec.width || 1) * 3.5);
  const isRoundLobe = !isDot
    && pathLen >= extent * 1.9
    && aspect <= 1.95
    && rCv <= 0.36
    && (isClosed || pathLen >= extent * 2.15);
  const isCurvedLobe = isRoundLobe || (
    !isDot
    && pathLen >= extent * 1.35
    && aspect <= 2.15
    && endDist / Math.max(pathLen, 1e-6) <= 0.92
    && sagittaRatio >= 0.14
  );

  return {
    id: rec.id,
    rec,
    rawPts: raw,
    pts,
    minx, maxx, miny, maxy,
    w, h, extent, cx, cy,
    pathLen, endDist, meanR, rCv, aspect,
    isClosed, isDot, isRoundLobe, isCurvedLobe,
    skinTone: isSkinTone(rec.color),
    pinkAccent: isPinkAccent(rec.color),
    width: rec.width || 1,
    nsfw: Boolean(rec.nsfw),
  };
}

function colorBoost(feats) {
  let skin = 0;
  let pink = 0;
  for (let i = 0; i < feats.length; i++) {
    if (feats[i].skinTone) skin++;
    if (feats[i].pinkAccent) pink++;
  }
  if (skin > 0 && pink > 0) return 0.16;
  if (skin >= Math.max(1, Math.ceil(feats.length * 0.4))) return 0.1;
  return 0;
}

function scoreShaftDirection(feats, skipA, skipB, mx, my, ax, ay, px, py, avgExt, twinSpan) {
  // Collect ONLY strokes that lie inside the local perpendicular shaft corridor of the twin lobes
  // so surrounding scene/body/arm/leg strokes never break detection.
  const proj = [];
  const matchedIdx = [];
  const maxCorridorV = twinSpan * 0.56;
  const maxCorridorU = avgExt * 5.2;

  for (let k = 0; k < feats.length; k++) {
    if (k === skipA || k === skipB) continue;
    const f = feats[k];
    if (f.isDot) continue;
    let sUMin = Infinity;
    let sUMax = -Infinity;
    let sVMin = Infinity;
    let sVMax = -Infinity;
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
    // Must extend meaningfully along +u from near the lobes, be elongated along u, and stay in corridor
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
      proj.push({ u: dx * px + dy * py, v: dx * ax + dy * ay });
    }
  }
  if (proj.length < 8) return { score: 0, coreIndices: null };

  let uMin = Infinity;
  let uMax = -Infinity;
  for (let i = 0; i < proj.length; i++) {
    if (proj[i].u < uMin) uMin = proj[i].u;
    if (proj[i].u > uMax) uMax = proj[i].u;
  }
  if (uMax < avgExt * 1.15 || uMin > avgExt * 0.75 || uMin < -avgExt * 0.82) return { score: 0, coreIndices: null };

  // Evaluate 4 slices along the shaft body [0.28..0.88] * uMax to confirm an elongated 2D cylinder
  let vMinBody = Infinity;
  let vMaxBody = -Infinity;
  let vSumBody = 0;
  let bodyCount = 0;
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

  if (shaftW < avgExt * 0.24) return { score: 0, coreIndices: null };
  if (shaftW > twinSpan * 0.74) return { score: 0, coreIndices: null };
  if (shaftW > uMax * 0.72) return { score: 0, coreIndices: null };
  if ((uMax - Math.max(0, uMin)) / Math.max(shaftW, 1e-6) < 1.45) return { score: 0, coreIndices: null };
  if (Math.abs(meanV) > avgExt * 0.5) return { score: 0, coreIndices: null };
  if (!(vMinBody < meanV - avgExt * 0.08 && vMaxBody > meanV + avgExt * 0.08)) return { score: 0, coreIndices: null };

  let filledSlices = 0;
  for (let si = 0; si < 4; si++) {
    if (sliceMax[si] - sliceMin[si] >= avgExt * 0.16) filledSlices++;
  }
  if (filledSlices < 3) return { score: 0, coreIndices: null };

  return { score: 0.84, coreIndices: [skipA, skipB, ...matchedIdx] };
}

function detectMultiStrokePhallic(feats, boost) {
  const lobes = [];
  for (let i = 0; i < feats.length; i++) {
    if (feats[i].isCurvedLobe) lobes.push(i);
  }
  if (lobes.length < 2 || lobes.length > 14) return { score: 0, coreIndices: null };

  let best = 0;
  let bestCore = null;
  for (let ai = 0; ai < lobes.length; ai++) {
    for (let bi = ai + 1; bi < lobes.length; bi++) {
      const a = feats[lobes[ai]];
      const b = feats[lobes[bi]];
      const ratio = a.extent / Math.max(b.extent, 1e-6);
      if (ratio < 0.42 || ratio > 2.38) continue;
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
        if (score > best) {
          best = score;
          bestCore = pick.coreIndices;
        }
      }
    }
  }
  return { score: best, coreIndices: bestCore };
}

function detectSilhouettePhallic(feats, boost) {
  if (feats.length === 0 || feats.length > 10) return 0;
  const pts = [];
  for (let i = 0; i < feats.length; i++) {
    const p = feats[i].pts;
    for (let j = 0; j < p.length; j++) pts.push(p[j]);
  }
  if (pts.length < 18) return 0;

  // PCA principal axis
  let mx = 0;
  let my = 0;
  for (let i = 0; i < pts.length; i++) { mx += pts[i].x; my += pts[i].y; }
  mx /= pts.length;
  my /= pts.length;

  let cxx = 0;
  let cxy = 0;
  let cyy = 0;
  for (let i = 0; i < pts.length; i++) {
    const dx = pts[i].x - mx;
    const dy = pts[i].y - my;
    cxx += dx * dx;
    cxy += dx * dy;
    cyy += dy * dy;
  }
  const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const ux = Math.cos(theta);
  const uy = Math.sin(theta);
  const vx = -uy;
  const vy = ux;

  const n = pts.length;
  const us = new Float64Array(n);
  const vs = new Float64Array(n);
  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (let i = 0; i < n; i++) {
    const dx = pts[i].x - mx;
    const dy = pts[i].y - my;
    const u = dx * ux + dy * uy;
    const v = dx * vx + dy * vy;
    us[i] = u;
    vs[i] = v;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const L = uMax - uMin;
  const W = vMax - vMin;
  if (L < 1e-6 || W < 1e-6) return 0;
  const aspect = L / W;
  if (aspect < 1.25 || aspect > 4.2) return 0;

  // Compute 10-bin width profile along principal axis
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

  const leftWide = Math.max(span[0], span[1], span[2]);
  const rightWide = Math.max(span[7], span[8], span[9]);
  const flipped = rightWide > leftWide;
  const getSpan = (k) => span[flipped ? (B - 1 - k) : k];
  const getCnt = (k) => bCnt[flipped ? (B - 1 - k) : k];
  const getMin = (k) => bMin[flipped ? (B - 1 - k) : k];
  const getMax = (k) => bMax[flipped ? (B - 1 - k) : k];

  // Shaft region bins 4..7 must all be present, parallel, and genuinely dual-walled
  let shaftSum = 0;
  let shaftMin = Infinity;
  let shaftMax = 0;
  let shaftMidSum = 0;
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
  if (shaftMean < L * 0.14 || shaftMin < L * 0.10) return 0;
  if (shaftMax / Math.max(shaftMin, 1e-6) > 1.72) return 0;

  // Bulbous wide base vs narrower shaft, and rounded non-flaring tip
  const baseSpan = Math.max(getSpan(0), getSpan(1), getSpan(2));
  const baseRatio = baseSpan / Math.max(shaftMean, 1e-6);
  if (baseRatio < 1.52 || baseRatio > 3.5) return 0;
  if (getSpan(9) > shaftMean * 1.18) return 0;

  // Base bilateral symmetry + re-entrant twin-lobe cleft test (distinguishes twin lobes from single mushroom/tree cap)
  let leftLobeMinT = Infinity;
  let rightLobeMinT = Infinity;
  let centerMinT = Infinity;
  let leftReach = 0;
  let rightReach = 0;
  for (let i = 0; i < n; i++) {
    const t = flipped ? (uMax - us[i]) / L : (us[i] - uMin) / L;
    if (t > 0.36) continue;
    const dv = vs[i] - shaftCenterV;
    if (dv < -leftReach) leftReach = -dv;
    if (dv > rightReach) rightReach = dv;
    if (dv < -baseSpan * 0.13) {
      if (t < leftLobeMinT) leftLobeMinT = t;
    } else if (dv > baseSpan * 0.13) {
      if (t < rightLobeMinT) rightLobeMinT = t;
    } else if (Math.abs(dv) <= baseSpan * 0.08) {
      if (t < centerMinT) centerMinT = t;
    }
  }
  if (leftReach < shaftMean * 0.62 || rightReach < shaftMean * 0.62) return 0;
  const symDiff = Math.abs(leftReach - rightReach) / Math.max(baseSpan, 1e-6);
  if (symDiff > 0.32) return 0;

  const lobeFloor = Math.max(leftLobeMinT, rightLobeMinT);
  const hasCleft = Number.isFinite(lobeFloor) && lobeFloor < 0.12 && centerMinT > lobeFloor + 0.032;
  if (!hasCleft) return 0;

  return Math.min(0.95, 0.78 + boost);
}

export function detectPhallicCluster(feats) {
  const boost = colorBoost(feats);
  const multi = detectMultiStrokePhallic(feats, boost);
  const sil = detectSilhouettePhallic(feats, boost);
  if (multi.score >= sil) return multi;
  return { score: sil, coreIndices: null };
}

export function detectAnatomicalPairCluster(feats) {
  const lobes = [];
  for (let i = 0; i < feats.length; i++) {
    if (feats[i].isRoundLobe) lobes.push(i);
  }
  if (lobes.length < 2 || lobes.length > 8) return 0;

  const boost = colorBoost(feats);
  let best = 0;

  for (let ai = 0; ai < lobes.length; ai++) {
    for (let bi = ai + 1; bi < lobes.length; bi++) {
      const a = feats[lobes[ai]];
      const b = feats[lobes[bi]];
      // Paired anatomical domes must share the same (or very close) stroke color
      if (a.rec.color !== b.rec.color) {
        const ra = parseHexRgb(a.rec.color);
        const rb = parseHexRgb(b.rec.color);
        if (!ra || !rb || Math.hypot(ra[0] - rb[0], ra[1] - rb[1], ra[2] - rb[2]) > 65) continue;
      }
      const ratio = a.extent / Math.max(b.extent, 1e-6);
      if (ratio < 0.65 || ratio > 1.54) continue;
      const avgExt = (a.extent + b.extent) * 0.5;
      const dist = Math.hypot(b.cx - a.cx, b.cy - a.cy);
      if (dist < avgExt * 0.62 || dist > avgExt * 1.55) continue;

      const pairMinX = Math.min(a.minx, b.minx);
      const pairMaxX = Math.max(a.maxx, b.maxx);
      const pairMinY = Math.min(a.miny, b.miny);
      const pairMaxY = Math.max(a.maxy, b.maxy);

      // Face / head guard: reject if an enclosing outer loop OR multi-stroke face/head outline
      // wraps around both circles (like cartoon faces/characters), or a mouth arc sits beneath.
      let enclosedByHead = false;
      let hasMouthArc = false;
      const midX = (a.cx + b.cx) * 0.5;
      const midY = (a.cy + b.cy) * 0.5;
      let otherMinX = Infinity;
      let otherMaxX = -Infinity;
      let otherMinY = Infinity;
      let otherMaxY = -Infinity;
      let outerStrokeCount = 0;

      for (let k = 0; k < feats.length; k++) {
        if (k === lobes[ai] || k === lobes[bi]) continue;
        const f = feats[k];
        if (
          f.minx <= pairMinX + avgExt * 0.1
          && f.maxx >= pairMaxX - avgExt * 0.1
          && f.miny <= pairMinY + avgExt * 0.1
          && f.maxy >= pairMaxY - avgExt * 0.1
          && f.extent >= (dist + avgExt) * 1.28
        ) {
          enclosedByHead = true;
          break;
        }
        // Track surrounding non-dot strokes to detect multi-stroke head/face outlines (e.g. cartoon characters)
        if (!f.isDot && f.extent > avgExt * 0.36) {
          if (f.minx < otherMinX) otherMinX = f.minx;
          if (f.maxx > otherMaxX) otherMaxX = f.maxx;
          if (f.miny < otherMinY) otherMinY = f.miny;
          if (f.maxy > otherMaxY) otherMaxY = f.maxy;
          outerStrokeCount++;
        }
        // Horizontal smile / mouth curve positioned beneath both circles
        if (
          !f.isDot
          && !f.isClosed
          && f.w >= dist * 0.55
          && f.w > f.h * 1.2
          && Math.abs(f.cx - midX) <= dist * 0.5
          && f.cy > midY + avgExt * 0.45
          && f.cy < midY + avgExt * 2.4
        ) {
          hasMouthArc = true;
        }
      }
      if (
        !enclosedByHead
        && outerStrokeCount >= 3
        && otherMinX < pairMinX - avgExt * 0.15
        && otherMaxX > pairMaxX + avgExt * 0.15
        && otherMinY < pairMinY - avgExt * 0.15
        && otherMaxY > pairMaxY + avgExt * 0.35
      ) {
        enclosedByHead = true;
      }
      if (enclosedByHead || hasMouthArc) continue;

      // Evidence 1: each dome contains a single centered small dot/areola (not a face or speech bubble full of strokes)
      let aInner = 0;
      let bInner = 0;
      let aInsideTotal = 0;
      let bInsideTotal = 0;
      for (let k = 0; k < feats.length; k++) {
        if (k === lobes[ai] || k === lobes[bi]) continue;
        const f = feats[k];
        const inA = f.cx >= a.minx && f.cx <= a.maxx && f.cy >= a.miny && f.cy <= a.maxy && f.extent < a.extent * 0.85;
        const inB = f.cx >= b.minx && f.cx <= b.maxx && f.cy >= b.miny && f.cy <= b.maxy && f.extent < b.extent * 0.85;
        if (inA) aInsideTotal++;
        if (inB) bInsideTotal++;
        if (f.extent > avgExt * 0.28) continue;
        if (Math.hypot(f.cx - a.cx, f.cy - a.cy) <= a.extent * 0.34) aInner++;
        if (Math.hypot(f.cx - b.cx, f.cy - b.cy) <= b.extent * 0.34) bInner++;
      }
      if (aInner >= 1 && bInner >= 1 && aInsideTotal <= 2 && bInsideTotal <= 2) {
        const score = Math.min(0.95, 0.8 + boost);
        if (score > best) best = score;
        continue;
      }

      // Evidence 2: touching skin-tone domes with central vertical cleavage cleft
      if (dist <= avgExt * 1.15 && (a.skinTone || b.skinTone)) {
        const score = Math.min(0.88, 0.72 + boost);
        if (score > best) best = score;
      }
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
    let d;
    if (lenSq < 1e-12) {
      d = Math.hypot(pts[i].x - a.x, pts[i].y - a.y);
    } else {
      const t = Math.max(0, Math.min(1, ((pts[i].x - a.x) * dx + (pts[i].y - a.y) * dy) / lenSq));
      d = Math.hypot(pts[i].x - (a.x + t * dx), pts[i].y - (a.y + t * dy));
    }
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
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function detectSwastikaCluster(feats) {
  if (feats.length < 2 || feats.length > 12) return 0;
  let minx = Infinity;
  let maxx = -Infinity;
  let miny = Infinity;
  let maxy = -Infinity;
  for (let i = 0; i < feats.length; i++) {
    if (feats[i].minx < minx) minx = feats[i].minx;
    if (feats[i].maxx > maxx) maxx = feats[i].maxx;
    if (feats[i].miny < miny) miny = feats[i].miny;
    if (feats[i].maxy > maxy) maxy = feats[i].maxy;
  }
  const w = maxx - minx;
  const h = maxy - miny;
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
      if (len >= extent * 0.16) {
        segs.push({ a: poly[j - 1], b: poly[j], len });
      }
    }
  }
  if (segs.length < 6 || segs.length > 16) return 0;

  // Find segments passing close to center (forming the 2 crossing arms)
  const centerSegs = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (pointSegDist(cx, cy, s.a.x, s.a.y, s.b.x, s.b.y) <= extent * 0.2) {
      centerSegs.push(i);
    }
  }
  if (centerSegs.length < 2) return 0;

  // Collect 4 radial arms radiating from center (either 2 full-span bars or 4 half-bars)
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

  // Deduplicate arm tips within 35 degrees, keeping the farthest tip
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

  // Verify the 4 arms are roughly 90 degrees apart
  for (let i = 0; i < 4; i++) {
    const next = arms[(i + 1) % 4];
    let diff = next.ang - arms[i].ang;
    if (diff < 0) diff += Math.PI * 2;
    if (Math.abs(diff - Math.PI * 0.5) > 0.45) return 0;
  }

  // Verify each arm tip connects to an outer hook turning ~90 deg, all with the SAME rotational chirality
  let cwCount = 0;
  let ccwCount = 0;
  const tipTol = extent * 0.18;
  for (const arm of arms) {
    const ux = Math.cos(arm.ang);
    const uy = Math.sin(arm.ang);
    let foundTurn = 0;
    for (let i = 0; i < segs.length; i++) {
      if (i === arm.segIdx) continue;
      const s = segs[i];
      if (s.len < extent * 0.18 || s.len > extent * 0.72) continue;
      const da = Math.hypot(s.a.x - arm.x, s.a.y - arm.y);
      const db = Math.hypot(s.b.x - arm.x, s.b.y - arm.y);
      let hx = 0;
      let hy = 0;
      if (da <= tipTol && db > tipTol) {
        hx = (s.b.x - s.a.x) / s.len;
        hy = (s.b.y - s.a.y) / s.len;
      } else if (db <= tipTol && da > tipTol) {
        hx = (s.a.x - s.b.x) / s.len;
        hy = (s.a.y - s.b.y) / s.len;
      } else {
        continue;
      }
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

  if (cwCount === 4 || ccwCount === 4) return 0.96;
  return 0;
}
