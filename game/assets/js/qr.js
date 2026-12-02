// QR rendering via the vendored, mature "qrcode-generator" (MIT, Kazuhiko Arase) -> crisp inline SVG.
import qrcode from './vendor/qrcode.mjs';

export function qrSvg(text, { margin = 2, dark = '#1D2133', light = '#FFF0D6', label = 'QR code', level = 'M' } = {}) {
  const q = qrcode(0, level);
  q.addData(String(text), 'Byte');
  q.make();
  const n = q.getModuleCount();
  const size = n + margin * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (q.isDark(r, c)) {
        let run = 1;
        while (c + run < n && q.isDark(r, c + run)) run++;
        d += `M${c + margin} ${r + margin}h${run}v1h-${run}z`;
        c += run;
      } else c++;
    }
  }
  const esc = label.replace(/[<>&"]/g, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="${esc}">` +
    `<rect width="${size}" height="${size}" fill="${light}"/><path d="${d}" fill="${dark}"/></svg>`;
}

/** What is encoded in a piece QR: a link that also works with a phone's native camera. */
export const pieceQrUrl = (origin, token) => `${origin}/game#p=${token}`;
/** Personal join link (token in the URL fragment => never sent to servers or logs). */
export const joinUrl = (origin, token) => `${origin}/game#j=${token}`;

/** Extract the bare token / short code from whatever a scanner or a person produced. */
export function extractCode(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/[#?&]p=([A-Za-z0-9]+)/);
  return (m ? m[1] : s).slice(0, 400);
}
export const prettyShort = (c) => (c && c.length === 8 ? c.slice(0, 4) + '-' + c.slice(4) : c || '');
