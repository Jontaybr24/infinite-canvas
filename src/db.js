// SQLite schema, WAL setup, transaction helper, and prepared statements.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSpatialManager } from './spatial-index.js';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS canvases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'closed')),
  started_at INTEGER NOT NULL,
  closes_at INTEGER,
  closed_at INTEGER,
  close_reason TEXT CHECK (close_reason IS NULL OR close_reason IN ('full', 'scheduled', 'master')),
  max_bytes INTEGER NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  stroke_count INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_canvases_one_open
  ON canvases(state) WHERE state = 'open';

CREATE TABLE IF NOT EXISTS strokes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  canvas_id INTEGER NOT NULL REFERENCES canvases(id),
  session_id TEXT NOT NULL,
  ip_key TEXT NOT NULL,
  brush TEXT NOT NULL,
  color TEXT NOT NULL,
  opacity REAL NOT NULL,
  width REAL NOT NULL,
  seed INTEGER NOT NULL,
  ox REAL NOT NULL,
  oy REAL NOT NULL,
  q REAL NOT NULL,
  pts BLOB NOT NULL,
  extent REAL NOT NULL,
  bytes INTEGER NOT NULL,
  ink REAL NOT NULL,
  created_at INTEGER NOT NULL,
  removed_at INTEGER,
  removed_by TEXT CHECK (removed_by IS NULL OR removed_by IN ('self', 'master'))
);

CREATE INDEX IF NOT EXISTS idx_strokes_canvas_session
  ON strokes(canvas_id, session_id);

CREATE INDEX IF NOT EXISTS idx_strokes_created
  ON strokes(created_at);

CREATE VIRTUAL TABLE IF NOT EXISTS strokes_rt USING rtree(
  id, minx, maxx, miny, maxy, +canvas_id
);

CREATE TABLE IF NOT EXISTS budgets (
  key TEXT PRIMARY KEY,
  ink_left REAL NOT NULL,
  ink_at INTEGER NOT NULL,
  day TEXT NOT NULL,
  day_strokes INTEGER NOT NULL,
  day_bytes INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS moderators (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS mod_invites (
  token_hash TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_by INTEGER REFERENCES moderators(id)
);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export function openDb(dataDir) {
  let dbPath = ':memory:';
  if (dataDir && dataDir !== ':memory:') {
    fs.mkdirSync(dataDir, { recursive: true });
    dbPath = path.join(dataDir, 'canvas.db');
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);

  // Idempotent migration for server-side safety flag columns on existing databases
  const strokeCols = new Set(db.prepare('PRAGMA table_info(strokes)').all().map((c) => c.name));
  if (!strokeCols.has('flag')) db.exec('ALTER TABLE strokes ADD COLUMN flag TEXT');
  if (!strokeCols.has('flag_reason')) db.exec('ALTER TABLE strokes ADD COLUMN flag_reason TEXT');
  if (!strokeCols.has('flag_score')) db.exec('ALTER TABLE strokes ADD COLUMN flag_score REAL');
  if (!strokeCols.has('flag_override')) db.exec('ALTER TABLE strokes ADD COLUMN flag_override TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_strokes_canvas_flag
      ON strokes(canvas_id, flag) WHERE removed_at IS NULL AND flag IS NOT NULL
  `);

  const stmts = {
    // Canvases
    getOpenCanvas: db.prepare(`SELECT * FROM canvases WHERE state = 'open' LIMIT 1`),
    getLatestCanvas: db.prepare(`
      SELECT * FROM canvases
      ORDER BY CASE WHEN state = 'open' THEN 0 ELSE 1 END, id DESC
      LIMIT 1
    `),
    getCanvasById: db.prepare(`SELECT * FROM canvases WHERE id = ?`),
    listClosedCanvases: db.prepare(`
      SELECT * FROM canvases WHERE state = 'closed' ORDER BY closed_at DESC, id DESC
    `),
    listAllCanvases: db.prepare(`SELECT * FROM canvases ORDER BY id DESC`),
    insertCanvas: db.prepare(`
      INSERT INTO canvases (title, state, started_at, closes_at, max_bytes)
      VALUES (?, 'open', ?, ?, ?)
    `),
    updateCanvasTitle: db.prepare(`UPDATE canvases SET title = ? WHERE id = ?`),
    updateCanvasSchedule: db.prepare(`
      UPDATE canvases SET closes_at = ? WHERE id = ? AND state = 'open'
    `),
    closeCanvas: db.prepare(`
      UPDATE canvases
      SET state = 'closed', closed_at = ?, close_reason = ?, rev = rev + 1
      WHERE id = ? AND state = 'open'
    `),
    addCanvasBytes: db.prepare(`
      UPDATE canvases SET bytes = bytes + ?, stroke_count = stroke_count + 1 WHERE id = ?
    `),
    subCanvasBytes: db.prepare(`
      UPDATE canvases
      SET bytes = MAX(0, bytes - ?), stroke_count = MAX(0, stroke_count - ?), rev = rev + 1
      WHERE id = ?
    `),
    addCanvasBytesRestore: db.prepare(`
      UPDATE canvases
      SET bytes = bytes + ?, stroke_count = stroke_count + ?, rev = rev + 1
      WHERE id = ?
    `),
    bumpCanvasRev: db.prepare(`UPDATE canvases SET rev = rev + 1 WHERE id = ?`),
    getMeta: db.prepare(`SELECT value FROM app_meta WHERE key = ?`),
    setMeta: db.prepare(`
      INSERT INTO app_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `),
    countStrokesSince: db.prepare(`
      SELECT COUNT(*) AS cnt FROM strokes WHERE created_at >= ? AND removed_at IS NULL
    `),
    getCanvasTimeBounds: db.prepare(`
      SELECT MIN(created_at) AS minAt, MAX(created_at) AS maxAt
      FROM strokes WHERE canvas_id = ? AND removed_at IS NULL
    `),

    // Strokes
    insertStroke: db.prepare(`
      INSERT INTO strokes (
        canvas_id, session_id, ip_key, brush, color, opacity, width, seed,
        ox, oy, q, pts, extent, bytes, ink, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    insertStrokeRt: db.prepare(`
      INSERT INTO strokes_rt (id, minx, maxx, miny, maxy, canvas_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    getStrokeById: db.prepare(`SELECT * FROM strokes WHERE id = ?`),
    getStrokeWithBbox: db.prepare(`
      SELECT s.*, rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes s
      JOIN strokes_rt rt ON rt.id = s.id
      WHERE s.id = ?
    `),
    getStrokesBySession: db.prepare(`
      SELECT s.id, s.canvas_id, s.bytes, rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes s
      JOIN strokes_rt rt ON rt.id = s.id
      WHERE s.canvas_id = ? AND s.session_id = ? AND s.removed_at IS NULL
    `),
    countStrokesBySession: db.prepare(`
      SELECT COUNT(*) AS cnt FROM strokes
      WHERE canvas_id = ? AND session_id = ? AND removed_at IS NULL
    `),
    markStrokeRemoved: db.prepare(`
      UPDATE strokes SET removed_at = ?, removed_by = ?
      WHERE id = ? AND removed_at IS NULL
    `),
    markStrokeRestored: db.prepare(`
      UPDATE strokes SET removed_at = NULL, removed_by = NULL
      WHERE id = ? AND removed_at IS NOT NULL
    `),
    queryTile: db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed,
             s.ox, s.oy, s.q, s.pts, s.extent, s.created_at, s.flag, s.flag_override,
             rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes_rt rt
      JOIN strokes s ON s.id = rt.id
      WHERE rt.canvas_id = ?
        AND rt.maxx >= ? AND rt.minx <= ?
        AND rt.maxy >= ? AND rt.miny <= ?
        AND s.removed_at IS NULL
        AND s.extent >= ?
      ORDER BY s.extent DESC
      LIMIT ?
    `),
    queryTileHidden: db.prepare(`
      SELECT s.id, s.q, s.extent, s.flag, s.flag_override, rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes_rt rt
      JOIN strokes s ON s.id = rt.id
      WHERE rt.canvas_id = ?
        AND rt.maxx >= ? AND rt.minx <= ?
        AND rt.maxy >= ? AND rt.miny <= ?
        AND s.removed_at IS NULL
        AND s.extent < ?
      ORDER BY s.extent DESC
      LIMIT 64
    `),
    loadCanvasSpatial: db.prepare(`
      SELECT s.id, s.q, s.extent, s.width, s.color, s.flag, s.flag_override,
             rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes s
      JOIN strokes_rt rt ON rt.id = s.id
      WHERE s.canvas_id = ? AND s.removed_at IS NULL
      ORDER BY s.extent DESC
    `),
    loadCanvasAllActiveStrokes: db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed,
             s.ox, s.oy, s.q, s.pts, s.created_at,
             s.flag, s.flag_reason, s.flag_score, s.flag_override,
             rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes s
      JOIN strokes_rt rt ON rt.id = s.id
      WHERE s.canvas_id = ? AND s.removed_at IS NULL
      ORDER BY s.id ASC
    `),
    queryNeighborhoodStrokes: db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed,
             s.ox, s.oy, s.q, s.pts, s.created_at,
             s.flag, s.flag_reason, s.flag_score, s.flag_override,
             rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes_rt rt
      JOIN strokes s ON s.id = rt.id
      WHERE rt.canvas_id = ?
        AND rt.maxx >= ? AND rt.minx <= ?
        AND rt.maxy >= ? AND rt.miny <= ?
        AND s.removed_at IS NULL
        AND s.q >= ? AND s.q <= ?
      ORDER BY s.id DESC
      LIMIT 320
    `),
    loadFlaggedStrokes: db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed,
             s.ox, s.oy, s.q, s.pts, s.created_at,
             s.flag, s.flag_reason, s.flag_score, s.flag_override,
             rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes s
      JOIN strokes_rt rt ON rt.id = s.id
      WHERE s.canvas_id = ?
        AND s.removed_at IS NULL
        AND s.flag IS NOT NULL
        AND (s.flag_override IS NULL OR s.flag_override != 'safe')
      ORDER BY s.id ASC
    `),
    updateStrokeFlag: db.prepare(`
      UPDATE strokes SET flag = ?, flag_reason = ?, flag_score = ?
      WHERE id = ?
    `),
    setStrokeFlagOverride: db.prepare(`
      UPDATE strokes SET flag_override = ?
      WHERE id = ? AND canvas_id = ?
    `),

    // Moderators & one-time invites
    listModerators: db.prepare(`
      SELECT id, username, created_at, revoked_at
      FROM moderators
      ORDER BY id DESC
    `),
    getModeratorById: db.prepare(`
      SELECT id, username, password_hash, created_at, revoked_at
      FROM moderators
      WHERE id = ?
    `),
    getModeratorByUsername: db.prepare(`
      SELECT id, username, password_hash, created_at, revoked_at
      FROM moderators
      WHERE LOWER(username) = LOWER(?)
    `),
    insertModerator: db.prepare(`
      INSERT INTO moderators (username, password_hash, created_at)
      VALUES (?, ?, ?)
    `),
    revokeModerator: db.prepare(`
      UPDATE moderators SET revoked_at = ?
      WHERE id = ? AND revoked_at IS NULL
    `),
    insertModInvite: db.prepare(`
      INSERT INTO mod_invites (token_hash, label, created_at, expires_at)
      VALUES (?, ?, ?, ?)
    `),
    getModInvite: db.prepare(`
      SELECT token_hash, label, created_at, expires_at, used_at, used_by
      FROM mod_invites
      WHERE token_hash = ?
    `),
    listActiveModInvites: db.prepare(`
      SELECT token_hash, label, created_at, expires_at
      FROM mod_invites
      WHERE used_at IS NULL AND expires_at > ?
      ORDER BY created_at DESC
    `),
    markModInviteUsed: db.prepare(`
      UPDATE mod_invites SET used_at = ?, used_by = ?
      WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?
    `),
    deleteModInvite: db.prepare(`
      DELETE FROM mod_invites
      WHERE token_hash = ? AND used_at IS NULL
    `),

    // Budgets
    getBudget: db.prepare(`SELECT * FROM budgets WHERE key = ?`),
    upsertBudget: db.prepare(`
      INSERT INTO budgets (key, ink_left, ink_at, day, day_strokes, day_bytes)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        ink_left = excluded.ink_left,
        ink_at = excluded.ink_at,
        day = excluded.day,
        day_strokes = excluded.day_strokes,
        day_bytes = excluded.day_bytes
    `),
  };

  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  }

  const spatial = createSpatialManager(db, stmts);

  return {
    db,
    stmts,
    spatial,
    tx,
    close() {
      spatial.clear();
      db.close();
    },
  };
}
