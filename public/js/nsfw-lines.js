// Finds the strokes that may be a line of writing, before anything is read.

import { inFocus } from './nsfw-prepare.js';

// Strokes one person made one after the other that may form a line of writing. A jump away, a much larger
// or smaller stroke or another pen starts a new run.
export function writingLines(ownFeats, atLeast = 2) {
  const runs = [];
  let run = null;
  for (const f of ownFeats.slice().sort((a, b) => a.id - b.id)) {
    if (run) {
      const size = Math.max(run.size, f.extent);
      const pen = Math.max(f.width, run.width) / Math.max(1e-9, Math.min(f.width, run.width));
      if (f.extent <= run.size * 3 && pen <= 2 && Math.abs((f.drawZ || 0) - run.drawZ) <= 1.2
        && f.maxx >= run.minx - size * 0.35 && f.minx <= run.maxx + size * 2.1
        && f.cy >= run.last.cy - size * 1.3 && f.cy <= run.last.cy + size * 1.3) {
        run.feats.push(f);
        run.size = size;
        run.minx = Math.min(run.minx, f.minx);
        run.maxx = Math.max(run.maxx, f.maxx);
        if (!f.isDot) run.last = f;
        continue;
      }
    }
    run = { feats: [f], size: f.extent, width: f.width, drawZ: f.drawZ || 0, minx: f.minx, maxx: f.maxx, last: f };
    runs.push(run);
  }
  return runs.map((r) => withoutFrames(r.feats)).filter((r) => r.length >= atLeast);
}

// Bubbles, circles, brackets and lines drawn around or under a word are no part of the writing.
function withoutFrames(run) {
  if (run.length < 5) return run;
  const sizes = run.filter((f) => !f.isDot).map((f) => f.extent).sort((a, b) => a - b);
  if (sizes.length === 0) return run;
  const most = sizes[sizes.length >> 1] * 3;
  return run.filter((f) => f.extent <= most);
}

// "s-h-i-t" and "s.h.i.t": dots and dashes standing free between the letters
export function withoutSeparators(run) {
  if (run.length < 5 || run.length > 80) return run;
  const tall = run.reduce((h, f) => Math.max(h, f.h), 0);
  const isFree = (f) => (f.isDot || (f.h < tall * 0.2 && f.w < tall * 0.7))
    && run.every((o) => o === f || o.isDot || o.minx > f.maxx + tall * 0.02 || o.maxx < f.minx - tall * 0.02);
  const free = new Set(run.filter(isFree));
  return free.size >= 2 ? run.filter((f) => !free.has(f)) : run;
}

const MAX_JOINT_STROKES = 40;
const MAX_JOINT_TRIES = 12; // per line
const MAX_JOINT_PEOPLE = 8; // more others than that on one spot are drawing, not writing
const MAX_NEIGHBORS = 400; // per line; far more than a check of one new stroke looks at

function lineBox(feats) {
  const box = { feats, minx: Infinity, maxx: -Infinity, miny: Infinity, maxy: -Infinity, tall: 0, drawZ: feats[0].drawZ || 0, artist: feats[0].rec.artist || '' };
  for (const f of feats) {
    box.minx = Math.min(box.minx, f.minx);
    box.maxx = Math.max(box.maxx, f.maxx);
    box.miny = Math.min(box.miny, f.miny);
    box.maxy = Math.max(box.maxy, f.maxy);
    box.tall = Math.max(box.tall, f.h);
  }
  return box;
}

// Could two lines be parts of the same word? Letters of a similar size next to each other in one row.
function adjoin(a, b) {
  const tall = Math.max(a.tall, b.tall);
  const low = Math.min(a.tall, b.tall);
  return tall <= low * 2.5 && Math.abs(a.drawZ - b.drawZ) <= 1.2
    && Math.max(a.minx - b.maxx, b.minx - a.maxx) < tall * 1.2
    && Math.min(a.maxy, b.maxy) - Math.max(a.miny, b.miny) > low * 0.5;
}

// Every pair of lines that adjoin, found from left to right among lines of about the same size.
function neighborsOf(lines) {
  const near = new Map(lines.map((l) => [l, []]));
  const open = new Map(); // size step -> lines that the next one may still touch
  for (const l of lines.slice().sort((a, b) => a.minx - b.minx)) {
    const step = Math.round(Math.log2(l.tall));
    for (let k = step - 2; k <= step + 2; k++) {
      const row = open.get(k);
      if (!row) continue;
      let n = 0;
      for (const o of row) {
        if (o.maxx + o.tall * 3 < l.minx) continue;
        row[n++] = o;
        const a = near.get(o);
        const b = near.get(l);
        if (a.length < MAX_NEIGHBORS && b.length < MAX_NEIGHBORS && adjoin(o, l)) { a.push(l); b.push(o); }
      }
      row.length = n;
    }
    if (!open.has(step)) open.set(step, []);
    open.get(step).push(l);
  }
  return near;
}

// Words that two or three people wrote together: the lines of these people that adjoin, from left to right.
// What others drew in the same place is left out. `linesByArtist`: lists of lines, one list per person.
export function jointLines(linesByArtist, focus) {
  const lines = linesByArtist.flat().filter((l) => l.length <= MAX_JOINT_STROKES).map(lineBox).filter((l) => l.tall > 0);
  const near = neighborsOf(lines);
  const out = [];
  const seen = new Set();
  const othersAt = (l) => [...new Set(near.get(l).map((o) => o.artist))].filter((a) => a !== l.artist);
  const crowded = new Set(lines.filter((l) => othersAt(l).length > MAX_JOINT_PEOPLE));
  // The lines of `artists` that can be reached from `from`, or null when they are too many for a word
  const gather = (from, artists) => {
    const group = new Set([from]);
    let strokes = from.feats.length;
    for (const l of group) {
      for (const o of near.get(l)) {
        if (!artists.has(o.artist) || group.has(o)) continue;
        strokes += o.feats.length;
        if (strokes > MAX_JOINT_STROKES || crowded.has(o)) return null;
        group.add(o);
      }
    }
    return [...group];
  };
  const add = (group) => {
    if (!group) return;
    const feats = group.flatMap((l) => l.feats).sort((a, b) => a.minx - b.minx || a.id - b.id);
    if (feats.length < 3) return;
    const key = feats.map((f) => f.id).join();
    if (seen.has(key)) return;
    seen.add(key);
    const inside = new Set(group);
    out.push({ feats: withoutFrames(feats), beside: [...new Set(group.flatMap((l) => near.get(l)))].filter((l) => !inside.has(l)) });
  };
  for (const l of lines) {
    if (focus && !l.feats.some((f) => inFocus(f, focus))) continue;
    if (crowded.has(l)) continue;
    let tries = 0;
    for (const a of othersAt(l)) {
      if (++tries > MAX_JOINT_TRIES) break;
      const two = gather(l, new Set([l.artist, a]));
      if (!two) continue; // with a third person there would only be more
      add(two);
      const third = new Set(two.flatMap((o) => near.get(o)).map((o) => o.artist));
      for (const b of third) {
        if (b === a || b === l.artist) continue;
        if (++tries > MAX_JOINT_TRIES) break;
        add(gather(l, new Set([l.artist, a, b])));
      }
    }
  }
  return out;
}

// Does a line of somebody else go on where the word begins or ends? Then it is a piece of a longer word ("cl" + "ass").
export function goesOn(hit, beside) {
  const tall = hit.maxy - hit.miny;
  return beside.some((l) => l.tall > tall * 0.45 && l.tall < tall * 2.4
    && Math.min(l.maxy, hit.maxy) - Math.max(l.miny, hit.miny) > Math.min(l.tall, tall) * 0.6
    && Math.max(l.minx - hit.maxx, hit.minx - l.maxx) > tall * -0.2 && Math.max(l.minx - hit.maxx, hit.minx - l.maxx) < tall * 0.45);
}
