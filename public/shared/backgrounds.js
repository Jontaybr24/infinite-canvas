// The paper of a space: one color or a gradient over its faces. Used by the page and by the server.
// { type: 'color' | 'linear' | 'radial', colors: ['#rrggbb', ...], angle }

import { getShape } from './space-layout.js';

export const MAX_COLORS = 4;
export const ANGLES = Object.freeze([0, 45, 90, 135, 180, 225, 270, 315]);

const HEX = /^#[0-9a-f]{6}$/;
// As it is saved: null for none, undefined when it is wrong
export function cleanBackground(raw) {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.colors) || !raw.colors.every((c) => typeof c === 'string' && HEX.test(c.toLowerCase()))) return undefined;
  const colors = raw.colors.map((c) => c.toLowerCase());
  if (raw.type === 'color') return colors.length === 1 ? { type: 'color', colors } : undefined;
  if (colors.length < 2 || colors.length > MAX_COLORS) return undefined;
  if (raw.type === 'radial') return { type: 'radial', colors };
  if (raw.type === 'linear' && ANGLES.includes(raw.angle)) return { type: 'linear', colors, angle: raw.angle };
  return undefined;
}

// How far a background reaches from the middle, in inner radii: along its direction, or all around
export const cornerDist = (solid) => Math.max(...getShape(solid).faces[0].poly.map(([u, v]) => Math.hypot(u, v)));
export function gradientEnd(bg, corner) {
  const a = ((bg.angle ?? 0) * Math.PI) / 180;
  const far = (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a))) * corner * Math.SQRT1_2;
  return [Math.cos(a) * far, Math.sin(a) * far];
}

// The color of a background at (u, v), measured from the middle in inner radii, as [r, g, b]
export function backgroundColorAt(bg, u, v, corner = Math.SQRT2) {
  const list = bg.colors.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
  if (list.length === 1) return list[0];
  const [ex, ey] = gradientEnd(bg, corner);
  const t = bg.type === 'radial' ? Math.hypot(u, v) / corner : ((u * ex + v * ey) / (ex * ex + ey * ey) + 1) / 2;
  const at = Math.max(0, Math.min(1, t)) * (list.length - 1);
  const i = Math.min(list.length - 2, Math.floor(at));
  return list[i].map((c, k) => c + (list[i + 1][k] - c) * (at - i));
}
