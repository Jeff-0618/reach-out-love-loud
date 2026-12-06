// PERMANENT PRINTED CARDS. The host prints one login QR + one puzzle QR per seat days before the event.
// Nothing the host does afterwards (reset, "start", change group sizes / head-count, re-initialise) may change those codes.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, DEV_PASSCODE } from '../../dev/db.mjs';
import { layoutSeeds } from '../../game/assets/js/layout.mjs';

const rid = () => crypto.randomUUID();
const letter = (i) => String.fromCharCode(65 + i);

async function boot() {
  const h = await createDb();
  await h.db.query(`select game.set_admin_passcode($1)`, [DEV_PASSCODE]);
  h.adminToken = (await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE })).token;
  h.overview = (event = 'formal') => h.rpc('game_admin_overview', { p_token: h.adminToken, p_event: event });
  h.status = (status, event = 'formal') => h.rpc('game_admin_set_status', { p_token: h.adminToken, p_event: event, p_status: status });
  h.initFormal = async (sizes, seed = 'formal', named = false) => {
    const groups = sizes.map((_, i) => ({ id: letter(i), name: `${letter(i)} 组`, color: '#D5AC70' }));
    const roster = [];
    sizes.forEach((n, gi) => { for (let i = 0; i < n; i++) roster.push(named ? { name: `名字${roster.length + 1}`, group: letter(gi) } : { group: letter(gi) }); });
    const res = await h.rpc('game_admin_init_formal', {
      p_token: h.adminToken, p_groups: groups, p_roster: roster, p_positions: layoutSeeds(roster.length, seed), p_seed: seed, p_confirm: 'INIT', p_name: 'Formal',
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    return res;
  };
  return h;
}
/** seat -> {join, qr, short}  (qr/short are the keys of the piece that seat CARRIES) */
const keysBySeat = (ov) => {
  const m = new Map();
  for (const p of ov.participants) {
    const piece = ov.pieces.find((x) => x.holder_seq === p.seq);
    m.set(p.seq, { join: p.join_token, qr: piece.qr_token, short: piece.short_code });
  }
  return m;
};
const SIZES_45 = [8, 8, 8, 7, 7, 7];

describe('45-person formal event', () => {
  test('45 seats in 6 groups (8,8,8,7,7,7): valid, every group owns exactly its size, fixed short tokens', async () => {
    const h = await boot();
    await h.initFormal(SIZES_45);
    const ov = await h.overview();
    assert.equal(ov.participants.length, 45);
    assert.equal(ov.pieces.length, 45);
    assert.equal(ov.validation.ok, true, JSON.stringify(ov.validation.problems));
    assert.deepEqual(ov.state.groups.map((g) => g.needed), SIZES_45);
    for (const p of ov.participants) assert.match(p.join_token, /^[0-9a-f]{32}$/);
    for (const p of ov.pieces) { assert.match(p.qr_token, /^[0-9a-f]{32}$/); assert.match(p.short_code, /^[A-HJ-NP-Z2-9]{8}$/); assert.notEqual(p.owner_group, p.holder_group); }
    assert.equal(new Set([...ov.participants.map((p) => p.join_token), ...ov.pieces.map((p) => p.qr_token)]).size, 90, 'all 90 QR secrets are distinct');
    assert.equal(ov.fixed_cards, true, 'the overview reports that the printed cards are permanent');
    // seats with no name get a placeholder and are asked for their name
    assert.ok(ov.participants.every((p) => p.name === `玩家 ${String(p.seq).padStart(2, '0')}` && p.name_set === false));
    await h.close();
  });

  test('every one of the 45 puzzle QR codes lights exactly its piece (URL, bare token and short code all work)', async () => {
    const h = await boot();
    await h.initFormal(SIZES_45);
    await h.status('running');
    const ov = await h.overview();
    const gen = ov.state.generation;
    let ok = 0;
    for (const piece of ov.pieces) {
      const claimer = ov.participants.find((p) => p.group === piece.owner_group && p.seq !== piece.holder_seq);
      const form = ok % 3;
      const code = form === 0 ? `https://reach-out-love-loud.vercel.app/game#p=${piece.qr_token}` : form === 1 ? piece.qr_token : piece.short_code;
      const r = await h.rpc('game_claim', { p_join_token: claimer.join_token, p_code: code, p_request_id: rid(), p_generation: gen });
      assert.equal(r.outcome, 'success', `${piece.no}: ${JSON.stringify(r)}`);
      ok++;
    }
    const st = await h.rpc('game_state', { p_event: 'formal' });
    assert.equal(st.claimed, 45);
    assert.equal(st.status, 'completed');
    await h.close();
  });

  test('scanning someone\'s LOGIN QR in the puzzle scanner is just an invalid code (never a claim, never a crash)', async () => {
    const h = await boot();
    await h.initFormal(SIZES_45);
    await h.status('running');
    const ov = await h.overview();
    const me = ov.participants[0];
    const r = await h.rpc('game_claim', { p_join_token: me.join_token, p_code: `https://reach-out-love-loud.vercel.app/game#j=${ov.participants[1].join_token}`, p_request_id: rid(), p_generation: ov.state.generation });
    assert.equal(r.outcome, 'invalid_code');
    assert.equal((await h.rpc('game_state', { p_event: 'formal' })).claimed, 0);
    await h.close();
  });
});

describe('printed codes never change', () => {
  test('reset (either way) keeps every login QR and puzzle QR identical, and they still work in the new round', async () => {
    const h = await boot();
    await h.initFormal(SIZES_45);
    const before = keysBySeat(await h.overview());
    await h.status('running');
    let ov = await h.overview();
    const piece = ov.pieces[0];
    const claimer = ov.participants.find((p) => p.group === piece.owner_group);
    assert.equal((await h.rpc('game_claim', { p_join_token: claimer.join_token, p_code: piece.qr_token, p_request_id: rid(), p_generation: ov.state.generation })).outcome, 'success');

    // reset -> back to "not started"
    let st = await h.rpc('game_admin_reset', { p_token: h.adminToken, p_event: 'formal', p_confirm: 'RESET' });
    assert.equal(st.status, 'lobby');
    assert.equal(st.claimed, 0);
    ov = await h.overview();
    assert.deepEqual(keysBySeat(ov), before, 'reset changed a printed code!');
    // scans are blocked until the host starts, but the code itself is fine
    const blocked = await h.rpc('game_claim', { p_join_token: claimer.join_token, p_code: piece.qr_token, p_request_id: rid(), p_generation: ov.state.generation });
    assert.equal(blocked.outcome, 'not_running');
    await h.status('running');
    assert.equal((await h.rpc('game_claim', { p_join_token: claimer.join_token, p_code: piece.qr_token, p_request_id: rid(), p_generation: ov.state.generation })).outcome, 'success');

    // reset AND start in one go -> the very next scan lights the screen
    st = await h.rpc('game_admin_reset', { p_token: h.adminToken, p_event: 'formal', p_confirm: 'RESET', p_start: true });
    assert.equal(st.status, 'running');
    assert.equal(st.claimed, 0);
    ov = await h.overview();
    assert.deepEqual(keysBySeat(ov), before, 'reset+start changed a printed code!');
    const again = await h.rpc('game_claim', { p_join_token: claimer.join_token, p_code: piece.qr_token, p_request_id: rid(), p_generation: ov.state.generation });
    assert.equal(again.outcome, 'success', 'first scan after "reset and start" must light the piece');
    assert.equal((await h.rpc('game_state', { p_event: 'formal' })).claimed, 1);
    await h.close();
  });

  test('re-initialising with different groups / head-count / seed keeps the codes of every seat (even 45 -> 48 -> 40)', async () => {
    const h = await boot();
    await h.initFormal(SIZES_45, 'seed-1');
    const first = keysBySeat(await h.overview());
    assert.equal(first.size, 45);

    await h.initFormal([9, 9, 9, 9, 9], 'seed-2');                      // 5 groups of 9
    const second = keysBySeat(await h.overview());
    for (const [seat, k] of first) assert.deepEqual(second.get(seat), k, `seat ${seat} changed after re-init`);

    await h.initFormal([8, 8, 8, 8, 8, 8], 'seed-3', true);              // 48 people: 3 extra seats, names given
    const third = keysBySeat(await h.overview());
    assert.equal(third.size, 48);
    for (const [seat, k] of first) assert.deepEqual(third.get(seat), k, `seat ${seat} changed when the head-count grew`);
    for (const seat of [46, 47, 48]) assert.ok(third.get(seat).join && !first.has(seat));

    await h.initFormal([10, 10, 10, 10], 'seed-4');                      // 40 people: fewer seats
    const fourth = keysBySeat(await h.overview());
    assert.equal(fourth.size, 40);
    for (let seat = 1; seat <= 40; seat++) assert.deepEqual(fourth.get(seat), first.get(seat) || third.get(seat));

    await h.initFormal([8, 8, 8, 8, 8, 8], 'seed-5');                    // back to 48: seats 41-48 still have the SAME keys as before
    const fifth = keysBySeat(await h.overview());
    for (const [seat, k] of third) assert.deepEqual(fifth.get(seat), k, `seat ${seat} changed after shrinking and growing again`);
    await h.close();
  });

  test('the puzzle QR belongs to the SEAT: its holder is the same person even when pieces are re-shuffled', async () => {
    const h = await boot();
    await h.initFormal(SIZES_45, 'seed-A');
    const a = await h.overview();
    await h.initFormal(SIZES_45, 'seed-B');
    const b = await h.overview();
    const ownerA = new Map(a.pieces.map((p) => [p.holder_seq, p.owner_group + ':' + p.no]));
    const ownerB = new Map(b.pieces.map((p) => [p.holder_seq, p.owner_group + ':' + p.no]));
    assert.ok([...ownerA].some(([seq, v]) => ownerB.get(seq) !== v), 'a different seed should shuffle piece numbers / owners');
    assert.deepEqual(keysBySeat(a), keysBySeat(b));
    // old cards are not "stale": the old generation is rejected, the new one accepted (the phone re-reads the generation by itself)
    await h.status('running');
    const piece = b.pieces[3];
    const claimer = b.participants.find((p) => p.group === piece.owner_group);
    const oldGen = (await h.rpc('game_claim', { p_join_token: claimer.join_token, p_code: piece.qr_token, p_request_id: rid(), p_generation: a.state.generation }));
    assert.equal(oldGen.outcome, 'stale_generation');
    assert.equal(oldGen.generation, b.state.generation, 'the reply tells the phone which generation to use');
    assert.equal((await h.rpc('game_claim', { p_join_token: claimer.join_token, p_code: piece.qr_token, p_request_id: rid(), p_generation: oldGen.generation })).outcome, 'success');
    await h.close();
  });

  test('the only way to change a printed code is the typed REGEN (and the new code then survives re-init too)', async () => {
    const h = await boot();
    await h.initFormal(SIZES_45);
    const before = keysBySeat(await h.overview());

    const refused = await h.rpc('game_admin_regen_join', { p_token: h.adminToken, p_event: 'formal', p_seq: 7 });
    assert.equal(refused.error, 'PRINTED_CARD');
    const refused2 = await h.rpc('game_admin_regen_join', { p_token: h.adminToken, p_event: 'formal', p_seq: 7, p_confirm: 'regen' });
    assert.equal(refused2.error, 'PRINTED_CARD');
    const ov0 = await h.overview();
    assert.deepEqual(keysBySeat(ov0), before, 'a refused regen must change nothing');
    const piece7 = ov0.pieces.find((p) => p.holder_seq === 7);
    assert.equal((await h.rpc('game_admin_regen_qr', { p_token: h.adminToken, p_event: 'formal', p_piece_no: piece7.no })).error, 'PRINTED_CARD');

    const ok = await h.rpc('game_admin_regen_join', { p_token: h.adminToken, p_event: 'formal', p_seq: 7, p_confirm: 'REGEN' });
    assert.equal(ok.ok, true);
    assert.equal((await h.rpc('game_player_state', { p_join_token: before.get(7).join })).error, 'UNAUTHORIZED', 'the old login QR is dead');
    assert.equal((await h.rpc('game_player_state', { p_join_token: ok.join_token })).ok, true);
    const okQr = await h.rpc('game_admin_regen_qr', { p_token: h.adminToken, p_event: 'formal', p_piece_no: piece7.no, p_confirm: 'REGEN' });
    assert.equal(okQr.ok, true);
    const after = keysBySeat(await h.overview());
    assert.notEqual(after.get(7).join, before.get(7).join);
    assert.notEqual(after.get(7).qr, before.get(7).qr);
    for (const [seat, k] of before) if (seat !== 7) assert.deepEqual(after.get(seat), k, 'regen of seat 7 touched seat ' + seat);

    await h.initFormal(SIZES_45, 'another');                             // re-init keeps the REGENERATED codes of seat 7
    assert.deepEqual(keysBySeat(await h.overview()), after);
    await h.close();
  });

  test('the throw-away demo event is unaffected: it still uses random secrets and may regenerate freely', async () => {
    const h = await boot();
    const init = await h.rpc('game_admin_init_demo', { p_token: h.adminToken, p_seed: 'd', p_confirm: 'INIT' });
    assert.equal(init.ok, true);
    const ov = await h.overview('demo');
    assert.equal(ov.fixed_cards, false);
    assert.ok(ov.participants.every((p) => p.name_set === true), 'demo testers are not asked to type a name');
    const r = await h.rpc('game_admin_regen_join', { p_token: h.adminToken, p_event: 'demo', p_seq: 1 });
    assert.equal(r.ok, true);
    await h.close();
  });

  test('seat keys exist for 1..120 from the start, and ensure_seat_keys never rewrites an existing seat', async () => {
    const h = await boot();
    const { rows } = await h.db.query(`select count(*)::int n, count(distinct join_token)::int j, count(distinct qr_token)::int q, count(distinct short_code)::int s from game.seat_keys`);
    assert.deepEqual(rows[0], { n: 120, j: 120, q: 120, s: 120 });
    const snap = (await h.db.query(`select seat, join_token, qr_token, short_code from game.seat_keys order by seat`)).rows;
    await h.db.query(`select game.ensure_seat_keys(130)`);
    const snap2 = (await h.db.query(`select seat, join_token, qr_token, short_code from game.seat_keys where seat <= 120 order by seat`)).rows;
    assert.deepEqual(snap2, snap);
    assert.equal((await h.db.query(`select count(*)::int n from game.seat_keys`)).rows[0].n, 130);
    await h.close();
  });
});

describe('players type their own name', () => {
  test('first visit asks for a name; saving it updates the screen data and the host view', async () => {
    const h = await boot();
    await h.initFormal(SIZES_45);
    const ov = await h.overview();
    const me = ov.participants[4];
    let ps = await h.rpc('game_player_state', { p_join_token: me.join_token });
    assert.equal(ps.me.name_set, false);
    assert.equal(ps.me.name, '玩家 05');
    const r = await h.rpc('game_set_name', { p_join_token: me.join_token, p_name: '  小   明\n ' });
    assert.deepEqual([r.ok, r.name], [true, '小 明']);
    ps = await h.rpc('game_player_state', { p_join_token: me.join_token });
    assert.deepEqual([ps.me.name, ps.me.name_set], ['小 明', true]);
    const ov2 = await h.overview();
    assert.equal(ov2.participants[4].name, '小 明');
    assert.ok(ov2.state.version > ov.state.version, 'a rename bumps the version so the screen refreshes');
    assert.ok(ov2.audit.some((a) => a.action === 'player_set_name'));
    await h.close();
  });

  test('bad names, unknown tokens and attempts to replace a registered name are refused', async () => {
    const h = await boot();
    await h.initFormal(SIZES_45);
    const me = (await h.overview()).participants[0];
    assert.equal((await h.rpc('game_set_name', { p_join_token: me.join_token, p_name: '   ' })).error, 'BAD_NAME');
    assert.equal((await h.rpc('game_set_name', { p_join_token: me.join_token, p_name: 'x'.repeat(21) })).error, 'BAD_NAME');
    assert.equal((await h.rpc('game_set_name', { p_join_token: 'f'.repeat(32), p_name: 'Eve' })).error, 'UNAUTHORIZED');
    assert.equal((await h.rpc('game_set_name', { p_join_token: null, p_name: 'Eve' })).error, 'UNAUTHORIZED');
    assert.equal((await h.rpc('game_set_name', { p_join_token: me.join_token, p_name: 'First name' })).ok, true);
    for (let i = 0; i < 10; i++) assert.equal((await h.rpc('game_set_name', { p_join_token: me.join_token, p_name: 'Name' + i })).error, 'NAME_LOCKED');
    assert.equal((await h.rpc('game_set_name', { p_join_token: me.join_token, p_name: 'First name' })).already_set, true);
    await h.close();
  });

  test('the host can override a name, and supplying names in the roster counts as "already named"', async () => {
    const h = await boot();
    await h.initFormal(SIZES_45, 'n', true);
    const ov = await h.overview();
    assert.ok(ov.participants.every((p) => p.name_set === true && p.name.startsWith('名字')));
    const up = await h.rpc('game_admin_update_participant', { p_token: h.adminToken, p_event: 'formal', p_seq: 3, p_name: '王大卫' });
    assert.equal(up.ok, true);
    assert.equal((await h.overview()).participants[2].name, '王大卫');
    await h.close();
  });
});
