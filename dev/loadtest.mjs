// Load / smoothness check for the /game backend. Two modes (no secrets are stored in this file):
//
//   node dev/loadtest.mjs micro [--seats 50]
//       In-process PGlite: how much database work ONE call of each RPC costs (ms), at the real head-count.
//       (PGlite is single-threaded WASM Postgres - read it as "relative cost per call", not as Supabase's absolute speed.)
//
//   node dev/loadtest.mjs http --base https://xxxx.supabase.co --key <publishable key> --event <slug> --tokens tokens.json
//                              [--phones 50] [--screens 1] [--seconds 60] [--pattern old|new] [--stampede 1] [--warmup 8]
//       Virtual devices over real HTTP, behaving like the real pages:  every phone polls game_player_state every 3 s,
//       each screen polls game_state every 1 s + a heartbeat every 6 s, and at the end every phone scans at the same instant
//       (the worst case: everybody claims within one second).  tokens.json = [{"join":"<join token>","qr":"<qr token to scan>"}, ...]
//       --pattern old = fixed setInterval (a slow answer does NOT delay the next request - requests can pile up),
//       --pattern new = the pages' current loop (one request at a time per device, jittered, slows down when the server is slow).
//       For a local run:  node dev/loadtest.mjs http --local http://localhost:8787 --phones 50 --seconds 30
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const argv = process.argv.slice(2);
const mode = argv[0];
const opt = {};
for (let i = 1; i < argv.length; i++) if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : '1'; opt[k] = v; }
const num = (k, d) => (opt[k] !== undefined ? Number(opt[k]) : d);

const pct = (a, p) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const fmt = (x) => (Number.isFinite(x) ? x.toFixed(x < 10 ? 1 : 0) : '-');
const line = (name, a) => `${name.padEnd(26)} n=${String(a.length).padStart(5)}  p50=${fmt(pct(a, 50)).padStart(6)}  p95=${fmt(pct(a, 95)).padStart(6)}  p99=${fmt(pct(a, 99)).padStart(6)}  max=${fmt(Math.max(...a, 0)).padStart(6)} ms`;

// ---------------------------------------------------------------------------------------------- micro
async function micro() {
  const { createSeededDb } = await import('./db.mjs');
  const { printedSeatGroups } = await import('../game/assets/js/cardcode.mjs');
  const { layoutSeeds } = await import('../game/assets/js/layout.mjs');
  const seats = num('seats', 50);
  const h = await createSeededDb({ seed: 'bench' });
  const roster = printedSeatGroups(seats).map((group) => ({ group }));
  const groups = [...new Set(roster.map((r) => r.group))].map((id) => ({ id, name: `${id} 组`, color: '#D5AC70' }));
  const init = await h.rpc('game_admin_init_formal', { p_token: h.adminToken, p_groups: groups, p_roster: roster, p_positions: layoutSeeds(seats, 'bench'), p_seed: 'bench', p_confirm: 'INIT', p_name: 'Bench' });
  if (!init.ok) throw new Error('init failed ' + JSON.stringify(init));
  await h.start('formal');
  const ov = await h.overview('formal');
  const players = ov.participants;
  const time = async (name, n, fn) => {
    const out = [];
    for (let i = 0; i < n; i++) { const t = performance.now(); await fn(i); out.push(performance.now() - t); }
    console.log(line(name, out));
    return out;
  };
  const pst = await time('game_player_state', 300, (i) => h.rpc('game_player_state', { p_join_token: players[i % players.length].join_token }));
  await time('game_state', 300, () => h.rpc('game_state', { p_event: 'formal' }));
  await time('game_screen_heartbeat', 100, () => h.rpc('game_screen_heartbeat', { p_event: 'formal', p_screen_id: 'scr-bench01', p_version: 1, p_lit: 0, p_net: 'ok', p_ua: 'bench' }));
  await time('game_admin_events', 100, () => h.rpc('game_admin_events', { p_token: h.adminToken }));
  const ovT = await time('game_admin_overview', 60, () => h.rpc('game_admin_overview', { p_token: h.adminToken, p_event: 'formal' }));
  await time('game_admin_overview (60)', 60, () => h.rpc('game_admin_overview', { p_token: h.adminToken, p_event: 'formal', p_claim_limit: 60 }));
  // claims: every player scans the piece they have to find (real work: lock, update, log, bump)
  const gen = ov.state.generation, byNo = new Map(ov.pieces.map((p) => [p.no, p]));
  const claims = [];
  for (const p of players) {
    const target = players.find((x) => x.seq === p.target_seq);
    const piece = ov.pieces.find((x) => x.holder_seq === target.seq);
    claims.push({ p, piece });
  }
  await time('game_claim (success)', claims.length, (i) => h.rpc('game_claim', { p_join_token: claims[i].p.join_token, p_code: claims[i].piece.qr_token, p_request_id: 'bench-req-' + String(i).padStart(4, '0'), p_generation: gen }));
  const sizes = {};
  for (const [name, fn] of [['player_state', () => h.rpc('game_player_state', { p_join_token: players[0].join_token })], ['game_state', () => h.rpc('game_state', { p_event: 'formal' })], ['admin_overview', () => h.rpc('game_admin_overview', { p_token: h.adminToken, p_event: 'formal' })]]) sizes[name] = JSON.stringify(await fn()).length;
  console.log('payload bytes (after the game ran): ' + Object.entries(sizes).map(([k, v]) => `${k}=${(v / 1024).toFixed(1)}KB`).join('  '));
  // what a 50-phone room costs the database per second (phones every 3 s + one screen every 1 s + one admin every 3 s)
  const perSec = (50 / 3) * pct(pst, 50) + 1 * 1 + (1 / 3) * pct(ovT, 50);
  console.log(`database work per second at ${seats} phones + 1 screen + 1 admin (median costs): ~${perSec.toFixed(0)} ms of CPU per 1000 ms`);
  await h.close();
}

// ---------------------------------------------------------------------------------------------- http
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function http() {
  let base, key = '', event, tokens;
  if (opt.local) {
    base = opt.local.replace(/\/+$/, '');
    const r = await (await fetch(`${base}/dev/formal?sizes=9,9,8,8,8,8&start=1`)).json();
    event = 'formal';
    const byseq = new Map(r.players.map((p) => [p.seq, p]));
    tokens = r.players.map((p) => ({ join: p.joinToken, qr: r.pieces.find((x) => x.holderSeq === p.targetSeq).qr, owner: p.group }));
    void byseq;
  } else {
    base = String(opt.base || '').replace(/\/+$/, ''); key = opt.key || ''; event = opt.event;
    if (!base || !event || !opt.tokens) throw new Error('need --base, --event and --tokens (or --local)');
    tokens = JSON.parse(await readFile(opt.tokens, 'utf8'));
  }
  const phones = Math.min(num('phones', 50), tokens.length), screens = num('screens', 1), seconds = num('seconds', 60), warm = num('warmup', 8) * 1000;
  const pattern = opt.pattern || 'new', stampede = num('stampede', 1);
  const headers = { 'content-type': 'application/json', ...(key ? { apikey: key } : {}), ...(key.startsWith('eyJ') ? { authorization: 'Bearer ' + key } : {}) };
  const t0 = performance.now(), end = t0 + seconds * 1000;
  const lat = { player_state: [], game_state: [], heartbeat: [], claim: [] }, errs = { player_state: 0, game_state: 0, heartbeat: 0, claim: 0 };
  const errKinds = new Map();
  let inflight = 0, maxInflight = 0, perPhoneMax = 0, started = 0;

  const call = async (kind, fn, args, timeoutMs) => {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const t = performance.now(); inflight++; maxInflight = Math.max(maxInflight, inflight); started++;
    try {
      const res = await fetch(`${base}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args), signal: ctrl.signal });
      const body = await res.json().catch(() => null);
      const ms = performance.now() - t;
      if (!res.ok || body === null) throw new Error('HTTP ' + res.status);
      if (t - t0 >= warm) lat[kind].push(ms);
      return { ms, body };
    } catch (e) {
      const why = e && e.name === 'AbortError' ? 'timeout' : String(e && e.message || e).slice(0, 60);
      errKinds.set(why, (errKinds.get(why) || 0) + 1);
      if (t - t0 >= warm) errs[kind]++;
      return { ms: performance.now() - t, body: null };
    } finally { clearTimeout(timer); inflight--; }
  };

  // a device: loop `step` every `every` ms.  old = fixed timer (never waits), new = one at a time, jittered, slows when the server does.
  const device = async (every, step, until) => {
    if (pattern === 'old') {
      let mine = 0;
      await sleep(Math.random() * every);
      const timers = [];
      const tick = async () => { mine++; perPhoneMax = Math.max(perPhoneMax, mine); try { await step(); } finally { mine--; } };
      await new Promise((resolve) => { const id = setInterval(() => { if (performance.now() >= until) { clearInterval(id); resolve(); } else tick(); }, every); timers.push(id); tick(); });
      return;
    }
    await sleep(Math.random() * every);
    let fails = 0;
    while (performance.now() < until) {
      const t = performance.now();
      const ok = await step();
      const took = performance.now() - t;
      fails = ok ? 0 : fails + 1;
      const base0 = ok ? Math.max(every, 2 * took) : Math.min(15000, 2000 * Math.pow(1.7, fails - 1));
      await sleep(base0 * (0.85 + Math.random() * 0.3));
    }
  };

  console.log(`${phones} phones (3 s), ${screens} screen(s) (1 s + heartbeat 6 s), ${seconds} s, pattern=${pattern}, target=${base}, event=${event}, warm-up ${warm / 1000} s ignored`);
  const jobs = [];
  for (let i = 0; i < phones; i++) jobs.push(device(3000, async () => (await call('player_state', 'game_player_state', { p_join_token: tokens[i].join }, 7000)).body !== null, end));
  for (let s = 0; s < screens; s++) {
    jobs.push(device(1000, async () => (await call('game_state', 'game_state', { p_event: event }, 4500)).body !== null, end));
    jobs.push(device(6000, async () => (await call('heartbeat', 'game_screen_heartbeat', { p_event: event, p_screen_id: 'scr-load' + s, p_version: 1, p_lit: 0, p_net: 'ok', p_ua: 'loadtest' }, 4000)).body !== null, end));
  }
  await Promise.all(jobs);

  let stamp = null;
  if (stampede) {
    // everybody scans the piece they need at the SAME instant
    const st = await (await fetch(`${base}/rest/v1/rpc/game_state`, { method: 'POST', headers, body: JSON.stringify({ p_event: event }) })).json();
    const gen = st.generation;
    const t = performance.now();
    const res = await Promise.all(tokens.slice(0, phones).map((tk, i) => call('claim', 'game_claim', { p_join_token: tk.join, p_code: tk.qr, p_request_id: 'load-' + Date.now() + '-' + String(i).padStart(3, '0'), p_generation: gen }, 10000)));
    stamp = { wall: performance.now() - t, outcomes: res.reduce((m, r) => { const o = r.body ? r.body.outcome : 'ERROR'; m[o] = (m[o] || 0) + 1; return m; }, {}) };
  }

  console.log('\nlatency per request (ms)');
  for (const [k, v] of Object.entries(lat)) if (v.length || errs[k]) console.log(line(k, v) + (errs[k] ? `   ERRORS=${errs[k]}` : ''));
  const total = Object.values(lat).reduce((n, a) => n + a.length, 0) - lat.claim.length;
  console.log(`\nrequests/s (steady): ~${(total / Math.max(1, seconds - warm / 1000)).toFixed(1)}   peak requests in flight at once: ${maxInflight}` + (pattern === 'old' ? `   most overlapping requests from ONE phone: ${perPhoneMax}` : ''));
  if (stamp) console.log(`claim stampede (${phones} scans in the same instant): all answered after ${stamp.wall.toFixed(0)} ms  outcomes=${JSON.stringify(stamp.outcomes)}`);
  if (errKinds.size) console.log('error kinds: ' + [...errKinds].map(([k, v]) => `${k}×${v}`).join(', '));
  void started;
}

if (mode === 'micro') await micro();
else if (mode === 'http') await http();
else { console.error('usage: node dev/loadtest.mjs micro|http  (see the header of this file)'); process.exit(2); }
