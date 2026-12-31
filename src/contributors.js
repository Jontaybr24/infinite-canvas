// Anonymous Gallery Contributors & smart multi-signal drawing grouping across all 3D sheets.
// Maps each anonymous painter deterministically to "Artist 1", "Artist 2", ... (never leaks IPs/sessions/keys).

import { decodePoints, drawZoomFromQ } from '../public/shared/codec.js';
import { parseFaceKey, parseSpaceKey } from '../public/shared/solids.js';
import { viewToQuery } from '../public/shared/space-math.js';
import { flagCodeFromRow } from './safety.js';
import { attachViews, splitByView } from './space-strokes.js';

const MAX_CACHE_ENTRIES = 16;
const MAX_DRAWINGS_RETURNED = 120;
const MAX_PREVIEW_STROKES = 32;
const MAX_PREVIEW_PTS = 22;
const SAME_ARTIST_TIME_MS = 120_000;
const REPEAT_GAP_MS = 30 * 60 * 1000;
const SCAN_CHUNK_SIZE = 2000;
const CLUSTER_YIELD_EVERY = 1000;
const PK_PREVIEW_CHUNK = 400;

// What somebody drew under a name and what the same browser drew without one are two artists here: one signed mark
// must never put a name on the anonymous ones, also not after signing out.
function artistKeyOf(r) {
  const who = r.painter_key || r.session_id;
  return r.author_name ? `${who}\n${r.author_name}` : who;
}

function cellKeyNum(cx, cy) {
  if (cx >= -16777216 && cx < 16777216 && cy >= -16777216 && cy < 16777216) {
    return (cx + 16777216) * 33554432 + (cy + 16777216);
  }
  return `${cx},${cy}`;
}

function samplePts(pts) {
  const n = pts.length;
  if (n <= MAX_PREVIEW_PTS) return pts.map((p) => [Number(p.x.toFixed(2)), Number(p.y.toFixed(2))]);
  const out = [];
  const step = (n - 1) / (MAX_PREVIEW_PTS - 1);
  for (let i = 0; i < MAX_PREVIEW_PTS; i++) {
    const p = pts[Math.round(i * step)];
    out.push([Number(p.x.toFixed(2)), Number(p.y.toFixed(2))]);
  }
  return out;
}

function viewZoomForBox(minx, maxx, miny, maxy, limits) {
  const span = Math.max(1e-4, maxx - minx, maxy - miny);
  const rawZ = Math.log2(280 / span);
  const minZ = limits ? limits.ZOOM_MIN_EXP : -12;
  const maxZ = limits ? limits.ZOOM_MAX_EXP : 12;
  return Number(Math.max(minZ, Math.min(maxZ, rawZ)).toFixed(3));
}

export async function clusterSheetRows(rows) {
  const n = rows.length;
  if (n === 0) return [];
  // Plain number arrays: a crowded sheet compares millions of pairs, and reading row objects is ten times slower.
  const parent = new Int32Array(n);
  const drawZs = new Float64Array(n);
  const exts = new Float64Array(n);
  const minx = new Float64Array(n), maxx = new Float64Array(n), miny = new Float64Array(n), maxy = new Float64Array(n);
  const widths = new Float64Array(n), qs = new Float64Array(n), times = new Float64Array(n);
  const artists = new Int32Array(n);
  const checkedFor = new Int32Array(n).fill(-1); // checkedFor[j] === i: this pair was already compared
  const artistIds = new Map();

  for (let i = 0; i < n; i++) {
    const r = rows[i];
    parent[i] = i;
    qs[i] = r.q;
    drawZs[i] = Math.log2(drawZoomFromQ(r.q));
    minx[i] = r.minx; maxx[i] = r.maxx; miny[i] = r.miny; maxy[i] = r.maxy;
    widths[i] = r.width || 1;
    times[i] = r.created_at;
    exts[i] = Math.max(r.maxx - r.minx, r.maxy - r.miny, widths[i], 1e-4);
    const pk = artistKeyOf(r);
    let id = artistIds.get(pk);
    if (id === undefined) { id = artistIds.size; artistIds.set(pk, id); }
    artists[i] = id;
  }

  const find = (x) => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  // Per-zoom-band numeric Map avoids allocating hundreds of thousands of template-string keys!
  const gridsByBand = new Map();
  const getBandGrid = (bz) => {
    let m = gridsByBand.get(bz);
    if (!m) { m = new Map(); gridsByBand.set(bz, m); }
    return m;
  };

  const tryPair = (i, j) => {
    if (checkedFor[j] === i) return;
    checkedFor[j] = i;
    if (Math.abs(drawZs[i] - drawZs[j]) > 2.0) return;
    const maxQ = Math.max(qs[i], qs[j]);
    const maxW = Math.max(widths[i], widths[j]);
    const maxExt = Math.max(exts[i], exts[j]);
    if (maxExt > 3200 * 8 * maxQ) return;
    let pad;
    if (artists[i] !== artists[j]) pad = Math.min(maxExt * 0.22, 34 * 8 * maxQ) + maxW * 1.8;
    else if (Math.abs(times[i] - times[j]) <= SAME_ARTIST_TIME_MS) pad = Math.min(maxExt * 0.65, 110 * 8 * maxQ) + maxW * 2.5;
    else pad = Math.min(maxExt * 0.45, 70 * 8 * maxQ) + maxW * 2.0;
    if (maxx[i] + pad >= minx[j] && minx[i] - pad <= maxx[j] && maxy[i] + pad >= miny[j] && miny[i] - pad <= maxy[j]) union(i, j);
  };

  for (let i = 0; i < n; i++) {
    if (i > 0 && (i % CLUSTER_YIELD_EVERY) === 0) {
      await new Promise((r) => setImmediate(r));
    }
    const zb = Math.round(drawZs[i]);
    if (exts[i] > 3200 * 8 * qs[i]) continue;
    const pad = Math.min(exts[i] * 0.65, 110 * 8 * qs[i]) + widths[i] * 2.5;
    for (let dz = -1; dz <= 1; dz++) {
      const bz = zb + dz;
      const cell = Math.max(1e-4, 240 / (2 ** bz));
      const invCell = 1 / cell;
      const x0 = Math.floor((minx[i] - pad) * invCell);
      const x1 = Math.floor((maxx[i] + pad) * invCell);
      const y0 = Math.floor((miny[i] - pad) * invCell);
      const y1 = Math.floor((maxy[i] + pad) * invCell);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 48) continue;
      const bandGrid = dz === 0 ? getBandGrid(bz) : gridsByBand.get(bz);
      if (!bandGrid) continue;
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const key = cellKeyNum(cx, cy);
          let bucket = bandGrid.get(key);
          if (bucket) {
            // The first `joined` strokes of a cell are known to be one drawing: nothing to compare once i is in it.
            const { ids } = bucket;
            const first = find(ids[0]);
            for (let k = find(i) === first ? bucket.joined : 0; k < ids.length; k++) tryPair(i, ids[k]);
            const root = find(ids[0]);
            while (bucket.joined < ids.length && find(ids[bucket.joined]) === root) bucket.joined++;
          }
          if (dz === 0) {
            if (!bucket) { bucket = { ids: [], joined: 0 }; bandGrid.set(key, bucket); }
            if (bucket.ids.length < 180) bucket.ids.push(i);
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

function classifyDrawing(strokeCount, contribCount, avgDrawZ) {
  if (contribCount > 1) return 'Collaboration';
  if (avgDrawZ >= 3.5) return 'Micro Detail';
  if (strokeCount >= 18) return 'Artwork';
  if (strokeCount >= 4) return 'Sketch';
  return 'Mark';
}

export function createContributorsAnalyzer(dbCtx, limits) {
  const cache = new Map();
  const inFlight = new Map();

  async function loadPreviewPtsMap(ids) {
    const map = new Map();
    if (ids.length === 0) return map;
    for (let off = 0; off < ids.length; off += PK_PREVIEW_CHUNK) {
      const slice = ids.slice(off, off + PK_PREVIEW_CHUNK);
      const ph = slice.map(() => '?').join(',');
      const rows = dbCtx.db.prepare(`SELECT id, pts FROM strokes WHERE id IN (${ph})`).all(...slice);
      for (let i = 0; i < rows.length; i++) map.set(rows[i].id, rows[i].pts);
      if (off + PK_PREVIEW_CHUNK < ids.length) await new Promise((r) => setImmediate(r));
    }
    return map;
  }

  async function computeCanvas(root, sheets, safe, sig) {
    const artistMap = new Map();
    let unnamed = 0;
    const sheetRowsList = [];

    for (let si = 0; si < sheets.length; si++) {
      const sh = sheets[si];
      const kept = [];
      let lastId = 0;
      // Stream lightweight metadata WITHOUT pts BLOBs in chunks so event loop never blocks
      while (true) {
        const chunk = dbCtx.stmts.loadCanvasActiveMetaChunk.all(sh.id, lastId, SCAN_CHUNK_SIZE);
        if (!chunk || chunk.length === 0) break;
        for (let i = 0; i < chunk.length; i++) {
          const r = chunk[i];
          if (safe && flagCodeFromRow(r) !== 0) continue;
          kept.push(r);
          const pk = artistKeyOf(r);
          let a = artistMap.get(pk);
          if (!a) {
            a = {
              artistNumber: artistMap.size + 1,
              label: r.author_name || `Artist ${unnamed += 1}`,
              isSigned: Boolean(r.author_name),
              strokes: 0,
              ink: 0,
              drawingCount: 0,
              collabCount: 0,
              sessions: new Set([r.session_id]),
              lastAt: r.created_at,
              bursts: 1,
            };
            artistMap.set(pk, a);
          } else {
            a.sessions.add(r.session_id);
            if (r.created_at - a.lastAt >= REPEAT_GAP_MS) a.bursts += 1;
            if (r.created_at > a.lastAt) a.lastAt = r.created_at;
          }
          a.strokes += 1;
          a.ink += Number(r.ink || 0);
        }
        lastId = chunk[chunk.length - 1].id;
        if (chunk.length < SCAN_CHUNK_SIZE) break;
        await new Promise((r) => setImmediate(r));
      }
      sheetRowsList.push({ sheet: sh, rows: kept });
    }

    const allDrawings = [];
    for (let si = 0; si < sheetRowsList.length; si++) {
      const { sheet, rows } = sheetRowsList[si];
      const faceKeyStr = sheet.face || null;
      const space = parseSpaceKey(faceKeyStr);
      const groups = [];
      if (space) {
        for (const part of splitByView(attachViews(dbCtx, rows, faceKeyStr))) groups.push(...await clusterSheetRows(part.rows));
      } else {
        groups.push(...await clusterSheetRows(rows));
      }
      const parsedFace = space ? { solid: space.solid, face: 0 } : faceKeyStr ? parseFaceKey(faceKeyStr) : null;

      for (let gi = 0; gi < groups.length; gi++) {
        if (gi > 0 && (gi % 400) === 0) await new Promise((r) => setImmediate(r));
        const g = groups[gi];
        let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
        let minAt = Infinity, maxAt = 0, inkSum = 0, zSum = 0;
        const perArtist = new Map();

        for (let i = 0; i < g.length; i++) {
          const r = g[i];
          if (r.minx < minx) minx = r.minx;
          if (r.maxx > maxx) maxx = r.maxx;
          if (r.miny < miny) miny = r.miny;
          if (r.maxy > maxy) maxy = r.maxy;
          if (r.created_at < minAt) minAt = r.created_at;
          if (r.created_at > maxAt) maxAt = r.created_at;
          inkSum += Number(r.ink || 0);
          zSum += Math.log2(drawZoomFromQ(r.q));
          const pk = artistKeyOf(r);
          let entry = perArtist.get(pk);
          if (!entry) { entry = { count: 0 }; perArtist.set(pk, entry); }
          entry.count += 1;
        }

        const isCollab = perArtist.size > 1;
        const contributors = [];
        for (const [pk, entry] of perArtist) {
          const artist = artistMap.get(pk);
          if (!artist) continue;
          artist.drawingCount += 1;
          if (isCollab) artist.collabCount += 1;
          contributors.push({
            artistNumber: artist.artistNumber,
            label: artist.label,
            isSigned: artist.isSigned,
            strokeCount: entry.count,
            sharePct: Math.max(1, Math.round((entry.count / g.length) * 100)),
          });
        }
        contributors.sort((a, b) => (b.strokeCount - a.strokeCount) || (a.artistNumber - b.artistNumber));

        const cx = Number(((minx + maxx) * 0.5).toFixed(2));
        const cy = Number(((miny + maxy) * 0.5).toFixed(2));
        const z = viewZoomForBox(minx, maxx, miny, maxy, limits);
        const view = space ? { r: g[0].view.r, d: g[0].view.d } : null;
        const linkQuery = view ? viewToQuery(space.solid, view, { x: cx, y: cy, z }) : parsedFace
          ? `?s=${parsedFace.solid}&f=${parsedFace.face}&x=${cx}&y=${cy}&z=${z}`
          : `?x=${cx}&y=${cy}&z=${z}`;

        allDrawings.push({
          id: `${sheet.id}:${g[0].id}`,
          kind: classifyDrawing(g.length, contributors.length, zSum / g.length),
          isCollaborative: isCollab,
          contributors,
          strokeCount: g.length,
          ink: Math.round(inkSum),
          face: faceKeyStr,
          solid: parsedFace ? parsedFace.solid : null,
          faceIndex: parsedFace ? parsedFace.face : 0,
          x: cx,
          y: cy,
          z,
          linkQuery,
          ...(view ? { view } : {}),
          createdAt: minAt,
          updatedAt: maxAt,
          bbox: {
            minx: Number(minx.toFixed(2)),
            maxx: Number(maxx.toFixed(2)),
            miny: Number(miny.toFixed(2)),
            maxy: Number(maxy.toFixed(2)),
          },
          _rows: g,
        });
      }
    }

    allDrawings.sort((a, b) => (
      (b.isCollaborative ? 1 : 0) - (a.isCollaborative ? 1 : 0)
      || (b.strokeCount - a.strokeCount)
      || (b.ink - a.ink)
    ));

    const collabCount = allDrawings.filter((d) => d.isCollaborative).length;
    const topSlice = allDrawings.slice(0, MAX_DRAWINGS_RETURNED);

    // Fetch pts BLOBs ONLY for the sampled preview strokes of the <= 120 returned drawings!
    const previewRowLists = new Array(topSlice.length);
    const neededIds = [];
    for (let di = 0; di < topSlice.length; di++) {
      const g = topSlice[di]._rows;
      const step = g.length > MAX_PREVIEW_STROKES ? g.length / MAX_PREVIEW_STROKES : 1;
      const picked = [];
      for (let i = 0; i < g.length && picked.length < MAX_PREVIEW_STROKES; i += step) {
        const r = g[Math.floor(i)];
        picked.push(r);
        neededIds.push(r.id);
      }
      previewRowLists[di] = picked;
    }
    const ptsById = await loadPreviewPtsMap(neededIds);

    const topDrawings = new Array(topSlice.length);
    for (let idx = 0; idx < topSlice.length; idx++) {
      if (idx > 0 && (idx % 20) === 0) await new Promise((r) => setImmediate(r));
      const d = topSlice[idx];
      const preview = [];
      const picked = previewRowLists[idx];
      for (let i = 0; i < picked.length; i++) {
        const r = picked[i];
        const blob = ptsById.get(r.id);
        if (!blob) continue;
        try {
          const pts = decodePoints(blob, r.ox, r.oy, r.q);
          if (pts.length > 0) {
            preview.push({
              color: r.color,
              width: Number((r.width || 1).toFixed(2)),
              opacity: Number((r.opacity ?? 1).toFixed(2)),
              pts: samplePts(pts),
            });
          }
        } catch { /* skip corrupt */ }
      }
      const { _rows, ...rest } = d;
      topDrawings[idx] = { ...rest, index: idx + 1, preview };
    }

    let returningArtists = 0;
    const artists = Array.from(artistMap.values()).map((a) => {
      const repeatVisits = Math.max(a.sessions.size, a.bursts);
      if (repeatVisits > 1) returningArtists += 1;
      return {
        artistNumber: a.artistNumber,
        label: a.label,
        isSigned: a.isSigned,
        strokeCount: a.strokes,
        ink: Math.round(a.ink),
        drawingCount: a.drawingCount,
        collabCount: a.collabCount,
        repeatVisits,
      };
    });

    const payload = {
      canvasId: root.id,
      canvasTitle: root.title,
      safe: Boolean(safe),
      totalArtists: artists.length,
      returningArtists,
      totalDrawings: allDrawings.length,
      collaborativeDrawings: collabCount,
      artists,
      drawings: topDrawings,
    };

    cache.delete(sig);
    cache.set(sig, payload);
    while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
    return payload;
  }

  async function analyzeCanvas(rootId, { safe = true } = {}) {
    const root = dbCtx.stmts.getCanvasById.get(Number(rootId));
    if (!root || root.parent_id != null) {
      const err = new Error('Canvas not found');
      err.status = 404;
      throw err;
    }

    const sheets = [root, ...dbCtx.stmts.listChildSheets.all(root.id)];
    const sig = `${root.id}:${safe ? 1 : 0}:${sheets.map((s) => `${s.id}@${s.rev}:${s.stroke_count}`).join(',')}`;
    const hit = cache.get(sig);
    if (hit) {
      cache.delete(sig);
      cache.set(sig, hit);
      return hit;
    }
    if (inFlight.has(sig)) return inFlight.get(sig);

    const promise = computeCanvas(root, sheets, safe, sig).finally(() => inFlight.delete(sig));
    inFlight.set(sig, promise);
    return promise;
  }

  return { analyzeCanvas, clear() { cache.clear(); } };
}
