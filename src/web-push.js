// Notifications to phones and computers (Web Push) without a library: RFC 8291 seals the text so that only the
// browser it is for can read it, and RFC 8292 signs the request as coming from this server.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const HOSTS = ['fcm.googleapis.com', 'push.apple.com', 'push.services.mozilla.com', 'notify.windows.com'];
const TTL_S = 24 * 3600;
const TIMEOUT_MS = 10_000;

const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const hkdf = (key, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, n));

// The browser's own push service only, so that nobody can make this server call an address of their choice
export function isPushAddress(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  let url;
  try { url = new URL(endpoint); } catch { return false; }
  return url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === ''
    && HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
}

// The browser's public key and its secret: a point on the curve and 16 bytes
export function arePushKeys(keys) {
  if (!keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string' || keys.p256dh.length > 100 || keys.auth.length > 40) return false;
  if (Buffer.from(keys.auth, 'base64url').length !== 16) return false;
  try {
    const probe = crypto.createECDH('prime256v1');
    probe.generateKeys();
    probe.computeSecret(Buffer.from(keys.p256dh, 'base64url'));
    return Buffer.from(keys.p256dh, 'base64url').length === 65;
  } catch { return false; }
}

export function seal(text, keys, { salt = crypto.randomBytes(16), privateKey = null } = {}) {
  const mine = crypto.createECDH('prime256v1');
  if (privateKey) mine.setPrivateKey(privateKey); else mine.generateKeys();
  const theirs = Buffer.from(keys.p256dh, 'base64url');
  const own = mine.getPublicKey();
  const secret = hkdf(mine.computeSecret(theirs), Buffer.from(keys.auth, 'base64url'),
    Buffer.concat([Buffer.from('WebPush: info\0'), theirs, own]), 32);
  const cipher = crypto.createCipheriv('aes-128-gcm',
    hkdf(secret, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(secret, salt, 'Content-Encoding: nonce\0', 12));
  const sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([salt, Buffer.from([0, 0, 16, 0, own.length]), own, sealed]);
}

// The key pair of this server. Browsers tie a subscription to it, so it has to stay the same.
function loadKeys(dataDir) {
  const file = dataDir && dataDir !== ':memory:' ? path.join(dataDir, 'push.key') : null;
  if (file && fs.existsSync(file)) return crypto.createPrivateKey(fs.readFileSync(file));
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  if (file) fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  return privateKey;
}

export function createWebPush({ dataDir, nowFn, fetchFn = fetch }) {
  let key = null;
  let publicKey = '';
  function keys() {
    if (!key) {
      key = loadKeys(dataDir);
      const { x, y } = crypto.createPublicKey(key).export({ format: 'jwk' });
      publicKey = b64(Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]));
    }
    return key;
  }

  function signature(endpoint, site) {
    const part = (o) => b64(JSON.stringify(o));
    const claims = { aud: new URL(endpoint).origin, exp: Math.floor(nowFn() / 1000) + 12 * 3600, sub: site };
    const text = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`;
    return `vapid t=${text}.${b64(crypto.sign('sha256', Buffer.from(text), { key: keys(), dsaEncoding: 'ieee-p1363' }))}, k=${publicKey}`;
  }

  return {
    get publicKey() { keys(); return publicKey; },

    // 'sent', 'gone' when the browser does not want it any more, or what went wrong
    async send({ endpoint, p256dh, auth, site }, message, topic) {
      if (!isPushAddress(endpoint)) return 'gone';
      try {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            Authorization: signature(endpoint, site),
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: String(TTL_S),
            Urgency: 'high',
            Topic: topic, // a newer one takes the place of one that was not delivered yet
          },
          body: seal(JSON.stringify(message), { p256dh, auth }),
        });
        await res.body?.cancel();
        return res.ok ? 'sent' : res.status === 404 || res.status === 410 ? 'gone' : `status ${res.status}`;
      } catch (err) { return err.cause?.code || err.name; }
    },
  };
}
