// Frozen limits and environment configuration.

export const LIMITS = Object.freeze({
  WORLD_MIN: -(2 ** 30),
  WORLD_MAX: 2 ** 30,
  ZOOM_MIN_EXP: -12,
  ZOOM_MAX_EXP: 12,
  ZOOM_MIN: 2 ** -12,
  ZOOM_MAX: 2 ** 12,
  DRAW_ZOOM_MIN: 2 ** -11,
  DRAW_ZOOM_MAX: 2 ** 12,
  Q_MIN: 1 / (8 * (2 ** 12)) * 0.999,
  Q_MAX: 1 / (8 * (2 ** -11)) * 1.001,

  TILE_PX: 512,
  TILE_MAX_STROKES: 3000,
  TILE_MIN_EXTENT_PX: 0.5,

  DEFAULT_CANVAS_MAX_MB: 50,
  SPACES_MAX_BYTES: 700 * 1024 * 1024, // all spaces of a canvas,
  SPACE_MAX_BYTES: 50 * 1024 * 1024, // those of one person at most,
  SPACE_SURE_BYTES: 2 * 1024 * 1024, // and in any case (src/space-room.js)
  SPACE_QUIET_MS: 90 * 24 * 60 * 60 * 1000, // after so long without a visit the unused part of it is lent out
  UNLOCK_FACE_INK: 500_000, // price of a shape for each of its faces, twice that while one's spaces are empty
  FACE_USED_INK: 20_000, // from here on a face counts as used
  STROKE_MAX_POINTS: 2000,
  STROKE_MAX_BYTES: 8 * 1024,
  STROKE_ROW_OVERHEAD_BYTES: 48,
  STROKE_MIN_WIDTH: 0.05,
  STROKE_MAX_WIDTH: 400,
  STROKE_MIN_OPACITY: 0.05,
  STROKE_MAX_OPACITY: 1,
  STROKE_MAX_DURATION_MS: 60_000,
  SIMPLIFY_TOLERANCE_PX: 0.3,

  INK_MAX_SESSION: 1_500_000,
  INK_REFILL_MS: 60 * 60 * 1000,
  INK_REFILL_PER_SEC: 1_500_000 / 3600,
  INK_BASE_COST: 200,

  PACE_ALL_INK: 15_000_000, // ink per hour for everybody together (src/ink-pace.js),
  PACE_MIN_INK: 300_000, // and what one person gets of it
  PACE_MAX_INK: 3_000_000,
  PACE_HOURS: 7 * 24,
  PACE_LEAST_HOURS: 24, // hours with drawings before that starts

  SESSION_DAY_STROKES: 600,
  SESSION_DAY_BYTES: 300 * 1024,
  IP_MULTIPLIER: 3,

  RATE_PER_SEC: 4,
  RATE_BURST: 10,
  BODY_MAX_BYTES: 16 * 1024,
  ADMIN_BODY_MAX_BYTES: 512 * 1024,

  REPORTS_PER_HOUR: 20, // "Report a Drawing": per visitor; one network gets IP_MULTIPLIER times as many
  REPORT_MAX_OPEN: 40, // waiting reports of one visitor
  REPORT_DOUBT_AFTER: 5, // dismissed reports before somebody is heard less (report-trust.js)
  REPORTS_IN_DOUBT_PER_DAY: 2,
  REPORT_ALARMS_PER_HOUR: 3, // notifications that one visitor can set off

  SSE_MAX_PER_IP: 10,
  SSE_MAX_TOTAL: 2000,
  SSE_HEARTBEAT_MS: 25_000,

  UNDO_WINDOW_MS: 10 * 60 * 1000,
  SCHEDULE_GRACE_MS: 5_000,
  CLOSING_SOON_RATIO: 0.9,
  CLOSING_SOON_MS: 24 * 60 * 60 * 1000,

  SIGN_IN_MS: 30 * 24 * 60 * 60 * 1000, // signed in until this long after the last visit
  SIGN_IN_RENEW_MS: 24 * 60 * 60 * 1000,
  LOGIN_MAX_TRIES: 5,
  LOGIN_WINDOW_MS: 15 * 60 * 1000,
  TITLE_MAX_LEN: 120,
});

export function parseConfig(env = process.env, overrides = {}) {
  const nodeEnv = String(overrides.nodeEnv ?? env.NODE_ENV ?? 'development');
  const rawPort = overrides.port ?? env.PORT ?? '3000';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${rawPort}`);
  }

  const dataDir = String(overrides.dataDir ?? env.DATA_DIR ?? './data');
  const rawMaxMb = overrides.canvasMaxMb ?? env.CANVAS_MAX_MB ?? LIMITS.DEFAULT_CANVAS_MAX_MB;
  const maxMb = Number(rawMaxMb);
  if (!Number.isFinite(maxMb) || maxMb <= 0) {
    throw new Error(`Invalid CANVAS_MAX_MB: ${rawMaxMb}`);
  }
  const canvasMaxBytes = overrides.canvasMaxBytes != null
    ? Math.floor(Number(overrides.canvasMaxBytes))
    : Math.max(1, Math.round(maxMb * 1024 * 1024));

  const masterPassword = typeof (overrides.masterPassword ?? env.MASTER_PASSWORD) === 'string'
    ? (overrides.masterPassword ?? env.MASTER_PASSWORD)
    : '';
  if (nodeEnv === 'production' && masterPassword === 'devpass') {
    throw new Error('Refusing to start with MASTER_PASSWORD=devpass in production');
  }

  const trustProxy = String(overrides.trustProxy ?? env.TRUST_PROXY ?? '0') === '1';

  return Object.freeze({
    nodeEnv,
    port,
    dataDir,
    canvasMaxBytes,
    masterPassword,
    trustProxy,
    limits: LIMITS,
  });
}
