// Short memory of live events, so a tile that was still loading when they arrived does not miss them.

const MAX_STROKES = 400;
const MAX_IDS = 4000;

function trim(map, max) {
  while (map.size > max) map.delete(map.keys().next().value);
}

export function createLiveJournal() {
  const added = new Map(); // stroke id -> { sheetId, stroke, bbox }
  const removed = new Map(); // stroke id -> true
  const flags = new Map(); // stroke id -> Safe Mode code

  return {
    noteStroke(sheetId, stroke, bbox) {
      removed.delete(stroke.id);
      added.set(stroke.id, { sheetId, stroke, bbox });
      trim(added, MAX_STROKES);
    },
    noteRemoved(ids) {
      for (const id of ids) {
        added.delete(id);
        removed.set(id, true);
      }
      trim(removed, MAX_IDS);
    },
    noteFlags(updates) {
      for (const u of updates) flags.set(u.id, u.f || 0);
      trim(flags, MAX_IDS);
    },
    addedOn: (sheetId) => Array.from(added.values()).filter((e) => e.sheetId === sheetId),
    isRemoved: (id) => removed.has(id),
    flagOf: (id) => flags.get(id),
    clear() {
      added.clear();
      removed.clear();
      flags.clear();
    },
  };
}
