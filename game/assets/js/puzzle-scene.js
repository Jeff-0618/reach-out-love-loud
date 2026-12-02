// The jigsaw scene: separated tiles of MIST (one per group), each cell of a tile reveals a corner of the painting when its
// piece is claimed, and when everything is lit the tiles slide together into the complete painting.
//
//   tile.base : dark misty panel                       (static)
//   tile.color: the tile's part of the painting          (static, true colour)
//   tile.pic  : colour revealed through a soft mask + glow + cell labels (re-rendered only when a cell changes)
//   compose   : base -> drifting fog -> pic, with the tile's pose (separated <-> assembled)
import { buildModel, buildMask, smoothstep } from './painting-model.mjs';
import { poseAt, toStage } from './puzzle-layout.mjs';
import { rng } from './layout.mjs';

const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(2, Math.round(w)); c.height = Math.max(2, Math.round(h)); return c; };
function roundRectPath(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
const FONT = '"Noto Sans SC","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif';

export class PuzzleScene {
  /** @param {{canvas:HTMLCanvasElement, image:HTMLImageElement, layout:any, calm?:boolean}} o */
  constructor({ canvas, image, layout, calm = false }) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.k = canvas.width / 1920;                       // canvas pixels per stage pixel
    this.img = image; this.layout = layout; this.calm = calm;
    this.e = 0; this.dirtyAll = true; this.lastFog = 0; this.lastE = -1;
    this.onTileDone = null;
    this.fog = this._makeFog();
    this.tiles = layout.tiles.map((def) => this._initTile(def));
    this.byNo = new Map();
    this.tiles.forEach((t) => t.def.cells.forEach((c, i) => this.byNo.set(c.no, { t, i })));
  }

  // ------------------------------------------------------------ setup
  _makeFog() {
    const S = 640, c = mk(S, S), x = c.getContext('2d'), r = rng('mist-v1');
    for (let i = 0; i < 48; i++) {
      const bx = r() * S, by = r() * S, br = 70 + r() * 140, col = r() > 0.72 ? [124, 108, 168] : [88, 102, 142], a = 0.05 + r() * 0.1;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {          // wrap so the texture tiles seamlessly
        const cx = bx + dx * S, cy = by + dy * S;
        if (cx + br < 0 || cx - br > S || cy + br < 0 || cy - br > S) continue;
        const g = x.createRadialGradient(cx, cy, 0, cx, cy, br);
        g.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},${a})`); g.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
        x.fillStyle = g; x.fillRect(cx - br, cy - br, br * 2, br * 2);
      }
    }
    return c;
  }

  _initTile(def) {
    const k = this.k, pw = def.final.w * k, ph = def.final.h * k;
    const t = { def, pw: Math.round(pw), ph: Math.round(ph), done: false, lit: 0, dirty: true };
    t.base = mk(pw, ph); t.pic = mk(pw, ph); t.tmp = mk(pw, ph); t.color = mk(pw, ph);
    // dark misty panel
    const b = t.base.getContext('2d');
    const g = b.createLinearGradient(0, 0, t.pw, t.ph); g.addColorStop(0, '#141c2b'); g.addColorStop(1, '#1d2036');
    b.fillStyle = g; b.fillRect(0, 0, t.pw, t.ph);
    const v = b.createRadialGradient(t.pw / 2, t.ph / 2, Math.min(t.pw, t.ph) * 0.2, t.pw / 2, t.ph / 2, Math.max(t.pw, t.ph) * 0.75);
    v.addColorStop(0, 'rgba(60,66,96,0.18)'); v.addColorStop(1, 'rgba(4,7,12,0.55)'); b.fillStyle = v; b.fillRect(0, 0, t.pw, t.ph);
    // this tile's part of the painting in true colour
    const cc = t.color.getContext('2d'); cc.imageSmoothingEnabled = true; cc.imageSmoothingQuality = 'high';
    const iw = this.img.naturalWidth, ih = this.img.naturalHeight, a = def.art;
    cc.drawImage(this.img, a.x * iw, a.y * ih, a.w * iw, a.h * ih, 0, 0, t.pw, t.ph);
    // reveal maths (tile-local)
    t.model = buildModel(def.cells.map((c) => ({ x: c.lx, y: c.ly })), { aspect: def.aspect, gw: 72, sigmaScale: 0.3 });
    t.maskCanvas = mk(t.model.gw, t.model.gh); t.maskImg = t.maskCanvas.getContext('2d').createImageData(t.model.gw, t.model.gh);
    t.maskBuf = new Float32Array(t.model.gw * t.model.gh);
    t.prog = new Float32Array(def.cells.length); t.glow = new Float32Array(def.cells.length);
    return t;
  }

  // ------------------------------------------------------------ inputs
  set(no, p, glow = 0) {
    const m = this.byNo.get(no); if (!m) return;
    const { t, i } = m;
    if (t.prog[i] !== p || t.glow[i] !== glow) { t.prog[i] = p; t.glow[i] = glow; t.dirty = true; }
  }
  setAssemble(e) { this.e = Math.max(0, Math.min(1, e)); }
  get allLit() { return this.tiles.every((t) => t.done); }
  /** where a cell is on the stage right now (tiles move!) */
  cellScreenPos(no) {
    const m = this.layout.cellByNo.get(no); if (!m) return { x: 960, y: 540 };
    return toStage(m.tile, this.e, m.cell.lx, m.cell.ly);
  }

  // ------------------------------------------------------------ render
  _renderPic(t) {
    const { pw, ph } = t, def = t.def;
    buildMask(t.model, t.prog, t.maskBuf);
    const d = t.maskImg.data, m = t.maskBuf;
    for (let i = 0; i < m.length; i++) { const o = i * 4; d[o] = d[o + 1] = d[o + 2] = 255; d[o + 3] = Math.round(m[i] * 255); }
    t.maskCanvas.getContext('2d').putImageData(t.maskImg, 0, 0);
    const tc = t.tmp.getContext('2d');
    tc.globalCompositeOperation = 'source-over'; tc.clearRect(0, 0, pw, ph); tc.drawImage(t.color, 0, 0);
    tc.globalCompositeOperation = 'destination-in'; tc.imageSmoothingEnabled = true; tc.imageSmoothingQuality = 'high';
    tc.drawImage(t.maskCanvas, 0, 0, pw, ph); tc.globalCompositeOperation = 'source-over';
    const pc = t.pic.getContext('2d');
    pc.clearRect(0, 0, pw, ph); pc.drawImage(t.tmp, 0, 0);

    // warm bloom that flowers and fades while a cell lights up
    pc.globalCompositeOperation = 'lighter';
    def.cells.forEach((c, i) => {
      const gl = t.glow[i]; if (!(gl > 0.01)) return;
      const cx = c.lx * pw, cy = c.ly * ph, r = (0.22 + 0.5 * Math.min(1, t.prog[i])) * Math.min(pw, ph);
      const g = pc.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, `rgba(255,218,160,${0.38 * gl})`); g.addColorStop(0.5, `rgba(240,184,110,${0.15 * gl})`); g.addColorStop(1, 'rgba(240,184,110,0)');
      pc.fillStyle = g; pc.fillRect(cx - r, cy - r, r * 2, r * 2);
    });
    pc.globalCompositeOperation = 'source-over';

    // labels: "A1 A2 ..." fade away where the picture has appeared; group title + count stay
    const k = this.k, gw = t.model.gw, gh = t.model.gh;
    pc.textAlign = 'center'; pc.textBaseline = 'middle'; pc.shadowColor = 'rgba(6,9,14,0.85)'; pc.shadowBlur = 8 * k;
    let lit = 0;
    def.cells.forEach((c, i) => {
      if (t.prog[i] >= 0.999) lit++;
      const reveal = m[Math.min(gh - 1, Math.floor(c.ly * gh)) * gw + Math.min(gw - 1, Math.floor(c.lx * gw))];
      const a = Math.max(0, 1 - reveal * 1.5) * 0.85;
      if (a < 0.02) return;
      pc.font = `500 ${Math.max(15, Math.min(34, 26 * (pw / (640 * k)))) * k}px ${FONT}`;
      pc.fillStyle = `rgba(246,228,196,${a})`;
      pc.fillText(c.label, c.lx * pw, c.ly * ph);
      pc.strokeStyle = `rgba(235,199,139,${a * 0.45})`; pc.lineWidth = 1.5 * k;           // faint ring marks where the piece will appear
      pc.beginPath(); pc.arc(c.lx * pw, c.ly * ph, 26 * k, 0, 6.283); pc.stroke();
    });
    t.lit = lit;
    pc.textAlign = 'left'; pc.textBaseline = 'top';
    pc.font = `600 ${28 * k}px ${FONT}`; pc.fillStyle = t.def.color; pc.fillText(`${def.name}`, 16 * k, 12 * k);
    pc.textAlign = 'right'; pc.font = `500 ${22 * k}px ${FONT}`; pc.fillStyle = 'rgba(246,228,196,0.9)';
    pc.fillText(`${lit} / ${def.cells.length}`, pw - 16 * k, 16 * k);
    pc.shadowBlur = 0;

    const nowDone = lit === def.cells.length && def.cells.length > 0;
    if (nowDone !== t.done) { t.done = nowDone; if (nowDone && this.onTileDone) this.onTileDone(t.def); }
    t.dirty = false;
  }

  _drawFull(ctx) {
    const p = this.layout.paint, k = this.k;
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.img, p.left * k, p.top * k, p.w * k, p.h * k);
  }

  /** @returns {boolean} true when something was drawn */
  frame(now) {
    let dirty = this.dirtyAll;
    for (const t of this.tiles) if (t.dirty) { this._renderPic(t); dirty = true; }
    const e = this.e, moving = e !== this.lastE;
    const fogTick = !this.calm && e < 1 && now - this.lastFog > 55;
    if (!(dirty || moving || fogTick)) return false;
    this.dirtyAll = false; this.lastE = e; if (fogTick) this.lastFog = now;

    const ctx = this.ctx, k = this.k;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const all = this.allLit;
    if (e >= 0.999 && all) { this._drawFull(ctx); return true; }
    ctx.setTransform(k, 0, 0, k, 0, 0);
    for (const t of this.tiles) this._drawTile(ctx, t, e, now);
    if (all && e > 0.9) {                                      // seamless crossfade into the original image at the very end
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = smoothstep((e - 0.9) / 0.1); this._drawFull(ctx); ctx.globalAlpha = 1;
    }
    return true;
  }

  _drawTile(ctx, t, e, now) {
    const p = poseAt(t.def, e), w = p.w, h = p.h;
    ctx.save();
    ctx.translate(p.cx, p.cy); ctx.rotate(p.rot); ctx.scale(p.scale, p.scale);
    roundRectPath(ctx, -w / 2, -h / 2, w, h, 20 * (1 - e));
    ctx.shadowColor = 'rgba(235,199,139,0.20)'; ctx.shadowBlur = 36 * (1 - e) * this.k; ctx.fillStyle = '#0b1019'; ctx.fill(); ctx.shadowBlur = 0;
    ctx.save(); ctx.clip();
    ctx.drawImage(t.base, -w / 2, -h / 2, w, h);
    // slowly drifting mist (static when calm)
    const fa = 0.55 * (1 - e);
    if (fa > 0.01) {
      const pat = ctx.createPattern(this.fog, 'repeat'), dx = this.calm ? 0 : now * 0.012 * (1 + (t.def.index % 3) * 0.3), dy = this.calm ? 0 : Math.sin(now / 5200 + t.def.index) * 14;
      if (pat && pat.setTransform) {
        pat.setTransform(new DOMMatrix().translate(dx + t.def.index * 97, dy).scale(0.9 / this.k * this.k));
        ctx.globalAlpha = fa; ctx.fillStyle = pat; ctx.fillRect(-w / 2, -h / 2, w, h); ctx.globalAlpha = 1;
      }
    }
    ctx.drawImage(t.pic, -w / 2, -h / 2, w, h);
    ctx.restore();
    // hairline edge in the group's colour; brighter once the whole tile is complete
    const frac = t.def.cells.length ? t.lit / t.def.cells.length : 0;
    roundRectPath(ctx, -w / 2, -h / 2, w, h, 20 * (1 - e));
    ctx.lineWidth = (t.done ? 3 : 2) / p.scale; ctx.strokeStyle = t.def.color; ctx.globalAlpha = (0.28 + 0.6 * frac) * (1 - 0.6 * e); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.restore();

    // a thread of light along the seams as the tiles meet
    if (e > 0.72 && e < 0.995) {
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      ctx.translate(p.cx, p.cy); ctx.rotate(p.rot); ctx.scale(p.scale, p.scale);
      ctx.strokeStyle = `rgba(255,226,168,${0.75 * smoothstep((e - 0.72) / 0.2) * (1 - smoothstep((e - 0.95) / 0.045))})`;
      ctx.lineWidth = 3 / p.scale; ctx.strokeRect(-w / 2, -h / 2, w, h);
      ctx.restore();
    }
  }
}
