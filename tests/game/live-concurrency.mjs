// LIVE end-to-end check against a DEPLOYED backend (Supabase). Not part of `npm run test:game`
// because it needs network + credentials and it RE-INITIALISES the demo event.
//
//   $env:GAME_SUPABASE_URL="https://xxxx.supabase.co"; $env:GAME_SUPABASE_KEY="<anon/publishable key>"
//   $env:GAME_ADMIN_PASSCODE="<admin passcode>"
//   node tests/game/live-concurrency.mjs
//
// It proves what PGlite cannot: that REAL parallel HTTP connections racing for the same piece
// produce exactly one success.
const URL_ = (process.env.GAME_SUPABASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.GAME_SUPABASE_KEY || '';
const PASS = process.env.GAME_ADMIN_PASSCODE || '';
if (!URL_ || !KEY || !PASS) { console.error('set GAME_SUPABASE_URL, GAME_SUPABASE_KEY, GAME_ADMIN_PASSCODE'); process.exit(2); }

const rpc = async (fn, args) => {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: KEY, ...(KEY.startsWith('eyJ') ? { authorization: 'Bearer ' + KEY } : {}) }, body: JSON.stringify(args) });
  const j = await r.json(); if (!r.ok) throw new Error(fn + ' -> ' + JSON.stringify(j)); return j;
};
let failed = 0;
const check = (name, ok, extra = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); if (!ok) failed++; };

const t = (await rpc('game_admin_login', { p_passcode: PASS })).token;
check('admin login', !!t);
const init = await rpc('game_admin_init_demo', { p_token: t, p_seed: '', p_confirm: 'INIT' });
check('init demo + validation', init.ok && init.validation.ok);
await rpc('game_admin_set_status', { p_token: t, p_event: 'demo', p_status: 'running' });
const ov = await rpc('game_admin_overview', { p_token: t, p_event: 'demo' });
const gen = ov.state.generation;
const claim = (pl, piece, req) => rpc('game_claim', { p_join_token: pl.join_token, p_code: piece.qr_token, p_request_id: req || crypto.randomUUID(), p_generation: gen });

let totalSuccess = 0;
for (const piece of ov.pieces) {
  const eligible = ov.participants.filter((p) => p.group === piece.owner_group && p.seq !== piece.holder_seq);
  // 12 truly parallel HTTP requests, from every eligible player, distinct request ids + a few replays of the same id
  const shared = crypto.randomUUID();
  const calls = [];
  for (let i = 0; i < 12; i++) calls.push(claim(eligible[i % eligible.length], piece, i % 4 === 0 ? shared : undefined));
  const res = await Promise.all(calls);
  const ok = res.filter((r) => r.outcome === 'success' && !r.replayed).length;
  const okAny = res.filter((r) => r.outcome === 'success').length;
  totalSuccess += ok;
  check(`piece ${piece.no}: exactly one NEW success among 12 parallel requests`, ok === 1, `(success incl. replays=${okAny}, others=${[...new Set(res.map((r) => r.outcome))].join('/')})`);
}
const st = await rpc('game_state', { p_event: 'demo' });
check('final state: all pieces claimed exactly once & game completed', st.claimed === st.total && st.status === 'completed' && totalSuccess === st.total);
const reset = await rpc('game_admin_reset', { p_token: t, p_event: 'demo', p_confirm: 'RESET' });
check('admin reset -> 0 claimed, new generation', reset.claimed === 0 && reset.generation === gen + 1);
const stale = await claim(ov.participants[0], ov.pieces[0]);
check('old-generation request rejected after reset', stale.outcome === 'stale_generation' || stale.outcome === 'not_running');
console.log(failed ? `\n${failed} FAILED` : '\nALL LIVE CHECKS PASSED');
process.exit(failed ? 1 : 0);
