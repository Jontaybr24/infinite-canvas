// "My Spaces": a list for somebody who has several, and for each where it lies, its background, who may draw in it, the guests in it, and giving it
// back. Loaded on first use. Everything is saved at once; inside the space the canvas shows it while a color is picked.

import { ANGLES, MAX_COLORS } from '../shared/backgrounds.js';
import { button } from './space-place.js';
import { nextShape, ownName, shapeButtons } from './space-shapes.js';

const SAVE_MS = 700;
const START_COLORS = ['#fde68a', '#fca5a5', '#a5b4fc', '#99f6e4'];
const TYPES = [['none', 'None'], ['color', 'Color'], ['linear', 'Gradient'], ['radial', 'Circle']];
const ARROWS = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'];

let open = null;

function el(tag, className, words = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (words) node.textContent = words;
  return node;
}
const title = (words) => el('span', 'family-title', words);
const size = (bytes) => (bytes < 100_000 ? (bytes > 0 ? 'less than 0.1 MB' : '0 MB') : `${Number((bytes / 1_048_576).toFixed(1))} MB`);

export async function api(method, path, body) {
  const res = await fetch(path, {
    method, credentials: 'same-origin', ...(method === 'POST' || body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) } : {}),
  }).catch(() => null);
  return { ok: Boolean(res && res.ok), status: res ? res.status : 0, data: res ? await res.json().catch(() => null) : null };
}

// `onPlace(space or null, shape)` starts placing, `onGo(space)` goes into one, `onEdit(space)` shows changes before they are saved,
// `onSignIn()` leads to the sign-in page and back
export function openSpacePanel({ rootId, spaces, onPlace, onGo, onEdit, onToast, onSignIn }) {
  if (open) { open.close(); return null; }
  const panel = el('section', 'space-panel ui-adaptive');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'My Spaces');
  const head = el('div', 'space-head');
  const x = button('×', 'space-x');
  x.setAttribute('aria-label', 'Close');
  const main = el('div', 'space-main');
  head.append(el('strong', '', 'My Spaces'), x);
  panel.append(head, main);
  document.body.append(panel);

  let all = [];
  let unlimited = false; // may have as many as they like
  let shapes = ['flat']; // open to this person
  let next = null; // and the one after them
  let room = null; // { used, room } of all their spaces
  let mine = null; // the one whose settings are shown; null: the list, or nothing yet
  let invited = [];
  let guests = [];
  let inside = null; // { used, room }
  let gone = []; // given back a moment ago, the last one at the end
  let timer = 0;
  let colors = [];
  let type = 'none';
  let angle = 90;

  const call = async (method, path, body, id = mine.id) => {
    const res = await api(method, `/api/spaces/${id}${path}`, body);
    if (!res.ok) onToast(res.data?.error || 'No connection. Please try again.', 3000);
    return res.ok ? res.data : null;
  };

  // `id`: the one to show; null: the list. Without it the one shown now, or the one the person is in
  async function load(id = mine?.id ?? spaces.here?.id) {
    const res = await api('GET', `/api/canvases/${rootId}/my-spaces`);
    if (open !== self) return;
    if (!res.ok) { main.textContent = ''; main.append(el('p', 'account-empty', res.status === 401 ? 'You are not signed in anymore.' : res.data?.error || 'No connection. Please try again.')); if (res.status === 401) main.append(wide('Sign In', onSignIn, 'primary')); return; }
    all = res.data.spaces;
    unlimited = Boolean(res.data.unlimited);
    shapes = res.data.unlocked;
    next = res.data.next ?? null;
    room = res.data;
    mine = all.find((s) => s.id === id) ?? (hasList() ? null : all[0] ?? null);
    invited = res.data.invited;
    guests = [];
    inside = null;
    if (mine) {
      const [all, home] = await Promise.all([api('GET', `/api/canvases/${mine.home}/spaces`), api('GET', `/api/canvases/${mine.home}`)]);
      if (open !== self) return;
      guests = all.ok ? all.data.spaces.filter((s) => s.role !== 'owner') : [];
      inside = home.ok ? home.data.canvas.space : null;
      const { bg } = mine;
      type = bg ? bg.type : 'none';
      colors = bg ? bg.colors.slice() : [];
      angle = bg?.angle ?? 90;
    }
    render();
  }

  // ---- several spaces ----
  const hasList = () => unlimited || all.length > 1 || shapes.length > 1;
  const nameOf = (s) => ownName(s, all);
  async function giveBack(s) {
    if (timer) { clearTimeout(timer); await save(); }
    if (!await call('DELETE', '', undefined, s.id)) return;
    gone.push(s);
    load(null);
  }
  function renderList() {
    const free = unlimited ? shapes : shapes.filter((solid) => !all.some((s) => s.solid === solid));
    if (free.length > 0) main.append(title('Place a New Space'), shapeButtons(free, (solid) => { close(); onPlace(null, solid); }));
    if (all.length === 0) main.append(el('p', 'account-empty', unlimited ? 'You have no spaces on this canvas. You can place as many as you like.' : 'You have no spaces on this canvas.'));
    else main.append(title('Your Spaces'));
    for (const s of all) {
      const marks = s.sheets.reduce((n, sheet) => n + sheet.strokeCount, 0);
      const where = s.outer === null ? 'Not on the canvas' : s.way.length > 0 ? `In ${s.way.at(-1).name}` : `X ${Math.round(s.x)}, Y ${Math.round(s.y)}`;
      const row = el('div', 'space-person space-mine');
      const words = el('span', '', `${nameOf(s)}${spaces.here?.id === s.id ? ' (you are here)' : ''}`);
      words.append(el('small', '', `${where} · ${marks === 1 ? '1 mark' : `${marks} marks`}`));
      const settings = wide('Open', () => load(s.id));
      settings.setAttribute('aria-label', `Open the settings of ${nameOf(s)}`);
      const remove = wide('Remove', () => { remove.disabled = true; giveBack(s).finally(() => { remove.disabled = false; }); }, 'space-give');
      remove.setAttribute('aria-label', `Remove ${nameOf(s)}`);
      row.append(words, settings, remove);
      main.append(row);
    }
    if (all.length > 0) main.append(el('p', 'account-empty', `All your spaces: ${size(room.used)} of ${size(room.room)} used.`));
  }

  // ---- background ----
  const needed = () => (type === 'none' ? 0 : type === 'color' ? 1 : Math.max(2, colors.length));
  const background = () => (type === 'none' ? null : { type, colors: colors.slice(0, needed()), ...(type === 'linear' ? { angle } : {}) });
  function changed() {
    while (colors.length < needed()) colors.push(START_COLORS[colors.length % START_COLORS.length]);
    mine = { ...mine, bg: background() };
    onEdit(mine);
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_MS);
  }
  async function save() {
    timer = 0;
    if (!await call('PATCH', '', { bg: background() })) load();
  }
  const look = el('div', 'space-look');
  function renderLook() {
    look.textContent = '';
    const kinds = el('div', 'space-kinds');
    kinds.setAttribute('role', 'group');
    kinds.setAttribute('aria-label', 'Background');
    for (const [value, label] of TYPES) {
      const b = button(label, type === value ? 'primary' : '');
      b.setAttribute('aria-pressed', String(type === value));
      b.addEventListener('click', () => { type = value; changed(); renderLook(); });
      kinds.append(b);
    }
    look.append(kinds);
    if (type === 'none') return;
    const row = el('div', 'space-colors');
    colors.slice(0, needed()).forEach((c, i) => {
      const inp = document.createElement('input');
      inp.type = 'color';
      inp.className = 'space-color';
      inp.value = c;
      inp.setAttribute('aria-label', `Color ${i + 1}`);
      inp.addEventListener('input', () => { colors[i] = inp.value; changed(); });
      row.append(inp);
    });
    const small = (words, label, act) => { const b = button(words); b.title = label; b.setAttribute('aria-label', label); b.addEventListener('click', () => { act(); changed(); renderLook(); }); row.append(b); };
    if (type !== 'color') {
      if (colors.length < MAX_COLORS) small('+', 'Add a color', () => colors.push(START_COLORS[colors.length % START_COLORS.length]));
      if (colors.length > 2) small('−', 'Remove the last color', () => colors.pop());
    }
    if (type === 'linear') small(ARROWS[ANGLES.indexOf(angle)], 'Turn the gradient', () => { angle = ANGLES[(ANGLES.indexOf(angle) + 1) % ANGLES.length]; });
    look.append(row);
  }

  // ---- people ----
  const people = el('div', 'space-people');
  function personRow(words, label, act) {
    const row = el('div', 'space-person');
    row.append(el('span', '', words));
    const b = button(label.length > 2 ? label : '×');
    b.addEventListener('click', act);
    row.append(b);
    return { row, b };
  }
  function renderPeople() {
    people.textContent = '';
    const list = mine.members || [];
    if (list.length === 0) people.append(el('p', 'account-empty', mine.isPublic ? 'People you invite can also erase everything here.' : 'Only you can draw here. Invite people by their username.'));
    for (const m of list) {
      const { row, b } = personRow(m.displayName === m.username ? `@${m.username}` : `${m.displayName} (@${m.username})`, '×', async () => {
        const data = await call('DELETE', `/members/${encodeURIComponent(m.username)}`);
        if (data) { mine.members = data.space.members; renderPeople(); }
      });
      b.setAttribute('aria-label', `Remove ${m.username}`);
      people.append(row);
    }
  }
  const invite = el('form', 'account-inline-form');
  const name = Object.assign(document.createElement('input'), { type: 'text', className: 'account-inp', maxLength: 25, placeholder: 'Username', autocomplete: 'off', autocapitalize: 'none', spellcheck: false });
  name.setAttribute('aria-label', 'Username to invite');
  const add = button('Invite', 'primary', 'submit');
  invite.append(name, add);
  invite.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!name.value.trim()) return;
    add.disabled = true;
    const data = await call('POST', '/members', { username: name.value.trim() });
    add.disabled = false;
    if (data) { mine.members = data.space.members; name.value = ''; renderPeople(); }
  });

  // ---- all of it ----
  function wide(label, act, className = '') { const b = button(label, className); b.addEventListener('click', act); return b; }

  function render() {
    main.textContent = '';
    if (gone.length > 0) {
      const last = gone.at(-1);
      const many = gone.length > 1;
      const box = el('div', 'space-gone');
      box.append(el('p', 'account-empty', many ? `You removed ${gone.length} spaces. Each is deleted after 10 minutes. Undo brings back the last one.` : hasList() ? 'You removed a space. It will be deleted in 10 minutes.' : 'You gave your space back. It will be deleted in 10 minutes.'), wide('Undo', async () => {
        const data = await call('POST', '/restore', undefined, last.id);
        if (data) { gone = gone.filter((s) => s !== last); onToast(data.space.outer === null ? 'Your space is back. Something else lies at its old place, so please place it again.' : 'Your space is back.', 4000); load(mine?.id ?? null); }
      }, 'primary'));
      main.append(box);
    }
    if (!mine && hasList()) renderList();
    else if (!mine) {
      main.append(el('p', 'account-empty', 'A space is a small canvas of your own inside this one. Everybody can look into it, but only you and the people you invite can draw there, and it needs no ink.'));
      main.append(wide(gone.length > 0 ? 'Place a New Space' : 'Place My Space', () => { close(); onPlace(null); }, gone.length > 0 ? '' : 'primary'));
    } else {
      if (hasList()) main.append(wide('‹ All My Spaces', async () => { if (timer) { clearTimeout(timer); await save(); } load(null); }), title(nameOf(mine)));
      const isHere = spaces.here?.id === mine.id;
      const row = el('div', 'space-kinds two');
      if (!isHere) row.append(wide('Go There', () => onGo(mine), 'primary'));
      if (!isHere) row.append(wide(mine.outer === null ? 'Place It Here' : 'Move It', () => { close(); onPlace(mine); }));
      if (mine.outer === null) main.append(el('p', 'account-empty', 'Your space is not on the canvas right now. Everything in it is still there.'));
      if (row.childElementCount > 0) main.append(row);
      main.append(title('Background'), look);
      renderLook();
      main.append(title('Who Can Draw Here'));
      const label = el('label', 'account-check');
      const check = Object.assign(document.createElement('input'), { type: 'checkbox', checked: mine.isPublic });
      label.append(check, el('span', '', 'Public: anyone can draw here and place their space in it'));
      check.addEventListener('change', async () => {
        const data = await call('PATCH', '', { isPublic: check.checked });
        if (data) { mine.isPublic = data.space.isPublic; onEdit(mine); } else check.checked = mine.isPublic;
        renderPeople();
      });
      main.append(label, people, invite);
      renderPeople();
      if (guests.length > 0) {
        main.append(title('Spaces Inside'));
        for (const s of guests) {
          const { row: line } = personRow(s.name, 'Send Out', async () => {
            const res = await api('POST', `/api/spaces/${s.id}/out`);
            if (!res.ok) { onToast(res.data?.error || 'No connection. Please try again.', 3000); return; }
            guests = guests.filter((g) => g !== s);
            onToast('It is back on the list of its owner, with everything in it.', 3000);
            render();
          });
          main.append(line);
        }
      }
      if (inside) main.append(el('p', 'account-empty', inside.others > 0 ? `${size(inside.used)} used here, ${size(inside.used + inside.others)} of ${size(inside.room)} in all your spaces.` : `${size(inside.used)} of ${size(inside.room)} used.`));
      const give = button('Give Back This Space', 'space-give');
      let sure = 0;
      give.addEventListener('click', async () => {
        if (!sure) { give.value = 'Really? This deletes everything in it'; sure = setTimeout(() => { sure = 0; give.value = 'Give Back This Space'; }, 4000); return; }
        clearTimeout(sure);
        giveBack(mine);
      });
      main.append(give);
    }
    if (next && !(mine && hasList())) main.append(nextShape(next));
    if (invited.length > 0) {
      main.append(title('You Are Invited'));
      for (const s of invited) { const { row } = personRow(s.name, 'Go There', () => onGo(s)); main.append(row); }
    }
  }

  function onKey(e) { if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); } }
  function close() {
    if (open !== self) return;
    open = null;
    if (timer) { clearTimeout(timer); save(); }
    window.removeEventListener('keydown', onKey, true);
    panel.remove();
  }
  x.addEventListener('click', close);
  window.addEventListener('keydown', onKey, true);
  const self = { close, load, setDark: (dark) => panel.classList.toggle('on-dark', dark) };
  open = self;
  main.append(el('p', 'account-empty', 'Loading…'));
  load();
  return self;
}
