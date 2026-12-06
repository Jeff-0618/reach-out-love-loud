// 55 seats / 7 groups (every group >= 7) on cards that were printed for 50 seats (A9 B9 C8 D8 E8 F8): the game uses only SOME printed cards
// (A9 and B9 stay in the drawer) and the 7th group G gets 7 NEW cards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, DEV_PASSCODE } from '../../dev/db.mjs';
import { layoutSeeds } from '../../game/assets/js/layout.mjs';
import { cardCodes, printedSeatGroups, seatPlan, unusedPrintedCards, PRINTED_GROUPS, PRINTED_CARDS } from '../../game/assets/js/cardcode.mjs';

const SIZES = { A: 8, B: 8, C: 8, D: 8, E: 8, F: 8, G: 7 };       // 55 seats, 7 groups, every group 7-8
const groups = PRINTED_GROUPS.map((id) => ({ id, name: `${id} 组`, color: '#D5AC70' }));
async function login(h) {
  await h.db.query(`select game.set_admin_passcode($1)`, [DEV_PASSCODE]);
  return (await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE })).token;
}

test('seat plan: every used card keeps its printed code; the unused printed cards are exactly the tail ones', () => {
  const plan = seatPlan(SIZES);
  assert.equal(plan.length, 55);
  assert.deepEqual(plan.map((p) => p.seat), [...plan.map((p) => p.seat)].sort((a, b) => a - b));
  assert.equal(new Set(plan.map((p) => p.seat)).size, 55);
  const codes = cardCodes(plan.map((p) => ({ seq: p.seat, group: p.group })));
  // the code of a seat in the plan == the code that seat has on paper (full printed layout, seats 1-50)
  const printed = cardCodes(printedSeatGroups(50).map((group, i) => ({ seq: i + 1, group })));
  for (const p of plan.filter((x) => x.seat <= 50)) assert.equal(codes.get(p.seat), printed.get(p.seat), `seat ${p.seat} must keep its printed code`);
  assert.deepEqual([1, 8, 9, 16, 17, 24, 25, 31, 46, 32, 38, 47, 39, 45, 48, 51, 57].map((s) => codes.get(s)), ['A1', 'A8', 'B1', 'B8', 'C1', 'C8', 'D1', 'D7', 'D8', 'E1', 'E7', 'E8', 'F1', 'F7', 'F8', 'G1', 'G7']);
  assert.deepEqual(unusedPrintedCards(plan).map((c) => c.code).sort(), ['A9', 'B9']);
  assert.deepEqual(unusedPrintedCards(plan).map((c) => c.seat).sort((a, b) => a - b), [49, 50]);
  assert.deepEqual(plan.map((p) => p.seat), [...Array.from({ length: 48 }, (_, i) => i + 1), ...Array.from({ length: 7 }, (_, i) => 51 + i)], 'seats 1-48, then the new G cards 51-57');
  const size = Object.fromEntries(PRINTED_GROUPS.map((g) => [g, plan.filter((p) => p.group === g).length]));
  assert.deepEqual(size, SIZES);
  assert.throws(() => seatPlan({ A: 10 }), /only 9 printed cards/);
  assert.throws(() => seatPlan({ G: 71 }), /at most 70/);
  // the old layout is still reproducible: a plan with the printed 50-seat sizes IS seats 1..50
  assert.deepEqual(seatPlan({ A: 9, B: 9, C: 8, D: 8, E: 8, F: 8 }).map((p) => p.seat), Array.from({ length: 50 }, (_, i) => i + 1));
  assert.equal(Object.values(PRINTED_CARDS).flat().length, 50);
});

test('55 seats with two printed cards skipped, real SQL: valid, QR keys = the permanent seat keys of exactly those seats', async () => {
  const h = await createDb();
  const token = await login(h);
  const keysBefore = (await h.db.query(`select seat, join_token, qr_token, short_code from game.seat_keys order by seat`)).rows;
  const plan = seatPlan(SIZES);
  const init = await h.rpc('game_admin_init_formal', { p_token: token, p_groups: groups, p_roster: plan, p_positions: layoutSeeds(55, 'p55'), p_seed: 'p55', p_confirm: 'INIT', p_name: 'Formal' });
  assert.equal(init.ok, true, JSON.stringify(init));
  const ov = await h.rpc('game_admin_overview', { p_token: token, p_event: 'formal' });
  assert.equal(ov.participants.length, 55);
  assert.deepEqual(ov.participants.map((p) => p.seq), plan.map((p) => p.seat), 'participant seq = the seat number of the card, gaps included');
  const keys = new Map(keysBefore.map((k) => [k.seat, k]));
  const q = (await h.db.query(`select p.seq, p.join_token, pc.qr_token, pc.short_code from game.participants p join game.puzzle_pieces pc on pc.id = p.holder_piece_id`)).rows;
  assert.equal(q.length, 55);
  for (const r of q) {
    assert.equal(r.join_token, keys.get(r.seq).join_token, `seat ${r.seq}: login QR is the printed one`);
    assert.equal(r.qr_token, keys.get(r.seq).qr_token, `seat ${r.seq}: puzzle QR is the printed one`);
    assert.equal(r.short_code, keys.get(r.seq).short_code);
  }
  // seats that are NOT in the game are not in the database as players at all
  for (const s of [49, 50]) assert.ok(!ov.participants.find((p) => p.seq === s), `seat ${s} is not a player`);
  // every seat finds a seat of the game, nobody finds somebody of their own group, everybody is found exactly once
  const bySeq = new Map(ov.participants.map((p) => [p.seq, p]));
  const targets = new Set();
  for (const p of ov.participants) { const t = bySeq.get(p.target_seq); assert.ok(t, `seat ${p.seq} must find an existing player`); assert.notEqual(t.group, p.group); targets.add(p.target_seq); }
  assert.equal(targets.size, 55);
  assert.deepEqual(Object.fromEntries(PRINTED_GROUPS.map((x) => [x, ov.state.groups.find((g) => g.id === x).needed])), SIZES);
  const keysAfter = (await h.db.query(`select seat, join_token, qr_token, short_code from game.seat_keys order by seat`)).rows;
  assert.deepEqual(keysAfter, keysBefore, 'initialising an event never changes a seat key');
  await h.close();
});

test('a roster without "seat" and the same roster with seat 1..N build the identical event (the old behaviour is unchanged)', async () => {
  const sizes = [8, 8, 8, 7, 7, 7];
  const plain = printedSeatGroups(45).map((group) => ({ group }));
  const named = printedSeatGroups(45).map((group, i) => ({ group, seat: i + 1 }));
  const out = [];
  for (const roster of [plain, named]) {
    const h = await createDb();
    const token = await login(h);
    const init = await h.rpc('game_admin_init_formal', { p_token: token, p_groups: groups.slice(0, 6), p_roster: roster, p_positions: layoutSeeds(45, 'same'), p_seed: 'same', p_confirm: 'INIT', p_name: 'Formal' });
    assert.equal(init.ok, true);
    const ov = await h.rpc('game_admin_overview', { p_token: token, p_event: 'formal' });
    out.push(ov.participants.map((p) => [p.seq, p.group, p.target_seq, p.holder_piece_no].join(':')).join('|'));
    await h.close();
  }
  assert.equal(out[0], out[1]);
  assert.equal(sizes.reduce((a, b) => a + b, 0), 45);
});

test('bad seat lists are rejected', async () => {
  const h = await createDb();
  const token = await login(h);
  const run = (roster) => h.rpc('game_admin_init_formal', { p_token: token, p_groups: groups, p_roster: roster, p_positions: layoutSeeds(roster.length, 'bad'), p_seed: 'bad', p_confirm: 'INIT', p_name: 'Formal' });
  const base = [{ group: 'A', seat: 1 }, { group: 'B', seat: 2 }, { group: 'C', seat: 3 }, { group: 'D', seat: 4 }, { group: 'A', seat: 5 }, { group: 'B', seat: 6 }];
  await assert.rejects(() => run(base.map((r, i) => (i === 3 ? { group: r.group } : r))), /every roster entry needs a seat/);
  await assert.rejects(() => run(base.map((r, i) => (i === 3 ? { ...r, seat: 2 } : r))), /strictly increasing/);
  await assert.rejects(() => run(base.map((r, i) => ({ ...r, seat: 400 + i }))), /<= 400|every roster entry/);
  assert.equal((await run(base)).ok, true);
  await h.close();
});
