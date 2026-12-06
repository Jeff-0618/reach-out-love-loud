// Local dev/test server: serves the repo as static files (Vercel "cleanUrls" style) and emulates
// Supabase's PostgREST surface  POST /rest/v1/rpc/<fn>  on top of PGlite running the real migration.
//   node dev/server.mjs            -> http://localhost:8787
// Dev-only helpers (never deployed):
//   GET  /dev/links                -> join links / QR tokens of the seeded demo
//   POST /dev/chaos?mode=down|slow|ok   -> simulate backend outage / latency (for offline tests)
//   POST /dev/reinit               -> fresh demo roster (new secrets)
import http from 'node:http';
import { readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSeededDb, DEV_PASSCODE } from './db.mjs';
import { seatPlan } from '../game/assets/js/cardcode.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8787);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

let h = await createSeededDb({ seed: process.env.DEV_SEED || 'dev' });
if (process.env.DEV_START !== '0') await h.start();
let chaos = 'ok';

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}
const json = (res, code, obj, extra = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', ...extra });
  res.end(JSON.stringify(obj));
};

async function links(origin, event = 'demo') {
  const ov = await h.overview(event);
  return {
    adminPasscode: DEV_PASSCODE, origin, event: ov.state.event.slug, generation: ov.state.generation, status: ov.state.status,
    players: ov.participants.map((p) => ({
      seq: p.seq, name: p.name, group: p.group, joinToken: p.join_token, joinUrl: `${origin}/game#j=${p.join_token}`,
      targetSeq: p.target_seq, holderPiece: p.holder_piece_no,
    })),
    pieces: ov.pieces.map((p) => ({ no: p.no, owner: p.owner_group, holderSeq: p.holder_seq, qr: p.qr_token,
      qrUrl: `${origin}/game#p=${p.qr_token}`, short: p.short_code, status: p.status })),
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const origin = `http://${req.headers.host}`;

    if (req.method === 'OPTIONS') return json(res, 204, {});

    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      if (chaos === 'down') { res.destroy(); return; }
      if (chaos === 'slow') await new Promise((r) => setTimeout(r, 6000));
      const fn = url.pathname.slice('/rest/v1/rpc/'.length);
      const body = await readBody(req);
      try {
        return json(res, 200, await h.rpc(fn, body));
      } catch (e) {
        return json(res, 400, { code: 'P0001', message: String(e.message || e), details: null, hint: null });
      }
    }
    if (url.pathname === '/dev/shot' && req.method === 'POST') {   // dev-only: save a PNG data-URL (a canvas screenshot) to disk so it can be inspected at full resolution
      const body = await readBody(req);
      const dir = process.env.DEV_SHOT_DIR || path.join(root, 'dev', 'shots');
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, String(url.searchParams.get('name') || 'shot').replace(/[^\w-]/g, '') + '.png');
      await writeFile(file, Buffer.from(String(body.data).replace(/^data:image\/\w+;base64,/, ''), 'base64'));
      return json(res, 200, { file });
    }
    if (url.pathname === '/dev/cards') {              // dev-only preview of the printable card sheet for an event (local test data only)
      const { buildCardsHtml } = await import('../game/assets/js/cards.mjs?v=' + Date.now());   // fresh copy each time so edits show without a restart
      const ov = await h.overview(url.searchParams.get('e') || 'formal');
      const seats = ov.participants.map((p) => { const pc = ov.pieces.find((x) => x.holder_seq === p.seq); return { seq: p.seq, join_token: p.join_token, qr_token: pc.qr_token, short_code: pc.short_code }; });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(buildCardsHtml({ origin, seats, fingerprint: 'DEV00000' }));
    }
    if (url.pathname === '/dev/links') return json(res, 200, await links(origin, url.searchParams.get('e') || 'demo'));
    if (url.pathname === '/dev/formal') {            // e.g. /dev/formal?sizes=8,8,8,7,7,7&start=1   (a 45-person formal event with permanent cards)
      // ?plan=7,8,7,7,7,7,8  -> the real 51-person layout: A..G use the first n PRINTED cards of their letter (seat numbers skip), G = new cards from seat 51
      const plan = url.searchParams.get('plan');
      const sizes = (plan || url.searchParams.get('sizes') || '8,8,8,7,7,7').split(',').map(Number);
      const groups = sizes.map((_, i) => ({ id: String.fromCharCode(65 + i), name: `${String.fromCharCode(65 + i)} 组`, color: ['#E0A458', '#E9E2D0', '#7FA88B', '#8FA8C8', '#C98F9B', '#B5A0D6', '#D98C7A', '#9FC3B0', '#C9B26B'][i % 9] }));
      const roster = [];
      if (plan) roster.push(...seatPlan(Object.fromEntries(sizes.map((n, i) => [String.fromCharCode(65 + i), n]))));
      else sizes.forEach((n, gi) => { for (let i = 0; i < n; i++) roster.push({ group: groups[gi].id }); });
      const positions = roster.map((_, i) => ({ x: ((i * 37) % 100) / 100, y: ((i * 53) % 100) / 100 }));
      const r = await h.rpc('game_admin_init_formal', { p_token: h.adminToken, p_groups: groups, p_roster: roster, p_positions: positions, p_seed: url.searchParams.get('seed') || '', p_confirm: 'INIT', p_name: 'Formal' });
      if (url.searchParams.get('start') === '1') await h.start('formal');
      return json(res, 200, { ok: r.ok, ...(await links(origin, 'formal')) });
    }
    if (url.pathname === '/dev/chaos') { chaos = url.searchParams.get('mode') || 'ok'; return json(res, 200, { chaos }); }
    if (url.pathname === '/dev/reinit') {
      await h.rpc('game_admin_init_demo', { p_token: h.adminToken, p_seed: url.searchParams.get('seed') || '', p_confirm: 'INIT' });
      if (url.searchParams.get('start') !== '0') await h.start();
      return json(res, 200, await links(origin));
    }

    // ---- static files, cleanUrls style
    let p = decodeURIComponent(url.pathname);
    if (p === '/game/assets/js/config.js' && process.env.DEV_REAL_BACKEND !== '1') {
      // the dev server always talks to its own in-process Postgres, never to the live Supabase project
      const real = await readFile(path.join(root, 'game/assets/js/config.js'), 'utf8');
      const art = (real.match(/artwork:\s*'(\w+)'/) || [])[1] || 'vanloo';
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
      return res.end(`export const CONFIG = { supabaseUrl: '', supabaseKey: '', defaultEvent: 'formal', artwork: '${art}' };\n`);
    }
    if (p.includes('..') || p.startsWith('/dev/') || p.startsWith('/supabase/') || p.startsWith('/tests/') || p.includes('node_modules') || p.startsWith('/.git')) {
      res.writeHead(404); return res.end('not found');
    }
    const candidates = [p, p.replace(/\/$/, '') + '.html', path.posix.join(p, 'index.html')];
    for (const c of candidates) {
      const file = path.join(root, c);
      try {
        const s = await stat(file);
        if (!s.isFile()) continue;
        const buf = await readFile(file);
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        return res.end(buf);
      } catch { /* try next */ }
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404');
  } catch (e) {
    console.error(e);
    json(res, 500, { error: String(e.message || e) });
  }
});

server.listen(PORT, () => {
  console.log(`dev server on http://localhost:${PORT}   (admin passcode: ${DEV_PASSCODE})`);
  console.log(`  player  http://localhost:${PORT}/game#j=<token>   -> see /dev/links`);
  console.log(`  screen  http://localhost:${PORT}/game/screen`);
  console.log(`  admin   http://localhost:${PORT}/game/admin`);
});
