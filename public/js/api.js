// One request to the server. { ok, status, data }, never an error; status 0 is no connection.

export async function api(method, path, body) {
  const res = await fetch(path, {
    method, credentials: 'same-origin', ...(method === 'POST' || body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) } : {}),
  }).catch(() => null);
  return { ok: Boolean(res && res.ok), status: res ? res.status : 0, data: res ? await res.json().catch(() => null) : null };
}
