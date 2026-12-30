// Small live turning handle (~56 px solid + roll ring, >= 44 px target) shown when solid != flat.
import { getSolid, matMulVec, pointInPoly, quatAxisAngle } from '../shared/solids.js';

const W = 76, SR = 23, RING = 26;

export function createSolidHandle(parentEl, opts) {
  const wrap = document.createElement('div');
  wrap.className = 'solid-handle ui-adaptive hidden';
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', 'Turn 3D solid');
  wrap.title = 'Drag to turn solid, outer ring to roll, click a face to snap';
  const canvas = document.createElement('canvas');
  canvas.className = 'solid-handle-canvas';
  wrap.appendChild(canvas);
  parentEl.appendChild(wrap);

  const ctx = canvas.getContext('2d');
  let dragMode = null, startPt = null, lastPt = null, moved = false, pid = null;
  const ptOf = (e) => { const r = canvas.getBoundingClientRect(); const sc = W / Math.max(1, r.width); return { x: (e.clientX - r.left) * sc, y: (e.clientY - r.top) * sc }; };

  function hitFace(px, py) {
    const st = opts.getState(), s = getSolid(st.solid);
    if (!s) return -1;
    const sc = SR / s.radius, c = W * 0.5;
    for (const f of s.faces) {
      if (matMulVec(st.M, f.n)[2] >= -0.01) continue;
      const p2 = f.poly.map(([pu, pv]) => {
        const q = matMulVec(st.M, [f.c[0] + pu * f.U[0] + pv * f.V[0], f.c[1] + pu * f.U[1] + pv * f.V[1], f.c[2] + pu * f.U[2] + pv * f.V[2]]);
        return [c + q[0] * sc, c + q[1] * sc];
      });
      if (pointInPoly(px, py, p2, 1)) return f.index;
    }
    return -1;
  }

  canvas.addEventListener('pointerdown', (e) => {
    e.stopPropagation(); e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const p = ptOf(e);
    pid = e.pointerId; startPt = p; lastPt = p; moved = false;
    dragMode = Math.hypot(p.x - W * 0.5, p.y - W * 0.5) >= RING ? 'roll' : 'turn';
    if (opts.onBeginDrag) opts.onBeginDrag();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pid || !lastPt) return;
    e.stopPropagation();
    const p = ptOf(e), dx = p.x - lastPt.x, dy = p.y - lastPt.y;
    if (Math.hypot(p.x - startPt.x, p.y - startPt.y) > 4) moved = true;
    if (moved && opts.onApplyDeltaQ) {
      if (dragMode === 'roll') {
        const c = W * 0.5;
        opts.onApplyDeltaQ(quatAxisAngle(0, 0, 1, Math.atan2(p.y - c, p.x - c) - Math.atan2(lastPt.y - c, lastPt.x - c)), true);
      } else {
        const ax = e.shiftKey && Math.abs(dx) >= Math.abs(dy) ? 0 : dy;
        const ay = e.shiftKey && Math.abs(dy) > Math.abs(dx) ? 0 : -dx;
        const d = Math.hypot(ax, ay);
        if (d > 0.01) opts.onApplyDeltaQ(quatAxisAngle(ax, ay, 0, d / SR), true);
      }
    }
    lastPt = p;
  });
  function end(e, cancelled) {
    if (e.pointerId !== pid) return;
    pid = null; const wm = moved, p = ptOf(e); dragMode = null; startPt = null; lastPt = null;
    if (!cancelled && !wm) {
      const f = hitFace(p.x, p.y);
      if (f >= 0 && opts.onClickFace) opts.onClickFace(f);
      else if (opts.onToggleLift) opts.onToggleLift();
    } else if (wm && opts.onEndDrag) opts.onEndDrag();
  }
  canvas.addEventListener('pointerup', (e) => end(e, false));
  canvas.addEventListener('pointercancel', (e) => end(e, true));

  function draw() {
    const st = opts.getState(), s = getSolid(st.solid);
    if (!s) { wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    const dpr = Math.min(2, window.devicePixelRatio || 1), px = Math.round(W * dpr);
    if (canvas.width !== px || canvas.height !== px) { canvas.width = px; canvas.height = px; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, W);
    const c = W * 0.5, sc = SR / s.radius, dark = wrap.classList.contains('on-dark');
    ctx.beginPath(); ctx.arc(c, c, 32, 0, Math.PI * 2);
    ctx.strokeStyle = st.lifted ? 'rgba(56,189,248,0.68)' : 'rgba(148,163,184,0.42)';
    ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]); ctx.stroke(); ctx.setLineDash([]);
    for (const f of s.faces) {
      const nz = matMulVec(st.M, f.n)[2];
      if (nz >= -0.01) continue;
      ctx.beginPath();
      for (let i = 0; i < f.poly.length; i++) {
        const [pu, pv] = f.poly[i];
        const q = matMulVec(st.M, [f.c[0] + pu * f.U[0] + pv * f.V[0], f.c[1] + pu * f.U[1] + pv * f.V[1], f.c[2] + pu * f.U[2] + pv * f.V[2]]);
        if (i === 0) ctx.moveTo(c + q[0] * sc, c + q[1] * sc);
        else ctx.lineTo(c + q[0] * sc, c + q[1] * sc);
      }
      ctx.closePath();
      const shade = Math.max(0, Math.min(0.24, (1 + nz) * 0.28)), act = f.index === st.activeFace;
      ctx.fillStyle = act
        ? (dark ? `rgba(56,189,248,${(0.36 - shade * 0.5).toFixed(2)})` : `rgba(14,165,233,${(0.28 - shade * 0.4).toFixed(2)})`)
        : (dark ? `rgba(210,224,255,${(0.24 - shade * 0.4).toFixed(2)})` : `rgb(${Math.round(255 * (1 - shade))},${Math.round(255 * (1 - shade))},${Math.min(255, Math.round(255 * (1 - shade)) + 4)})`);
      ctx.fill();
      ctx.strokeStyle = act ? '#38bdf8' : (dark ? 'rgba(186,230,253,0.5)' : 'rgba(15,23,42,0.42)');
      ctx.lineWidth = act ? 1.5 : 1; ctx.stroke();
    }
  }
  return { draw, setVisible(v) { wrap.classList.toggle('hidden', !v); }, updateContrast(d) { wrap.classList.toggle('on-dark', Boolean(d)); draw(); }, destroy() { wrap.remove(); } };
}
