import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { archivePost, listPublicPosts } from '../src/posts.js';
import { loadNsfwFilterPref } from '../public/js/nsfw-filter.js';
import { getAgeStatus, setAgeStatus } from '../public/js/visit-gate.js';

function makeClient(port) {
  let cookies = {};
  const base = `http://127.0.0.1:${port}`;
  return {
    async req(method, urlPath, { body, headers = {} } = {}) {
      const hdrs = { ...headers };
      const ck = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
      if (ck) hdrs.cookie = ck;
      const res = await fetch(`${base}${urlPath}`, {
        method,
        headers: body !== undefined ? { 'content-type': 'application/json', ...hdrs } : hdrs,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'manual',
      });
      for (const sc of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
        const part = sc.split(';')[0];
        const eq = part.indexOf('=');
        if (eq > 0) {
          const k = part.slice(0, eq).trim(), v = part.slice(eq + 1).trim();
          if (!v) delete cookies[k]; else cookies[k] = v;
        }
      }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not json */ }
      return { status: res.status, headers: res.headers, text, json };
    },
  };
}

test('Master posts, What\'s New page, PWA manifest/SW/icons, and 18+ Safe Mode lock', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-posts-pwa-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'strong-master-pass-123' }, dataDir: dir });
  try {
    const { port } = await app.listen(0, '127.0.0.1');
    const origin = `http://127.0.0.1:${port}`;
    const master = makeClient(port);
    const mod = makeClient(port);
    const visitor = makeClient(port);

    // Initial seeded patch notes appear on /api/posts (not fresh-visit modal until Master publishes one)
    const initPosts = await visitor.req('GET', '/api/posts');
    assert.equal(initPosts.status, 200);
    assert.ok(initPosts.json.posts.length >= 2);
    assert.equal(initPosts.json.visitPosts.length, 0);

    // /whats-new HTML, manifest, SW, and PNG icons serve properly
    const wnPage = await visitor.req('GET', '/whats-new');
    assert.equal(wnPage.status, 200);
    assert.match(wnPage.text, /What's New/);

    const manifest = await visitor.req('GET', '/manifest.webmanifest');
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers.get('content-type') || '', /manifest\+json/);
    assert.equal(manifest.json.display, 'standalone');
    assert.ok(manifest.json.icons.length >= 2);

    const sw = await visitor.req('GET', '/sw.js');
    assert.equal(sw.status, 200);
    assert.equal(sw.headers.get('service-worker-allowed'), '/');

    const iconRes = await fetch(`http://127.0.0.1:${port}/icons/icon-192.png`);
    assert.equal(iconRes.status, 200);
    const iconBuf = Buffer.from(await iconRes.arrayBuffer());
    assert.equal(iconBuf[0], 137);
    assert.equal(iconBuf[1], 80); // PNG signature

    // Master logs in, appoints mod, publishes a fresh-visit announcement
    assert.equal((await master.req('POST', '/master/login', { body: { password: 'strong-master-pass-123' }, headers: { origin } })).status, 200);
    const inv = await master.req('POST', '/master/api/moderators/invite', { body: { label: 'M' }, headers: { origin } });
    assert.equal((await mod.req('POST', inv.json.invitePath, { body: { username: 'postmod', password: 'mod-password-123', confirm: 'mod-password-123' }, headers: { origin } })).status, 201);

    // Moderators & signed-out users CANNOT publish posts
    assert.equal((await mod.req('POST', '/master/api/posts', { body: { title: 'Nope', body: 'Blocked' }, headers: { origin } })).status, 404);
    assert.equal((await visitor.req('POST', '/master/api/posts', { body: { title: 'Nope', body: 'Blocked' }, headers: { origin } })).status, 404);

    // Master publishes a fresh-visit post -> appears in /api/posts.visitPosts
    const pub = await master.req('POST', '/master/api/posts', {
      body: { kind: 'announcement', version: 'v1.0.0', title: 'Welcome to 1.0!', body: 'Try the Cube!\n- 3D faces', showOnVisit: true },
      headers: { origin },
    });
    assert.equal(pub.status, 201);
    const afterPub = await visitor.req('GET', '/api/posts');
    assert.equal(afterPub.json.visitPosts.length, 1);
    assert.equal(afterPub.json.visitPosts[0].title, 'Welcome to 1.0!');

    // Master archives the post -> disappears from public list
    const del = await master.req('DELETE', `/master/api/posts/${pub.json.post.id}`, { headers: { origin } });
    assert.equal(del.status, 200);
    const afterDel = await visitor.req('GET', '/api/posts');
    assert.equal(afterDel.json.visitPosts.length, 0);

    // 18+ storage rule locks Safe Mode ON for under18 even if ic_nsfw_filter was 'off'
    const map = new Map();
    const fakeStorage = {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
    };
    fakeStorage.setItem('ic_nsfw_filter', 'off');
    assert.equal(loadNsfwFilterPref(fakeStorage), false);
    setAgeStatus('under18', fakeStorage);
    assert.equal(getAgeStatus(fakeStorage), 'under18');
    assert.equal(loadNsfwFilterPref(fakeStorage), true, 'under18 must keep Safe Mode locked on');
    setAgeStatus('over18', fakeStorage);
    assert.equal(loadNsfwFilterPref(fakeStorage), false);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A release note is posted once and stays gone after the master removed it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-release-note-'));
  const open = () => createApp({ env: { MASTER_PASSWORD: 'pw' }, dataDir: dir });
  const notes = (app) => listPublicPosts(app.dbCtx).posts.filter((p) => p.version === 'v0.2.0.0');
  let app = open();
  try {
    assert.equal(notes(app).length, 1);
    await app.close();
    app = open();
    assert.equal(notes(app).length, 1);
    archivePost(app.dbCtx, notes(app)[0].id);
    await app.close();
    app = open();
    assert.equal(notes(app).length, 0);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
