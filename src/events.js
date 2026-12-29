// Server-Sent Events (SSE) hub with per-IP and global connection limits + heartbeat.

export function createEventHub(limits) {
  const clients = new Set();
  const byCanvas = new Map(); // canvasId -> Set<client>
  const byIp = new Map(); // ipKey -> number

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

  function subscribe(req, res, canvasId, ipKey) {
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

    const client = { res, canvasId, ipKey };
    clients.add(client);
    byIp.set(ipKey, ipCount + 1);
    if (canvasId != null) {
      let set = byCanvas.get(canvasId);
      if (!set) {
        set = new Set();
        byCanvas.set(canvasId, set);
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

  function emit(canvasId, event, data) {
    const set = byCanvas.get(canvasId);
    if (!set || set.size === 0) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of Array.from(set)) sendFrame(c, frame);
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

  return {
    subscribe,
    emit,
    broadcast,
    closeAll,
    get size() { return clients.size; },
  };
}
