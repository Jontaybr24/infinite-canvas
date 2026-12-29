// Canvas lifecycle: start, schedule, close, fill, status.

export function formatCanvas(row, nowMs, limits) {
  if (!row) return null;
  const fillRatio = row.max_bytes > 0 ? Math.min(1, row.bytes / row.max_bytes) : 0;
  let closingSoon = null;
  if (row.state === 'open') {
    const byFill = fillRatio >= limits.CLOSING_SOON_RATIO;
    const msLeft = row.closes_at != null ? Math.max(0, row.closes_at - nowMs) : null;
    const byTime = msLeft != null && msLeft <= limits.CLOSING_SOON_MS;
    if (byFill || byTime) {
      const pctLeft = Math.max(0, Math.ceil((1 - fillRatio) * 100));
      closingSoon = { byFill, byTime, pctLeft, msLeft };
    }
  }
  return {
    id: row.id,
    title: row.title,
    state: row.state,
    startedAt: row.started_at,
    closesAt: row.closes_at,
    closedAt: row.closed_at,
    closeReason: row.close_reason,
    maxBytes: row.max_bytes,
    bytes: row.bytes,
    strokeCount: row.stroke_count,
    rev: row.rev,
    fillRatio,
    closingSoon,
  };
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

export function listClosedCanvases(dbCtx, nowMs, limits) {
  return dbCtx.stmts.listClosedCanvases.all().map((r) => formatCanvas(r, nowMs, limits));
}

export function listAllCanvases(dbCtx, nowMs, limits) {
  return dbCtx.stmts.listAllCanvases.all().map((r) => formatCanvas(r, nowMs, limits));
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
      dbCtx.stmts.closeCanvas.run(nowMs, 'master', existing.id);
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
      canvas: formatCanvas(createdRow, nowMs, config.limits),
      closedCanvas: closedRow ? formatCanvas(closedRow, nowMs, config.limits) : null,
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
    if (!row) {
      const err = new Error('Canvas not found');
      err.status = 404;
      throw err;
    }
    if (hasTitle) {
      dbCtx.stmts.updateCanvasTitle.run(cleanTitle, id);
    }
    if (hasClosesAt) {
      if (row.state !== 'open') {
        const err = new Error('Cannot schedule a closed canvas');
        err.status = 409;
        throw err;
      }
      dbCtx.stmts.updateCanvasSchedule.run(cleanClosesAt, id);
    }
    const updated = dbCtx.stmts.getCanvasById.get(id);
    return formatCanvas(updated, nowMs, limits);
  });
}

export function closeCanvas(dbCtx, id, reason, nowMs, limits) {
  return dbCtx.tx(() => {
    const row = dbCtx.stmts.getCanvasById.get(id);
    if (!row) {
      const err = new Error('Canvas not found');
      err.status = 404;
      throw err;
    }
    if (row.state !== 'open') {
      return { alreadyClosed: true, canvas: formatCanvas(row, nowMs, limits) };
    }
    dbCtx.stmts.closeCanvas.run(nowMs, reason, id);
    const updated = dbCtx.stmts.getCanvasById.get(id);
    return { alreadyClosed: false, canvas: formatCanvas(updated, nowMs, limits) };
  });
}

// Closes the currently open canvas if its scheduled closing time has passed.
export function checkScheduledClose(dbCtx, nowMs, limits) {
  const open = dbCtx.stmts.getOpenCanvas.get();
  if (!open || open.closes_at == null || open.closes_at > nowMs) return null;
  return dbCtx.tx(() => {
    const cur = dbCtx.stmts.getOpenCanvas.get();
    if (!cur || cur.closes_at == null || cur.closes_at > nowMs) return null;
    dbCtx.stmts.closeCanvas.run(cur.closes_at, 'scheduled', cur.id);
    const updated = dbCtx.stmts.getCanvasById.get(cur.id);
    return formatCanvas(updated, nowMs, limits);
  });
}
