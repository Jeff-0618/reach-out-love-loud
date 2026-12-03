// Deterministic seed layout for N puzzle pieces on the painting (unit square, x/y in 0..1).
// Used by the admin UI (formal mode) and by the tests. The 5-person demo uses hand-placed seeds in SQL.
// Only used to give every piece a starting position record in the database (the big screen draws real jigsaw pieces, see jigsaw.mjs).

/** mulberry32 PRNG */
export function rng(seedStr) {
  let h = 1779033703 ^ String(seedStr).length;
  for (let i = 0; i < String(seedStr).length; i++) {
    h = Math.imul(h ^ String(seedStr).charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Jittered grid: rows x cols >= n cells matching the painting's portrait aspect (w/h = aspect);
 * n cells are chosen evenly, each seed jittered inside its cell.
 */
export function layoutSeeds(n, seed = 'layout', aspect = 972 / 1529) {
  const rand = rng(seed);
  const rows = Math.max(1, Math.ceil(Math.sqrt(n / aspect)));
  const cols = Math.max(1, Math.ceil(n / rows));
  const cells = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cells.push([r, c]);
  // choose n cells spread evenly
  const chosen = [];
  for (let i = 0; i < n; i++) chosen.push(cells[Math.floor(((i + 0.5) * cells.length) / n)]);
  return chosen.map(([r, c]) => {
    const jx = (rand() - 0.5) * 0.5, jy = (rand() - 0.5) * 0.5;
    const x = Math.min(0.97, Math.max(0.03, (c + 0.5 + jx) / cols));
    const y = Math.min(0.97, Math.max(0.03, (r + 0.5 + jy) / rows));
    return { x: +x.toFixed(4), y: +y.toFixed(4) };
  });
}
