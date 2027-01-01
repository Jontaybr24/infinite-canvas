// Canvas lifecycle: start, schedule, close, fill, status.

export function formatCanvas(row, nowMs, limits, sheets = null) {
  if (!row) return null;
  const isRoot = row.parent_id == null;
  const bytes = isRoot && row.total_bytes != null ? row.total_bytes : row.bytes;
  const strokeCount = isRoot && row.total_strokes != null ? row.total_strokes : row.stroke_count;
  const fillRatio = row.max_bytes > 0 ? Math.min(1, bytes / row.max_bytes) : 0;
  let closingSoon = null;
  if (row.state === 'open') {
    const byFill = row.space_id == null && fillRatio >= limits.CLOSING_SOON_RATIO;
    const msLeft = row.closes_at != null ? Math.max(0, row.closes_at - nowMs) : null;
    const byTime = msLeft != null && msLeft <= limits.CLOSING_SOON_MS;
    if (byFill || byTime) {
      const pctLeft = Math.max(0, Math.ceil((1 - fillRatio) * 100));
      closingSoon = { byFill, byTime, pctLeft, msLeft };
    }
  }
  const out = {
    id: row.id,
    title: row.title,
    state: row.state,
    startedAt: row.started_at,
    closesAt: row.closes_at,
    closedAt: row.closed_at,
    closeReason: row.close_reason,
    maxBytes: row.max_bytes,
    bytes,
    strokeCount,
    rev: row.rev,
    fillRatio,
    closingSoon,
  };
  if (sheets != null) out.sheets = sheets;
  return out;
}

export function getSheetsForRoot(dbCtx, rootId) {
  return dbCtx.stmts.listChildSheets.all(rootId).map((r) => ({
    face: r.face,
    id: r.id,
    strokeCount: r.stroke_count,
    outerZ: dbCtx.spatial.outer.zOf(r.id),
  }));
}

// A canvas, its faces, and the same of every space on it
export function wholeCanvas(dbCtx, root) {
  const roots = [root, ...(root.space_id == null ? dbCtx.stmts.listSpaceHomes.all(root.id) : [])];
  return roots.flatMap((r) => [r, ...dbCtx.stmts.listChildSheets.all(r.id)]);
}

export function formatRootCanvas(dbCtx, row, nowMs, limits) {
  if (!row) return null;
  return { ...formatCanvas(row, nowMs, limits, getSheetsForRoot(dbCtx, row.id)), outerZ: dbCtx.spatial.outer.zOf(row.id) };
}

export function resolveRootId(dbCtx, canvasId) {
  const row = dbCtx.stmts.getCanvasById.get(canvasId);
  if (!row) return canvasId;
  return row.parent_id != null ? row.parent_id : row.id;
}

export function getOpenCanvas(dbCtx) {
  return dbCtx.stmts.getOpenCanvas.get() || null;
}

export function getLatestCanvas(dbCtx) {
  return dbCtx.stmts.getLatestCanvas.get() || null;
}

export function getCanvasById(dbCtx, id) {
  return dbCtx.stmts.getCanvasById.get(id) || null;
}

export function getRootCanvasById(dbCtx, id) {
  const row = dbCtx.stmts.getCanvasById.get(id);
  return row && row.parent_id == null ? row : null;
}

export function listClosedCanvases(dbCtx, nowMs, limits) {
  return dbCtx.stmts.listClosedCanvases.all().map((r) => {
    const out = formatRootCanvas(dbCtx, r, nowMs, limits);
    const cnt = dbCtx.stmts.countTreeUniquePainters.get(r.id, r.id);
    out.artistCount = cnt ? Number(cnt.cnt) : 0;
    return out;
  });
}

export function listAllCanvases(dbCtx, nowMs, limits) {
  return dbCtx.stmts.listAllCanvases.all().map((r) => formatRootCanvas(dbCtx, r, nowMs, limits));
}

function validateTitle(title, limits) {
  if (typeof title !== 'string') {
    const err = new Error('Title is required');
    err.status = 400;
    throw err;
  }
  const trimmed = title.trim();
  if (!trimmed || trimmed.length > limits.TITLE_MAX_LEN) {
    const err = new Error(`Title must be 1-${limits.TITLE_MAX_LEN} characters`);
    err.status = 400;
    throw err;
  }
  return trimmed;
}

function validateClosesAt(closesAt, nowMs) {
  if (closesAt === undefined || closesAt === null || closesAt === '') return null;
  const ts = typeof closesAt === 'number' ? closesAt : Date.parse(closesAt);
  if (!Number.isFinite(ts) || ts <= nowMs) {
    const err = new Error('Closing time must be in the future');
    err.status = 400;
    throw err;
  }
  return Math.floor(ts);
}

export function startCanvas(dbCtx, { title, closesAt }, nowMs, config) {
  const cleanTitle = validateTitle(title, config.limits);
  const cleanClosesAt = validateClosesAt(closesAt, nowMs);

  return dbCtx.tx(() => {
    let closedRow = null;
    const existing = dbCtx.stmts.getOpenCanvas.get();
    if (existing) {
      dbCtx.stmts.closeCanvas.run(nowMs, 'master', existing.id, existing.id);
      closedRow = dbCtx.stmts.getCanvasById.get(existing.id);
    }
    const res = dbCtx.stmts.insertCanvas.run(
      cleanTitle,
      nowMs,
      cleanClosesAt,
      config.canvasMaxBytes,
    );
    const createdRow = dbCtx.stmts.getCanvasById.get(Number(res.lastInsertRowid));
    return {
      canvas: formatRootCanvas(dbCtx, createdRow, nowMs, config.limits),
      closedCanvas: closedRow ? formatRootCanvas(dbCtx, closedRow, nowMs, config.limits) : null,
    };
  });
}

export function updateCanvas(dbCtx, id, patch, nowMs, limits) {
  if (!patch || typeof patch !== 'object') {
    const err = new Error('Invalid update payload');
    err.status = 400;
    throw err;
  }
  const hasTitle = Object.prototype.hasOwnProperty.call(patch, 'title');
  const hasClosesAt = Object.prototype.hasOwnProperty.call(patch, 'closesAt');
  const cleanTitle = hasTitle ? validateTitle(patch.title, limits) : null;
  const cleanClosesAt = hasClosesAt ? validateClosesAt(patch.closesAt, nowMs) : undefined;

  return dbCtx.tx(() => {
    const row = dbCtx.stmts.getCanvasById.get(id);
    if (!row || row.parent_id != null || row.space_id != null) {
      const err = new Error('Canvas not found');
      err.status = 404;
      throw err;
    }
    if (hasTitle) {
      dbCtx.stmts.updateCanvasTitle.run(cleanTitle, id, id);
    }
    if (hasClosesAt) {
      if (row.state !== 'open') {
        const err = new Error('Cannot schedule a closed canvas');
        err.status = 409;
        throw err;
      }
      dbCtx.stmts.updateCanvasSchedule.run(cleanClosesAt, id, id);
    }
    const updated = dbCtx.stmts.getCanvasById.get(id);
    return formatRootCanvas(dbCtx, updated, nowMs, limits);
  });
}

export function closeCanvas(dbCtx, id, reason, nowMs, limits) {
  return dbCtx.tx(() => {
    const row = dbCtx.stmts.getCanvasById.get(id);
    if (!row || row.parent_id != null || row.space_id != null) {
      const err = new Error('Canvas not found');
      err.status = 404;
      throw err;
    }
    if (row.state !== 'open') {
      return { alreadyClosed: true, canvas: formatRootCanvas(dbCtx, row, nowMs, limits) };
    }
    dbCtx.stmts.closeCanvas.run(nowMs, reason, id, id);
    const updated = dbCtx.stmts.getCanvasById.get(id);
    return { alreadyClosed: false, canvas: formatRootCanvas(dbCtx, updated, nowMs, limits) };
  });
}

// Closes the currently open canvas (and all its child sheets) if its scheduled closing time has passed.
export function checkScheduledClose(dbCtx, nowMs, limits) {
  const open = dbCtx.stmts.getOpenCanvas.get();
  if (!open || open.closes_at == null || open.closes_at > nowMs) return null;
  return dbCtx.tx(() => {
    const cur = dbCtx.stmts.getOpenCanvas.get();
    if (!cur || cur.closes_at == null || cur.closes_at > nowMs) return null;
    dbCtx.stmts.closeCanvas.run(cur.closes_at, 'scheduled', cur.id, cur.id);
    const updated = dbCtx.stmts.getCanvasById.get(cur.id);
    return formatRootCanvas(dbCtx, updated, nowMs, limits);
  });
}
