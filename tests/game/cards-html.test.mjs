// The printable card sheet: every seat gets its two permanent codes, and the printed codes really decode to the right links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildCardsHtml } from '../../game/assets/js/cards.mjs';
import { qrSvg, pieceQrUrl, joinUrl } from '../../game/assets/js/qr.js';

const ORIGIN = 'https://reach-out-love-loud.vercel.app';
const hex32 = (seed) => { let s = ''; let x = seed * 2654435761 >>> 0; while (s.length < 32) { x = (x * 1664525 + 1013904223) >>> 0; s += x.toString(16).padStart(8, '0'); } return s.slice(0, 32); };
const seats = Array.from({ length: 45 }, (_, i) => ({ seq: i + 1, join_token: hex32(i + 1), qr_token: hex32(1000 + i), short_code: 'ABCDEFGH'.split('').map((_, k) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[(i * 7 + k * 3) % 32]).join('') }));

// vendored jsQR is a UMD bundle: load it without a bundler
const src = readFileSync(new URL('../../game/assets/js/vendor/jsQR.js', import.meta.url), 'utf8');
const holder = { exports: {} };
new Function('module', 'exports', src).call(holder.exports, holder, holder.exports);
const jsQR = holder.exports.default || holder.exports;

/** rasterise an SVG produced by qrSvg (rects as runs) into RGBA and let a real decoder read it */
function decode(svg) {
  const size = Number(svg.match(/viewBox="0 0 (\d+) \d+"/)[1]);
  const scale = 8, W = size * scale;
  const img = new Uint8ClampedArray(W * W * 4).fill(255);
  for (const m of svg.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    const [x, y, run] = [Number(m[1]), Number(m[2]), Number(m[3])];
    for (let yy = y * scale; yy < (y + 1) * scale; yy++) for (let xx = x * scale; xx < (x + run) * scale; xx++) { const o = (yy * W + xx) * 4; img[o] = img[o + 1] = img[o + 2] = 0; }
  }
  const r = jsQR(img, W, W, { inversionAttempts: 'dontInvert' });
  return r && r.data;
}

test('45 seats -> 5 A4 pages, 90 codes, every token present, same fingerprint in the header', () => {
  const html = buildCardsHtml({ origin: ORIGIN, seats, fingerprint: 'A1B2C3D4' });
  assert.equal((html.match(/class="page"/g) || []).length, 5);
  assert.equal((html.match(/<article class="card">/g) || []).length, 45);
  assert.equal((html.match(/<svg /g) || []).length, 90);
  assert.equal((html.match(/· 指纹 <b>A1B2C3D4<\/b> · 第 \d \/ 5 页/g) || []).length, 5);
  assert.ok(html.includes('座位 <b>01</b>') && html.includes('座位 <b>45</b>'));
  assert.ok(!/[A-F] 组|组别：/.test(html), 'the card must not print a group (groups can change)');
});

test('a seat range prints only those seats (top-up cards after the head-count grows)', () => {
  const html = buildCardsHtml({ origin: ORIGIN, seats: seats.slice(44), fingerprint: 'X' });
  assert.equal((html.match(/<article class="card">/g) || []).length, 1);
  assert.ok(html.includes('座位 <b>45</b>') && !html.includes('座位 <b>44</b>'));
});

test('the printed codes decode to the permanent login / puzzle links', () => {
  for (const s of [seats[0], seats[7], seats[23], seats[44]]) {
    assert.equal(decode(qrSvg(joinUrl(ORIGIN, s.join_token), { dark: '#000000', light: '#FFFFFF', level: 'M' })), `${ORIGIN}/game#j=${s.join_token}`);
    assert.equal(decode(qrSvg(pieceQrUrl(ORIGIN, s.qr_token), { dark: '#000000', light: '#FFFFFF', level: 'M' })), `${ORIGIN}/game#p=${s.qr_token}`);
  }
});

test('the sheet generator is deterministic: the same seat keys always give the same codes', () => {
  assert.equal(buildCardsHtml({ origin: ORIGIN, seats, fingerprint: 'F' }), buildCardsHtml({ origin: ORIGIN, seats: [...seats].reverse(), fingerprint: 'F' }));
});
