// The magnifying glass over the brush size slider: the middle of the drawing, enlarged, with a line of the
// chosen brush on it. Thin brushes are enlarged more, and a grid shows the single pixels.

import { drawStrokeToCtx } from '../shared/brushes/index.js';
import { brushCursorDiameter } from './brush-cursor.js';

const LENS = 136;
const MAX_LENS = 230;
const ZOOMS = [[3, 16], [7, 8], [16, 4], [40, 2]]; // up to this size, this many times bigger
const LINGER_MS = 1100;

export const loupeZoom = (size) => (ZOOMS.find(([upTo]) => size <= upTo) || [0, 1])[1];

export function createSizeLoupe({ anchor, getStage = () => document.getElementById('stage') }) {
  const el = document.createElement('div');
  el.className = 'size-loupe';
  el.setAttribute('aria-hidden', 'true'); // the slider itself says the size
  const canvas = document.createElement('canvas');
  const text = document.createElement('span');
  text.className = 'size-loupe-text';
  el.append(canvas, text);
  document.body.append(el);
  const ctx = canvas.getContext('2d');
  let timer = 0;
  let waiting = 0;
  let style = null;
  let still = null;
  let stillScale = 1;
  let fresh = false;

  // The middle of the drawing, copied once per look: reading the big canvas on every step would be slow.
  function copyStage() {
    const stage = getStage();
    if (!stage || !stage.width) { still = null; return; }
    stillScale = stage.width / Math.max(1, stage.clientWidth);
    still ||= document.createElement('canvas');
    still.width = still.height = Math.ceil(MAX_LENS * stillScale);
    still.getContext('2d').drawImage(stage, (still.width - stage.width) / 2, (still.height - stage.height) / 2);
  }

  function paint() {
    waiting = 0;
    if (!fresh) { copyStage(); fresh = true; }
    const { size, brush, color, opacity } = style;
    const zoom = loupeZoom(size);
    const ring = brushCursorDiameter(size, brush, 0) * zoom;
    const lens = Math.round(Math.max(LENS, Math.min(MAX_LENS, window.innerHeight * 0.4, size * zoom + 44)));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = canvas.height = lens * dpr;
    canvas.style.width = canvas.style.height = `${lens}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, lens, lens);
    if (still) {
      const part = (lens / zoom) * stillScale;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(still, still.width / 2 - part / 2, still.height / 2 - part / 2, part, part, 0, 0, lens, lens);
    }
    // The drawing steps back a little, so that the brush stands out
    const n = parseInt(color.slice(1), 16);
    const light = 0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255) > 150;
    ctx.fillStyle = light ? 'rgba(15, 23, 42, 0.6)' : 'rgba(255, 255, 255, 0.6)';
    ctx.fillRect(0, 0, lens, lens);
    const mid = lens / 2;
    if (zoom >= 8) {
      ctx.beginPath();
      for (let i = mid % zoom; i < lens; i += zoom) { ctx.moveTo(i, 0); ctx.lineTo(i, lens); ctx.moveTo(0, i); ctx.lineTo(lens, i); }
      ctx.lineWidth = 0.5;
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.4)';
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(mid, mid);
    ctx.scale(zoom, zoom);
    const reach = lens / zoom;
    const line = Array.from({ length: 17 }, (_, i) => ({ x: ((i - 8) / 8) * reach * 0.72, y: ((8 - i) / 8) * reach * 0.3, p: 0.5 }));
    drawStrokeToCtx(ctx, line, { color, opacity, width: size }, brush, 7);
    ctx.restore();
    for (const [c, w] of [['rgba(15, 23, 42, 0.75)', 3], ['#ffffff', 1.4]]) {
      ctx.beginPath();
      ctx.arc(mid, mid, ring / 2, 0, 7);
      ctx.lineWidth = w;
      ctx.strokeStyle = c;
      ctx.stroke();
    }
    text.textContent = `${size < 2 ? Number(size.toFixed(1)) : Math.round(size)} px · ${zoom === 1 ? 'real size' : `${zoom}× bigger`}`;
    const box = anchor.getBoundingClientRect();
    const half = lens / 2 + 8;
    const x = Math.max(half, Math.min(window.innerWidth - half, box.left + box.width / 2));
    el.style.left = `${x}px`;
    el.style.bottom = `${Math.round(window.innerHeight - box.top + 14)}px`;
  }

  function hide() {
    clearTimeout(timer);
    timer = 0;
    fresh = false;
    el.classList.remove('open');
  }

  return {
    // `stay`: open until hide() is called, otherwise it goes away by itself
    show(next, stay = false) {
      style = next;
      if (!waiting) waiting = requestAnimationFrame(paint);
      el.classList.add('open');
      clearTimeout(timer);
      timer = stay ? 0 : setTimeout(hide, LINGER_MS);
    },
    hide,
  };
}
