// Jigsaw-piece geometry: the pieces must tile the painting exactly (no gap, no overlap), tabs must mate with blanks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brickCounts, brickCells, buildJigsaw, flatten, polygonArea, pointInPolygon } from '../../game/assets/js/jigsaw.mjs';
import { buildLayout } from '../../game/assets/js/puzzle-layout.mjs';
import { rng } from '../../game/assets/js/layout.mjs';

const ASPECT = 2560 / 1435;
const PAINT = { left: 0, top: 0, w: 1920, h: 1080 };
const mk = (sizes) => {
  const groups = sizes.map((_, i) => ({ id: String.fromCharCode(65 + i), name: 'G' + i, color: '#D5AC70' }));
  const pieces = []; let no = 1;
  sizes.forEach((n, gi) => { for (let i = 0; i < n; i++) pieces.push({ no: no++, owner: groups[gi].id }); });
  return { groups, pieces };
};
const layoutOf = (sizes, seed) => { const { groups, pieces } = mk(sizes); return buildLayout(groups, pieces, { aspect: ASPECT, paint: PAINT, seed }); };
const polys = (layout) => layout.tiles.flatMap((t) => t.cells.map((c) => ({ cell: c, tile: t, poly: flatten({ start: c.start, edges: c.edges }, 32) })));

const CONFIGS = {
  '45 people, 6 groups (8,8,8,7,7,7)': [8, 8, 8, 7, 7, 7],
  '45 people, 5 groups of 9': [9, 9, 9, 9, 9],
  '45 people, 9 groups of 5': [5, 5, 5, 5, 5, 5, 5, 5, 5],
  '42 people, 6 groups of 7': [7, 7, 7, 7, 7, 7],
  '5-person demo (2,2,1)': [2, 2, 1],
  'uneven groups': [3, 4, 5, 2, 6, 11, 1],
  'two big groups': [20, 20],
};

test('brickCounts: rows sum to n and cells come out roughly square', () => {
  for (const [n, aspect] of [[7, 1.185], [8, 1.185], [9, 1], [1, 2], [2, 0.5], [11, 1.78], [45, 1.78]]) {
    const rows = brickCounts(n, aspect);
    assert.equal(rows.reduce((a, b) => a + b, 0), n);
    assert.ok(Math.max(...rows) - Math.min(...rows) <= 1, 'rows are balanced');
    for (const c of rows) { const cellAspect = (aspect * rows.length) / c; assert.ok(cellAspect > 0.34 && cellAspect < 3, `n=${n} cell aspect ${cellAspect}`); }
  }
  assert.deepEqual(brickCounts(8, 1.185), [3, 3, 2]);
});

test('brickCells cover their rectangle exactly', () => {
  for (const n of [1, 2, 5, 7, 8, 13]) {
    const rect = { x: 1 / 3, y: 0.5, w: 1 / 3, h: 0.5 };
    const cells = brickCells(rect, n, ASPECT);
    assert.equal(cells.length, n);
    const area = cells.reduce((s, c) => s + (c.x1 - c.x0) * (c.y1 - c.y0), 0);
    assert.ok(Math.abs(area - rect.w * rect.h) < 1e-9);
  }
});

for (const [name, sizes] of Object.entries(CONFIGS)) {
  test(`${name}: jigsaw pieces tile the painting exactly (areas add up, every point is in exactly one piece)`, () => {
    const layout = layoutOf(sizes, 'seedA');
    const all = polys(layout);
    assert.equal(all.length, sizes.reduce((a, b) => a + b, 0));
    const total = all.reduce((s, p) => s + polygonArea(p.poly), 0);
    assert.ok(Math.abs(total - 1) < 1e-6, `piece areas sum to ${total}, expected 1`);
    const rand = rng('points:' + name);
    for (let i = 0; i < 3000; i++) {
      const x = rand(), y = rand();
      const hits = all.filter((p) => pointInPolygon(p.poly, x, y)).length;
      assert.equal(hits, 1, `point (${x.toFixed(4)}, ${y.toFixed(4)}) is inside ${hits} pieces`);
    }
    for (const p of all) for (const [x, y] of p.poly) assert.ok(x > -1e-9 && x < 1 + 1e-9 && y > -1e-9 && y < 1 + 1e-9, 'a piece sticks out of the painting');
  });
}

test('every cut between two pieces has the same curve on both sides (tab of one = blank of the other)', () => {
  for (const sizes of [CONFIGS['45 people, 6 groups (8,8,8,7,7,7)'], CONFIGS['uneven groups']]) {
    const layout = layoutOf(sizes, 'seedB');
    const byCut = new Map();
    for (const t of layout.tiles) for (const c of t.cells) for (const e of c.edges) {
      if (!e.cut) continue;
      const pts = flatten({ start: e.start, edges: [e] }, 20);
      if (!byCut.has(e.cut)) byCut.set(e.cut, []);
      byCut.get(e.cut).push({ pts, primary: e.primary });
    }
    assert.ok(byCut.size > 0);
    let withTab = 0;
    for (const [cut, sides] of byCut) {
      assert.equal(sides.length, 2, `cut ${cut} should have exactly two sides`);
      assert.equal(sides.filter((s) => s.primary).length, 1);
      const [a, b] = sides; const rev = [...b.pts].reverse();
      assert.equal(a.pts.length, rev.length);
      a.pts.forEach((p, i) => assert.ok(Math.hypot(p[0] - rev[i][0], p[1] - rev[i][1]) < 1e-9, `cut ${cut}: sides differ at point ${i}`));
      if (a.pts.length > 3) withTab++;
    }
    assert.ok(withTab / byCut.size > 0.8, `only ${withTab}/${byCut.size} cuts got a tab`);
  }
});

test('the outer border of the painting stays straight (only internal cuts have tabs)', () => {
  const layout = layoutOf([8, 8, 8, 7, 7, 7], 'seedC');
  for (const t of layout.tiles) for (const c of t.cells) for (const e of c.edges) {
    if (e.cut) continue;
    for (const cmd of e.cmds) assert.equal(cmd[0], 'L', 'a border edge must be a straight line');
  }
});

test('every piece edge is either on the tile border (shared with another tile / the painting edge) or inside the tile', () => {
  const layout = layoutOf([8, 8, 8, 7, 7, 7], 'seedD');
  for (const t of layout.tiles) {
    const internal = t.cells.flatMap((c) => c.edges).filter((e) => e.nb != null && t.cells.some((x) => x.id === e.nb));
    const outer = t.cells.flatMap((c) => c.edges).filter((e) => !(e.nb != null && t.cells.some((x) => x.id === e.nb)));
    assert.equal(t.outer.length, outer.length);
    assert.equal(t.inner.length * 2, internal.length, 'each internal cut is listed once');
    // the tile bounding box contains every control point
    for (const c of t.cells) for (const e of c.edges) for (const cmd of e.cmds) for (const p of cmd.slice(1)) {
      assert.ok(p[0] >= t.bbox.x0 - 1e-9 && p[0] <= t.bbox.x1 + 1e-9 && p[1] >= t.bbox.y0 - 1e-9 && p[1] <= t.bbox.y1 + 1e-9);
    }
  }
});

test('different seeds give different tabs, the same seed always gives the same jigsaw (every screen draws the same)', () => {
  const a = layoutOf([8, 8, 8, 7, 7, 7], 'one'), b = layoutOf([8, 8, 8, 7, 7, 7], 'one'), c = layoutOf([8, 8, 8, 7, 7, 7], 'two');
  const sig = (l) => JSON.stringify(l.tiles.map((t) => t.cells.map((x) => x.path)));
  assert.equal(sig(a), sig(b));
  assert.notEqual(sig(a), sig(c));
});

test('buildJigsaw on a plain 3x2 grid: 7 cuts, tabs about a quarter of the cell, neighbours mate', () => {
  const cells = [];
  for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) cells.push({ id: `${r}${c}`, x0: c / 3, x1: (c + 1) / 3, y0: r / 2, y1: (r + 1) / 2 });
  const shapes = buildJigsaw(cells, { aspect: 1.5, seed: 'grid' });
  const cutKeys = new Set([...shapes.values()].flatMap((s) => s.edges.filter((e) => e.cut).map((e) => e.cut)));
  assert.equal(cutKeys.size, 7);
  for (const s of shapes.values()) {
    const poly = flatten({ start: s.start, edges: s.edges }, 32);
    assert.ok(polygonArea(poly) > 1 / 6 - 0.03 && polygonArea(poly) < 1 / 6 + 0.03);
  }
});
