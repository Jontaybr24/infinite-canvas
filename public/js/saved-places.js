// The places somebody saved: in their account when they are signed in, otherwise in this browser. Those of the
// browser stay in the list after signing in.

import { api as askServer } from './api.js';
import { formatCoordsQuery } from './camera.js';

const KEY = 'ic_places';
const MAX_KEPT = 100;
const FAILED = 'No connection. Please try again.';

const isPlace = (p) => Boolean(p) && [p.x, p.y, p.z, p.canvasId].every(Number.isFinite) && typeof p.label === 'string';

const browser = { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) }; // asked late: it may be forbidden

export function createSavedPlaces({ storage = browser, api = askServer, isSignedIn }) {
  const read = () => {
    try {
      const all = JSON.parse(storage.getItem(KEY) || '[]');
      return Array.isArray(all) ? all.filter(isPlace) : [];
    } catch { return []; }
  };
  const write = (all) => { try { storage.setItem(KEY, JSON.stringify(all)); return true; } catch { return false; } };

  return {
    // null: the account did not answer
    async list() {
      const here = read();
      if (!isSignedIn()) return here;
      const res = await api('GET', '/api/bookmarks');
      if (!res.ok && res.status !== 401) return null;
      return [...here, ...(res.data?.bookmarks ?? [])].sort((a, b) => b.createdAt - a.createdAt);
    },
    async add(spot, label) {
      if (isSignedIn()) {
        const res = await api('POST', '/api/bookmarks', { ...spot, label });
        if (res.status !== 401) return res.ok ? { ok: true } : { ok: false, error: res.data?.error || FAILED };
      }
      const all = read();
      if (all.length >= MAX_KEPT) return { ok: false, error: `You can save ${MAX_KEPT} places at most.` };
      const now = Date.now();
      const ok = write([{ ...spot, label, id: `here-${now}-${Math.random().toString(36).slice(2, 7)}`, createdAt: now }, ...all]);
      return ok ? { ok } : { ok, error: 'This browser does not let the page save anything. Sign in to keep places.' };
    },
    async remove({ id }) {
      if (String(id).startsWith('here-')) return { ok: write(read().filter((p) => p.id !== id)) };
      const res = await api('DELETE', `/api/bookmarks/${id}`);
      return { ok: res.ok || res.status === 404, error: res.data?.error || FAILED };
    },
  };
}

// The link to a place on another canvas
export function placeHref(p) {
  const main = p.mainId ?? p.canvasId;
  const q = formatCoordsQuery({ x: p.x, y: p.y, z: p.z, s: p.solid && p.solid !== 'flat' ? p.solid : null, f: p.face, space: p.mainId ? p.canvasId : null });
  return p.canvasState === 'open' ? `/${q}` : `/gallery/${main}${q}`;
}
