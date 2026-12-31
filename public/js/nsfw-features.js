// Pure geometry & color feature extraction for NSFW shape/symbol analysis.

const dist = (dx, dy) => Math.sqrt(dx * dx + dy * dy); // much faster than Math.hypot

export function parseHexRgb(hex) {
  if (typeof hex !== 'string' || hex.length < 7 || hex[0] !== '#') return null;
  const v = parseInt(hex.slice(1, 7), 16);
  if (Number.isNaN(v)) return null;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

// Two colors that look like the same pen.
export function sameInk(a, b) {
  if (a === b) return true;
  const p = parseHexRgb(a);
  const q = parseHexRgb(b);
  return Boolean(p && q) && dist(dist(p[0] - q[0], p[1] - q[1]), p[2] - q[2]) <= 45;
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
    total += dist(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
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

// Two straight lines that meet in one corner: a branch of a fir tree, a roof, a check mark.
function isCornered(pts, extent) {
  const n = pts.length;
  if (n < 8) return false;
  const a = pts[0];
  const b = pts[n - 1];
  const offLine = (p, u, v) => Math.abs((p.x - u.x) * (v.y - u.y) - (p.y - u.y) * (v.x - u.x)) / Math.max(1e-9, dist(v.x - u.x, v.y - u.y));
  let corner = 0;
  let far = 0;
  for (let i = 1; i < n - 1; i++) {
    const d = offLine(pts[i], a, b);
    if (d > far) { far = d; corner = i; }
  }
  if (corner < n * 0.2 || corner > n * 0.8) return false;
  for (let i = 1; i < n - 1; i++) {
    const d = i < corner ? offLine(pts[i], a, pts[corner]) : offLine(pts[i], pts[corner], b);
    if (d > extent * 0.055) return false;
  }
  return true;
}

const WASH_BRUSHES = new Set(['watercolor', 'highlighter', 'airbrush', 'spray']);

const SAMPLES = 48;

// What the detectors know about a stroke. Its points take by far the most room, so a scan of a whole canvas
// lets go of them in between; they are worked out again when somebody asks.
class Features {
  constructor(rec, raw, pts) {
    this.id = rec.id;
    this.rec = rec;
    this._raw = raw;
    this._pts = pts;
    this._level = null; // kept by nsfw-read.js
  }

  get rawPts() { return (this._raw ||= getStrokePoints(this.rec)); }
  get pts() { return (this._pts ||= resampleUniform(this.rawPts, SAMPLES)); }

  letGo() { this._raw = this._pts = this._level = null; }
}

export function extractStrokeFeatures(rec) {
  const raw = getStrokePoints(rec);
  const pts = resampleUniform(raw, SAMPLES);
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
    pathLen += dist(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const endDist = pts.length >= 2
    ? dist(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y)
    : 0;

  let rSum = 0;
  for (let i = 0; i < pts.length; i++) {
    rSum += dist(pts[i].x - cx, pts[i].y - cy);
  }
  const meanR = pts.length > 0 ? rSum / pts.length : 0;
  let rVar = 0;
  for (let i = 0; i < pts.length; i++) {
    const d = dist(pts[i].x - cx, pts[i].y - cy) - meanR;
    rVar += d * d;
  }
  const rCv = meanR > 1e-6 ? Math.sqrt(rVar / Math.max(1, pts.length)) / meanR : 1;

  // Measure sharp turning angles along resampled path (distinguishes smooth lobes from sharp fin triangles)
  let sharpTurns = 0;
  for (let i = 2; i < pts.length - 2; i += 2) {
    const ax = pts[i].x - pts[i - 2].x;
    const ay = pts[i].y - pts[i - 2].y;
    const bx = pts[i + 2].x - pts[i].x;
    const by = pts[i + 2].y - pts[i].y;
    const la = dist(ax, ay);
    const lb = dist(bx, by);
    if (la > 1e-6 && lb > 1e-6) {
      const cosA = (ax * bx + ay * by) / (la * lb);
      if (cosA < -0.15) sharpTurns++;
    }
  }

  const spanMin = Math.max(Math.min(w, h), 1e-6);
  const spanMax = Math.max(w, h, 1e-6);
  const aspect = spanMax / spanMin;

  let maxSagitta = 0;
  if (pts.length >= 3 && endDist > 1e-6) {
    const p0 = pts[0];
    const p1 = pts[pts.length - 1];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    for (let i = 1; i < pts.length - 1; i++) {
      const off = Math.abs((pts[i].x - p0.x) * dy - (pts[i].y - p0.y) * dx) / endDist;
      if (off > maxSagitta) maxSagitta = off;
    }
  }
  const sagittaRatio = endDist > 1e-6 ? maxSagitta / endDist : 0;

  const isClosed = pathLen > 1e-6 && (endDist / pathLen <= 0.28 || endDist <= extent * 0.44);
  const isDot = pts.length <= 2 || (Math.max(w, h) <= (rec.width || 1) * 2.2 && pathLen <= (rec.width || 1) * 3.5);
  const isRoundLobe = !isDot
    && pathLen >= extent * 1.9
    && aspect <= 1.95
    && rCv <= 0.36
    && sharpTurns <= 1
    && (isClosed || pathLen >= extent * 2.15);
  const isCurvedLobe = isRoundLobe || (
    !isDot
    && pathLen >= extent * 1.52
    && aspect <= 2.05
    && rCv <= 0.42
    && sharpTurns === 0
    && endDist / Math.max(pathLen, 1e-6) <= 0.72
    && sagittaRatio >= 0.28
    && !isCornered(pts, extent)
  );
  const isWash = (rec.opacity != null && rec.opacity <= 0.65 && WASH_BRUSHES.has(rec.brush))
    || (WASH_BRUSHES.has(rec.brush) && (rec.width || 1) >= extent * 0.18);

  return Object.assign(new Features(rec, raw, pts), {
    minx, maxx, miny, maxy,
    w, h, extent, cx, cy,
    pathLen, endDist, meanR, rCv, aspect, sharpTurns,
    isClosed, isDot, isRoundLobe, isCurvedLobe, isWash,
    skinTone: isSkinTone(rec.color),
    pinkAccent: isPinkAccent(rec.color),
    width: rec.width || 1,
    nsfw: Boolean(rec.nsfw),
  });
}

export function colorBoost(feats) {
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
