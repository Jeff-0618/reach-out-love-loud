// Artwork registry. The big screen, the admin "painting map" and the seed layout all read the active artwork,
// so swapping the painting is one setting (config.js -> artwork) or a URL override (?art=vanloo).
//
//   layout 'portrait' : tall painting shown at its true ratio in the middle of the 16:9 stage, night sky on both sides
//   layout 'full'     : 16:9 painting fills the whole stage (text sits on soft dark scrims)
//   demoSeeds         : where the 5 Demo pieces glow on this painting (normalised 0..1, index = piece_no - 1)
import { CONFIG } from './config.js';

export const ARTWORKS = {
  nativity: {
    id: 'nativity',
    layout: 'full',
    src: '/game/assets/img/nativity-night-2560.jpg',        // 1920x1076 original, upscaled 2560 + detail recovery (see ASSETS.md)
    width: 2560, height: 1435,
    // Source / licence of this image is NOT confirmed - set the credit text once it is (empty = no credit line shown).
    credit: '',
    dim: 0.42,                // this picture is already dark: lift the unlit state so the figures stay recognisable (misty, not black)
    demoSeeds: [
      { x: 0.51, y: 0.12 },   // star + night sky
      { x: 0.22, y: 0.52 },   // Joseph and the animals on the left
      { x: 0.46, y: 0.70 },   // the child in the manger
      { x: 0.64, y: 0.44 },   // Mary
      { x: 0.86, y: 0.50 },   // donkey on the right
    ],
  },
  vanloo: {
    id: 'vanloo',
    layout: 'portrait',
    src: '/game/assets/img/van-loo-1751-adoration-of-the-angels.jpg',
    width: 972, height: 1529,
    credit: 'Charles-André van Loo · <i>L’Adoration des anges</i> · 1751 · Musée des Beaux-Arts de Brest · 公有领域，via Wikimedia Commons　·　两侧夜色为程序生成的延展背景，不属于原画',
    demoSeeds: [
      { x: 0.52, y: 0.12 }, { x: 0.26, y: 0.50 }, { x: 0.72, y: 0.40 }, { x: 0.46, y: 0.68 }, { x: 0.78, y: 0.84 },
    ],
  },
};

export function currentArtwork() {
  let q = null;
  try { q = new URLSearchParams(location.search).get('art'); } catch { /* not in a browser */ }
  return ARTWORKS[q] || ARTWORKS[CONFIG.artwork] || ARTWORKS.vanloo;
}
export const artAspect = (a) => a.width / a.height;
