// Database-level tests. They execute the REAL migration SQL (PGlite = in-process Postgres),
// so what is verified here is exactly the logic that runs on Supabase.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createSeededDb, DEV_PASSCODE } from '../../dev/db.mjs';
import { layoutSeeds } from '../../game/assets/js/layout.mjs';

const rid = () => crypto.randomUUID();

async function setup(seed = 'unit') {
  const h = await createSeededDb({ seed });
  const ov = await h.overview();
  const players = ov.participants; // includes secrets (admin view)
  const pieces = ov.pieces;
  const byGroup = (g) => players.filter((p) => p.group === g);
  const pieceHeldBy = (seq) => pieces.find((p) => p.holder_seq === seq);
  const gen = ov.state.generation;
  const claim = (player, piece, opts = {}) =>
    h.rpc('game_claim', {
      p_join_token: player.join_token,
      p_code: opts.code ?? piece.qr_token,
      p_request_id: opts.req ?? rid(),
      p_generation: opts.gen ?? gen,
    });
  /** a player who is allowed to claim `piece` (member of its owner group) */
  const rightPlayer = (piece) => byGroup(piece.owner_group)[0];
  /** a player who is NOT allowed (other group, not holder) */
  const wrongPlayer = (piece) => players.find((p) => p.group !== piece.owner_group && p.seq !== piece.holder_seq);
  return { h, ov, players, pieces, byGroup, pieceHeldBy, gen, claim, rightPlayer, wrongPlayer };
}

describe('5-person demo initialisation', () => {
  test('5 participants, 5 pieces, validation passes, secrets unique', async () => {
    const { ov, h } = await setup();
    assert.equal(ov.participants.length, 5);
    assert.equal(ov.pieces.length, 5);
    assert.equal(ov.validation.ok, true, JSON.stringify(ov.validation.problems));
    assert.equal(new Set(ov.pieces.map((p) => p.qr_token)).size, 5, 'QR tokens must be unique');
    assert.equal(new Set(ov.pieces.map((p) => p.short_code)).size, 5, 'short codes unique');
    assert.equal(new Set(ov.participants.map((p) => p.join_token)).size, 5, 'join tokens unique');
    assert.deepEqual(ov.pieces.map((p) => p.no).sort(), [1, 2, 3, 4, 5]);
    for (const p of ov.pieces) {
      assert.match(p.qr_token, /^[0-9a-f]{64}$/);
      assert.match(p.short_code, /^[A-HJ-NP-Z2-9]{8}$/);
      assert.notEqual(p.owner_group, p.holder_group, 'a piece must never be owned by its holder\'s group');
    }
    // each group owns exactly as many pieces as it has members
    for (const g of Object.values(ov.validation.stats.groups)) assert.equal(g.members, g.owned);
    // each participant holds exactly one piece and has one target
    assert.equal(new Set(ov.pieces.map((p) => p.holder_seq)).size, 5);
    assert.ok(ov.participants.every((p) => p.target_name));
    await h.close();
  });

  test('public state exposes no secrets', async () => {
    const { h, ov } = await setup();
    const state = JSON.stringify(await h.rpc('game_state', { p_event: 'demo' }));
    for (const p of ov.pieces) {
      assert.ok(!state.includes(p.qr_token) && !state.includes(p.short_code));
    }
    for (const p of ov.participants) assert.ok(!state.includes(p.join_token));
    await h.close();
  });
});

describe('claim rules', () => {
  test('blocked until the admin starts the game', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    const piece = pieces[0];
    const r = await claim(rightPlayer(piece), piece);
    assert.equal(r.outcome, 'not_running');
    assert.equal(r.status, 'lobby');
    assert.equal((await h.rpc('game_state', { p_event: 'demo' })).claimed, 0);
    await h.close();
  });

  test('valid scan lights exactly one piece and bumps the version', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    await h.start();
    const before = await h.rpc('game_state', { p_event: 'demo' });
    const piece = pieces[0];
    const r = await claim(rightPlayer(piece), piece);
    assert.equal(r.ok, true);
    assert.equal(r.outcome, 'success');
    assert.equal(r.piece_no, piece.no);
    assert.equal(r.claimed, 1);
    const after = await h.rpc('game_state', { p_event: 'demo' });
    assert.equal(after.claimed, 1);
    assert.ok(after.version > before.version);
    const lit = after.pieces.filter((p) => p.status === 'claimed');
    assert.equal(lit.length, 1);
    assert.equal(lit[0].no, piece.no);
    assert.ok(lit[0].claimed_at);
    await h.close();
  });

  test('same player scanning again -> already_claimed, count unchanged', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    await h.start();
    const piece = pieces[0];
    const me = rightPlayer(piece);
    assert.equal((await claim(me, piece)).outcome, 'success');
    const again = await claim(me, piece);
    assert.equal(again.ok, false);
    assert.equal(again.outcome, 'already_claimed');
    assert.equal((await h.rpc('game_state', { p_event: 'demo' })).claimed, 1);
    await h.close();
  });

  test('another player of the same group scanning the same piece -> already_claimed', async () => {
    const { h, pieces, claim, byGroup } = await setup();
    await h.start();
    const piece = pieces.find((p) => byGroup(p.owner_group).length >= 2);
    const [a, b] = byGroup(piece.owner_group);
    assert.equal((await claim(a, piece)).outcome, 'success');
    assert.equal((await claim(b, piece)).outcome, 'already_claimed');
    const { rows } = await h.db.query(`select count(*)::int n from game.claims where outcome='success' and piece_no=$1`, [piece.no]);
    assert.equal(rows[0].n, 1);
    await h.close();
  });

  test('wrong group -> no progress and the piece is NOT consumed', async () => {
    const { h, pieces, claim, rightPlayer, wrongPlayer } = await setup();
    await h.start();
    const piece = pieces[0];
    const r = await claim(wrongPlayer(piece), piece);
    assert.equal(r.outcome, 'wrong_group');
    assert.equal((await h.rpc('game_state', { p_event: 'demo' })).claimed, 0);
    // the rightful group can still claim it afterwards
    assert.equal((await claim(rightPlayer(piece), piece)).outcome, 'success');
    await h.close();
  });

  test('invalid / garbage / empty codes -> invalid_code, no progress', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    await h.start();
    const me = rightPlayer(pieces[0]);
    for (const code of ['nonsense', '', '0'.repeat(64), 'ZZZZZZZZ', "'; drop table game.claims; --", 'x'.repeat(5000)]) {
      const r = await claim(me, pieces[0], { code });
      assert.equal(r.outcome, 'invalid_code', `code=${code.slice(0, 20)}`);
    }
    assert.equal((await h.rpc('game_state', { p_event: 'demo' })).claimed, 0);
    await h.close();
  });

  test('scanning your own QR is rejected', async () => {
    const { h, pieces, claim, players } = await setup();
    await h.start();
    const piece = pieces[0];
    const holder = players.find((p) => p.seq === piece.holder_seq);
    assert.equal((await claim(holder, piece)).outcome, 'own_piece');
    await h.close();
  });

  test('QR as URL (#p=token) and manual short code go through the same validation', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    await h.start();
    const [p1, p2] = pieces;
    assert.equal((await claim(rightPlayer(p1), p1, { code: `https://example.vercel.app/game#p=${p1.qr_token}` })).outcome, 'success');
    // lower-case, dashed, spaced manual entry
    const typed = p2.short_code.slice(0, 4).toLowerCase() + ' - ' + p2.short_code.slice(4);
    assert.equal((await claim(rightPlayer(p2), p2, { code: typed })).outcome, 'success');
    await h.close();
  });

  test('idempotent request id: replay returns the stored result, never a second claim', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    await h.start();
    const piece = pieces[0];
    const me = rightPlayer(piece);
    const req = rid();
    const first = await claim(me, piece, { req });
    const replay = await claim(me, piece, { req });
    assert.equal(first.outcome, 'success');
    assert.equal(replay.outcome, 'success');
    assert.equal(replay.replayed, true);
    assert.equal(replay.claimed, 1);
    const { rows } = await h.db.query(`select count(*)::int n from game.claims where request_id=$1`, [req]);
    assert.equal(rows[0].n, 1);
    await h.close();
  });

  test('two devices racing for the same piece -> exactly one success', async () => {
    const { h, pieces, claim, byGroup } = await setup();
    await h.start();
    const piece = pieces.find((p) => byGroup(p.owner_group).length >= 2);
    const [a, b] = byGroup(piece.owner_group);
    const results = await Promise.all([claim(a, piece), claim(b, piece), claim(a, piece), claim(b, piece)]);
    assert.equal(results.filter((r) => r.outcome === 'success').length, 1);
    assert.equal(results.filter((r) => r.outcome === 'already_claimed').length, 3);
    assert.equal((await h.rpc('game_state', { p_event: 'demo' })).claimed, 1);
    await h.close();
  });

  test('unique index is a hard backstop against a second live success', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    await h.start();
    assert.equal((await claim(rightPlayer(pieces[0]), pieces[0])).outcome, 'success');
    await assert.rejects(
      h.db.query(`insert into game.claims(event_id, generation, piece_id, piece_no, outcome)
                  select event_id, generation, piece_id, piece_no, 'success' from game.claims where outcome='success' limit 1`),
      /claims_one_success_per_piece|duplicate key/);
    await h.close();
  });

  test('all pieces claimed -> completed; further scans blocked; completion recorded once', async () => {
    const { h, pieces, claim, rightPlayer, gen } = await setup();
    await h.start();
    let last;
    for (const piece of pieces) last = await claim(rightPlayer(piece), piece);
    assert.equal(last.completed, true);
    const st = await h.rpc('game_state', { p_event: 'demo' });
    assert.equal(st.status, 'completed');
    assert.equal(st.claimed, 5);
    assert.ok(st.completed_at);
    assert.deepEqual(st.pieces.map((p) => p.order).sort(), [1, 2, 3, 4, 5]);
    const after = await claim(rightPlayer(pieces[0]), pieces[0]);
    assert.equal(after.outcome, 'not_running');
    assert.equal(after.status, 'completed');
    assert.equal(gen, st.generation);
    await h.close();
  });
});

describe('reset, generations and re-initialisation', () => {
  test('reset needs typed confirmation; old-round requests cannot touch the new round', async () => {
    const { h, pieces, claim, rightPlayer, gen } = await setup();
    await h.start();
    const piece = pieces[0];
    assert.equal((await claim(rightPlayer(piece), piece)).outcome, 'success');

    const refused = await h.rpc('game_admin_reset', { p_token: h.adminToken, p_event: 'demo', p_confirm: 'yes' });
    assert.equal(refused.error, 'CONFIRM_REQUIRED');
    assert.equal((await h.rpc('game_state', { p_event: 'demo' })).claimed, 1, 'unconfirmed reset must not change anything');

    const st = await h.rpc('game_admin_reset', { p_token: h.adminToken, p_event: 'demo', p_confirm: 'RESET' });
    assert.equal(st.claimed, 0);
    assert.equal(st.status, 'lobby');
    assert.equal(st.generation, gen + 1);
    await h.start();

    // a phone that still holds the OLD generation sends a scan -> rejected
    const stale = await claim(rightPlayer(piece), piece, { gen });
    assert.equal(stale.outcome, 'stale_generation');
    assert.equal(stale.generation, gen + 1);
    assert.equal((await h.rpc('game_state', { p_event: 'demo' })).claimed, 0);
    // a missing generation is also rejected
    const none = await h.rpc('game_claim', { p_join_token: rightPlayer(piece).join_token, p_code: piece.qr_token, p_request_id: rid(), p_generation: null });
    assert.equal(none.outcome, 'stale_generation');
    // and with the new generation the same QR works again (demo can be replayed)
    assert.equal((await claim(rightPlayer(piece), piece, { gen: gen + 1 })).outcome, 'success');
    await h.close();
  });

  test('re-init regenerates every secret: old QR + old join tokens stop working', async () => {
    const { h, ov, pieces, players, claim, rightPlayer } = await setup('seed-A');
    await h.start();
    const oldPlayer = rightPlayer(pieces[0]);
    const re = await h.rpc('game_admin_init_demo', { p_token: h.adminToken, p_seed: 'seed-B', p_confirm: 'INIT' });
    assert.equal(re.ok, true);
    const ov2 = await h.overview();
    const oldTokens = new Set([...players.map((p) => p.join_token), ...pieces.map((p) => p.qr_token)]);
    for (const t of [...ov2.participants.map((p) => p.join_token), ...ov2.pieces.map((p) => p.qr_token)]) {
      assert.ok(!oldTokens.has(t), 'token reused after re-init');
    }
    const ps = await h.rpc('game_player_state', { p_join_token: oldPlayer.join_token });
    assert.equal(ps.error, 'UNAUTHORIZED');
    assert.equal(ov2.state.generation, ov.state.generation + 1);
    assert.equal(ov2.state.status, 'lobby');
    assert.equal(ov2.validation.ok, true);
    await h.close();
  });

  test('admin can withdraw and force-claim a single piece; both are audited', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    await h.start();
    const piece = pieces[0];
    await claim(rightPlayer(piece), piece);
    let st = await h.rpc('game_admin_piece_action', { p_token: h.adminToken, p_event: 'demo', p_piece_no: piece.no, p_action: 'reset', p_note: 'test' });
    assert.equal(st.claimed, 0);
    // after withdrawal it can be claimed again (the earlier success is marked superseded)
    assert.equal((await claim(rightPlayer(piece), piece)).outcome, 'success');
    st = await h.rpc('game_admin_piece_action', { p_token: h.adminToken, p_event: 'demo', p_piece_no: pieces[1].no, p_action: 'force_claim', p_note: 'manual unlock' });
    assert.equal(st.claimed, 2);
    const ov = await h.overview();
    const actions = ov.audit.map((a) => a.action);
    assert.ok(actions.includes('piece_reset') && actions.includes('piece_force_claim'));
    assert.ok(ov.claims.some((c) => c.superseded && c.outcome === 'success'));
    await h.close();
  });

  test('withdrawing a piece after completion re-opens the game', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    await h.start();
    for (const p of pieces) await claim(rightPlayer(p), p);
    assert.equal((await h.rpc('game_state', { p_event: 'demo' })).status, 'completed');
    const st = await h.rpc('game_admin_piece_action', { p_token: h.adminToken, p_event: 'demo', p_piece_no: 1, p_action: 'reset', p_note: 'oops' });
    assert.equal(st.status, 'running');
    assert.equal(st.claimed, 4);
    assert.equal(st.completed_at, null);
    await h.close();
  });
});

describe('authorisation', () => {
  test('players cannot use admin endpoints; random/empty tokens are rejected', async () => {
    const { h, players } = await setup();
    const adminCalls = [
      ['game_admin_overview', { p_event: 'demo' }],
      ['game_admin_events', {}],
      ['game_admin_validate', { p_event: 'demo' }],
      ['game_admin_set_status', { p_event: 'demo', p_status: 'running' }],
      ['game_admin_reset', { p_event: 'demo', p_confirm: 'RESET' }],
      ['game_admin_piece_action', { p_event: 'demo', p_piece_no: 1, p_action: 'force_claim' }],
      ['game_admin_init_demo', { p_seed: 'x', p_confirm: 'INIT' }],
      ['game_admin_update_participant', { p_event: 'demo', p_seq: 1, p_name: 'hacked' }],
      ['game_admin_set_config', { p_event: 'demo', p_show_names: false, p_show_targets: false }],
      ['game_admin_claim_for', { p_event: 'demo', p_piece_no: 1, p_player_seq: 1 }],
      ['game_admin_regen_join', { p_event: 'demo', p_seq: 1 }],
      ['game_admin_regen_qr', { p_event: 'demo', p_piece_no: 1 }],
      ['game_admin_screen', { p_event: 'demo', p_action: 'banner', p_payload: { text: 'hi' } }],
      ['game_admin_group_update', { p_event: 'demo', p_group_id: 'A', p_name: 'x', p_color: '#112233' }],
      ['game_admin_snapshot', { p_event: 'demo' }],
      ['game_admin_set_positions', { p_event: 'demo', p_positions: [{ x: 0.5, y: 0.5 }] }],
      ['game_admin_restore', { p_event: 'demo', p_snapshot_id: 1, p_confirm: 'RESTORE' }],
    ];
    const bad = [players[0].join_token, 'a'.repeat(64), '', null, 'short'];
    for (const [fn, args] of adminCalls) {
      for (const tok of bad) {
        const r = await h.rpc(fn, { p_token: tok, ...args });
        assert.equal(r.ok, false, `${fn} with ${String(tok).slice(0, 8)}`);
        assert.equal(r.error, 'UNAUTHORIZED');
      }
    }
    assert.equal((await h.rpc('game_state', { p_event: 'demo' })).claimed, 0);
    await h.close();
  });

  test('admin login: wrong passcode rejected; lock-out after repeated failures', async () => {
    const { h } = await setup();
    assert.equal((await h.rpc('game_admin_login', { p_passcode: 'wrong-wrong-wrong' })).error, 'BAD_PASSCODE');
    for (let i = 0; i < 8; i++) await h.rpc('game_admin_login', { p_passcode: 'nope-nope-' + i });
    const locked = await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE });
    assert.equal(locked.error, 'LOCKED');
    // an already-issued admin session keeps working
    assert.equal((await h.rpc('game_admin_events', { p_token: h.adminToken })).ok, true);
    await h.close();
  });

  test('logout invalidates the admin session', async () => {
    const { h } = await setup();
    await h.rpc('game_admin_logout', { p_token: h.adminToken });
    assert.equal((await h.rpc('game_admin_events', { p_token: h.adminToken })).error, 'UNAUTHORIZED');
    await h.close();
  });

  test('admin tables are not reachable through the public schema surface', async () => {
    const { h } = await setup();
    // only game_* functions exist in public; no table of ours lives there
    const { rows } = await h.db.query(`select count(*)::int n from pg_tables where schemaname='public'`);
    assert.equal(rows[0].n, 0);
    const { rows: rls } = await h.db.query(`select count(*)::int n from pg_tables where schemaname='game' and not rowsecurity`);
    assert.equal(rls[0].n, 0, 'RLS must be enabled on every game.* table');
    await h.close();
  });

  test('player state is private to the token holder and includes only their own QR', async () => {
    const { h, players, pieces } = await setup();
    const a = players[0];
    const ps = await h.rpc('game_player_state', { p_join_token: a.join_token });
    assert.equal(ps.ok, true);
    const mine = pieces.find((p) => p.holder_seq === a.seq);
    assert.equal(ps.my_piece.qr_token, mine.qr_token);
    const s = JSON.stringify(ps);
    for (const p of pieces.filter((x) => x.holder_seq !== a.seq)) assert.ok(!s.includes(p.qr_token) && !s.includes(p.short_code));
    for (const p of players.filter((x) => x.seq !== a.seq)) assert.ok(!s.includes(p.join_token));
    await h.close();
  });
});

describe('formal mode (configurable size)', () => {
  const mkRoster = (sizes) => {
    const groups = sizes.map((_, i) => ({ id: String.fromCharCode(65 + i), name: `Group ${String.fromCharCode(65 + i)}`, color: '#D5AC70' }));
    const roster = [];
    sizes.forEach((n, gi) => { for (let i = 0; i < n; i++) roster.push({ name: `P ${roster.length + 1}`, group: groups[gi].id }); });
    return { groups, roster };
  };
  async function formal(sizes, seed = 'formal') {
    const h = await createDb();
    await h.db.query(`select game.set_admin_passcode($1)`, [DEV_PASSCODE]);
    h.adminToken = (await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE })).token;
    const { groups, roster } = mkRoster(sizes);
    const res = await h.rpc('game_admin_init_formal', {
      p_token: h.adminToken, p_groups: groups, p_roster: roster,
      p_positions: layoutSeeds(roster.length, seed), p_seed: seed, p_confirm: 'INIT', p_name: 'Formal',
    });
    return { h, res, roster };
  }

  for (const sizes of [[7, 7, 7, 7], [5, 5, 5, 5, 5, 5, 5, 5, 5], [3, 4, 5, 2, 6], [2, 2]]) {
    const total = sizes.reduce((a, b) => a + b, 0);
    test(`${sizes.length} groups / ${total} participants: valid assignment and full completion`, async () => {
      const { h, res } = await formal(sizes);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.validation.ok, true);
      const ov = await h.rpc('game_admin_overview', { p_token: h.adminToken, p_event: 'formal' });
      assert.equal(ov.pieces.length, total);
      assert.equal(new Set(ov.pieces.map((p) => p.no)).size, total);
      assert.equal(new Set(ov.pieces.map((p) => p.qr_token)).size, total);
      // formal rule: a piece is never owned by its holder's group; every group owns |group| pieces
      for (const p of ov.pieces) assert.notEqual(p.owner_group, p.holder_group);
      sizes.forEach((n, i) => {
        const g = String.fromCharCode(65 + i);
        assert.equal(ov.pieces.filter((p) => p.owner_group === g).length, n);
      });
      await h.rpc('game_admin_set_status', { p_token: h.adminToken, p_event: 'formal', p_status: 'running' });
      const gen = ov.state.generation;
      let ok = 0, last;
      for (const piece of ov.pieces) {
        const claimer = ov.participants.find((p) => p.group === piece.owner_group);
        last = await h.rpc('game_claim', { p_join_token: claimer.join_token, p_code: piece.qr_token, p_request_id: rid(), p_generation: gen });
        if (last.outcome === 'success') ok++;
      }
      assert.equal(ok, total, 'one valid claim per piece');
      assert.equal(last.completed, true);
      assert.equal((await h.rpc('game_state', { p_event: 'formal' })).status, 'completed');
      await h.close();
    });
  }

  test('impossible configuration (a group larger than half) is refused with a clear error', async () => {
    const { groups, roster } = mkRoster([3, 1]);
    const h = await createDb();
    await h.db.query(`select game.set_admin_passcode($1)`, [DEV_PASSCODE]);
    h.adminToken = (await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE })).token;
    await assert.rejects(
      h.rpc('game_admin_init_formal', { p_token: h.adminToken, p_groups: groups, p_roster: roster,
        p_positions: layoutSeeds(4, 's'), p_seed: 's', p_confirm: 'INIT', p_name: 'x' }),
      /INFEASIBLE/);
    await h.close();
  });

  test('roster referencing an unknown group, or a wrong positions count, is refused', async () => {
    const h = await createDb();
    await h.db.query(`select game.set_admin_passcode($1)`, [DEV_PASSCODE]);
    h.adminToken = (await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE })).token;
    const groups = [{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }];
    await assert.rejects(h.rpc('game_admin_init_formal', { p_token: h.adminToken, p_groups: groups,
      p_roster: [{ name: 'x', group: 'A' }, { name: 'y', group: 'Z' }], p_positions: layoutSeeds(2, 's'), p_seed: 's', p_confirm: 'INIT' }), /unknown group/);
    await assert.rejects(h.rpc('game_admin_init_formal', { p_token: h.adminToken, p_groups: groups,
      p_roster: [{ name: 'x', group: 'A' }, { name: 'y', group: 'B' }], p_positions: layoutSeeds(3, 's'), p_seed: 's', p_confirm: 'INIT' }), /positions count/);
    await h.close();
  });

  test('init requires the typed confirmation', async () => {
    const h = await createDb();
    await h.db.query(`select game.set_admin_passcode($1)`, [DEV_PASSCODE]);
    h.adminToken = (await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE })).token;
    const r = await h.rpc('game_admin_init_demo', { p_token: h.adminToken, p_seed: 'x', p_confirm: 'nope' });
    assert.equal(r.error, 'CONFIRM_REQUIRED');
    await h.close();
  });
});

describe('host console: manual intervention', () => {
  test('claim_for: host lights a piece on behalf of a player; recorded + audited; cannot double-claim', async () => {
    const { h, pieces, rightPlayer, players } = await setup();
    await h.start();
    const piece = pieces[0];
    const who = rightPlayer(piece);
    const st = await h.rpc('game_admin_claim_for', { p_token: h.adminToken, p_event: 'demo', p_piece_no: piece.no, p_player_seq: who.seq, p_note: 'scan did not show' });
    assert.equal(st.ok, true);
    assert.equal(st.claimed, 1);
    assert.equal(st.group_mismatch, false);
    const dup = await h.rpc('game_admin_claim_for', { p_token: h.adminToken, p_event: 'demo', p_piece_no: piece.no, p_player_seq: who.seq });
    assert.equal(dup.error, 'ALREADY_CLAIMED');
    const ov = await h.overview();
    const row = ov.claims.find((c) => c.outcome === 'admin_claim');
    assert.equal(row.scanner_seq, who.seq);
    assert.equal(row.detail.note, 'scan did not show');
    assert.ok(ov.audit.some((a) => a.action === 'claim_for'));
    // the player's own page shows it in their history and their group progress
    const ps = await h.rpc('game_player_state', { p_join_token: who.join_token });
    assert.equal(ps.history[0].outcome, 'admin_claim');
    assert.equal(ps.group_progress.claimed, 1);
    // a group mismatch is allowed (host override) but reported
    const other = pieces[1];
    const wrong = players.find((p) => p.group !== other.owner_group && p.seq !== other.holder_seq);
    const st2 = await h.rpc('game_admin_claim_for', { p_token: h.adminToken, p_event: 'demo', p_piece_no: other.no, p_player_seq: wrong.seq });
    assert.equal(st2.group_mismatch, true);
    assert.equal(st2.claimed, 2);
    await h.close();
  });

  test('claim_for completes the game when it lights the last piece, even from the lobby', async () => {
    const { h, pieces, players } = await setup();
    for (const p of pieces) {
      const who = players.find((x) => x.group === p.owner_group);
      await h.rpc('game_admin_claim_for', { p_token: h.adminToken, p_event: 'demo', p_piece_no: p.no, p_player_seq: who.seq });
    }
    const st = await h.rpc('game_state', { p_event: 'demo' });
    assert.equal(st.status, 'completed');
    assert.equal(st.claimed, st.total);
    await h.close();
  });

  test('regen_join: the old personal link dies, the new one works and keeps the player\'s history', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    await h.start();
    const me = rightPlayer(pieces[0]);
    await claim(me, pieces[0]);
    const r = await h.rpc('game_admin_regen_join', { p_token: h.adminToken, p_event: 'demo', p_seq: me.seq });
    assert.equal(r.ok, true);
    assert.notEqual(r.join_token, me.join_token);
    assert.equal((await h.rpc('game_player_state', { p_join_token: me.join_token })).error, 'UNAUTHORIZED');
    const ps = await h.rpc('game_player_state', { p_join_token: r.join_token });
    assert.equal(ps.ok, true);
    assert.equal(ps.history[0].outcome, 'success');
    assert.equal((await h.rpc('game_admin_regen_join', { p_token: h.adminToken, p_event: 'demo', p_seq: 99 })).error, 'NO_PARTICIPANT');
    await h.close();
  });

  test('regen_qr: old QR + short code stop working, new ones work, scan state is kept', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    await h.start();
    const piece = pieces[0];
    const r = await h.rpc('game_admin_regen_qr', { p_token: h.adminToken, p_event: 'demo', p_piece_no: piece.no });
    assert.equal(r.ok, true);
    assert.equal((await claim(rightPlayer(piece), piece)).outcome, 'invalid_code');             // old QR
    assert.equal((await claim(rightPlayer(piece), piece, { code: piece.short_code })).outcome, 'invalid_code'); // old short code
    const ov = await h.overview();
    const fresh = ov.pieces.find((p) => p.no === piece.no);
    assert.notEqual(fresh.qr_token, piece.qr_token);
    assert.notEqual(fresh.short_code, piece.short_code);
    assert.equal((await claim(rightPlayer(piece), fresh)).outcome, 'success');
    assert.equal(ov.validation.ok, true);
    await h.close();
  });

  test('screen control: banner / spotlight / timer / preview / replay are stored, audited, and cleared by reset', async () => {
    const { h } = await setup();
    const call = (action, payload) => h.rpc('game_admin_screen', { p_token: h.adminToken, p_event: 'demo', p_action: action, p_payload: payload || {} });
    let st = await call('banner', { text: '请回到座位', seconds: 30 });
    assert.equal(st.screen.banner.text, '请回到座位');
    assert.ok(Date.parse(st.screen.banner.until) > Date.now());
    st = await call('spotlight', { piece_no: 3 });
    assert.equal(st.screen.spotlight.piece_no, 3);
    assert.equal((await call('spotlight', { piece_no: 99 })).error, 'NO_PIECE');
    st = await call('timer', { label: 'Lost', minutes: 10 });
    assert.equal(st.screen.timer.total_s, 600);
    st = await call('preview', { on: true });
    assert.equal(st.screen.preview, true);
    assert.equal(st.claimed, 0, 'preview must never change real progress');
    const r1 = (await call('replay')).screen.replay, r2 = (await call('replay')).screen.replay;
    assert.equal(r2, r1 + 1);
    assert.equal((await call('banner', { text: '   ' })).error, 'BAD_TEXT');
    assert.equal((await call('explode')).error, 'BAD_ACTION');
    st = await call('clear_banner'); assert.equal(st.screen.banner, undefined);
    st = await call('clear_timer'); assert.equal(st.screen.timer, undefined);
    assert.ok((await h.overview()).audit.some((a) => a.action === 'screen_banner'));
    // public state carries the screen block, reset wipes it
    assert.equal((await h.rpc('game_state', { p_event: 'demo' })).screen.preview, true);
    await h.rpc('game_admin_reset', { p_token: h.adminToken, p_event: 'demo', p_confirm: 'RESET' });
    assert.deepEqual((await h.rpc('game_state', { p_event: 'demo' })).screen, {});
    await h.close();
  });

  test('snapshots: reset takes one automatically and it can restore the pieces (undo)', async () => {
    const { h, pieces, claim, rightPlayer, players } = await setup();
    await h.start();
    await claim(rightPlayer(pieces[0]), pieces[0]);
    await claim(rightPlayer(pieces[1]), pieces[1]);
    await h.rpc('game_admin_reset', { p_token: h.adminToken, p_event: 'demo', p_confirm: 'RESET' });
    let ov = await h.overview();
    assert.equal(ov.state.claimed, 0);
    const snap = ov.snapshots.find((s) => s.reason.includes('before reset'));
    assert.ok(snap && snap.claimed === 2);
    assert.equal((await h.rpc('game_admin_restore', { p_token: h.adminToken, p_event: 'demo', p_snapshot_id: snap.id, p_confirm: 'no' })).error, 'CONFIRM_REQUIRED');
    const st = await h.rpc('game_admin_restore', { p_token: h.adminToken, p_event: 'demo', p_snapshot_id: snap.id, p_confirm: 'RESTORE' });
    assert.equal(st.claimed, 2);
    assert.equal(st.status, 'paused', 'restored games come back paused so the host decides when to resume');
    ov = await h.overview();
    assert.deepEqual(ov.pieces.filter((p) => p.status === 'claimed').map((p) => p.no).sort(), [pieces[0].no, pieces[1].no].sort());
    assert.ok(ov.snapshots.some((s) => s.reason.includes('before restore')), 'a safety snapshot of the pre-restore state is kept');
    assert.ok(ov.audit.some((a) => a.action === 'restore_snapshot'));
    // after resuming, play continues normally in the new generation
    await h.start();
    const third = pieces[2];
    const gen = ov.state.generation;
    assert.equal((await h.rpc('game_claim', { p_join_token: rightPlayer(third).join_token, p_code: third.qr_token, p_request_id: rid(), p_generation: gen })).outcome, 'success');
    assert.equal((await h.rpc('game_admin_restore', { p_token: h.adminToken, p_event: 'demo', p_snapshot_id: 999999, p_confirm: 'RESTORE' })).error, 'NO_SNAPSHOT');
    assert.ok(players.length === 5);
    await h.close();
  });

  test('set_positions: moves piece seeds for a different painting without touching tokens or progress', async () => {
    const { h, pieces, claim, rightPlayer } = await setup();
    await h.start();
    await claim(rightPlayer(pieces[0]), pieces[0]);
    const before = await h.overview();
    const pos = [0.51, 0.12, 0.22, 0.52, 0.46, 0.7, 0.64, 0.44, 0.86, 0.5];
    const wanted = Array.from({ length: 5 }, (_, i) => ({ x: pos[i * 2], y: pos[i * 2 + 1] }));
    const st = await h.rpc('game_admin_set_positions', { p_token: h.adminToken, p_event: 'demo', p_positions: wanted });
    assert.equal(st.ok, true);
    assert.equal(st.claimed, 1, 'progress untouched');
    const after = await h.overview();
    for (let i = 0; i < 5; i++) {
      const p = after.pieces.find((x) => x.no === i + 1);
      assert.equal(Number(p.x), wanted[i].x); assert.equal(Number(p.y), wanted[i].y);
    }
    assert.deepEqual(after.pieces.map((p) => p.qr_token), before.pieces.map((p) => p.qr_token), 'QR tokens unchanged');
    assert.deepEqual(after.participants.map((p) => p.join_token), before.participants.map((p) => p.join_token), 'join links unchanged');
    assert.equal(after.validation.ok, true);
    // validation
    const bad = (positions) => h.rpc('game_admin_set_positions', { p_token: h.adminToken, p_event: 'demo', p_positions: positions });
    assert.equal((await bad(wanted.slice(0, 3))).error, 'BAD_POSITIONS');
    assert.equal((await bad(wanted.map((p, i) => (i === 2 ? { x: 1.5, y: 0.2 } : p)))).error, 'BAD_POSITIONS');
    assert.equal((await bad(wanted.map((p, i) => (i === 1 ? { x: 0.3 } : p)))).error, 'BAD_POSITIONS');
    assert.ok(after.audit.some((a) => a.action === 'set_positions'));
    await h.close();
  });

  test('change_passcode: needs the old passcode, rejects weak ones, signs everyone out', async () => {
    const { h } = await setup();
    const NEW = 'a-brand-new-passcode-42';
    assert.equal((await h.rpc('game_admin_change_passcode', { p_token: h.adminToken, p_old: 'wrong-wrong-wrong', p_new: NEW })).error, 'BAD_PASSCODE');
    assert.equal((await h.rpc('game_admin_change_passcode', { p_token: h.adminToken, p_old: DEV_PASSCODE, p_new: 'short' })).error, 'WEAK_PASSCODE');
    assert.equal((await h.rpc('game_admin_change_passcode', { p_token: 'nope'.repeat(8), p_old: DEV_PASSCODE, p_new: NEW })).error, 'UNAUTHORIZED');
    assert.equal((await h.rpc('game_admin_change_passcode', { p_token: h.adminToken, p_old: DEV_PASSCODE, p_new: NEW })).ok, true);
    assert.equal((await h.rpc('game_admin_events', { p_token: h.adminToken })).error, 'UNAUTHORIZED', 'old session is gone');
    assert.equal((await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE })).error, 'BAD_PASSCODE');
    assert.equal((await h.rpc('game_admin_login', { p_passcode: NEW })).ok, true);
    await h.close();
  });

  test('group rename/recolour is validated and audited; presence + health appear in the overview', async () => {
    const { h, players } = await setup();
    await h.start();
    assert.equal((await h.rpc('game_admin_group_update', { p_token: h.adminToken, p_event: 'demo', p_group_id: 'A', p_name: '红', p_color: 'red' })).error, 'BAD_INPUT');
    assert.equal((await h.rpc('game_admin_group_update', { p_token: h.adminToken, p_event: 'demo', p_group_id: 'Z', p_name: '红', p_color: '#AA0000' })).error, 'NO_GROUP');
    assert.equal((await h.rpc('game_admin_group_update', { p_token: h.adminToken, p_event: 'demo', p_group_id: 'A', p_name: '红组', p_color: '#AA0000' })).ok, true);
    assert.equal((await h.rpc('game_state', { p_event: 'demo' })).groups.find((g) => g.id === 'A').name, '红组');
    // presence: before any poll nobody is online; after a player polls, they are
    let ov = await h.overview();
    assert.equal(ov.health.online_players, 0);
    await h.rpc('game_player_state', { p_join_token: players[0].join_token });
    ov = await h.overview();
    assert.equal(ov.health.online_players, 1);
    assert.ok(ov.participants[0].age_s <= 5);
    assert.equal(ov.health.total_players, 5);
    // health counts scan outcomes of the last minutes
    await h.rpc('game_claim', { p_join_token: players[0].join_token, p_code: 'nonsense', p_request_id: rid(), p_generation: ov.state.generation });
    ov = await h.overview();
    assert.equal(ov.health.outcomes_10m.invalid_code, 1);
    // manual snapshot
    assert.equal((await h.rpc('game_admin_snapshot', { p_token: h.adminToken, p_event: 'demo', p_reason: 'before the finale' })).ok, true);
    assert.ok((await h.overview()).snapshots.some((s) => s.reason === 'before the finale'));
    await h.close();
  });
});

describe('host spotlight + player guidance', () => {
  test('spotlight lasts 5 s by default, can be asked for 2-120 s', async () => {
    const { h } = await setup();
    const spot = async (payload) => (await h.rpc('game_admin_screen', { p_token: h.adminToken, p_event: 'demo', p_action: 'spotlight', p_payload: payload })).screen.spotlight;
    const secs = (s) => (Date.parse(s.until) - Date.now()) / 1000;
    const d = secs(await spot({ piece_no: 2 }));
    assert.ok(d > 3 && d <= 5.5, 'default is about 5 s, got ' + d);
    assert.ok(Math.abs(secs(await spot({ piece_no: 2, seconds: 20 })) - 20) < 2);
    assert.ok(secs(await spot({ piece_no: 2, seconds: 9999 })) <= 121, 'capped at 120 s');
    assert.ok(secs(await spot({ piece_no: 2, seconds: 0 })) >= 1 && secs(await spot({ piece_no: 2, seconds: 0 })) <= 3, 'floor of 2 s');
    await h.close();
  });

  test('claim replies say how many pieces the group still needs and who already claimed', async () => {
    const { h, pieces, byGroup, claim } = await setup();
    await h.start();
    const mine = pieces.filter((p) => p.owner_group === 'A');           // group A owns exactly as many pieces as it has members
    assert.equal(mine.length, byGroup('A').length);
    const [a1, a2] = byGroup('A');
    const first = await claim(a1, mine[0]);
    assert.equal(first.outcome, 'success');
    assert.equal(first.group_left, mine.length - 1);
    const again = await claim(a2, mine[0]);
    assert.equal(again.outcome, 'already_claimed');
    assert.equal(again.claimed_by_name, a1.name);
    assert.equal(again.group_left, mine.length - 1);
    const last = await claim(a2, mine[1]);
    assert.equal(last.group_left, 0);
    const done = await claim(a1, mine[1]);
    assert.equal(done.outcome, 'already_claimed');
    assert.equal(done.group_left, 0, 'group is complete: the phone can say "no need to scan any more"');
    // demo mode shows which group needs a wrong-group piece; other groups' pieces are never claimable
    const other = pieces.find((p) => p.owner_group !== 'A' && p.holder_seq !== a1.seq);
    const wrong = await claim(a1, other);
    assert.equal(wrong.outcome, 'wrong_group');
    assert.equal(wrong.owner_group, other.owner_group);
    await h.close();
  });

  test('player state lists EVERY piece the group still needs and shrinks as they are claimed', async () => {
    const { h, pieces, byGroup, claim, players } = await setup();
    await h.start();
    const [a1] = byGroup('A');
    const mine = pieces.filter((p) => p.owner_group === 'A');
    let ps = await h.rpc('game_player_state', { p_join_token: a1.join_token });
    assert.equal(ps.targets.length, mine.length);
    const holders = new Set(mine.map((p) => players.find((x) => x.seq === p.holder_seq).name));
    assert.deepEqual(new Set(ps.targets.map((t) => t.name)), holders);
    assert.ok(ps.targets.every((t) => t.group !== 'A'), 'never a member of the own group');
    await claim(a1, mine[0]);
    ps = await h.rpc('game_player_state', { p_join_token: a1.join_token });
    assert.equal(ps.targets.length, mine.length - 1);
    await claim(a1, mine[1]);
    ps = await h.rpc('game_player_state', { p_join_token: a1.join_token });
    assert.deepEqual(ps.targets, [], 'all found');
    // hidden when the host turns the hints off (formal events)
    await h.rpc('game_admin_set_config', { p_token: h.adminToken, p_event: 'demo', p_show_names: true, p_show_targets: false });
    ps = await h.rpc('game_player_state', { p_join_token: a1.join_token });
    assert.equal(ps.targets, null);
    await h.close();
  });
});

describe('screen heartbeat', () => {
  test('heartbeats appear in the admin overview with version info', async () => {
    const { h } = await setup();
    await h.rpc('game_screen_heartbeat', { p_event: 'demo', p_screen_id: 'screen-abc123', p_version: 7, p_lit: 2, p_net: 'ok', p_ua: 'test' });
    const ov = await h.overview();
    assert.equal(ov.screens.length, 1);
    assert.equal(ov.screens[0].screen_id, 'screen-abc123');
    assert.equal(ov.screens[0].seen_version, 7);
    await h.close();
  });
});
