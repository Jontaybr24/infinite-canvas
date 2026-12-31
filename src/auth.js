// Master authentication, visitor signed session cookies, IP HMAC, and Origin checks.

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { chosenMasterName, masterName } from './master-init.js';
import { plainName } from './names.js';

const scrypt = promisify(crypto.scrypt); // off the main thread: hashing takes tens of milliseconds
const MAX_KEYS = 5000; // sessions and failed tries kept before the outdated ones are swept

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

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${(await scrypt(password, salt, 32)).toString('hex')}`;
}

// Checked when there is no such account, so the answer takes as long as for a real one.
const NOBODY = `${'0'.repeat(32)}:${'0'.repeat(64)}`;

export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const [salt, hash, ...rest] = stored.split(':');
  if (rest.length > 0 || !/^[0-9a-f]{32}$/.test(salt) || !/^[0-9a-f]{64}$/.test(hash)) return false;
  return crypto.timingSafeEqual(await scrypt(password, salt, 32), Buffer.from(hash, 'hex'));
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
  // Failed tries by network, each kept with the name it was for: getting into one account never
  // forgives failed tries on another. The master password has a list of its own.
  const tries = { master: new Map(), account: new Map(), invite: new Map(), register: new Map() };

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

  function sweep(map, isOld) {
    if (map.size < MAX_KEYS) return;
    for (const [key, value] of map) if (isOld(value)) map.delete(key);
  }

  function recentTries(scope, ipKey, nowMs) {
    const since = nowMs - config.limits.LOGIN_WINDOW_MS;
    const kept = (tries[scope].get(ipKey) || []).filter((t) => t.at > since);
    if (kept.length === 0) tries[scope].delete(ipKey);
    return kept;
  }

  function checkAuthLockout(ipKey, scope = 'invite', max = config.limits.LOGIN_MAX_TRIES) {
    const nowMs = nowFn();
    const recent = recentTries(scope, ipKey, nowMs);
    if (recent.length < max) return { locked: false, retryAfter: 0 };
    const waitMs = recent[recent.length - max].at + config.limits.LOGIN_WINDOW_MS - nowMs;
    return { locked: true, retryAfter: Math.max(1, Math.ceil(waitMs / 1000)) };
  }

  function recordAuthFailure(ipKey, scope = 'invite', name = '') {
    const nowMs = nowFn();
    sweep(tries[scope], (list) => list[list.length - 1].at <= nowMs - config.limits.LOGIN_WINDOW_MS);
    tries[scope].set(ipKey, [...recentTries(scope, ipKey, nowMs), { at: nowMs, name }]);
  }

  function forgiveTries(ipKey, scope, name) {
    const kept = (tries[scope].get(ipKey) || []).filter((t) => t.name !== name);
    if (kept.length > 0) tries[scope].set(ipKey, kept);
    else tries[scope].delete(ipKey);
  }

  const lockedAnswer = (lock) => ({ ok: false, status: 429, error: 'Too many attempts', retryAfter: lock.retryAfter });

  const isMasterPassword = (password) => masterEnabled && typeof password === 'string'
    && crypto.timingSafeEqual(sha256(password), masterDigest);

  function checkMasterPassword(password, ipKey) {
    if (!masterEnabled) return { ok: false, status: 404, error: 'Not found' };
    const lock = checkAuthLockout(ipKey, 'master');
    if (lock.locked) return lockedAnswer(lock);
    if (!isMasterPassword(password)) {
      recordAuthFailure(ipKey, 'master');
      return { ok: false, status: 401, error: 'Wrong password' };
    }
    forgiveTries(ipKey, 'master', '');
    return { ok: true };
  }

  // Password alone, until the owner has chosen a name; then the name is needed here as well.
  function attemptMasterLogin(req, res, password, ipKey, username, dbCtx) {
    const chosen = dbCtx ? chosenMasterName(dbCtx) : null;
    const result = checkMasterPassword(chosen && plainName(username) !== chosen ? null : password, ipKey);
    if (result.ok) createMasterSession(req, res);
    return result;
  }

  function createMasterSession(req, res) {
    const nowMs = nowFn();
    const token = crypto.randomBytes(32).toString('hex');
    const maxAgeSec = Math.floor(config.limits.MASTER_COOKIE_MS / 1000);
    sweep(masterTokens, (expiresAt) => expiresAt <= nowMs);
    masterTokens.set(sha256(token).toString('hex'), nowMs + config.limits.MASTER_COOKIE_MS);
    const secure = isSecureRequest(req, config.trustProxy) ? '; Secure' : '';
    appendSetCookie(
      res,
      `master=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secure}`,
    );
  }

  // Name and password against the owner, the moderators and/or the artists. Tries count before the slow check
  // runs, so sending many at once gives no extra ones.
  async function attemptAccountLogin(req, res, username, password, ipKey, dbCtx, kinds) {
    const lock = checkAuthLockout(ipKey, 'account');
    if (lock.locked) return lockedAnswer(lock);
    const name = plainName(username);
    recordAuthFailure(ipKey, 'account', name || '');
    if (name && kinds.includes('master') && name === masterName(dbCtx)) {
      // The slow check runs here too, so neither time nor lockouts tell which name is the owner's
      await verifyPassword(password, NOBODY);
      if (!isMasterPassword(password)) return { ok: false, status: 401, error: 'Wrong name or password' };
      forgiveTries(ipKey, 'account', name);
      createMasterSession(req, res);
      return { ok: true, kind: 'master' };
    }
    const candidates = [];
    if (name && kinds.includes('mod')) {
      const row = dbCtx.stmts.getModeratorByUsername.get(name);
      if (row && row.revoked_at == null) candidates.push({ kind: 'mod', row });
    }
    if (name && kinds.includes('user')) {
      const row = dbCtx.stmts.getUserByUsername.get(name);
      if (row) candidates.push({ kind: 'user', row });
    }
    if (candidates.length === 0) await verifyPassword(password, NOBODY);
    for (const { kind, row } of candidates) {
      if (!await verifyPassword(password, row.password_hash)) continue;
      forgiveTries(ipKey, 'account', name);
      if (kind === 'mod') {
        createModSession(req, res, row);
        return { ok: true, kind, moderator: { id: row.id, username: row.username } };
      }
      createUserSession(req, res, row);
      return { ok: true, kind, user: formatPublicUser(row) };
    }
    return { ok: false, status: 401, error: 'Wrong name or password' };
  }

  // The one sign-in page. Staff access opens only for an exact plain name together with its password.
  async function signIn(req, res, username, password, ipKey, dbCtx) {
    return attemptAccountLogin(req, res, username, password, ipKey, dbCtx, masterEnabled ? ['master', 'mod', 'user'] : ['user']);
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
    sweep(modTokens, (entry) => entry.expiresAt <= nowMs);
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
    sweep(userTokens, (entry) => entry.expiresAt <= nowMs);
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

  function logoutUser(req, res) {
    const cookies = parseCookies(req);
    const token = cookies.ic_user;
    if (typeof token === 'string' && /^[0-9a-f]{64}$/.test(token)) {
      userTokens.delete(sha256(token).toString('hex'));
    }
    const secure = isSecureRequest(req, config.trustProxy) ? '; Secure' : '';
    appendSetCookie(res, `ic_user=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
  }

  // Name and dashboard of the signed-in owner or moderator, for the menus of the public pages
  function getStaff(req, dbCtx) {
    if (isMaster(req)) return { name: chosenMasterName(dbCtx) || 'Master', home: '/master' };
    const mod = masterEnabled ? getModerator(req, dbCtx) : null;
    return mod ? { name: mod.username, home: '/mod' } : null;
  }

  // The account things on the canvas belong to. The owner and the moderators sign in without an artist account,
  // so they get one of their own the first time they need it (`create`). Nobody can sign in to it, and it shows a
  // public name, never the one they sign in with.
  function getAccount(req, dbCtx, create = false) {
    const user = getUser(req, dbCtx);
    if (user) return user;
    const mod = isMaster(req) ? null : masterEnabled && getModerator(req, dbCtx);
    if (!mod && !isMaster(req)) return null;
    const { stmts } = dbCtx;
    const key = `staff_account:${mod ? mod.id : 'owner'}`;
    let id = Number(stmts.getMeta.get(key)?.value) || null;
    if (!id && create) {
      id = dbCtx.tx(() => {
        const row = stmts.insertUser.run(`~${mod ? mod.id : 'owner'}`, mod ? 'Canvas Team' : 'Infinite Canvas', 'none', 0, nowFn());
        stmts.setMeta.run(key, String(row.lastInsertRowid));
        return Number(row.lastInsertRowid);
      });
    }
    return id ? formatPublicUser(stmts.getUserById.get(id)) : null;
  }

  return {
    masterEnabled,
    getIpKey(req) {
      return hashIp(getClientIp(req, config.trustProxy), secret);
    },
    getOrCreateVisitorSession,
    getOrCreatePainterKey,
    // A visitor's name in the list of reports; without the server's secret it matches nothing else we keep
    getReporterKey: (painterKey) => crypto.createHmac('sha256', secret).update(`report:${painterKey}`).digest('hex').slice(0, 32),
    isMaster,
    attemptMasterLogin,
    checkMasterPassword,
    createMasterSession,
    attemptAccountLogin,
    signIn,
    getStaff,
    formatPublicUser,
    logoutMaster,
    createModSession,
    getModerator,
    logoutMod,
    revokeModSessions,
    createUserSession,
    getUser,
    getAccount,
    logoutUser,
    checkAuthLockout,
    recordAuthFailure,
    checkSameOrigin,
  };
}
