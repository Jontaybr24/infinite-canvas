// Server-side Flagged & Hate Symbols review feed backed directly by saved server flags.

import { decodePoints, drawZoomFromQ } from '../public/shared/codec.js';
import { parseFaceKey, parseSpaceKey } from '../public/shared/solids.js';
import { viewToQuery } from '../public/shared/space-math.js';
import { attachViews, splitByView } from './space-strokes.js';
import { canvasState, createAnswers } from './answers.js';
import { wholeCanvas } from './canvases.js';

const MAX_CACHED_SHEETS = 64;
const MAX_PREVIEW_STROKES = 36;
const MAX_PREVIEW_PTS_PER_STROKE = 28;

function samplePreviewPoints(pts) {
  const n = pts.length;
  if (n <= MAX_PREVIEW_PTS_PER_STROKE) {
    return pts.map((p) => [Number(p.x.toFixed(2)), Number(p.y.toFixed(2))]);
  }
  const out = [];
  const step = (n - 1) / (MAX_PREVIEW_PTS_PER_STROKE - 1);
  for (let i = 0; i < MAX_PREVIEW_PTS_PER_STROKE; i++) {
    const p = pts[Math.round(i * step)];
    out.push([Number(p.x.toFixed(2)), Number(p.y.toFixed(2))]);
  }
  return out;
}

function computeViewZoom(minx, maxx, miny, maxy, limits) {
  const w = Math.max(1e-4, maxx - minx);
  const h = Math.max(1e-4, maxy - miny);
  const span = Math.max(w, h);
  const rawZ = Math.log2(260 / span);
  const minZ = limits ? limits.ZOOM_MIN_EXP : -12;
  const maxZ = limits ? limits.ZOOM_MAX_EXP : 12;
  return Number(Math.max(minZ, Math.min(maxZ, rawZ)).toFixed(3));
}

export function groupFlaggedRows(rows) {
  const n = rows.length;
  if (n === 0) return [];
  if (rows[0].view) return splitByView(rows).flatMap((p) => groupFlaggedRows(p.rows.map(({ view, ...r }) => r)).map((g) => g.map((r) => ({ ...r, view: p.view }))));
  const parent = new Int32Array(n);
  const drawZs = new Float64Array(n);
  const exts = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    parent[i] = i;
    drawZs[i] = Math.log2(drawZoomFromQ(rows[i].q));
    exts[i] = Math.max(rows[i].maxx - rows[i].minx, rows[i].maxy - rows[i].miny, rows[i].width || 1, 1e-4);
  }
  const find = (x) => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  const grid = new Map();
  const tryPair = (i, j) => {
    const a = rows[i];
    const b = rows[j];
    if (a.flag !== b.flag) return;
    if (Math.abs(drawZs[i] - drawZs[j]) > 1.8) return;
    const pad = Math.min(Math.max(exts[i], exts[j]) * 0.75, 160 * 8 * Math.max(a.q, b.q)) + Math.max(a.width, b.width) * 2;
    if (
      a.maxx + pad >= b.minx && a.minx - pad <= b.maxx
      && a.maxy + pad >= b.miny && a.miny - pad <= b.maxy
    ) {
      union(i, j);
    }
  };

  for (let i = 0; i < n; i++) {
    const a = rows[i];
    const zb = Math.round(drawZs[i]);
    const pad = Math.min(exts[i] * 0.75, 160 * 8 * a.q) + a.width * 2;
    for (let dz = -1; dz <= 1; dz++) {
      const bz = zb + dz;
      const cell = Math.max(1e-4, 256 / (2 ** bz));
      const x0 = Math.floor((a.minx - pad) / cell);
      const x1 = Math.floor((a.maxx + pad) / cell);
      const y0 = Math.floor((a.miny - pad) / cell);
      const y1 = Math.floor((a.maxy + pad) / cell);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) continue;
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const key = `${a.flag}:${bz}:${cx}:${cy}`;
          const bucket = grid.get(key);
          if (bucket) {
            for (let k = 0; k < bucket.length; k++) tryPair(i, bucket[k]);
          }
          if (dz === 0) {
            let own = bucket;
            if (!own) { own = []; grid.set(key, own); }
            if (own.length < 256) own.push(i);
          }
        }
      }
    }
  }

  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let g = groups.get(r);
    if (!g) { g = []; groups.set(r, g); }
    g.push(rows[i]);
  }
  return Array.from(groups.values());
}

// One card of the review feed: where a group of strokes is, why it is hidden, and a small sketch of it.
export function describeGroup(sheet, g, limits) {
  const faceKeyStr = sheet.face || null;
  const space = parseSpaceKey(faceKeyStr);
  const parsedFace = space ? { solid: space.solid, face: 0 } : faceKeyStr ? parseFaceKey(faceKeyStr) : null;
  let minx = Infinity;
  let maxx = -Infinity;
  let miny = Infinity;
  let maxy = -Infinity;
  let maxScore = 0;
  let category = 'nsfw';
  let reason = g[0].flag_reason || 'flagged';
  const strokeIds = [];

  for (let i = 0; i < g.length; i++) {
    const r = g[i];
    if (r.minx < minx) minx = r.minx;
    if (r.maxx > maxx) maxx = r.maxx;
    if (r.miny < miny) miny = r.miny;
    if (r.maxy > maxy) maxy = r.maxy;
    if (r.flag === 'hate') {
      category = 'hate';
      if (r.flag_reason === 'hate_symbol' || r.flag_reason === 'hate_text') reason = r.flag_reason;
    }
    if ((r.flag_score || 0) > maxScore) {
      maxScore = r.flag_score || 0;
      if (category !== 'hate' && r.flag_reason) reason = r.flag_reason;
    }
    strokeIds.push(r.id);
  }

  const preview = [];
  const step = g.length > MAX_PREVIEW_STROKES ? g.length / MAX_PREVIEW_STROKES : 1;
  for (let i = 0; i < g.length && preview.length < MAX_PREVIEW_STROKES; i += step) {
    const r = g[Math.floor(i)];
    try {
      const pts = decodePoints(r.pts, r.ox, r.oy, r.q);
      if (pts.length === 0) continue;
      preview.push({
        color: r.color,
        width: Number((r.width || 1).toFixed(2)),
        opacity: Number((r.opacity ?? 1).toFixed(2)),
        pts: samplePreviewPoints(pts),
      });
    } catch {
      // skip corrupt preview
    }
  }

  const cx = Number(((minx + maxx) * 0.5).toFixed(2));
  const cy = Number(((miny + maxy) * 0.5).toFixed(2));
  const z = computeViewZoom(minx, maxx, miny, maxy, limits);
  const view = space && g[0].view ? { r: g[0].view.r, d: g[0].view.d } : null;
  const linkQuery = view ? viewToQuery(space.solid, view, { x: cx, y: cy, z }) : parsedFace
    ? `?s=${parsedFace.solid}&f=${parsedFace.face}&x=${cx}&y=${cy}&z=${z}`
    : `?x=${cx}&y=${cy}&z=${z}`;

  const isAutoSafeProfanity = category !== 'hate' && reason === 'text';
  return {
    key: `${sheet.id}:${strokeIds[0]}:${reason}`,
    canvasId: sheet.id,
    rootId: sheet.parent_id ?? sheet.id, // its canvas, or the home of its space
    face: faceKeyStr,
    solid: parsedFace ? parsedFace.solid : null,
    faceIndex: parsedFace ? parsedFace.face : 0,
    linkQuery,
    ...(view ? { view } : {}),
    category,
    reason,
    needsInspection: category === 'hate',
    autoSafe: isAutoSafeProfanity,
    score: Number((maxScore || 0.85).toFixed(2)),
    strokeIds,
    strokeCount: strokeIds.length,
    x: cx,
    y: cy,
    z,
    bbox: {
      minx: Number(minx.toFixed(2)),
      maxx: Number(maxx.toFixed(2)),
      miny: Number(miny.toFixed(2)),
      maxy: Number(maxy.toFixed(2)),
    },
    preview,
  };
}

export function createFlaggedScanner(dbCtx, limits) {
  const sheetCache = new Map(); // sheetId -> { rev, strokeCount, items, hateCount, nsfwCount }

  function scanSheet(sheet) {
    const cached = sheetCache.get(sheet.id);
    if (cached && cached.rev === sheet.rev && cached.strokeCount === sheet.stroke_count) {
      sheetCache.delete(sheet.id);
      sheetCache.set(sheet.id, cached);
      return cached;
    }

    const flaggedRows = attachViews(dbCtx, dbCtx.stmts.loadFlaggedStrokes.all(sheet.id), sheet.face);
    const groups = groupFlaggedRows(flaggedRows);
    const items = [];
    let hateCount = 0;
    let nsfwCount = 0;

    for (const g of groups) {
      const item = describeGroup(sheet, g, limits);
      if (item.category === 'hate') hateCount++;
      else nsfwCount++;
      items.push(item);
    }

    const entry = { rev: sheet.rev, strokeCount: sheet.stroke_count, items, hateCount, nsfwCount };
    sheetCache.delete(sheet.id);
    sheetCache.set(sheet.id, entry);
    while (sheetCache.size > MAX_CACHED_SHEETS) {
      const oldest = sheetCache.keys().next().value;
      sheetCache.delete(oldest);
    }
    return entry;
  }

  function scanCanvas(canvasId) {
    const root = dbCtx.stmts.getCanvasById.get(canvasId);
    if (!root || root.parent_id != null) {
      const err = new Error('Canvas not found');
      err.status = 404;
      throw err;
    }

    const sheets = wholeCanvas(dbCtx, root);
    const items = [];
    let hateCount = 0;
    let nsfwCount = 0;
    for (let i = 0; i < sheets.length; i++) {
      const res = scanSheet(sheets[i]);
      hateCount += res.hateCount;
      nsfwCount += res.nsfwCount;
      for (let k = 0; k < res.items.length; k++) items.push(res.items[k]);
    }

    items.sort((a, b) => {
      const ca = a.category === 'hate' ? 0 : 1;
      const cb = b.category === 'hate' ? 0 : 1;
      return (ca - cb) || (b.score - a.score) || (b.strokeIds[0] - a.strokeIds[0]);
    });

    const autoSafeCount = items.filter((it) => it.autoSafe).length;
    return {
      canvasId: root.id,
      canvasTitle: root.title,
      rev: root.rev,
      strokeCount: root.total_strokes != null ? root.total_strokes : root.stroke_count,
      hateCount,
      inspectionCount: hateCount,
      autoSafeCount,
      nsfwCount,
      totalCount: items.length,
      items,
    };
  }

  const answers = createAnswers();
  async function answer(canvasId) {
    const root = dbCtx.stmts.getCanvasById.get(canvasId);
    if (!root || root.parent_id != null) return scanCanvas(canvasId); // says what is wrong
    const { state, size } = canvasState(dbCtx, root, wholeCanvas(dbCtx, root));
    return answers.get(root.id, `${state}/${size}/${root.title}`, 0, () => scanCanvas(root.id));
  }

  return { scanCanvas, answer };
}
