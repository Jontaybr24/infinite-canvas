// The bookmark next to Share: names the spot the visitor is at and saves it. The saved ones are in the menu (spot-list.js).

import { notifyPopoverOpen, onOtherPopoverOpen } from './hud-layout.js';
import { icon } from './icons.js';
import { createSavedPlaces } from './saved-places.js';
import { el, faceOf } from './spot-list.js';

export function createMarkButton({ getSpot, isSignedIn, onSaved = () => {} }) {
  const saved = createSavedPlaces({ isSignedIn });
  let open = false;
  let timer = 0;

  const btn = el('button', 'coords-share coords-mark');
  btn.type = 'button';
  btn.title = 'Save this spot';
  btn.setAttribute('aria-label', 'Save this spot');
  btn.setAttribute('aria-expanded', 'false');
  btn.append(icon('bookmark', 15));

  const pop = el('form', 'warp-pop mark-pop ui-adaptive hidden');
  pop.setAttribute('aria-label', 'Save this spot');
  const field = el('label', 'warp-field');
  const name = el('input', '');
  name.type = 'text';
  name.maxLength = 64;
  name.autocomplete = 'off';
  field.append(el('span', '', 'Name'), name);
  const save = el('button', 'warp-btn primary', 'Save');
  save.type = 'submit';
  const actions = el('div', 'warp-actions');
  actions.append(save);
  const status = el('p', 'account-empty places-status');
  status.setAttribute('role', 'status');
  pop.append(el('div', 'warp-head', 'Save This Spot'), field, actions, status);

  const nameFor = (spot) => `${faceOf(spot)} (${Math.round(spot.x)}, ${Math.round(spot.y)})`;

  function setOpen(next) {
    const spot = next ? getSpot() : null;
    open = Boolean(spot);
    pop.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', String(open));
    if (!open) return;
    notifyPopoverOpen('mark');
    status.textContent = '';
    name.value = nameFor(spot);
    name.focus();
    name.select();
  }
  onOtherPopoverOpen('mark', () => { if (open) setOpen(false); });
  btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(!open); });
  pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btn.focus(); } });
  document.addEventListener('pointerdown', (e) => {
    if (open && !pop.contains(e.target) && !btn.contains(e.target)) setOpen(false);
  });

  pop.addEventListener('submit', async (e) => {
    e.preventDefault();
    const spot = getSpot();
    if (!spot || save.disabled) return;
    save.disabled = true;
    const label = name.value.trim() || nameFor(spot);
    const res = await saved.add(spot, label);
    save.disabled = false;
    if (!res.ok) { status.textContent = res.error; return; }
    setOpen(false);
    btn.classList.add('copied');
    clearTimeout(timer);
    timer = setTimeout(() => btn.classList.remove('copied'), 1800);
    onSaved(label);
  });

  return { btn, pop, close: () => setOpen(false) };
}
