// The owner's sign-in name. It is chosen once at /master/init with the Master Password; until then the
// name is "master". Afterwards the page is gone. scripts/forget-master-name.js opens it again.

import fs from 'node:fs';
import { plainName } from './names.js';
import { readRawBody, redirect, resolveSafeFile, sendBody, sendJson } from './http-utils.js';

const KEY = 'master_name';
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const chosenMasterName = (dbCtx) => dbCtx.stmts.getMeta.get(KEY)?.value ?? null;
export const masterName = (dbCtx) => chosenMasterName(dbCtx) ?? 'master';

// Is this account name in use by the owner, a moderator or an artist?
export const isNameTaken = ({ stmts }, name) => Boolean(
  plainName(name) === stmts.getMeta.get(KEY)?.value || stmts.getUserByUsername.get(name) || stmts.getModeratorByUsername.get(name),
);

export function createMasterInit({ dbCtx, config, auth, adminDir }) {
  function page(req, res, status, message = '', name = '') {
    const file = resolveSafeFile(adminDir, 'master-init.html');
    if (!file) { sendJson(req, res, 404, { error: 'Not found' }); return; }
    const fill = { __ERROR__: escapeHtml(message), __NAME__: escapeHtml(name) };
    const html = fs.readFileSync(file, 'utf8').replace(/__ERROR__|__NAME__/g, (k) => fill[k]);
    sendBody(req, res, status, 'text/html; charset=utf-8', Buffer.from(html, 'utf8'), { 'Cache-Control': 'no-store' }, false);
  }

  return async function handleMasterInit(req, res) {
    if (chosenMasterName(dbCtx)) { redirect(res, '/login'); return; }
    if (req.method === 'GET' || req.method === 'HEAD') { page(req, res, 200); return; }
    if (req.method !== 'POST') { sendJson(req, res, 405, { error: 'Method not allowed' }); return; }
    if (!auth.checkSameOrigin(req)) { sendJson(req, res, 403, { error: 'Origin mismatch' }); return; }

    const form = new URLSearchParams(await readRawBody(req, config.limits.BODY_MAX_BYTES));
    const typed = (form.get('username') ?? '').trim();
    const ipKey = auth.getIpKey(req);
    const proof = auth.checkMasterPassword(form.get('password'), ipKey);
    if (!proof.ok) {
      if (proof.retryAfter) res.setHeader('Retry-After', String(proof.retryAfter));
      const wait = Math.ceil((proof.retryAfter || 0) / 60);
      page(req, res, proof.status, wait ? `Too many tries. Please wait ${wait} minute${wait === 1 ? '' : 's'}.` : 'That is not the Master Password.', typed.slice(0, 32));
      return;
    }
    const name = plainName(typed);
    if (!name) { page(req, res, 400, 'Use 3 to 32 letters, numbers, - or _ for the username.', typed.slice(0, 32)); return; }
    const outcome = dbCtx.tx(() => {
      if (chosenMasterName(dbCtx)) return 'late';
      if (isNameTaken(dbCtx, name)) return 'taken';
      dbCtx.stmts.setMeta.run(KEY, name);
      return 'ok';
    });
    if (outcome === 'late') { redirect(res, '/login'); return; }
    if (outcome === 'taken') { page(req, res, 409, 'That username is already taken.', name); return; }
    auth.createMasterSession(req, res);
    redirect(res, '/master');
  };
}
