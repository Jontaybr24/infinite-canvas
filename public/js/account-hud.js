// Corner Account & Bookmarks HUD shown on public pages: anonymous drawing or optional signed-in account.

import { formatCoordsQuery } from './camera.js';
import { notifyPopoverOpen, onOtherPopoverOpen } from './hud-layout.js';

const SOLID_FACE_LABEL = {
  cube: ['Front', 'Right', 'Back', 'Left', 'Top', 'Bottom'],
  oct: null,
  dodec: null,
  ico: null,
};

function formatFaceLabelLite(solid, faceIndex) {
  if (!solid || solid === 'flat') return '';
  if (solid === 'cube') return `Cube · ${SOLID_FACE_LABEL.cube[faceIndex] || `Face ${faceIndex + 1}`}`;
  const names = { oct: 'Octahedron', dodec: 'Dodecahedron', ico: 'Icosahedron' };
  return `${names[solid] || solid} · Face ${Number(faceIndex || 0) + 1}`;
}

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
  if (!navEl) return { getUser: () => null, updateContrast() {} };
  let user = null;
  let bookmarks = [];
  let open = false;
  let isDark = false;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nav-link nav-toggle ui-adaptive account-corner-btn';
  btn.setAttribute('aria-expanded', 'false');
  btn.textContent = 'Sign In';
  navEl.appendChild(btn);

  const pop = document.createElement('div');
  pop.className = 'popover ui-adaptive account-pop hidden';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Account and bookmarks');
  document.body.appendChild(pop);

  function close() {
    open = false;
    pop.classList.add('hidden');
    btn.setAttribute('aria-expanded', 'false');
    btn.classList.remove('active');
  }

  function syncBtn() {
    btn.textContent = '';
    if (user) {
      const av = document.createElement('span');
      av.className = 'account-avatar';
      av.textContent = (user.displayName || user.username).slice(0, 1).toUpperCase();
      const lbl = document.createElement('span');
      lbl.className = 'account-name';
      lbl.textContent = user.username;
      btn.append(av, lbl);
      btn.title = `Signed in as ${user.displayName} (${user.signArt ? 'signing artwork' : 'drawing anonymously'})`;
    } else {
      btn.textContent = 'Sign In';
      btn.title = 'Draw anonymously or sign in for Bookmarks & Artwork Credit';
    }
  }

  function bookmarkHref(b) {
    const q = formatCoordsQuery({ x: b.x, y: b.y, z: b.z, s: b.solid !== 'flat' ? b.solid : null, f: b.face });
    return b.canvasState === 'closed' ? `/gallery/${b.canvasId}${q}` : `/${q}`;
  }

  function renderPop() {
    pop.textContent = '';
    if (!user) return;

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
    outBtn.textContent = 'Sign out';
    outBtn.addEventListener('click', async () => {
      await apiJson('/api/auth/logout', 'POST', {});
      user = null;
      bookmarks = [];
      close();
      syncBtn();
      if (opts.onUserChange) opts.onUserChange(null);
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
        const faceTxt = b.solid && b.solid !== 'flat' ? ` · ${formatFaceLabelLite(b.solid, b.face)}` : '';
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
    if (!user) {
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      window.location.href = `/login?next=${next}`;
      return;
    }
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
      syncBtn();
      if (opts.onUserChange) opts.onUserChange(user);
      if (user) loadBookmarks();
    }
  }

  init();

  return {
    getUser: () => user,
    updateContrast(dark) {
      isDark = Boolean(dark);
      btn.classList.toggle('on-dark', isDark);
      pop.classList.toggle('on-dark', isDark);
    },
  };
}
