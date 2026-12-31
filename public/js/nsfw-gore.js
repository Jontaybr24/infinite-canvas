// Finds splattered blood: a dark red spot with drops of the same red and many sizes thrown out all around
// it, and hardly anything else in the picture. Apples, hearts, ladybugs and red paint do not look like that.

import { parseHexRgb, sameInk } from './nsfw-features.js';

const MIN_DROPS = 7;
const SECTORS = 8;

export function isBloodRed(hex) {
  const rgb = parseHexRgb(hex);
  return Boolean(rgb) && rgb[0] >= 100 && rgb[0] <= 205 && rgb[1] <= 45 && rgb[2] <= 50;
}

// Returns the strokes of the splatter, or null.
export function detectBloodSplatter(feats) {
  const red = feats.filter((f) => isBloodRed(f.rec.color));
  if (red.length <= MIN_DROPS) return null;
  const spots = red.filter((f) => f.aspect <= 3 && (f.isClosed || f.pathLen >= f.extent * 2.5));
  for (const spot of spots.sort((a, b) => b.extent - a.extent).slice(0, 3)) {
    const found = splatterAround(spot, feats);
    if (found) return found;
  }
  return null;
}

function splatterAround(spot, feats) {
  const size = spot.extent;
  const x = (spot.minx + spot.maxx) / 2;
  const y = (spot.miny + spot.maxy) / 2;
  const sectors = new Set();
  const found = [];
  let others = 0;
  let drops = 0;
  let least = Infinity;
  let most = 0;
  for (const f of feats) {
    const dx = (f.cx - x) / Math.max(spot.w, size * 0.4);
    const dy = (f.cy - y) / Math.max(spot.h, size * 0.4);
    const away = Math.sqrt(dx * dx + dy * dy);
    if (away > 2 || f.extent > size * 1.5) continue;
    if (!sameInk(f.rec.color, spot.rec.color)) { if (away < 1.3) others++; continue; }
    found.push(f);
    const across = Math.max(f.w, f.h) + f.width;
    if (across > size * 0.3 || away < 0.4) continue;
    drops++;
    sectors.add(Math.floor((Math.atan2(dy, dx) / (Math.PI * 2) + 1) * SECTORS) % SECTORS);
    if (across < least) least = across;
    if (across > most) most = across;
  }
  if (drops < MIN_DROPS || others > found.length * 0.25 || sectors.size < 5 || most < least * 1.8) return null;
  return found;
}
