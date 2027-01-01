// Brush metadata table (pure data, shared by server and browser).
// Keep data tables separate from drawing logic.

export const BRUSH_FAMILIES = Object.freeze([
  { id: 'line', label: 'Line' },
  { id: 'pressure', label: 'Ink' },
  { id: 'dry', label: 'Dry' },
  { id: 'wet', label: 'Wet' },
  { id: 'air', label: 'Air' },
]);

export const BRUSH_META = Object.freeze([
  // Line (6)
  Object.freeze({ id: 'pen', name: 'Pen', family: 'line', minWidth: 0.5, maxWidth: 120, reach: 0.7 }),
  Object.freeze({ id: 'fineliner', name: 'Fineliner', family: 'line', minWidth: 0.2, maxWidth: 40, reach: 0.65 }),
  Object.freeze({ id: 'marker', name: 'Marker', family: 'line', minWidth: 2, maxWidth: 200, reach: 0.8 }),
  Object.freeze({ id: 'highlighter', name: 'Highlighter', family: 'line', minWidth: 6, maxWidth: 240, reach: 0.85 }),
  Object.freeze({ id: 'dashed', name: 'Dashed', family: 'line', minWidth: 0.5, maxWidth: 120, reach: 0.75 }),
  Object.freeze({ id: 'dotted', name: 'Dotted', family: 'line', minWidth: 0.5, maxWidth: 120, reach: 0.8 }),
  // Pressure / speed (4)
  Object.freeze({ id: 'ink-brush', name: 'Ink Brush', family: 'pressure', minWidth: 1, maxWidth: 200, reach: 1.1 }),
  Object.freeze({ id: 'calligraphy', name: 'Calligraphy', family: 'pressure', minWidth: 2, maxWidth: 200, reach: 1.1 }),
  Object.freeze({ id: 'quill', name: 'Quill', family: 'pressure', minWidth: 0.5, maxWidth: 120, reach: 0.95 }),
  Object.freeze({ id: 'ribbon', name: 'Ribbon', family: 'pressure', minWidth: 2, maxWidth: 220, reach: 1.15 }),
  // Dry (5)
  Object.freeze({ id: 'pencil', name: 'Pencil', family: 'dry', minWidth: 0.5, maxWidth: 80, reach: 0.95 }),
  Object.freeze({ id: 'crayon', name: 'Crayon', family: 'dry', minWidth: 2, maxWidth: 180, reach: 1.1 }),
  Object.freeze({ id: 'chalk', name: 'Chalk', family: 'dry', minWidth: 3, maxWidth: 220, reach: 1.2 }),
  Object.freeze({ id: 'charcoal', name: 'Charcoal', family: 'dry', minWidth: 2, maxWidth: 200, reach: 1.25 }),
  Object.freeze({ id: 'dry-bristle', name: 'Dry Bristle', family: 'dry', minWidth: 3, maxWidth: 220, reach: 1.15 }),
  // Wet (3)
  Object.freeze({ id: 'watercolor', name: 'Watercolor', family: 'wet', minWidth: 4, maxWidth: 320, reach: 1.6 }),
  Object.freeze({ id: 'wet-ink', name: 'Wet Ink', family: 'wet', minWidth: 1, maxWidth: 180, reach: 1.7 }),
  Object.freeze({ id: 'splatter', name: 'Splatter', family: 'wet', minWidth: 2, maxWidth: 240, reach: 3.0 }),
  // Air / effects (4)
  Object.freeze({ id: 'spray', name: 'Spray', family: 'air', minWidth: 4, maxWidth: 360, reach: 2.2 }),
  Object.freeze({ id: 'neon', name: 'Neon', family: 'air', minWidth: 1, maxWidth: 160, reach: 2.0 }),
  Object.freeze({ id: 'stipple', name: 'Stipple', family: 'air', minWidth: 2, maxWidth: 220, reach: 1.8 }),
  Object.freeze({ id: 'stars', name: 'Stars', family: 'air', minWidth: 2, maxWidth: 200, reach: 2.2 }),
]);

export const BRUSH_META_MAP = Object.freeze(
  Object.fromEntries(BRUSH_META.map((b) => [b.id, b]))
);

// How far the paint of a line reaches to each side; in 3D never less than its width
export const padOf = ({ brush, width }) => width * (BRUSH_META_MAP[brush]?.reach ?? 0.8);
export const padIn3D = (mark) => Math.max(mark.width, padOf(mark));
