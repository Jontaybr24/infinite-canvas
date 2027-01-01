// Tells the moderators and the owner about reports: a number in the menu of their open pages, and a notification
// on every device where they asked for it. A device stops getting them when its sign-in ends.

import { readJsonBody, sendJson } from './http-utils.js';
import { arePushKeys, isPushAddress } from './web-push.js';

const PUSH_EVERY_MS = 60_000; // many reports at once make one notification

export function createReportNews({ dbCtx, auth, events, push, nowFn, limits, log = () => {} }) {
  const { db } = dbCtx;
  const sql = {
    // Reports that still have something to look at, each with the big canvas it belongs to
    waiting: db.prepare(`SELECT COALESCE(s.main_id, r.root_id) AS canvas_id FROM drawing_reports r LEFT JOIN spaces s ON s.home_id = r.root_id
      WHERE r.state = 'pending' AND s.removed_at IS NULL AND EXISTS (SELECT 1 FROM drawing_report_marks m JOIN strokes k ON k.id = m.stroke_id
        WHERE m.report_id = r.id AND k.removed_at IS NULL AND k.flag_override IS NOT 'nsfw') ORDER BY r.id`),
    add: db.prepare('INSERT OR REPLACE INTO push_devices (sign_in, endpoint, p256dh, auth, site, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    has: db.prepare('SELECT 1 FROM push_devices WHERE sign_in = ?'),
    remove: db.prepare('DELETE FROM push_devices WHERE sign_in = ?'),
    removeAddress: db.prepare('DELETE FROM push_devices WHERE endpoint = ?'),
    clean: db.prepare('DELETE FROM push_devices WHERE sign_in NOT IN (SELECT token_hash FROM sign_ins)'),
    devices: db.prepare('SELECT * FROM push_devices'),
  };
  let pushedAt = -Infinity;
  let timer = null;
  let told = null; // the number the open pages know

  function waiting() {
    const rows = sql.waiting.all();
    return { reports: rows.length, canvasId: rows.at(-1)?.canvas_id ?? null };
  }
  const pageOf = (home, { canvasId }) => (canvasId == null ? home : `${home}/canvas/${canvasId}#reports`);

  async function pushNow() {
    timer = null;
    const now = waiting();
    if (now.reports === 0) return;
    pushedAt = nowFn();
    sql.clean.run();
    await Promise.all(sql.devices.all().map(async (d) => {
      const home = auth.homeOfSignIn(d.sign_in);
      if (!home) return;
      const result = await push.send(d, { reports: now.reports, url: pageOf(home, now) }, 'reports');
      if (closed) return;
      if (result === 'gone') sql.removeAddress.run(d.endpoint);
      else if (result !== 'sent') log(`A notification was not delivered: ${result}`);
    }));
  }

  let closed = false;
  const news = {
    // For /api/me: what the menu of a signed-in moderator shows
    forStaff(req, staff) {
      const now = waiting();
      return { reports: now.reports, reportsAt: pageOf(staff.home, now), pushKey: push.publicKey, notify: sql.has.get(auth.staffSignIn(req)) !== undefined };
    },

    // The number may have changed; `isNew` when somebody reported something, `alarm` when it is worth a message
    changed(isNew = false, alarm = isNew) {
      const now = waiting();
      if (!isNew && now.reports === told) return;
      told = now.reports;
      events.emitToStaff('reports', { ...now, isNew: alarm });
      if (!alarm || timer || closed || sql.devices.get() === undefined) return;
      timer = setTimeout(() => { pushNow().catch((err) => log(`Notifications failed: ${err.message}`)); }, Math.max(0, pushedAt + PUSH_EVERY_MS - nowFn()));
      timer.unref();
    },

    // POST and DELETE /api/notify: this device wants to be told, or not any more
    async handle(req, res) {
      const signIn = auth.staffSignIn(req);
      if (!signIn) { sendJson(req, res, 404, { error: 'Not found' }); return; }
      if (!auth.checkSameOrigin(req)) { sendJson(req, res, 403, { error: 'Origin mismatch' }); return; }
      if (req.method === 'DELETE') {
        sql.remove.run(signIn);
        sendJson(req, res, 200, { notify: false });
        return;
      }
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      if (!body || !isPushAddress(body.endpoint) || !arePushKeys(body.keys)) {
        sendJson(req, res, 400, { error: 'This browser cannot get notifications from here.' });
        return;
      }
      sql.removeAddress.run(body.endpoint); // the same device, signed in another time
      sql.add.run(signIn, body.endpoint, body.keys.p256dh, body.keys.auth, `https://${new URL(req.headers.origin).host}`, nowFn());
      sendJson(req, res, 201, { notify: true });
    },

    stop() { closed = true; clearTimeout(timer); },
  };
  return news;
}
