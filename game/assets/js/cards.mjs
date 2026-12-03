// Printable QR cards (pure HTML string, so the admin page and a plain Node script produce the exact same sheet).
// One card per SEAT, two codes on it:
//   ① login code  - the owner's personal key: scan once, the phone becomes that seat for good (re-scan = back to the same account)
//   ② puzzle code - what the other players scan to light that seat's piece
// Both codes are permanent seat keys: neither a reset nor a re-initialisation ever changes them. The card does not show a group (groups
// can change when the head-count changes) - the phone shows the group after login.
import { qrSvg, pieceQrUrl, joinUrl, prettyShort } from './qr.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const seat2 = (n) => String(n).padStart(2, '0');

/**
 * @param {{origin:string, seats:{seq:number, join_token:string, qr_token:string, short_code:string}[], fingerprint?:string, perPage?:number}} o
 */
export function buildCardsHtml({ origin, seats, fingerprint = '', perPage = 10 }) {
  const list = [...seats].sort((a, b) => a.seq - b.seq);
  const first = list[0] ? list[0].seq : 0, last = list.length ? list[list.length - 1].seq : 0;
  const pages = [];
  for (let i = 0; i < list.length; i += perPage) pages.push(list.slice(i, i + perPage));
  const qr = (text, label) => qrSvg(text, { dark: '#000000', light: '#FFFFFF', margin: 2, label, level: 'M' });
  const card = (s) => `<article class="card">
      <div class="top"><span class="seat">座位 <b>${seat2(s.seq)}</b></span><span class="nm">姓名 <i></i></span></div>
      <div class="pair">
        <figure class="login"><div class="tag">① 登录码 · 自己收好</div>${qr(joinUrl(origin, s.join_token), `座位 ${s.seq} 登录码`)}
          <figcaption>手机相机扫一次，进入你自己的页面。以后再扫，永远回到你自己的账号。</figcaption></figure>
        <figure class="piece"><div class="tag">② 拼图码 · 给别人扫</div>${qr(pieceQrUrl(origin, s.qr_token), `座位 ${s.seq} 拼图码`)}
          <figcaption><b class="short">${esc(prettyShort(s.short_code))}</b><br>完成互动后，让对方扫这个码。</figcaption></figure>
      </div></article>`;
  const body = pages.map((p, i) => `<section class="page"><div class="pghead"><span>裹着心的光 · 二维码卡</span><span>座位 ${seat2(first)}–${seat2(last)} · 指纹 <b>${esc(fingerprint || '—')}</b> · 第 ${i + 1} / ${pages.length} 页</span></div>
    <div class="grid">${p.map(card).join('')}</div></section>`).join('');
  return `<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>二维码卡 · 座位 ${seat2(first)}–${seat2(last)}</title><style>
  @page { size: A4; margin: 8mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; color: #111; background: #fff; }
  .toolbar { position: sticky; top: 0; z-index: 2; background: #fff8e8; border-bottom: 1px solid #d9c9a0; padding: 10px 14px; font-size: 14px; display: flex; gap: 14px; align-items: center; flex-wrap: wrap; }
  .toolbar button { font: inherit; padding: 6px 16px; }
  .toolbar .warn { color: #9a3a22; }
  .page { width: 194mm; margin: 0 auto; page-break-after: always; break-after: page; padding: 3mm 0; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  .pghead { display: flex; justify-content: space-between; font-size: 8.5pt; color: #444; height: 5mm; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; grid-auto-rows: 51mm; gap: 2.5mm; margin-top: 1mm; }
  .card { border: 0.3mm solid #111; border-radius: 3mm; padding: 1.5mm 3mm; break-inside: avoid; display: flex; flex-direction: column; overflow: hidden; }
  .top { display: flex; justify-content: space-between; align-items: baseline; font-size: 9pt; height: 6mm; }
  .seat b { font-size: 14pt; } .nm { display: flex; align-items: baseline; gap: 1.5mm; flex: 1; justify-content: flex-end; }
  .nm i { display: inline-block; width: 24mm; border-bottom: 0.25mm solid #111; height: 1px; }
  .pair { flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 0; min-height: 0; }
  figure { margin: 0; padding: 0 1.5mm; text-align: center; display: flex; flex-direction: column; align-items: center; min-width: 0; }
  figure.login { border-right: 0.3mm dashed #777; }
  .tag { font-size: 8pt; font-weight: 700; margin-bottom: 0.8mm; white-space: nowrap; }
  figure svg { width: 26mm; height: 26mm; display: block; border: 0.2mm solid #ddd; }
  figcaption { font-size: 6.4pt; line-height: 1.25; color: #333; margin-top: 0.6mm; }
  .short { font-family: Consolas, "Courier New", monospace; font-size: 9.5pt; letter-spacing: .1em; color: #000; }
  @media print { .toolbar { display: none; } .page { margin: 0 auto; padding: 0; } }
  @media screen { body { background: #eee; } .page { background: #fff; margin: 10px auto; padding: 8mm; width: 210mm; box-shadow: 0 1px 6px #0003; } }
</style></head><body>
<div class="toolbar"><button onclick="print()">🖨 打印 / 另存为 PDF</button><span>A4 纸 · 每页 10 张 · 共 ${list.length} 张（座位 ${seat2(first)}–${seat2(last)}）· 页眉指纹 <b>${esc(fingerprint || '—')}</b></span>
<span class="warn">登录码 = 账号钥匙，只发给本人，不要拍照上传。这些二维码永远不变；务必让域名保持 ${esc(origin)}。</span></div>
${body}</body></html>`;
}
