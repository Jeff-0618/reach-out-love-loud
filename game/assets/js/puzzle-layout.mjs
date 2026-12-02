// Jigsaw layout (pure maths, no DOM -> unit-testable).
//
// The painting is cut into ONE TILE PER GROUP (6 groups of 7 -> 6 tiles; the 5-person demo -> 3 tiles). Inside a tile every
// person of that group owns one CELL (A1, A2 ... A7): lighting a person's piece lights that cell. Before the finale the tiles are
// shown SEPARATED (small, with big gaps, slightly rotated); when every cell is lit they slide together into the full painting.
//
// Coordinates:  "art"   = normalised 0..1 over the painting image
//               "stage" = pixels on the 1920x1080 big-screen stage
import { layoutSeeds, rng } from './layout.mjs';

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
  const gap = opt.gap ?? 0.26;
  const G = groups.length;
  const R = chooseRows(G, aspect);
  const base = Math.floor(G / R), extra = G % R;
  const rowCounts = Array.from({ length: R }, (_, r) => base + (r < extra ? 1 : 0));
  const maxCols = Math.max(...rowCounts);
  const slotW = play.w / maxCols, slotH = play.h / R;
  const rand = rng((opt.seed || 'tiles') + ':' + G);

  const tiles = [];
  let gi = 0;
  for (let r = 0; r < R; r++) {
    const k = rowCounts[r];
    for (let c = 0; c < k; c++, gi++) {
      const g = groups[gi];
      const art = { x: c / k, y: r / R, w: 1 / k, h: 1 / R };
      const tileAspect = (art.w * aspect) / art.h;
      const mine = pieces.filter((p) => p.owner === g.id).sort((a, b) => a.no - b.no);
      const seeds = layoutSeeds(Math.max(1, mine.length), 'tile-' + g.id, tileAspect);
      const cells = mine.map((p, i) => ({
        no: p.no, label: `${g.id}${i + 1}`, lx: seeds[i].x, ly: seeds[i].y,
        gx: art.x + seeds[i].x * art.w, gy: art.y + seeds[i].y * art.h,
      }));
      // assembled pose: the tile's rectangle inside the painting
      const final = { cx: paint.left + (art.x + art.w / 2) * paint.w, cy: paint.top + (art.y + art.h / 2) * paint.h, w: art.w * paint.w, h: art.h * paint.h };
      // separated pose: slot in the play area (rows with fewer tiles are centred), shrunk to leave big gaps, slightly rotated
      const slotX = play.x + ((maxCols - k) / 2 + c) * slotW, slotY = play.y + r * slotH;
      const scale = Math.min((slotW * (1 - gap)) / final.w, (slotH * (1 - gap)) / final.h);
      const scatter = {
        cx: slotX + slotW / 2 + (rand() - 0.5) * 22, cy: slotY + slotH / 2 + (rand() - 0.5) * 18,
        scale, rot: (rand() - 0.5) * 0.09,
      };
      tiles.push({ index: gi, id: g.id, name: g.name || g.id, color: g.color || '#D5AC70', art, aspect: tileAspect, cells, final, scatter });
    }
  }
  const cellByNo = new Map();
  tiles.forEach((t) => t.cells.forEach((cell) => cellByNo.set(cell.no, { tile: t, cell })));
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
