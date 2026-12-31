// Pressure of the pen, or for a mouse and finger a stand-in from speed: slow is heavy, fast is light.

export function createPenPressure() {
  let last = null;
  let lastTime = 0;
  let smooth = 0.5;
  return {
    reset() { last = null; },
    read(e, sx, sy, now) {
      if (e.pointerType === 'pen' && e.pressure > 0) return Math.max(0.05, Math.min(1, e.pressure));
      if (!last) {
        last = { x: sx, y: sy };
        lastTime = now;
        smooth = 0.65;
        return smooth;
      }
      const dt = Math.max(4, now - lastTime);
      const speed = Math.hypot(sx - last.x, sy - last.y) / dt; // px/ms
      smooth = smooth * 0.72 + Math.max(0.18, Math.min(0.95, 0.9 - speed * 0.45)) * 0.28;
      last = { x: sx, y: sy };
      lastTime = now;
      return smooth;
    },
  };
}
