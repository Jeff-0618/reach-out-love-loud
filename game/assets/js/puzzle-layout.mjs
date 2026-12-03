// Jigsaw layout (pure maths, no DOM -> unit-testable).
//
// The painting is cut into ONE TILE PER GROUP (45 people / 6 groups -> 6 tiles of 7-8 pieces; the 5-person demo -> 3 tiles).
// Inside a tile every person of that group owns one real JIGSAW PIECE (A1, A2 ...): lighting a person's piece lights that piece, with
// its tabs and blanks. The tiles' outer edges have tabs too, so when every piece is lit the tiles slide together and interlock into
// the complete painting. Before the finale the tiles are shown SEPARATED (small, big gaps, slightly rotated).
//
// Coordinates:  "art"   = normalised 0..1 over the painting image
//               "stage" = pixels on the 1920x1080 big-screen stage
import { rng } from './layout.mjs';
import { brickCells, buildJigsaw, outlineCmds } from './jigsaw.mjs';

/** how many rows of tiles give the most natural (roughly 5:4) tiles */
export function chooseRows(groupCount, aspect, target = 1.25) {
  let best = 1, bestScore = Infinity;
  for (let R = 1; R <= groupCount; R++) {
    const base = Math.floor(groupCount / R), extra = groupCount % R;
    let worst = 0;                                              // judge the WORST tile of any row, so a lone wide tile is avoided
    for (let r = 0; r < R; r++) {
      const k = base + (r < extra ? 1 : 0);
      if (k < 1) { worst = Infinity; break; }
      worst = Math.max(worst, Math.abs(Math.log(((aspect / k) / (1 / R)) / target)));
    }
    if (worst < bestScore) { bestScore = worst; best = R; }
  }
  return best;
}

/**
 * @param {{id:string,name?:string,color?:string}[]} groups   display order
 * @param {{no:number, owner:string}[]} pieces                owner = the group that NEEDS the piece
 * @param {{aspect:number, paint:{left:number,top:number,w:number,h:number}, play?:{x:number,y:number,w:number,h:number}, gap?:number, seed?:string}} opt
 */
export function buildLayout(groups, pieces, opt) {
  const aspect = opt.aspect;
  const paint = opt.paint;
  const play = opt.play || { x: 120, y: 215, w: 1680, h: 780 };
  const gap = opt.gap ?? 0.2;
  const G = groups.length;
  const R = chooseRows(G, aspect);
  const base = Math.floor(G / R), extra = G % R;
  const rowCounts = Array.from({ length: R }, (_, r) => base + (r < extra ? 1 : 0));
  const maxCols = Math.max(...rowCounts);
  const slotW = play.w / maxCols, slotH = play.h / R;
  const rand = rng((opt.seed || 'tiles') + ':' + G);

  // ---- 1. tile rectangles and the brick cells inside them
  const tiles = [];
  const rawCells = [];                                          // every cell of every tile, for one global jigsaw
  let gi = 0;
  for (let r = 0; r < R; r++) {
    const k = rowCounts[r];
    for (let c = 0; c < k; c++, gi++) {
      const g = groups[gi];
      const art = { x: c / k, y: r / R, w: 1 / k, h: 1 / R };
      const mine = pieces.filter((p) => p.owner === g.id).sort((a, b) => a.no - b.no);
      const rects = brickCells(art, Math.max(1, mine.length), aspect);
      const cells = rects.map((rc, i) => {
        const id = `${g.id}${i + 1}`;
        rawCells.push({ id, ...rc });
        return {
          no: mine[i] ? mine[i].no : null, id, label: id, rect: rc,
          lx: ((rc.x0 + rc.x1) / 2 - art.x) / art.w, ly: ((rc.y0 + rc.y1) / 2 - art.y) / art.h,
          gx: (rc.x0 + rc.x1) / 2, gy: (rc.y0 + rc.y1) / 2,
        };
      });
      tiles.push({ index: gi, row: r, col: c, id: g.id, name: g.name || g.id, color: g.color || '#D5AC70', art, aspect: (art.w * aspect) / art.h, cells });
    }
  }

  // ---- 2. ONE jigsaw over the whole painting: neighbouring pieces (also across tiles) share tab/blank exactly
  const shapes = buildJigsaw(rawCells, { aspect, seed: (opt.seed || 'tiles') + ':jig' });
  const tileOf = new Map();
  tiles.forEach((t) => t.cells.forEach((c) => tileOf.set(c.id, t.index)));
  for (const t of tiles) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    t.outer = []; t.inner = [];
    for (const c of t.cells) {
      const s = shapes.get(c.id);
      c.start = s.start; c.edges = s.edges; c.bbox = s.bbox; c.path = outlineCmds(s);
      x0 = Math.min(x0, s.bbox.x0); y0 = Math.min(y0, s.bbox.y0); x1 = Math.max(x1, s.bbox.x1); y1 = Math.max(y1, s.bbox.y1);
      for (const e of s.edges) {
        if (e.nb == null || tileOf.get(e.nb) !== t.index) t.outer.push(e);        // border of the whole painting, or shared with another tile
        else if (e.primary) t.inner.push(e);                                      // each internal cut once
      }
    }
    t.bbox = { x0: Math.max(0, x0), y0: Math.max(0, y0), x1: Math.min(1, x1), y1: Math.min(1, y1) };   // tabs reach into neighbours, never outside the painting
    // assembled pose: the tile's rectangle inside the painting
    const a = t.art;
    t.final = { cx: paint.left + (a.x + a.w / 2) * paint.w, cy: paint.top + (a.y + a.h / 2) * paint.h, w: a.w * paint.w, h: a.h * paint.h };
    // the canvas that holds the tile (tabs included), as an offset from the tile centre at the assembled scale
    t.box = { ox: (t.bbox.x0 - (a.x + a.w / 2)) * paint.w, oy: (t.bbox.y0 - (a.y + a.h / 2)) * paint.h, w: (t.bbox.x1 - t.bbox.x0) * paint.w, h: (t.bbox.y1 - t.bbox.y0) * paint.h };
    // separated pose: slot in the play area (rows with fewer tiles are centred), shrunk to leave big gaps, slightly rotated
    const slotX = play.x + ((maxCols - rowCounts[t.row]) / 2 + t.col) * slotW, slotY = play.y + t.row * slotH;
    const hx = Math.max(a.x + a.w / 2 - t.bbox.x0, t.bbox.x1 - (a.x + a.w / 2)) * paint.w * 2, hy = Math.max(a.y + a.h / 2 - t.bbox.y0, t.bbox.y1 - (a.y + a.h / 2)) * paint.h * 2;
    const scale = Math.min((slotW * (1 - gap)) / hx, (slotH * (1 - gap)) / hy);
    t.scatter = { cx: slotX + slotW / 2 + (rand() - 0.5) * 22, cy: slotY + slotH / 2 + (rand() - 0.5) * 18, scale, rot: (rand() - 0.5) * 0.09 };
  }
  const cellByNo = new Map();
  tiles.forEach((t) => t.cells.forEach((cell) => { if (cell.no != null) cellByNo.set(cell.no, { tile: t, cell }); }));
  return { aspect, paint, rows: R, rowCounts, tiles, cellByNo };
}

/** a tile pose between separated (e=0) and assembled (e=1) */
export function poseAt(tile, e) {
  const s = tile.scatter, f = tile.final;
  const sc = s.scale + (1 - s.scale) * e;
  return { cx: s.cx + (f.cx - s.cx) * e, cy: s.cy + (f.cy - s.cy) * e, scale: sc, rot: s.rot * (1 - e), w: f.w, h: f.h };
}

/** tile-local normalised point -> stage pixels for a pose */
export function toStage(tile, e, lx, ly) {
  const p = poseAt(tile, e);
  const x = (lx - 0.5) * p.w * p.scale, y = (ly - 0.5) * p.h * p.scale;
  const cos = Math.cos(p.rot), sin = Math.sin(p.rot);
  return { x: p.cx + x * cos - y * sin, y: p.cy + x * sin + y * cos };
}
