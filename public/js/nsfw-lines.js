// Finds the strokes that may be a line of writing, before anything is read.

// Strokes one person made one after the other that may form a line of writing. A jump away, a much larger
// or smaller stroke or another pen starts a new run.
export function writingLines(ownFeats) {
  const runs = [];
  let run = null;
  for (const f of ownFeats.slice().sort((a, b) => a.id - b.id)) {
    if (run) {
      const size = Math.max(run.size, f.extent);
      const pen = Math.max(f.width, run.width) / Math.max(1e-9, Math.min(f.width, run.width));
      if (f.extent <= run.size * 3 && pen <= 2 && Math.abs((f.drawZ || 0) - run.drawZ) <= 1.2
        && f.maxx >= run.minx - size * 0.35 && f.minx <= run.maxx + size * 1.8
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
  return runs.map((r) => withoutFrames(r.feats)).filter((r) => r.length >= 2);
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
