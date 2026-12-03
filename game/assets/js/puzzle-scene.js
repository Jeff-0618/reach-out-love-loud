// The jigsaw scene: separated tiles of MIST (one per group). Every person's piece is a real JIGSAW PIECE (tabs and blanks) inside its
// group's tile; claiming a piece lights that one piece, and when everything is lit the tiles slide together - tabs into blanks -
// and become the complete painting.
//
//   tile.base : dark misty panel in the tile's jigsaw shape        (static)
//   tile.color: the tile's part of the painting, tabs included     (static, true colour)
//   tile.pic  : the lit pieces + groove lines + glow + labels      (re-rendered only when a piece changes)
//   compose   : base -> drifting fog -> pic, with the tile's pose (separated <-> assembled)
import { smoothstep } from './ease.mjs';
import { poseAt, toStage } from './puzzle-layout.mjs';
import { rng } from './layout.mjs';

const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(2, Math.round(w)); c.height = Math.max(2, Math.round(h)); return c; };
const FONT = '"Noto Sans SC","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif';

/** drawing commands (art coordinates) -> Path2D through the mapping (x, y) -> (x * sx - ox, y * sy - oy) */
function toPath(cmds, sx, sy, ox, oy, into = new Path2D()) {
  const m = (p) => [p[0] * sx - ox, p[1] * sy - oy];
  for (const c of cmds) {
    if (c[0] === 'M') { const [x, y] = m(c[1]); into.moveTo(x, y); }
    else if (c[0] === 'L') { const [x, y] = m(c[1]); into.lineTo(x, y); }
    else if (c[0] === 'C') { const a = m(c[1]), b = m(c[2]), e = m(c[3]); into.bezierCurveTo(a[0], a[1], b[0], b[1], e[0], e[1]); }
    else if (c[0] === 'Z') into.closePath();
  }
  return into;
}
/** open edges (each with its own start point) -> one Path2D */
function edgesToPath(edges, sx, sy, ox, oy) {
  const p = new Path2D();
  for (const e of edges) toPath([['M', e.start], ...e.cmds], sx, sy, ox, oy, p);
  return p;
}

export class PuzzleScene {
  /** @param {{canvas:HTMLCanvasElement, image:HTMLImageElement, layout:any, calm?:boolean}} o */
  constructor({ canvas, image, layout, calm = false }) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.k = canvas.width / 1920;                       // canvas pixels per stage pixel
    this.img = image; this.layout = layout; this.calm = calm;
    this.e = 0; this.dirtyAll = true; this.lastFog = 0; this.lastE = -1;
    this.onTileDone = null;
    this.fog = this._makeFog();
    this.tmp = mk(8, 8);
    this.tiles = layout.tiles.map((def) => this._initTile(def));
    this.byNo = new Map();
    this.tiles.forEach((t) => t.def.cells.forEach((c, i) => { if (c.no != null) this.byNo.set(c.no, { t, i }); }));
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
    const k = this.k, P = this.layout.paint;
    const sx = P.w * k, sy = P.h * k, ox = def.bbox.x0 * sx, oy = def.bbox.y0 * sy;       // art -> this tile's canvas pixels
    const pw = Math.round(def.box.w * k), ph = Math.round(def.box.h * k);
    const t = { def, pw, ph, sx, sy, ox, oy, done: false, lit: 0, dirty: true };
    t.base = mk(pw, ph); t.pic = mk(pw, ph); t.color = mk(pw, ph);
    // shapes: closed piece outlines, their union, the seams between pieces, the tile's outer border
    t.cellPath = def.cells.map((c) => toPath(c.path, sx, sy, ox, oy));
    t.allPath = new Path2D(); def.cells.forEach((c) => toPath(c.path, sx, sy, ox, oy, t.allPath));
    t.innerPath = edgesToPath(def.inner, sx, sy, ox, oy);
    // the same shapes in STAGE pixels relative to the tile centre (what the main canvas draws, at the assembled scale)
    const cxA = def.art.x + def.art.w / 2, cyA = def.art.y + def.art.h / 2;
    t.stageAll = new Path2D(); def.cells.forEach((c) => toPath(c.path, P.w, P.h, cxA * P.w, cyA * P.h, t.stageAll));
    t.stageOuter = edgesToPath(def.outer, P.w, P.h, cxA * P.w, cyA * P.h);
    t.centers = def.cells.map((c) => [c.gx * sx - ox, c.gy * sy - oy]);
    t.cellBox = def.cells.map((c) => {
      const x0 = Math.max(0, Math.floor(c.bbox.x0 * sx - ox) - 2), y0 = Math.max(0, Math.floor(c.bbox.y0 * sy - oy) - 2);
      const x1 = Math.min(pw, Math.ceil(c.bbox.x1 * sx - ox) + 2), y1 = Math.min(ph, Math.ceil(c.bbox.y1 * sy - oy) + 2);
      return { x: x0, y: y0, w: Math.max(2, x1 - x0), h: Math.max(2, y1 - y0) };
    });
    t.reach = def.cells.map((c, i) => { const b = t.cellBox[i], [cx, cy] = t.centers[i]; return Math.max(Math.hypot(cx - b.x, cy - b.y), Math.hypot(cx - b.x - b.w, cy - b.y), Math.hypot(cx - b.x, cy - b.y - b.h), Math.hypot(cx - b.x - b.w, cy - b.y - b.h)); });
    t.real = def.cells.filter((c) => c.no != null).length;
    t.done = t.real === 0;                                       // an empty group never holds up the finale

    // dark misty panel, only inside the tile's jigsaw outline
    const b = t.base.getContext('2d');
    b.save(); b.clip(t.allPath);
    const g = b.createLinearGradient(0, 0, pw, ph); g.addColorStop(0, '#141c2b'); g.addColorStop(1, '#1d2036');
    b.fillStyle = g; b.fillRect(0, 0, pw, ph);
    const v = b.createRadialGradient(pw / 2, ph / 2, Math.min(pw, ph) * 0.2, pw / 2, ph / 2, Math.max(pw, ph) * 0.75);
    v.addColorStop(0, 'rgba(60,66,96,0.18)'); v.addColorStop(1, 'rgba(4,7,12,0.55)'); b.fillStyle = v; b.fillRect(0, 0, pw, ph);
    b.restore();
    // this tile's part of the painting in true colour (tabs reach into the neighbours' part of the picture, like a real jigsaw)
    const cc = t.color.getContext('2d'); cc.imageSmoothingEnabled = true; cc.imageSmoothingQuality = 'high';
    const iw = this.img.naturalWidth, ih = this.img.naturalHeight, bb = def.bbox;
    cc.drawImage(this.img, bb.x0 * iw, bb.y0 * ih, (bb.x1 - bb.x0) * iw, (bb.y1 - bb.y0) * ih, 0, 0, pw, ph);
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
  /** where a piece is on the stage right now (tiles move!) */
  cellScreenPos(no) {
    const m = this.layout.cellByNo.get(no); if (!m) return { x: 960, y: 540 };
    return toStage(m.tile, this.e, m.cell.lx, m.cell.ly);
  }

  // ------------------------------------------------------------ render
  _renderPic(t) {
    const { pw, ph } = t, def = t.def, k = this.k;
    const pc = t.pic.getContext('2d');
    pc.setTransform(1, 0, 0, 1, 0, 0); pc.globalCompositeOperation = 'source-over'; pc.shadowBlur = 0; pc.clearRect(0, 0, pw, ph);

    // 1. pieces that are completely lit: one clip over their union, so there is no hairline between neighbours
    const lit = new Path2D(); let nLit = 0;
    def.cells.forEach((c, i) => { if (c.no != null && t.prog[i] >= 0.999) { lit.addPath(t.cellPath[i]); nLit++; } });
    if (nLit) { pc.save(); pc.clip(lit); pc.drawImage(t.color, 0, 0); pc.restore(); }

    // 2. pieces that are still lighting up: colour spreads from the piece's centre, kept inside its jigsaw outline
    def.cells.forEach((c, i) => {
      const p = t.prog[i]; if (c.no == null || p <= 0.001 || p >= 0.999) return;
      const b = t.cellBox[i], [cx, cy] = t.centers[i];
      const tc = this._tmp(b.w, b.h);
      tc.globalCompositeOperation = 'source-over'; tc.clearRect(0, 0, b.w, b.h);
      tc.drawImage(t.color, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
      const R = Math.max(2, p * t.reach[i] * 1.8);
      const g = tc.createRadialGradient(cx - b.x, cy - b.y, 0, cx - b.x, cy - b.y, R);
      g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(0.6, 'rgba(0,0,0,1)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      tc.globalCompositeOperation = 'destination-in'; tc.fillStyle = g; tc.fillRect(0, 0, b.w, b.h); tc.globalCompositeOperation = 'source-over';
      pc.save(); pc.clip(t.cellPath[i]); pc.drawImage(this.tmp, 0, 0, b.w, b.h, b.x, b.y, b.w, b.h); pc.restore();
    });

    // 3. the grooves between pieces (so the jigsaw shapes read even under the mist)
    pc.lineJoin = 'round'; pc.lineCap = 'round';
    pc.strokeStyle = 'rgba(6,9,14,0.55)'; pc.lineWidth = 2.6 * k; pc.stroke(t.innerPath);
    pc.strokeStyle = 'rgba(255,238,205,0.26)'; pc.lineWidth = 1.1 * k; pc.stroke(t.innerPath);

    // 4. warm bloom + outline pulse while a piece lights up
    pc.globalCompositeOperation = 'lighter';
    def.cells.forEach((c, i) => {
      const gl = t.glow[i]; if (!(gl > 0.01)) return;
      const [cx, cy] = t.centers[i], r = (0.5 + 0.9 * Math.min(1, t.prog[i])) * t.reach[i];
      pc.save(); pc.clip(t.cellPath[i]);
      const g = pc.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, `rgba(255,218,160,${0.42 * gl})`); g.addColorStop(0.5, `rgba(240,184,110,${0.17 * gl})`); g.addColorStop(1, 'rgba(240,184,110,0)');
      pc.fillStyle = g; pc.fillRect(cx - r, cy - r, r * 2, r * 2);
      pc.restore();
      pc.strokeStyle = `rgba(255,228,170,${0.9 * gl})`; pc.lineWidth = 3.2 * k; pc.stroke(t.cellPath[i]);
    });
    pc.globalCompositeOperation = 'source-over';

    // 5. labels "A1 A2 ..." fade away as the piece appears; group title + count stay
    pc.textAlign = 'center'; pc.textBaseline = 'middle'; pc.shadowColor = 'rgba(6,9,14,0.85)'; pc.shadowBlur = 8 * k;
    let n = 0;
    def.cells.forEach((c, i) => {
      if (c.no == null) return;
      if (t.prog[i] >= 0.999) n++;
      const a = Math.max(0, 1 - t.prog[i] * 1.6) * 0.9;
      if (a < 0.02) return;
      const [cx, cy] = t.centers[i];
      pc.font = `500 ${Math.max(15, Math.min(32, 0.2 * Math.min(t.cellBox[i].w, t.cellBox[i].h) / k)) * k}px ${FONT}`;
      pc.fillStyle = `rgba(246,228,196,${a})`; pc.fillText(c.label, cx, cy);
    });
    t.lit = n;
    const rx = def.art.x * t.sx - t.ox, ry = def.art.y * t.sy - t.oy, rw = def.art.w * t.sx;
    pc.textAlign = 'left'; pc.textBaseline = 'top';
    pc.font = `600 ${28 * k}px ${FONT}`; pc.fillStyle = def.color; pc.fillText(`${def.name}`, rx + 22 * k, ry + 14 * k);
    pc.textAlign = 'right'; pc.font = `500 ${22 * k}px ${FONT}`; pc.fillStyle = 'rgba(246,228,196,0.9)';
    pc.fillText(`${n} / ${t.real}`, rx + rw - 22 * k, ry + 18 * k);
    pc.shadowBlur = 0;

    const nowDone = n === t.real && t.real > 0;
    if (t.real > 0 && nowDone !== t.done) { t.done = nowDone; if (nowDone && this.onTileDone) this.onTileDone(t.def); }
    t.dirty = false;
  }

  _tmp(w, h) {
    if (this.tmp.width < w || this.tmp.height < h) { this.tmp.width = Math.max(this.tmp.width, w); this.tmp.height = Math.max(this.tmp.height, h); }
    const c = this.tmp.getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.imageSmoothingEnabled = true;
    return c;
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
    const p = poseAt(t.def, e), box = t.def.box;
    ctx.save();
    ctx.translate(p.cx, p.cy); ctx.rotate(p.rot); ctx.scale(p.scale, p.scale);
    if (e < 0.97) {                                            // soft halo around the tile's jigsaw outline
      ctx.shadowColor = 'rgba(235,199,139,0.20)'; ctx.shadowBlur = 36 * (1 - e) * this.k; ctx.fillStyle = '#0b1019'; ctx.fill(t.stageAll); ctx.shadowBlur = 0;
    }
    ctx.save(); ctx.clip(t.stageAll);
    ctx.drawImage(t.base, box.ox, box.oy, box.w, box.h);
    // slowly drifting mist (static when calm)
    const fa = 0.55 * (1 - e);
    if (fa > 0.01) {
      const pat = ctx.createPattern(this.fog, 'repeat'), dx = this.calm ? 0 : now * 0.012 * (1 + (t.def.index % 3) * 0.3), dy = this.calm ? 0 : Math.sin(now / 5200 + t.def.index) * 14;
      if (pat && pat.setTransform) {
        pat.setTransform(new DOMMatrix().translate(dx + t.def.index * 97, dy).scale(0.9));
        ctx.globalAlpha = fa; ctx.fillStyle = pat; ctx.fillRect(box.ox, box.oy, box.w, box.h); ctx.globalAlpha = 1;
      }
    }
    ctx.drawImage(t.pic, box.ox, box.oy, box.w, box.h);
    ctx.restore();
    // hairline edge in the group's colour (only the tile's outer border); brighter once the whole tile is complete
    const frac = t.real ? t.lit / t.real : 1;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.lineWidth = (t.done ? 3 : 2) / p.scale; ctx.strokeStyle = t.def.color; ctx.globalAlpha = (0.28 + 0.6 * frac) * (1 - 0.6 * e); ctx.stroke(t.stageOuter); ctx.globalAlpha = 1;
    // a thread of light along the seams as the tiles meet
    if (e > 0.72 && e < 0.995) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = `rgba(255,226,168,${0.75 * smoothstep((e - 0.72) / 0.2) * (1 - smoothstep((e - 0.95) / 0.045))})`;
      ctx.lineWidth = 3 / p.scale; ctx.stroke(t.stageOuter);
    }
    ctx.restore();
  }
}
