// End-to-end check in a real browser: node scripts/e2e.mjs <folder with a COPY of data> [part …]
// Draws, reports and moderates, so it refuses the live data folder. Not part of `npm test`: it needs
// playwright-core and a Chrome, whose places are given in PLAYWRIGHT_DIR (a node_modules folder) and CHROME.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [dir, ...only] = process.argv.slice(2);
if (!dir || !fs.existsSync(path.join(dir, 'canvas.db'))) throw new Error('Give a folder with a copy of canvas.db');
if (fs.realpathSync(dir) === path.join(root, 'data')) throw new Error('This would draw into the live canvas. Make a copy first.');
const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_DIR || path.join(root, 'node_modules'), '/'))('playwright-core');
const shots = process.env.SHOTS || '';
const port = 3990 + (process.pid % 900);
const base = `http://localhost:${port}`;
const password = 'end-to-end';

const server = spawn(process.execPath, ['--no-warnings', 'server.js'], {
  cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(port), DATA_DIR: dir, MASTER_PASSWORD: password, PUBLIC_ORIGIN: '' },
});
let serverLog = '';
for (const s of [server.stdout, server.stderr]) s.on('data', (d) => { serverLog += d; });
for (let i = 0; ; i++) {
  if (await fetch(base).then((r) => r.ok, () => false)) break;
  if (i > 200) throw new Error(`The server did not start:\n${serverLog}`);
  await new Promise((r) => { setTimeout(r, 150); });
}

// The outermost layers are read a moment after the start
for (let i = 0; i < 60; i++) {
  if (/"outerZ"/.test(await fetch(`${base}/api/canvases`).then((r) => r.text(), () => ''))) break;
  await new Promise((r) => { setTimeout(r, 250); });
}

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
let passed = 0;
const failed = [];
let part = '';
function check(ok, what, seen = '') {
  if (ok) passed++; else failed.push(`${part}: ${what}`);
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${part}: ${what}${ok && seen === '' ? '' : ` [${typeof seen === 'string' ? seen : JSON.stringify(seen)}]`}`);
}

async function visit(url, { w = 1280, h = 800, touch = false, context = null } = {}) {
  const ctx = context || await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, reducedMotion: 'no-preference' });
  await ctx.addInitScript(() => { try { localStorage.setItem('ic_age_gate', localStorage.getItem('ic_age_gate') || 'over18'); } catch { /* no storage */ } });
  await ctx.addInitScript(() => { const ask = window.requestAnimationFrame.bind(window); window.lastFrame = 0; window.requestAnimationFrame = (fn) => { window.lastFrame = performance.now(); return ask(fn); }; });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  page.posts = [];
  page.on('response', (r) => { if (r.request().method() === 'POST') page.posts.push([new URL(r.url()).pathname, r.status()]); });
  await page.goto(base + url);
  await page.waitForTimeout(2200);
  for (const name of ['Close', 'Got It', 'Got it']) {
    const b = page.getByRole('button', { name, exact: true });
    if (await b.count()) await b.first().click({ timeout: 600 }).catch(() => {});
  }
  page.look = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
  page.place = () => page.evaluate(() => {
    const n = (document.querySelector('.coords-pill')?.textContent || '').replace(/,/g, '').replace(/\u2212/g, '-').match(/X\s*([-+]?[\d.]+)\s*Y\s*([-+]?[\d.]+)\s*Z\s*([-+]?[\d.]+)/) || [];
    return { x: Number(n[1]), y: Number(n[2]), z: Number(n[3]), face: document.querySelector('.coords-face')?.textContent || '', body: document.body.className };
  });
  page.drag = async (from, to, { steps = 10, button = 'left', hold = null } = {}) => {
    await page.mouse.move(...from);
    await page.mouse.down({ button });
    await page.mouse.move(...to, { steps });
    if (hold) await hold();
    await page.mouse.up({ button });
  };
  // Until the page has nothing left to paint; without a graphics card the walls at the back take some seconds
  page.idle = () => page.waitForFunction(() => performance.now() - window.lastFrame > 500, null, { timeout: 25000, polling: 100 }).catch(() => {});
  // The color of the picture around a point, to see whether something changed there
  // A tab behind another one never gets its picture taken, so it comes to the front first
  page.patch = async (x, y, w, h) => { await page.bringToFront(); return (await page.screenshot({ clip: { x, y, width: w, height: h } })).toString('base64'); };
  page.done = async (keep = false) => { check(page.errors.length === 0, 'no errors in the page', page.errors.slice(0, 3).join(' / ')); if (keep) await page.close(); else await ctx.close(); };
  return page;
}
const near = (a, b, d) => Math.abs(a - b) <= d;
const same = (a, b) => near(a.x, b.x, 1) && near(a.y, b.y, 1) && near(a.z, b.z, 0.011);
const countPosts = (page, p) => page.posts.filter(([u, s]) => u.includes(p) && s < 300).length;
const spin = async (page, dx, dy, opts) => {
  const b = await page.locator('.volume-spinner').boundingBox();
  const c = [b.x + b.width / 2, b.y + b.height / 2];
  await page.drag(c, [c[0] + dx, c[1] + dy], { steps: 6, ...opts });
};

// What the parts about Fly need: the picture as numbers, how much of one is different, the switch, a still page, and the link of the view
const flying = (p) => ({
  grid: (page) => page.evaluate(() => { const c = document.getElementById('stage'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const out = []; for (let i = 0; i < d.length; i += 4 * 37) out.push(d[i] + d[i + 1] + d[i + 2]); return out; }),
  differs: (a, b) => (100 * a.filter((v, i) => Math.abs(v - b[i]) > 60).length) / a.length,
  mode: (page = p) => page.evaluate(() => document.querySelector('.volume-mode .active').textContent),
  quiet: async (page = p) => { await page.mouse.move(640, 5); await page.waitForTimeout(300); await page.idle(); },
  async share() {
    await p.evaluate(() => { navigator.clipboard.writeText = async (t) => { window.link = t; }; });
    await p.click('.coords-share');
    await p.waitForTimeout(150);
    const link = await p.evaluate(() => window.link);
    return { link, eye: (/[?&]e=([^&]+)/.exec(link) || ['', ''])[1].split('_').map(Number) };
  },
});

const parts = {
  async drawing() {
    const p = await visit('/?s=cube&f=0&x=30000&y=30000&z=1');
    const before = await p.patch(480, 280, 240, 180);
    await p.drag([500, 300], [700, 440]);
    await p.waitForTimeout(700);
    check(countPosts(p, '/strokes') === 1, 'a stroke is saved on the server');
    const drawn = await p.patch(480, 280, 240, 180);
    check(drawn !== before, 'and seen on the canvas');
    // How long from the press until the line is on the canvas
    await p.evaluate(() => { window.paints = []; let t0 = 0; addEventListener('pointermove', () => { t0 = performance.now(); requestAnimationFrame(() => { window.paints.push(performance.now() - t0); }); }, true); });
    await p.drag([300, 250], [900, 600], { steps: 60 });
    const lag = (await p.evaluate(() => window.paints)).sort((a, b) => a - b);
    check(lag[lag.length >> 1] <= 17, 'the line follows the pointer within one frame', `${lag[lag.length >> 1]?.toFixed(1)} ms median`);
    await p.keyboard.press('Control+z');
    await p.waitForTimeout(500);
    await p.keyboard.press('Control+z');
    await p.waitForTimeout(900);
    check(await p.patch(480, 280, 240, 180) === before, 'undo takes both away again');
    await p.look('drawing');
    const a = await p.place();
    await p.mouse.move(640, 400);
    for (let i = 0; i < 4; i++) { await p.mouse.wheel(0, -200); await p.waitForTimeout(50); }
    await p.waitForTimeout(700);
    const b = await p.place();
    check(b.z > a.z + 0.5 && near(b.x, a.x, 2) && near(b.y, a.y, 2), 'the wheel zooms into the spot under the pointer', `Z ${a.z} -> ${b.z}`);
    const slider = p.locator('.size-wrap input');
    const box = await slider.boundingBox();
    await p.mouse.move(box.x + 8, box.y + box.height / 2);
    await p.mouse.down();
    await p.mouse.move(box.x + 30, box.y + box.height / 2, { steps: 5 });
    await p.waitForTimeout(200);
    check(await p.locator('[class*=magnif], [class*=size-lens], [class*=loupe]').filter({ visible: true }).count() > 0, 'the magnifier shows the size of the brush');
    await p.look('magnifier');
    await p.mouse.up();
    await p.done();
  },

  async volume() {
    const p = await visit('/?s=cube&f=2&x=300&y=200&z=2');
    const start = await p.place();
    check(start.x === 300 && start.y === 200 && start.z === 2, 'a link opens its place', start);
    // Face: the spinner turns inside the volume and lands at the same X, Y and Z
    const faces = new Set([start.face]);
    let last = start.face;
    for (const [dx, dy] of [[-26, 0], [-26, 0], [0, 26], [-26, 0], [0, -26], [26, 0]]) {
      await spin(p, dx, dy);
      await p.waitForTimeout(150);
      const mid = await p.place();
      check(!mid.body.includes('in-space') && near(mid.z, 2, 0.011), 'the turn stays inside the volume');
      await p.waitForTimeout(1300);
      const now = await p.place();
      faces.add(now.face);
      check(now.face !== last, `a drag by ${dx}, ${dy} turns to another face`, `${last} -> ${now.face}`);
      last = now.face;
      check(same(now, start) && !now.body.includes('in-volume'), 'it lands at the same X, Y and Z', now);
    }
    check(faces.size >= 3, 'the faces really change', [...faces]);
    // Origin: out of this face and into the first one
    await p.keyboard.press('0');
    await p.waitForTimeout(400);
    await p.look('origin');
    await p.waitForTimeout(2200);
    const o = await p.place();
    check(near(o.x, 0, 1) && near(o.y, 0, 1) && near(o.z, 0, 0.011) && /Face 1$/.test(o.face), 'and ends at 0, 0, 0 of the first face', o);
    // Free: all faces at once, turned live, stays as it is let go
    await p.click('.volume-mode button:has-text("Free")');
    await p.waitForTimeout(2600);
    await p.look('free');
    check((await p.place()).body.includes('in-volume'), 'Free opens the volume');
    const still = await p.patch(300, 150, 600, 500);
    await spin(p, 30, 10, { hold: async () => { await p.waitForTimeout(80); check(await p.patch(300, 150, 600, 500) !== still, 'it turns live with the spinner'); } });
    await p.waitForTimeout(1600);
    await p.idle();
    const after = await p.patch(300, 150, 600, 500);
    await p.waitForTimeout(500);
    check(await p.patch(300, 150, 600, 500) === after && after !== still, 'and stays the way it was let go');
    check(same(await p.place(), o), 'turning does not change the place', await p.place());
    // 3D brush
    const posts = countPosts(p, '/strokes');
    await p.click('button:has-text("3D Brush")');
    await p.waitForTimeout(700);
    await p.mouse.move(560, 350);
    await p.mouse.down();
    await p.mouse.move(690, 420, { steps: 12 });
    await p.keyboard.down('Shift');
    await p.mouse.move(740, 330, { steps: 12 });
    await p.look('brush');
    await p.keyboard.up('Shift');
    await p.mouse.up();
    await p.waitForTimeout(900);
    check(countPosts(p, '/strokes') === posts + 1, 'the 3D brush draws inside the volume', p.posts.slice(-2));
    await p.keyboard.press('Control+z');
    await p.waitForTimeout(600);
    await p.keyboard.press('b');
    await p.waitForTimeout(300);
    await p.click('.volume-mode button:has-text("Face")');
    await p.waitForTimeout(1600);
    check(!(await p.place()).body.includes('in-'), 'Face goes back to a flat canvas');
    await p.done();
    // A 3D drawing far from the middle is there on every face
    const d = await visit('/?s=cube&f=0&x=31000&y=30500&z=2');
    await d.click('.volume-mode button:has-text("Free")');
    await d.waitForTimeout(1500);
    await d.click('button:has-text("3D Brush")');
    await d.waitForTimeout(700);
    await d.drag([600, 360], [690, 440]);
    await d.waitForTimeout(800);
    await d.keyboard.press('b');
    const seen = [];
    for (const face of [2, 5]) {
      const other = await visit(`/?s=cube&f=${face}&x=31000&y=30500&z=2`, { context: d.context() });
      await other.click('.volume-mode button:has-text("Free")');
      await other.waitForTimeout(1800);
      seen.push([other, await other.patch(500, 260, 280, 280)]);
    }
    await d.keyboard.press('Control+z');
    await d.waitForTimeout(1200);
    let gone = 0;
    for (const [other, was] of seen) { if (await other.patch(500, 260, 280, 280) !== was) gone++; await other.close(); }
    check(gone === 2, 'a 3D drawing is seen from the other faces too', `${gone} of 2`);
    await d.done();
  },

  // Nothing moves once a turn has landed, the 3D brush knows no walls, and a link shows the open volume again
  async view3d() {
    const p = await visit('/?s=cube&f=0&x=700&y=300&z=0');
    // How much of the canvas (in %) is not as in the picture kept in window[name]
    const differs = (page, name) => page.evaluate((n) => {
      const was = window[n], now = document.getElementById('stage');
      const [a, b] = [was, now].map((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data);
      let count = 0;
      for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 90) count++;
      return (400 * count) / a.length;
    }, name);
    await p.evaluate(() => {
      window.keep = (name, c) => { const k = window[name] = Object.assign(document.createElement('canvas'), { width: c.width, height: c.height }); k.getContext('2d').drawImage(c, 0, 0); };
      new MutationObserver((list) => { for (const { addedNodes } of list) for (const n of addedNodes) if (n.className === 'space-melt') window.keep('landing', n); }).observe(document.body, { childList: true, subtree: true });
    });
    await p.focus('.volume-spinner');
    for (const key of ['ArrowRight', 'ArrowUp']) {
      await p.evaluate(() => { window.landing = null; });
      await p.keyboard.press(key);
      await p.waitForFunction(() => window.landing, null, { timeout: 8000 });
      const seen = [];
      for (const ms of [0, 250, 900]) { await p.waitForTimeout(ms); seen.push(await differs(p, 'landing')); }
      check(Math.max(...seen) < 0.4, 'the last picture of a turn is the flat canvas', seen.map((v) => `${v.toFixed(2)} %`).join(', '));
    }
    await p.click('.volume-mode button:has-text("Free")');
    await p.waitForTimeout(2200);
    await p.look('free-planes');
    const colors = await p.evaluate(() => { const c = document.getElementById('stage'); const d = c.getContext('2d').getImageData(0, c.height * 0.3, c.width * 0.12, c.height * 0.4).data; const seen = new Set(); for (let i = 0; i < d.length; i += 16) seen.add((d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | d[i + 2] >> 4); return seen.size; });
    check(colors > 12, 'the planes go on past the edges of the volume', `${colors} colors`);
    await p.click('button:has-text("3D Brush")');
    await p.waitForTimeout(700);
    await p.evaluate(() => window.keep('before', document.getElementById('stage')));
    const posts = countPosts(p, '/strokes');
    await p.drag([30, 420], [1120, 480]);
    await p.waitForTimeout(700);
    check(countPosts(p, '/strokes') === posts + 1, 'a line through the volume and out of it is one drawing', p.posts.slice(-2));
    const parts = await p.evaluate(() => [60, 300, 640, 1000].map((x) => { const c = document.getElementById('stage'); const k = c.width / innerWidth; const read = (from) => from.getContext('2d').getImageData(x * k, 400 * k, 8, 100 * k).data; const a = read(window.before), b = read(c); let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) n++; return n; }));
    check(parts.every((n) => n > 4), 'and it is not cut at the walls', parts);
    await p.keyboard.press('b');
    await spin(p, 20, 9);
    await p.waitForTimeout(1500);
    await p.evaluate(() => { navigator.clipboard.writeText = async (t) => { window.link = t; }; });
    await p.click('.coords-share');
    const link = await p.evaluate(() => window.link);
    check(/[?&]r=/.test(link), 'Share copies the turned volume', link);
    await p.mouse.move(640, 5);
    await p.waitForTimeout(600);
    await p.idle();
    await p.look('link-from');
    const grid = (page) => page.evaluate(() => { const c = document.getElementById('stage'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const out = []; for (let i = 0; i < d.length; i += 4 * 37) out.push(d[i] + d[i + 1] + d[i + 2]); return out; });
    const picture = await grid(p);
    const other = await visit(link.replace(/^https?:\/\/[^/]+/, ''));
    await other.waitForTimeout(1500);
    await other.idle();
    await other.look('link-to');
    check((await other.place()).body.includes('in-volume'), 'the link opens the volume');
    const again = await grid(other);
    const off = (100 * again.filter((v, i) => Math.abs(v - picture[i]) > 60).length) / again.length;
    check(off < 1, 'and shows the same picture', `${off.toFixed(2)} % differs`);
    await other.done();
    await p.click('button:has-text("3D Brush")');
    await p.waitForTimeout(300);
    await p.keyboard.press('Control+z');
    await p.waitForTimeout(500);
    await p.done();
  },

  // Fly: the eye goes anywhere, a link keeps its place, and it lands on the nearest face
  async fly() {
    const p = await visit('/?s=cube&f=0&x=0&y=0&z=0&r=0.1494_0.2391_0.0374_0.9587');
    const { grid, differs, mode, quiet, share } = flying(p);
    await quiet();
    const free = await grid(p);
    await p.click('.volume-mode button:has-text("Fly")');
    await quiet();
    check(await mode() === 'Fly' && (await p.place()).body.includes('in-volume'), 'the switch goes to Fly');
    const start = await grid(p);
    check(differs(free, start) < 1, 'and nothing moves', `${differs(free, start).toFixed(2)} % differs`);
    await p.keyboard.down('w');
    await p.waitForTimeout(1500);
    await p.keyboard.up('w');
    await p.waitForTimeout(1200);
    const inside = await share();
    check(Math.hypot(...inside.eye) < 0.6, 'W flies into the volume', inside.eye);
    const still = await grid(p);
    await p.waitForTimeout(400);
    check(differs(still, await grid(p)) < 0.1, 'and it stops when the key is let go');
    await p.drag([640, 400], [900, 360]);
    await quiet();
    const turned = await share();
    check(turned.link !== inside.link && turned.eye.every((v, i) => Math.abs(v - inside.eye[i]) < 0.002), 'a drag looks around from the same place');
    await quiet();
    await p.look('fly-inside');
    const picture = await grid(p);
    const other = await visit(turned.link.replace(/^https?:\/\/[^/]+/, ''));
    await other.waitForTimeout(1800);
    await quiet(other);
    await other.look('fly-link');
    const off = differs(picture, await grid(other));
    check(await mode(other) === 'Fly' && off < 2, 'a link shows the same from the same place', `${off.toFixed(2)} % differs`);
    await other.done();
    await p.done();
  },

  // Fly: the brush, the wheel, 0 and F
  async flyland() {
    const p = await visit('/?s=cube&f=0&x=0&y=0&z=0');
    const { grid, differs, mode, share } = flying(p);
    await p.click('.volume-mode button:has-text("Fly")');
    await p.waitForTimeout(1500);
    await p.keyboard.down('w');
    await p.waitForTimeout(1200);
    await p.keyboard.up('w');
    await p.waitForTimeout(700);
    const inside = await share();
    await p.click('button:has-text("3D Brush")');
    await p.waitForTimeout(500);
    await p.idle();
    const posts = countPosts(p, '/strokes');
    const before = await grid(p);
    await p.drag([420, 330], [860, 470]);
    await p.waitForTimeout(700);
    check(countPosts(p, '/strokes') === posts + 1 && differs(before, await grid(p)) > 0.02, 'the 3D brush paints in front of the eye', p.posts.slice(-1));
    await p.look('fly-brush');
    await p.keyboard.press('Control+z');
    await p.waitForTimeout(400);
    await p.keyboard.press('b');
    await p.mouse.move(640, 400);
    for (let i = 0; i < 6; i++) { await p.mouse.wheel(0, 200); await p.waitForTimeout(80); }
    await p.waitForTimeout(700);
    check(Math.hypot(...(await share()).eye) > Math.hypot(...inside.eye) + 0.3, 'the wheel flies back');
    await p.keyboard.press('0');
    await p.waitForTimeout(1300);
    const home = (await share()).eye;
    check(await mode() === 'Fly' && Math.abs(Math.hypot(...home) - 1) < 0.01, '0 goes back in front of the volume', home);
    await p.keyboard.down('Shift');
    await p.keyboard.down('w');
    await p.waitForTimeout(1300);
    await p.keyboard.up('w');
    await p.keyboard.up('Shift');
    await p.waitForTimeout(800);
    check((await p.place()).face !== 'Face 1' && Math.hypot(...(await share()).eye) > 0.6, 'out on the other side another face is nearest', (await p.place()).face);
    const near = (await p.place()).face;
    await p.evaluate(() => {
      window.landing = null;
      new MutationObserver((list) => { for (const { addedNodes } of list) for (const n of addedNodes) if (n.className === 'space-melt') { const k = window.landing = Object.assign(document.createElement('canvas'), { width: n.width, height: n.height }); k.getContext('2d').drawImage(n, 0, 0); } }).observe(document.body, { childList: true, subtree: true });
    });
    await p.keyboard.press('f');
    await p.waitForFunction(() => window.landing, null, { timeout: 8000 });
    await p.waitForTimeout(900);
    const jump = await p.evaluate(() => { const [a, b] = [window.landing, document.getElementById('stage')].map((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data); let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 90) n++; return (400 * n) / a.length; });
    check(await mode() === 'Face' && (await p.place()).face === near && jump < 0.4, 'F lands on it without a jump', `${near}, ${jump.toFixed(2)} %`);
    await p.done();
  },

  // 3D drawings on the flat faces, near the middle and far away
  async faces3d() {
    for (const [x, y, z] of [[2000, -1500, 1], [40000, 7000, 1]]) {
      const p = await visit(`/?s=cube&f=0&x=${x}&y=${y}&z=${z}`);
      const empty = await p.patch(500, 260, 280, 220);
      await p.click('.volume-mode button:has-text("Free")');
      await p.waitForTimeout(1800);
      await p.click('button:has-text("3D Brush")');
      await p.waitForTimeout(700);
      await p.mouse.move(600, 380);
      await p.mouse.down();
      await p.mouse.move(680, 420, { steps: 10 });
      await p.keyboard.down('Shift');
      await p.mouse.move(700, 370, { steps: 10 });
      await p.keyboard.up('Shift');
      await p.mouse.up();
      await p.waitForTimeout(700);
      check(countPosts(p, '/strokes') === 1, `a 3D drawing is saved at X ${x}`);
      await p.keyboard.press('Escape');
      await p.waitForTimeout(400);
      await p.click('.volume-mode button:has-text("Face")');
      await p.waitForTimeout(1600);
      const front = await p.patch(500, 260, 280, 220);
      check(front !== empty, 'and seen on the flat face', (await p.place()).face);
      await p.look(`3d-face-${x}`);
      for (const [dx, dy] of [[-26, 0], [-26, 0], [0, 26]]) {
        await spin(p, dx, dy);
        await p.waitForTimeout(1600);
        const at = await p.place();
        const inked = await p.evaluate(() => { const c = document.getElementById('stage'); const d = c.getContext('2d').getImageData(c.width / 2 - 140, c.height / 2 - 140, 280, 280).data; let n = 0; const [r, g, b] = d; for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) > 60) n++; return n; });
        check(inked > 40, 'another face shows it at the same X, Y', `${at.face}, ${inked} px`);
      }
      await p.done();
    }
  },

  async spaces() {
    const join = async (p, name) => p.evaluate(async (n) => (await fetch('/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: n, displayName: n, password: 'long enough', signArt: false }) })).status, name);
    const inside = (p) => p.evaluate(() => document.body.classList.contains('inside-space'));
    const menu = async (p) => { await p.click('.account-corner-btn'); await p.click('button.account-link:has-text("My Spaces")'); };
    const tag = Date.now().toString(36);
    const p = await visit('/?x=0&y=0&z=1');
    await menu(p);
    await p.waitForURL(/login\?next=/);
    check(true, 'a space leads visitors to the sign-in page');
    check(await join(p, `ann-${tag}`) === 201, 'an account is made');
    await p.goto(`${base}/?x=0&y=0&z=1&my-space=1`);
    await p.waitForSelector('.space-panel input[value="Place My Space"]', { timeout: 15000 });
    check(!p.url().includes('my-space='), 'after signing in it goes on by itself');
    await p.look('space-1-panel');
    await p.click('input[value="Place My Space"]');
    await p.waitForSelector('.place-dock[data-kind="free"]', { timeout: 20000 });
    await p.waitForTimeout(700);
    const first = await p.place();
    check(Math.hypot(first.x, first.y) > 1440, 'the nearest free place is outside of the middle', first);
    await p.look('space-2-place');
    await p.click('input[value="Next Free Spot"]');
    await p.waitForTimeout(2500);
    await p.waitForSelector('.place-dock[data-kind="free"]', { timeout: 15000 });
    const second = await p.place();
    check(!near(first.x, second.x, 20) || !near(first.y, second.y, 20), 'Next Free Spot goes to another one', second);
    await p.click('input[value="Place Here"]');
    await p.waitForTimeout(900);
    check(countPosts(p, '/spaces') === 1 && await p.locator('.place-dock').count() === 0, 'the space is placed');
    const spot = await p.place();
    await p.look('space-3-placed');

    // In by a tap, and everything lies where it was seen from outside
    await p.mouse.click(640, 400);
    await p.waitForFunction(() => document.body.classList.contains('inside-space'), null, { timeout: 8000 });
    await p.waitForTimeout(700);
    const at = await p.place();
    check(near(at.x, 0, 5) && near(at.y, 0, 5), 'a tap leads inside', at);
    await p.drag([560, 320], [720, 480]);
    await p.waitForTimeout(900);
    check(countPosts(p, '/strokes') === 1 && /Room/.test(await p.textContent('.ink-meter')), 'the owner draws there without ink');
    await p.look('space-4-inside');
    await p.click('.space-name.own');
    await p.waitForSelector('.space-kinds');
    await p.click('.space-panel input[value="Gradient"]');
    await p.waitForTimeout(1100);
    await p.look('space-5-settings');
    await p.click('.space-panel input[aria-label="Close"]');
    await p.click('.space-out');
    await p.waitForFunction(() => !document.body.classList.contains('inside-space'), null, { timeout: 8000 });
    await p.waitForTimeout(1500);
    await p.look('space-6-outside');
    const out = await p.place();
    check(near(out.x, spot.x, 2) && near(out.y, spot.y, 2), 'the way back leads to where it lies', out);

    // Somebody else sees the picture, cannot draw across or inside, and zooms in and out without a jump
    const bob = await visit(`/?x=${spot.x}&y=${spot.y}&z=${spot.z}`);
    const ink = (q) => q.evaluate(() => { const c = document.getElementById('stage'); const k = c.width / innerWidth; const d = c.getContext('2d').getImageData(520 * k, 280 * k, 240 * k, 240 * k).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 200) n++; return n; });
    await bob.waitForTimeout(600);
    await bob.look('space-7-others');
    check(await ink(bob) > 100, 'others see the drawing in it from outside', await ink(bob));
    await bob.drag([400, 200], [640, 400]);
    await bob.waitForTimeout(500);
    check(countPosts(bob, '/strokes') === 0 && /is here/.test(await bob.textContent('body')), 'nobody draws across it');
    await bob.mouse.move(640, 400);
    for (let i = 0; i < 40 && !await inside(bob); i++) { await bob.mouse.wheel(0, -60); await bob.waitForTimeout(50); if (i % 8 === 7) await bob.look(`space-8-zoom-${i}`); }
    await bob.waitForTimeout(900);
    check(await inside(bob), 'zooming in leads inside', await bob.place());
    await bob.look('space-9-bob-inside');
    await bob.drag([600, 330], [660, 380]);
    await bob.waitForTimeout(500);
    check(countPosts(bob, '/strokes') === 0 && /Only invited people/.test(await bob.textContent('.space-crumb')), 'others only look around in there');
    const link = await bob.evaluate(() => new Promise((done) => { navigator.clipboard.writeText = async (t) => { done(t); }; document.querySelector('.coords-share').click(); }));
    check(/[?&]space=\d+/.test(link), 'a link leads into the space', link.split('?')[1]);

    // Invited: draws, and the owner erases it
    check(await join(bob, `bob-${tag}`) === 201, 'a second account');
    await menu(p);
    await p.waitForSelector('.space-panel .account-inp');
    await p.fill('.space-panel .account-inp', `bob-${tag}`);
    await p.click('.space-panel input[value="Invite"]');
    await p.waitForSelector('.space-person');
    await p.click('.space-panel input[value="Go There"]');
    await p.waitForFunction(() => document.body.classList.contains('inside-space'), null, { timeout: 8000 });
    await bob.goto(link);
    await bob.waitForTimeout(2500);
    check(await inside(bob), 'the link works');
    await bob.drag([600, 250], [700, 260]);
    await bob.waitForTimeout(900);
    check(countPosts(bob, '/strokes') === 1, 'an invited account draws there');
    await p.waitForTimeout(500);
    await p.click('.volume-mode button:has-text("Free")');
    await p.waitForTimeout(2000);
    await p.look('space-10-volume-inside');
    await p.click('.volume-mode button:has-text("Face")');
    await p.waitForTimeout(1500);

    // The volume outside shows it on its wall
    await p.keyboard.press('o');
    await p.waitForFunction(() => !document.body.classList.contains('inside-space'), null, { timeout: 8000 });
    await p.waitForTimeout(1200);
    await p.click('.volume-mode button:has-text("Free")');
    await p.waitForTimeout(1500);
    await spin(p, 30, 10);
    await p.waitForTimeout(1500);
    await p.look('space-11-volume-outside');
    await p.click('.volume-mode button:has-text("Face")');
    await p.waitForTimeout(1500);

    // Moving, giving back, and undoing that
    await menu(p);
    await p.click('.space-panel input[value="Move It"]');
    await p.waitForSelector('.place-dock');
    await p.drag([300, 200], [520, 240]);
    await p.waitForTimeout(900);
    if (await p.locator('.place-dock[data-kind="free"]').count() === 0) await p.click('input[value="Next Free Spot"]');
    await p.waitForSelector('.place-dock[data-kind="free"]', { timeout: 15000 });
    await p.waitForTimeout(700);
    await p.click('input[value="Move Here"]');
    await p.waitForTimeout(900);
    check(countPosts(p, '/place') === 1, 'the space is moved');
    await menu(p);
    await p.click('.space-panel input[value="Give Back This Space"]');
    const left = () => p.evaluate(async () => (await (await fetch(`/api/canvases/${(await (await fetch('/api/state')).json()).canvas.id}/spaces`)).json()).spaces.length);
    const all = await left();
    await p.click('.space-panel .space-give');
    await p.waitForSelector('.space-gone');
    await bob.waitForTimeout(1500);
    check(!await inside(bob), 'people inside are led out when it is given back');
    check(await left() === all - 1, 'giving it back takes two taps');
    await p.look('space-12-gone');
    await p.click('.space-gone input[value="Undo"]');
    await p.waitForSelector('.space-give');
    check(await left() === all, 'and can be undone');
    await bob.done();
    await p.done();
  },

  // A space that is open to everybody, on a phone, with a space inside it, and the moderator who looks after both
  async guests() {
    const ask = (p, method, url, body) => p.evaluate(async ([m, u, b]) => { const r = await fetch(u, { method: m, headers: { 'Content-Type': 'application/json' }, ...(m === 'GET' ? {} : { body: JSON.stringify(b || {}) }) }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; }, [method, url, body]);
    const inside = (p) => p.evaluate(() => document.body.classList.contains('inside-space'));
    const tag = Date.now().toString(36);
    const join = (p, name) => ask(p, 'POST', '/api/auth/register', { username: `${name}-${tag}`, displayName: name, password: 'long enough', signArt: false });
    const ann = await visit('/');
    await join(ann, 'Ann');
    const main = (await ask(ann, 'GET', '/api/state')).canvas.id;
    const before = (await ask(ann, 'GET', `/api/canvases/${main}/spaces`)).spaces.length; // the copy may hold some already
    const settle = async (p, root, near) => {
      const spot = { solid: 'flat', on: 'flat', face: 0, ...near };
      const free = (await ask(p, 'GET', `/api/canvases/${root}/spaces/free?${new URLSearchParams(spot)}`)).place;
      return ask(p, 'POST', `/api/canvases/${root}/spaces`, { ...spot, ...free });
    };
    const outer = (await settle(ann, main, { x: 0, y: 0, z: 1 })).space;
    check(outer?.home > 0, 'a space is placed', outer);
    check((await ask(ann, 'PATCH', `/api/spaces/${outer.id}`, { isPublic: true, bg: { type: 'radial', colors: ['#fef3c7', '#93c5fd'] } })).status === 200, 'and opened to everybody');

    // A guest without an account, on a phone
    const guest = await visit(`/?space=${outer.home}`, { w: 390, h: 780, touch: true });
    await guest.look('guests-1-phone-inside');
    check(await inside(guest) && /Anyone can draw here/.test(await guest.textContent('.space-crumb')), 'the link leads a guest inside');
    const fits = await guest.evaluate(() => [...document.querySelectorAll('.space-crumb, .space-crumb > *, .coords-pill')].every((n) => { const b = n.getBoundingClientRect(); return b.width === 0 || (b.left >= 0 && b.right <= innerWidth); }));
    check(fits, 'the way back fits on a phone');
    await guest.drag([120, 380], [260, 470]);
    await guest.waitForTimeout(900);
    check(countPosts(guest, '/strokes') === 1 && !/Room/.test(await guest.textContent('.ink-meter')), 'a guest draws there, with ink', guest.posts);
    await guest.look('guests-2-phone-drawn');

    // Somebody places a space inside it
    const cleo = await visit('/', { w: 390, h: 780, touch: true });
    await join(cleo, 'Cleo');
    await cleo.goto(`${base}/?space=${outer.home}&my-space=1`);
    await cleo.waitForSelector('.space-panel input[value="Place My Space"]', { timeout: 15000 });
    await cleo.look('guests-3-phone-panel');
    await cleo.click('input[value="Place My Space"]');
    await cleo.waitForSelector('.place-dock[data-kind="free"]', { timeout: 20000 });
    await cleo.waitForTimeout(700);
    await cleo.look('guests-4-phone-place');
    await cleo.click('input[value="Place Here"]');
    await cleo.waitForTimeout(900);
    const inner = (await ask(cleo, 'GET', `/api/canvases/${outer.home}/spaces`)).spaces?.[0];
    check(inner && inner.home !== outer.home, 'a space lies inside a space', inner);
    await cleo.look('guests-5-phone-placed');
    await cleo.touchscreen.tap(195, 390);
    await cleo.waitForFunction((n) => document.querySelector('.space-out')?.textContent.includes(n), 'Ann', { timeout: 8000 });
    await cleo.waitForTimeout(700);
    await cleo.drag([120, 380], [260, 470]);
    await cleo.waitForTimeout(900);
    check(countPosts(cleo, '/strokes') === 1, 'its owner draws in it');
    await cleo.look('guests-6-phone-nested');
    await cleo.click('.space-out');
    await cleo.waitForTimeout(1800);
    check(await inside(cleo) && /Canvas/.test(await cleo.textContent('.space-out')), 'one step out leads to the space around it');
    await cleo.click('.space-out');
    await cleo.waitForTimeout(1800);
    check(!await inside(cleo), 'and another one to the canvas', await cleo.place());
    await cleo.look('guests-7-phone-canvas');

    // The moderator finds both, looks inside, and deletes the outer one
    const m = await visit('/', { context: await browser.newContext({ viewport: { width: 1280, height: 700 } }) });
    await ask(m, 'POST', '/master/login', { password });
    await m.goto(`${base}/master/canvas/${main}`);
    await m.waitForTimeout(2500);
    await m.click('#mod-spaces-btn');
    await m.waitForSelector('.space-row');
    check(await m.locator('.space-row').count() === before + 2, 'the moderator sees both spaces', await m.locator('.space-row').count());
    await m.look('guests-8-moderator');
    await m.locator('.space-row:has-text("Ann") button:has-text("Go Inside")').first().click();
    await m.waitForTimeout(2500);
    await m.look('guests-9-moderator-inside');
    await guest.drag([120, 560], [260, 580]);
    await guest.waitForTimeout(600);
    const row = m.locator('.space-row').filter({ has: m.locator('strong', { hasText: 'Ann' }) });
    await row.locator('button:has-text("Delete")').click();
    await row.locator('button:has-text("Sure?")').click();
    await guest.waitForTimeout(2000);
    check(!await inside(guest), 'a deleted space leads people out');
    const mine = await ask(cleo, 'GET', `/api/canvases/${main}/my-spaces`);
    check(mine.spaces.length === 1 && mine.spaces[0].outer === null, 'the space that lay in it goes back to its owner', mine.spaces);
    check((await ask(ann, 'POST', `/api/spaces/${outer.id}/restore`)).status >= 400, 'its owner cannot bring it back');

    // Who runs the site may have many: a list, one tap to remove, and Undo for each
    await m.goto(`${base}/?my-space=1`);
    check(await m.waitForSelector('.space-panel .space-shapes', { timeout: 15000 }).then(() => true, () => false), 'My Spaces opens before there is a first one');
    const had = (await ask(m, 'GET', `/api/canvases/${main}/my-spaces`)).spaces.length;
    for (const x of [0, 9000]) await settle(m, main, { x, y: 0, z: 1 });
    await m.goto(`${base}/?my-space=1`);
    const count = (n) => m.waitForFunction((k) => document.querySelectorAll('.space-mine').length === k, had + n, { timeout: 15000 });
    await count(2);
    await m.click('.space-shapes input[value="Cube"]');
    await m.waitForSelector('.place-dock[data-kind="free"]', { timeout: 20000 });
    await m.waitForTimeout(700);
    await m.click('input[value="Place Here"]');
    await m.waitForTimeout(900);
    await m.goto(`${base}/?my-space=1`);
    await count(3);
    await m.look('guests-10-many');
    await m.click('.space-mine input[value="Open"]');
    await m.waitForSelector('.space-look');
    await m.look('guests-11-one-of-many');
    await m.click('input[value="‹ All My Spaces"]');
    await count(3);
    for (const left of [2, 1, 0]) { await m.click('.space-mine input[value="Remove"]'); await count(left); }
    await m.look('guests-12-all-removed');
    for (const left of [1, 2]) { await m.click('.space-gone input[value="Undo"]'); await count(left); }
    check(await m.locator('.space-gone').count() === 1, 'many spaces are placed, removed and brought back from a list');
    // Signed out somewhere else: the panel leads to the sign-in page
    await m.context().clearCookies();
    await m.click('.space-x');
    await m.click('.account-corner-btn');
    await m.click('.account-pop >> text=My Spaces');
    await m.click('.space-panel input[value="Sign In"]');
    await m.waitForURL(/\/login\?next=/);
    check(true, 'whose sign-in has ended is led to the sign-in page');
    for (const p of [ann, guest, cleo, m]) await p.done();
  },

  // Ink opens the next shape: the message, the panel, placing it, and how it looks from outside, in the volume and inside
  async unlocks() {
    const p = await visit('/?x=5000&y=5000&z=3', { w: 390, h: 780, touch: true });
    const name = `dora-${Date.now().toString(36)}`;
    const main = await p.evaluate(async (username) => {
      await fetch('/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, displayName: 'Dora', password: 'long enough', signArt: false }) });
      return (await (await fetch('/api/state')).json()).canvas.id;
    }, name);
    await p.goto(`${base}/?my-space=1&x=5000&y=5000&z=3`);
    await p.waitForSelector('.space-next', { timeout: 15000 });
    check(/Tetrahedron/.test(await p.textContent('.space-next')) && /0 of 4 million/.test(await p.textContent('.space-next')), 'the panel tells how far it is to the next shape', await p.textContent('.space-next'));
    await p.look('unlocks-1-next');
    await p.click('.space-x');
    const db = new DatabaseSync(path.join(dir, 'canvas.db')); // as if she had been drawing for weeks
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('INSERT INTO ink_by_person VALUES (?, (SELECT id FROM users WHERE username = ?), 3999900)').run(main, name);
    db.close();
    await p.drag([120, 300], [260, 420]);
    await p.waitForSelector('text=You unlocked the Tetrahedron!', { timeout: 5000 });
    check(true, 'the mark that is enough opens it');
    await p.look('unlocks-2-toast');
    await p.goto(`${base}/?my-space=1`);
    await p.waitForSelector('.space-shapes input[value="Tetrahedron"]', { timeout: 15000 });
    await p.look('unlocks-3-panel');
    await p.click('.space-shapes input[value="Tetrahedron"]');
    await p.waitForSelector('.place-dock[data-kind="free"]', { timeout: 20000 });
    await p.waitForTimeout(700);
    await p.look('unlocks-4-place');
    await p.click('input[value="Place Here"]');
    await p.waitForTimeout(1200);
    await p.look('unlocks-5-outside');
    await p.touchscreen.tap(195, 390);
    await p.waitForFunction(() => document.body.classList.contains('inside-space'), null, { timeout: 8000 });
    await p.waitForTimeout(900);
    await p.drag([150, 330], [250, 430]);
    await p.waitForTimeout(900);
    check(countPosts(p, '/strokes') === 2 && /tetrahedron/i.test(await p.textContent('.coords-pill')), 'one goes in and draws on its front', p.posts);
    await p.look('unlocks-6-inside');
    await p.click('.space-out');
    await p.waitForTimeout(2500);
    await p.look('unlocks-7-drawn');
    await p.getByText('Free', { exact: true }).click();
    await p.waitForTimeout(2500);
    await p.look('unlocks-8-volume');
    await p.done();
  },

  async leaving() {
    const p = await visit('/?s=octahedron&f=1&x=0&y=0&z=-11.5');
    await p.mouse.move(600, 400);
    const scroll = async (n) => { for (let i = 0; i < n; i++) { await p.mouse.wheel(0, 240); await p.waitForTimeout(60); } };
    const warned = () => p.evaluate(() => document.querySelector('.leave-hint')?.classList.contains('open') || false);
    await scroll(14);
    await p.waitForTimeout(200);
    const a = await p.place();
    check(await warned() && !a.body.includes('in-space'), 'one long scroll only warns', a);
    await p.look('warning');
    await p.drag([600, 400], [760, 300], { button: 'right' });
    await p.waitForTimeout(300);
    const b = await p.place();
    check(!b.body.includes('in-space') && (b.x !== a.x || b.y !== a.y), 'moving around in the outermost layer stays there', b);
    await p.waitForTimeout(500);
    await scroll(3);
    await p.waitForTimeout(1800);
    check((await p.place()).body.includes('in-space'), 'the second try leaves the canvas');
    await p.look('overview');
    await p.click('.space-shape:has-text("Icosahedron")');
    await p.waitForTimeout(2200);
    const c = await p.place();
    check(!c.body.includes('in-') && c.z < 0, 'a shape opens at the middle of its outermost layer', c);
    await p.done();
  },

  async reports() {
    // Somebody without an account
    const spot = '/?s=cube&f=0&x=50000&y=50000&z=1';
    const p = await visit(spot);
    await p.drag([560, 330], [720, 450]);
    await p.waitForTimeout(700);
    const visitor = await visit(spot);
    const report = async (reason) => {
      await visitor.click('.account-corner-btn');
      await visitor.click('text=Report a Drawing');
      await visitor.waitForTimeout(500);
      const posts = countPosts(visitor, '/strokes');
      await visitor.drag([300, 300], [300, 305]);
      await visitor.drag([200, 600], [240, 600]);
      check(countPosts(visitor, '/strokes') === posts, 'nothing is drawn while reporting');
      await visitor.evaluate(() => 0);
      const at = await visitor.place();
      await visitor.mouse.click(640 + (50000 - at.x) * 2, 400 + (50000 - at.y) * 2 - 10);
      await visitor.waitForTimeout(900);
      await visitor.check(`[value=${reason}]`);
      await visitor.look('report');
      await visitor.click('.report-btn.primary');
      await visitor.waitForTimeout(700);
    };
    await report('other');
    check(visitor.posts.some(([u, s]) => u === '/api/reports' && s === 201), 'a visitor without an account can report a drawing', visitor.posts);
    // The moderator
    const context = await browser.newContext({ viewport: { width: 1280, height: 700 } });
    const m = await visit('/', { context });
    const signedIn = await m.evaluate((password) => fetch('/master/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) }).then((r) => r.status), password);
    check(signedIn === 200, 'the owner signs in');
    const canvasId = await m.evaluate(() => fetch('/api/state').then((r) => r.json()).then((d) => d.canvas.id));
    await m.goto(`${base}/master/canvas/${canvasId}`);
    await m.waitForTimeout(2500);
    await m.click('#mod-flagged-btn');
    await m.waitForTimeout(900);
    await m.click('.flagged-tabs button:has-text("Reports")');
    await m.waitForTimeout(300);
    const cards = await m.locator('.flagged-card').count();
    check(cards >= 1, 'the report arrives in the Reports tab', `${cards}`);
    await m.locator('.flagged-card a.admin-btn').last().click();
    await m.waitForTimeout(1800);
    await m.look('inspect');
    const bar = m.locator('.inspect-bar');
    check(await bar.isVisible() && await bar.locator('button:has-text("Hide in Safe Mode")').count() === 1 && await bar.locator('button:has-text("Dismiss Report")').count() === 1, 'inspecting shows a bar with the answers');
    const spotOf = () => visitor.patch(470, 250, 300, 230);
    const seen = await spotOf();
    await bar.locator('button:has-text("Hide in Safe Mode")').click();
    await m.waitForTimeout(900);
    check(/Hidden/.test(await bar.innerText()), 'Hide works from the bar', (await bar.innerText()).replace(/\n+/g, ' / '));
    await visitor.waitForTimeout(600);
    check(await spotOf() !== seen, 'the drawing disappears for visitors in Safe Mode at once');
    await bar.locator('button:has-text("Mark Safe")').click();
    await m.waitForTimeout(700);
    check(/Marked safe/.test(await bar.innerText()) && await spotOf() === seen, 'and Mark Safe brings it back');
    await bar.locator('button[aria-label=Close]').click();
    check(!await bar.isVisible(), 'the X closes the bar');
    // The list keeps its place
    const tabs = m.locator('.flagged-tabs button');
    for (let i = 0; i < await tabs.count(); i++) { await tabs.nth(i).click(); await m.waitForTimeout(300); if (await m.locator('.flagged-card button:has-text("Mark Safe")').count() > 8) break; }
    const list = await m.locator('.flagged-card').count();
    if (list > 8) {
      const top = () => m.evaluate(() => { let n = document.querySelector('.flagged-card').parentElement; while (n && n.scrollHeight <= n.clientHeight + 1) n = n.parentElement; return n ? n.scrollTop : 0; });
      await m.locator('.flagged-card').nth(6).scrollIntoViewIfNeeded();
      await m.waitForTimeout(200);
      const t0 = await top();
      await m.locator('.flagged-card').nth(6).locator('button:has-text("Mark Safe")').click();
      await m.waitForTimeout(1200);
      const t1 = await top();
      check(t0 > 100 && near(t0, t1, 4), 'Mark Safe does not scroll the list to the top', `${t0} -> ${t1}`);
      check(await m.locator('.flagged-card').count() === list - 1, 'only the answered card goes away');
    } else check(true, `list too short to test scrolling (${list})`);
    await p.done();
    await visitor.done();
    await m.done();
  },

  // On a phone: a small figure in the corner of a large one, by the same hand
  async pick() {
    const p = await visit('/?s=cube&f=0&x=61000&y=61000&z=1', { w: 390, h: 800, touch: true });
    for (const [from, to] of [[[60, 250], [200, 390]], [[170, 250], [200, 280]], [[200, 250], [170, 280]]]) { await p.drag(from, to); await p.waitForTimeout(400); }
    await p.waitForTimeout(600);
    await p.click('.account-corner-btn');
    await p.click('text=Report a Drawing');
    await p.waitForTimeout(500);
    const frame = async () => { await p.waitForTimeout(900); return p.locator('.report-frame').boundingBox(); };
    await p.touchscreen.tap(185, 265);
    const part = await frame();
    await p.look('pick-part');
    check(part.width < 90 && part.height < 90, 'a tap frames only the small figure', part);
    const offered = await p.locator('.report-reason:visible').allInnerTexts();
    check(offered.slice(0, 3).join() === 'One Line,This Drawing,All Around It', 'and offers less and more', offered);
    await p.locator('.report-reason:has-text("All Around It")').click();
    const all = await frame();
    await p.look('pick-all');
    check(all.width > 140 && all.height > 140, 'All Around It frames both', all);
    const dock = await p.locator('.report-dock').boundingBox();
    check(all.y + all.height <= dock.y && dock.y + dock.height <= 800 && !await p.locator('.nav-bar').isVisible(), 'nothing covers the frame', [all, dock]);
    await p.locator('.report-reason:has-text("This Drawing")').click();
    await p.locator('.report-reason:has-text("Something Else")').click();
    const [sent] = await Promise.all([p.waitForRequest((r) => r.url().endsWith('/api/reports')), p.click('.report-btn.primary')]);
    await p.waitForTimeout(500);
    check(sent.postDataJSON().size === 'part' && p.posts.some(([u, c]) => u === '/api/reports' && c === 201), 'the report is about what was framed', sent.postData());
    await p.done();
  },

  // A moderator with the canvas open on a phone hears about a report, also when the page is not open
  async news() {
    const m = await visit('/', { w: 390, h: 800, touch: true });
    await m.evaluate((password) => fetch('/master/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) }), password);
    // No notification service here: the browser's part is played, and the server is not told
    const asked = [];
    await m.route('**/api/notify', (r) => { asked.push([r.request().method(), r.request().postDataJSON()]); return r.fulfill({ status: 201, json: { notify: true } }); });
    await m.addInitScript(() => {
      Notification.requestPermission = async () => 'granted';
      PushManager.prototype.getSubscription = async () => null;
      PushManager.prototype.subscribe = async (o) => ({ toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/x', keys: { n: o.applicationServerKey.length } }) });
    });
    await m.reload();
    await m.waitForTimeout(2200);
    const number = async () => Number(await m.locator('.report-count').textContent({ timeout: 300 }).catch(() => 0));
    const before = await number();
    const p = await visit('/?s=cube&f=1&x=71000&y=71000&z=1');
    const [drawn] = await Promise.all([p.waitForResponse((r) => r.url().endsWith('/strokes')), p.drag([560, 330], [720, 450])]);
    const { stroke } = await drawn.json();
    await p.evaluate((strokeId) => fetch('/api/reports', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ strokeId, reason: 'other' }) }), stroke.id);
    await m.waitForTimeout(500);
    check(await number() === before + 1, 'the number on the menu button goes up at once', `${before} -> ${await number()}`);
    check(/New report/.test(await m.evaluate(() => document.body.innerText)), 'and a short message says so');
    await m.look('news-button');
    await m.click('.account-corner-btn');
    await m.waitForTimeout(300);
    await m.click('text=Notify me about reports');
    await m.waitForTimeout(700);
    check(asked.length === 1 && asked[0][0] === 'POST' && asked[0][1].keys.n === 65, 'the switch turns notifications on', JSON.stringify(asked));
    await m.look('news-menu');
    await m.click('.account-reports');
    await m.waitForTimeout(3000);
    await m.look('news-list');
    const tab = await m.locator('.flagged-tabs [aria-pressed=true]').textContent();
    check(await m.locator('#mod-flagged-drawer').isVisible() && /^Reports/.test(tab) && await m.locator('.flagged-card').count() >= 1, 'the link opens the list of reports', tab);
    await p.done();
    await m.done();
  },

  // Spaces on the canvas turn like the shapes of All Shapes
  // An account erases what it drew before, here from a second device; the marks of others stay
  async places() {
    for (const [w, h, touch] of [[1280, 800, false], [390, 780, true]]) {
      const size = `${w}px`;
      const at = `/?x=${touch ? 84000 : 81000}&y=81000&z=0`;
      const p = await visit(at, { w, h, touch });
      const list = () => p.locator('.drawings-panel');
      const toggle = () => p.getByRole('button', { name: 'Drawings', exact: true }).click();
      const menu = () => p.locator('.account-corner-btn').click();
      const spots = () => p.locator('.spot-list .place-line');
      await p.evaluate(() => document.activeElement?.blur());
      await p.drag([120, 300], [220, 360]);
      await p.waitForTimeout(900);
      await toggle();
      await p.waitForTimeout(1200);
      await p.look(`places-1-${size}`);
      check(await list().locator('.place-picture').count() === 1, `${size}: the drawing is in the list`, await list().textContent());
      await toggle();
      await p.getByRole('button', { name: 'Save this spot' }).click();
      await p.look(`places-mark-${size}`);
      await p.locator('.mark-pop input').fill('My tree');
      await p.keyboard.press('Enter');
      await p.waitForTimeout(400);
      check(await p.locator('.mark-pop.hidden').count() === 1, `${size}: saving closes the form`);
      await menu();
      await p.waitForTimeout(300);
      await p.look(`places-menu-${size}`);
      check(/My Spaces.*My tree.*My Drawings/s.test(await p.textContent('.account-pop')), `${size}: the spot is listed under My Spaces`);
      check(/My tree/.test(await spots().textContent()), `${size}: a spot is saved without an account`);
      await p.goto(`${base}/?s=cube&f=2&x=0&y=0&z=1`);
      await p.waitForTimeout(2200);
      await menu();
      await p.waitForTimeout(400);
      await spots().locator('.place-row').click();
      await p.waitForTimeout(900);
      const back = await p.place();
      check(Math.abs(back.x - (touch ? 84000 : 81000)) < 2 && Math.abs(back.y - 81000) < 2 && !/Cube/.test(back.face), `${size}: the spot leads back from another shape`, back);
      check(await p.locator('.account-pop.hidden').count() === 1, `${size}: and the menu makes room`);
      await p.goto(`${base}/?x=0&y=0&z=0`);
      await p.waitForTimeout(2200);
      await toggle();
      await p.waitForTimeout(900);
      await list().locator('.place-row:has(.place-picture)').first().click();
      await p.waitForTimeout(900);
      const there = await p.place();
      check(Math.abs(there.y - 81000) < 400 && there.x > 80000, `${size}: and so does the picture of the drawing`, there);
      check(await list().count() === (touch ? 0 : 1), `${size}: the panel ${touch ? 'makes room' : 'stays open'}`);
      await p.look(`places-2-${size}`);
      await p.goto(`${base}/gallery`);
      await p.waitForTimeout(1200);
      await menu();
      await p.waitForTimeout(300);
      await p.look(`places-gallery-${size}`);
      await spots().locator('.place-row').click();
      await p.waitForTimeout(2500);
      const from = await p.place();
      check(Math.abs(from.x - back.x) < 2 && Math.abs(from.y - 81000) < 2, `${size}: the list in the Gallery leads to the spot`, from);
      await menu();
      await p.waitForTimeout(300);
      await p.getByRole('button', { name: 'Delete My tree' }).click();
      await p.waitForTimeout(300);
      check(await spots().count() === 0, `${size}: a spot can be deleted`);
      await p.goto(`${base}/gallery`);
      await p.waitForTimeout(1200);
      await p.getByRole('button', { name: /^Menu/ }).click();
      await p.getByRole('link', { name: 'My Drawings' }).click();
      await p.waitForTimeout(2500);
      check(await list().count() === 1, `${size}: the menu of other pages leads here`);
      await p.done();
    }
  },

  async glints() {
    const p = await visit('/?x=81500&y=83000&z=3');
    await p.drag([500, 300], [620, 360]);
    await p.waitForTimeout(900);
    for (const z of [-1, -3, -6]) {
      await p.goto(`${base}/?x=81500&y=83000&z=${z}`);
      await p.waitForTimeout(2500);
      check(/hidden/.test(await p.textContent('.depth-pill')) && await p.locator('.depth-pill.hidden').count() === 0, `a small drawing has a glint at zoom ${z}`);
      await p.look(`glints${z}`);
    }
    await p.goto(`${base}/?x=0&y=0&z=-3`);
    await p.waitForTimeout(3000);
    await p.look('glints-middle');
    await p.done();
  },

  async masterplaces() {
    const p = await visit('/');
    await p.evaluate(async (pw) => { await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'master', password: pw }) }); }, password);
    await p.goto(`${base}/?x=50&y=60&z=1`);
    await p.waitForTimeout(2200);
    const signedIn = /Signed in as/.test(await p.locator('.account-corner-btn').getAttribute('aria-label'));
    await p.getByRole('button', { name: 'Save this spot' }).click();
    await p.locator('.mark-pop input').fill('Owner spot');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.waitForTimeout(600);
    await p.locator('.account-corner-btn').click();
    await p.waitForTimeout(500);
    const saved = await p.evaluate(async () => (await (await fetch('/api/bookmarks')).json()).bookmarks.map((b) => b.label));
    check(signedIn && saved.includes('Owner spot') && /Owner spot/.test(await p.textContent('.spot-list')), 'the master saves a spot in the account', [signedIn, saved]);
    await p.done();
  },

  async own() {
    const at = '/?x=70000&y=70000&z=0';
    const name = `own-${Date.now().toString(36)}`;
    const ask = (p, url, body) => p.evaluate(async ([u, b]) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).status, [url, body]);
    const a = await visit(at);
    await ask(a, '/api/auth/register', { username: name, displayName: 'Own', password: 'long enough', signArt: false });
    await a.goto(base + at);
    await a.waitForTimeout(1500);
    await a.drag([500, 300], [800, 300]);
    await a.waitForTimeout(900);
    const other = await visit(at);
    await other.drag([500, 500], [800, 500]);
    await other.waitForTimeout(900);
    check(countPosts(a, '/strokes') === 1 && countPosts(other, '/strokes') === 1, 'two people draw');

    const b = await visit(at);
    const gone = [];
    b.on('response', (r) => { if (r.request().method() === 'DELETE') gone.push(r.status()); });
    const rows = async () => [await b.patch(560, 280, 180, 40), await b.patch(560, 480, 180, 40)];
    const sweep = async (y) => { await b.keyboard.press('e'); await b.waitForTimeout(400); await b.drag([650, y], [650, y + 30]); await b.mouse.move(300, 620); await b.keyboard.press('e'); await b.waitForTimeout(1200); };
    const before = await rows();
    await sweep(300);
    const signedOut = await rows();
    check(gone.length === 0 && signedOut[0] === before[0], 'without an account the eraser leaves it', gone);
    await ask(b, '/api/auth/login', { username: name, password: 'long enough' });
    await b.goto(base + at);
    await b.waitForTimeout(2000);
    await sweep(500);
    check(gone.length === 0 && /only erase your own marks/.test(await b.textContent('body')), 'and the marks of others with one', gone);
    await sweep(300);
    await b.look('own-1-erased');
    const after = await rows();
    check(gone.join() === '200' && after[0] !== before[0] && after[1] === before[1], 'signed in, it erases the old mark and nothing else', gone);
    await a.waitForTimeout(300);
    await a.done();
    await other.done();
    await b.done();
  },
  async spin() {
    const at = '/?x=90000&y=90000&z=1';
    const m = await visit(at);
    const placed = await m.evaluate(async (word) => {
      const post = async (url, body) => (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
      await post('/master/login', { password: word });
      const { id } = (await (await fetch('/api/state')).json()).canvas;
      return [await post(`/api/canvases/${id}/spaces`, { solid: 'cube', on: 'flat', face: 0, x: 90000, y: 90000, z: 1 }), await post(`/api/canvases/${id}/spaces`, { solid: 'flat', on: 'flat', face: 0, x: 89800, y: 90000, z: 2 })];
    }, password);
    check(placed.every((r) => r.space), 'two spaces are placed', JSON.stringify(placed).slice(0, 200));
    await m.goto(base + at);
    await m.waitForTimeout(2500);
    await m.look('spin-1-before');
    const shot = () => m.patch(440, 200, 400, 400);
    const first = await shot(), where = await m.place();
    await m.mouse.move(640, 400);
    check(await m.evaluate(() => document.getElementById('stage').style.cursor) === 'pointer', 'the mouse shows that it can be turned');
    await m.drag([720, 400], [520, 410], { hold: async () => { await m.waitForTimeout(700); await m.look('spin-2-held'); } });
    await m.waitForTimeout(800);
    await m.look('spin-3-settled');
    const now = await m.place();
    check(await shot() !== first && near(now.x, where.x, 0.01) && near(now.z, where.z, 0.01) && !now.body.includes('inside-space') && countPosts(m, '/strokes') === 0, 'a drag turns it; nothing is drawn, moved or opened', now);
    await m.drag([240, 400], [330, 400], { hold: async () => { await m.waitForTimeout(300); await m.look('spin-4-flat'); } });
    await m.waitForTimeout(700);
    await m.mouse.click(640, 400);
    await m.waitForFunction(() => document.body.classList.contains('inside-space'), null, { timeout: 8000 });
    await m.waitForTimeout(900);
    const face = await m.textContent('.coords-face');
    check(/Cube/i.test(face) && !/Face 1\b/.test(face), 'a click goes into the side that is in front', face);
    await m.drag([560, 320], [720, 480]);
    await m.waitForTimeout(900);
    await m.look('spin-5-inside');
    await m.click('.space-out');
    await m.waitForTimeout(2500);
    await m.look('spin-6-out');
    const drawn = countPosts(m, '/strokes');
    await m.goto(base + at);
    await m.waitForTimeout(1500);
    await m.drag([560, 690], [700, 690]);
    await m.waitForTimeout(700);
    check(drawn === 1 && countPosts(m, '/strokes') === 2, 'beside it one draws as always', m.posts);

    const p = await visit(at, { w: 390, h: 800, touch: true });
    const cdp = await p.context().newCDPSession(p);
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
    const look = () => p.patch(60, 260, 270, 270);
    const before = await look();
    await touch('touchStart', [[195, 440]]);
    for (let i = 1; i <= 10; i++) { await touch('touchMove', [[195, 440 - i * 24]]); await p.waitForTimeout(16); }
    await touch('touchEnd', []);
    await p.waitForTimeout(900);
    await p.look('spin-7-phone');
    const a = await p.place();
    check(await look() !== before && !a.body.includes('inside-space') && countPosts(p, '/strokes') === 0, 'one finger turns it on a phone', a);
    await touch('touchStart', [[160, 400], [230, 400]]);
    for (let i = 1; i <= 8; i++) { await touch('touchMove', [[160 + i * 2, 400 + i * 6], [230 - i * 2, 400 + i * 6]]); await p.waitForTimeout(16); }
    await touch('touchEnd', []);
    await p.waitForTimeout(400);
    const b = await p.place();
    check(b.z < a.z - 0.3, 'two fingers on it still zoom', [a, b]);
    await p.touchscreen.tap(Math.round(195 + (90000 - b.x) * 2 ** b.z), Math.round(400 + (90000 - b.y) * 2 ** b.z));
    await p.waitForFunction(() => document.body.classList.contains('inside-space'), null, { timeout: 8000 }).catch(() => {});
    check((await p.place()).body.includes('inside-space'), 'a tap goes in');
    await p.done();
    await m.done();
  },

  async pages() {
    const p = await visit('/');
    await p.click('#nsfw-toggle');
    await p.click('button:has-text("Yes, I am 18+")');
    await p.waitForTimeout(500);
    check(/off/i.test(await p.textContent('#nsfw-toggle')), 'Safe Mode can be turned off');
    await p.click('#nsfw-toggle');
    await p.waitForTimeout(300);
    check(/on/i.test(await p.textContent('#nsfw-toggle')), 'and on again');
    await p.goto(`${base}/signup`);
    await p.waitForTimeout(800);
    const name = `e2e${Date.now().toString(36)}`;
    await p.fill('[name=username]', name);
    await p.fill('[name=password]', 'long-enough-1');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(1800);
    const me = await p.evaluate(() => fetch('/api/me').then((r) => r.json()));
    check(JSON.stringify(me).includes(name), 'an artist can sign up and is signed in', JSON.stringify(me).slice(0, 80));
    await p.goto(`${base}/whats-new`);
    await p.waitForTimeout(600);
    check((await p.innerText('body')).length > 400, "What's New shows its notes");
    await p.goto(`${base}/gallery`);
    await p.waitForTimeout(1200);
    await p.look('gallery');
    const link = p.locator('a[href^="/gallery/"]').first();
    check(await link.count() > 0, 'the gallery lists finished canvases');
    if (await link.count()) {
      await p.goto(base + await link.getAttribute('href'));
      await p.waitForTimeout(2600);
      const start = await p.place();
      await p.look('viewer');
      const free = p.locator('.volume-mode button:has-text("Free")');
      if (await free.count()) {
        await free.click();
        await p.waitForTimeout(2200);
        check((await p.place()).body.includes('in-volume'), 'the volume opens in the gallery too', start);
        await p.look('viewer-free');
      } else check(false, 'the gallery viewer has the Free | Face switch');
    }
    await p.done();
  },

  async phone() {
    // Quick pinches without a pause between them lead out, from a face and from Free
    for (const free of [false, true]) {
      const q = await visit('/?s=cube&f=0&x=0&y=0&z=-10', { w: 390, h: 800, touch: true });
      const line = await q.context().newCDPSession(q);
      const send = (type, gap) => line.send('Input.dispatchTouchEvent', { type, touchPoints: gap ? [{ x: 195 - gap, y: 330, id: 0 }, { x: 195 + gap, y: 330, id: 1 }] : [] });
      if (free) { await q.click('.volume-mode button:has-text("Free")'); await q.waitForTimeout(1800); }
      let n = 0;
      const isOut = () => q.evaluate(() => document.body.classList.contains('in-space'));
      for (; n < 8 && !await isOut(); n++) { await send('touchStart', 140); for (let gap = 125; gap >= 35; gap -= 15) await send('touchMove', gap); await send('touchEnd'); await q.waitForTimeout(90); }
      check(n > 1 && await isOut(), `quick pinches lead out to all shapes${free ? ' from Free' : ''}`, `${n}`);
      const kept = await q.evaluate(() => ['.stage', '.toolbar-wrap'].map((s) => { const e = new Event('gesturestart', { bubbles: true, cancelable: true }); document.querySelector(s).dispatchEvent(e); return e.defaultPrevented; }));
      check(kept.every(Boolean), 'Safari does not get the pinch', kept);
      await q.done();
    }
    const p = await visit('/?s=dodecahedron&f=0&x=20000&y=20000&z=1', { w: 390, h: 800, touch: true });
    const cdp = await p.context().newCDPSession(p);
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
    const wide = await p.evaluate(() => document.documentElement.scrollWidth);
    check(wide <= 390, 'nothing is wider than the phone', `${wide}`);
    await touch('touchStart', [[120, 300]]);
    for (let i = 1; i <= 10; i++) { await touch('touchMove', [[120 + i * 12, 300 + i * 8]]); await p.waitForTimeout(16); }
    await touch('touchEnd', []);
    await p.waitForTimeout(800);
    check(countPosts(p, '/strokes') === 1, 'one finger draws', p.posts);
    const a = await p.place();
    await touch('touchStart', [[150, 400], [240, 400]]);
    for (let i = 1; i <= 12; i++) { await touch('touchMove', [[150 - i * 5, 400], [240 + i * 5, 400]]); await p.waitForTimeout(16); }
    await touch('touchEnd', []);
    await p.waitForTimeout(700);
    const b = await p.place();
    check(b.z > a.z + 0.4, 'two fingers zoom', `Z ${a.z} -> ${b.z}`);
    check(countPosts(p, '/strokes') === 1, 'and draw nothing');
    await p.look('phone');
    await p.tap('.volume-mode button:has-text("Free")');
    await p.waitForTimeout(2600);
    check((await p.place()).body.includes('in-volume'), 'Free opens on the phone');
    await p.look('phone-free');
    const small = await p.evaluate(() => [...document.querySelectorAll('button')].filter((n) => { const r = n.getBoundingClientRect(); return r.width > 0 && getComputedStyle(n).visibility !== 'hidden' && (r.right > innerWidth + 1 || r.left < -1 || r.bottom > innerHeight + 1); }).map((n) => n.textContent.slice(0, 20)));
    check(small.length === 0, 'no button is cut off', small);
    const side = await visit('/?s=cube&f=1&z=2', { w: 800, h: 360, touch: true });
    const guides = side.locator('.nav-tool', { hasText: 'Guides' });
    await guides.click();
    check(await guides.getAttribute('aria-pressed') === 'true', 'Guides switches the zoom shapes on');
    await side.look('phone-side');
    const [bar, top] = await side.evaluate(() => [document.querySelector('.nav-bar').getBoundingClientRect().top, document.querySelector('.coords-share').getBoundingClientRect().bottom]);
    check(bar > top, 'and the bar has room on a phone held sideways', `${bar} > ${top}`);
    await side.reload();
    await side.waitForTimeout(1500);
    check(await guides.getAttribute('aria-pressed') === 'true', 'the choice is remembered');
    await side.done();
    await p.done();
  },
};

try {
  for (const [name, run] of Object.entries(parts)) {
    if (only.length > 0 && !only.includes(name)) continue;
    part = name;
    try { await run(); } catch (err) { check(false, 'broke off', String(err.message).split('\n')[0]); }
  }
} finally {
  await browser.close();
  server.kill();
}
if (/unhandled|TypeError|ReferenceError/i.test(serverLog)) { failed.push('errors in the server log'); console.log(serverLog.slice(-1500)); }
console.log(`\n${passed} checks passed, ${failed.length} failed${failed.length > 0 ? `:\n- ${failed.join('\n- ')}` : ''}`);
process.exitCode = failed.length > 0 ? 1 : 0;
