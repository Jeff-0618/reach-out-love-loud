// Notices when the big screen cannot keep up (an old projector laptop, no GPU, a 4K display on integrated graphics...) so the page can
// switch itself to the light "calm" drawing BEFORE anybody in the room sees it stutter.  Pure logic: feed it the requestAnimationFrame
// timestamps; it answers true exactly once when a sustained slowdown is seen.
//   - the first `warmupMs` are ignored (image decode, first layout);
//   - a hidden tab / a paused or minimised window produces huge gaps: gaps above `pauseMs` are not "slow frames", they are ignored;
//   - "slow" = a frame took longer than `slowMs` (50 ms = below 20 fps); degrade when `ratio` of the frames in the last `windowMs` were slow.
export class FrameGovernor {
  constructor({ warmupMs = 12000, windowMs = 5000, slowMs = 50, pauseMs = 400, ratio = 0.6 } = {}) {
    Object.assign(this, { warmupMs, windowMs, slowMs, pauseMs, ratio });
    this.reset();
  }
  reset(now = null) { this.t0 = now; this.last = null; this.win = []; this.fired = false; }
  /** @returns {boolean} true once, when the screen should lighten up */
  sample(now, hidden = false) {
    if (this.t0 === null) this.t0 = now;
    const prev = this.last; this.last = now;
    if (hidden || prev === null || this.fired) return false;
    const dt = now - prev;
    if (dt <= 0 || dt > this.pauseMs) return false;                              // a pause (sleep, minimised, a long GC): neither fast nor slow, just skipped
    if (now - this.t0 < this.warmupMs) return false;
    this.win.push([now, dt > this.slowMs]);
    while (this.win.length && now - this.win[0][0] > this.windowMs) this.win.shift();
    if (now - this.win[0][0] < this.windowMs * 0.8) return false;                 // not enough history yet
    const slow = this.win.reduce((n, w) => n + (w[1] ? 1 : 0), 0);
    if (slow / this.win.length >= this.ratio) { this.fired = true; return true; }
    return false;
  }
}
