// Inside a space: whose it is, who may draw in it, and the way back out. Empty everywhere else.

export function createSpaceCrumb({ onOut, onSettings = null }) {
  const bar = document.createElement('div');
  bar.className = 'space-crumb ui-adaptive hidden';
  bar.setAttribute('role', 'navigation');
  bar.setAttribute('aria-label', 'Space');
  const out = document.createElement('button');
  out.type = 'button';
  out.className = 'space-out';
  const name = document.createElement(onSettings ? 'button' : 'span');
  if (onSettings) { name.type = 'button'; name.addEventListener('click', () => { if (own) onSettings(); }); }
  name.className = 'space-name';
  const rule = document.createElement('span');
  rule.className = 'space-rule';
  bar.append(out, name, rule);
  document.body.append(bar);
  out.addEventListener('click', (e) => { if (e.detail > 0) out.blur(); onOut(); });
  let own = false;

  return {
    // `space` as GET /api/canvases/:id tells it, or null
    show(space, isOpen = true) {
      bar.classList.toggle('hidden', !space);
      if (!space) return;
      own = space.role === 'owner' && Boolean(onSettings);
      const outer = space.trail.at(-1);
      out.textContent = `‹ ${outer ? outer.name : 'Canvas'}`;
      out.setAttribute('aria-label', `Back to ${outer ? outer.name : 'the canvas'}`);
      name.textContent = space.role === 'owner' ? 'My Space' : space.name;
      name.classList.toggle('own', own);
      name.title = own ? 'Background, people and more' : '';
      rule.textContent = !isOpen ? '' : space.isPublic ? 'Anyone can draw here' : space.role === 'owner' ? '' : space.role === 'member' ? 'You are invited to draw here' : 'Only invited people can draw here';
      rule.classList.toggle('hidden', !rule.textContent);
    },
    updateContrast(dark) { bar.classList.toggle('on-dark', dark); },
  };
}
