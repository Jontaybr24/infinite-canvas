// 3D (X, Y, Z) coordinate telemetry HUD, hyperspace warp popover, and share-link copy.

import { Z_MAX, Z_MIN, buildShareUrl } from './camera.js';
import { notifyPopoverOpen, onOtherPopoverOpen } from './hud-layout.js';
import { createMarkButton } from './mark-button.js';

function formatAxis(v, zoom) {
  const dec = zoom >= 32 ? 2 : zoom >= 4 ? 1 : 0;
  const rounded = Number(v.toFixed(dec));
  return Object.is(rounded, -0) ? '0' : rounded.toFixed(dec);
}

function formatZ(z) {
  const rounded = Number(z.toFixed(2));
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  return `${clean > 0 ? '+' : ''}${clean.toFixed(2)}`;
}

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to legacy textarea copy
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

function makeShareIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p1 = document.createElementNS(ns, 'path');
  p1.setAttribute('d', 'M8.5 11.5l3-3');
  const p2 = document.createElementNS(ns, 'path');
  p2.setAttribute('d', 'M10.5 6.5l1.6-1.6a2.8 2.8 0 014 4L14.5 10.5');
  const p3 = document.createElementNS(ns, 'path');
  p3.setAttribute('d', 'M9.5 13.5l-1.6 1.6a2.8 2.8 0 01-4-4L5.5 9.5');
  svg.append(p1, p2, p3);
  return svg;
}

export function createCoordsHud(containerEl, camera, renderer, opts = {}) {
  let open = false;
  let copyTimer = 0;

  const pill = document.createElement('div');
  pill.className = 'coords-pill ui-adaptive';

  const faceBadge = document.createElement('span');
  faceBadge.className = 'coords-face hidden';
  const faceLive = document.createElement('span');
  faceLive.className = 'sr-only';
  faceLive.setAttribute('aria-live', 'polite');
  let lastAnnouncedFace = '';

  const readoutBtn = document.createElement('button');
  readoutBtn.type = 'button';
  readoutBtn.className = 'coords-readout';
  readoutBtn.setAttribute('aria-label', '3D coordinates. Click to jump to coordinates');
  readoutBtn.setAttribute('aria-expanded', 'false');

  const xVal = document.createElement('span');
  const yVal = document.createElement('span');
  const zVal = document.createElement('span');
  const mkPair = (axis, el) => {
    const wrap = document.createElement('span');
    wrap.className = 'coord-pair';
    const k = document.createElement('span');
    k.className = 'coord-key';
    k.textContent = axis;
    el.className = 'coord-num';
    wrap.append(k, el);
    return wrap;
  };
  readoutBtn.append(mkPair('X', xVal), mkPair('Y', yVal), mkPair('Z', zVal));

  const shareBtn = document.createElement('button');
  shareBtn.type = 'button';
  shareBtn.className = 'coords-share';
  shareBtn.setAttribute('aria-label', 'Copy shareable link to this spot');
  const shareIcon = makeShareIcon();
  const shareLbl = document.createElement('span');
  shareLbl.className = 'coords-share-lbl';
  shareLbl.textContent = 'Share';
  shareBtn.append(shareIcon, shareLbl);

  // `opts.mark`: { getSpot, isSignedIn, onSaved } for the bookmark
  const mark = opts.mark ? createMarkButton(opts.mark) : null;
  pill.append(faceBadge, readoutBtn, shareBtn, ...(mark ? [mark.btn] : []));

  // Warp popover
  const pop = document.createElement('form');
  pop.className = 'warp-pop ui-adaptive hidden';
  pop.setAttribute('aria-label', 'Jump to 3D coordinates');

  const head = document.createElement('div');
  head.className = 'warp-head';
  head.textContent = '3D Coordinates';

  const fields = document.createElement('div');
  fields.className = 'warp-fields';
  const makeField = (labelText, name, step, min, max) => {
    const lbl = document.createElement('label');
    lbl.className = 'warp-field';
    const span = document.createElement('span');
    span.textContent = labelText;
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.name = name;
    inp.step = step;
    if (min !== undefined) inp.min = String(min);
    if (max !== undefined) inp.max = String(max);
    inp.required = true;
    lbl.append(span, inp);
    return { lbl, inp };
  };
  const fx = makeField('X', 'x', 'any');
  const fy = makeField('Y', 'y', 'any');
  const fz = makeField('Z', 'z', '0.1', Z_MIN, Z_MAX);
  fields.append(fx.lbl, fy.lbl, fz.lbl);

  const actions = document.createElement('div');
  actions.className = 'warp-actions';
  const goBtn = document.createElement('button');
  goBtn.type = 'submit';
  goBtn.className = 'warp-btn primary';
  goBtn.textContent = 'Jump';
  const homeBtn = document.createElement('button');
  homeBtn.type = 'button';
  homeBtn.className = 'warp-btn';
  homeBtn.textContent = 'Origin';
  homeBtn.title = 'Fly to 0, 0, 0 on the first face (0)';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'warp-btn';
  copyBtn.textContent = 'Copy Link';
  actions.append(goBtn, homeBtn, copyBtn);

  pop.append(head, fields, actions);
  containerEl.append(pill, pop, ...(mark ? [mark.pop] : []), faceLive);

  function fillInputs() {
    const c = camera.getCoords();
    const dec = camera.zoom >= 32 ? 3 : camera.zoom >= 4 ? 2 : 1;
    fx.inp.value = String(Number(c.x.toFixed(dec)));
    fy.inp.value = String(Number(c.y.toFixed(dec)));
    fz.inp.value = String(Number(c.z.toFixed(2)));
  }

  function syncFace(announce = false) {
    const info = opts.getFaceInfo ? opts.getFaceInfo() : null;
    const label = info && info.label ? info.label : '';
    if (label) {
      faceBadge.textContent = label;
      faceBadge.classList.remove('hidden');
      if (announce && label !== lastAnnouncedFace) {
        lastAnnouncedFace = label;
        faceLive.textContent = label;
      }
    } else {
      faceBadge.textContent = '';
      faceBadge.classList.add('hidden');
      lastAnnouncedFace = '';
    }
  }

  function sync() {
    xVal.textContent = formatAxis(camera.x, camera.zoom);
    yVal.textContent = formatAxis(camera.y, camera.zoom);
    zVal.textContent = formatZ(camera.z);
    syncFace(false);
    if (open && !pop.contains(document.activeElement)) fillInputs();
  }

  function setOpen(next) {
    open = Boolean(next);
    pop.classList.toggle('hidden', !open);
    readoutBtn.setAttribute('aria-expanded', String(open));
    pill.classList.toggle('active', open);
    if (open) {
      notifyPopoverOpen('warp');
      fillInputs();
      fx.inp.focus();
      fx.inp.select();
    }
  }
  onOtherPopoverOpen('warp', () => { if (open) setOpen(false); });

  async function doShare() {
    const info = opts.getFaceInfo ? opts.getFaceInfo() : null;
    const baseCoords = info && info.shareCoords ? info.shareCoords : camera.getCoords();
    const open = info && info.open; // the open volume, turned by hand
    if (open && open.view) { // a look at a drawing in the air
      const { viewToQuery } = await import('../shared/space-math.js');
      const url = new URL(window.location.href);
      url.search = viewToQuery(open.solid, open.view, open) + (info.space ? `&space=${info.space}` : '');
      url.hash = '';
      share(url.toString());
      return;
    }
    const coords = open ? { ...open, s: open.solid, f: open.face } : info && info.shareSolid
      ? { ...baseCoords, s: info.shareSolid, f: info.shareFace }
      : baseCoords;
    share(buildShareUrl(window.location.href, { ...coords, space: info && info.space }));
  }
  async function share(link) {
    const ok = await copyText(link);
    clearTimeout(copyTimer);
    shareBtn.classList.add('copied');
    shareLbl.textContent = ok ? 'Copied' : 'Ready';
    if (opts.onCopied) opts.onCopied(ok ? 'Coordinate link copied.' : link);
    copyTimer = setTimeout(() => {
      shareBtn.classList.remove('copied');
      shareLbl.textContent = 'Share';
    }, 1800);
  }

  function warpTo(tx, ty, tz) {
    if (renderer.prefetchView) renderer.prefetchView(tx, ty, tz);
    camera.animateTo(tx, ty, tz, {
      onFrame() {
        renderer.scheduleDraw(true);
        sync();
        if (opts.onCameraChange) opts.onCameraChange();
      },
    });
  }

  readoutBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpen(!open);
  });

  shareBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    doShare();
  });

  copyBtn.addEventListener('click', () => {
    doShare();
  });

  homeBtn.addEventListener('click', () => {
    if (!opts.onOrigin || !opts.onOrigin()) warpTo(0, 0, 0);
    setOpen(false);
  });

  pop.addEventListener('submit', (e) => {
    e.preventDefault();
    const tx = Number(fx.inp.value);
    const ty = Number(fy.inp.value);
    const tz = Number(fz.inp.value);
    if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) return;
    warpTo(tx, ty, tz);
    setOpen(false);
  });

  document.addEventListener('pointerdown', (e) => {
    if (open && !containerEl.contains(e.target)) setOpen(false);
  });

  sync();

  return {
    sync,
    announceFace() { syncFace(true); },
    updateContrast(isDark) {
      pill.classList.toggle('on-dark', isDark);
      pop.classList.toggle('on-dark', isDark);
      if (mark) mark.pop.classList.toggle('on-dark', isDark);
    },
    setVisible(vis) {
      containerEl.classList.toggle('hidden', !vis);
      if (!vis) setOpen(false);
      if (!vis && mark) mark.close();
    },
  };
}
