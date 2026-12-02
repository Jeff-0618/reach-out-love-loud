# Assets & licences — `/game`

## Painting
* **Artist**: Charles-André van Loo (Carle van Loo, 1705–1765), French
* **Work**: *L'Adoration des anges* (Adoration of the Angels), **1751**
* **Collection**: Musée des Beaux-Arts de Brest (per the Wikimedia Commons file page)
* **File used**: `assets/img/van-loo-1751-adoration-of-the-angels.jpg` — 972 × 1529 px (portrait), 539,734 bytes
* **Source**: Wikimedia Commons — `File:Van LOO Carle 1751 L'adoration des anges.jpg`
  https://commons.wikimedia.org/wiki/File:Van_LOO_Carle_1751_L'adoration_des_anges.jpg
* **Licence stated on Commons**: *Public domain* (artist died 1765; faithful 2-D reproduction). Retrieved 2026-12-02.
* **Treatment**: the image is **never stretched**. It is drawn at its true aspect ratio (972:1529) in the middle of the 16:9 stage.
  The sides (night sky, stars, mist, fir trees, distant lights) are a **procedurally generated extension** (`assets/js/sky.js`)
  and are **not** part of the original painting — the credit line on the screen says so.
* **Resolution note**: at 1080p the painting is shown ≈ 0.61× (down-scaled, crisp). On a 4K screen it is up-scaled ≈ 1.2×.
  A larger photograph exists on Commons (`Amiens, musée de Picardie, Nativité ou Adoration des anges (1750-1751) par Carle van Loo 01.jpg`,
  2158 × 2864, CC BY-SA 4.0 by "Bycro"); it appears to be a different painting/version in Amiens — **not verified to be the same composition**, so it is not used.

## Active painting: "nativity" (supplied by the organiser, 2026-12-02)
* **File**: `assets/img/nativity-night-original-1920.jpg` (as supplied, 1920 × 1076, 409,774 bytes) and
  `assets/img/nativity-night-2560.jpg` (what the screen loads: Lanczos up-scale to 2560 × 1435, gentle two-pass detail recovery,
  very fine luminance grain so brush strokes stay crisp when projected large; checked side-by-side against plain bicubic).
* **Source / artist / licence: NOT confirmed.** The picture looks like a modern oil-style (possibly AI-generated) illustration;
  no reverse-image search was possible and web searches found no matching original or higher-resolution copy.
  Before a public event, confirm where it came from and that its terms allow public display, then put the credit in
  `assets/js/artwork.js` (`credit`). While `credit` is empty no credit line is shown on the screen.
* **Resolution**: native 1920 wide = exactly 1:1 on a 1080p screen. On 4K it is shown ~1.5-2x; a larger original (from wherever it was
  obtained) would look better there.
* Switch painting any time: `config.js` -> `artwork: 'nativity' | 'vanloo'`, or add `?art=vanloo` to the screen URL.
  After switching, click "拼图位置对齐当前画作" in the admin (Setup tab) so the glowing spots match the picture.
* The earlier painting below (Van Loo, public domain) is still included and selectable.

## Previous painting: Van Loo 1751

## Libraries (vendored in `assets/js/vendor/`, no CDN)
| Library | Version | Licence | Use |
| --- | --- | --- | --- |
| qrcode-generator (Kazuhiko Arase) | 2.0.4 | MIT | draw QR codes (`qrcode.mjs`) |
| jsQR (Cosmo Wolfe) | 1.4.0 | Apache-2.0 (`LICENSE-jsQR-Apache-2.0.txt`) | decode QR from the camera when `BarcodeDetector` is unavailable (iOS Safari) |

## Sound
Original, procedural (Web Audio API) bells and pads — no samples, no third-party audio (`assets/js/audio.js`).
