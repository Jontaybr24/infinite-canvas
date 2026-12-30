// Master-only Fresh-Visit Posts & What's New Patch Notes composer panel.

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

function fmtDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function createPostsPanel(containerEl, { portalBase = '/master', onStatus } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'posts-panel';

  const form = document.createElement('form');
  form.className = 'deploy-form';
  form.innerHTML = `
    <div class="form-row">
      <select id="post-kind" class="admin-input sm-select" aria-label="Post type">
        <option value="announcement">Fresh-Visit Announcement</option>
        <option value="patch_note">What's New Patch Note</option>
      </select>
      <input id="post-version" class="admin-input sm-select" type="text" maxlength="32" placeholder="Version (e.g. v0.1.2.0)">
      <label class="post-check-lbl"><input id="post-show-visit" type="checkbox" checked> Show on fresh visits</label>
    </div>
    <input id="post-title" class="admin-input full" type="text" maxlength="120" placeholder="Headline" required>
    <textarea id="post-body" class="admin-input full post-textarea" rows="4" maxlength="4000" placeholder="Write your message or patch notes (lines starting with '- ' become bullet points)..." required></textarea>
    <div class="form-row">
      <button class="admin-btn primary sm" type="submit">Publish Post</button>
      <a class="admin-btn secondary sm" href="/whats-new" target="_blank" rel="noopener">Preview What's New</a>
    </div>
  `;

  const listEl = document.createElement('div');
  listEl.className = 'mod-sublist';

  wrap.append(form, listEl);
  containerEl.textContent = '';
  containerEl.appendChild(wrap);

  const kindSel = form.querySelector('#post-kind');
  const verInp = form.querySelector('#post-version');
  const showChk = form.querySelector('#post-show-visit');
  const titleInp = form.querySelector('#post-title');
  const bodyInp = form.querySelector('#post-body');

  kindSel.addEventListener('change', () => {
    showChk.checked = kindSel.value === 'announcement';
  });

  async function refresh() {
    const res = await apiJson(`${portalBase}/api/posts`);
    if (!res.ok || !res.data) return;
    const posts = res.data.posts || [];
    listEl.textContent = '';
    if (posts.length === 0) {
      const p = document.createElement('p');
      p.className = 'card-hint';
      p.textContent = 'No published posts yet.';
      listEl.appendChild(p);
      return;
    }
    for (const p of posts) {
      const row = document.createElement('div');
      row.className = 'mod-list-row';
      const info = document.createElement('div');
      info.className = 'post-row-info';
      const badges = [];
      if (p.version) badges.push(p.version);
      badges.push(p.kind === 'patch_note' ? 'Patch Note' : 'Announcement');
      if (p.showOnVisit) badges.push('Fresh Visit');
      const strong = document.createElement('strong');
      strong.textContent = p.title;
      const meta = document.createElement('span');
      meta.className = 'card-hint mono';
      meta.textContent = ` · ${badges.join(' · ')} · ${fmtDate(p.publishedAt)}`;
      info.append(strong, meta);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'admin-btn danger sm';
      delBtn.textContent = 'Remove';
      delBtn.addEventListener('click', async () => {
        const r = await apiJson(`${portalBase}/api/posts/${p.id}`, 'DELETE');
        if (r.ok) {
          if (onStatus) onStatus(`Removed post "${p.title}".`);
          refresh();
        }
      });
      row.append(info, delBtn);
      listEl.appendChild(row);
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await apiJson(`${portalBase}/api/posts`, 'POST', {
      kind: kindSel.value,
      version: verInp.value.trim(),
      title: titleInp.value.trim(),
      body: bodyInp.value.trim(),
      showOnVisit: showChk.checked,
    });
    if (!res.ok) {
      if (onStatus) onStatus(res.data?.error || 'Could not publish post.', true);
      return;
    }
    titleInp.value = '';
    bodyInp.value = '';
    if (onStatus) onStatus(`Published "${res.data.post.title}".`);
    refresh();
  });

  refresh();
  return { refresh };
}
