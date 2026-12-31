// Shared HTTP response, body parsing, security header, and static file helpers.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { getOptimizedStaticAsset } from './static-opt.js';

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
});

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg', '.txt']);

export function setBaseHeaders(res, isAdminRoute) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (isAdminRoute) {
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Cache-Control', 'no-store');
  }
}

export function acceptsGzip(req) {
  const ae = req.headers['accept-encoding'];
  return typeof ae === 'string' && /\bgzip\b/i.test(ae);
}

export function acceptsBrotli(req) {
  const ae = req.headers['accept-encoding'];
  return typeof ae === 'string' && /\bbr\b/i.test(ae);
}

export function sendBody(req, res, status, contentType, bodyBuf, extraHeaders = {}, compress = true) {
  const headers = { 'Content-Type': contentType, ...extraHeaders };
  let out = bodyBuf;
  if (compress && out.length >= 512) {
    if (acceptsBrotli(req)) {
      out = zlib.brotliCompressSync(out, {
        params: {
          [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
          [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
        },
      });
      headers['Content-Encoding'] = 'br';
      headers.Vary = 'Accept-Encoding';
    } else if (acceptsGzip(req)) {
      out = zlib.gzipSync(out, { level: 1 });
      headers['Content-Encoding'] = 'gzip';
      headers.Vary = 'Accept-Encoding';
    }
  }
  headers['Content-Length'] = out.length;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') res.end();
  else res.end(out);
}

export function sendJson(req, res, status, obj, extraHeaders = {}) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  sendBody(req, res, status, 'application/json; charset=utf-8', buf, extraHeaders, true);
}

export function redirect(res, location) {
  res.writeHead(303, { Location: location });
  res.end();
}

export function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        const err = new Error('Request body too large');
        err.status = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

export async function readJsonBody(req, maxBytes) {
  const ct = req.headers['content-type'];
  if (typeof ct !== 'string' || !ct.toLowerCase().startsWith('application/json')) {
    const err = new Error('Content-Type must be application/json');
    err.status = 415;
    throw err;
  }
  const text = await readRawBody(req, maxBytes);
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    const err = new Error('Invalid JSON');
    err.status = 400;
    throw err;
  }
}

export function resolveSafeFile(rootDir, relPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const clean = decoded.replace(/^\/+/, '');
  const root = path.resolve(rootDir);
  const full = path.resolve(root, clean);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  try {
    const realRoot = fs.realpathSync(root);
    const realFull = fs.realpathSync(full);
    if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) return null;
    const st = fs.statSync(realFull);
    if (!st.isFile()) return null;
    return realFull;
  } catch {
    return null;
  }
}

export function serveStaticFile(req, res, filePath, isAdminRoute) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  const entry = getOptimizedStaticAsset(filePath, COMPRESSIBLE.has(ext));
  if (!isAdminRoute && req.headers['if-none-match'] === entry.etag) {
    res.writeHead(304, { ETag: entry.etag, 'Cache-Control': 'no-cache' });
    res.end();
    return;
  }
  const extra = isAdminRoute ? {} : { 'Cache-Control': 'no-cache', ETag: entry.etag };
  if (entry.br && acceptsBrotli(req)) {
    sendBody(req, res, 200, contentType, entry.br, {
      ...extra,
      'Content-Encoding': 'br',
      Vary: 'Accept-Encoding',
    }, false);
    return;
  }
  if (entry.gz && acceptsGzip(req)) {
    sendBody(req, res, 200, contentType, entry.gz, {
      ...extra,
      'Content-Encoding': 'gzip',
      Vary: 'Accept-Encoding',
    }, false);
    return;
  }
  sendBody(req, res, 200, contentType, entry.raw, extra, false);
}

export function parseIntParam(raw) {
  if (!/^-?\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}
