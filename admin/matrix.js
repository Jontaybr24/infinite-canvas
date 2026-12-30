// Neon Matrix rain over a wall of dark/black 0s for /master/login (purple) and /mod/login (blue).

const GLYPHS = 'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン0123456789ABCDEF#$%*+=<>';

const THEMES = {
  purple: {
    bg: '#030108',
    zero: 'rgba(138, 72, 214, 0.14)',
    zeroDim: 'rgba(18, 12, 28, 0.92)',
    trail: 'rgba(168, 85, 247, 0.72)',
    mid: 'rgba(192, 132, 252, 0.9)',
    head: '#f5d0fe',
    glow: 'rgba(168, 85, 247, 0.85)',
  },
  blue: {
    bg: '#01050c',
    zero: 'rgba(56, 189, 248, 0.14)',
    zeroDim: 'rgba(10, 18, 30, 0.92)',
    trail: 'rgba(14, 165, 233, 0.74)',
    mid: 'rgba(56, 189, 248, 0.92)',
    head: '#e0f2fe',
    glow: 'rgba(56, 189, 248, 0.85)',
  },
};

function initMatrix() {
  const canvas = document.getElementById('matrix-bg');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const themeKey = canvas.dataset.theme === 'blue' ? 'blue' : 'purple';
  const palette = THEMES[themeKey];
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const cellW = 18;
  const cellH = 22;
  let cols = 0;
  let rows = 0;
  let drops = [];
  let zeroWall = null;
  let rafId = 0;
  let lastTs = 0;

  function makeZeroWall(w, h) {
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const octx = off.getContext('2d');
    octx.fillStyle = palette.bg;
    octx.fillRect(0, 0, w, h);
    octx.font = '700 15px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
    octx.textAlign = 'center';
    octx.textBaseline = 'middle';
    for (let r = 0; r < rows; r++) {
      const y = r * cellH + cellH * 0.5;
      for (let c = 0; c < cols; c++) {
        const x = c * cellW + cellW * 0.5;
        // Subtle checkerboard depth so the wall of black 0s reads crisply without glare
        const hash = ((c * 37 + r * 73) ^ (c * r)) & 7;
        octx.fillStyle = hash === 0 ? palette.zero : palette.zeroDim;
        octx.fillText('0', x, y);
      }
    }
    return off;
  }

  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(320, window.innerWidth);
    const h = Math.max(320, window.innerHeight);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    cols = Math.ceil(w / cellW) + 1;
    rows = Math.ceil(h / cellH) + 1;
    zeroWall = makeZeroWall(w, h);

    drops = new Array(cols);
    for (let c = 0; c < cols; c++) {
      const active = Math.random() < 0.72;
      drops[c] = {
        y: Math.random() * rows - rows * 0.5,
        speed: 4 + Math.random() * 11,
        len: 7 + Math.floor(Math.random() * 14),
        active,
        seed: (c * 131 + Math.floor(Math.random() * 999)) | 0,
      };
    }
  }

  function drawFrame(dtSec, tick) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (zeroWall) {
      ctx.drawImage(zeroWall, 0, 0, w, h);
    } else {
      ctx.fillStyle = palette.bg;
      ctx.fillRect(0, 0, w, h);
    }

    ctx.font = '700 15px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let c = 0; c < cols; c++) {
      const d = drops[c];
      if (!d.active) continue;
      if (dtSec > 0) {
        d.y += d.speed * dtSec;
        if (d.y - d.len > rows + 2) {
          d.y = -Math.random() * 12;
          d.speed = 4 + Math.random() * 11;
          d.len = 7 + Math.floor(Math.random() * 14);
        }
      }
      const headRow = Math.floor(d.y);
      const x = c * cellW + cellW * 0.5;
      for (let k = 0; k < d.len; k++) {
        const row = headRow - k;
        if (row < 0 || row >= rows) continue;
        const y = row * cellH + cellH * 0.5;
        const gi = Math.abs((d.seed + row * 17 + (k === 0 ? tick : 0)) % GLYPHS.length);
        const ch = GLYPHS[gi];
        const fade = 1 - k / d.len;
        if (k === 0) {
          ctx.save();
          ctx.shadowColor = palette.glow;
          ctx.shadowBlur = 12;
          ctx.fillStyle = palette.head;
          ctx.fillText(ch, x, y);
          ctx.restore();
        } else if (k < 3) {
          ctx.globalAlpha = 0.88 * fade;
          ctx.fillStyle = palette.mid;
          ctx.fillText(ch, x, y);
        } else {
          ctx.globalAlpha = 0.65 * fade;
          ctx.fillStyle = palette.trail;
          ctx.fillText(ch, x, y);
        }
      }
      ctx.globalAlpha = 1;
    }
  }

  resize();
  if (reducedMotion) {
    // Crisp single static frame when reduced motion is enabled
    for (let c = 0; c < cols; c++) {
      drops[c].y = ((c * 7) % Math.max(8, rows));
    }
    drawFrame(0, 1);
    window.addEventListener('resize', () => {
      resize();
      drawFrame(0, 1);
    });
    return;
  }

  let tick = 0;
  function loop(ts) {
    const dt = lastTs ? Math.min(0.08, (ts - lastTs) / 1000) : 0.016;
    lastTs = ts;
    tick = Math.floor(ts / 90);
    drawFrame(dt, tick);
    rafId = requestAnimationFrame(loop);
  }

  rafId = requestAnimationFrame(loop);
  window.addEventListener('resize', resize);
  window.addEventListener('beforeunload', () => cancelAnimationFrame(rafId));
}

initMatrix();
