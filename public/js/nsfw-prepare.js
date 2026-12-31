// Other ways to look at a line of writing, tried when it holds no listed word as it stands: letters made of
// many short pieces, lines gone over twice, joined writing, marks between the letters, and words that are
// turned, stacked, bent, mirrored or split over two rows. All of them return new strokes that still know
// which real strokes they were made of (`ids`).

const MAX_STROKES = 60;
const MAX_LINE = 36; // strokes of a word or two

export const idsOf = (f) => f.ids || [f.id];
export const inFocus = (f, focus) => (f.ids ? f.ids.some((id) => focus.has(id)) : focus.has(f.id));

let made = 0;

function virtual(like, pts, ids) {
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  for (const p of pts) {
    if (p.x < minx) minx = p.x;
    if (p.x > maxx) maxx = p.x;
    if (p.y < miny) miny = p.y;
    if (p.y > maxy) maxy = p.y;
  }
  const w = maxx - minx, h = maxy - miny;
  return {
    id: ids[0], key: `v${made++}`, ids, rec: like.rec, pts, minx, maxx, miny, maxy, w, h, extent: Math.max(w, h, 1e-6),
    cx: (minx + maxx) / 2, cy: (miny + maxy) / 2, width: like.width, drawZ: like.drawZ,
    isDot: like.isDot && (pts.length <= 1 || Math.max(w, h) <= like.width * 2.2), isRoundLobe: like.isRoundLobe, _level: null, letGo() { this._level = null; },
  };
}

const moved = (f, at) => virtual(f, f.pts.map(at), idsOf(f));
const tallest = (run) => run.reduce((t, f) => Math.max(t, f.h), 0);
const largest = (run) => run.reduce((t, f) => Math.max(t, f.extent), 0);
const near = (a, b, d) => Math.abs(a.x - b.x) <= d && Math.abs(a.y - b.y) <= d;

const sameWidth = (a, b) => Math.max(a.width, b.width) <= Math.min(a.width, b.width) * 2;

// Short pieces that begin where the last one ended are one line, where there are many of them in a row.
export function joinPieces(feats) {
  const n = feats.length;
  const touching = new Uint8Array(n); // does stroke i go on where i - 1 ended?
  let any = 0;
  for (let i = 1; i < n; i++) {
    const a = feats[i - 1], b = feats[i];
    if (a.pts.length < 2 || b.pts.length < 2 || !sameWidth(a, b)) continue;
    const reach = Math.max(Math.min(a.extent, b.extent) * 0.08, Math.min(a.width, b.width) * 0.3);
    if (near(a.pts[a.pts.length - 1], b.pts[0], reach)) { touching[i] = 1; any++; }
  }
  if (any < 2) return null;
  const often = (i) => {
    let sum = 0;
    const from = Math.max(1, i - 6), to = Math.min(n - 1, i + 6);
    for (let k = from; k <= to; k++) sum += touching[k];
    return sum >= Math.max(2, (to - from + 1) * 0.25);
  };
  const parts = [];
  for (let i = 0; i < n; i++) {
    if (touching[i] && often(i)) parts[parts.length - 1].push(feats[i]);
    else parts.push([feats[i]]);
  }
  if (parts.length === n) return null;
  return parts.map((part) => (part.length === 1 ? part[0] : virtual(part[0], part.flatMap((f) => f.pts), part.flatMap(idsOf))));
}

// The same letters gone over once more, line by line or word by word: one of each is enough.
export function dropDoubles(run) {
  if (run.length < 4 || run.length > MAX_STROKES * 2) return null;
  const size = largest(run);
  const off = size * 0.09;
  const out = [];
  for (const f of run) {
    const twin = out.find((o) => o.isDot === f.isDot && Math.abs(o.minx - f.minx) < off && Math.abs(o.maxx - f.maxx) < off
      && Math.abs(o.miny - f.miny) < off && Math.abs(o.maxy - f.maxy) < off && sameWay(o, f, off * 1.8));
    if (twin) {
      const at = out.indexOf(twin);
      out[at] = virtual(twin, twin.pts, [...idsOf(twin), ...idsOf(f)]);
    } else out.push(f);
  }
  return out.length <= run.length * 0.8 && out.length >= 2 ? out : null;
}

function sameWay(a, b, off) {
  const at = (f, t) => f.pts[Math.round((f.pts.length - 1) * t)];
  const match = (way) => [0, 0.25, 0.5, 0.75, 1].every((t) => near(at(a, t), at(b, way ? t : 1 - t), off));
  return match(true) || match(false);
}

// Joined writing with a pen that lifts: the short links from the foot of one letter to the next.
export function withoutLinks(run) {
  if (run.length < 5) return null;
  const tall = tallest(run);
  const reach = Math.max(tall * 0.12, run[0].width * 0.4);
  const isLink = (f, i) => i > 0 && i < run.length - 1 && !f.isDot && f.w > f.h * 0.5 && f.h < tall * 0.5 && f.w < tall * 0.9
    && near(f.pts[f.pts.length - 1], run[i + 1].pts[0], tall * 0.75) && touches(f.pts[0], run, i, reach);
  const rest = run.filter((f, i) => !isLink(f, i));
  return rest.length <= run.length - 2 && rest.length >= 2 ? rest : null;
}

function touches(p, run, i, reach) {
  for (let k = i - 1; k >= Math.max(0, i - 3); k--) if (run[k].pts.some((q) => near(p, q, reach))) return true;
  return false;
}

// Letters far taller than wide, brought back to the usual shape
export function widen(run) {
  const body = run.filter((f) => !f.isDot);
  if (body.length < 4 || body.length > MAX_LINE) return null;
  const tall = tallest(body);
  const share = (Math.max(...body.map((f) => f.maxx)) - Math.min(...body.map((f) => f.minx))) / tall / body.length;
  if (share > 0.55 || share < 0.15) return null; // usually about 0.45
  const open = body.filter((f) => f.h > tall * 0.6 && f.w > tall * 0.12);
  if (share > 0.33 && (open.length < 3 || middle(open.map((f) => f.w / f.h)) > 0.43)) return null;
  return run.map((f) => moved(f, (p) => ({ x: p.x * 1.6, y: p.y })));
}

// Dots strewn over the word
export function withoutDots(run) {
  const rest = run.filter((f) => !f.isDot);
  return run.length - rest.length >= 3 && rest.length >= 3 ? rest : null;
}

// "s-h-i-t", "s_h_i_t", "s/h/i/t", "s.h.i.t", "s*h*i*t": every second sign is the same mark
export function withoutMarks(run) {
  if (run.length < 5 || run.length > MAX_STROKES) return null;
  const tall = tallest(run);
  const signs = []; // strokes that lie over each other are one sign
  for (const f of run) {
    const last = signs[signs.length - 1];
    if (last && f.minx < last.maxx - tall * 0.04) { last.feats.push(f); last.maxx = Math.max(last.maxx, f.maxx); last.minx = Math.min(last.minx, f.minx); } else signs.push({ feats: [f], minx: f.minx, maxx: f.maxx });
  }
  for (const s of signs) {
    s.miny = Math.min(...s.feats.map((f) => f.miny));
    s.maxy = Math.max(...s.feats.map((f) => f.maxy));
  }
  if (signs.length < 5 || signs.length % 2 === 0) return null;
  const marks = signs.filter((_, i) => i % 2);
  const letters = signs.filter((_, i) => i % 2 === 0);
  const like = (a, b) => a.feats.length === b.feats.length && Math.abs((a.maxx - a.minx) - (b.maxx - b.minx)) < tall * 0.16
    && Math.abs((a.maxy - a.miny) - (b.maxy - b.miny)) < tall * 0.16 && Math.abs(a.maxy - b.maxy) < tall * 0.45;
  if (!marks.every((m) => like(m, marks[0])) || letters.every((m) => like(m, marks[0]))) return null;
  // The letters are moved together where the marks were
  let x = 0;
  return letters.flatMap((s) => {
    const left = x - s.minx;
    x += s.maxx - s.minx + tall * 0.25;
    return s.feats.map((f) => moved(f, (p) => ({ x: p.x + left, y: p.y })));
  });
}

const middle = (list) => { const s = list.slice().sort((a, b) => a - b); return s[s.length >> 1]; };

// Lines of one person that do not run from left to right: upside down, up, down or slanted by more than 40 degrees.
// Returns what they would look like written level.
export function* turnedLines(ownFeats, focus = null) {
  let run = [];
  let size = 0;
  const read = function* () {
    if (!fits()) return;
    yield* levelled(run);
    if (!focus) for (const f of run) f.letGo(); // a full canvas has far too many points to hold them all
  };
  const fits = () => run.length >= 3 && run.length <= MAX_STROKES && (!focus || run.some((f) => inFocus(f, focus)));
  for (const f of ownFeats) {
    const last = run.length > 0 ? run[run.length - 1] : null;
    if (last) {
      const s = Math.max(size, f.extent);
      const pen = Math.max(f.width, last.width) / Math.max(1e-9, Math.min(f.width, last.width));
      if (pen > 2 || f.extent > size * 3 || Math.abs(f.drawZ - last.drawZ) > 1.2 || Math.abs(f.cx - last.cx) > s * 2.1 || Math.abs(f.cy - last.cy) > s * 2.1) {
        yield* read();
        run = [];
        size = 0;
      }
    }
    run.push(f);
    size = Math.max(size, f.extent);
  }
  yield* read();
}

function levelled(run) {
  const n = run.length;
  const size = middle(run.filter((f) => !f.isDot).map((f) => f.extent)) || run[0].extent;
  const third = Math.max(1, Math.floor(n / 3));
  const mean = (list, k) => list.reduce((s, f) => s + f[k], 0) / list.length;
  const ax = mean(run.slice(0, third), 'cx'), ay = mean(run.slice(0, third), 'cy');
  const dx = mean(run.slice(-third), 'cx') - ax, dy = mean(run.slice(-third), 'cy') - ay;
  const len = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx);
  if (len < size * 0.9 || Math.abs(angle) <= 0.62) return [];
  const ux = dx / len, uy = dy / len;
  let back = 0;
  let prev = -Infinity;
  for (const f of run) {
    const along = (f.cx - ax) * ux + (f.cy - ay) * uy;
    if (Math.abs((f.cy - ay) * ux - (f.cx - ax) * uy) > size * 1.1) return []; // no line
    if (along < prev - size * 0.75) back++;
    prev = along;
  }
  if (back > n * 0.12) return [];
  const turned = (a) => { const c = Math.cos(-a), s = Math.sin(-a); return run.map((f) => moved(f, (p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }))); };
  const out = [turned(angle)];
  if (Math.abs(Math.abs(angle) - Math.PI / 2) < 0.4) { const s = stacked(run); if (s) out.push(s); }
  if (Math.abs(angle) > 2.4) out.push(run.map((f) => moved(f, (p) => ({ x: -p.x, y: p.y })))); // seen in a mirror
  return out;
}

// Letters standing upright below each other
function stacked(run) {
  const rows = [];
  for (const f of run) {
    const last = rows[rows.length - 1];
    if (last && Math.min(f.maxy, last.maxy) - Math.max(f.miny, last.miny) > Math.min(f.h, last.maxy - last.miny) * 0.4) { last.feats.push(f); last.miny = Math.min(last.miny, f.miny); last.maxy = Math.max(last.maxy, f.maxy); } else if (f.isDot && last) last.feats.push(f);
    else rows.push({ feats: [f], miny: f.miny, maxy: f.maxy });
  }
  if (rows.length < 3) return null;
  let x = 0;
  const tall = Math.max(...rows.map((r) => r.maxy - r.miny));
  return rows.flatMap((r) => {
    const minx = Math.min(...r.feats.map((f) => f.minx)), maxx = Math.max(...r.feats.map((f) => f.maxx));
    const left = x - minx;
    x += maxx - minx + tall * 0.25;
    return r.feats.map((f) => moved(f, (p) => ({ x: p.x + left, y: p.y - r.maxy })));
  });
}

// Writing on an arch or in a bowl, laid out straight
export function unbend(run) {
  const body = run.filter((f) => !f.isDot && f.h > 0);
  if (body.length < 4 || run.length > MAX_STROKES) return null;
  const tall = tallest(body);
  const x0 = body.reduce((s, f) => s + f.cx, 0) / body.length;
  const span = Math.max(...body.map((f) => f.maxx)) - Math.min(...body.map((f) => f.minx));
  if (span < tall * 1.6) return null;
  // least squares for y = a + b x + c x^2
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
  for (const f of body) {
    const x = (f.cx - x0) / span, y = f.cy;
    s0++; s1 += x; s2 += x * x; s3 += x ** 3; s4 += x ** 4; t0 += y; t1 += x * y; t2 += x * x * y;
  }
  const det = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s3 * s2) + s2 * (s1 * s3 - s2 * s2);
  if (Math.abs(det) < 1e-9) return null;
  const b = (s0 * (t1 * s4 - t2 * s3) - t0 * (s1 * s4 - s2 * s3) + s2 * (s1 * t2 - s2 * t1)) / det;
  const c = (s0 * (s2 * t2 - s3 * t1) - s1 * (s1 * t2 - s2 * t1) + t0 * (s1 * s3 - s2 * s2)) / det;
  const a = (t0 - b * s1 - c * s2) / s0;
  if (Math.abs(c) * 0.25 < tall * 0.16) return null; // straight enough
  if (body.some((f) => { const x = (f.cx - x0) / span; return Math.abs(a + b * x + c * x * x - f.cy) > tall * 0.45; })) return null;
  return run.map((f) => {
    const x = (f.cx - x0) / span;
    const y = a + b * x + c * x * x;
    const turn = Math.atan2((b + 2 * c * x) / span, 1);
    const cos = Math.cos(-turn), sin = Math.sin(-turn);
    const along = f.cx * (1 + 0.5 * Math.min(1, Math.tan(turn) ** 2) * 0.5);
    return moved(f, (p) => ({ x: along + (p.x - f.cx) * cos - (p.y - y) * sin, y: (p.x - f.cx) * sin + (p.y - y) * cos }));
  });
}

// A word broken over two rows ("bull" / "shit"): the second row is put behind the first.
export function twoRows(a, b) {
  if (a.length + b.length > 24) return null;
  const box = (run) => ({ minx: Math.min(...run.map((f) => f.minx)), maxx: Math.max(...run.map((f) => f.maxx)), miny: Math.min(...run.map((f) => f.miny)), maxy: Math.max(...run.map((f) => f.maxy)) });
  const p = box(a), q = box(b);
  const h = Math.max(p.maxy - p.miny, q.maxy - q.miny);
  if (Math.min(p.maxy - p.miny, q.maxy - q.miny) < h * 0.45 || q.miny < p.maxy - h * 0.25 || q.miny > p.maxy + h * 1.3) return null;
  if (Math.min(p.maxx, q.maxx) - Math.max(p.minx, q.minx) < Math.min(p.maxx - p.minx, q.maxx - q.minx) * 0.4) return null;
  const dx = p.maxx + h * 0.25 - q.minx, dy = p.maxy - q.maxy;
  return [...a, ...b.map((f) => moved(f, (t) => ({ x: t.x + dx, y: t.y + dy })))];
}
