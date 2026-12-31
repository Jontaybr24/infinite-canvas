// "Spaces": the claimed spaces of a canvas, for moderators. Shows where they are and gives one back to everybody.

import { formatCoordsQuery } from '/js/camera.js';
import { solidDisplayName } from '/js/solid-state.js';

const SURE_MS = 4000;

export function createSpacesPanel({ btn, drawer, body, closeBtn, canvasId, base, api, onOpen = () => {} }) {
  const setOpen = (open) => {
    drawer.classList.toggle('hidden', !open);
    document.body.classList.toggle('drawer-open', open);
    btn.setAttribute('aria-pressed', String(open));
    btn.classList.toggle('active', open);
    if (open) { onOpen(); load(); }
  };

  const say = (words) => { const p = document.createElement('p'); p.className = 'muted'; p.textContent = words; body.append(p); };

  function row(c) {
    const box = document.createElement('div');
    box.className = 'space-row';
    const name = document.createElement('strong');
    name.textContent = c.owner || 'Without an owner';
    const where = document.createElement('span');
    where.className = 'muted';
    where.textContent = `${solidDisplayName(c.solid)}, X ${c.x}, Y ${c.y}, ${c.r * 2} wide${c.guests > 0 ? `, ${c.guests} invited` : ''}`;
    const show = document.createElement('a');
    show.className = 'admin-btn secondary sm';
    show.textContent = 'Show';
    show.href = window.location.pathname + formatCoordsQuery({ x: c.x, y: c.y, z: Math.log2((Math.min(innerWidth, innerHeight) * 0.6) / (2 * c.r)), s: c.solid === 'flat' ? null : c.solid, f: 0 });
    const free = document.createElement('button');
    free.type = 'button';
    free.className = 'admin-btn danger sm';
    free.textContent = 'Release';
    free.title = 'Everybody can draw here again. The drawings stay.';
    let sure = 0;
    free.addEventListener('click', async () => {
      if (!sure) {
        free.textContent = 'Sure?';
        sure = setTimeout(() => { sure = 0; free.textContent = 'Release'; }, SURE_MS);
        return;
      }
      clearTimeout(sure);
      free.disabled = true;
      await api(`${base}/api/claims/${c.id}`, 'DELETE');
      load();
    });
    box.append(name, where, show, free);
    return box;
  }

  async function load() {
    const res = await api(`${base}/api/canvases/${canvasId}/claims`).catch(() => null);
    body.textContent = '';
    if (!res || !res.ok) { say('Could not load the spaces.'); return; }
    if (res.data.claims.length === 0) say('Nobody has claimed a space here.');
    body.append(...res.data.claims.map(row));
  }

  btn.addEventListener('click', () => setOpen(drawer.classList.contains('hidden')));
  closeBtn.addEventListener('click', () => setOpen(false));
  return { close() { if (!drawer.classList.contains('hidden')) setOpen(false); } };
}
