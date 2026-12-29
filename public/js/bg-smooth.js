// Smooth, band-free background renderer: coarse backgroundAt sampling, float Gaussian
// de-stepping, WebGL1 C2 cubic B-spline upsampling + TPDF IGN dithering (with 2D CPU fallback).

import { backgroundAt } from '../shared/background.js';

const BG_STEP = 48;
const GRID_PAD = 2;
const SMOOTH_PASSES = 2;
const CPU_MAX_DIM = 1280;

const VERT_SRC = 'attribute vec2 aPos;void main(){gl_Position=vec4(aPos,0.0,1.0);}';

const FRAG_SRC = `precision highp float;
uniform sampler2D uTexHi, uTexLo;
uniform vec2 uRes, uGridSize;
uniform float uDpr, uStep, uPad;

vec4 bsplineW(float t) {
  float t2 = t * t, t3 = t2 * t, o = 1.0 - t;
  return vec4(o * o * o, 3.0 * t3 - 6.0 * t2 + 4.0, -3.0 * t3 + 3.0 * t2 + 3.0 * t + 1.0, t3) / 6.0;
}
vec3 fetchGrid(vec2 idx) {
  vec2 uv = (clamp(idx, vec2(0.0), uGridSize - 1.0) + 0.5) / uGridSize;
  return texture2D(uTexHi, uv).rgb * 255.0 + texture2D(uTexLo, uv).rgb * (255.0 / 256.0);
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  vec2 cssPos = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uDpr;
  vec2 gPos = cssPos / uStep + vec2(uPad);
  vec2 base = floor(gPos);
  vec2 f = gPos - base;
  vec4 wx = bsplineW(f.x), wy = bsplineW(f.y);
  vec3 col = vec3(0.0);
  for (int j = -1; j <= 2; j++) {
    float wj = (j == -1) ? wy.x : (j == 0) ? wy.y : (j == 1) ? wy.z : wy.w;
    vec3 row = fetchGrid(base + vec2(-1.0, float(j))) * wx.x
      + fetchGrid(base + vec2(0.0, float(j))) * wx.y
      + fetchGrid(base + vec2(1.0, float(j))) * wx.z
      + fetchGrid(base + vec2(2.0, float(j))) * wx.w;
    col += row * wj;
  }
  float n1 = ign(gl_FragCoord.xy);
  float n2 = ign(gl_FragCoord.xy + vec2(5.588238, 11.176476));
  vec3 tpdf = floor(col + 0.5 + vec3(n1 - n2));
  vec3 unif = floor(col + vec3(n1));
  vec3 interior = step(vec3(1.0), col) * step(col, vec3(254.0));
  gl_FragColor = vec4(clamp(mix(unif, tpdf, interior), 0.0, 255.0) / 255.0, 1.0);
}`;

export function smoothGrid(grid, w, h, passes = SMOOTH_PASSES) {
  const tmp = new Float32Array(w * h);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      tmp[row] = grid[row];
      tmp[row + w - 1] = grid[row + w - 1];
      for (let x = 1; x < w - 1; x++) {
        tmp[row + x] = (grid[row + x - 1] + 2 * grid[row + x] + grid[row + x + 1]) * 0.25;
      }
    }
    for (let x = 0; x < w; x++) {
      grid[x] = tmp[x];
      grid[(h - 1) * w + x] = tmp[(h - 1) * w + x];
    }
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        grid[row + x] = (tmp[row - w + x] + 2 * tmp[row + x] + tmp[row + w + x]) * 0.25;
      }
    }
  }
  return grid;
}

export function pack16BitRgb(rGrid, gGrid, bGrid, hiOut, loOut) {
  for (let i = 0; i < rGrid.length; i++) {
    const o = i * 4;
    const rv = rGrid[i] < 0 ? 0 : rGrid[i] > 255 ? 255 : rGrid[i];
    const gv = gGrid[i] < 0 ? 0 : gGrid[i] > 255 ? 255 : gGrid[i];
    const bv = bGrid[i] < 0 ? 0 : bGrid[i] > 255 ? 255 : bGrid[i];
    const rh = Math.floor(rv), gh = Math.floor(gv), bh = Math.floor(bv);
    hiOut[o] = rh; hiOut[o + 1] = gh; hiOut[o + 2] = bh; hiOut[o + 3] = 255;
    loOut[o] = Math.min(255, Math.round((rv - rh) * 256));
    loOut[o + 1] = Math.min(255, Math.round((gv - gh) * 256));
    loOut[o + 2] = Math.min(255, Math.round((bv - bh) * 256));
    loOut[o + 3] = 255;
  }
}

function makeIgnTable() {
  const tbl = new Float32Array(64 * 64);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      tbl[(y << 6) | x] = (52.9829189 * ((0.06711056 * x + 0.00583715 * y) % 1)) % 1;
    }
  }
  return tbl;
}

function initWebGL() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl', {
      alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true,
    });
    if (!gl) return null;
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : (gl.deleteShader(sh), null);
    };
    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const makeTex = (unit) => {
      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return tex;
    };
    const texHi = makeTex(0);
    const texLo = makeTex(1);
    gl.uniform1i(gl.getUniformLocation(prog, 'uTexHi'), 0);
    gl.uniform1i(gl.getUniformLocation(prog, 'uTexLo'), 1);

    return {
      canvas, gl, texHi, texLo,
      uRes: gl.getUniformLocation(prog, 'uRes'),
      uGridSize: gl.getUniformLocation(prog, 'uGridSize'),
      uDpr: gl.getUniformLocation(prog, 'uDpr'),
      uStep: gl.getUniformLocation(prog, 'uStep'),
      uPad: gl.getUniformLocation(prog, 'uPad'),
    };
  } catch {
    return null;
  }
}

export function createSmoothBackground() {
  const glState = initWebGL();
  let cpuCanvas = null, ignTable = null;
  let uniformFill = '#ffffff', isUniform = true, renderedKey = '';
  let gridW = 0, gridH = 0;
  let rGrid = new Float32Array(0), gGrid = new Float32Array(0), bGrid = new Float32Array(0);
  let hiBytes = new Uint8Array(0), loBytes = new Uint8Array(0);

  function ensureGrid(gw, gh) {
    if (gw === gridW && gh === gridH) return;
    gridW = gw; gridH = gh;
    const n = gw * gh;
    rGrid = new Float32Array(n); gGrid = new Float32Array(n); bGrid = new Float32Array(n);
    hiBytes = new Uint8Array(n * 4); loBytes = new Uint8Array(n * 4);
  }

  function renderCpu(vw, vh) {
    if (!cpuCanvas) cpuCanvas = document.createElement('canvas');
    if (!ignTable) ignTable = makeIgnTable();
    const scale = Math.min(1, CPU_MAX_DIM / Math.max(vw, vh));
    const bw = Math.max(2, Math.round(vw * scale));
    const bh = Math.max(2, Math.round(vh * scale));
    if (cpuCanvas.width !== bw || cpuCanvas.height !== bh) {
      cpuCanvas.width = bw; cpuCanvas.height = bh;
    }
    const bctx = cpuCanvas.getContext('2d');
    const img = bctx.createImageData(bw, bh);
    const data = img.data;
    const invStepX = vw / (bw * BG_STEP), invStepY = vh / (bh * BG_STEP);
    for (let y = 0; y < bh; y++) {
      const gy = (y + 0.5) * invStepY + GRID_PAD;
      const iy = Math.min(gridH - 2, gy | 0), ty = gy - iy;
      const row0 = iy * gridW, row1 = row0 + gridW;
      const dRow1 = (y & 63) << 6, dRow2 = ((y + 11) & 63) << 6;
      let out = y * bw * 4;
      for (let x = 0; x < bw; x++) {
        const gx = (x + 0.5) * invStepX + GRID_PAD;
        const ix = Math.min(gridW - 2, gx | 0), tx = gx - ix;
        const i00 = row0 + ix, i10 = i00 + 1, i01 = row1 + ix, i11 = i01 + 1;
        const r = (rGrid[i00] + (rGrid[i10] - rGrid[i00]) * tx) * (1 - ty)
          + (rGrid[i01] + (rGrid[i11] - rGrid[i01]) * tx) * ty;
        const g = (gGrid[i00] + (gGrid[i10] - gGrid[i00]) * tx) * (1 - ty)
          + (gGrid[i01] + (gGrid[i11] - gGrid[i01]) * tx) * ty;
        const b = (bGrid[i00] + (bGrid[i10] - bGrid[i00]) * tx) * (1 - ty)
          + (bGrid[i01] + (bGrid[i11] - bGrid[i01]) * tx) * ty;
        const n1 = ignTable[dRow1 | (x & 63)], n2 = ignTable[dRow2 | ((x + 6) & 63)];
        const d = n1 - n2;
        data[out] = r >= 1 && r <= 254 ? Math.floor(r + 0.5 + d) : Math.floor(r + n1);
        data[out + 1] = g >= 1 && g <= 254 ? Math.floor(g + 0.5 + d) : Math.floor(g + n1);
        data[out + 2] = b >= 1 && b <= 254 ? Math.floor(b + 0.5 + d) : Math.floor(b + n1);
        data[out + 3] = 255;
        out += 4;
      }
    }
    bctx.putImageData(img, 0, 0);
  }

  function update(camera, vw, vh, dpr, force = false) {
    const pw = Math.max(1, Math.round(vw * dpr));
    const ph = Math.max(1, Math.round(vh * dpr));
    const k = `${camera.x.toFixed(6)},${camera.y.toFixed(6)},${camera.zoom.toFixed(8)},${pw}x${ph}`;
    if (!force && k === renderedKey) return false;
    renderedKey = k;

    const gw = Math.max(2, Math.ceil(vw / BG_STEP) + 1) + GRID_PAD * 2;
    const gh = Math.max(2, Math.ceil(vh / BG_STEP) + 1) + GRID_PAD * 2;
    ensureGrid(gw, gh);
    const zoom = camera.zoom, halfW = vw * 0.5, halfH = vh * 0.5;
    let firstR = -1, firstG = -1, firstB = -1, uniform = true;

    for (let gy = 0; gy < gh; gy++) {
      const wy = camera.y + ((gy - GRID_PAD) * BG_STEP - halfH) / zoom;
      const row = gy * gw;
      for (let gx = 0; gx < gw; gx++) {
        const wx = camera.x + ((gx - GRID_PAD) * BG_STEP - halfW) / zoom;
        const [r, g, b] = backgroundAt(wx, wy, zoom);
        const idx = row + gx;
        rGrid[idx] = r; gGrid[idx] = g; bGrid[idx] = b;
        if (firstR < 0) { firstR = r; firstG = g; firstB = b; }
        else if (uniform && (r !== firstR || g !== firstG || b !== firstB)) uniform = false;
      }
    }

    isUniform = uniform;
    if (uniform) { uniformFill = `rgb(${firstR},${firstG},${firstB})`; return true; }

    smoothGrid(rGrid, gw, gh, SMOOTH_PASSES);
    smoothGrid(gGrid, gw, gh, SMOOTH_PASSES);
    smoothGrid(bGrid, gw, gh, SMOOTH_PASSES);

    if (glState && !glState.gl.isContextLost()) {
      const { gl, canvas, texHi, texLo } = glState;
      if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
      pack16BitRgb(rGrid, gGrid, bGrid, hiBytes, loBytes);
      gl.viewport(0, 0, pw, ph);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texHi);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gw, gh, 0, gl.RGBA, gl.UNSIGNED_BYTE, hiBytes);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, texLo);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gw, gh, 0, gl.RGBA, gl.UNSIGNED_BYTE, loBytes);
      gl.uniform2f(glState.uRes, pw, ph);
      gl.uniform2f(glState.uGridSize, gw, gh);
      gl.uniform1f(glState.uDpr, pw / vw);
      gl.uniform1f(glState.uStep, BG_STEP);
      gl.uniform1f(glState.uPad, GRID_PAD);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else {
      renderCpu(vw, vh);
    }
    return true;
  }

  function draw(ctx, vw, vh, dpr) {
    if (isUniform) { ctx.fillStyle = uniformFill; ctx.fillRect(0, 0, vw, vh); return; }
    if (glState && !glState.gl.isContextLost()) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(glState.canvas, 0, 0, Math.max(1, Math.round(vw * dpr)), Math.max(1, Math.round(vh * dpr)));
      ctx.restore();
    } else if (cpuCanvas) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(cpuCanvas, 0, 0, vw, vh);
    }
  }

  return { update, draw };
}
