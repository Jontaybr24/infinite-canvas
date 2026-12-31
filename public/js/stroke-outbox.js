// Sends finished strokes one after another, so their order is kept and nothing the painter does has to wait.
// A burst that is too fast, or a short network outage, is retried quietly instead of losing marks.

const NETWORK_RETRY_FIRST_MS = 400;
const NETWORK_RETRY_MAX_MS = 5000;
const GIVE_UP_MS = 90_000;
const RATE_WAIT_MIN_MS = 250;
const RATE_WAIT_MAX_MS = 5000;
const STARTED_AT_MAX_AGE_MS = 50_000; // the server refuses strokes that began more than a minute ago

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export function createStrokeOutbox({ post, remove, wait = sleep, now = Date.now }) {
  const queue = [];
  let running = false;
  let clockIsSlow = false; // the visitor's clock: then every line seems to have begun long ago

  async function deliver(entry) {
    let failures = 0;
    for (;;) {
      if (entry.cancelled) return { status: 'cancelled' };
      const body = { ...entry.body, key: entry.key };
      if (body.startedAt != null && (clockIsSlow || now() - body.startedAt > STARTED_AT_MAX_AGE_MS)) delete body.startedAt;
      let res = null;
      try { res = await post(entry.rootId, body); } catch { res = null; }
      if (res && res.ok && res.data && res.data.stroke) {
        if (!entry.cancelled) return { status: 'saved', res };
        const undone = await Promise.resolve(remove(res.data.stroke.id)).catch(() => null);
        return { status: 'cancelled', res: undone, id: res.data.stroke.id };
      }
      if (res && res.status === 400 && res.data?.reason === 'clock' && !clockIsSlow) { clockIsSlow = true; continue; }
      const tooFast = Boolean(res && res.status === 429 && res.data && res.data.reason === 'rate');
      const unreachable = !res || res.status >= 500;
      if ((!tooFast && !unreachable) || now() - entry.at > GIVE_UP_MS) return { status: 'refused', res };
      await wait(tooFast
        ? Math.min(RATE_WAIT_MAX_MS, Math.max(RATE_WAIT_MIN_MS, (res.data.retryAfter || 0) * 1000))
        : Math.min(NETWORK_RETRY_MAX_MS, NETWORK_RETRY_FIRST_MS * (2 ** failures++)));
    }
  }

  async function run() {
    if (running) return;
    running = true;
    while (queue.length > 0) {
      const entry = queue.shift();
      entry.settle(await deliver(entry));
    }
    running = false;
  }

  return {
    // `done` resolves to { status: 'saved' | 'refused' | 'cancelled', res }.
    submit(rootId, body) {
      const entry = { rootId, body, key: newKey(), at: now(), cancelled: false };
      entry.done = new Promise((resolve) => { entry.settle = resolve; });
      queue.push(entry);
      run();
      return entry;
    },
    cancel(entry) { entry.cancelled = true; },
    get size() { return queue.length + (running ? 1 : 0); },
  };
}
