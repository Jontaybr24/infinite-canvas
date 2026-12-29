// Master authentication, visitor signed session cookies, IP HMAC, and Origin checks.

import crypto from 'node:crypto';
import fs from 'node:fs';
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

export function hashIp(ip, secret) {
  return crypto.createHmac('sha256', secret).update(String(ip)).digest('hex');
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
  const failedLogins = new Map(); // ipKey -> number[] timestamps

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

  function pruneFailed(ipKey, nowMs) {
    const list = failedLogins.get(ipKey);
    if (!list) return [];
    const cutoff = nowMs - config.limits.LOGIN_WINDOW_MS;
    const kept = list.filter((ts) => ts > cutoff);
    if (kept.length === 0) failedLogins.delete(ipKey);
    else failedLogins.set(ipKey, kept);
    return kept;
  }

  function attemptMasterLogin(req, res, password, ipKey) {
    if (!masterEnabled) return { ok: false, status: 404, error: 'Not found' };
    const nowMs = nowFn();
    const attempts = pruneFailed(ipKey, nowMs);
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
      failedLogins.set(ipKey, attempts);
      return { ok: false, status: 401, error: 'Wrong password' };
    }

    failedLogins.delete(ipKey);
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

  return {
    masterEnabled,
    getIpKey(req) {
      return hashIp(getClientIp(req, config.trustProxy), secret);
    },
    getOrCreateVisitorSession,
    isMaster,
    attemptMasterLogin,
    logoutMaster,
    checkSameOrigin,
  };
}
