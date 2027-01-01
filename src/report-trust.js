// Whose reports are worth a moderator's time. Nobody is asked or told anything: who reports real things never meets
// a limit, and who keeps reporting drawings that moderators find nothing wrong with is heard less and less.
//
// - Answers are counted per visitor and, more patiently, per network, because a visitor is only a cookie.
//   Both are kept as keyed hashes and fade: an answer counts half after HALF_MS, and is deleted after KEEP_MS.
// - Somebody in doubt still gets a few reports a day through, without a notification. The others are thanked as
//   always and go nowhere. One right report weighs as much as four wrong ones, so doubt ends by itself.
// - A burst of reports by one visitor makes only a few notifications; all of them are in the list.

import { createRateLimiter } from './budget.js';

const DAY_MS = 24 * 3600_000;
const HALF_MS = 30 * DAY_MS;
const KEEP_MS = 180 * DAY_MS;
const WRONG_PER_RIGHT = 4;

export function createReportTrust({ db }, limits) {
  const sql = {
    get: db.prepare('SELECT good, bad, at FROM report_trust WHERE who = ?'),
    set: db.prepare('INSERT OR REPLACE INTO report_trust (who, good, bad, at) VALUES (?, ?, ?, ?)'),
    clean: db.prepare('DELETE FROM report_trust WHERE at < ?'),
  };
  const perTime = (n, ms) => createRateLimiter({ ...limits, RATE_BURST: n, RATE_PER_SEC: n / (ms / 1000) });
  const few = perTime(limits.REPORTS_IN_DOUBT_PER_DAY, DAY_MS);
  const alarms = perTime(limits.REPORT_ALARMS_PER_HOUR, 3600_000);

  function record(who, nowMs) {
    const row = sql.get.get(who);
    if (!row) return { good: 0, bad: 0 };
    const left = 0.5 ** (Math.max(0, nowMs - row.at) / HALF_MS);
    return { good: row.good * left, bad: row.bad * left };
  }
  const isDoubted = (who, least, nowMs) => {
    const { good, bad } = record(who, nowMs);
    return bad >= least - 0.5 && bad > good * WRONG_PER_RIGHT; // a little less than `least`, as they fade from the first day
  };

  return {
    // What to do with a report: 'tell' the moderators, only 'list' it, or 'drop' it
    weigh({ person, net }, nowMs) {
      const doubted = isDoubted(person, limits.REPORT_DOUBT_AFTER, nowMs)
        || isDoubted(net, limits.REPORT_DOUBT_AFTER * limits.IP_MULTIPLIER, nowMs);
      if (doubted) return few.consume(person, net, nowMs).ok ? 'list' : 'drop';
      return 'tell';
    },
    mayAlarm: ({ person, net }, nowMs) => alarms.consume(person, net, nowMs).ok,

    // A moderator answered a report of these people
    learn(people, wasRight, nowMs) {
      sql.clean.run(nowMs - KEEP_MS);
      for (const who of new Set(people.flatMap((p) => [p.person, p.net]).filter(Boolean))) {
        const { good, bad } = record(who, nowMs);
        sql.set.run(who, good + (wasRight ? 1 : 0), bad + (wasRight ? 0 : 1), nowMs);
      }
    },
  };
}
