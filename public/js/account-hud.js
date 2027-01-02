// The one menu in the top right corner of every public page: the other pages, who is signed in (artist,
// moderator or owner), the artwork credit, the saved spots, and the way to My Drawings (drawings-panel.js).

import { notifyPopoverOpen, onOtherPopoverOpen } from './hud-layout.js';
import { icon } from './icons.js';
import { createSpotList } from './spot-list.js';
import { createStaffNews } from './staff-news.js';

async function apiJson(url, method = 'GET', body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { ok: res.ok, status: res.status, data };
}

export function createAccountHud(navEl, opts = {}) {
  if (!navEl) return { isSignedIn: () => false, updateContrast() {} };
  let user = null;
  let staff = null; // { name, home } for a moderator or the owner
  let open = false;
  let isDark = false;
  // The page links work before this script runs; from then on they live in the menu.
  const links = opts.links || Array.from(navEl.querySelectorAll('a.nav-link:not(.keep)'));
  for (const a of links) { a.classList.remove('nav-link', 'ui-adaptive', 'on-dark'); a.classList.add('account-link'); a.remove(); }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nav-link nav-toggle ui-adaptive account-corner-btn';
  btn.setAttribute('aria-expanded', 'false');
  navEl.appendChild(btn);

  const pop = document.createElement('div');
  pop.className = 'popover ui-adaptive account-pop hidden';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Menu');
  document.body.appendChild(pop);

  // `opts.spots`: { getSpot, onGo } on a page with a canvas
  const spots = createSpotList({ ...opts.spots, isSignedIn: () => Boolean(user || staff), onDone: () => close() });
  const news = createStaffNews({ btn, getStaff: () => staff, onToast: opts.onToast });

  function close() {
    open = false;
    pop.classList.add('hidden');
    btn.setAttribute('aria-expanded', 'false');
    btn.classList.remove('active');
  }

  function syncBtn() {
    btn.textContent = '';
    const name = user ? user.displayName || user.username : staff ? staff.name : '';
    if (name) {
      const av = document.createElement('span');
      av.className = 'account-avatar';
      av.textContent = name.slice(0, 1).toUpperCase();
      btn.append(av);
    } else btn.append(icon('menu'));
    const lbl = document.createElement('span');
    lbl.className = 'account-name';
    lbl.textContent = user ? user.username : name || 'Menu';
    btn.append(lbl);
    btn.setAttribute('aria-label', name ? `Menu. Signed in as ${name}` : 'Menu');
    btn.title = name ? `Signed in as ${name}` : 'Menu';
    news.sync();
  }

  function menuLink(text, href, cls = '') {
    const a = document.createElement('a');
    a.className = `account-link ${cls}`.trim();
    a.href = href;
    a.textContent = text;
    return a;
  }

  function signInBox() {
    const box = document.createElement('div');
    box.className = 'account-section';
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    const hint = document.createElement('p');
    hint.className = 'account-empty';
    hint.textContent = 'Drawing works without an account. Sign in to get a space of your own, find your saved spots and drawings on every device, and put your name on your art.';
    box.append(menuLink('Sign In', `/login?next=${next}`, 'primary'), hint);
    return box;
  }

  function staffBox() {
    const box = document.createElement('div');
    box.className = 'account-section account-staff';
    const who = document.createElement('strong');
    who.textContent = staff.name;
    const out = document.createElement('button');
    out.type = 'button';
    out.className = 'account-sm-btn';
    out.textContent = 'Sign Out';
    out.addEventListener('click', async () => {
      out.disabled = true;
      await fetch(`${staff.home}/logout`, { method: 'POST', credentials: 'same-origin', redirect: 'manual' }).catch(() => null);
      await init();
      close();
    });
    const row = document.createElement('div');
    row.className = 'account-head';
    row.append(who, out);
    box.append(row, menuLink('Dashboard', staff.home, 'primary'), ...news.rows(staff));
    return box;
  }

  function renderPop() {
    pop.textContent = '';
    if (links.length > 0) {
      const box = document.createElement('nav');
      box.className = 'account-links';
      box.setAttribute('aria-label', 'Pages');
      box.append(...links);
      const spaceLabel = opts.spaceLabel ? opts.spaceLabel() : '';
      if (spaceLabel) {
        const space = document.createElement('button');
        space.type = 'button';
        space.className = 'account-link';
        space.textContent = spaceLabel;
        space.addEventListener('click', () => { close(); opts.onSpace(); });
        box.append(space);
      }
      box.append(spots.el);
      const drawings = document.createElement(opts.onDrawings ? 'button' : 'a');
      drawings.className = 'account-link wide';
      drawings.textContent = 'My Drawings';
      if (opts.onDrawings) {
        drawings.type = 'button';
        drawings.addEventListener('click', () => { close(); opts.onDrawings(); });
      } else drawings.href = '/?my-drawings=1';
      box.append(drawings);
      if (opts.onReport) {
        const report = document.createElement('button');
        report.type = 'button';
        report.className = 'account-link';
        report.textContent = 'Report a Drawing';
        report.addEventListener('click', () => { close(); opts.onReport(); });
        box.append(report);
      }
      pop.append(box);
    }
    if (staff) pop.append(staffBox());
    if (!user) {
      if (!staff) pop.append(signInBox());
      return;
    }

    const head = document.createElement('div');
    head.className = 'account-head';
    const who = document.createElement('div');
    const nameStrong = document.createElement('strong');
    nameStrong.textContent = user.displayName;
    const handle = document.createElement('div');
    handle.className = 'account-handle mono';
    handle.textContent = `@${user.username}`;
    who.append(nameStrong, handle);
    const outBtn = document.createElement('button');
    outBtn.type = 'button';
    outBtn.className = 'account-sm-btn';
    outBtn.textContent = 'Sign Out';
    outBtn.addEventListener('click', async () => {
      await apiJson('/api/auth/logout', 'POST', {});
      user = null;
      close();
      syncBtn();
      if (opts.onUserChange) opts.onUserChange(staff);
    });
    head.append(who, outBtn);

    // Artwork attribution preference
    const creditBox = document.createElement('div');
    creditBox.className = 'account-section';
    const signLbl = document.createElement('label');
    signLbl.className = 'account-check';
    const signChk = document.createElement('input');
    signChk.type = 'checkbox';
    signChk.checked = Boolean(user.signArt);
    const signTxt = document.createElement('span');
    signTxt.textContent = 'Leave my name on artwork';
    signLbl.append(signChk, signTxt);

    const nameForm = document.createElement('form');
    nameForm.className = 'account-inline-form';
    const nameInp = document.createElement('input');
    nameInp.type = 'text';
    nameInp.className = 'account-inp';
    nameInp.maxLength = 32;
    nameInp.value = user.displayName;
    nameInp.placeholder = 'Artist name';
    nameInp.setAttribute('aria-label', 'Artist credit name');
    const saveNameBtn = document.createElement('button');
    saveNameBtn.type = 'submit';
    saveNameBtn.className = 'account-sm-btn primary';
    saveNameBtn.textContent = 'Save';
    nameForm.append(nameInp, saveNameBtn);

    const persistProfile = async () => {
      const r = await apiJson('/api/me', 'PATCH', {
        displayName: nameInp.value.trim() || user.username,
        signArt: signChk.checked,
      });
      if (r.ok && r.data && r.data.user) {
        user = r.data.user;
        syncBtn();
        renderPop();
        if (opts.onUserChange) opts.onUserChange(user);
        if (opts.onToast) opts.onToast(user.signArt ? `Signing new marks as ${user.displayName}` : 'Drawing anonymously', 2400);
      }
    };
    signChk.addEventListener('change', persistProfile);
    nameForm.addEventListener('submit', (e) => { e.preventDefault(); persistProfile(); });
    creditBox.append(signLbl, nameForm);

    pop.append(head, creditBox);
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (open) { close(); return; }
    open = true;
    notifyPopoverOpen('account');
    btn.setAttribute('aria-expanded', 'true');
    btn.classList.add('active');
    pop.classList.remove('hidden');
    renderPop();
    spots.refresh();
    if (!btn.closest('.hud-top')) { // a page whose menu is not in the corner
      const r = btn.getBoundingClientRect();
      pop.style.top = `${Math.round(r.bottom) + 8}px`;
      pop.style.right = `${Math.max(8, Math.round(Math.min(window.innerWidth - r.right, window.innerWidth - pop.offsetWidth - 8)))}px`;
      pop.style.maxHeight = `calc(100dvh - ${Math.round(r.bottom) + 16}px)`;
    }
  });

  document.addEventListener('pointerdown', (e) => {
    if (open && !pop.contains(e.target) && !btn.contains(e.target)) close();
  });
  onOtherPopoverOpen('account', () => { if (open) close(); });

  async function init() {
    const r = await apiJson('/api/me');
    if (r.ok && r.data) {
      user = r.data.user || null;
      staff = r.data.staff || null;
      syncBtn();
      renderPop();
      if (opts.onUserChange) opts.onUserChange(user || staff);
    }
  }

  syncBtn();
  renderPop();
  init();

  return {
    isSignedIn: () => Boolean(user || staff), // with any account
    onReports(data) { if (news.onNews(data) && open) renderPop(); },
    updateContrast(dark) {
      isDark = Boolean(dark);
      btn.classList.toggle('on-dark', isDark);
      pop.classList.toggle('on-dark', isDark);
    },
  };
}
