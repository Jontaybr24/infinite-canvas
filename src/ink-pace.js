// The ink of the public canvas: a fixed amount per hour for everybody together, shared out among as many as usually
// draw at the same time. Counted are the networks that drew in an hour, over the last seven days; hours in which
// nobody drew do not count. Until there are enough hours to go by, everybody gets the amounts in the config.

const HOUR_MS = 3_600_000;
const known = new WeakMap(); // database -> { hour, limits }

const statements = new WeakMap();
function sqlOf(dbCtx) {
  let s = statements.get(dbCtx);
  if (!s) {
    const { db } = dbCtx;
    statements.set(dbCtx, s = {
      note: db.prepare('INSERT OR IGNORE INTO ink_hours (hour, person) SELECT ?, id FROM people WHERE name = ?'),
      count: db.prepare('SELECT COUNT(*) AS people, COUNT(DISTINCT hour) AS hours FROM ink_hours WHERE hour >= ? AND hour < ?'),
      forget: db.prepare('DELETE FROM ink_hours WHERE hour < ?'),
    });
  }
  return s;
}

// Somebody drew with ink; `ipKey` is in `people` already
export const noteDrawer = (dbCtx, ipKey, nowMs) => { sqlOf(dbCtx).note.run(Math.floor(nowMs / HOUR_MS), ipKey); };

// The limits as they are this hour
export function inkLimits(dbCtx, limits, nowMs) {
  const hour = Math.floor(nowMs / HOUR_MS);
  const old = known.get(dbCtx);
  if (old && old.hour === hour && old.from === limits) return old.limits;
  const sql = sqlOf(dbCtx);
  const first = hour - limits.PACE_HOURS;
  sql.forget.run(first);
  const { people, hours } = sql.count.get(first, hour);
  let now = limits;
  if (hours >= limits.PACE_LEAST_HOURS) {
    const ink = Math.round(Math.max(limits.PACE_MIN_INK, Math.min(limits.PACE_MAX_INK, limits.PACE_ALL_INK / (people / hours))));
    const k = ink / limits.INK_MAX_SESSION;
    now = Object.freeze({
      ...limits, INK_MAX_SESSION: ink, INK_REFILL_PER_SEC: limits.INK_REFILL_PER_SEC * k,
      SESSION_DAY_STROKES: Math.round(limits.SESSION_DAY_STROKES * k), SESSION_DAY_BYTES: Math.round(limits.SESSION_DAY_BYTES * k),
    });
  }
  known.set(dbCtx, { hour, from: limits, limits: now });
  return now;
}
