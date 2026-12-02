import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLayout, chooseRows, poseAt, toStage } from '../../game/assets/js/puzzle-layout.mjs';

const mk = (sizes) => {
  const groups = sizes.map((_, i) => ({ id: String.fromCharCode(65 + i), name: 'G' + i, color: '#D5AC70' }));
  const pieces = []; let no = 1;
  sizes.forEach((n, gi) => { for (let i = 0; i < n; i++) pieces.push({ no: no++, owner: groups[gi].id }); });
  return { groups, pieces };
};
const PAINT = { left: -3, top: 0, w: 1926, h: 1080 };
const lay = (sizes) => { const { groups, pieces } = mk(sizes); return { ...mk(sizes), layout: buildLayout(groups, pieces, { aspect: 2560 / 1435, paint: PAINT }) }; };

test('6 groups of 7 (42 people): 6 tiles in a 3x2 jigsaw, 7 cells each', () => {
  const { layout } = lay([7, 7, 7, 7, 7, 7]);
  assert.equal(layout.tiles.length, 6);
  assert.deepEqual(layout.rowCounts, [3, 3]);
  assert.ok(layout.tiles.every((t) => t.cells.length === 7));
  assert.deepEqual(layout.tiles[0].cells.map((c) => c.label), ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7']);
});

test('tiles cut the painting exactly: areas add to 1, no overlap, no gaps', () => {
  for (const sizes of [[7, 7, 7, 7, 7, 7], [2, 2, 1], [5, 5, 5, 5, 5, 5, 5, 5, 5], [7, 7, 7, 7], [3, 4, 5, 2, 6], [3, 3]]) {
    const { layout } = lay(sizes);
    const area = layout.tiles.reduce((s, t) => s + t.art.w * t.art.h, 0);
    assert.ok(Math.abs(area - 1) < 1e-9, `${sizes} area=${area}`);
    for (const a of layout.tiles) for (const b of layout.tiles) {
      if (a === b) continue;
      const ox = Math.min(a.art.x + a.art.w, b.art.x + b.art.w) - Math.max(a.art.x, b.art.x);
      const oy = Math.min(a.art.y + a.art.h, b.art.y + b.art.h) - Math.max(a.art.y, b.art.y);
      assert.ok(!(ox > 1e-9 && oy > 1e-9), `tiles overlap for ${sizes}`);
    }
  }
});

test('every piece is in exactly one tile, with a unique label, inside the tile', () => {
  for (const sizes of [[7, 7, 7, 7, 7, 7], [2, 2, 1], [3, 4, 5, 2, 6]]) {
    const { layout, pieces } = lay(sizes);
    assert.equal(layout.cellByNo.size, pieces.length);
    const labels = layout.tiles.flatMap((t) => t.cells.map((c) => c.label));
    assert.equal(new Set(labels).size, labels.length);
    for (const t of layout.tiles) for (const c of t.cells) {
      assert.ok(c.lx >= 0 && c.lx <= 1 && c.ly >= 0 && c.ly <= 1);
      assert.ok(c.gx >= t.art.x - 1e-9 && c.gx <= t.art.x + t.art.w + 1e-9 && c.gy >= t.art.y - 1e-9 && c.gy <= t.art.y + t.art.h + 1e-9);
    }
  }
});

test('the 5-person demo (2+2+1) makes 3 tiles; tile sizes are sensible', () => {
  const { layout } = lay([2, 2, 1]);
  assert.equal(layout.tiles.length, 3);
  assert.deepEqual(layout.tiles.map((t) => t.cells.length), [2, 2, 1]);
  assert.ok(layout.tiles.every((t) => t.aspect > 0.4 && t.aspect < 3));
});

test('separated pose leaves clear gaps; assembled pose reproduces the painting', () => {
  const { layout } = lay([7, 7, 7, 7, 7, 7]);
  const stageRects = layout.tiles.map((t) => { const p = poseAt(t, 0); return { l: p.cx - p.w * p.scale / 2, r: p.cx + p.w * p.scale / 2, t: p.cy - p.h * p.scale / 2, b: p.cy + p.h * p.scale / 2 }; });
  for (const a of stageRects) {
    assert.ok(a.l >= 0 && a.r <= 1920 && a.t >= 150 && a.b <= 1080, 'tile stays on the stage, clear of the title');
    for (const b of stageRects) { if (a === b) continue; assert.ok(a.r <= b.l + 60 || b.r <= a.l + 60 || a.b <= b.t + 30 || b.b <= a.t + 30, 'separated tiles are not touching'); }
  }
  // assembled: tile rectangles butt together exactly and cover the painting
  const fin = layout.tiles.map((t) => { const p = poseAt(t, 1); return { l: p.cx - p.w / 2, r: p.cx + p.w / 2, t: p.cy - p.h / 2, b: p.cy + p.h / 2, rot: p.rot, sc: p.scale }; });
  assert.ok(fin.every((f) => f.rot === 0 && f.sc === 1));
  assert.ok(Math.abs(Math.min(...fin.map((f) => f.l)) - PAINT.left) < 1e-6 && Math.abs(Math.max(...fin.map((f) => f.r)) - (PAINT.left + PAINT.w)) < 1e-6);
  assert.ok(Math.abs(Math.min(...fin.map((f) => f.t)) - PAINT.top) < 1e-6 && Math.abs(Math.max(...fin.map((f) => f.b)) - (PAINT.top + PAINT.h)) < 1e-6);
});

test('layout is deterministic and the same on every screen', () => {
  const a = lay([7, 7, 7, 7, 7, 7]).layout, b = lay([7, 7, 7, 7, 7, 7]).layout;
  assert.deepEqual(a.tiles.map((t) => [t.scatter, t.cells]), b.tiles.map((t) => [t.scatter, t.cells]));
});

test('cell position follows the tile as it moves (toStage)', () => {
  const { layout } = lay([7, 7, 7, 7, 7, 7]);
  const t = layout.tiles[2], c = t.cells[0];
  const end = toStage(t, 1, c.lx, c.ly);
  assert.ok(Math.abs(end.x - (PAINT.left + c.gx * PAINT.w)) < 1e-6 && Math.abs(end.y - (PAINT.top + c.gy * PAINT.h)) < 1e-6);
  const start = toStage(t, 0, c.lx, c.ly);
  assert.ok(start.x >= 0 && start.x <= 1920 && start.y >= 0 && start.y <= 1080);
});

test('chooseRows: 6 -> 2 rows, 9 -> 3 rows, 3 -> 1 row', () => {
  assert.equal(chooseRows(6, 16 / 9), 2);
  assert.equal(chooseRows(9, 16 / 9), 3);
  assert.equal(chooseRows(3, 16 / 9), 1);
});
