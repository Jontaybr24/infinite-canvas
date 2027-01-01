// Which marks the eraser may take from somebody with an account: all of their own, however old.
// Marks never say whose they are, so the page asks about the ones the eraser touched; the answer only
// names this person's.

const MAX_IDS = 100; // as many as the server looks up at once

export function createOwnMarks({ fetchOwn, isSignedIn }) {
  const known = new Map(); // id -> mine or not
  const asking = new Map(); // id -> the answer on its way

  async function load(ids) {
    const res = await fetchOwn(ids).catch(() => null);
    const mine = new Set(res?.ok ? res.data.ids : []);
    for (const id of ids) {
      asking.delete(id);
      if (res?.ok) known.set(id, mine.has(id));
    }
    return mine;
  }

  // Resolves to those of `ids` that belong to this person
  async function find(ids) {
    if (!isSignedIn()) return [];
    const fresh = ids.filter((id) => typeof id === 'number' && !known.has(id) && !asking.has(id));
    for (let i = 0; i < fresh.length; i += MAX_IDS) {
      const part = fresh.slice(i, i + MAX_IDS);
      const answer = load(part);
      for (const id of part) asking.set(id, answer);
    }
    const found = await Promise.all(ids.map(async (id) => known.get(id) ?? (await asking.get(id))?.has(id) ?? false));
    return ids.filter((_, i) => found[i]);
  }

  return { find, has: (id) => isSignedIn() && known.get(id) === true, forget: (id) => known.delete(id) };
}
