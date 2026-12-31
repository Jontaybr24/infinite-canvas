// Finished JSON answers that take long to make, kept packed until what they describe changes.

import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { sendBody } from './http-utils.js';

const gzip = promisify(zlib.gzip); // off the main thread
const TYPE = 'application/json; charset=utf-8';

const MOMENT_MS = 250;

function soonOr(next, last, ms) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, last); });
  return Promise.race([next.catch(() => last), late]).finally(() => clearTimeout(timer));
}

export function createAnswers(max = 8, momentMs = MOMENT_MS) {
  const kept = new Map(); // key -> { state, size, promise, done }

  function make(key, state, size, build) {
    const mine = { state, size, done: false, promise: null };
    mine.promise = (async () => {
      const raw = Buffer.from(JSON.stringify(await build()), 'utf8');
      const packed = { raw, gz: await gzip(raw, { level: 5 }) };
      mine.done = true;
      return packed;
    })();
    return mine;
  }

  function keep(key, entry) {
    kept.delete(key);
    kept.set(key, entry);
    if (kept.size > max) kept.delete(kept.keys().next().value);
    entry.promise.catch(() => { if (kept.get(key) === entry) kept.delete(key); });
    return entry;
  }

  // `state` names what must never be out of date (removed and hidden strokes). When only `size` differs
  // (new strokes) and the new answer takes more than a moment, the last one goes out while it is made.
  function get(key, state, size, build) {
    const hit = kept.get(key);
    if (hit && hit.state === state) {
      if (hit.size !== size && hit.done && !hit.next) {
        hit.next = make(key, state, size, build);
        hit.next.promise.then(() => { if (kept.get(key) === hit) keep(key, hit.next); }, () => { hit.next = null; });
      }
      return hit.next ? soonOr(hit.next.promise, hit.promise, momentMs) : hit.promise;
    }
    return keep(key, make(key, state, size, build)).promise;
  }

  return { get };
}

export function sendPacked(req, res, { raw, gz }) {
  const zipped = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  sendBody(req, res, 200, TYPE, zipped ? gz : raw, {
    'Cache-Control': 'no-store', Vary: 'Accept-Encoding', ...(zipped ? { 'Content-Encoding': 'gzip' } : {}),
  }, false);
}

// What is on a canvas, all faces together: `state` changes when strokes are removed, restored, hidden or shown.
export function canvasState(dbCtx, root) {
  const sheets = [root, ...dbCtx.stmts.listChildSheets.all(root.id)];
  return { state: sheets.map((s) => `${s.id}@${s.rev}`).join(), size: sheets.reduce((n, s) => n + s.stroke_count, 0) };
}
