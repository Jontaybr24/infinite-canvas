// Continuous flowing infinity symbol made entirely out of ASCII characters for all sign-in screens.
// Respects prefers-reduced-motion by rendering a crisp static ASCII infinity frame.

const THEMES = {
  cyan: {
    bg: '#03050d',
    glowA: [56, 189, 248],
    glowB: [167, 139, 250],
    core: [224, 242, 254],
    ambient: 'rgba(56, 189, 248, 0.10)',
  },
  purple: {
    bg: '#05020d',
    glowA: [192, 132, 252],
    glowB: [232, 121, 249],
    core: [250, 232, 255],
    ambient: 'rgba(192, 132, 252, 0.10)',
  },
  blue: {
    bg: '#020612',
    glowA: [56, 189, 248],
    glowB: [96, 165, 250],
    core: [219, 234, 254],
    ambient: 'rgba(96, 165, 250, 0.10)',
  },
};

// Pure printable ASCII glyphs ordered from faint edge to dense luminous core
const RIBBON_CHARS = '.:~-=+*oO08&%#@';
const STREAM_CHARS = '018oO+*=@#%&$~:-';
const AMBIENT_CHARS = '.,:;~-`';

// Pre-sample Lemniscate of Bernoulli curve with uniform-ish arc-length progression
const CURVE_N = 280;
const curveX = new Float32Array(CURVE_N);
const curveY = new Float32Array(CURVE_N);
const curveS = new Float32Array(CURVE_N);
{
  let acc = 0;
  let px = 1, py = 0;
  for (let i = 0; i < CURVE_N; i++) {
    const t = (i / CURVE_N) * Math.PI * 2;
    const s = Math.sin(t);
    const c = Math.cos(t);
    const den = 1 + s * s;
    const x = c / den;
    const y = (s * c) / den;
    curveX[i] = x;
    curveY[i] = y;
    if (i > 0) acc += Math.hypot(x - px, y - py);
    curveS[i] = acc;
    px = x; py = y;
  }
  const totalLen = acc + Math.hypot(curveX[0] - px, curveY[0] - py);
  for (let i = 0; i < CURVE_N; i++) curveS[i] /= totalLen;
}

function initAsciiInfinity() {
  const canvas = document.getElementById('infinity-bg') || document.getElementById('matrix-bg');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const themeName = canvas.dataset.theme || 'cyan';
  const theme = THEMES[themeName] || THEMES.cyan;
  const reduceMotion = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let vw = 0, vh = 0, dpr = 1;
  let cols = 0, rows = 0, cellW = 11, cellH = 17, fontSize = 14;
  // Precomputed grid distance & curve arc position per ASCII cell
  let cellDist = new Float32Array(0);
  let cellArc = new Float32Array(0);
  let cellHash = new Uint8Array(0);

  function rebuildGrid() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    vw = window.innerWidth;
    vh = window.innerHeight;
    canvas.width = Math.max(1, Math.round(vw * dpr));
    canvas.height = Math.max(1, Math.round(vh * dpr));

    fontSize = vw < 520 ? 12 : 15;
    cellW = Math.round(fontSize * 0.64);
    cellH = Math.round(fontSize * 1.12);
    cols = Math.ceil(vw / cellW) + 1;
    rows = Math.ceil(vh / cellH) + 1;

    const total = cols * rows;
    cellDist = new Float32Array(total);
    cellArc = new Float32Array(total);
    cellHash = new Uint8Array(total);

    const cx = vw * 0.5;
    const cy = vh * 0.5;
    const scaleX = Math.min(vw * 0.44, vh * 0.72);
    const scaleY = scaleX * 1.08;

    for (let r = 0; r < rows; r++) {
      const ny = ((r + 0.5) * cellH - cy) / Math.max(1, scaleY);
      const rowOff = r * cols;
      for (let c = 0; c < cols; c++) {
        const nx = ((c + 0.5) * cellW - cx) / Math.max(1, scaleX);
        // Quick bounding reject for far corners
        let minD2 = 99;
        let bestS = 0;
        if (Math.abs(nx) < 1.38 && Math.abs(ny) < 0.78) {
          for (let i = 0; i < CURVE_N; i++) {
            const dx = nx - curveX[i];
            const dy = ny - curveY[i];
            const d2 = dx * dx + dy * dy;
            if (d2 < minD2) { minD2 = d2; bestS = curveS[i]; }
          }
        }
        const idx = rowOff + c;
        cellDist[idx] = Math.sqrt(minD2);
        cellArc[idx] = bestS;
        cellHash[idx] = ((c * 73 + r * 151 + c * r * 13) & 255);
      }
    }
  }

  function render(nowMs) {
    const t = reduceMotion ? 0 : nowMs * 0.001;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, vw, vh);

    ctx.font = `700 ${fontSize}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const ribbonRadius = 0.21;
    const haloRadius = 0.34;
    const [ar, ag, ab] = theme.glowA;
    const [br, bg, bb] = theme.glowB;
    const [cr, cg, cb] = theme.core;

    for (let r = 0; r < rows; r++) {
      const py = (r + 0.5) * cellH;
      const rowOff = r * cols;
      for (let c = 0; c < cols; c++) {
        const idx = rowOff + c;
        const d = cellDist[idx];
        const px = (c + 0.5) * cellW;

        if (d > haloRadius) {
          // Subtle sparse ambient ASCII field around the infinity symbol
          const h = cellHash[idx];
          if ((h & 7) === 0) {
            const ch = AMBIENT_CHARS[(h + Math.floor(t * 2)) % AMBIENT_CHARS.length];
            ctx.fillStyle = theme.ambient;
            ctx.fillText(ch, px, py);
          }
          continue;
        }

        const s = cellArc[idx];
        // Continuous directional flow along the infinity curve + twin travelling neon pulses
        const flow = (s * 24 - t * 3.6);
        const wave = 0.5 + 0.5 * Math.sin(flow * Math.PI * 2);
        const p1 = Math.exp(-(((s - (t * 0.24) % 1 + 1.5) % 1 - 0.5) * 9) ** 2);
        const p2 = Math.exp(-(((s - ((t * 0.24 + 0.5) % 1) + 1.5) % 1 - 0.5) * 9) ** 2);
        const pulse = Math.max(p1, p2);

        if (d <= ribbonRadius) {
          const coreFrac = 1 - d / ribbonRadius;
          const intensity = Math.min(1, coreFrac * 0.82 + wave * 0.22 + pulse * 0.48);
          const charIdx = Math.min(
            RIBBON_CHARS.length - 1,
            Math.max(0, Math.floor((intensity * 0.72 + ((Math.floor(s * 96 - t * 18) + cellHash[idx]) & 7) / 28) * RIBBON_CHARS.length)),
          );
          const ch = pulse > 0.58
            ? STREAM_CHARS[(Math.floor(s * 120 - t * 24) + cellHash[idx] + 1000) % STREAM_CHARS.length]
            : RIBBON_CHARS[charIdx];

          const mix = 0.5 + 0.5 * Math.sin((s * 2 - t * 0.35) * Math.PI * 2);
          let rr = ar * (1 - mix) + br * mix;
          let gg = ag * (1 - mix) + bg * mix;
          let bbv = ab * (1 - mix) + bb * mix;
          const hot = Math.max(0, Math.min(1, coreFrac * 0.55 + pulse * 0.75 - 0.35));
          rr = Math.round(rr * (1 - hot) + cr * hot);
          gg = Math.round(gg * (1 - hot) + cg * hot);
          bbv = Math.round(bbv * (1 - hot) + cb * hot);
          const alpha = Math.min(1, 0.28 + intensity * 0.72);
          ctx.fillStyle = `rgba(${rr},${gg},${bbv},${alpha.toFixed(2)})`;
          ctx.fillText(ch, px, py);
        } else {
          // Outer soft ASCII aura hugging the infinity symbol
          const fall = 1 - (d - ribbonRadius) / (haloRadius - ribbonRadius);
          const alpha = fall * fall * (0.28 + pulse * 0.25);
          if (alpha > 0.04) {
            const ch = RIBBON_CHARS[(cellHash[idx] + Math.floor(s * 40 - t * 8) + 1000) % 6];
            ctx.fillStyle = `rgba(${ar},${ag},${ab},${alpha.toFixed(2)})`;
            ctx.fillText(ch, px, py);
          }
        }
      }
    }
  }

  let raf = 0;
  let lastDraw = 0;
  function loop(now) {
    raf = 0;
    if (!document.hidden && now - lastDraw >= 30) {
      lastDraw = now;
      render(now);
    }
    if (!reduceMotion) raf = requestAnimationFrame(loop);
  }

  rebuildGrid();
  render(performance.now());
  if (!reduceMotion) raf = requestAnimationFrame(loop);

  window.addEventListener('resize', () => {
    rebuildGrid();
    render(performance.now());
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !reduceMotion && !raf) raf = requestAnimationFrame(loop);
  });
}

initAsciiInfinity();
