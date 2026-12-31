// Tells everyone looking at a canvas that marks were hidden or shown again, and tells the artists of
// those marks, and nobody else, that it was theirs.

export function createFlagEvents(dbCtx, events) {
  function tellArtists(strokeIds) {
    const byArtist = new Map();
    for (const id of strokeIds.slice(0, 2000)) {
      const row = dbCtx.stmts.getStrokeById.get(id);
      if (row && row.painter_key) byArtist.set(row.painter_key, row.canvas_id);
    }
    for (const [painterKey, sheetId] of byArtist) events.emitToPainter(sheetId, painterKey, 'my-flags', {});
  }

  function emitFlags(sheetId, res, { artists = true } = {}) {
    if (!res || !res.updates || res.updates.length === 0) return;
    events.emit(sheetId, 'flags', { updates: res.updates, bboxes: res.bboxes, rev: res.rev });
    if (artists) tellArtists(res.updates.map((u) => u.id));
  }

  return { emitFlags, tellArtists };
}
