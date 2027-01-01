// Paints the bitmaps of the walls with the graphics card, because only that can show a picture on a plane that runs into the
// distance. The result is one see-through picture for the 2D canvas. Without WebGL 2 there is no painter;
// then the volume is seen straight on, which the 2D canvas can do by itself (volume-scene.js).

const VERT = `#version 300 es
in vec2 aPos;
uniform vec3 uC, uU, uV;
uniform vec4 uBox;   // left, top, width, height on the plane, in pixels
uniform vec4 uView;  // middle x, y, width and height of the screen
uniform float uBend;
uniform vec4 uSelf;  // middle, 1 / size of a shape of its own on the plane, 1 / size of the wall
out vec2 vTex, vWall, vSelf;
out float vW;
void main() {
  vec2 p = uBox.xy + aPos * uBox.zw;
  vec3 at = uC + uU * p.x + uV * p.y;
  float w = 1.0 + at.z * uBend;
  vTex = aPos;
  vWall = p * uSelf.w;
  vSelf = (p - uSelf.xy) * uSelf.z;
  vW = w;
  gl_Position = vec4((uView.x * w + at.x) * 2.0 / uView.z - w, w - (uView.y * w + at.y) * 2.0 / uView.w, 0.0, w);
}`;
const FRAG = `#version 300 es
precision highp float;
in vec2 vTex, vWall, vSelf;
in float vW;
uniform sampler2D uTex;
uniform vec2 uEdge[5];
uniform float uAlpha, uSelfOn, uOut, uEnd, uOpen;
uniform vec2 uNear;  // closer to the eye than this the walls melt away
out vec4 color;
float reach(vec2 p) {
  float r = dot(uEdge[0], p);
  for (int i = 1; i < 5; i++) r = max(r, dot(uEdge[i], p));
  return r;
}
void main() {
  float a = uAlpha;
  float r = reach(vWall);
  // Past the edge of the volume the plane goes on, paler and paler
  float past = uOut * (1.0 - smoothstep(1.0, uEnd, r));
  a *= mix(1.0, past, smoothstep(1.0, 1.004, r) * uOpen);
  a *= mix(1.0, smoothstep(uNear.x, uNear.y, vW) * (1.0 - 0.3 * smoothstep(1.3, 3.2, vW)), uOpen);
  if (uSelfOn > 0.5) { float s = reach(vSelf); float f = max(fwidth(s), 1e-6); a *= 1.0 - smoothstep(1.0 - f, 1.0 + f, s); }
  color = texture(uTex, vTex) * a;
}`;
const NAMES = ['uC', 'uU', 'uV', 'uBox', 'uView', 'uBend', 'uSelf', 'uTex', 'uEdge', 'uAlpha', 'uSelfOn', 'uOut', 'uEnd', 'uOpen', 'uNear'];

export function createPlanePainter({ onLost = () => {}, makeCanvas = () => document.createElement('canvas') } = {}) {
  let gl = null;
  let canvas = null;
  try {
    canvas = makeCanvas();
    gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true });
  } catch { /* none */ }
  if (!gl || typeof gl.createShader !== 'function') return null;
  const make = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, make(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, make(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  const at = Object.fromEntries(NAMES.map((n) => [n, gl.getUniformLocation(prog, n)]));
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.uniform1i(at.uTex, 0);
  const soft = /swiftshader|llvmpipe|software|basic render/i.test(String(gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)));
  const most = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));
  let lost = false;
  canvas.addEventListener?.('webglcontextlost', () => { if (!lost) { lost = true; onLost(); } });
  let drawn = false;
  let edges = null;

  return {
    canvas,
    soft, // no graphics card: every pixel costs time
    get lost() { return lost; },
    // A bitmap that stays on the card, or null
    upload(source) {
      if (lost || source.width > most || source.height > most) return null;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return tex;
    },
    drop(tex) { if (tex && !lost) gl.deleteTexture(tex); },
    begin(l, vw, vh, scale) {
      const w = Math.round(vw * scale), h = Math.round(vh * scale);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform4f(at.uView, l.cx, l.cy, vw, vh);
      gl.uniform1f(at.uBend, l.bend);
      const near = l.near ?? 1; // flying through the volume, only what is right at the eye
      gl.uniform2f(at.uNear, 0.02 + 0.08 * near, 0.08 + 0.26 * near);
      gl.uniform1f(at.uOpen, l.open);
      drawn = false;
      edges = null;
    },
    // `box` = [left, top, width, height] on the plane, `self` = { x, y, r } keeps only a shape like the wall around (x, y)
    draw(tex, { plane, size, sides, box, alpha, out = 0.6, end = 2, self = null }) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform3fv(at.uC, plane.C);
      gl.uniform3fv(at.uU, plane.U);
      gl.uniform3fv(at.uV, plane.V);
      gl.uniform4fv(at.uBox, box);
      gl.uniform4f(at.uSelf, self ? self.x : 0, self ? self.y : 0, self ? 1 / self.r : 0, 1 / size);
      gl.uniform1f(at.uSelfOn, self ? 1 : 0);
      gl.uniform1f(at.uAlpha, alpha);
      gl.uniform1f(at.uOut, out);
      gl.uniform1f(at.uEnd, Math.max(1.01, end));
      if (edges !== sides) { edges = sides; gl.uniform2fv(at.uEdge, sides); }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      drawn = true;
    },
    // Puts everything since begin() onto a 2D canvas.
    end(ctx, vw, vh) { if (drawn && !lost) ctx.drawImage(canvas, 0, 0, vw, vh); },
    destroy() { if (!lost) { lost = true; gl.getExtension('WEBGL_lose_context')?.loseContext(); } canvas.width = 0; },
  };
}
