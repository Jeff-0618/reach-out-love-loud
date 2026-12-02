// Original, procedural sound design (Web Audio) - no samples, no licensing concerns.
// Soft music-box / bell voices with a gentle generated reverb. Every public method is wrapped so a
// blocked or failing AudioContext can never break scanning or rendering.

const D_MAJOR_PENTATONIC = [587.33, 659.25, 739.99, 880.0, 987.77, 1174.66]; // D5 E5 F#5 A5 B5 D6

export class GameAudio {
  constructor() {
    this.ctx = null; this.master = null; this.reverb = null; this.dry = null;
    this.muted = false; this.volume = 0.6;
    this.onstate = () => {};
  }

  /** true when sound can actually be heard right now */
  get running() { return !!this.ctx && this.ctx.state === 'running'; }
  get blocked() { return !this.ctx || this.ctx.state !== 'running'; }

  /** Must be called from a user gesture (click/tap/key). Safe to call repeatedly. */
  async unlock() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) { this.onstate('unsupported'); return false; }
        this.ctx = new AC();
        this.ctx.onstatechange = () => this.onstate(this.ctx.state);
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -18; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.3;
        this.master = this.ctx.createGain();
        this.master.gain.value = this.muted ? 0 : this.volume;
        this.master.connect(comp); comp.connect(this.ctx.destination);
        this.dry = this.ctx.createGain(); this.dry.gain.value = 0.8; this.dry.connect(this.master);
        this.reverb = this.ctx.createConvolver();
        this.reverb.buffer = this._impulse(2.8);
        const wet = this.ctx.createGain(); wet.gain.value = 0.42;
        this.reverb.connect(wet); wet.connect(this.master);
      }
      if (this.ctx.state !== 'running') await this.ctx.resume();
      this.onstate(this.ctx.state);
      return this.ctx.state === 'running';
    } catch { return false; }
  }

  setVolume(v) {
    this.volume = Math.min(1, Math.max(0, v));
    this._applyGain();
  }
  setMuted(m) { this.muted = !!m; this._applyGain(); }
  _applyGain() {
    try { if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.05); } catch { /* noop */ }
  }

  _impulse(seconds) {
    const rate = this.ctx.sampleRate, len = Math.floor(rate * seconds);
    const buf = this.ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.4);
    }
    return buf;
  }

  _bell(freq, when, { gain = 0.2, decay = 2.6, pan = 0 } = {}) {
    const c = this.ctx;
    const partials = [[1, 1, 1], [2.0, 0.34, 0.62], [2.99, 0.14, 0.46], [4.17, 0.06, 0.3], [5.43, 0.025, 0.2]];
    const out = c.createGain();
    out.gain.value = 1;
    let node = out;
    if (c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = pan; out.connect(p); node = p; }
    node.connect(this.dry); node.connect(this.reverb);
    for (const [mult, amp, dec] of partials) {
      const o = c.createOscillator(); o.type = 'sine';
      o.frequency.value = freq * mult; o.detune.value = (Math.random() - 0.5) * 6;
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, when);
      g.gain.linearRampToValueAtTime(gain * amp, when + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, when + decay * dec);
      o.connect(g); g.connect(out);
      o.start(when); o.stop(when + decay * dec + 0.1);
    }
  }

  _pad(freq, when, dur, gain = 0.035) {
    const c = this.ctx;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(gain, when + 2.4);
    g.gain.setValueAtTime(gain, when + dur - 3.5);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    g.connect(this.reverb); g.connect(this.dry);
    for (const det of [-5, 5]) {
      const o = c.createOscillator(); o.type = 'triangle';
      o.frequency.value = freq; o.detune.value = det;
      const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1400;
      o.connect(f); f.connect(g);
      o.start(when); o.stop(when + dur + 0.1);
    }
  }

  /** One soft bell for the n-th lit piece (1-based) - the pieces build a rising little melody. */
  chime(order = 1) {
    try {
      if (!this.running) return false;
      const note = D_MAJOR_PENTATONIC[(Math.max(1, order) - 1) % D_MAJOR_PENTATONIC.length];
      const t = this.ctx.currentTime + 0.03;
      this._bell(note, t, { gain: 0.2, decay: 2.8 });
      this._bell(note / 2, t, { gain: 0.07, decay: 3.4 });   // warm octave below
      return true;
    } catch { return false; }
  }

  /** Long, gentle finale with a tail - fades in, never a sudden loud hit. */
  finale() {
    try {
      if (!this.running) return false;
      const t = this.ctx.currentTime + 0.05;
      [146.83, 220.0, 293.66, 369.99, 440.0].forEach((f, i) => this._pad(f, t + i * 0.12, 11)); // D3 A3 D4 F#4 A4
      [587.33, 739.99, 880.0, 1174.66, 1479.98].forEach((f, i) =>
        this._bell(f, t + 0.5 + i * 0.42, { gain: 0.09 + i * 0.012, decay: 3.2 + i * 0.4, pan: (i - 2) * 0.18 }));
      this._bell(1174.66, t + 3.1, { gain: 0.16, decay: 6.5 });
      this._bell(587.33, t + 3.1, { gain: 0.1, decay: 7 });
      return true;
    } catch { return false; }
  }

  /** A soft rising swell while the separated tiles glide together (about 6 s, never loud). */
  assemble() {
    try {
      if (!this.running) return false;
      const t = this.ctx.currentTime + 0.05;
      [146.83, 220.0, 293.66, 369.99].forEach((f, i) => this._pad(f, t + i * 0.2, 7.5, 0.03));         // D3 A3 D4 F#4 slowly fading in
      [587.33, 739.99, 880.0, 1174.66, 1479.98].forEach((f, i) =>                                       // a thread of bells climbing as the seams close
        this._bell(f, t + 1.2 + i * 0.75, { gain: 0.06 + i * 0.008, decay: 2.8, pan: (i - 2) * 0.2 }));
      return true;
    } catch { return false; }
  }

  /** Two gentle notes when one group's whole tile has been lit. */
  tileDone() {
    try {
      if (!this.running) return false;
      const t = this.ctx.currentTime + 0.03;
      this._bell(659.25, t, { gain: 0.12, decay: 2.2 });
      this._bell(987.77, t + 0.2, { gain: 0.12, decay: 2.8 });
      this._bell(329.63, t, { gain: 0.06, decay: 3.2 });
      return true;
    } catch { return false; }
  }

  /** Tiny, quiet confirmation for the phone after the SERVER confirmed a claim. */
  phoneSuccess() {
    try {
      if (!this.running) return false;
      const t = this.ctx.currentTime + 0.02;
      this._bell(880.0, t, { gain: 0.14, decay: 1.6 });
      this._bell(1174.66, t + 0.16, { gain: 0.12, decay: 2.0 });
      return true;
    } catch { return false; }
  }
}
