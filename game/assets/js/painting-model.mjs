// Pure maths for the "light spreads through the painting" reveal (no DOM -> unit-testable in Node).
//
// Every puzzle piece owns a SOFT region around its seed point: a partition of unity
//   w_k(x) = exp(-d_k(x)^2 / 2s^2) / sum_j exp(-d_j(x)^2 / 2s^2)      (so sum_k w_k(x) == 1)
// A piece being "lit" at animation progress p reveals a disc that expands from its seed:
//   lit_k(x,p) = smoothstep( (p*(Rmax_k + f) - d_k(x)) / f )
// revealed(x) = sum_k w_k(x) * lit_k(x, p_k).  When every p_k == 1 the result is exactly 1 everywhere,
// so the finished painting is shown completely, and a single lit piece is a soft, feathered glow
// with no hard puzzle-grid edges. The mask is computed on a small grid and up-scaled with
// bilinear filtering, which adds a second layer of softness.

export const smoothstep = (t) => { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };
export const easeOutCubic = (t) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
export const easeInOutSine = (t) => -(Math.cos(Math.PI * Math.min(1, Math.max(0, t))) - 1) / 2;

/**
 * @param {{x:number,y:number}[]} seeds  normalised (0..1) seed positions, index = piece index
 * @param {{gw?:number, aspect?:number, sigmaScale?:number, feather?:number}} [opt]
 */
export function buildModel(seeds, opt = {}) {
  const aspect = opt.aspect ?? 972 / 1529;          // painting width / height
  const gw = opt.gw ?? 112;
  const gh = Math.round(gw / aspect);
  const n = seeds.length;
  // 0.30: a piece's own area comes back (almost) fully, while neighbouring areas still blend over ~±sigma
  const sigma = (opt.sigmaScale ?? 0.30) * Math.sqrt(aspect / Math.max(1, n));
  const feather = opt.feather ?? 0.12;               // in image-height units
  const px = gw * gh;
  const W = new Float32Array(n * px);
  const D = new Float32Array(n * px);
  const d2 = new Float32Array(n);
  const inv2s2 = 1 / (2 * sigma * sigma);
  for (let j = 0; j < gh; j++) {
    const y = (j + 0.5) / gh;
    for (let i = 0; i < gw; i++) {
      const x = (i + 0.5) / gw;
      const idx = j * gw + i;
      let dmin2 = Infinity;
      for (let k = 0; k < n; k++) {
        const dx = (x - seeds[k].x) * aspect, dy = y - seeds[k].y;   // isotropic distance (height units)
        d2[k] = dx * dx + dy * dy;
        if (d2[k] < dmin2) dmin2 = d2[k];
      }
      let sum = 0;
      for (let k = 0; k < n; k++) {
        const w = Math.exp(-(d2[k] - dmin2) * inv2s2);
        W[k * px + idx] = w; sum += w;
        D[k * px + idx] = Math.sqrt(d2[k]);
      }
      for (let k = 0; k < n; k++) W[k * px + idx] /= sum;
    }
  }
  const rMax = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let m = 0;
    for (let i = 0; i < px; i++) if (W[k * px + i] > 0.002 && D[k * px + i] > m) m = D[k * px + i];
    rMax[k] = m;
  }
  return { gw, gh, n, px, W, D, rMax, feather, sigma, aspect, seeds };
}

/** Fill `out` (Float32Array gw*gh) with the revealed amount 0..1 for the given per-piece progress 0..1. */
export function buildMask(model, progress, out) {
  const { n, px, W, D, rMax, feather } = model;
  out.fill(0);
  for (let k = 0; k < n; k++) {
    const p = progress[k];
    if (!(p > 0)) continue;
    const base = k * px;
    if (p >= 1) {
      for (let i = 0; i < px; i++) out[i] += W[base + i];
    } else {
      const R = p * (rMax[k] + feather);
      for (let i = 0; i < px; i++) {
        const w = W[base + i];
        if (w < 0.0005) continue;
        out[i] += w * smoothstep((R - D[base + i]) / feather);
      }
    }
  }
  for (let i = 0; i < px; i++) if (out[i] > 1) out[i] = 1;
  return out;
}

/** Mean of a mask - handy for tests / progress readouts. */
export const maskMean = (m) => { let s = 0; for (let i = 0; i < m.length; i++) s += m[i]; return s / m.length; };
