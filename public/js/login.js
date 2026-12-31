// The one sign-in page: sign in, or create an artist account (also at /signup or ?mode=signup).
// All page wiring is in init(), so tests can load the functions above it without a browser.

const OWN_PAGES = ['/login', '/signup']; // going back to these would go round in circles
export const NAME_RULE = '[A-Za-z0-9_\\-]{3,24}'; // the dash is escaped, or browsers ignore the whole rule

// The address to open after signing in: only a path on this very site, else the fallback.
// Browsers read "//x" and "/\x" as another site, so the address is worked out first and then checked.
export function safeNext(raw, origin, fallback = '/') {
  if (typeof raw !== 'string' || !raw) return fallback;
  let url;
  try { url = new URL(raw, origin); } catch { return fallback; }
  // "/.//x" comes out as "//x", which would leave the site after all
  if (url.origin !== origin || url.pathname.startsWith('//')) return fallback;
  if (OWN_PAGES.includes(url.pathname.replace(/\/+$/, ''))) return fallback;
  return url.pathname + url.search + url.hash;
}

export function waitText(seconds) {
  const s = Math.ceil(Number(seconds) || 0);
  if (s <= 0) return 'a few minutes';
  const [n, unit] = s < 60 ? [s, 'second'] : [Math.ceil(s / 60), 'minute'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

export function errorText(status, data, retryAfter) {
  if (status === 429) return `Too many tries. Please wait ${waitText(data?.retryAfter ?? retryAfter)} and try again.`;
  return data?.error || 'Something went wrong. Please try again.';
}

function init() {
  const byId = (id) => document.getElementById(id);
  const form = byId('auth-form');
  if (!form) return;
  const tabs = { signin: byId('tab-signin'), signup: byId('tab-signup') };
  const panel = byId('auth-panel');
  const errorEl = byId('auth-error');
  const userInp = byId('auth-user');
  const displayInp = byId('auth-display');
  const pwInp = byId('auth-pw');
  const showBtn = byId('auth-show');
  const signArtChk = byId('auth-sign-art');
  const submitBtn = byId('auth-submit');

  const params = new URLSearchParams(location.search);
  const next = safeNext(params.get('next'), location.origin, null);
  byId('anon-back').href = next || '/';

  let mode = 'signin';
  let busy = false;
  const modeName = () => (mode === 'signup' ? 'Create Account' : 'Sign In');

  function paintButton() {
    submitBtn.disabled = busy;
    if (!busy) submitBtn.textContent = modeName();
    else submitBtn.textContent = mode === 'signup' ? 'Creating Account…' : 'Signing In…';
  }

  function showPassword(on) {
    pwInp.type = on ? 'text' : 'password';
    showBtn.textContent = on ? 'Hide' : 'Show';
    showBtn.setAttribute('aria-label', on ? 'Hide password' : 'Show password');
  }

  function setMode(name) {
    mode = name;
    const signup = mode === 'signup';
    for (const [key, tab] of Object.entries(tabs)) {
      tab.setAttribute('aria-selected', String(key === mode));
      tab.tabIndex = key === mode ? 0 : -1;
    }
    panel.setAttribute('aria-labelledby', tabs[mode].id);
    for (const el of form.querySelectorAll('[data-signup]')) el.hidden = !signup;
    // A new account follows the name and password rules. Signing in takes whatever is typed.
    const rules = [
      [userInp, 'pattern', NAME_RULE], [userInp, 'minlength', 3], [userInp, 'maxlength', 24],
      [userInp, 'aria-describedby', 'user-hint'],
      [pwInp, 'minlength', 8], [pwInp, 'maxlength', 128], [pwInp, 'aria-describedby', 'pw-hint'],
    ];
    for (const [el, attr, value] of rules) {
      if (signup) el.setAttribute(attr, value);
      else el.removeAttribute(attr);
    }
    pwInp.autocomplete = signup ? 'new-password' : 'current-password';
    document.title = `${modeName()} — Infinite Canvas`;
    errorEl.textContent = '';
    paintButton();
  }

  tabs.signin.addEventListener('click', () => setMode('signin'));
  tabs.signup.addEventListener('click', () => setMode('signup'));
  byId('auth-tabs').addEventListener('keydown', (e) => {
    const other = mode === 'signin' ? 'signup' : 'signin';
    const name = { ArrowLeft: other, ArrowRight: other, Home: 'signin', End: 'signup' }[e.key];
    if (!name) return;
    e.preventDefault();
    setMode(name);
    tabs[name].focus();
  });
  showBtn.addEventListener('click', () => showPassword(pwInp.type === 'password'));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return; // one try at a time
    const signup = mode === 'signup';
    const body = { username: userInp.value.trim(), password: pwInp.value };
    if (signup) Object.assign(body, { displayName: displayInp.value.trim(), signArt: signArtChk.checked });
    errorEl.textContent = '';
    showPassword(false);
    busy = true;
    paintButton();

    let status = 0;
    let message = 'Could not reach the server. Check your connection and try again.';
    try {
      const res = await fetch(signup ? '/api/auth/register' : '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        credentials: 'same-origin',
      });
      const data = await res.json().catch(() => null);
      if (res.ok) {
        // replace() keeps the filled-in form out of the Back button
        location.replace(next || safeNext(data?.home, location.origin));
        return;
      }
      status = res.status;
      message = errorText(status, data, res.headers.get('Retry-After'));
    } catch { /* keep the connection message */ }

    busy = false;
    paintButton();
    errorEl.textContent = message;
    if (status === 401) {
      pwInp.focus();
      pwInp.select();
    } else {
      (status === 409 ? userInp : submitBtn).focus();
    }
  });

  setMode(location.pathname === '/signup' || params.get('mode') === 'signup' ? 'signup' : 'signin');
}

if (typeof document !== 'undefined') init();
