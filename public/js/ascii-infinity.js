// The infinity sign behind the sign-in card: a race track made of ASCII characters.
// The color runs around the loop from blue to purple and back, and bright runners race along it.
// Characters are painted once into a sprite sheet, a frame only redraws the cells that changed, and the
// canvas covers just the sign, so little of the screen is repainted. With reduced motion it shows one still frame.

const BG = [4, 5, 13]; // the page color in auth.css
const BLUE = [56, 132, 255];
const PURPLE = [176, 84, 255];
const WHITE = [255, 255, 255];
const SHADES = 16; // steps between blue and purple
// Brightness of halo, road, rail, trail and runner head: below 0 fades into the page, above 0 lights up
const TIERS = [-0.6, -0.3, 0.08, 0.4, 0.85];
const HALO = 0;
const ROAD = 1;
const RAIL = 2;

const GLYPHS = ' .:-=+*#@|/\\';
const CHEVRON = [0, 0, 0, 1, 2, 3]; // " .:-", thickest in front
const TRAIL = [8, 8, 7, 6, 6, 5, 5, 4, 3, 2, 1]; // a runner from head to tail
const RAIL_GLYPH = [4, 11, 9, 10]; // = \ | / by the direction of the track
const HALF_WIDTH = 0.135; // half the track, in curve units
const TALL = 0.354 * 1.08 + HALF_WIDTH; // half the height of the whole sign
const RUNNERS = [0.21, 0.235, 0.265]; // laps a second
const COLOR_LAPS = 0.11;
const ROAD_LAPS = 0.12;

// 0 is blue and 1 is purple. One lap goes blue, purple, blue with no jump anywhere.
export const purpleAt = (lap) => 0.5 - 0.5 * Math.cos(lap * Math.PI * 2);
const SHADE_AT = Uint8Array.from({ length: 256 }, (_, i) => Math.round(purpleAt(i / 256) * (SHADES - 1)));

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgb = (c) => `rgb(${c})`;

// Lemniscate of Bernoulli, and for each point how far round the loop it is. It crosses in the middle:
// the first half of the points is one pass through the crossing, the second half is the other.
const N = 360;
const CURVE_X = new Float32Array(N);
const CURVE_Y = new Float32Array(N);
const CURVE_S = new Float32Array(N);
let curveLength = 0;
for (let i = 0; i < N; i++) {
  const t = (i / N) * Math.PI * 2;
  const d = 1 + Math.sin(t) ** 2;
  CURVE_X[i] = Math.cos(t) / d;
  CURVE_Y[i] = (Math.sin(t) * Math.cos(t)) / d;
  if (i) curveLength += Math.hypot(CURVE_X[i] - CURVE_X[i - 1], CURVE_Y[i] - CURVE_Y[i - 1]);
  CURVE_S[i] = curveLength;
}
curveLength += Math.hypot(CURVE_X[0] - CURVE_X[N - 1], CURVE_Y[0] - CURVE_Y[N - 1]);
for (let i = 0; i < N; i++) CURVE_S[i] /= curveLength;

function start(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;
  const sheet = document.createElement('canvas');
  const card = document.querySelector('.auth-card');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const heads = new Float32Array(RUNNERS.length);
  let cw = 0; // one character cell, in device pixels
  let ch = 0;
  let sheetKey = '';
  // one entry per cell of the sign
  let count = 0;
  let cellX, cellY, arc, side, kind, glyph, shown;
  let roadSteps = 0; // chevron steps in one lap
  let lane = 0; // how far from the middle a runner reaches, in cells

  function paintSheet(fontPx) {
    const key = `${cw} ${ch} ${fontPx}`;
    if (key === sheetKey) return;
    sheetKey = key;
    sheet.width = cw * GLYPHS.length;
    sheet.height = ch * SHADES * TIERS.length;
    const s = sheet.getContext('2d', { alpha: false });
    s.fillStyle = rgb(BG);
    s.fillRect(0, 0, sheet.width, sheet.height);
    s.font = `700 ${fontPx}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
    s.textAlign = 'center';
    s.textBaseline = 'middle';
    for (let row = 0; row < SHADES * TIERS.length; row++) {
      const base = mix(BLUE, PURPLE, Math.floor(row / TIERS.length) / (SHADES - 1));
      const light = TIERS[row % TIERS.length];
      s.fillStyle = rgb(light < 0 ? mix(base, BG, -light) : mix(base, WHITE, light));
      for (let g = 1; g < GLYPHS.length; g++) s.fillText(GLYPHS[g], (g + 0.5) * cw, (row + 0.5) * ch, cw);
    }
  }

  // Sprite number: a row for each shade and brightness, a column for each character
  function stamp(x, y, id) {
    const col = id % GLYPHS.length;
    ctx.drawImage(sheet, col * cw, ((id - col) / GLYPHS.length) * ch, cw, ch, x, y, cw, ch);
  }

  function build() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = document.documentElement.clientWidth;
    const h = document.documentElement.clientHeight;

    // Above the card when there is room for a sign of fair size there, else behind the card
    const room = card ? card.offsetTop : 0;
    const fit = Math.min((w * 0.48) / (1 + HALF_WIDTH), (room * 0.44) / TALL, 440);
    const above = fit >= Math.min(w * 0.3, 180);
    const scale = above ? fit : Math.min(w * 0.44, h * 0.72);
    const midX = w / 2;
    const midY = above ? room / 2 : h / 2;

    const size = Math.max(9, Math.min(15, Math.round(scale / 20)));
    cw = Math.round(Math.max(5, Math.round(size * 0.62)) * dpr);
    ch = Math.round(size * 1.12 * dpr);
    paintSheet(Math.round(size * dpr));
    const cellW = cw / dpr;
    const cellH = ch / dpr;

    const px = CURVE_X.map((x) => midX + x * scale);
    const py = CURVE_Y.map((y) => midY + y * scale * 1.08);
    const half = HALF_WIDTH * scale;
    roadSteps = 6 * Math.round((curveLength * scale) / (cellW * 6));
    lane = (half * 0.55) / cellW;

    // only the cells the sign can reach
    const c0 = Math.max(0, Math.floor((midX - scale - half - cellH) / cellW));
    const c1 = Math.min(Math.ceil(w / cellW), Math.ceil((midX + scale + half + cellH) / cellW));
    const r0 = Math.max(0, Math.floor((midY - TALL * scale - cellH) / cellH));
    const r1 = Math.min(Math.ceil(h / cellH), Math.ceil((midY + TALL * scale + cellH) / cellH));
    canvas.width = Math.max(1, (c1 - c0) * cw);
    canvas.height = Math.max(1, (r1 - r0) * ch);
    Object.assign(canvas.style, {
      left: `${c0 * cellW}px`,
      top: `${r0 * cellH}px`,
      width: `${canvas.width / dpr}px`,
      height: `${canvas.height / dpr}px`,
    });
    ctx.fillStyle = rgb(BG);
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const most = Math.max(0, (c1 - c0) * (r1 - r0));
    cellX = new Int32Array(most);
    cellY = new Int32Array(most);
    arc = new Float32Array(most);
    side = new Float32Array(most);
    kind = new Uint8Array(most);
    glyph = new Uint8Array(most);
    shown = new Uint16Array(most);
    count = 0;

    // Direction of the track at point i, and half the size of a cell measured across it
    const across = (i) => {
      const before = (i + N - 1) % N;
      const after = (i + 1) % N;
      const angle = Math.atan2(py[after] - py[before], px[after] - px[before]);
      return { angle, edge: (Math.abs(Math.cos(angle)) * cellH + Math.abs(Math.sin(angle)) * cellW) / 2 };
    };

    for (let r = r0; r < r1; r++) {
      const y = (r + 0.5) * cellH;
      for (let c = c0; c < c1; c++) {
        const x = (c + 0.5) * cellW;
        // the nearest point of each pass
        let a = 0;
        let b = N / 2;
        let da = Infinity;
        let db = Infinity;
        for (let i = 0; i < N; i++) {
          const d = (x - px[i]) ** 2 + (y - py[i]) ** 2;
          if (i < N / 2) {
            if (d < da) { da = d; a = i; }
          } else if (d < db) { db = d; b = i; }
        }
        let i = da < db ? a : b;
        let d = Math.sqrt(Math.min(da, db));
        // At the crossing the second pass goes over the first, which breaks just short of it
        if (Math.abs(x - midX) < scale * 0.4) {
          const over = Math.sqrt(db);
          const reach = half + across(b).edge;
          if (over <= reach) { i = b; d = over; }
          else if (over <= reach + cellW * 1.5) continue;
          else { i = a; d = Math.sqrt(da); }
        }
        const { angle, edge } = across(i);
        let type = ROAD;
        if (Math.abs(d - half) <= edge) type = RAIL;
        else if (d > half) {
          if (d > half + cellH || (c * 7 + r * 13) % 5) continue;
          type = HALO;
        }
        cellX[count] = (c - c0) * cw;
        cellY[count] = (r - r0) * ch;
        arc[count] = CURVE_S[i];
        side[count] = d / cellW;
        kind[count] = type;
        glyph[count] = type === RAIL ? RAIL_GLYPH[(Math.round(angle / (Math.PI / 4)) + 4) % 4] : 1;
        count++;
      }
    }
  }

  function frame(t) {
    const turn = 1 - ((t * COLOR_LAPS) % 1);
    const flow = 6 - ((t * ROAD_LAPS * roadSteps) % 6);
    for (let k = 0; k < heads.length; k++) heads[k] = (t * RUNNERS[k] + k / heads.length) % 1;

    for (let i = 0; i < count; i++) {
      const s = arc[i];
      let tier = kind[i];
      let g = tier === ROAD ? CHEVRON[((s * roadSteps + side[i] + flow) | 0) % 6] : glyph[i];
      for (let k = 0; k < heads.length; k++) {
        let behind = heads[k] - s;
        if (behind < 0) behind += 1;
        if (behind >= 0.1) continue;
        if (kind[i] === RAIL) {
          if (behind < 0.03) tier = RAIL + 1; // the rails light up as a runner passes
        } else if (kind[i] === ROAD && side[i] <= lane) {
          tier = behind < 0.014 ? 4 : behind < 0.05 ? 3 : 2;
          g = TRAIL[(behind * 110) | 0];
        }
      }
      const id = g ? (SHADE_AT[((s + turn) * 256) & 255] * TIERS.length + tier) * GLYPHS.length + g : 0;
      if (id !== shown[i]) {
        shown[i] = id;
        stamp(cellX[i], cellY[i], id);
      }
    }
  }

  const draw = () => frame(still.matches ? 2 : performance.now() / 1000);
  let raf = 0;
  let last = 0;
  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (now - last < 32) return; // no more than 30 frames a second
    last = now;
    frame(now / 1000);
  }
  function play() {
    cancelAnimationFrame(raf);
    draw();
    if (!still.matches && !document.hidden) raf = requestAnimationFrame(loop);
  }

  build();
  play();

  let resizing = 0;
  addEventListener('resize', () => {
    cancelAnimationFrame(resizing);
    resizing = requestAnimationFrame(() => { build(); draw(); });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelAnimationFrame(raf);
    else play();
  });
  still.addEventListener('change', play);
}

if (typeof document !== 'undefined') {
  const canvas = document.getElementById('infinity-bg');
  if (canvas) start(canvas);
}
