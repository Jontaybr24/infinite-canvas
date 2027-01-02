// SQLite schema, WAL setup, transaction helper, and prepared statements.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LIMITS } from './config.js';
import { markQueries } from './mark-queries.js';
import { BLOCKS_SQL, marksOf } from './mark-store.js';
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
  rev INTEGER NOT NULL DEFAULT 0,
  parent_id INTEGER NULL REFERENCES canvases(id),
  face TEXT NULL,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  total_strokes INTEGER NOT NULL DEFAULT 0,
  space_id INTEGER NULL -- the home of a space
);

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

-- Visitors' long keys, once each: session_id, ip_key and painter_key of a stroke hold the short id
CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY,
  name TEXT UNIQUE NOT NULL
);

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

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('announcement', 'patch_note')),
  version TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  show_on_visit INTEGER NOT NULL DEFAULT 0,
  published_at INTEGER NOT NULL,
  archived_at INTEGER
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  sign_art INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

-- How moderators answered somebody's reports; who is a keyed hash of a visitor or a network
CREATE TABLE IF NOT EXISTS report_trust (
  who TEXT PRIMARY KEY,
  good REAL NOT NULL,
  bad REAL NOT NULL,
  at INTEGER NOT NULL
) WITHOUT ROWID;

-- Devices of moderators and the owner that want a notification about reports; they go with their sign-in
CREATE TABLE IF NOT EXISTS push_devices (
  sign_in TEXT PRIMARY KEY,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  site TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- who: a moderator's or artist's id; for the owner a mark that changes with the password
CREATE TABLE IF NOT EXISTS sign_ins (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  who TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS user_bookmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  canvas_id INTEGER NOT NULL REFERENCES canvases(id),
  solid TEXT NOT NULL DEFAULT 'flat',
  face INTEGER NOT NULL DEFAULT 0,
  x REAL NOT NULL,
  y REAL NOT NULL,
  z REAL NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bookmarks_user
  ON user_bookmarks(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS flag_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  root_id INTEGER NOT NULL REFERENCES canvases(id),
  canvas_id INTEGER NOT NULL REFERENCES canvases(id),
  painter_key TEXT NOT NULL,
  stroke_ids TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'denied', 'gone')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT,
  seen_at INTEGER
);

CREATE TABLE IF NOT EXISTS strokes_space (
  id INTEGER PRIMARY KEY REFERENCES strokes(id),
  view TEXT NOT NULL,
  cx REAL NOT NULL,
  cy REAL NOT NULL,
  cz REAL NOT NULL,
  radius REAL NOT NULL,
  ax REAL NOT NULL DEFAULT 0, -- the X, Y of the canvases it belongs to
  ay REAL NOT NULL DEFAULT 0
);

-- Spaces: small shapes with canvases of their own (src/spaces.js). The faces of a space belong to its home,
-- a canvas without a parent whose space_id is set.
CREATE TABLE IF NOT EXISTS spaces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  main_id INTEGER NOT NULL REFERENCES canvases(id),  -- the big canvas
  home_id INTEGER NOT NULL REFERENCES canvases(id),
  owner_id INTEGER REFERENCES users(id),             -- NULL on an imported canvas
  ip_key TEXT NOT NULL DEFAULT '',
  solid TEXT NOT NULL,
  outer_id INTEGER REFERENCES canvases(id),          -- what it lies in: the big canvas or a home; NULL: nowhere
  lies_on TEXT NOT NULL DEFAULT 'flat',
  face INTEGER NOT NULL DEFAULT 0,
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  z REAL NOT NULL DEFAULT 0,
  is_public INTEGER NOT NULL DEFAULT 0,
  bg TEXT,
  guest_bytes INTEGER NOT NULL DEFAULT 0,            -- marks by strangers, which the big canvas pays for
  created_at INTEGER NOT NULL,
  removed_at INTEGER, removed_by_mod INTEGER NOT NULL DEFAULT 0
);

DROP INDEX IF EXISTS idx_spaces_one_each; -- until v2.0.1; src/spaces.js says how many somebody may have
CREATE INDEX IF NOT EXISTS idx_spaces_person ON spaces(main_id, owner_id, solid);
CREATE UNIQUE INDEX IF NOT EXISTS idx_spaces_home ON spaces(home_id);
CREATE INDEX IF NOT EXISTS idx_spaces_outer ON spaces(outer_id, lies_on, face);

CREATE TABLE IF NOT EXISTS space_members (
  space_id INTEGER NOT NULL REFERENCES spaces(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (space_id, user_id)
) WITHOUT ROWID;

-- Ink of the marks on each sheet by account; 0: people without one, only in spaces (src/space-unlocks.js)
CREATE TABLE IF NOT EXISTS ink_by_person (
  sheet_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  ink REAL NOT NULL,
  PRIMARY KEY (sheet_id, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_ink_person ON ink_by_person(user_id);

CREATE TABLE IF NOT EXISTS space_unlocks (
  main_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  solid TEXT NOT NULL,
  price INTEGER NOT NULL,                            -- ink that was paid
  created_at INTEGER NOT NULL,
  PRIMARY KEY (main_id, user_id, solid)
) WITHOUT ROWID;

-- Networks that drew in an hour, for the last seven days (src/ink-pace.js)
CREATE TABLE IF NOT EXISTS ink_hours (
  hour INTEGER NOT NULL,
  person INTEGER NOT NULL,
  PRIMARY KEY (hour, person)
) WITHOUT ROWID;

-- Marks by strangers in public spaces
CREATE TABLE IF NOT EXISTS strokes_guest (
  id INTEGER PRIMARY KEY
);

CREATE VIRTUAL TABLE IF NOT EXISTS strokes_space_rt USING rtree(
  id, minx, maxx, miny, maxy, minz, maxz, +canvas_id INTEGER
);

CREATE TABLE IF NOT EXISTS strokes_dive (
  id INTEGER PRIMARY KEY REFERENCES strokes(id),
  sheet_id INTEGER NOT NULL,
  dive INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dive_sheet
  ON strokes_dive(sheet_id, id);

-- "Report a Drawing": one line per reported drawing, its marks, and (until it is answered) who reported it
CREATE TABLE IF NOT EXISTS drawing_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  root_id INTEGER NOT NULL REFERENCES canvases(id),
  canvas_id INTEGER NOT NULL REFERENCES canvases(id),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'dismissed', 'hidden', 'gone')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT
);

CREATE TABLE IF NOT EXISTS drawing_report_marks (
  stroke_id INTEGER NOT NULL,
  report_id INTEGER NOT NULL,
  PRIMARY KEY (stroke_id, report_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS drawing_report_people (
  report_id INTEGER NOT NULL,
  person TEXT NOT NULL,
  reason TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  net TEXT, -- their network, as a keyed hash
  PRIMARY KEY (report_id, person)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_reports_root_state
  ON drawing_reports(root_id, state);

CREATE INDEX IF NOT EXISTS idx_report_marks
  ON drawing_report_marks(report_id);

CREATE INDEX IF NOT EXISTS idx_report_people
  ON drawing_report_people(person);

CREATE INDEX IF NOT EXISTS idx_reviews_root_state
  ON flag_reviews(root_id, state);

CREATE INDEX IF NOT EXISTS idx_reviews_painter
  ON flag_reviews(painter_key, root_id);
`;

// Also prepared by the worker that makes the dashboard numbers and the contributors list (reports.js).
export const REPORT_SQL = Object.freeze({
  getLatestCanvas: `
      SELECT * FROM canvases
      WHERE parent_id IS NULL AND space_id IS NULL AND (state = 'open' OR closed_at IS NOT NULL)
      ORDER BY CASE WHEN state = 'open' THEN 0 ELSE 1 END, id DESC
      LIMIT 1
    `,
  getCanvasById: `SELECT * FROM canvases WHERE id = ?`,
  listChildSheets: `SELECT * FROM canvases WHERE parent_id = ? ORDER BY id ASC`,
  listRecentActivePainters: `
      SELECT name AS pk FROM people WHERE id IN (
        SELECT COALESCE(painter_key, session_id)
        FROM strokes INDEXED BY idx_strokes_time
        WHERE canvas_id IN (SELECT id FROM canvases) AND created_at >= ? AND removed_at IS NULL
      )
    `,
  loadWindowStatsRows: `
      SELECT COALESCE(painter_key, session_id) AS pk, ink, created_at
      FROM strokes INDEXED BY idx_strokes_time
      WHERE canvas_id IN (SELECT id FROM canvases) AND created_at >= ? AND removed_at IS NULL
    `,
  getCanvasTimeBounds: `
      SELECT MIN((SELECT MIN(created_at) FROM strokes WHERE canvas_id = c.id AND removed_at IS NULL)) AS minAt,
             MAX((SELECT MAX(created_at) FROM strokes WHERE canvas_id = c.id AND removed_at IS NULL)) AS maxAt
      FROM canvases c
      WHERE c.id = ? OR c.parent_id = ?
    `,
  loadCanvasActiveMetaChunk: `
      SELECT s.id, s.session_id, s.painter_key, s.author_name,
             s.color, s.opacity, s.width, s.ox, s.oy, s.q, s.ink, s.created_at,
             s.flag, s.flag_override,
             rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes s
      JOIN strokes_rt rt ON rt.id = s.id
      WHERE s.canvas_id = ? AND s.removed_at IS NULL AND s.id > ?
      ORDER BY s.id ASC
      LIMIT ?
    `,
  getSpaceStroke: `SELECT * FROM strokes_space WHERE id = ?`,
});

// The short id of a long visitor key, as text like the columns it is compared with
const PERSON = '(SELECT CAST(id AS TEXT) FROM people WHERE name = ?)';

const KEEP_BACKUPS = 3;
const OWN_BACKUP = /^pre-(3d|1\.0|1\.9|2\.0)-\d{4}-\d\d-\d\dT[\d-]+Z-canvas\.db$/;
const stampOf = (name) => name.match(/\d{4}-\d\d-\d\dT[\d-]+Z/)[0];

// Copies the database before its shape changes; without a good copy nothing is changed.
export function backupBefore(db, dbPath, label, what) {
  const backupDir = path.join(path.dirname(dbPath), 'backups');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `${label}-${stamp}-${path.basename(dbPath)}`);
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    const disk = fs.statfsSync(backupDir);
    if (disk.bavail * disk.bsize < fs.statSync(dbPath).size * 1.2) throw new Error('not enough free disk space');
    db.prepare('VACUUM INTO ?').run(backupPath);
    const st = fs.statSync(backupPath);
    if (!st.isFile() || st.size <= 0) throw new Error('the backup file is empty');
  } catch (err) {
    try { db.close(); } catch { /* ignore */ }
    for (const part of ['', '-journal']) { // or each restart fills the disk more
      try { fs.rmSync(backupPath + part, { force: true }); } catch { /* there is no such folder */ }
    }
    throw new Error(`Refusing ${what}: backup failed (${err.message})`);
  }
  // Of the copies made here the newest stay; what anybody else put into the folder is left alone
  const old = fs.readdirSync(backupDir).filter((f) => OWN_BACKUP.test(f))
    .sort((a, b) => stampOf(a).localeCompare(stampOf(b))).slice(0, -KEEP_BACKUPS);
  for (const f of old) try { fs.rmSync(path.join(backupDir, f)); } catch { /* next time */ }
}

// Long visitor keys were written into every stroke, and kept again in the indexes. Runs once.
function shortenPeople(db, dbPath) {
  if (db.prepare('PRAGMA user_version').get().user_version >= 1) return;
  const hasStrokes = Boolean(db.prepare('SELECT 1 FROM strokes LIMIT 1').get());
  if (hasStrokes && dbPath !== ':memory:') backupBefore(db, dbPath, 'pre-1.0', 'the move to short visitor ids');
  db.exec('BEGIN IMMEDIATE');
  try {
    // Old indexes first: they would be rewritten line by line
    db.exec(`
      DROP INDEX IF EXISTS idx_strokes_canvas_session;
      DROP INDEX IF EXISTS idx_strokes_canvas_painter;
      DROP INDEX IF EXISTS idx_strokes_created;
      DROP INDEX IF EXISTS idx_strokes_stats;
      DROP INDEX IF EXISTS idx_strokes_canvas_id;
      INSERT OR IGNORE INTO people (name)
        SELECT session_id FROM strokes UNION SELECT ip_key FROM strokes
        UNION SELECT painter_key FROM strokes WHERE painter_key IS NOT NULL;
      UPDATE strokes SET
        session_id = (SELECT id FROM people WHERE name = session_id),
        ip_key = (SELECT id FROM people WHERE name = ip_key),
        painter_key = (SELECT id FROM people WHERE name = painter_key);
      PRAGMA user_version = 1;
    `);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    try { db.close(); } catch { /* ignore */ }
    throw err;
  }
  return hasStrokes;
}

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
    db.exec('PRAGMA journal_size_limit = 16777216;'); // give disk space back after a big change
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  const hadCanvasesTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'canvases'").get(),
  );
  db.exec(SCHEMA_SQL);

  // Idempotent migration for 3D child sheets (backup-first on existing file DBs, single transaction).
  const canvasCols = new Set(db.prepare('PRAGMA table_info(canvases)').all().map((c) => c.name));
  const oneOpenIdxSql = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_canvases_one_open'",
  ).get()?.sql || '';
  const needsSheetsMigration = !canvasCols.has('parent_id')
    || !canvasCols.has('face')
    || !canvasCols.has('total_bytes')
    || !canvasCols.has('total_strokes')
    || !oneOpenIdxSql.includes('parent_id IS NULL AND space_id IS NULL')
    || !canvasCols.has('space_id');

  if (needsSheetsMigration) {
    if (hadCanvasesTable && dbPath !== ':memory:') {
      backupBefore(db, dbPath, canvasCols.has('parent_id') ? 'pre-2.0' : 'pre-3d', 'the change of the canvas table');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const needTotalBackfill = !canvasCols.has('total_bytes') || !canvasCols.has('total_strokes');
      if (!canvasCols.has('parent_id')) db.exec('ALTER TABLE canvases ADD COLUMN parent_id INTEGER NULL REFERENCES canvases(id)');
      if (!canvasCols.has('face')) db.exec('ALTER TABLE canvases ADD COLUMN face TEXT NULL');
      if (!canvasCols.has('space_id')) db.exec('ALTER TABLE canvases ADD COLUMN space_id INTEGER NULL');
      db.exec('DROP TABLE IF EXISTS claim_guests; DROP TABLE IF EXISTS claims'); // until v1.10; their drawings stay
      if (!canvasCols.has('total_bytes')) db.exec('ALTER TABLE canvases ADD COLUMN total_bytes INTEGER NOT NULL DEFAULT 0');
      if (!canvasCols.has('total_strokes')) db.exec('ALTER TABLE canvases ADD COLUMN total_strokes INTEGER NOT NULL DEFAULT 0');
      if (hadCanvasesTable && needTotalBackfill) {
        db.exec('UPDATE canvases SET total_bytes = bytes, total_strokes = stroke_count WHERE parent_id IS NULL');
      }
      db.exec('DROP INDEX IF EXISTS idx_canvases_one_open');
      db.exec(`
        CREATE UNIQUE INDEX idx_canvases_one_open
          ON canvases(state) WHERE state = 'open' AND parent_id IS NULL AND space_id IS NULL
      `);
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_canvases_parent_face
          ON canvases(parent_id, face) WHERE parent_id IS NOT NULL
      `);
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_canvases_parent
          ON canvases(parent_id) WHERE parent_id IS NOT NULL
      `);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      try { db.close(); } catch { /* ignore */ }
      throw err;
    }
  } else {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_canvases_parent_face
        ON canvases(parent_id, face) WHERE parent_id IS NOT NULL
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_canvases_parent
        ON canvases(parent_id) WHERE parent_id IS NOT NULL
    `);
  }

  // Idempotent migration for server-side safety flag columns on existing databases
  const strokeCols = new Set(db.prepare('PRAGMA table_info(strokes)').all().map((c) => c.name));
  if (!db.prepare('PRAGMA table_info(drawing_report_people)').all().some((c) => c.name === 'net')) db.exec('ALTER TABLE drawing_report_people ADD COLUMN net TEXT');
  if (!strokeCols.has('flag')) db.exec('ALTER TABLE strokes ADD COLUMN flag TEXT');
  if (!strokeCols.has('flag_reason')) db.exec('ALTER TABLE strokes ADD COLUMN flag_reason TEXT');
  if (!strokeCols.has('flag_score')) db.exec('ALTER TABLE strokes ADD COLUMN flag_score REAL');
  if (!strokeCols.has('flag_override')) db.exec('ALTER TABLE strokes ADD COLUMN flag_override TEXT');
  if (!strokeCols.has('painter_key')) db.exec('ALTER TABLE strokes ADD COLUMN painter_key TEXT');
  if (!strokeCols.has('user_id')) db.exec('ALTER TABLE strokes ADD COLUMN user_id INTEGER NULL REFERENCES users(id)');
  if (!strokeCols.has('author_name')) db.exec('ALTER TABLE strokes ADD COLUMN author_name TEXT NULL');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_strokes_canvas_flag
      ON strokes(canvas_id, flag) WHERE removed_at IS NULL AND flag IS NOT NULL
  `);
  const spaceCols = new Set(db.prepare('PRAGMA table_info(strokes_space)').all().map((c) => c.name));
  if (!spaceCols.has('ax')) db.exec('ALTER TABLE strokes_space ADD COLUMN ax REAL NOT NULL DEFAULT 0');
  if (!spaceCols.has('ay')) db.exec('ALTER TABLE strokes_space ADD COLUMN ay REAL NOT NULL DEFAULT 0');
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'seen_at')) { // v2.1
    if (hadCanvasesTable && !needsSheetsMigration && dbPath !== ':memory:') backupBefore(db, dbPath, 'pre-2.1', 'the unlocking of shapes');
    db.exec('ALTER TABLE users ADD COLUMN seen_at INTEGER NOT NULL DEFAULT 0');
    db.prepare('UPDATE users SET seen_at = ?').run(Date.now());
    db.prepare('UPDATE canvases SET max_bytes = ? WHERE space_id IS NOT NULL AND max_bytes < ?').run(LIMITS.SPACE_MAX_BYTES, LIMITS.SPACE_MAX_BYTES);
  }
  db.exec(BLOCKS_SQL);
  const shortened = shortenPeople(db, dbPath);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_strokes_canvas_painter
      ON strokes(canvas_id, painter_key) WHERE removed_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_strokes_session ON strokes(session_id);
    CREATE INDEX IF NOT EXISTS idx_strokes_sheet ON strokes(canvas_id);
    CREATE INDEX IF NOT EXISTS idx_strokes_account ON strokes(user_id) WHERE user_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_strokes_time
      ON strokes(canvas_id, created_at) WHERE removed_at IS NULL
  `);
  if (shortened && dbPath !== ':memory:') {
    // The space only comes back this way; without it the site works just the same
    try { db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE)'); } catch (err) { console.error(`Could not shrink the database file: ${err.message}`); }
  }

  const stmts = {
    // Canvases (root queries always filter parent_id IS NULL; child sheets are addressed explicitly).
    // Closed without a closing time: a canvas that is still being imported (canvas-file.js).
    getOpenCanvas: db.prepare(`SELECT * FROM canvases WHERE state = 'open' AND parent_id IS NULL AND space_id IS NULL LIMIT 1`),
    getLatestCanvas: db.prepare(REPORT_SQL.getLatestCanvas),
    getCanvasById: db.prepare(REPORT_SQL.getCanvasById),
    listClosedCanvases: db.prepare(`
      SELECT * FROM canvases WHERE closed_at IS NOT NULL AND state = 'closed' AND parent_id IS NULL AND space_id IS NULL ORDER BY closed_at DESC, id DESC
    `),
    listAllCanvases: db.prepare(`SELECT * FROM canvases WHERE parent_id IS NULL AND space_id IS NULL AND (state = 'open' OR closed_at IS NOT NULL) ORDER BY id DESC`),
    listAllCanvasRows: db.prepare(`SELECT * FROM canvases ORDER BY id DESC`),
    listChildSheets: db.prepare(REPORT_SQL.listChildSheets),
    listSpaceHomes: db.prepare(`SELECT c.* FROM spaces s JOIN canvases c ON c.id = s.home_id WHERE s.main_id = ? AND s.removed_at IS NULL ORDER BY s.id`),
    getChildSheet: db.prepare(`SELECT * FROM canvases WHERE parent_id = ? AND face = ?`),
    countChildSheets: db.prepare(`SELECT COUNT(*) AS cnt FROM canvases WHERE parent_id = ?`),
    insertCanvas: db.prepare(`
      INSERT INTO canvases (title, state, started_at, closes_at, max_bytes, total_bytes, total_strokes)
      VALUES (?, 'open', ?, ?, ?, 0, 0)
    `),
    insertChildSheet: db.prepare(`
      INSERT INTO canvases (
        title, state, started_at, closes_at, closed_at, close_reason,
        max_bytes, bytes, stroke_count, rev, parent_id, face, total_bytes, total_strokes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, 0, 0)
    `),
    updateCanvasTitle: db.prepare(`UPDATE canvases SET title = ? WHERE id = ? OR parent_id = ?`),
    updateCanvasSchedule: db.prepare(`
      UPDATE canvases SET closes_at = ?1 WHERE (id = ?2 OR parent_id = ?3 OR id IN (SELECT home_id FROM spaces WHERE main_id = ?2)
        OR parent_id IN (SELECT home_id FROM spaces WHERE main_id = ?2)) AND state = 'open'
    `),
    closeCanvas: db.prepare(`
      UPDATE canvases
      SET state = 'closed', closed_at = ?1, close_reason = ?2, rev = rev + 1
      WHERE (id = ?3 OR parent_id = ?4 OR id IN (SELECT home_id FROM spaces WHERE main_id = ?3)
        OR parent_id IN (SELECT home_id FROM spaces WHERE main_id = ?3)) AND state = 'open'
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
    addRootTotals: db.prepare(`
      UPDATE canvases
      SET total_bytes = total_bytes + ?, total_strokes = total_strokes + ?
      WHERE id = ?
    `),
    subRootTotals: db.prepare(`
      UPDATE canvases
      SET total_bytes = MAX(0, total_bytes - ?), total_strokes = MAX(0, total_strokes - ?)
      WHERE id = ?
    `),
    bumpCanvasRev: db.prepare(`UPDATE canvases SET rev = rev + 1 WHERE id = ?`),
    getMeta: db.prepare(`SELECT value FROM app_meta WHERE key = ?`),
    setMeta: db.prepare(`
      INSERT INTO app_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `),
    countStrokesSince: db.prepare(`
      SELECT COUNT(*) AS cnt FROM strokes INDEXED BY idx_strokes_time
      WHERE canvas_id IN (SELECT id FROM canvases) AND created_at >= ? AND removed_at IS NULL
    `),
    getCanvasTimeBounds: db.prepare(REPORT_SQL.getCanvasTimeBounds),

    // Strokes
    insertStroke: db.prepare(`
      INSERT INTO strokes (
        canvas_id, session_id, ip_key, brush, color, opacity, width, seed,
        ox, oy, q, pts, extent, bytes, ink, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    insertStrokeWithAuthor: db.prepare(`
      INSERT INTO strokes (
        canvas_id, session_id, ip_key, painter_key, user_id, author_name, brush, color, opacity, width, seed,
        ox, oy, q, pts, extent, bytes, ink, created_at
      ) VALUES (?, ${PERSON}, ${PERSON}, ${PERSON}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    addPeople: db.prepare('INSERT OR IGNORE INTO people (name) VALUES (?), (?), (?)'),
    getStrokePeople: db.prepare(`
      SELECT s.canvas_id,
             (SELECT name FROM people WHERE id = s.session_id) AS session,
             (SELECT name FROM people WHERE id = s.ip_key) AS ip,
             (SELECT name FROM people WHERE id = s.painter_key) AS painter
      FROM strokes s WHERE s.id = ?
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
    getStrokesBySessionInTree: db.prepare(`
      SELECT s.id, s.canvas_id, s.bytes, s.ink, s.user_id, s.q, rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes s
      JOIN strokes_rt rt ON rt.id = s.id
      JOIN canvases c ON c.id = s.canvas_id
      WHERE (c.id = ? OR c.parent_id = ?) AND s.session_id = ? AND s.removed_at IS NULL
    `),
    countStrokesBySessionInTree: db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM strokes s
      JOIN canvases c ON c.id = s.canvas_id
      WHERE (c.id = ? OR c.parent_id = ?) AND s.session_id = ? AND s.removed_at IS NULL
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
    // Removed strokes come along too, so a restored one is already in its place
    loadSheetChunk: db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed, s.ox, s.oy, s.q, s.pts, s.extent,
             s.created_at, s.removed_at, s.flag, s.flag_override,
             rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes s
      JOIN strokes_rt rt ON rt.id = s.id
      WHERE s.canvas_id = ? AND s.id > ?
      ORDER BY s.id ASC
      LIMIT ?
    `),
    listSheetFlags: db.prepare(`
      SELECT id, flag, flag_override FROM strokes
      WHERE canvas_id = ? AND removed_at IS NULL AND flag IS NOT NULL
    `),
    loadCanvasActiveMetaChunk: db.prepare(REPORT_SQL.loadCanvasActiveMetaChunk),
    loadCanvasAllActiveStrokes: db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed,
             s.ox, s.oy, s.q, s.pts, s.created_at,
             s.flag, s.flag_reason, s.flag_score, s.flag_override, s.session_id, s.painter_key,
             rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes s
      JOIN strokes_rt rt ON rt.id = s.id
      WHERE s.canvas_id = ? AND s.removed_at IS NULL
      ORDER BY s.id ASC
    `),
    queryNeighborhoodStrokes: db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed,
             s.ox, s.oy, s.q, s.pts, s.created_at,
             s.flag, s.flag_reason, s.flag_score, s.flag_override, s.session_id, s.painter_key,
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
    countTreeUniquePainters: db.prepare(`
      SELECT COUNT(DISTINCT COALESCE(s.painter_key, s.session_id)) AS cnt
      FROM strokes s
      JOIN canvases c ON c.id = s.canvas_id
      WHERE (c.id = ? OR c.parent_id = ?) AND s.removed_at IS NULL
    `),
    listRecentActivePainters: db.prepare(REPORT_SQL.listRecentActivePainters),
    loadWindowStatsRows: db.prepare(REPORT_SQL.loadWindowStatsRows),
    loadFlaggedStrokes: db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed,
             s.ox, s.oy, s.q, s.pts, s.created_at,
             s.flag, s.flag_reason, s.flag_score, s.flag_override, s.session_id, s.painter_key,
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
    markStrokeNsfw: db.prepare(`
      UPDATE strokes
      SET flag_override = 'nsfw', flag = COALESCE(flag, 'nsfw'),
          flag_reason = COALESCE(flag_reason, 'moderator'), flag_score = COALESCE(flag_score, 1)
      WHERE id = ? AND canvas_id = ?
    `),
    // An artist's own strokes that Safe Mode hides, in every sheet of one canvas
    listOwnFlaggedStrokes: db.prepare(`
      SELECT s.id, s.canvas_id, s.brush, s.color, s.opacity, s.width, s.seed,
             s.ox, s.oy, s.q, s.pts, s.created_at,
             s.flag, s.flag_reason, s.flag_score, s.flag_override,
             rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM canvases c
      JOIN strokes s ON s.canvas_id = c.id
      JOIN strokes_rt rt ON rt.id = s.id
      WHERE (c.id = ? OR c.parent_id = ?) AND s.removed_at IS NULL
        AND s.flag IS NOT NULL AND (s.flag_override IS NULL OR s.flag_override != 'safe')
        AND (s.painter_key = ${PERSON} OR s.session_id = ${PERSON})
      ORDER BY s.id ASC
      LIMIT 2000
    `),
    // The newest strokes of one artist on one sheet: the rest of the word they are writing right now
    listArtistRecentIds: db.prepare(`
      SELECT id FROM strokes
      WHERE canvas_id = ? AND painter_key = ${PERSON} AND removed_at IS NULL
      ORDER BY id DESC
      LIMIT ?
    `),
    listArtistStrokesAround: db.prepare(`
      SELECT s.id, s.q, s.width, s.created_at, s.author_name, rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM strokes s
      JOIN strokes_rt rt ON rt.id = s.id
      WHERE s.canvas_id = ? AND COALESCE(s.painter_key, s.session_id) = ? AND s.removed_at IS NULL
        AND s.created_at BETWEEN ? AND ?
      ORDER BY s.id ASC
      LIMIT 1500
    `),
    insertFlagReview: db.prepare(`
      INSERT INTO flag_reviews (root_id, canvas_id, painter_key, stroke_ids, created_at)
      VALUES (?, ?, ?, ?, ?)
    `),
    getFlagReview: db.prepare(`SELECT * FROM flag_reviews WHERE id = ?`),
    listPendingReviews: db.prepare(`
      SELECT * FROM flag_reviews WHERE (root_id = ?1 OR root_id IN (SELECT home_id FROM spaces WHERE main_id = ?1 AND removed_at IS NULL)) AND state = 'pending' ORDER BY id ASC LIMIT 200
    `),
    listOwnReviews: db.prepare(`
      SELECT * FROM flag_reviews WHERE painter_key = ? AND root_id = ? ORDER BY id DESC LIMIT 200
    `),
    decideFlagReview: db.prepare(`
      UPDATE flag_reviews SET state = ?, decided_at = ?, decided_by = ?
      WHERE id = ? AND state = 'pending'
    `),
    markOwnReviewsSeen: db.prepare(`
      UPDATE flag_reviews SET seen_at = ?
      WHERE painter_key = ? AND root_id = ? AND seen_at IS NULL AND state != 'pending'
    `),
    // Reported drawings
    insertReport: db.prepare(`INSERT INTO drawing_reports (root_id, canvas_id, created_at) VALUES (?, ?, ?)`),
    getReport: db.prepare(`SELECT * FROM drawing_reports WHERE id = ?`),
    deleteReport: db.prepare(`DELETE FROM drawing_reports WHERE id = ?`),
    listPendingReports: db.prepare(`
      SELECT * FROM drawing_reports WHERE (root_id = ?1 OR root_id IN (SELECT home_id FROM spaces WHERE main_id = ?1 AND removed_at IS NULL)) AND state = 'pending' ORDER BY id ASC LIMIT 200
    `),
    decideReport: db.prepare(`
      UPDATE drawing_reports SET state = ?, decided_at = ?, decided_by = ? WHERE id = ? AND state = 'pending'
    `),
    listReportsOfMark: db.prepare(`
      SELECT r.id, r.state FROM drawing_report_marks m JOIN drawing_reports r ON r.id = m.report_id WHERE m.stroke_id = ?
    `),
    addReportMark: db.prepare(`INSERT OR IGNORE INTO drawing_report_marks (stroke_id, report_id) VALUES (?, ?)`),
    moveReportMarks: db.prepare(`UPDATE OR REPLACE drawing_report_marks SET report_id = ? WHERE report_id = ?`),
    listReportStrokes: db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed, s.ox, s.oy, s.q, s.pts, s.created_at,
             s.flag, s.flag_reason, s.flag_score, s.flag_override,
             rt.minx, rt.maxx, rt.miny, rt.maxy
      FROM drawing_report_marks m
      JOIN strokes s ON s.id = m.stroke_id
      JOIN strokes_rt rt ON rt.id = s.id
      WHERE m.report_id = ? AND s.removed_at IS NULL
      ORDER BY s.id ASC
    `),
    getReportRemovedAt: db.prepare(`
      SELECT MAX(s.removed_at) AS at FROM drawing_report_marks m JOIN strokes s ON s.id = m.stroke_id WHERE m.report_id = ?
    `),
    isReporter: db.prepare(`SELECT 1 FROM drawing_report_people WHERE report_id = ? AND person = ?`),
    countOpenReportsBy: db.prepare(`SELECT COUNT(*) AS cnt FROM drawing_report_people WHERE person = ?`),
    addReporter: db.prepare(`
      INSERT OR IGNORE INTO drawing_report_people (report_id, person, reason, note, created_at, net) VALUES (?, ?, ?, ?, ?, ?)
    `),
    moveReporters: db.prepare(`UPDATE OR REPLACE drawing_report_people SET report_id = ? WHERE report_id = ?`),
    listReporters: db.prepare(`SELECT reason, note, person, net FROM drawing_report_people WHERE report_id = ? ORDER BY created_at ASC`),
    forgetReporters: db.prepare(`DELETE FROM drawing_report_people WHERE report_id = ?`),
    // Z-Axis strokes, which the turning shapes show as lines going inward
    insertDive: db.prepare(`INSERT OR IGNORE INTO strokes_dive (id, sheet_id, dive) VALUES (?, ?, ?)`),
    listDives: db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed, s.ox, s.oy, s.q, s.pts,
             s.created_at, s.flag, s.flag_override, d.dive
      FROM strokes_dive d
      JOIN strokes s ON s.id = d.id
      WHERE d.sheet_id = ? AND s.removed_at IS NULL
      ORDER BY d.id DESC
      LIMIT ?
    `),
    // 3D brush
    insertSpaceStroke: db.prepare(`
      INSERT INTO strokes_space (id, view, cx, cy, cz, radius, ax, ay) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),
    setAnchor: db.prepare(`UPDATE strokes_space SET ax = ?, ay = ? WHERE id = ?`),
    nearestSpaceStroke: db.prepare(`
      SELECT ax, ay FROM (SELECT s.id, sp.ax, sp.ay, sp.cx, sp.cy, sp.cz
      FROM strokes_space_rt rt
      JOIN strokes_space sp ON sp.id = rt.id
      JOIN strokes s ON s.id = rt.id
      WHERE rt.id < ? AND rt.canvas_id = ?
        AND rt.maxx >= ? AND rt.minx <= ? AND rt.maxy >= ? AND rt.miny <= ? AND rt.maxz >= ? AND rt.minz <= ?
        AND s.removed_at IS NULL AND s.q BETWEEN ? AND ?
        AND (sp.ax - ?) * (sp.ax - ?) + (sp.ay - ?) * (sp.ay - ?) <= ? LIMIT 60)
      ORDER BY ABS(cx - ?) + ABS(cy - ?) + ABS(cz - ?), id LIMIT 1
    `),
    listSpaceInBox: db.prepare(`
      SELECT s.id, s.canvas_id, s.brush, s.width, s.ox, s.oy, s.q, s.pts, s.author_name, s.user_id, s.session_id, s.painter_key, sp.view, sp.ax, sp.ay, sp.cx, sp.cy, sp.cz, sp.radius
      FROM strokes_space_rt rt
      JOIN strokes_space sp ON sp.id = rt.id
      JOIN strokes s ON s.id = rt.id
      WHERE rt.canvas_id = ?
        AND rt.maxx >= ? AND rt.minx <= ? AND rt.maxy >= ? AND rt.miny <= ? AND rt.maxz >= ? AND rt.minz <= ?
        AND s.removed_at IS NULL
    `),
    insertSpaceRt: db.prepare(`
      INSERT INTO strokes_space_rt (id, minx, maxx, miny, maxy, minz, maxz, canvas_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),
    getSpaceStroke: db.prepare(REPORT_SQL.getSpaceStroke),
    querySpaceStrokes: db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed, s.ox, s.oy, s.q, s.pts,
             s.created_at, s.flag, s.flag_override, sp.view, sp.ax, sp.ay
      FROM strokes_space_rt rt
      JOIN strokes_space sp ON sp.id = rt.id
      JOIN strokes s ON s.id = rt.id
      WHERE rt.canvas_id = ?
        AND rt.maxx >= ? AND rt.minx <= ? AND rt.maxy >= ? AND rt.miny <= ?
        AND rt.maxz >= ? AND rt.minz <= ?
        AND s.removed_at IS NULL AND sp.radius >= ?
      ORDER BY sp.radius DESC
      LIMIT ?
    `),
    querySpaceNear: db.prepare(`
      SELECT s.id
      FROM strokes_space_rt rt
      JOIN strokes s ON s.id = rt.id
      WHERE rt.canvas_id = ?
        AND rt.maxx >= ? AND rt.minx <= ? AND rt.maxy >= ? AND rt.miny <= ?
        AND rt.maxz >= ? AND rt.minz <= ?
        AND s.removed_at IS NULL AND s.q >= ? AND s.q <= ?
      ORDER BY s.id DESC
      LIMIT ?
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

    // Master announcements & What's New patch notes
    countActivePosts: db.prepare(`SELECT COUNT(*) AS cnt FROM posts WHERE archived_at IS NULL`),
    listActivePosts: db.prepare(`
      SELECT id, kind, version, title, body, show_on_visit, published_at, archived_at
      FROM posts
      WHERE archived_at IS NULL
      ORDER BY published_at DESC, id DESC
      LIMIT 60
    `),
    getPostById: db.prepare(`
      SELECT id, kind, version, title, body, show_on_visit, published_at, archived_at
      FROM posts
      WHERE id = ?
    `),
    insertPost: db.prepare(`
      INSERT INTO posts (kind, version, title, body, show_on_visit, published_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    archivePost: db.prepare(`
      UPDATE posts SET archived_at = ?
      WHERE id = ? AND archived_at IS NULL
    `),

    // Optional public user accounts & bookmarks
    getUserById: db.prepare(`
      SELECT id, username, display_name, password_hash, sign_art, created_at
      FROM users WHERE id = ?
    `),
    getUserByUsername: db.prepare(`
      SELECT id, username, display_name, password_hash, sign_art, created_at
      FROM users WHERE LOWER(username) = LOWER(?)
    `),
    insertUser: db.prepare(`
      INSERT INTO users (username, display_name, password_hash, sign_art, created_at)
      VALUES (?, ?, ?, ?, ?)
    `),
    updateUserProfile: db.prepare(`
      UPDATE users SET display_name = ?, sign_art = ? WHERE id = ?
    `),
    listUserBookmarks: db.prepare(`
      SELECT b.id, b.canvas_id, c.title AS canvas_title, c.state AS canvas_state,
             b.solid, b.face, b.x, b.y, b.z, b.label, b.created_at, s.main_id
      FROM user_bookmarks b
      JOIN canvases c ON c.id = b.canvas_id
      LEFT JOIN spaces s ON s.home_id = c.id
      WHERE b.user_id = ? AND s.removed_at IS NULL
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT 100
    `),
    countUserBookmarks: db.prepare(`SELECT COUNT(*) AS cnt FROM user_bookmarks WHERE user_id = ?`),
    insertBookmark: db.prepare(`
      INSERT INTO user_bookmarks (user_id, canvas_id, solid, face, x, y, z, label, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    deleteBookmark: db.prepare(`DELETE FROM user_bookmarks WHERE id = ? AND user_id = ?`),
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

  const allStmts = markQueries(db, stmts);
  const spatial = createSpatialManager(db, allStmts);

  return {
    db,
    dbPath,
    stmts: allStmts,
    spatial,
    marks: marksOf(db),
    tx,
    close() {
      spatial.clear();
      db.close();
    },
  };
}
