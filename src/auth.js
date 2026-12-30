// Master authentication, visitor signed session cookies, IP HMAC, and Origin checks.

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export function loadOrCreateSecret(dataDir) {
  if (!dataDir || dataDir === ':memory:') {
    return crypto.randomBytes(32);
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, 'secret.key');
  try {
    const raw = fs.readFileSync(keyPath, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  } catch {
    // create new key below
  }
  const buf = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, buf.toString('hex') + '\n', { mode: 0o600 });
  return buf;
}

export function getClientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
  }
  return req.socket?.remoteAddress || '0.0.0.0';
}

export function isSecureRequest(req, trustProxy) {
  if (req.socket?.encrypted) return true;
  if (trustProxy) {
    const xfp = req.headers['x-forwarded-proto'];
    if (typeof xfp === 'string') {
      const last = xfp.split(',').pop().trim().toLowerCase();
      if (last === 'https') return true;
    }
  }
  return false;
}

function expandIpv6Groups(raw) {
  let addr = raw.toLowerCase();
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);

  // Convert trailing embedded IPv4 (e.g. ::ffff:1.2.3.4) to two 16-bit hex groups
  const lastColon = addr.lastIndexOf(':');
  if (lastColon >= 0 && addr.slice(lastColon + 1).includes('.')) {
    const v4 = addr.slice(lastColon + 1);
    if (!net.isIPv4(v4)) return null;
    const oct = v4.split('.').map(Number);
    const hi = ((oct[0] << 8) | oct[1]).toString(16);
    const lo = ((oct[2] << 8) | oct[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;
  const groups = [...left, ...new Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;
  const out = new Array(8);
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(groups[i])) return null;
    out[i] = parseInt(groups[i], 16);
  }
  return out;
}

export function normalizeIpForKey(rawIp) {
  let ip = String(rawIp || '0.0.0.0').trim().toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  if (net.isIPv4(ip)) return ip;

  const groups = expandIpv6Groups(ip);
  if (!groups) return ip;

  // Treat IPv4-mapped IPv6 (::ffff:a.b.c.d) identically to canonical IPv4
  if (
    groups[0] === 0 && groups[1] === 0 && groups[2] === 0
    && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff
  ) {
    return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  }

  // Key IPv6 clients by their /64 network prefix so address rotation inside /64 shares limits & lockouts
  return `${groups[0].toString(16)}:${groups[1].toString(16)}:${groups[2].toString(16)}:${groups[3].toString(16)}::/64`;
}

export function hashIp(ip, secret) {
  return crypto.createHmac('sha256', secret).update(normalizeIpForKey(ip)).digest('hex');
}

export function parseCookies(req) {
  const header = req.headers.cookie;
  const out = Object.create(null);
  if (!header || typeof header !== 'string') return out;
  const pairs = header.split(';');
  for (let i = 0; i < pairs.length; i++) {
    const idx = pairs[i].indexOf('=');
    if (idx <= 0) continue;
    const key = pairs[i].slice(0, idx).trim();
    const val = pairs[i].slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function sha256(str) {
  return crypto.createHash('sha256').update(str).digest();
}

export function hashInviteToken(token) {
  return sha256(String(token)).toString('hex');
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split(':');
  if (parts.length !== 2 || !/^[0-9a-f]{32}$/.test(parts[0]) || !/^[0-9a-f]{64}$/.test(parts[1])) {
    return false;
  }
  const derived = crypto.scryptSync(password, parts[0], 32);
  const expected = Buffer.from(parts[1], 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function signSessionId(id, secret) {
  return crypto.createHmac('sha256', secret).update(id).digest('hex').slice(0, 32);
}

function verifySignedSession(cookieVal, secret) {
  if (typeof cookieVal !== 'string') return null;
  const dot = cookieVal.indexOf('.');
  if (dot <= 0) return null;
  const id = cookieVal.slice(0, dot);
  const sig = cookieVal.slice(dot + 1);
  if (!/^[0-9a-f]{32}$/.test(id) || !/^[0-9a-f]{32}$/.test(sig)) return null;
  const expected = signSessionId(id, secret);
  if (!crypto.timingSafeEqual(Buffer.from(sig, 'utf8'), Buffer.from(expected, 'utf8'))) {
    return null;
  }
  return id;
}

export function checkSameOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (typeof origin !== 'string' || typeof host !== 'string' || !origin || !host) {
    return false;
  }
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return url.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export function createAuth(config, nowFn) {
  const secret = loadOrCreateSecret(config.dataDir);
  const masterEnabled = config.masterPassword.length > 0;
  const masterDigest = masterEnabled ? sha256(config.masterPassword) : null;
  const masterTokens = new Map(); // sha256Hex -> expiresAt
  const modTokens = new Map(); // sha256Hex -> { modId, username, expiresAt }
  const userTokens = new Map(); // sha256Hex -> { userId, expiresAt }
  // Isolate lockout buckets per portal so no portal can ever reset another's lockout
  const failedLogins = {
    master: new Map(), // ipKey -> number[]
    mod: new Map(),    // ipKey -> number[]
    invite: new Map(), // ipKey -> number[]
    user: new Map(),   // ipKey -> number[]
  };

  function appendSetCookie(res, cookieStr) {
    const prev = res.getHeader('Set-Cookie');
    if (!prev) res.setHeader('Set-Cookie', [cookieStr]);
    else if (Array.isArray(prev)) res.setHeader('Set-Cookie', [...prev, cookieStr]);
    else res.setHeader('Set-Cookie', [String(prev), cookieStr]);
  }

  function getOrCreateVisitorSession(req, res) {
    const cookies = parseCookies(req);
    const existing = verifySignedSession(cookies.sid, secret);
    if (existing) return existing;
    const id = crypto.randomBytes(16).toString('hex');
    const sig = signSessionId(id, secret);
    const secure = isSecureRequest(req, config.trustProxy) ? '; Secure' : '';
    appendSetCookie(
      res,
      `sid=${id}.${sig}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${secure}`,
    );
    return id;
  }

  function getOrCreatePainterKey(req, res) {
    const cookies = parseCookies(req);
    let pid = verifySignedSession(cookies.pid, secret);
    if (!pid && res) {
      pid = crypto.randomBytes(16).toString('hex');
      const sig = signSessionId(pid, secret);
      const secure = isSecureRequest(req, config.trustProxy) ? '; Secure' : '';
      appendSetCookie(
        res,
        `pid=${pid}.${sig}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${secure}`,
      );
    }
    if (!pid) {
      const sid = verifySignedSession(cookies.sid, secret);
      if (sid) return crypto.createHmac('sha256', secret).update(`sess:${sid}`).digest('hex').slice(0, 32);
      return null;
    }
    return crypto.createHmac('sha256', secret).update(`painter:${pid}`).digest('hex').slice(0, 32);
  }

  function isMaster(req) {
    if (!masterEnabled) return false;
    const cookies = parseCookies(req);
    const token = cookies.master;
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return false;
    const hash = sha256(token).toString('hex');
    const exp = masterTokens.get(hash);
    if (!exp) return false;
    if (nowFn() >= exp) {
      masterTokens.delete(hash);
      return false;
    }
    return true;
  }

  function pruneFailed(scope, ipKey, nowMs) {
    const bucket = failedLogins[scope];
    const list = bucket.get(ipKey);
    if (!list) return [];
    const cutoff = nowMs - config.limits.LOGIN_WINDOW_MS;
    const kept = list.filter((ts) => ts > cutoff);
    if (kept.length === 0) bucket.delete(ipKey);
    else bucket.set(ipKey, kept);
    return kept;
  }

  function attemptMasterLogin(req, res, password, ipKey) {
    if (!masterEnabled) return { ok: false, status: 404, error: 'Not found' };
    const nowMs = nowFn();
    const attempts = pruneFailed('master', ipKey, nowMs);
    if (attempts.length >= config.limits.LOGIN_MAX_TRIES) {
      const oldest = attempts[0];
      const retryAfter = Math.max(
        1,
        Math.ceil((oldest + config.limits.LOGIN_WINDOW_MS - nowMs) / 1000),
      );
      return { ok: false, status: 429, error: 'Too many attempts', retryAfter };
    }

    const candidate = typeof password === 'string' ? sha256(password) : sha256('');
    const match = typeof password === 'string'
      && crypto.timingSafeEqual(candidate, masterDigest);

    if (!match) {
      attempts.push(nowMs);
      failedLogins.master.set(ipKey, attempts);
      return { ok: false, status: 401, error: 'Wrong password' };
    }

    failedLogins.master.delete(ipKey);
    const token = crypto.randomBytes(32).toString('hex');
    const hash = sha256(token).toString('hex');
    const maxAgeSec = Math.floor(config.limits.MASTER_COOKIE_MS / 1000);
    masterTokens.set(hash, nowMs + config.limits.MASTER_COOKIE_MS);
    const secure = isSecureRequest(req, config.trustProxy) ? '; Secure' : '';
    appendSetCookie(
      res,
      `master=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secure}`,
    );
    return { ok: true };
  }

  function logoutMaster(req, res) {
    const cookies = parseCookies(req);
    const token = cookies.master;
    if (typeof token === 'string' && /^[0-9a-f]{64}$/.test(token)) {
      masterTokens.delete(sha256(token).toString('hex'));
    }
    const secure = isSecureRequest(req, config.trustProxy) ? '; Secure' : '';
    appendSetCookie(
      res,
      `master=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`,
    );
  }

  function createModSession(req, res, modRow) {
    const nowMs = nowFn();
    const token = crypto.randomBytes(32).toString('hex');
    const hash = sha256(token).toString('hex');
    const maxAgeSec = Math.floor(config.limits.MASTER_COOKIE_MS / 1000);
    modTokens.set(hash, {
      modId: modRow.id,
      username: modRow.username,
      expiresAt: nowMs + config.limits.MASTER_COOKIE_MS,
    });
    const secure = isSecureRequest(req, config.trustProxy) ? '; Secure' : '';
    appendSetCookie(
      res,
      `mod=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secure}`,
    );
  }

  function getModerator(req, dbCtx) {
    const cookies = parseCookies(req);
    const token = cookies.mod;
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
    const hash = sha256(token).toString('hex');
    const entry = modTokens.get(hash);
    if (!entry) return null;
    if (nowFn() >= entry.expiresAt) {
      modTokens.delete(hash);
      return null;
    }
    if (dbCtx) {
      const row = dbCtx.stmts.getModeratorById.get(entry.modId);
      if (!row || row.revoked_at != null) {
        modTokens.delete(hash);
        return null;
      }
      return { id: row.id, username: row.username };
    }
    return { id: entry.modId, username: entry.username };
  }

  function attemptModLogin(req, res, username, password, ipKey, dbCtx) {
    const nowMs = nowFn();
    const attempts = pruneFailed('mod', ipKey, nowMs);
    if (attempts.length >= config.limits.LOGIN_MAX_TRIES) {
      const oldest = attempts[0];
      const retryAfter = Math.max(
        1,
        Math.ceil((oldest + config.limits.LOGIN_WINDOW_MS - nowMs) / 1000),
      );
      return { ok: false, status: 429, error: 'Too many attempts', retryAfter };
    }

    const cleanUser = typeof username === 'string' ? username.trim() : '';
    const row = cleanUser ? dbCtx.stmts.getModeratorByUsername.get(cleanUser) : null;
    const valid = Boolean(row && row.revoked_at == null && verifyPassword(password, row.password_hash));

    if (!valid) {
      attempts.push(nowMs);
      failedLogins.mod.set(ipKey, attempts);
      return { ok: false, status: 401, error: 'Invalid credentials' };
    }

    failedLogins.mod.delete(ipKey);
    createModSession(req, res, row);
    return { ok: true, moderator: { id: row.id, username: row.username } };
  }

  function logoutMod(req, res) {
    const cookies = parseCookies(req);
    const token = cookies.mod;
    if (typeof token === 'string' && /^[0-9a-f]{64}$/.test(token)) {
      modTokens.delete(sha256(token).toString('hex'));
    }
    const secure = isSecureRequest(req, config.trustProxy) ? '; Secure' : '';
    appendSetCookie(
      res,
      `mod=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`,
    );
  }

  function revokeModSessions(modId) {
    for (const [hash, entry] of modTokens) {
      if (entry.modId === modId) modTokens.delete(hash);
    }
  }

  const USER_SESSION_MS = 7 * 24 * 3600_000;

  function formatPublicUser(row) {
    if (!row) return null;
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name || row.username,
      signArt: Boolean(row.sign_art),
      createdAt: row.created_at,
    };
  }

  function createUserSession(req, res, userRow) {
    const nowMs = nowFn();
    const token = crypto.randomBytes(32).toString('hex');
    const hash = sha256(token).toString('hex');
    userTokens.set(hash, { userId: userRow.id, expiresAt: nowMs + USER_SESSION_MS });
    const secure = isSecureRequest(req, config.trustProxy) ? '; Secure' : '';
    appendSetCookie(
      res,
      `ic_user=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(USER_SESSION_MS / 1000)}${secure}`,
    );
  }

  function getUser(req, dbCtx) {
    const cookies = parseCookies(req);
    const token = cookies.ic_user;
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
    const hash = sha256(token).toString('hex');
    const entry = userTokens.get(hash);
    if (!entry) return null;
    if (nowFn() >= entry.expiresAt) {
      userTokens.delete(hash);
      return null;
    }
    if (!dbCtx) return { id: entry.userId };
    const row = dbCtx.stmts.getUserById.get(entry.userId);
    if (!row) {
      userTokens.delete(hash);
      return null;
    }
    return formatPublicUser(row);
  }

  function attemptUserLogin(req, res, username, password, ipKey, dbCtx) {
    const nowMs = nowFn();
    const attempts = pruneFailed('user', ipKey, nowMs);
    if (attempts.length >= config.limits.LOGIN_MAX_TRIES) {
      const oldest = attempts[0];
      const retryAfter = Math.max(1, Math.ceil((oldest + config.limits.LOGIN_WINDOW_MS - nowMs) / 1000));
      return { ok: false, status: 429, error: 'Too many attempts', retryAfter };
    }
    const cleanUser = typeof username === 'string' ? username.trim() : '';
    const row = cleanUser ? dbCtx.stmts.getUserByUsername.get(cleanUser) : null;
    const valid = Boolean(row && verifyPassword(password, row.password_hash));
    if (!valid) {
      attempts.push(nowMs);
      failedLogins.user.set(ipKey, attempts);
      return { ok: false, status: 401, error: 'Invalid username or password' };
    }
    failedLogins.user.delete(ipKey);
    createUserSession(req, res, row);
    return { ok: true, user: formatPublicUser(row) };
  }

  function logoutUser(req, res) {
    const cookies = parseCookies(req);
    const token = cookies.ic_user;
    if (typeof token === 'string' && /^[0-9a-f]{64}$/.test(token)) {
      userTokens.delete(sha256(token).toString('hex'));
    }
    const secure = isSecureRequest(req, config.trustProxy) ? '; Secure' : '';
    appendSetCookie(res, `ic_user=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
  }

  function checkAuthLockout(ipKey, scope = 'invite') {
    const nowMs = nowFn();
    const attempts = pruneFailed(scope, ipKey, nowMs);
    if (attempts.length >= config.limits.LOGIN_MAX_TRIES) {
      const oldest = attempts[0];
      const retryAfter = Math.max(
        1,
        Math.ceil((oldest + config.limits.LOGIN_WINDOW_MS - nowMs) / 1000),
      );
      return { locked: true, retryAfter };
    }
    return { locked: false, retryAfter: 0 };
  }

  function recordAuthFailure(ipKey, scope = 'invite') {
    const nowMs = nowFn();
    const attempts = pruneFailed(scope, ipKey, nowMs);
    attempts.push(nowMs);
    failedLogins[scope].set(ipKey, attempts);
  }

  function clearAuthFailures(ipKey, scope = 'invite') {
    failedLogins[scope].delete(ipKey);
  }

  return {
    masterEnabled,
    getIpKey(req) {
      return hashIp(getClientIp(req, config.trustProxy), secret);
    },
    getOrCreateVisitorSession,
    getOrCreatePainterKey,
    isMaster,
    attemptMasterLogin,
    logoutMaster,
    createModSession,
    getModerator,
    attemptModLogin,
    logoutMod,
    revokeModSessions,
    createUserSession,
    getUser,
    attemptUserLogin,
    logoutUser,
    checkAuthLockout,
    recordAuthFailure,
    clearAuthFailures,
    checkSameOrigin,
  };
}
