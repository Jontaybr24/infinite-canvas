// Which shapes somebody may have as a space. The flat one is free; the others open one after the other with the ink
// of the person's marks on this canvas, and ink in their own spaces counts twice. Marks that were erased do not count.

import { SHAPES, getShape } from '../public/shared/space-layout.js';
import { sheetKey } from '../public/shared/solids.js';

const COUNTED_KEY = 'ink_by_person';

export const facesOf = (solid) => getShape(solid).faces.length;
export const priceOf = (solid, emptyShare, limits) => Math.round(limits.UNLOCK_FACE_INK * facesOf(solid) * (1 + emptyShare));

export function createUnlocks(dbCtx) {
  const { db, stmts } = dbCtx;
  const sql = {
    add: db.prepare(`INSERT INTO ink_by_person (sheet_id, user_id, ink) VALUES (?, ?, MAX(0, ?))
      ON CONFLICT (sheet_id, user_id) DO UPDATE SET ink = MAX(0, ink + ?3)`),
    // ?1 the person, ?2 the big canvas
    earned: db.prepare(`SELECT COALESCE(SUM(i.ink * CASE WHEN s.owner_id = ?1 THEN 2 ELSE 1 END), 0) AS ink
      FROM ink_by_person i JOIN canvases c ON c.id = i.sheet_id LEFT JOIN spaces s ON s.home_id = COALESCE(c.parent_id, c.id)
      WHERE i.user_id = ?1 AND (COALESCE(c.parent_id, c.id) = ?2 OR s.main_id = ?2)`),
    unlocked: db.prepare('SELECT solid, price FROM space_unlocks WHERE main_id = ? AND user_id = ?'),
    unlock: db.prepare('INSERT OR IGNORE INTO space_unlocks (main_id, user_id, solid, price, created_at) VALUES (?, ?, ?, ?, ?)'),
    owned: db.prepare('SELECT home_id, solid FROM spaces WHERE main_id = ? AND owner_id = ? AND removed_at IS NULL'),
    faces: db.prepare(`SELECT c.face, SUM(i.ink) AS ink FROM canvases c JOIN ink_by_person i ON i.sheet_id = c.id
      WHERE c.id = ?1 OR c.parent_id = ?1 GROUP BY c.id`),
  };

  // A mark came (ink > 0) or went (ink < 0). Of people without an account only what they draw in spaces is noted.
  function note(sheet, userId, ink) {
    if (!sheet || !(Math.abs(ink) > 0)) return;
    if (userId == null && (sheet.parent_id == null ? sheet : stmts.getCanvasById.get(sheet.parent_id)).space_id == null) return;
    sql.add.run(sheet.id, userId ?? 0, ink);
  }

  // How much of the person's spaces is still empty: 0 to 1
  function emptyShare(mainId, userId, limits) {
    let all = 0, used = 0;
    for (const { home_id: home, solid } of sql.owned.all(mainId, userId)) {
      const ink = new Map(sql.faces.all(home).map((r) => [r.face, r.ink]));
      const n = facesOf(solid);
      all += n;
      for (let i = 0; i < n; i++) if ((ink.get(solid === 'flat' ? null : sheetKey(solid, i)) ?? 0) >= limits.FACE_USED_INK) used++;
    }
    return all === 0 ? 1 : 1 - used / all;
  }

  function progress(mainId, userId, limits) {
    const rows = sql.unlocked.all(mainId, userId);
    const unlocked = SHAPES.filter((s) => s === 'flat' || rows.some((r) => r.solid === s));
    const next = SHAPES.find((s) => !unlocked.includes(s)) ?? null;
    const have = Math.max(0, sql.earned.get(userId, mainId).ink - rows.reduce((sum, r) => sum + r.price, 0));
    return { unlocked, next, have };
  }

  return {
    note,
    unlocked: (mainId, userId, limits) => progress(mainId, userId, limits).unlocked,
    // What comes next: { solid, price, have, least }, or null. `least`: the price once every face is in use.
    next(mainId, userId, limits) {
      const { next, have } = progress(mainId, userId, limits);
      return next && { solid: next, have: Math.round(have), price: priceOf(next, emptyShare(mainId, userId, limits), limits), least: priceOf(next, 0, limits) };
    },
    // Opens what the person has enough ink for and returns those shapes. For a transaction.
    open(mainId, userId, limits, nowMs) {
      const opened = [];
      for (;;) {
        const { next, have } = progress(mainId, userId, limits);
        if (!next || have < priceOf(next, 0, limits)) return opened;
        const price = priceOf(next, emptyShare(mainId, userId, limits), limits);
        if (have < price) return opened;
        sql.unlock.run(mainId, userId, next, price, nowMs);
        opened.push(next);
      }
    },
    // Once, when v2.1 starts for the first time: the ink of the marks that are there already
    countOld() {
      if (stmts.getMeta.get(COUNTED_KEY)) return;
      const open = stmts.getOpenCanvas.get();
      const sums = new Map();
      if (open) {
        const roots = [open, ...stmts.listSpaceHomes.all(open.id)];
        for (const root of roots) {
          for (const sheet of [root, ...stmts.listChildSheets.all(root.id)]) {
            for (const r of dbCtx.marks.each(sheet.id)) {
              if (r.removed_at != null || (r.user_id == null && root.space_id == null)) continue;
              const key = `${sheet.id} ${r.user_id ?? 0}`;
              sums.set(key, (sums.get(key) || 0) + r.ink);
            }
          }
        }
        dbCtx.marks.forget();
      }
      dbCtx.tx(() => {
        for (const [key, ink] of sums) sql.add.run(...key.split(' ').map(Number), ink);
        stmts.setMeta.run(COUNTED_KEY, '1');
      });
    },
  };
}
