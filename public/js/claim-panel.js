// "My Space": the background of the claimed space, who may draw in it, and giving it back. Loaded on first use.
// Everything is saved at once; the canvas behind the panel shows it while a color is being picked.

import { ANGLES, MAX_COLORS } from '../shared/claims.js';
import { button } from './claim-mode.js';

const SAVE_MS = 700;
const START_COLORS = ['#fde68a', '#fca5a5', '#a5b4fc', '#99f6e4'];
const TYPES = [['none', 'None'], ['color', 'Color'], ['linear', 'Gradient'], ['radial', 'Circle']];
const ARROWS = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'];

let open = null;
export const closeClaimPanel = () => { if (open) open.close(); };

function el(tag, className, words = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (words) node.textContent = words;
  return node;
}

export function openClaimPanel({ claims, onGo, onToast }) {
  if (open) return open;
  if (!claims.own) return null;
  const panel = el('section', 'claim-panel ui-adaptive');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'My Space');
  document.body.append(panel);
  let timer = 0;
  let colors = [];
  let type = 'none';
  let angle = 90;

  const call = async (method, path, body) => {
    const res = await fetch(`/api/claims/${claims.own?.id}${path}`, {
      method, credentials: 'same-origin', ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    if (!res || !res.ok) onToast((data && data.error) || 'No connection. Please try again.', 3000);
    return res && res.ok ? data : null;
  };

  // ---- background ----
  const needed = () => (type === 'none' ? 0 : type === 'color' ? 1 : Math.max(2, colors.length));
  const background = () => (type === 'none' ? null : { type, colors: colors.slice(0, needed()), ...(type === 'linear' ? { angle } : {}) });
  function changed() {
    const { own } = claims;
    if (!own) return;
    while (colors.length < needed()) colors.push(START_COLORS[colors.length % START_COLORS.length]);
    const bg = background();
    claims.put({ ...own, bg });
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_MS);
  }
  async function save() {
    timer = 0;
    const data = await call('PATCH', '', { bg: background() });
    if (!data) claims.load(); else if (!timer && data.claim) claims.put(data.claim);
  }
  const look = el('div', 'claim-look');
  function renderLook() {
    look.textContent = '';
    const kinds = el('div', 'claim-kinds');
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
    const row = el('div', 'claim-colors');
    colors.slice(0, needed()).forEach((c, i) => {
      const inp = document.createElement('input');
      inp.type = 'color';
      inp.className = 'claim-color';
      inp.value = c;
      inp.setAttribute('aria-label', `Color ${i + 1}`);
      inp.addEventListener('input', () => { colors[i] = inp.value; changed(); });
      row.append(inp);
    });
    if (type !== 'color') {
      if (colors.length < MAX_COLORS) {
        const more = button('+');
        more.setAttribute('aria-label', 'Add a color');
        more.addEventListener('click', () => { colors.push(START_COLORS[colors.length % START_COLORS.length]); changed(); renderLook(); });
        row.append(more);
      }
      if (colors.length > 2) {
        const less = button('−');
        less.setAttribute('aria-label', 'Remove the last color');
        less.addEventListener('click', () => { colors.pop(); changed(); renderLook(); });
        row.append(less);
      }
    }
    if (type === 'linear') {
      const turn = button(ARROWS[ANGLES.indexOf(angle)]);
      turn.title = 'Turn the gradient';
      turn.setAttribute('aria-label', 'Turn the gradient');
      turn.addEventListener('click', () => { angle = ANGLES[(ANGLES.indexOf(angle) + 1) % ANGLES.length]; changed(); renderLook(); });
      row.append(turn);
    }
    look.append(row);
  }

  // ---- people ----
  const people = el('div', 'claim-people');
  function renderPeople() {
    people.textContent = '';
    const guests = claims.own?.guests || [];
    if (guests.length === 0) people.append(el('p', 'account-empty', 'Only you can draw here. Invite people by their username.'));
    for (const g of guests) {
      const row = el('div', 'claim-person');
      row.append(el('span', '', g.displayName === g.username ? `@${g.username}` : `${g.displayName} (@${g.username})`));
      const out = button('×');
      out.setAttribute('aria-label', `Remove ${g.username}`);
      out.addEventListener('click', async () => {
        const data = await call('DELETE', `/guests/${encodeURIComponent(g.username)}`);
        if (data) { claims.put(data.claim); renderPeople(); }
      });
      row.append(out);
      people.append(row);
    }
  }
  const invite = el('form', 'account-inline-form');
  const name = document.createElement('input');
  name.type = 'text';
  name.className = 'account-inp';
  name.maxLength = 25;
  name.placeholder = 'Username';
  name.autocomplete = 'off';
  name.autocapitalize = 'none';
  name.spellcheck = false;
  name.setAttribute('aria-label', 'Username to invite');
  const add = button('Invite', 'primary', 'submit');
  invite.append(name, add);
  invite.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!name.value.trim()) return;
    add.disabled = true;
    const data = await call('POST', '/guests', { username: name.value.trim() });
    add.disabled = false;
    if (data) { claims.put(data.claim); name.value = ''; renderPeople(); }
  });

  // ---- the rest ----
  const head = el('div', 'claim-head');
  const x = button('×', 'claim-x');
  x.setAttribute('aria-label', 'Close');
  x.addEventListener('click', () => close());
  const go = button('Go There');
  go.addEventListener('click', () => { if (claims.own) onGo(claims.own); });
  head.append(el('strong', '', 'My Space'), go, x);
  const give = button('Give Back This Space', 'claim-give');
  let sure = 0;
  give.addEventListener('click', async () => {
    if (!sure) {
      give.value = 'Really? Everybody can draw here then';
      sure = setTimeout(() => { sure = 0; give.value = 'Give Back This Space'; }, 4000);
      return;
    }
    clearTimeout(timer);
    const { id } = claims.own || {};
    const data = id && await call('DELETE', '');
    if (data) { claims.drop(id); close(); onToast('You gave your space back.', 2600); }
  });
  panel.append(
    head, el('span', 'family-title', 'Background'), look, el('span', 'family-title', 'People'), people, invite,
    el('p', 'account-empty', 'You and the people you invite can draw here and erase everything in it, on every face and in 3D.'), give,
  );

  function onKey(e) { if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); } }
  function close() {
    if (open !== mine) return;
    open = null;
    if (timer) { clearTimeout(timer); save(); }
    clearTimeout(sure);
    window.removeEventListener('keydown', onKey, true);
    panel.remove();
  }
  const { bg } = claims.own;
  if (bg) { type = bg.type; colors = bg.colors.slice(); angle = bg.angle ?? 90; }
  renderLook();
  renderPeople();
  window.addEventListener('keydown', onKey, true);
  const mine = { close, sync() { if (!claims.own) close(); }, setDark: (dark) => panel.classList.toggle('on-dark', dark) };
  open = mine;
  return mine;
}
