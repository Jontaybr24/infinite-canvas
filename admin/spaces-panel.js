// "Spaces": all spaces of a canvas, for moderators: look into one, take it off the canvas, or delete it.

const SURE_MS = 4000;

export function createSpacesPanel({ btn, drawer, body, closeBtn, canvasId, viewer, base, api, onOpen = () => {} }) {
  const setOpen = (open) => {
    drawer.classList.toggle('hidden', !open);
    document.body.classList.toggle('drawer-open', open);
    btn.setAttribute('aria-pressed', String(open));
    btn.classList.toggle('active', open);
    if (open) { onOpen(); load(); }
  };

  const say = (words) => { const p = document.createElement('p'); p.className = 'muted'; p.textContent = words; body.append(p); };

  function twice(label, title, act) { // asks once more before it does something
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'admin-btn danger sm';
    b.textContent = label;
    b.title = title;
    let sure = 0;
    b.addEventListener('click', async () => {
      if (!sure) {
        b.textContent = 'Sure?';
        sure = setTimeout(() => { sure = 0; b.textContent = label; }, SURE_MS);
        return;
      }
      clearTimeout(sure);
      b.disabled = true;
      await act();
      load();
    });
    return b;
  }

  function row(s) {
    const box = document.createElement('div');
    box.className = 'space-row';
    const name = document.createElement('strong');
    name.textContent = s.name;
    const where = document.createElement('span');
    where.className = 'muted';
    const marks = s.sheets.reduce((n, sheet) => n + sheet.strokeCount, 0);
    where.textContent = [
      s.outer === null ? 'Not on the canvas' : [...s.way, `X ${Math.round(s.x)}`, `Y ${Math.round(s.y)}`, `Z ${Number(s.z.toFixed(1))}`].join(', '),
      `${marks} ${marks === 1 ? 'mark' : 'marks'}`, ...(s.isPublic ? ['public'] : []), ...(s.members > 0 ? [`${s.members} invited`] : []),
    ].join(' · ');
    const show = document.createElement('button');
    show.type = 'button';
    show.className = 'admin-btn secondary sm';
    show.textContent = 'Go Inside';
    show.addEventListener('click', () => viewer.goTo(s.home));
    box.append(name, where, show);
    if (s.outer !== null) box.append(twice('Take Off', 'Back to the list of its owner, with everything in it.', () => api(`${base}/api/spaces/${s.id}/out`, 'POST', {})));
    box.append(twice('Delete', 'Deletes the space and everything in it. Its owner cannot bring it back.', () => api(`${base}/api/spaces/${s.id}`, 'DELETE')));
    return box;
  }

  async function load() {
    const res = await api(`${base}/api/canvases/${canvasId}/spaces`).catch(() => null);
    body.textContent = '';
    if (!res || !res.ok) { say('Could not load the spaces.'); return; }
    if (res.data.spaces.length === 0) say('Nobody has a space here.');
    const { used, max } = res.data;
    const mb = (n) => `${Number((n / 1_048_576).toFixed(1))} MB`;
    if (used > 0) say(`All spaces: ${mb(used)} of ${mb(max)}.${used >= max * 0.8 ? ' Almost full: soon nobody new can have a space here. Delete some, or start a new canvas.' : ''}`);
    body.append(...res.data.spaces.map(row));
  }

  btn.addEventListener('click', () => setOpen(drawer.classList.contains('hidden')));
  closeBtn.addEventListener('click', () => setOpen(false));
  return { close() { if (!drawer.classList.contains('hidden')) setOpen(false); } };
}
