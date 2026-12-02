// Renders the historical painting twice - a dim, misty, desaturated "night" version and the true-colour
// version - and reveals the colour through a soft, per-piece mask (see painting-model.mjs).
// The painting is NEVER stretched: the canvas keeps the source aspect; the stage lays it out at its true ratio.
import { buildModel, buildMask } from './painting-model.mjs';

const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

export class PaintingStage {
  /** @param {HTMLCanvasElement} canvas  @param {HTMLImageElement} image */
  /** @param {{feather?:boolean, maxW?:number}} [opt]  feather: soft edge (portrait painting melting into the night);
   *  maxW: cap the working resolution so weak projector laptops stay smooth. */
  constructor(canvas, image, opt = {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.img = image;
    const k = Math.min(1, (opt.maxW ?? 2560) / image.naturalWidth);
    this.W = canvas.width = Math.round(image.naturalWidth * k);
    this.H = canvas.height = Math.round(image.naturalHeight * k);
    this.color = mk(this.W, this.H);
    const cx = this.color.getContext('2d'); cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
    cx.drawImage(image, 0, 0, this.W, this.H);
    this.tmp = mk(this.W, this.H); this.tctx = this.tmp.getContext('2d');
    this.dimK = opt.dim ?? 0.27;                 // overall darkness of the "unlit" state (dark paintings need a higher value)
    this.dim = this._makeDim();
    this.feather = opt.feather === false ? null : this._makeFeather();
    this.model = null; this.maskCanvas = null; this.maskBuf = null; this.maskImg = null;
  }

  /** Dim state: heavily darkened, mostly desaturated, softly blurred, with a cool night tint. */
  _makeDim() {
    const { W, H } = this;
    const sharp = this.color.getContext('2d').getImageData(0, 0, W, H);
    const small = mk(Math.round(W / 9), Math.round(H / 9));
    small.getContext('2d').drawImage(this.color, 0, 0, small.width, small.height);
    const blur = mk(W, H); const bctx = blur.getContext('2d');
    bctx.imageSmoothingEnabled = true; bctx.imageSmoothingQuality = 'high';
    bctx.drawImage(small, 0, 0, W, H);
    const b = bctx.getImageData(0, 0, W, H).data, s = sharp.data;
    for (let i = 0; i < s.length; i += 4) {
      const r = s[i] * 0.45 + b[i] * 0.55, g = s[i + 1] * 0.45 + b[i + 1] * 0.55, bl = s[i + 2] * 0.45 + b[i + 2] * 0.55;
      const lum = 0.299 * r + 0.587 * g + 0.114 * bl;
      const k = this.dimK;                                    // overall darkness
      s[i]     = (lum * 0.84 + r * 0.16) * k + 5;
      s[i + 1] = (lum * 0.84 + g * 0.16) * k + 8;
      s[i + 2] = (lum * 0.84 + bl * 0.16) * k + 17;           // cool blue night tint
    }
    const out = mk(W, H); out.getContext('2d').putImageData(sharp, 0, 0);
    return out;
  }

  /** Soft alpha edge so the painting melts into the night instead of ending on a hard rectangle. */
  _makeFeather() {
    const { W, H } = this;
    const c = mk(W, H); const x = c.getContext('2d');
    const img = x.createImageData(W, H); const d = img.data;
    const fx = W * 0.055, fy = H * 0.035;
    for (let y = 0; y < H; y++) {
      const ay = smooth(Math.min(y, H - 1 - y) / fy);
      for (let xx = 0; xx < W; xx++) {
        const a = ay * smooth(Math.min(xx, W - 1 - xx) / fx);
        const i = (y * W + xx) * 4; d[i] = d[i + 1] = d[i + 2] = 255; d[i + 3] = Math.round(a * 255);
      }
    }
    x.putImageData(img, 0, 0);
    return c;
  }

  setSeeds(seeds) {
    this.model = buildModel(seeds, { aspect: this.W / this.H });
    this.maskCanvas = mk(this.model.gw, this.model.gh);
    this.maskImg = this.maskCanvas.getContext('2d').createImageData(this.model.gw, this.model.gh);
    this.maskBuf = new Float32Array(this.model.gw * this.model.gh);
    this.seeds = seeds;
  }

  /** @param {number[]} progress per piece 0..1 ; @param {number[]} glow per piece 0..1 (warm bloom) */
  draw(progress, glow) {
    const { ctx, W, H } = this;
    if (!this.model) { ctx.drawImage(this.dim, 0, 0); return; }
    buildMask(this.model, progress, this.maskBuf);
    const d = this.maskImg.data, m = this.maskBuf;
    for (let i = 0; i < m.length; i++) { const o = i * 4; d[o] = d[o + 1] = d[o + 2] = 255; d[o + 3] = Math.round(m[i] * 255); }
    this.maskCanvas.getContext('2d').putImageData(this.maskImg, 0, 0);

    // colour layer, revealed through the soft mask (bilinear up-scaling = extra feathering)
    const t = this.tctx;
    t.globalCompositeOperation = 'source-over'; t.clearRect(0, 0, W, H);
    t.drawImage(this.color, 0, 0);
    t.globalCompositeOperation = 'destination-in';
    t.imageSmoothingEnabled = true; t.imageSmoothingQuality = 'high';
    t.drawImage(this.maskCanvas, 0, 0, W, H);
    t.globalCompositeOperation = 'source-over';

    ctx.globalCompositeOperation = 'source-over'; ctx.clearRect(0, 0, W, H);
    ctx.drawImage(this.dim, 0, 0);
    ctx.drawImage(this.tmp, 0, 0);

    // warm bloom that blossoms and fades during a piece's reveal (leaves no residue once settled)
    ctx.globalCompositeOperation = 'lighter';
    for (let k = 0; k < this.seeds.length; k++) {
      const g = glow[k]; if (!(g > 0.01)) continue;
      const cx = this.seeds[k].x * W, cy = this.seeds[k].y * H;
      const r = (0.16 + 0.34 * Math.min(1, progress[k])) * H;
      const grd = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      grd.addColorStop(0, `rgba(255,218,160,${0.34 * g})`);
      grd.addColorStop(0.45, `rgba(240,184,110,${0.14 * g})`);
      grd.addColorStop(1, 'rgba(240,184,110,0)');
      ctx.fillStyle = grd; ctx.fillRect(0, 0, W, H);
    }
    if (this.feather) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(this.feather, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
    }
  }
}
