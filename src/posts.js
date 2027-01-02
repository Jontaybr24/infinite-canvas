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

// Newer notes: each is posted once, when a server first runs a version that has it. A note the master
// archived or deleted stays gone.
const RELEASE_NOTES = [
  {
    kind: 'patch_note',
    version: 'v0.2.0.0',
    title: 'Every Shape Floats in Space',
    showOnVisit: false,
    body: [
      'Each shape now has a place of its own:',
      '- Space: zoom all the way out and you leave the canvas. All six shapes float around you. Drag one to turn it, click it to glide in.',
      '- Own Canvases: every shape has its own front canvas. The page opens on the shape you used last.',
      '- Spin: turn the shape you are on. Snap glides to the nearest face, Unlocked leaves it where you let go.',
      '- 3D Brush: hold Shift or Ctrl to paint into the depth. Guide lines show where the tip is, and the drawing shows on every face around it.',
      '- Tidier Screen: drawing tools at the bottom, getting around on its own bar, everything else in one menu.',
      '- Speed: long zooms no longer freeze the page.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v1.0.0',
    title: 'Version 1.0',
    showOnVisit: false,
    body: [
      'The first full release:',
      '- Faster: moving, zooming and turning shapes run smoothly on a full canvas, also on devices without a graphics card.',
      '- No More Pauses: drawing no longer stops for a moment when a canvas gets busy.',
      '- Undo: answers right away.',
      '- Fixed: 3D drawings no longer stay on screen when you turn to an empty face.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v1.1.0',
    title: 'Free Roam Is Back',
    showOnVisit: false,
    body: [
      'Turning shapes is simpler now:',
      '- Free | Face: switch in the corner. Free lets you turn the whole shape any way you like, Face is for drawing on one side.',
      '- Volume Spinner: drag the small shape in the corner. In Free the big shape turns along. In Face it lights up the side it will snap to and goes there when you let go.',
      '- Same Spot: a new side opens at the same X, Y and Z you came from.',
      '- 3D Drawings: they stay inside their shape and no longer stick out into space.',
      '- Magnifying Glass: shows how thick your brush is while you pick its size.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v1.2.0',
    title: 'Step Inside the Shapes',
    showOnVisit: false,
    body: [
      'Turning a shape now happens inside your canvas:',
      '- Free: all faces join up around the spot you are looking at. The same square on every face of the cube makes a real cube.',
      '- Face: the small shape in the corner turns you to the next face without leaving. X, Y and Z stay the same.',
      '- 3D Brush: paints right inside the shape, between the drawings on its faces.',
      '- Origin: flies out of your face and into the first one, to 0, 0, 0.',
      '- No More Accidents: zooming out warns you before you leave the canvas, and you can move around in the outermost layer.',
      '- All Shapes: every face shows the middle of its outermost layer.',
      '- Report a Drawing: in the menu, for everybody, with or without an account.',
      '- Safe Mode: finds more rude words and hides fewer harmless drawings.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v1.5.0',
    title: 'Claim a Space of Your Own',
    showOnVisit: false,
    body: [
      'With an account you can now have your own part of the canvas:',
      '- Claim a Space: it is in the menu. A frame shows the place, on every face of the shape and in the 3D room between them. Green means it is free. Next Free Spot finds one for you.',
      '- Only You: nobody else can draw there. Invite people by their username to draw together.',
      '- Erase Anything: you and the people you invite can erase everything in it, however old it is.',
      '- Backgrounds: give it a color, a gradient or a circle of colors.',
      '- 3D Drawings: now they show on every flat face at the same X and Y, wherever you paint them.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v1.7.0',
    title: 'Paint in Real 3D',
    showOnVisit: false,
    body: [
      'Shapes have depth again, and the 3D brush goes where you point:',
      '- Depth: in Free, far things look small. Drawings grow from the middle as you zoom in.',
      '- Smooth Turns: a turn ends exactly where your canvas is, without a jump.',
      '- Free Hand: the 3D brush stays under your pointer and paints facing you.',
      '- X, Y and Z: paint on X + Y, X + Z or Y + Z. Hold Ctrl to swap out X or Shift to swap out Y, even in the middle of a line.',
      '- Three Lines: red, green and blue lines show where your brush is in the shape.',
      '- No Walls: 3D drawings can go past the shape.',
      '- Share Links: they open the 3D view you are looking at.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v1.8.0',
    title: 'Fly Through Your Drawings',
    showOnVisit: false,
    body: [
      'The switch in the corner has a third way to look around: Fly. You leave your place in front of the shape and go anywhere, through it and out the other side:',
      '- Look Around: drag with the mouse or one finger.',
      '- Fly: hold W A S D or the arrow keys, E goes up and Q goes down. Shift is faster. The wheel flies forward and back.',
      '- On a Phone: two fingers move you, a pinch flies forward and back.',
      '- Land: F takes you to the nearest face. 0 takes you back in front of the shape.',
      '- 3D Brush: paint while you are in the middle of it. The right mouse button looks around.',
      '- Share Links: they keep the exact spot you are looking from.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v1.9.0',
    title: 'More Room on Every Canvas',
    showOnVisit: false,
    body: [
      'Drawings now take up about a fifth of the space on our server, and they look the same as before:',
      '- More Room: a canvas holds several times as many drawings before it is full.',
      '- Nothing Lost: every old drawing keeps its exact shape, however far you zoom in.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v1.10.0',
    title: 'Line Up Your 3D Drawings',
    showOnVisit: false,
    body: [
      'It is easier now to put things exactly where you want them:',
      '- Zoom Shapes: in Free and Fly there is a shape for every step of zoom. Each has its number, and you pass through them as you zoom in.',
      '- Guides: the new button next to the canvas shows the same shapes while you draw on a face. Press it again to hide them.',
      '- Sharp Corners: a line with a corner keeps it after you let go. Before, it could turn into a curve.',
      '- Fly: look around as far as you like. Nothing stops you at the top or the bottom anymore.',
      '- Safe Mode: it finds more rude drawings.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v2.0.0',
    title: 'Your Own Space',
    showOnVisit: false,
    body: [
      'With an account you can now put a small canvas of your own on the big one. It takes the place of Claim a Space:',
      '- My Spaces: it is in the menu. Pick a free place, zoom in or out to choose the size, and it is yours.',
      '- Go Inside: tap a space or zoom in on it. Zoom out or press the button at the top left to come back.',
      '- No Ink: you draw in your own space without using ink. So do the people you invite.',
      '- Everybody Can Look: others see your drawings from outside and inside, but they cannot draw there.',
      '- Public: open your space to everybody. They can draw in it and put their own spaces inside.',
      '- Move It: take your space to another place, with everything in it.',
      '- Backgrounds: give it a color, a gradient or a circle of colors.',
      'This is the first step: every account has one flat space. More shapes come later.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v2.0.1',
    title: 'Zooming Out on iPhones',
    showOnVisit: false,
    body: [
      '- All Shapes: quick pinches now take you out of the canvas. Before, you could get stuck at the outermost layer.',
      '- Safari: a pinch moves the canvas and no longer the page around it.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v2.1.0',
    title: 'Unlock All Six Shapes',
    showOnVisit: false,
    body: [
      'Your flat space was only the first. Now you can have one of every shape:',
      '- New Shapes: Tetrahedron, Cube, Octahedron, Dodecahedron and Icosahedron open one after the other as you draw.',
      '- What Counts: the ink of every mark you make on this canvas while you are signed in. In your own spaces it counts twice.',
      '- Fill Your Faces: the more faces of your spaces you use, the less the next shape takes. My Spaces shows how far you are.',
      '- Seen from Outside: spaces are solid shapes now, with the drawings on every side you can see. Zoom in and they turn to face you.',
      '- More Room: your spaces share up to 50 MB. The share gets smaller as more people come, but 2 MB are always yours, and nothing you have drawn is ever taken away.',
      '- Ink on the Big Canvas: how much you get depends on how many people usually draw at the same time.',
      '- Stay Signed In: you stay signed in for 30 days after your last visit.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v2.2.0',
    title: 'Report Just One Drawing',
    showOnVisit: false,
    body: [
      'When several drawings are close together, you can now report exactly the one you mean:',
      '- One Tap, One Drawing: the frame goes around the drawing or the word you tapped, not everything nearby.',
      '- Less or More: choose One Line, This Drawing or All Around It before you send.',
      '- On Phones: the form covers less of the canvas.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v2.3.0',
    title: 'Turn Spaces, Erase Your Old Marks',
    showOnVisit: false,
    body: [
      '- Turn a Space: drag a space on the canvas to turn it, like the big shapes. It settles on the nearest side.',
      '- Enter Any Side: a click or tap goes into the side that is in front.',
      '- Erase Your Old Marks: with an account, the eraser now removes any mark you drew while signed in, however old it is and from any device.',
      '- Without an account you can still erase your marks for 10 minutes.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v2.3.2',
    title: 'Placing a Space Tells You Sooner',
    showOnVisit: false,
    body: [
      '- Placing a Space: a place no longer shows as free when your space cannot go there. You see the reason right away, before you press Place Here.',
      '- This covers spaces more than 5 deep, a canvas with no room for new spaces, and too many people with a space on your network.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v2.3.3',
    title: 'More Spaces for Families and Groups',
    showOnVisit: false,
    body: '- Shared Internet: up to 10 people on the same network can now have spaces on a canvas. Before, it was 3.',
  },
  {
    kind: 'patch_note',
    version: 'v2.4.0',
    title: 'Find Your Way Back',
    showOnVisit: false,
    body: [
      '- My Places: a new Places button next to the zoom buttons. It is also in the menu.',
      '- My Drawings: see everything you drew on the canvas with small pictures, the newest first. Tap one to go there, even if it is on another shape or in a space.',
      '- Save a Spot: give any spot a name and come back with one tap. This works without an account too. With an account, your spots are on all your devices.',
      '- Your bookmarks are now in My Places.',
      '- Brighter Glints: the markers on small and hidden drawings are larger and no longer fade. They show up as soon as a drawing is hard to see, not only when it has vanished.',
      '- Sign Up Together: up to 30 people on the same network can make an account within 15 minutes. Before, it was 10.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v2.5.0',
    title: 'Bookmarks Next to Share',
    showOnVisit: false,
    body: [
      '- Bookmark: a new button next to Share saves the spot you are at. Give it a name, or keep the one that is there.',
      '- Saved Spots: your bookmarks are now a list in the menu, right under My Spaces. Tap one to go there.',
      '- My Drawings: the Places button is now called Drawings and shows only what you drew.',
      '- Tidier Screen: buttons, bars and panels now share the same sizes and spacing, and panels open right below their button.',
      '- Phones: the glints counter and the menu share one row, so more of the canvas is free.',
    ].join('\n'),
  },
  {
    kind: 'patch_note',
    version: 'v2.5.1',
    title: 'Nothing Missing in Free',
    showOnVisit: false,
    body: [
      '- Free: drawings just outside your screen no longer go missing from the wall in front when you open the shape.',
      '- Smoother Landing: on slower devices, landing on a face no longer goes from blurry to sharp as often.',
    ].join('\n'),
  },
];

export function publishReleaseNotes(dbCtx, nowMs = Date.now()) {
  for (const p of RELEASE_NOTES) {
    const key = `release_note_${p.version}`;
    if (dbCtx.stmts.getMeta.get(key)) continue;
    dbCtx.tx(() => {
      dbCtx.stmts.insertPost.run(p.kind, p.version, p.title, p.body, p.showOnVisit ? 1 : 0, nowMs);
      dbCtx.stmts.setMeta.run(key, '1');
    });
  }
}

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
