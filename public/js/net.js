// API requests and Server-Sent Events stream with auto-reconnect.

async function requestJson(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, {
    ...opts,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data, headers: res.headers };
}

export function fetchState() {
  return requestJson('/api/state');
}

export function fetchCanvases() {
  return requestJson('/api/canvases');
}

export function fetchCanvas(id) {
  return requestJson(`/api/canvases/${id}`);
}

export function expandCompactTile(raw) {
  if (!raw || raw.v !== 2 || !Array.isArray(raw.s)) return raw;
  const brushes = raw.b || [];
  const colors = raw.c || [];
  const rows = raw.s;
  const strokes = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const obj = {
      id: r[0],
      seq: r[0],
      brush: brushes[r[1]] || 'pen',
      color: colors[r[2]] || '#18181b',
      opacity: r[3],
      width: r[4],
      seed: r[5],
      ox: r[6],
      oy: r[7],
      q: r[8],
      pts: r[9],
      t: r[10],
    };
    if (r.length > 11 && r[11]) obj.f = r[11];
    if (r.length > 12 && r[12]) obj.cover = r[12];
    strokes[i] = obj;
  }
  return { rev: raw.rev, strokes, echoes: raw.e || [], complete: Boolean(raw.k) };
}

export async function fetchTile(canvasId, z, x, y, signal) {
  const res = await requestJson(`/api/canvases/${canvasId}/tiles/${z}/${x}/${y}?fmt=c`, { signal });
  if (res.ok && res.data && res.data.v === 2) {
    res.data = expandCompactTile(res.data);
  }
  return res;
}

export function postStroke(canvasId, payload) {
  return requestJson(`/api/canvases/${canvasId}/strokes`, {
    method: 'POST',
    body: payload,
  });
}

export function deleteStroke(strokeId) {
  return requestJson(`/api/strokes/${strokeId}`, { method: 'DELETE' });
}

export function connectEvents(canvasId, handlers) {
  let es = null;
  let closed = false;
  let hasOpened = false;
  let retryMs = 1000;
  let timer = null;

  const eventNames = ['stroke', 'remove', 'restore', 'flags', 'sheet', 'status', 'closed', 'started'];

  function open() {
    if (closed) return;
    const qs = canvasId != null ? `?canvas=${encodeURIComponent(canvasId)}` : '';
    es = new EventSource(`/api/events${qs}`);
    es.onopen = () => {
      retryMs = 1000;
      const reconnected = hasOpened;
      hasOpened = true;
      if (handlers.onOpen) handlers.onOpen();
      if (reconnected && handlers.onReconnect) handlers.onReconnect();
    };
    for (const name of eventNames) {
      es.addEventListener(name, (ev) => {
        if (!handlers[name]) return;
        try {
          handlers[name](JSON.parse(ev.data));
        } catch {
          // ignore malformed frame
        }
      });
    }
    es.onerror = () => {
      if (closed) return;
      if (es) { es.close(); es = null; }
      timer = setTimeout(open, retryMs);
      retryMs = Math.min(15000, retryMs * 2);
    };
  }

  open();

  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      if (es) { es.close(); es = null; }
    },
  };
}
