// Master-published fresh-visit posts & user-facing What's New patch notes.

const VALID_KINDS = new Set(['announcement', 'patch_note']);

const INITIAL_PATCH_NOTES = [
  {
    kind: 'patch_note',
    version: 'v0.1.2.0',
    title: '3D Turning Solids, Free Roam, Gallery Contributors & Installable App',
    showOnVisit: false,
    body: [
      'Infinite Canvas v0.1.2.0 brings a whole new dimension to the shared canvas while keeping the classic flat view untouched:',
      '- Turning 3D Solids: pick Tetrahedron, Cube, Octahedron, Dodecahedron, or Icosahedron from the toolbar. Every face is its own endless canvas, and Front is always the Origin face.',
      '- Smooth Turning & Handle: lift and spin the solid with mouse, touch, pinch, twist, or arrow keys — or drag the live turning handle in the corner.',
      '- Gallery Contributors: explore any completed canvas by smart-grouped drawings and see every anonymous artist (Artist 1, Artist 2, ...) who collaborated on a piece.',
      '- Installable Web App: install Infinite Canvas directly to your phone or desktop home screen.',
      '- What\'s New & Announcements: track user-facing updates right here on your own timeline.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v0.14.0',
    title: '4D Time Travel, Eraser, ±12 Zoom & Safer Canvas',
    showOnVisit: false,
    body: [
      'Earlier highlights leading into v0.1.2.0:',
      '- 4D Time Bar in the Gallery: scrub and replay a canvas as it grew over time across every face.',
      '- Eraser Tool: erase your own recent marks with instant ink refund.',
      '- Expanded ±12 Zoom: dive deeper into micro-details or zoom way out across giant murals.',
      '- Always-On Safe Mode: server-backed content filtering hides flagged drawings seamlessly at every zoom level (optional for 18+ visitors).',
    ].join('\n'),
  },
];

function formatPost(row) {
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    version: row.version || '',
    title: row.title,
    body: row.body,
    showOnVisit: Boolean(row.show_on_visit),
    publishedAt: row.published_at,
    archivedAt: row.archived_at ?? null,
  };
}

export function seedInitialPostsIfNeeded(dbCtx, nowMs = Date.now()) {
  const seeded = dbCtx.stmts.getMeta.get('posts_seeded_v1')?.value;
  if (seeded === '1') return false;
  const existingCount = Number(dbCtx.stmts.countActivePosts.get()?.cnt || 0);
  if (existingCount === 0) {
    dbCtx.tx(() => {
      for (let i = INITIAL_PATCH_NOTES.length - 1; i >= 0; i--) {
        const p = INITIAL_PATCH_NOTES[i];
        dbCtx.stmts.insertPost.run(
          p.kind,
          p.version,
          p.title,
          p.body,
          p.showOnVisit ? 1 : 0,
          nowMs - i * 60_000,
        );
      }
      dbCtx.stmts.setMeta.run('posts_seeded_v1', '1');
    });
    return true;
  }
  dbCtx.stmts.setMeta.run('posts_seeded_v1', '1');
  return false;
}

export function listPublicPosts(dbCtx) {
  const rows = dbCtx.stmts.listActivePosts.all();
  const posts = rows.map(formatPost);
  const visitPosts = posts.filter((p) => p.showOnVisit);
  const latestId = posts.length > 0 ? posts[0].id : 0;
  const latestVisitId = visitPosts.length > 0 ? visitPosts[0].id : 0;
  return { posts, visitPosts, latestId, latestVisitId };
}

export function createPost(dbCtx, payload, nowMs = Date.now()) {
  if (!payload || typeof payload !== 'object') {
    const err = new Error('Invalid post payload');
    err.status = 400;
    throw err;
  }
  const kind = VALID_KINDS.has(payload.kind) ? payload.kind : 'announcement';
  const title = typeof payload.title === 'string' ? payload.title.trim() : '';
  const body = typeof payload.body === 'string' ? payload.body.trim() : '';
  const version = typeof payload.version === 'string' ? payload.version.trim().slice(0, 32) : '';
  const showOnVisit = payload.showOnVisit !== undefined
    ? Boolean(payload.showOnVisit)
    : kind === 'announcement';

  if (!title || title.length > 120) {
    const err = new Error('Title must be 1-120 characters');
    err.status = 400;
    throw err;
  }
  if (!body || body.length > 4000) {
    const err = new Error('Body must be 1-4000 characters');
    err.status = 400;
    throw err;
  }

  const res = dbCtx.stmts.insertPost.run(kind, version, title, body, showOnVisit ? 1 : 0, nowMs);
  const row = dbCtx.stmts.getPostById.get(Number(res.lastInsertRowid));
  return formatPost(row);
}

export function archivePost(dbCtx, id, nowMs = Date.now()) {
  const postId = Number(id);
  if (!Number.isInteger(postId) || postId <= 0) {
    const err = new Error('Invalid post id');
    err.status = 400;
    throw err;
  }
  const chg = dbCtx.stmts.archivePost.run(nowMs, postId);
  if (chg.changes === 0) {
    const err = new Error('Post not found');
    err.status = 404;
    throw err;
  }
  return { ok: true, id: postId };
}
