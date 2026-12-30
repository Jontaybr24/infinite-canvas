// Public optional Sign In / Create Account screen logic (/login and /signup).

const tabSignin = document.getElementById('tab-signin');
const tabSignup = document.getElementById('tab-signup');
const headingEl = document.getElementById('auth-heading');
const extraEl = document.getElementById('signup-extra');
const formEl = document.getElementById('auth-form');
const userInp = document.getElementById('auth-user');
const displayInp = document.getElementById('auth-display');
const signArtChk = document.getElementById('auth-sign-art');
const pwInp = document.getElementById('auth-pw');
const submitBtn = document.getElementById('auth-submit');
const errorEl = document.getElementById('auth-error');
const anonBack = document.getElementById('anon-back');

const params = new URLSearchParams(window.location.search);
const rawNext = params.get('next') || '/';
const safeNext = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/';
if (anonBack) anonBack.href = safeNext;

let mode = window.location.pathname === '/signup' || params.get('mode') === 'signup' ? 'signup' : 'signin';

function setError(msg) {
  if (!msg) {
    errorEl.textContent = '';
    errorEl.classList.add('hidden');
    return;
  }
  errorEl.textContent = msg;
  errorEl.classList.remove('hidden');
}

function setMode(next) {
  mode = next;
  const isSignup = mode === 'signup';
  tabSignin.classList.toggle('active', !isSignup);
  tabSignin.setAttribute('aria-selected', String(!isSignup));
  tabSignup.classList.toggle('active', isSignup);
  tabSignup.setAttribute('aria-selected', String(isSignup));
  extraEl.classList.toggle('hidden', !isSignup);
  headingEl.textContent = isSignup ? 'Create Account' : 'Sign In';
  submitBtn.textContent = isSignup ? 'Create Account' : 'Enter Canvas';
  pwInp.autocomplete = isSignup ? 'new-password' : 'current-password';
  setError('');
}

tabSignin.addEventListener('click', () => setMode('signin'));
tabSignup.addEventListener('click', () => setMode('signup'));

formEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('');
  submitBtn.disabled = true;
  const endpoint = mode === 'signup' ? '/api/auth/register' : '/api/auth/login';
  const payload = mode === 'signup'
    ? {
      username: userInp.value.trim(),
      displayName: displayInp.value.trim(),
      password: pwInp.value,
      signArt: signArtChk.checked,
    }
    : {
      username: userInp.value.trim(),
      password: pwInp.value,
    };
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      setError(data?.error || 'Could not authenticate.');
      submitBtn.disabled = false;
      return;
    }
    window.location.href = safeNext;
  } catch {
    setError('Network error. Please try again.');
    submitBtn.disabled = false;
  }
});

setMode(mode);
