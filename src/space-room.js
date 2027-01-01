// How much room the spaces of one person may take up. 2 MB are sure for everybody with a space. Beyond that half of
// the room that is not promised to anybody is shared out evenly, so the share gets smaller as more people come. What
// is drawn already is never touched. Who has not been here for 90 days lends out what they do not use.

const DAY_MS = 86_400_000;

export function createRoom(dbCtx) {
  const { db, stmts } = dbCtx;
  const sums = db.prepare(`
    WITH a AS (
      SELECT s.owner_id AS who, SUM(MAX(0, c.total_bytes - s.guest_bytes)) AS used, MAX(COALESCE(u.seen_at, 0), COALESCE(u.created_at, 0)) AS seen
      FROM spaces s JOIN canvases c ON c.id = s.home_id LEFT JOIN users u ON u.id = s.owner_id WHERE s.main_id = ?1 GROUP BY s.owner_id
    )
    SELECT COUNT(*) AS people, COALESCE(SUM(used), 0) AS used, COALESCE(SUM(MAX(used, CASE WHEN seen >= ?3 THEN ?4 ELSE 0 END)), 0) AS promised,
      COALESCE(SUM(CASE WHEN who = ?2 THEN used END), 0) AS mine, COALESCE(MAX(who = ?2), 0) AS here FROM a`);
  const seen = db.prepare('UPDATE users SET seen_at = ? WHERE id = ?');
  const days = new Map(); // user -> the day that was noted last

  const isSiteOwner = (userId) => userId != null && stmts.getMeta.get('staff_account:owner')?.value === String(userId);

  // { mine, allowance, left, used, promised, max }: `left` is what this person may add right now
  function of(mainId, userId, limits, nowMs, unlimited = isSiteOwner(userId)) {
    const max = limits.SPACES_MAX_BYTES, sure = limits.SPACE_SURE_BYTES;
    const s = sums.get(mainId, userId, nowMs - limits.SPACE_QUIET_MS, sure);
    const people = Math.max(1, s.people + (s.here ? 0 : 1));
    const allowance = unlimited ? max : Math.round(Math.min(limits.SPACE_MAX_BYTES, sure + Math.max(0, max - people * sure) / 2 / people));
    const free = Math.max(0, max - s.promised);
    const left = Math.max(0, Math.min(allowance - s.mine, Math.max(0, sure - s.mine) + free));
    return { mine: s.mine, allowance, left, used: s.used, promised: s.promised, max, hasSpaces: s.here === 1 };
  }

  return {
    of,
    // Is there room for somebody's first space, or for one more of theirs?
    hasRoomFor(mainId, userId, limits, nowMs, unlimited) {
      const s = of(mainId, userId, limits, nowMs, unlimited);
      return s.promised + (s.hasSpaces ? 0 : limits.SPACE_SURE_BYTES) <= s.max && s.left > 0;
    },
    saw(userId, nowMs) {
      const day = Math.floor(nowMs / DAY_MS);
      if (days.get(userId) === day) return;
      if (days.size > 5000) days.clear();
      days.set(userId, day);
      seen.run(nowMs, userId);
    },
  };
}
