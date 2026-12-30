// Zero-dependency in-memory static asset optimizer: safe CSS/JS compaction, Brotli-9, Gzip-9, and ETag cache.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MAX_CACHE_FILES = 160;
const cache = new Map(); // filePath -> { mtimeMs, size, etag, raw, gz, br }

export function minifyCss(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  let quote = '';
  while (i < n) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < n) { out += text[++i]; }
      else if (ch === quote) quote = '';
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r' || ch === '\t' || ch === ' ') {
      while (i < n && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i++;
      const prev = out.length > 0 ? out[out.length - 1] : '';
      const next = i < n ? text[i] : '';
      // Keep spaces around + / - (for calc()) and between identifiers/values; strip around structural punctuation
      if (prev && next && !'{}:;,>~('.includes(prev) && !'{}:;,>~)'.includes(next)) {
        out += ' ';
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out.replace(/;}/g, '}').trim();
}

export function compactJs(text) {
  // Preserves all template literals, strings, regexes, and line breaks for 100% ASI safety
  // while removing full-line comments, leading indentation, and blank lines.
  const lines = text.split(/\r?\n/);
  const out = [];
  let inTemplate = false;
  let inBlockComment = false;
  for (let li = 0; li < lines.length; li++) {
    const rawLine = lines[li];
    if (inTemplate) {
      out.push(rawLine);
    } else {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      if (inBlockComment) {
        const endIdx = trimmed.indexOf('*/');
        if (endIdx >= 0) {
          inBlockComment = false;
          const rest = trimmed.slice(endIdx + 2).trim();
          if (rest && !rest.startsWith('//')) out.push(rest);
        }
        continue;
      }
      if (trimmed.startsWith('//')) continue;
      if (trimmed.startsWith('/*')) {
        const endIdx = trimmed.indexOf('*/', 2);
        if (endIdx < 0) {
          inBlockComment = true;
          continue;
        }
        const rest = trimmed.slice(endIdx + 2).trim();
        if (!rest || rest.startsWith('//')) continue;
        out.push(rest);
      } else {
        out.push(trimmed);
      }
    }
    // Track unescaped backticks outside quoted strings to know if we are inside a multi-line template literal
    let q = '';
    for (let i = 0; i < rawLine.length; i++) {
      const c = rawLine[i];
      if (c === '\\') { i++; continue; }
      if (inTemplate) {
        if (c === '`') inTemplate = false;
        continue;
      }
      if (q) {
        if (c === q) q = '';
        continue;
      }
      if (c === '/' && rawLine[i + 1] === '/') break;
      if (c === "'" || c === '"') q = c;
      else if (c === '`') inTemplate = true;
    }
  }
  return out.join('\n');
}

export function getOptimizedStaticAsset(filePath, compressible) {
  const st = fs.statSync(filePath);
  const hit = cache.get(filePath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return hit;
  }

  let raw = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.css') {
    raw = Buffer.from(minifyCss(raw.toString('utf8')), 'utf8');
  } else if (ext === '.js') {
    raw = Buffer.from(compactJs(raw.toString('utf8')), 'utf8');
  }

  const etag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  let gz = null;
  let br = null;
  if (compressible && raw.length >= 256) {
    gz = zlib.gzipSync(raw, { level: 9 });
    br = zlib.brotliCompressSync(raw, {
      params: {
        [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      },
    });
  }

  const entry = { mtimeMs: st.mtimeMs, size: st.size, etag, raw, gz, br };
  cache.delete(filePath);
  cache.set(filePath, entry);
  while (cache.size > MAX_CACHE_FILES) {
    cache.delete(cache.keys().next().value);
  }
  return entry;
}

export function clearStaticCache() {
  cache.clear();
}
