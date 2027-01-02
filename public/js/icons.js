// The line icons of the toolbars, drawn with SVG paths in a 20 x 20 box.

const NS = 'http://www.w3.org/2000/svg';
const PATHS = {
  picker: 'M14.5 3.5l2 2-1.8 1.8 1 1-1.2 1.2-1-1-5.8 5.8-3.2.7.7-3.2 5.8-5.8-1-1 1.2-1.2 1 1 1.8-1.8z',
  lock: 'M6.5 9V6.5a3.5 3.5 0 017 0V9M5 9h10a1.5 1.5 0 011.5 1.5v5A1.5 1.5 0 0115 17H5a1.5 1.5 0 01-1.5-1.5v-5A1.5 1.5 0 015 9z',
  unlock: 'M6.5 9V6.5a3.5 3.5 0 016.8-1.2M5 9h10a1.5 1.5 0 011.5 1.5v5A1.5 1.5 0 0115 17H5a1.5 1.5 0 01-1.5-1.5v-5A1.5 1.5 0 015 9z',
  undo: 'M7 7L3.5 10.5 7 14M4 10.5h7.5a4 4 0 010 8H9',
  erase: 'M12.5 4.5l4 4-6.5 6.5H6l-2.5-2.5 9-8zM8 15h8.5',
  hand: 'M10 3v8M7 5v6M13 5.5V11M15.5 8.5V12a5 5 0 01-5 5H9a4.5 4.5 0 01-4.5-4.5V9',
  guides: 'M2.5 5.5h12v12h-12zM5.5 5.5l3-3h9v9l-3 3M14.5 5.5l3-3M6 9h5v5H6z',
  shapes: 'M8 8h4v4H8zM10 1.8l2 3H8zM17.2 8.6l-1 3h-2.6l-1-3M15.8 6.6l1.4 2M2.8 8.6l1 3h2.6l1-3M4.2 6.6l-1.4 2M8 18h4l1-2.6H7z',
  place: 'M10 18s5.5-5 5.5-9.7a5.5 5.5 0 10-11 0C4.5 13 10 18 10 18zM10 10.4a2.1 2.1 0 100-4.2 2.1 2.1 0 000 4.2z',
  bookmark: 'M6 3.5h8a1 1 0 011 1V17l-5-3.5L5 17V4.5a1 1 0 011-1z',
  left: 'M12 4.5L6.5 10l5.5 5.5',
  right: 'M8 4.5l5.5 5.5L8 15.5',
  enter: 'M10 3v9M6.5 8.5L10 12l3.5-3.5M4 16.5h12',
  brush3d: 'M10 2.5l6.5 3.7v7.6L10 17.5l-6.5-3.7V6.2zM3.5 6.2L10 10l6.5-3.8M10 10v7.5',
  depth: 'M10 2.5v15M6.5 6L10 2.5 13.5 6M6.5 14l3.5 3.5 3.5-3.5',
  plus: 'M10 4v12M4 10h12',
  minus: 'M4 10h12',
  menu: 'M3.5 5.5h13M3.5 10h13M3.5 14.5h13',
  share: 'M8.5 11.5l3-3M10.5 6.5l1.6-1.6a2.8 2.8 0 014 4L14.5 10.5M9.5 13.5l-1.6 1.6a2.8 2.8 0 01-4-4L5.5 9.5',
};
const SHAPES = {
  flat: 'M4 4h12v12H4z',
  tetrahedron: 'M10 2.5L17.5 15 10 17.5 2.5 15zM10 2.5v15',
  cube: 'M10 2l7 4v8l-7 4-7-4V6zM3 6l7 4 7-4M10 10v8',
  octahedron: 'M10 1.8L17.5 10 10 18.2 2.5 10zM2.5 10l6 2 9-2M10 1.8L8.5 12l1.5 6.2',
  dodecahedron: 'M10 1.8l5 1.6 3 4.2v4.8l-3 4.2-5 1.6-5-1.6-3-4.2V7.6l3-4.2zM10 5.8l4.2 3-1.6 5H7.4l-1.6-5zM10 1.8v4M18 7.6l-3.8 1.2M15 16.6l-2.4-2.8M5 16.6l2.4-2.8M2 7.6l3.8 1.2',
  icosahedron: 'M10 1.8l7.2 4.1v8.2L10 18.2l-7.2-4.1V5.9zM10 5.6l4.3 7H5.7zM10 1.8v3.8M17.2 5.9L10 5.6 2.8 5.9M17.2 5.9l-2.9 6.7 2.9 1.5M2.8 5.9l2.9 6.7-2.9 1.5M10 18.2l4.3-5.6M10 18.2l-4.3-5.6',
};

function draw(d, size, width) {
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 20 20', width: size, height: size, fill: 'none', stroke: 'currentColor',
    'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(k, v);
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}

export const icon = (name, size = 16) => draw(PATHS[name], size, 1.8);
export const shapeIcon = (name, size = 16) => draw(SHAPES[name] || SHAPES.flat, size, 1.4);
