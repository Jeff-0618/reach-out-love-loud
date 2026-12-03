// Real jigsaw-piece outlines (pure maths, no DOM -> unit-testable).
//
// The painting (a unit rectangle, width = `aspect` x height) is covered by axis-aligned CELLS. Every border BETWEEN two cells
// ("cut") gets one classic tab/blank: the tab of one piece is exactly the blank of its neighbour, so the pieces interlock
// with no gap and no overlap. The outer border of the painting stays straight.
//
// Cell rectangles are given in normalised art coordinates (x, y in 0..1). Outlines are returned in the same coordinates.
import { rng } from './layout.mjs';

const EPS = 1e-7;
const q = (v) => Math.round(v * 1e9) / 1e9;
const near = (a, b) => Math.abs(a - b) < EPS;

/**
 * How many cells per row when a w/h = `tileAspect` tile is cut into `n` brick rows, so the cells come out roughly square.
 * @returns {number[]} cell count of every row, top to bottom (sums to n)
 */
export function brickCounts(n, tileAspect) {
  let best = null;
  for (let rows = 1; rows <= n; rows++) {
    const base = Math.floor(n / rows), extra = n % rows;
    let score = 0;
    for (let r = 0; r < rows; r++) {
      const c = base + (r < extra ? 1 : 0), a = Math.log((tileAspect * rows) / c);   // cell width / height
      score += c * a * a;
    }
    score /= n;
    if (!best || score < best.score - 1e-9) best = { rows, score };
  }
  const base = Math.floor(n / best.rows), extra = n % best.rows;
  return Array.from({ length: best.rows }, (_, r) => base + (r < extra ? 1 : 0));
}

/** Cut a rectangle (art coords) into n roughly square "brick" cells, reading order. */
export function brickCells(rect, n, aspect) {
  const counts = brickCounts(n, (rect.w * aspect) / rect.h);
  const rows = counts.length, out = [];
  counts.forEach((c, r) => {
    for (let i = 0; i < c; i++) {
      out.push({
        x0: q(rect.x + (rect.w * i) / c), x1: q(rect.x + (rect.w * (i + 1)) / c),
        y0: q(rect.y + (rect.h * r) / rows), y1: q(rect.y + (rect.h * (r + 1)) / rows),
      });
    }
  });
  return out;
}

// ------------------------------------------------------------------ knob
/** the three Bezier segments of a classic tab, in a local frame: l = along the cut (0..S), w = across (positive = bulge) */
function knobPoints(S, rand, size, jitter) {
  const t = size, j = (v) => (rand() * 2 - 1) * jitter;
  const a = j(), b = j(), c = j(), d = j(), e = j();
  return [
    [0, 0], [0.2 * S, a * S],
    [(0.5 + b + d) * S, (-t + c) * S], [(0.5 - t + b) * S, (t + c) * S], [(0.5 - 2 * t + b - d) * S, (3 * t + c) * S],
    [(0.5 + 2 * t + b - d) * S, (3 * t + c) * S], [(0.5 + t + b) * S, (t + c) * S], [(0.5 + b + d) * S, (-t + c) * S],
    [0.8 * S, e * S], [S, 0],
  ];
}

/** reverse a path that starts at `start` (list of ['L',p] / ['C',c1,c2,p]) */
function reversePath(start, cmds) {
  const out = [];
  for (let i = cmds.length - 1; i >= 0; i--) {
    const c = cmds[i], s = i === 0 ? start : cmds[i - 1][cmds[i - 1].length - 1];
    out.push(c[0] === 'L' ? ['L', s] : ['C', c[2], c[1], s]);
  }
  return { start: cmds.length ? cmds[cmds.length - 1][cmds[cmds.length - 1].length - 1] : start, cmds: out };
}

/**
 * @param {{id:any,x0:number,y0:number,x1:number,y1:number}[]} cells  art coords, must tile the unit square exactly
 * @param {{aspect:number, seed?:string, size?:number, jitter?:number, minKnob?:number}} opt
 * @returns {Map<any,{id:any, start:number[], edges:{cut:string|null, nb:any, primary:boolean, start:number[], cmds:any[]}[], bbox:{x0:number,y0:number,x1:number,y1:number}}>}
 *          every edge is in art coordinates; walking the edges in order draws the closed outline (clockwise on screen)
 */
export function buildJigsaw(cells, opt) {
  const aspect = opt.aspect, seed = opt.seed || 'jigsaw', size = opt.size ?? 0.1, jitter = opt.jitter ?? 0.035, minKnob = opt.minKnob ?? 0.075;
  // work in "square" units: X = x * aspect, Y = y (the painting is aspect x 1), so tabs are round
  const C = cells.map((c) => ({ id: c.id, x0: q(c.x0 * aspect), x1: q(c.x1 * aspect), y0: c.y0, y1: c.y1 }));
  const W = aspect;

  // ---- 1. every shared border between two cells = one cut
  const cuts = [];
  for (const A of C) {
    if (!near(A.x1, W)) for (const B of C) {
      if (A !== B && near(B.x0, A.x1)) {
        const a = Math.max(A.y0, B.y0), b = Math.min(A.y1, B.y1);
        if (b - a > EPS) cuts.push({ o: 'v', c: A.x1, a, b, A, B });
      }
    }
    if (!near(A.y1, 1)) for (const B of C) {
      if (A !== B && near(B.y0, A.y1)) {
        const a = Math.max(A.x0, B.x0), b = Math.min(A.x1, B.x1);
        if (b - a > EPS) cuts.push({ o: 'h', c: A.y1, a, b, A, B });
      }
    }
  }
  // ---- 2. a tab on each cut (flat if the shared stretch is too short for a decent tab)
  for (const cut of cuts) {
    const L = cut.b - cut.a;
    cut.key = `${cut.o}:${Math.round(cut.c * 1e6)}:${Math.round(cut.a * 1e6)}:${Math.round(cut.b * 1e6)}`;
    const thick = cut.o === 'v' ? Math.min(cut.A.x1 - cut.A.x0, cut.B.x1 - cut.B.x0) : Math.min(cut.A.y1 - cut.A.y0, cut.B.y1 - cut.B.y0);
    const S = Math.min(L, thick * 0.95);
    const P = (l, w) => (cut.o === 'h' ? [cut.a + l, cut.c + w] : [cut.c + w, cut.a + l]);
    const cmds = [];
    if (S < minKnob) {
      cmds.push(['L', P(L, 0)]);
    } else {
      const rand = rng(`${seed}:${cut.key}`);
      const sign = rand() < 0.5 ? -1 : 1;
      const off = (L - S) / 2, k = knobPoints(S, rand, size, jitter).map(([l, w]) => P(off + l, sign * w));
      cmds.push(['L', k[0]], ['C', k[1], k[2], k[3]], ['C', k[4], k[5], k[6]], ['C', k[7], k[8], k[9]], ['L', P(L, 0)]);
    }
    const start = P(0, 0);
    cut.fwd = { start, cmds };
    cut.rev = reversePath(start, cmds);
  }

  // ---- 3. walk every cell clockwise: top (->), right (v), bottom (<-), left (^)
  const out = new Map();
  const toArt = (p) => [p[0] / aspect, p[1]];
  const artCmds = (cmds) => cmds.map((c) => [c[0], ...c.slice(1).map(toArt)]);
  for (const A of C) {
    const edges = [];
    const side = (name) => {
      let list, from, to, forward, line;
      if (name === 'top') { list = cuts.filter((c) => c.o === 'h' && c.B === A); forward = true; from = [A.x0, A.y0]; to = [A.x1, A.y0]; }
      else if (name === 'right') { list = cuts.filter((c) => c.o === 'v' && c.A === A); forward = true; from = [A.x1, A.y0]; to = [A.x1, A.y1]; }
      else if (name === 'bottom') { list = cuts.filter((c) => c.o === 'h' && c.A === A); forward = false; from = [A.x1, A.y1]; to = [A.x0, A.y1]; }
      else { list = cuts.filter((c) => c.o === 'v' && c.B === A); forward = false; from = [A.x0, A.y1]; to = [A.x0, A.y0]; }
      list.sort((m, n) => (forward ? m.a - n.a : n.a - m.a));
      let cursor = from;
      for (const cut of list) {
        const piece = forward ? cut.fwd : cut.rev;
        const gap = Math.hypot(piece.start[0] - cursor[0], piece.start[1] - cursor[1]);
        if (gap > 1e-6) edges.push({ cut: null, nb: null, primary: false, start: toArt(cursor), cmds: artCmds([['L', piece.start]]) });
        edges.push({ cut: cut.key, nb: (cut.A === A ? cut.B : cut.A).id, primary: cut.A === A, start: toArt(piece.start), cmds: artCmds(piece.cmds) });
        cursor = piece.cmds.length ? piece.cmds[piece.cmds.length - 1].slice(-1)[0] : piece.start;
      }
      line = Math.hypot(to[0] - cursor[0], to[1] - cursor[1]);
      if (line > 1e-6 || !list.length) edges.push({ cut: null, nb: null, primary: false, start: toArt(cursor), cmds: artCmds([['L', to]]) });
    };
    side('top'); side('right'); side('bottom'); side('left');
    // bounding box of everything the outline touches (control points included = a safe superset)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (p) => { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); };
    add(toArt([A.x0, A.y0]));
    for (const e of edges) for (const c of e.cmds) for (const p of c.slice(1)) add(p);
    out.set(A.id, { id: A.id, start: toArt([A.x0, A.y0]), edges, bbox: { x0, y0, x1, y1 } });
  }
  return out;
}

// ------------------------------------------------------------------ helpers (also used by the tests)
/** the closed outline as a list of drawing commands, ready for Path2D / SVG */
export function outlineCmds(shape) {
  const cmds = [['M', shape.start]];
  for (const e of shape.edges) cmds.push(...e.cmds);
  cmds.push(['Z']);
  return cmds;
}

/** flatten the outline into a polygon (art coordinates) */
export function flatten(shape, steps = 24) {
  const pts = [shape.start];
  let cur = shape.start;
  for (const e of shape.edges) {
    for (const c of e.cmds) {
      if (c[0] === 'L') { cur = c[1]; pts.push(cur); }
      else {
        const [, p1, p2, p3] = c;
        for (let i = 1; i <= steps; i++) {
          const t = i / steps, u = 1 - t;
          pts.push([u * u * u * cur[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
                    u * u * u * cur[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]);
        }
        cur = p3;
      }
    }
  }
  return pts;
}

export function polygonArea(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s) / 2;
}

export function pointInPolygon(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
