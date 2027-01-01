// The one menu in the top right corner of every public page: the other pages, who is signed in (artist,
// moderator or owner), the artwork credit and the bookmarks.

import { formatCoordsQuery } from './camera.js';
import { notifyPopoverOpen, onOtherPopoverOpen } from './hud-layout.js';
import { icon } from './icons.js';
import { formatFaceLabel } from './solid-state.js';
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
  let bookmarks = [];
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

  function bookmarkHref(b) {
    const q = formatCoordsQuery({ x: b.x, y: b.y, z: b.z, s: b.solid !== 'flat' ? b.solid : null, f: b.face, space: b.mainId ? b.canvasId : null });
    return b.canvasState === 'closed' ? `/gallery/${b.mainId ?? b.canvasId}${q}` : `/${q}`;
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
    hint.textContent = 'Drawing works without an account. Sign in to get a space of your own, keep bookmarks and put your name on your art.';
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
      bookmarks = [];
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

    // Bookmarks section
    const bmBox = document.createElement('div');
    bmBox.className = 'account-section';
    const bmHead = document.createElement('div');
    bmHead.className = 'account-sec-head';
    const bmTitle = document.createElement('span');
    bmTitle.className = 'family-title';
    bmTitle.textContent = `Bookmarks (${bookmarks.length})`;
    bmHead.appendChild(bmTitle);

    const spot = opts.getCurrentSpot ? opts.getCurrentSpot() : null;
    if (spot && spot.canvasId) {
      const addForm = document.createElement('form');
      addForm.className = 'account-inline-form';
      const lblInp = document.createElement('input');
      lblInp.type = 'text';
      lblInp.className = 'account-inp';
      lblInp.maxLength = 64;
      lblInp.placeholder = 'Bookmark this spot…';
      lblInp.setAttribute('aria-label', 'Bookmark label');
      const addBtn = document.createElement('button');
      addBtn.type = 'submit';
      addBtn.className = 'account-sm-btn primary';
      addBtn.textContent = '+ Save';
      addForm.append(lblInp, addBtn);
      addForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const cur = opts.getCurrentSpot();
        if (!cur || !cur.canvasId) return;
        const r = await apiJson('/api/bookmarks', 'POST', {
          canvasId: cur.canvasId,
          solid: cur.solid || 'flat',
          face: cur.face || 0,
          x: cur.x,
          y: cur.y,
          z: cur.z,
          label: lblInp.value.trim(),
        });
        if (r.ok && r.data && r.data.bookmark) {
          bookmarks.unshift(r.data.bookmark);
          renderPop();
          if (opts.onToast) opts.onToast('Spot bookmarked.', 2200);
        } else if (r.data && r.data.error && opts.onToast) {
          opts.onToast(r.data.error, 2600);
        }
      });
      bmBox.append(bmHead, addForm);
    } else {
      bmBox.append(bmHead);
    }

    const bmList = document.createElement('div');
    bmList.className = 'account-bm-list';
    if (bookmarks.length === 0) {
      const emp = document.createElement('p');
      emp.className = 'account-empty';
      emp.textContent = 'No bookmarks saved yet.';
      bmList.appendChild(emp);
    } else {
      for (const b of bookmarks) {
        const row = document.createElement('div');
        row.className = 'account-bm-row';
        const go = document.createElement('a');
        go.className = 'account-bm-link';
        go.href = bookmarkHref(b);
        const faceTxt = b.solid && b.solid !== 'flat' ? ` · ${formatFaceLabel(b.solid, b.face)}` : '';
        go.textContent = `${b.label}${faceTxt}`;
        go.addEventListener('click', (e) => {
          const cur = opts.getCurrentSpot ? opts.getCurrentSpot() : null;
          if (opts.onJumpBookmark && cur && cur.canvasId === b.canvasId) {
            e.preventDefault();
            close();
            opts.onJumpBookmark(b);
          }
        });
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'account-bm-del';
        del.setAttribute('aria-label', `Delete bookmark ${b.label}`);
        del.textContent = '×';
        del.addEventListener('click', async () => {
          const r = await apiJson(`/api/bookmarks/${b.id}`, 'DELETE');
          if (r.ok) {
            bookmarks = bookmarks.filter((x) => x.id !== b.id);
            renderPop();
          }
        });
        row.append(go, del);
        bmList.appendChild(row);
      }
    }
    bmBox.appendChild(bmList);
    pop.append(head, creditBox, bmBox);
  }

  async function loadBookmarks() {
    if (!user) return;
    const r = await apiJson('/api/bookmarks');
    if (r.ok && r.data && Array.isArray(r.data.bookmarks)) {
      bookmarks = r.data.bookmarks;
      if (open) renderPop();
    }
  }

  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (open) { close(); return; }
    open = true;
    notifyPopoverOpen('account');
    btn.setAttribute('aria-expanded', 'true');
    btn.classList.add('active');
    pop.classList.remove('hidden');
    renderPop();
    await loadBookmarks();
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
      if (user) loadBookmarks();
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
