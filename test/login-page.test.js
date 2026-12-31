import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { errorText, NAME_RULE, safeNext, waitText } from '../public/js/login.js';
import { purpleAt } from '../public/js/ascii-infinity.js';

const ORIGIN = 'http://canvas.example:3000';
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)/i;
const INLINE_STYLE = /<style|\sstyle=|\son[a-z]+=/i;

test('after signing in only a path on this site is opened', () => {
  for (const raw of ['/gallery', '/?s=cube', '/gallery/4?x=1&y=2#top', '/?q=//evil.com']) {
    assert.equal(safeNext(raw, ORIGIN), raw);
  }
  const bad = [
    '//evil.com', '/\\evil.com', '\\\\evil.com', '\t//evil', ' //evil.com', '/\t/evil.com', '/\n/evil.com',
    'https://evil.com', 'http://canvas.example:3000.evil.com/', 'javascript:alert(1)', 'data:text/html,x',
    '/.//evil.com', '/..//evil.com', '/%2e//evil.com', '/a/..//evil.com', '/.\\/evil.com',
    null, undefined, '', 5,
  ];
  for (const raw of bad) assert.equal(safeNext(raw, ORIGIN), '/', JSON.stringify(raw));
  assert.equal(safeNext('//evil.com', ORIGIN, null), null);
  // an address on this site keeps only its path
  assert.equal(safeNext(`${ORIGIN}/gallery?x=1`, ORIGIN), '/gallery?x=1');
  // never back to the sign-in page itself
  for (const raw of ['/login', '/login/', '/login?next=/gallery', '/signup']) assert.equal(safeNext(raw, ORIGIN), '/', raw);
});

test('messages are plain, and say how long to wait', () => {
  assert.equal(waitText(1), '1 second');
  assert.equal(waitText(59), '59 seconds');
  assert.equal(waitText(61), '2 minutes');
  assert.equal(waitText('900'), '15 minutes');
  assert.equal(waitText(undefined), 'a few minutes');
  assert.equal(errorText(429, { error: 'Too many attempts', retryAfter: 120 }), 'Too many tries. Please wait 2 minutes and try again.');
  assert.equal(errorText(429, null, '30'), 'Too many tries. Please wait 30 seconds and try again.');
  assert.equal(errorText(401, { error: 'Wrong name or password' }), 'Wrong name or password');
  assert.equal(errorText(500, null), 'Something went wrong. Please try again.');
});

test('the sign-in page is one small card with its own stylesheet and nothing inline', () => {
  const html = read('public/login.html');
  assert.match(html, /class="auth-card"/);
  assert.match(html, /<canvas id="infinity-bg" class="infinity-track" aria-hidden="true"><\/canvas>/);
  assert.equal(INLINE_SCRIPT.test(html), false, 'no inline script');
  assert.equal(INLINE_STYLE.test(html), false, 'no inline style or handler');
  assert.equal(html.includes('data-theme'), false);
  assert.deepEqual(html.match(/<link rel="stylesheet" href="[^"]+"/g), ['<link rel="stylesheet" href="/css/auth.css"']);
  assert.match(html, /<form id="auth-form" method="post">/, 'a password never goes into the address');
  // one page for everybody: nothing in it points at, or talks about, the staff side
  assert.equal(/\b(staff|admin|master|moderator|mod)\b/i.test(html), false);
  for (const f of ['public/login.html', 'public/js/login.js', 'public/js/ascii-infinity.js', 'public/css/auth.css']) {
    assert.equal(/\/(admin|master|mod)/.test(read(f)), false, f);
  }
  assert.ok(Buffer.byteLength(read('public/css/auth.css')) < 8 * 1024, 'stylesheet stays small');
  assert.ok(Buffer.byteLength(html) < 4 * 1024, 'page stays small');
});

test('the invite page has the same look and keeps its form', () => {
  const html = read('admin/mod-invite.html');
  for (const part of ['href="/css/auth.css"', 'class="auth-card"', 'class="infinity-track"', 'src="/js/ascii-infinity.js"',
    'method="post" action="/mod/invite/__TOKEN__"', '__LABEL__', 'name="username"', 'name="password"', 'name="confirm"']) {
    assert.ok(html.includes(part), part);
  }
  assert.equal(INLINE_SCRIPT.test(html) || INLINE_STYLE.test(html), false);
});

test('name rules are ones the browser can read', () => {
  // Browsers compile a pattern with the v flag, and silently ignore one that does not compile
  const invite = read('admin/mod-invite.html').match(/pattern="([^"]+)"/)[1];
  for (const [rule, longest] of [[NAME_RULE, 24], [invite, 32]]) {
    const re = new RegExp(`^(?:${rule})$`, 'v');
    assert.ok(re.test('Pat_draws-1') && re.test('x'.repeat(longest)));
    for (const name of ['ab', 'a b c', 'x'.repeat(longest + 1), 'né_e']) assert.equal(re.test(name), false, name);
  }
});

test('the track color runs blue to purple and back with no jump', () => {
  assert.ok(purpleAt(0) < 0.001 && purpleAt(1) < 0.001 && purpleAt(0.5) > 0.999);
  for (let i = 0; i < 1000; i++) assert.ok(Math.abs(purpleAt((i + 1) / 1000) - purpleAt(i / 1000)) < 0.01);
});
