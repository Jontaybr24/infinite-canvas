// Session and IP ink tanks, daily stroke/byte budgets, and burst rate limiter.

export function utcDayString(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function secondsUntilNextUtcDay(nowMs) {
  const d = new Date(nowMs);
  const nextMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(1, Math.ceil((nextMidnight - nowMs) / 1000));
}

function readBucket(stmts, key, maxInk, refillPerSec, nowMs) {
  const today = utcDayString(nowMs);
  const row = stmts.getBudget.get(key);
  if (!row) {
    return {
      inkLeft: maxInk,
      inkAt: nowMs,
      day: today,
      dayStrokes: 0,
      dayBytes: 0,
    };
  }
  const elapsedSec = Math.max(0, (nowMs - row.ink_at) / 1000);
  const inkLeft = Math.min(maxInk, row.ink_left + elapsedSec * refillPerSec);
  const sameDay = row.day === today;
  return {
    inkLeft,
    inkAt: nowMs,
    day: today,
    dayStrokes: sameDay ? row.day_strokes : 0,
    dayBytes: sameDay ? row.day_bytes : 0,
  };
}

export function getBudgetSnapshot(dbCtx, sessionId, ipKey, nowMs, isMaster, limits) {
  const sMaxInk = limits.INK_MAX_SESSION;
  const sRefill = limits.INK_REFILL_PER_SEC;
  const sMaxStrokes = limits.SESSION_DAY_STROKES;
  const sMaxBytes = limits.SESSION_DAY_BYTES;

  if (isMaster) {
    return {
      ink: sMaxInk,
      inkMax: sMaxInk,
      refillPerSec: sRefill,
      strokesLeft: sMaxStrokes,
      bytesLeft: sMaxBytes,
    };
  }

  const mult = limits.IP_MULTIPLIER;
  const s = readBucket(dbCtx.stmts, `s:${sessionId}`, sMaxInk, sRefill, nowMs);
  const ip = readBucket(dbCtx.stmts, `i:${ipKey}`, sMaxInk * mult, sRefill * mult, nowMs);

  const strokesLeft = Math.max(0, Math.min(
    sMaxStrokes - s.dayStrokes,
    sMaxStrokes * mult - ip.dayStrokes,
  ));
  const bytesLeft = Math.max(0, Math.min(
    sMaxBytes - s.dayBytes,
    sMaxBytes * mult - ip.dayBytes,
  ));
  const ink = Math.max(0, Math.min(s.inkLeft, ip.inkLeft));

  return {
    ink: Math.round(ink),
    inkMax: sMaxInk,
    refillPerSec: sRefill,
    strokesLeft,
    bytesLeft,
  };
}

// Evaluates whether both session and IP budgets can pay for (inkCost, strokeBytes).
// Does NOT mutate DB until commitBudget is called.
export function evaluateBudget(dbCtx, sessionId, ipKey, inkCost, strokeBytes, nowMs, limits) {
  const mult = limits.IP_MULTIPLIER;
  const sMaxInk = limits.INK_MAX_SESSION;
  const sRefill = limits.INK_REFILL_PER_SEC;
  const sMaxStrokes = limits.SESSION_DAY_STROKES;
  const sMaxBytes = limits.SESSION_DAY_BYTES;

  const s = readBucket(dbCtx.stmts, `s:${sessionId}`, sMaxInk, sRefill, nowMs);
  const ip = readBucket(dbCtx.stmts, `i:${ipKey}`, sMaxInk * mult, sRefill * mult, nowMs);

  if (s.dayStrokes + 1 > sMaxStrokes || ip.dayStrokes + 1 > sMaxStrokes * mult) {
    return { ok: false, reason: 'day_strokes', retryAfter: secondsUntilNextUtcDay(nowMs) };
  }
  if (s.dayBytes + strokeBytes > sMaxBytes || ip.dayBytes + strokeBytes > sMaxBytes * mult) {
    return { ok: false, reason: 'day_bytes', retryAfter: secondsUntilNextUtcDay(nowMs) };
  }
  if (s.inkLeft < inkCost) {
    const retryAfter = Math.max(1, Math.ceil((inkCost - s.inkLeft) / sRefill));
    return { ok: false, reason: 'ink', retryAfter };
  }
  if (ip.inkLeft < inkCost) {
    const retryAfter = Math.max(1, Math.ceil((inkCost - ip.inkLeft) / (sRefill * mult)));
    return { ok: false, reason: 'ink', retryAfter };
  }

  return {
    ok: true,
    nextSession: {
      key: `s:${sessionId}`,
      inkLeft: s.inkLeft - inkCost,
      inkAt: nowMs,
      day: s.day,
      dayStrokes: s.dayStrokes + 1,
      dayBytes: s.dayBytes + strokeBytes,
    },
    nextIp: {
      key: `i:${ipKey}`,
      inkLeft: ip.inkLeft - inkCost,
      inkAt: nowMs,
      day: ip.day,
      dayStrokes: ip.dayStrokes + 1,
      dayBytes: ip.dayBytes + strokeBytes,
    },
  };
}

export function commitBudget(dbCtx, plan) {
  const { nextSession: s, nextIp: ip } = plan;
  dbCtx.stmts.upsertBudget.run(s.key, s.inkLeft, s.inkAt, s.day, s.dayStrokes, s.dayBytes);
  dbCtx.stmts.upsertBudget.run(ip.key, ip.inkLeft, ip.inkAt, ip.day, ip.dayStrokes, ip.dayBytes);
}

export function refundBudgetInk(dbCtx, sessionId, ipKey, inkAmount, nowMs, limits) {
  if (!(inkAmount > 0)) return;
  const mult = limits.IP_MULTIPLIER;
  const sMaxInk = limits.INK_MAX_SESSION;
  const sRefill = limits.INK_REFILL_PER_SEC;

  if (dbCtx.stmts.getBudget.get(`s:${sessionId}`)) {
    const s = readBucket(dbCtx.stmts, `s:${sessionId}`, sMaxInk, sRefill, nowMs);
    const nextInk = Math.min(sMaxInk, s.inkLeft + inkAmount);
    dbCtx.stmts.upsertBudget.run(`s:${sessionId}`, nextInk, nowMs, s.day, s.dayStrokes, s.dayBytes);
  }
  if (dbCtx.stmts.getBudget.get(`i:${ipKey}`)) {
    const ip = readBucket(dbCtx.stmts, `i:${ipKey}`, sMaxInk * mult, sRefill * mult, nowMs);
    const nextInk = Math.min(sMaxInk * mult, ip.inkLeft + inkAmount);
    dbCtx.stmts.upsertBudget.run(`i:${ipKey}`, nextInk, nowMs, ip.day, ip.dayStrokes, ip.dayBytes);
  }
}

// In-memory token bucket for stroke rate limiting (4/s, burst 10 for session; 3x for IP).
export function createRateLimiter(limits) {
  const buckets = new Map();
  let lastPrune = 0;
  const keepMs = Math.max(120_000, (limits.RATE_BURST / limits.RATE_PER_SEC) * 1000); // until surely full again

  function checkOne(key, rate, burst, nowMs) {
    let b = buckets.get(key);
    if (!b) {
      b = { tokens: burst, at: nowMs };
      buckets.set(key, b);
    } else {
      const elapsedSec = Math.max(0, (nowMs - b.at) / 1000);
      b.tokens = Math.min(burst, b.tokens + elapsedSec * rate);
      b.at = nowMs;
    }
    if (b.tokens < 1) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil((1 - b.tokens) / rate)) };
    }
    return { ok: true, bucket: b };
  }

  function prune(nowMs) {
    if (nowMs - lastPrune < 60_000) return;
    lastPrune = nowMs;
    for (const [k, b] of buckets) {
      if (nowMs - b.at > keepMs) buckets.delete(k);
    }
  }

  return {
    consume(sessionId, ipKey, nowMs) {
      prune(nowMs);
      // The network first: once it has had its share, visitors without a cookie leave nothing behind here
      const mult = limits.IP_MULTIPLIER;
      const ipCheck = checkOne(
        `i:${ipKey}`,
        limits.RATE_PER_SEC * mult,
        limits.RATE_BURST * mult,
        nowMs,
      );
      if (!ipCheck.ok) return { ok: false, reason: 'rate', retryAfter: ipCheck.retryAfter };
      const sCheck = checkOne(`s:${sessionId}`, limits.RATE_PER_SEC, limits.RATE_BURST, nowMs);
      if (!sCheck.ok) return { ok: false, reason: 'rate', retryAfter: sCheck.retryAfter };
      sCheck.bucket.tokens -= 1;
      ipCheck.bucket.tokens -= 1;
      return { ok: true };
    },
    size: () => buckets.size,
    clear() {
      buckets.clear();
    },
  };
}
