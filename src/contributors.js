// Anonymous Gallery Contributors & smart multi-signal drawing grouping across all 3D sheets.
// Maps each anonymous painter deterministically to "Artist 1", "Artist 2", ... (never leaks IPs/sessions/keys).

import { decodePoints, drawZoomFromQ } from '../public/shared/codec.js';
import { parseFaceKey } from '../public/shared/solids.js';
import { flagCodeFromRow } from './safety.js';

const MAX_CACHE_ENTRIES = 16;
const MAX_DRAWINGS_RETURNED = 120;
const MAX_PREVIEW_STROKES = 32;
const MAX_PREVIEW_PTS = 22;
const SAME_ARTIST_TIME_MS = 120_000;
const REPEAT_GAP_MS = 30 * 60 * 1000;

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

function clusterSheetRows(rows) {
  const n = rows.length;
  if (n === 0) return [];
  const parent = new Int32Array(n);
  const drawZs = new Float64Array(n);
  const exts = new Float64Array(n);
  const pks = new Array(n);

  for (let i = 0; i < n; i++) {
    parent[i] = i;
    drawZs[i] = Math.log2(drawZoomFromQ(rows[i].q));
    exts[i] = Math.max(rows[i].maxx - rows[i].minx, rows[i].maxy - rows[i].miny, rows[i].width || 1, 1e-4);
    pks[i] = rows[i].painter_key || rows[i].session_id;
  }

  const find = (x) => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  const grid = new Map();
  const tryPair = (i, j) => {
    const a = rows[i], b = rows[j];
    if (Math.abs(drawZs[i] - drawZs[j]) > 2.0) return;
    const sameArtist = pks[i] === pks[j];
    const maxQ = Math.max(a.q, b.q);
    const maxW = Math.max(a.width || 1, b.width || 1);
    const maxExt = Math.max(exts[i], exts[j]);
    // Do not let giant background washes bridge unrelated artworks
    if (maxExt > 3200 * 8 * maxQ) return;
    let pad;
    if (sameArtist && Math.abs(a.created_at - b.created_at) <= SAME_ARTIST_TIME_MS) {
      pad = Math.min(maxExt * 0.65, 110 * 8 * maxQ) + maxW * 2.5;
    } else if (sameArtist) {
      pad = Math.min(maxExt * 0.45, 70 * 8 * maxQ) + maxW * 2.0;
    } else {
      // Collaborative overlap/touch between different artists
      pad = Math.min(maxExt * 0.22, 34 * 8 * maxQ) + maxW * 1.8;
    }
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
    if (exts[i] > 3200 * 8 * a.q) continue;
    const pad = Math.min(exts[i] * 0.65, 110 * 8 * a.q) + (a.width || 1) * 2.5;
    for (let dz = -1; dz <= 1; dz++) {
      const bz = zb + dz;
      const cell = Math.max(1e-4, 240 / (2 ** bz));
      const x0 = Math.floor((a.minx - pad) / cell);
      const x1 = Math.floor((a.maxx + pad) / cell);
      const y0 = Math.floor((a.miny - pad) / cell);
      const y1 = Math.floor((a.maxy + pad) / cell);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 48) continue;
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const key = `${bz}:${cx}:${cy}`;
          const bucket = grid.get(key);
          if (bucket) {
            for (let k = 0; k < bucket.length; k++) tryPair(i, bucket[k]);
          }
          if (dz === 0) {
            let own = bucket;
            if (!own) { own = []; grid.set(key, own); }
            if (own.length < 180) own.push(i);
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

  function analyzeCanvas(rootId, { safe = true } = {}) {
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

    // Load active strokes across all sheets (respecting Safe Mode!) and assign deterministic Artist 1..N
    const artistMap = new Map(); // pk -> { num, label, strokes, ink, drawings: 0, collabs: 0, sessions: Set, lastAt, bursts }
    const sheetRowsList = [];

    for (let si = 0; si < sheets.length; si++) {
      const sh = sheets[si];
      const raw = dbCtx.stmts.loadCanvasActiveForContributors.all(sh.id);
      const kept = safe ? raw.filter((r) => flagCodeFromRow(r) === 0) : raw;
      sheetRowsList.push({ sheet: sh, rows: kept });
      for (let i = 0; i < kept.length; i++) {
        const r = kept[i];
        const pk = r.painter_key || r.session_id;
        let a = artistMap.get(pk);
        if (!a) {
          const num = artistMap.size + 1;
          a = {
            artistNumber: num,
            label: `Artist ${num}`,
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
    }

    const allDrawings = [];
    for (let si = 0; si < sheetRowsList.length; si++) {
      const { sheet, rows } = sheetRowsList[si];
      const groups = clusterSheetRows(rows);
      const faceKeyStr = sheet.face || null;
      const parsedFace = faceKeyStr ? parseFaceKey(faceKeyStr) : null;

      for (let gi = 0; gi < groups.length; gi++) {
        const g = groups[gi];
        let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
        let minAt = Infinity, maxAt = 0, inkSum = 0, zSum = 0;
        const perArtist = new Map(); // pk -> { count, signedName }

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
          const pk = r.painter_key || r.session_id;
          let entry = perArtist.get(pk);
          if (!entry) { entry = { count: 0, signedName: null }; perArtist.set(pk, entry); }
          entry.count += 1;
          if (r.author_name) {
            entry.signedName = r.author_name;
            const art = artistMap.get(pk);
            if (art) art.signedName = r.author_name;
          }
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
            label: entry.signedName || artist.label,
            isSigned: Boolean(entry.signedName),
            strokeCount: entry.count,
            sharePct: Math.max(1, Math.round((entry.count / g.length) * 100)),
          });
        }
        contributors.sort((a, b) => (b.strokeCount - a.strokeCount) || (a.artistNumber - b.artistNumber));

        const cx = Number(((minx + maxx) * 0.5).toFixed(2));
        const cy = Number(((miny + maxy) * 0.5).toFixed(2));
        const z = viewZoomForBox(minx, maxx, miny, maxy, limits);
        const linkQuery = parsedFace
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

    // Rank collaborations first, then richest drawings, and materialize preview polylines for top items
    allDrawings.sort((a, b) => (
      (b.isCollaborative ? 1 : 0) - (a.isCollaborative ? 1 : 0)
      || (b.strokeCount - a.strokeCount)
      || (b.ink - a.ink)
    ));

    const collabCount = allDrawings.filter((d) => d.isCollaborative).length;
    const topDrawings = allDrawings.slice(0, MAX_DRAWINGS_RETURNED).map((d, idx) => {
      const preview = [];
      const g = d._rows;
      const step = g.length > MAX_PREVIEW_STROKES ? g.length / MAX_PREVIEW_STROKES : 1;
      for (let i = 0; i < g.length && preview.length < MAX_PREVIEW_STROKES; i += step) {
        const r = g[Math.floor(i)];
        try {
          const pts = decodePoints(r.pts, r.ox, r.oy, r.q);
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
      return { ...rest, index: idx + 1, preview };
    });

    let returningArtists = 0;
    const artists = Array.from(artistMap.values()).map((a) => {
      const repeatVisits = Math.max(a.sessions.size, a.bursts);
      if (repeatVisits > 1) returningArtists += 1;
      return {
        artistNumber: a.artistNumber,
        label: a.signedName || a.label,
        isSigned: Boolean(a.signedName),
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

  return { analyzeCanvas, clear() { cache.clear(); } };
}
