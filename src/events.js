// Server-Sent Events (SSE) hub with per-IP and global connection limits + heartbeat.

export function createEventHub(limits, resolveRootId = null) {
  const clients = new Set();
  const byCanvas = new Map(); // rootCanvasId -> Set<client>
  const byIp = new Map(); // ipKey -> number

  const toRootId = (cid) => (cid != null && typeof resolveRootId === 'function' ? resolveRootId(cid) : cid);

  const heartbeat = setInterval(() => {
    for (const c of clients) {
      try {
        c.res.write(': ping\n\n');
      } catch {
        removeClient(c);
      }
    }
  }, limits.SSE_HEARTBEAT_MS);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  function removeClient(client) {
    if (!clients.has(client)) return;
    clients.delete(client);
    if (client.canvasId != null) {
      const set = byCanvas.get(client.canvasId);
      if (set) {
        set.delete(client);
        if (set.size === 0) byCanvas.delete(client.canvasId);
      }
    }
    const count = (byIp.get(client.ipKey) || 1) - 1;
    if (count <= 0) byIp.delete(client.ipKey);
    else byIp.set(client.ipKey, count);
  }

  function subscribe(req, res, canvasId, ipKey, painterKey = null, isStaff = () => false) {
    if (clients.size >= limits.SSE_MAX_TOTAL) {
      return { ok: false, status: 503, error: 'Too many connections' };
    }
    const ipCount = byIp.get(ipKey) || 0;
    if (ipCount >= limits.SSE_MAX_PER_IP) {
      return { ok: false, status: 429, error: 'Too many connections from this network' };
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
    });
    res.write(': connected\n\n');

    const rootId = toRootId(canvasId);
    const client = { res, canvasId: rootId, ipKey, painterKey: painterKey || ipKey, isStaff };
    clients.add(client);
    byIp.set(ipKey, ipCount + 1);
    if (rootId != null) {
      let set = byCanvas.get(rootId);
      if (!set) {
        set = new Set();
        byCanvas.set(rootId, set);
      }
      set.add(client);
    }

    req.on('close', () => removeClient(client));
    res.on('close', () => removeClient(client));
    res.on('error', () => removeClient(client));

    return { ok: true };
  }

  function sendFrame(client, frame) {
    try {
      client.res.write(frame);
    } catch {
      removeClient(client);
    }
  }

  function emit(sheetId, event, data) {
    const rootId = toRootId(sheetId);
    const set = byCanvas.get(rootId);
    if (!set || set.size === 0) return;
    const payload = data && typeof data === 'object' && !Array.isArray(data)
      ? { canvasId: sheetId, ...data }
      : data;
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const c of Array.from(set)) sendFrame(c, frame);
  }

  // To the open pages of one artist only.
  function emitToPainter(sheetId, painterKey, event, data) {
    const rootId = toRootId(sheetId);
    const set = byCanvas.get(rootId);
    if (!set || !painterKey) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify({ canvasId: rootId, ...data })}\n\n`;
    for (const c of Array.from(set)) if (c.painterKey === painterKey) sendFrame(c, frame);
  }

  // To the open pages of moderators and the owner, as long as they are signed in
  function emitToStaff(event, data) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of Array.from(clients)) if (c.isStaff()) sendFrame(c, frame);
  }

  function broadcast(event, data) {
    if (clients.size === 0) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of Array.from(clients)) sendFrame(c, frame);
  }

  function closeAll() {
    clearInterval(heartbeat);
    for (const c of Array.from(clients)) {
      removeClient(c);
      try { c.res.end(); } catch { /* ignore */ }
    }
  }

  function getConnectedPainterKeys(rootCanvasId = null) {
    const keys = new Set();
    const src = rootCanvasId != null ? byCanvas.get(toRootId(rootCanvasId)) : clients;
    if (!src) return keys;
    for (const c of src) {
      if (c.painterKey) keys.add(c.painterKey);
    }
    return keys;
  }

  return {
    subscribe,
    emit,
    emitToPainter,
    emitToStaff,
    broadcast,
    closeAll,
    getConnectedPainterKeys,
    get size() { return clients.size; },
  };
}
