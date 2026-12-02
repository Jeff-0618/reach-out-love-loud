import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, buildMask, maskMean } from '../../game/assets/js/painting-model.mjs';
import { layoutSeeds } from '../../game/assets/js/layout.mjs';
import { extractCode, prettyShort } from '../../game/assets/js/qr.js';

const demoSeeds = [{ x: .52, y: .12 }, { x: .26, y: .50 }, { x: .72, y: .40 }, { x: .46, y: .68 }, { x: .78, y: .84 }];

test('partition of unity: weights sum to 1 at every pixel', () => {
  for (const seeds of [demoSeeds, layoutSeeds(28, 'a'), layoutSeeds(45, 'b')]) {
    const m = buildModel(seeds, { gw: 60 });
    for (let i = 0; i < m.px; i++) {
      let s = 0; for (let k = 0; k < m.n; k++) s += m.W[k * m.px + i];
      assert.ok(Math.abs(s - 1) < 1e-4, 'sum=' + s);
    }
  }
});

test('all pieces fully lit -> the whole painting is revealed (mask == 1 everywhere)', () => {
  for (const seeds of [demoSeeds, layoutSeeds(28, 'a'), layoutSeeds(45, 'b')]) {
    const m = buildModel(seeds, { gw: 60 }); const out = new Float32Array(m.px);
    buildMask(m, new Array(m.n).fill(1), out);
    assert.ok(Math.min(...out) > 0.999);
  }
});

test('nothing lit -> nothing revealed; lit area only grows with progress', () => {
  const m = buildModel(demoSeeds, { gw: 60 }); const out = new Float32Array(m.px);
  buildMask(m, [0, 0, 0, 0, 0], out); assert.equal(maskMean(out), 0);
  let prev = 0;
  for (const p of [0.1, 0.3, 0.5, 0.8, 1]) {
    buildMask(m, [0, 0, 0, p, 0], out); const mean = maskMean(out);
    assert.ok(mean >= prev - 1e-9, `non-monotonic at p=${p}`); prev = mean;
  }
  assert.ok(prev > 0.05 && prev < 0.5, 'one of five pieces should light a modest soft region, got ' + prev);
});

test('a single lit piece is brightest near its own seed (soft region, not a rectangle)', () => {
  const m = buildModel(demoSeeds, { gw: 80 }); const out = new Float32Array(m.px);
  buildMask(m, [0, 0, 0, 1, 0], out);
  const at = (x, y) => out[Math.min(m.gh - 1, Math.floor(y * m.gh)) * m.gw + Math.min(m.gw - 1, Math.floor(x * m.gw))];
  assert.ok(at(.46, .68) > .8);
  assert.ok(at(.52, .12) < .1);
  // soft: there exist intermediate values (no hard 0/1 edge)
  assert.ok([...out].some((v) => v > .2 && v < .8));
});

test('layoutSeeds: n distinct in-range seeds, deterministic', () => {
  for (const n of [5, 28, 45, 100]) {
    const a = layoutSeeds(n, 's'), b = layoutSeeds(n, 's');
    assert.equal(a.length, n); assert.deepEqual(a, b);
    assert.equal(new Set(a.map((p) => p.x + ',' + p.y)).size, n);
    assert.ok(a.every((p) => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1));
  }
});

test('QR payload parsing accepts URL, raw token and manual short codes', () => {
  const tok = 'a'.repeat(64);
  assert.equal(extractCode(`https://x.vercel.app/game#p=${tok}`), tok);
  assert.equal(extractCode(tok), tok);
  assert.equal(extractCode('  ABCD-EFGH '), 'ABCD-EFGH');
  assert.equal(prettyShort('ABCDEFGH'), 'ABCD-EFGH');
});
