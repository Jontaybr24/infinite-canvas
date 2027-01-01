// Who is signed in: the owner, the moderators and the artists. Each sign-in is a random token in a cookie, and the
// database keeps only its hash, so a restart signs nobody out. A sign-in ends after SIGN_IN_MS without a visit, when
// somebody signs out, when a moderator is revoked, and for the owner as soon as the password is another one.

import crypto from 'node:crypto';

const COOKIES = {
  master: { name: 'master', sameSite: 'Strict' },
  mod: { name: 'mod', sameSite: 'Strict' },
  user: { name: 'ic_user', sameSite: 'Lax' },
};

const hashOf = (token) => crypto.createHash('sha256').update(token).digest('hex');

export function createSignIns({ db, limits, nowFn, readCookies, setCookie }) {
  const sql = {
    add: db.prepare('INSERT INTO sign_ins (token_hash, kind, who, expires_at) VALUES (?, ?, ?, ?)'),
    get: db.prepare('SELECT who, expires_at FROM sign_ins WHERE token_hash = ? AND kind = ?'),
    extend: db.prepare('UPDATE sign_ins SET expires_at = ? WHERE token_hash = ?'),
    remove: db.prepare('DELETE FROM sign_ins WHERE token_hash = ?'),
    removeAll: db.prepare('DELETE FROM sign_ins WHERE kind = ? AND who = ?'),
    byHash: db.prepare('SELECT kind, who FROM sign_ins WHERE token_hash = ? AND expires_at > ?'),
    removeOld: db.prepare('DELETE FROM sign_ins WHERE expires_at <= ?'),
  };

  function tokenOf(req, kind) {
    const token = readCookies(req)[COOKIES[kind].name];
    return typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) ? token : null;
  }

  function send(req, res, kind, token, ms) {
    const { name, sameSite } = COOKIES[kind];
    setCookie(req, res, `${name}=${token}; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=${Math.floor(ms / 1000)}`);
  }

  function find(req, kind) {
    const token = tokenOf(req, kind);
    if (!token) return null;
    const row = sql.get.get(hashOf(token), kind);
    return row && row.expires_at > nowFn() ? { token, who: row.who, expiresAt: row.expires_at } : null;
  }

  return {
    start(req, res, kind, who) {
      const nowMs = nowFn();
      const token = crypto.randomBytes(32).toString('hex');
      sql.removeOld.run(nowMs);
      sql.add.run(hashOf(token), kind, String(who), nowMs + limits.SIGN_IN_MS);
      send(req, res, kind, token, limits.SIGN_IN_MS);
    },

    who: (req, kind) => find(req, kind)?.who ?? null,

    // The name of a sign-in in the database, and what it is, for things that last as long as it does
    idOf: (req, kind) => { const found = find(req, kind); return found && hashOf(found.token); },
    byId: (id) => sql.byHash.get(id, nowFn()) ?? null,

    // Called when a page opens: whoever keeps coming back stays signed in. Writes at most once a day.
    keep(req, res, kind) {
      const found = find(req, kind);
      const expiresAt = nowFn() + limits.SIGN_IN_MS;
      if (!found || expiresAt - found.expiresAt < limits.SIGN_IN_RENEW_MS) return;
      sql.extend.run(expiresAt, hashOf(found.token));
      send(req, res, kind, found.token, limits.SIGN_IN_MS);
    },

    stop(req, res, kind) {
      const token = tokenOf(req, kind);
      if (token) sql.remove.run(hashOf(token));
      send(req, res, kind, '', 0);
    },

    stopAll: (kind, who) => sql.removeAll.run(kind, String(who)),
  };
}
