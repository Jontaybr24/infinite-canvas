// Smooth, band-free background renderer: coarse backgroundAt sampling, float Gaussian
// de-stepping, WebGL1 C2 cubic B-spline upsampling + TPDF IGN dithering (with 2D CPU fallback).

import { backgroundAt } from '../shared/background.js';

const BG_STEP = 48;
const GRID_PAD = 2;
const SMOOTH_PASSES = 2;
const CPU_MAX_DIM = 1280;
const SLOW_MS = 8; // a graphics card hands the picture over in well under a millisecond
const SLOW_FRAMES = 3;
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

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

// Blends the color grid over every pixel. Between two grid columns a color changes in equal steps, so one
// row is a handful of straight runs instead of a full blend for each pixel.
export function renderGrid(img, grid, vw, vh, ignTable, ditherTable) {
  const { rGrid, gGrid, bGrid, gridW, gridH } = grid;
  const { width: bw, height: bh, data } = img;
  const stepX = vw / (bw * BG_STEP), stepY = vh / (bh * BG_STEP);
  let out = 0;
  for (let y = 0; y < bh; y++) {
    const gy = (y + 0.5) * stepY + GRID_PAD;
    const iy = Math.min(gridH - 2, gy | 0), ty = gy - iy;
    const row0 = iy * gridW, row1 = row0 + gridW;
    const dRow = (y & 63) << 6;
    let x = 0;
    while (x < bw) {
      const gx = (x + 0.5) * stepX + GRID_PAD;
      const ix = Math.min(gridW - 2, gx | 0), tx = gx - ix;
      const end = ix === gridW - 2 ? bw : Math.min(bw, Math.max(x + 1, Math.ceil((ix + 1 - GRID_PAD) / stepX - 0.5)));
      const i = row0 + ix, j = row1 + ix;
      const r0 = rGrid[i] + (rGrid[j] - rGrid[i]) * ty, r1 = rGrid[i + 1] + (rGrid[j + 1] - rGrid[i + 1]) * ty;
      const g0 = gGrid[i] + (gGrid[j] - gGrid[i]) * ty, g1 = gGrid[i + 1] + (gGrid[j + 1] - gGrid[i + 1]) * ty;
      const b0 = bGrid[i] + (bGrid[j] - bGrid[i]) * ty, b1 = bGrid[i + 1] + (bGrid[j + 1] - bGrid[i + 1]) * ty;
      const dr = (r1 - r0) * stepX, dg = (g1 - g0) * stepX, db = (b1 - b0) * stepX;
      let r = r0 + (r1 - r0) * tx, g = g0 + (g1 - g0) * tx, b = b0 + (b1 - b0) * tx;
      for (; x < end; x++) {
        const at = dRow | (x & 63);
        const soft = 0.5 + ditherTable[at], hard = ignTable[at];
        data[out] = r + (r >= 1 && r <= 254 ? soft : hard) | 0;
        data[out + 1] = g + (g >= 1 && g <= 254 ? soft : hard) | 0;
        data[out + 2] = b + (b >= 1 && b <= 254 ? soft : hard) | 0;
        data[out + 3] = 255;
        out += 4;
        r += dr; g += dg; b += db;
      }
    }
  }
}

function initWebGL() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl', {
      alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true,
      failIfMajorPerformanceCaveat: true, // without a graphics card renderCpu is many times faster
    });
    if (!gl) return null;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    if (SOFTWARE.test(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))) return null;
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
  let glState = initWebGL();
  let slowFrames = 0;
  let cpuCanvas = null, cpuImage = null, ignTable = null, ditherTable = null;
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

  // `coarse` paints about an eighth of the pixels; used while the view moves, sharpened once it rests.
  function renderCpu(vw, vh, coarse) {
    if (!cpuCanvas) cpuCanvas = document.createElement('canvas');
    if (!ignTable) {
      ignTable = makeIgnTable();
      ditherTable = new Float32Array(64 * 64);
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          ditherTable[(y << 6) | x] = ignTable[(y << 6) | x] - ignTable[(((y + 11) & 63) << 6) | ((x + 6) & 63)];
        }
      }
    }
    const scale = Math.min(1, CPU_MAX_DIM / Math.max(vw, vh)) * (coarse ? 0.36 : 1);
    const bw = Math.max(2, Math.round(vw * scale));
    const bh = Math.max(2, Math.round(vh * scale));
    if (cpuCanvas.width !== bw || cpuCanvas.height !== bh) {
      cpuCanvas.width = bw; cpuCanvas.height = bh;
      cpuImage = null;
    }
    const bctx = cpuCanvas.getContext('2d');
    if (!cpuImage) cpuImage = bctx.createImageData(bw, bh);
    renderGrid(cpuImage, { rGrid, gGrid, bGrid, gridW, gridH }, vw, vh, ignTable, ditherTable);
    bctx.putImageData(cpuImage, 0, 0);
  }

  function update(camera, vw, vh, dpr, force = false, moving = false) {
    const pw = Math.max(1, Math.round(vw * dpr));
    const ph = Math.max(1, Math.round(vh * dpr));
    const useGl = Boolean(glState) && !glState.gl.isContextLost();
    const coarse = moving && !useGl;
    const k = `${useGl ? 'g' : coarse ? 'c' : ''}${camera.x.toFixed(6)},${camera.y.toFixed(6)},${camera.zoom.toFixed(8)},${pw}x${ph}`;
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

    if (useGl) {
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
      renderCpu(vw, vh, coarse);
    }
    return true;
  }

  function draw(ctx, vw, vh, dpr) {
    if (isUniform) { ctx.fillStyle = uniformFill; ctx.fillRect(0, 0, vw, vh); return; }
    if (glState && !glState.gl.isContextLost()) {
      const start = performance.now();
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(glState.canvas, 0, 0, Math.max(1, Math.round(vw * dpr)), Math.max(1, Math.round(vh * dpr)));
      ctx.restore();
      slowFrames = performance.now() - start > SLOW_MS ? slowFrames + 1 : 0;
      if (slowFrames >= SLOW_FRAMES) { // this device paints it faster without WebGL
        glState = null;
        renderedKey = '';
      }
    } else if (cpuCanvas) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(cpuCanvas, 0, 0, vw, vh);
    }
  }

  return { update, draw };
}
