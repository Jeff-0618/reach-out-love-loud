// A polite polling loop for the phones and the host console.
//
// Why not setInterval?  setInterval fires on the clock no matter how the server is doing: when answers get slow, requests pile up
// (3 s timer + 7 s timeout = three requests in flight per phone), the pile makes the server slower, and with 50 phones that is how
// "everything lags, then everything freezes" starts.  This loop:
//   * runs ONE request at a time per device - the next one is only scheduled after the previous one has finished;
//   * adds a random +-jitter so 50 phones never ask in the same instant (and never all come back in the same instant after an outage);
//   * eases off by itself when the server is slow (waits at least `slowFactor` x the last answer time) and backs off exponentially
//     while requests fail, then returns to the normal pace on the first success;
//   * sleeps while the page is hidden (a locked phone does no work) and wakes up the moment it is visible again.
// Pure logic: timers, clock, randomness and the hidden-flag are injectable, so it is unit-tested without a browser.

export function createPoller(task, options = {}) {
  const o = {
    interval: 3000,             // normal pace (ms)
    hiddenInterval: null,       // null = pause while hidden; a number = keep polling that slowly while hidden
    jitter: 0.15,               // +-15 %
    slowFactor: 2,              // wait at least 2 x the last answer time
    maxDelay: 15000,            // never wait longer than this between attempts
    backoffBase: 2000, backoffGrowth: 1.7,
    wakeSpread: 400,            // after being hidden / offline, wake up somewhere within this many ms (so a room of phones does not wake in the same instant)
    isHidden: () => typeof document !== 'undefined' && document.hidden,
    now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
    setTimer: (f, ms) => setTimeout(f, ms),
    clearTimer: (id) => clearTimeout(id),
    random: Math.random,
    ...options,
  };
  let timer = null, running = false, inflight = false, fails = 0, lastMs = 0, lastDelay = 0, paused = false;

  const jit = (ms) => ms * (1 - o.jitter + 2 * o.jitter * o.random());
  const baseInterval = () => (o.isHidden() && o.hiddenInterval != null ? o.hiddenInterval : o.interval);
  function nextDelay(ok) {
    const base = baseInterval();
    const want = ok ? Math.max(base, o.slowFactor * lastMs) : Math.max(base, o.backoffBase * Math.pow(o.backoffGrowth, Math.max(0, fails - 1)));
    return jit(Math.min(o.maxDelay, want));
  }
  function plan(ms) {
    if (timer !== null) o.clearTimer(timer);
    lastDelay = ms;
    timer = o.setTimer(tick, ms);
  }
  async function tick() {
    timer = null;
    if (!running || inflight) return;
    if (o.isHidden() && o.hiddenInterval == null) { paused = true; return; }       // sleep until kick()
    paused = false;
    inflight = true;
    const t = o.now();
    let ok = true;
    try { ok = (await task()) !== false; } catch { ok = false; }
    lastMs = Math.max(0, o.now() - t);
    inflight = false;
    fails = ok ? 0 : fails + 1;
    if (running) plan(nextDelay(ok));
  }

  return {
    /** begin polling; immediate=true asks right away (first paint), otherwise after one jittered interval */
    start(immediate = true) { if (running) return; running = true; plan(immediate ? 0 : jit(o.interval)); },
    stop() { running = false; if (timer !== null) { o.clearTimer(timer); timer = null; } },
    /** the page became visible / the network came back: ask soon (spread over wakeSpread ms), unless a request is already running */
    kick() {
      if (!running || inflight) return;
      if (timer !== null && !paused && lastDelay <= o.wakeSpread) return;         // about to run anyway
      plan(o.random() * o.wakeSpread);
    },
    get running() { return running; },
    get stats() { return { fails, lastMs, lastDelay, inflight, paused }; },
  };
}
