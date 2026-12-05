// The polite polling loop (phones + host console) and the big-screen frame governor: pure logic, virtual clock, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPoller } from '../../game/assets/js/poller.mjs';
import { FrameGovernor } from '../../game/assets/js/frame-governor.mjs';

/** a virtual clock: setTimer/clearTimer/now + advance(ms), which runs due timers in order and lets promises settle between them */
function clock(seed = 7) {
  let t = 0, id = 0; const timers = new Map();
  let s = seed; const random = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
  const api = {
    now: () => t, random,
    setTimer: (f, ms) => { const k = ++id; timers.set(k, { f, at: t + Math.max(0, ms) }); return k; },
    clearTimer: (k) => { timers.delete(k); },
    sleep: (ms) => new Promise((r) => api.setTimer(r, ms)),
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        await Promise.resolve(); await Promise.resolve();
        const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        timers.delete(due[0]); t = Math.max(t, due[1].at); due[1].f();
      }
      t = end; await Promise.resolve(); await Promise.resolve();
    },
    get pending() { return timers.size; },
  };
  return api;
}

test('poller: never two requests at once, even when answers are slow - the next one waits for the previous to finish', async () => {
  const c = clock(); let running = 0, maxRunning = 0, calls = 0;
  const p = createPoller(async () => { calls++; running++; maxRunning = Math.max(maxRunning, running); await c.sleep(9000); running--; }, { interval: 3000, ...c, isHidden: () => false });
  p.start();
  await c.advance(60000);
  assert.equal(maxRunning, 1, 'one request at a time');
  assert.ok(calls >= 2 && calls <= 4, `slow answers (9 s) slow the loop down (waits 15 s between) instead of piling up: ${calls} calls in 60 s`);
  p.stop();
});

test('poller: the pace is 3 s +-15 % (jitter), so 50 phones never ask in the same instant', async () => {
  const c = clock(11); const at = [];
  const p = createPoller(async () => { at.push(c.now()); }, { interval: 3000, ...c, isHidden: () => false });
  p.start(false);
  await c.advance(300000);
  const gaps = at.slice(1).map((v, i) => v - at[i]);
  assert.ok(gaps.length > 90);
  assert.ok(gaps.every((g) => g >= 3000 * 0.85 - 1 && g <= 3000 * 1.15 + 1), 'every gap is inside 2550..3450 ms');
  assert.ok(new Set(gaps.map((g) => Math.round(g))).size > 50, 'gaps really differ from each other');
  // 50 phones starting together spread over the first interval instead of landing on the same millisecond
  const firsts = []; for (let i = 0; i < 50; i++) { const cc = clock(100 + i); let first = null; const q = createPoller(async () => { first ??= cc.now(); }, { interval: 3000, ...cc, random: Math.random, isHidden: () => false }); q.start(false); await cc.advance(4000); firsts.push(Math.round(first)); q.stop(); }
  assert.ok(new Set(firsts).size >= 40, 'first requests are spread out');
  assert.ok(Math.max(...firsts) - Math.min(...firsts) > 600, 'over most of the +-15 % window');
});

test('poller: eases off when the server is slow (waits at least 2x the last answer) and recovers when it is fast again', async () => {
  const c = clock(); let dur = 400; const starts = [];
  const p = createPoller(async () => { starts.push(c.now()); await c.sleep(dur); }, { interval: 3000, jitter: 0, ...c, isHidden: () => false });
  p.start();
  await c.advance(10000);
  const fastGap = starts[2] - starts[1];
  assert.equal(Math.round(fastGap), 3400, 'normal pace = 3 s after the answer');
  dur = 4000; await c.advance(40000);
  const slow = starts.slice(-3); const slowGap = slow[2] - slow[1];
  assert.ok(slowGap >= 4000 + 8000 - 1, `after a 4 s answer the next request waits 2x4 s (got ${slowGap - 4000} ms of waiting)`);
  dur = 100; await c.advance(60000);
  const back = starts.slice(-3);
  assert.equal(Math.round(back[2] - back[1]), 3100, 'back to the normal pace once answers are quick again');
  p.stop();
});

test('poller: failures back off exponentially (capped) and the first success returns to the normal pace', async () => {
  const c = clock(); let fail = true; const starts = [];
  const p = createPoller(async () => { starts.push(c.now()); if (fail) throw new Error('offline'); }, { interval: 3000, jitter: 0, ...c, isHidden: () => false });
  p.start();
  await c.advance(200000);
  const gaps = starts.slice(1).map((v, i) => v - starts[i]);
  assert.deepEqual(gaps.slice(0, 5).map(Math.round), [3000, 3400, 5780, 9826, 15000], 'growth: 3.0, 3.4, 5.8, 9.8 s, then capped at 15 s');
  assert.ok(Math.max(...gaps) <= 15000, 'never waits longer than 15 s');
  assert.ok(gaps.slice(-3).every((g) => g === 15000), 'settles at the cap');
  fail = false; await c.advance(40000);
  const last = starts.slice(-3);
  assert.equal(Math.round(last[2] - last[1]), 3000, 'normal pace again after a success');
  p.stop();
});

test('poller: a task that returns false counts as a failure (the pages report "no network" that way)', async () => {
  const c = clock(); let n = 0; const starts = [];
  const p = createPoller(async () => { starts.push(c.now()); n++; return n > 3; }, { interval: 1000, jitter: 0, ...c, isHidden: () => false });
  p.start(); await c.advance(60000);
  const gaps = starts.slice(1).map((v, i) => v - starts[i]);
  assert.ok(gaps[1] > gaps[0] || gaps[1] >= 2000 * 1.7 - 1, 'backs off while it returns false');
  p.stop();
});

test('poller: sleeps while the page is hidden and wakes (spread over <= 400 ms) when it is visible again', async () => {
  const c = clock(); let hidden = false, calls = 0;
  const p = createPoller(async () => { calls++; }, { interval: 3000, ...c, isHidden: () => hidden });
  p.start(); await c.advance(10000);
  const before = calls;
  hidden = true; await c.advance(120000);
  assert.ok(calls - before <= 1, 'a hidden page does (almost) no work');
  const mid = calls; hidden = false; p.kick();
  await c.advance(500);
  assert.ok(calls > mid, 'visible again: it asks within 0.5 s');
  assert.equal(c.pending <= 1, true);
  p.stop();
});

test('poller: kick() never starts a second request while one is running; stop() cancels everything', async () => {
  const c = clock(); let running = 0, max = 0;
  const p = createPoller(async () => { running++; max = Math.max(max, running); await c.sleep(2000); running--; }, { interval: 3000, ...c, isHidden: () => false });
  p.start(); await c.advance(500);
  p.kick(); p.kick(); await c.advance(300);
  assert.equal(max, 1);
  p.stop(); await c.advance(60000);
  assert.equal(c.pending, 0, 'no timer left behind');
});

test('frame governor: a smooth screen is never touched; a screen stuck below 20 fps lightens up once, after warm-up and a sustained slowdown', () => {
  const g = new FrameGovernor();
  let t = 0, fired = 0;
  for (let i = 0; i < 4000; i++) { t += 16.7; if (g.sample(t)) fired++; }                       // 60 fps for ~67 s
  assert.equal(fired, 0);
  for (let i = 0; i < 2000; i++) { t += (i % 40 === 0 ? 90 : 17); if (g.sample(t)) fired++; }     // an occasional hiccup is fine
  assert.equal(fired, 0);

  const s = new FrameGovernor(); let u = 0, at = null;
  for (let i = 0; i < 3000 && at === null; i++) { u += 80; if (s.sample(u)) at = u; }              // 12.5 fps from the start
  assert.ok(at !== null, 'a slow screen is noticed');
  assert.ok(at >= 12000, 'not during the 12 s warm-up (image decode, first layout)');
  assert.ok(at <= 12000 + 5000 + 1500, 'within ~6 s after the warm-up');
  assert.equal(s.sample(u + 80), false, 'only once');
});

test('frame governor: a slow screen with an occasional long pause in between is still noticed (a pause does not reset the evidence)', () => {
  const g = new FrameGovernor(); let t = 0, at = null;
  for (let i = 0; i < 4000 && at === null; i++) { t += (i % 25 === 24 ? 900 : 75); if (g.sample(t)) at = t; }
  assert.ok(at !== null && at < 30000, `noticed after ${at} ms`);
});

test('frame governor: hidden tabs and paused windows are not "slow frames"', () => {
  const g = new FrameGovernor(); let t = 0, fired = false;
  for (let i = 0; i < 600; i++) { t += 16.7; g.sample(t); }
  for (let i = 0; i < 400; i++) { t += 1000; if (g.sample(t, true)) fired = true; }               // hidden: one tick per second
  for (let i = 0; i < 400; i++) { t += 2500; if (g.sample(t, false)) fired = true; }              // visible but frozen (sleep / minimised): gaps > 400 ms are ignored
  assert.equal(fired, false);
});
