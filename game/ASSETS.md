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

## Libraries (vendored in `assets/js/vendor/`, no CDN)
| Library | Version | Licence | Use |
| --- | --- | --- | --- |
| qrcode-generator (Kazuhiko Arase) | 2.0.4 | MIT | draw QR codes (`qrcode.mjs`) |
| jsQR (Cosmo Wolfe) | 1.4.0 | Apache-2.0 (`LICENSE-jsQR-Apache-2.0.txt`) | decode QR from the camera when `BarcodeDetector` is unavailable (iOS Safari) |

## Sound
Original, procedural (Web Audio API) bells and pads — no samples, no third-party audio (`assets/js/audio.js`).
