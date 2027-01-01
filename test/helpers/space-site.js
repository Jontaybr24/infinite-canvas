// A site with one open canvas for the tests of spaces, and people who draw and place spaces on it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server.js';
import { startCanvas } from '../../src/canvases.js';
import { encodePoints, toBase64 } from '../../public/shared/codec.js';
import { landingMatrix, matToQuat } from '../../public/shared/solids.js';
import { getShape } from '../../public/shared/space-layout.js';

const Q = 0.125;
export const line = (pts, extra = {}) => ({
  brush: 'pen', color: '#18181b', opacity: 1, width: 4, seed: 7, ox: pts[0][0], oy: pts[0][1], q: Q,
  pts: toBase64(encodePoints(pts.map(([x, y]) => ({ x, y, p: 0.6 })), pts[0][0], pts[0][1], Q)), ...extra,
});
export const mark3d = (solid, x, y) => line([[x, y], [x + 20, y + 10]], { face: `${solid}-space`, view: { r: matToQuat(landingMatrix(getShape(solid).faces[0])), d: -1 } });

export async function site(fn, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-spaces-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: dir, ...options });
  try {
    const { canvas } = startCanvas(app.dbCtx, { title: 'T' }, Date.now(), app.config);
    const base = `http://127.0.0.1:${(await app.listen(0, '127.0.0.1')).port}`;
    // A visitor; with a name also an account
    const visitor = async (name) => {
      const jar = new Map();
      const call = async (method, url, body) => {
        const res = await fetch(base + url, {
          method, headers: { Origin: base, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(method === 'POST' || body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
        for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar.set(k, v); }
        return { status: res.status, ...(await res.json().catch(() => ({}))) };
      };
      await call('GET', '/api/state');
      if (name) assert.equal((await call('POST', '/api/auth/register', { username: name, displayName: `The ${name}`, password: 'long enough', signArt: false })).status, 201);
      const at = (root) => `/api/canvases/${root}`;
      return {
        call, at,
        spaces: (root = canvas.id) => call('GET', `${at(root)}/spaces`).then((r) => r.spaces),
        mine: () => call('GET', `${at(canvas.id)}/my-spaces`),
        place: (spot, root = canvas.id) => call('POST', `${at(root)}/spaces`, spot),
        move: (space, spot, root = canvas.id) => call('POST', `/api/spaces/${space.id}/place`, { root, ...spot }),
        check: (spot, what = 'check', root = canvas.id) => call('GET', `${at(root)}/spaces/${what}?${new URLSearchParams(spot)}`),
        inside: (space) => call('GET', at(space.home)).then((r) => r.canvas?.space),
        async draw(stroke, root = canvas.id) {
          for (;;) {
            const res = await call('POST', `${at(root)}/strokes`, stroke);
            if (res.reason !== 'rate') return res; // the test is faster than people may draw
            await new Promise((r) => { setTimeout(r, 300); });
          }
        },
        erase: (id) => call('DELETE', `/api/strokes/${id}`),
      };
    };
    await fn({ app, canvas, visitor });
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
