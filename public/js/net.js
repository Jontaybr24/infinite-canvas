// API requests and Server-Sent Events stream with auto-reconnect.
import {
  decodeBinaryBatch,
  decodeBinaryTile,
  decodeDeduplicatedTileBatch,
} from '../shared/tile-bin.js';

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

async function requestBinaryTile(url, signal) {
  const res = await fetch(url, { signal, credentials: 'same-origin' });
  if (!res.ok) return { ok: false, status: res.status, data: null, headers: res.headers };
  const ctype = res.headers.get('content-type') || '';
  if (ctype.includes('octet-stream')) {
    const buf = await res.arrayBuffer();
    return { ok: true, status: res.status, data: decodeBinaryTile(buf), headers: res.headers };
  }
  const raw = await res.json().catch(() => null);
  return { ok: true, status: res.status, data: raw && raw.v === 2 ? expandCompactTile(raw) : raw, headers: res.headers };
}

export function fetchTile(canvasId, z, x, y, signal) {
  return requestBinaryTile(`/api/canvases/${canvasId}/tiles/${z}/${x}/${y}?fmt=b`, signal);
}

export function fetchFaceTile(canvasId, z, x, y, signal) {
  return requestBinaryTile(`/api/canvases/${canvasId}/tiles/${z}/${x}/${y}?fmt=b&lod=face`, signal);
}

export function fetchFaceSnap(canvasId, x, y, span, signal) {
  const url = `/api/canvases/${canvasId}/face-snap?x=${x.toFixed(2)}&y=${y.toFixed(2)}&span=${span.toFixed(2)}`;
  return requestBinaryTile(url, signal);
}

export async function fetchFaceBatch(items, signal) {
  if (!items || items.length === 0) return { ok: true, status: 200, data: [] };
  const q = items.map((it, idx) => `${it.cid}:${it.x.toFixed(6)}:${it.y.toFixed(6)}:${it.span.toFixed(6)}:${it.key ?? idx}:${it.hero ? 1 : 0}`).join(',');
  const res = await fetch(`/api/face-batch?q=${encodeURIComponent(q)}`, { signal, credentials: 'same-origin' });
  if (!res.ok) return { ok: false, status: res.status, data: null };
  const buf = await res.arrayBuffer();
  return { ok: true, status: res.status, data: decodeBinaryBatch(buf) };
}

export async function fetchVolumeBatch(items, signal) {
  if (!items || items.length === 0) return { ok: true, status: 200, data: [] };
  const q = items.map((it, idx) => `${it.cid}:${it.x.toFixed(5)}:${it.y.toFixed(5)}:${it.z.toFixed(2)}:${it.key ?? idx}:${it.isOrigin ? 1 : 0}`).join(',');
  const res = await fetch(`/api/volume-batch?q=${encodeURIComponent(q)}`, { signal, credentials: 'same-origin' });
  if (!res.ok) return { ok: false, status: res.status, data: null };
  const buf = await res.arrayBuffer();
  return { ok: true, status: res.status, data: decodeBinaryBatch(buf) };
}

export function fetchSpace(sheetId, { x, y, z, dist }, signal) {
  return requestJson(`/api/canvases/${sheetId}/space?x=${x}&y=${y}&z=${z}&dist=${dist}`, { signal });
}

export async function fetchTileBatch(canvasId, z, coords, signal) {
  if (!coords || coords.length === 0) return { ok: true, status: 200, data: [] };
  const tilesParam = coords.map((c) => `${c.x}:${c.y}`).join(',');
  const res = await fetch(`/api/canvases/${canvasId}/tile-batch?z=${z}&tiles=${encodeURIComponent(tilesParam)}`, {
    signal,
    credentials: 'same-origin',
  });
  if (!res.ok) return { ok: false, status: res.status, data: null };
  const buf = await res.arrayBuffer();
  return { ok: true, status: res.status, data: decodeDeduplicatedTileBatch(buf) };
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

  const eventNames = ['stroke', 'remove', 'restore', 'flags', 'sheet', 'status', 'closed', 'started', 'my-flags'];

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
