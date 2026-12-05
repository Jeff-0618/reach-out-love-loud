// Procedural winter-night backdrop that extends the painting to 16:9 (NOT part of the original artwork):
// deep blue / violet sky, faint stars, slow mist, a quiet ridge of fir trees and distant warm lights.
// `warmth` (0..1) rises with progress; `lift` (0..1) is the slow completion swell.
import { rng } from './layout.mjs';

const lerp = (a, b, t) => a + (b - a) * t;
const mix = (c1, c2, t) => c1.map((v, i) => Math.round(lerp(v, c2[i], t)));
const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

export class Sky {
  constructor(canvas, { reduced = false } = {}) {
    this.c = canvas; this.ctx = canvas.getContext('2d'); this.reduced = reduced;
    const r = rng('night-sky-v1');
    this.stars = Array.from({ length: 280 }, () => ({
      x: r(), y: Math.pow(r(), 1.5) * 0.82, s: 0.4 + r() * 1.1, ph: r() * 6.28, sp: 0.25 + r() * 0.55,
      a: 0.25 + r() * 0.6, big: r() > 0.965 }));
    this.trees = Array.from({ length: 70 }, () => ({ x: r(), h: 0.035 + r() * 0.075, w: 0.012 + r() * 0.016 }));
    this.lights = Array.from({ length: 46 }, () => ({
      x: r(), y: 0.895 + r() * 0.085, s: 0.9 + r() * 1.4, ph: r() * 6.28, sp: 0.35 + r() * 0.5,
      c: r() > 0.8 ? [255, 214, 150] : [240, 176, 98] }));
    this.fogs = [
      { x: 0.2, y: 0.55, r: 0.55, c: [96, 84, 140], a: 0.10, sp: 0.018, ph: 0.4 },
      { x: 0.8, y: 0.35, r: 0.5, c: [213, 172, 112], a: 0.045, sp: 0.022, ph: 2.1 },
      { x: 0.55, y: 0.85, r: 0.6, c: [70, 86, 120], a: 0.12, sp: 0.015, ph: 4.0 },
    ];
    this.resize();
  }

  resize() {
    // The sky is only soft gradients, stars and mist: it looks the same drawn at 1600x900 and stretched by CSS to a 4K projector,
    // but costs a fraction of the pixel work every frame (the painting itself stays crisp - it is a separate canvas).
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const fit = Math.min(1, 1600 / Math.max(1, innerWidth * dpr), 900 / Math.max(1, innerHeight * dpr));
    // never allow a zero-size canvas (hidden/background pane reports 0x0) - it would break the ridge loop below
    const w = Math.max(320, Math.round(innerWidth * dpr * fit)), h = Math.max(180, Math.round(innerHeight * dpr * fit));
    this.c.width = w; this.c.height = h; this.w = w; this.h = h;
  }

  draw(t, { warmth = 0, lift = 0 } = {}) {
    const { ctx, w, h } = this;
    const L = Math.max(0, Math.min(1, lift)), Wm = Math.max(0, Math.min(1, warmth));
    // base sky
    const top = mix([12, 19, 28], [30, 30, 52], L), mid = mix([20, 27, 43], [58, 47, 72], L), bot = mix([27, 29, 48], [88, 62, 70], L);
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, rgb(top)); g.addColorStop(0.62, rgb(mid)); g.addColorStop(1, rgb(bot));
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);

    // mist (very slow drift; static when reduced)
    for (const f of this.fogs) {
      const dx = this.reduced ? 0 : Math.sin(t * f.sp + f.ph) * 0.06, dy = this.reduced ? 0 : Math.cos(t * f.sp * 0.8 + f.ph) * 0.03;
      const cx = (f.x + dx) * w, cy = (f.y + dy) * h, r = f.r * Math.max(w, h);
      const fg = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      const a = f.a * (1.9 - 1.1 * Wm) * (1 + L * 0.8);        // thicker mist at the start, thinning as pieces light up
      fg.addColorStop(0, rgb(f.c, a)); fg.addColorStop(1, rgb(f.c, 0));
      ctx.fillStyle = fg; ctx.fillRect(0, 0, w, h);
    }

    // warm halo behind the painting - grows with progress, swells at completion
    const hx = w / 2, hy = h * 0.46, hr = h * (0.62 + 0.22 * L);
    const hg = ctx.createRadialGradient(hx, hy, h * 0.1, hx, hy, hr);
    const ha = 0.035 + 0.11 * Wm + 0.2 * L;
    hg.addColorStop(0, rgb([235, 190, 120], ha)); hg.addColorStop(0.55, rgb([213, 150, 100], ha * 0.35)); hg.addColorStop(1, rgb([213, 150, 100], 0));
    ctx.fillStyle = hg; ctx.fillRect(0, 0, w, h);

    // stars
    for (const s of this.stars) {
      const tw = this.reduced ? 0.85 : 0.65 + 0.35 * Math.sin(t * s.sp + s.ph);
      const a = s.a * tw * (1 - 0.35 * L);
      const x = s.x * w, y = s.y * h, r = s.s * (w / 1920) * 1.1;
      ctx.fillStyle = `rgba(255,240,214,${a})`;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
      if (s.big) {
        const sg = ctx.createRadialGradient(x, y, 0, x, y, r * 7);
        sg.addColorStop(0, `rgba(255,240,214,${a * 0.35})`); sg.addColorStop(1, 'rgba(255,240,214,0)');
        ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(x, y, r * 7, 0, 6.283); ctx.fill();
      }
    }

    // ridge + firs
    const base = h * 0.93;
    ctx.fillStyle = rgb(mix([8, 13, 19], [20, 18, 28], L));
    ctx.beginPath(); ctx.moveTo(0, h);
    for (let i = 0; i <= 40; i++) {
      const x = (i / 40) * w;
      const yy = base + Math.sin(x / w * 5.2 + 0.7) * h * 0.012 + Math.sin(x / w * 11 + 2) * h * 0.006;
      ctx.lineTo(x, yy);
    }
    ctx.lineTo(w, h); ctx.closePath(); ctx.fill();
    for (const tr of this.trees) {
      const x = tr.x * w, hh = tr.h * h, ww = tr.w * w, y0 = base + Math.sin(tr.x * 5.2 + 0.7) * h * 0.012 + h * 0.004;
      ctx.beginPath(); ctx.moveTo(x - ww, y0);
      ctx.lineTo(x - ww * 0.55, y0 - hh * 0.45); ctx.lineTo(x - ww * 0.8, y0 - hh * 0.45);
      ctx.lineTo(x, y0 - hh);
      ctx.lineTo(x + ww * 0.8, y0 - hh * 0.45); ctx.lineTo(x + ww * 0.55, y0 - hh * 0.45); ctx.lineTo(x + ww, y0);
      ctx.closePath(); ctx.fill();
    }

    // distant warm lights (soft, slow breathing)
    for (const l of this.lights) {
      const br = this.reduced ? 0.8 : 0.7 + 0.3 * Math.sin(t * l.sp + l.ph);
      const x = l.x * w, y = l.y * h, r = l.s * (w / 1920) * (1 + 0.5 * L);
      const lg = ctx.createRadialGradient(x, y, 0, x, y, r * 7);
      lg.addColorStop(0, rgb(l.c, 0.32 * br)); lg.addColorStop(1, rgb(l.c, 0));
      ctx.fillStyle = lg; ctx.beginPath(); ctx.arc(x, y, r * 7, 0, 6.283); ctx.fill();
      ctx.fillStyle = rgb(l.c, 0.85 * br); ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
    }

    // gentle vignette keeps the eye on the centre and avoids glare
    const vg = ctx.createRadialGradient(w / 2, h / 2, h * 0.45, w / 2, h / 2, Math.max(w, h) * 0.78);
    vg.addColorStop(0, 'rgba(6,9,14,0)'); vg.addColorStop(1, `rgba(6,9,14,${0.5 - 0.22 * L})`);
    ctx.fillStyle = vg; ctx.fillRect(0, 0, w, h);
  }
}
