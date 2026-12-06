// The host console shows "A2 finds C7" with the SAME codes that are printed on the cards (group letter + number inside the group).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, DEV_PASSCODE } from '../../dev/db.mjs';
import { layoutSeeds } from '../../game/assets/js/layout.mjs';
import { cardCodes, printedSeatGroups, pairRows, PAIR_HEADER, PRINTED_GROUPS, PRINTED_LAST_SEAT, CARD_COLORS } from '../../game/assets/js/cardcode.mjs';

const letter = (i) => String.fromCharCode(65 + i);
const SIZES_45 = [8, 8, 8, 7, 7, 7];

test('printed seat layout: seats 1-50 never move; 51-55 are the new 7th group G', () => {
  const g45 = printedSeatGroups(45);
  assert.equal(g45.join(''), 'A'.repeat(8) + 'B'.repeat(8) + 'C'.repeat(8) + 'D'.repeat(7) + 'E'.repeat(7) + 'F'.repeat(7));
  const g50 = printedSeatGroups(50);
  assert.deepEqual(g50.slice(0, 45), g45, 'the first 45 seats are exactly what was printed');
  assert.deepEqual(g50.slice(45), ['D', 'E', 'F', 'A', 'B'], 'seats 46-50 are the printed top-up');
  assert.deepEqual('ABCDEF'.split('').map((x) => g50.filter((y) => y === x).length), [9, 9, 8, 8, 8, 8]);
  const g55 = printedSeatGroups(55);
  assert.deepEqual(g55.slice(0, 50), g50, 'adding seats 51-55 must not move any printed seat');
  assert.deepEqual(g55.slice(50), ['G', 'G', 'G', 'G', 'G']);
  assert.deepEqual(PRINTED_GROUPS.map((x) => g55.filter((y) => y === x).length), [9, 9, 8, 8, 8, 8, 5]);
  const codes = cardCodes(g55.map((group, i) => ({ seq: i + 1, group })));
  assert.deepEqual([46, 47, 48, 49, 50].map((s) => codes.get(s)), ['D8', 'E8', 'F8', 'A9', 'B9']);
  assert.deepEqual([51, 52, 53, 54, 55].map((s) => codes.get(s)), ['G1', 'G2', 'G3', 'G4', 'G5']);
  assert.equal(new Set(codes.values()).size, 55);
  for (let s = 1; s <= 50; s++) assert.equal(codes.get(s), cardCodes(g50.map((group, i) => ({ seq: i + 1, group }))).get(s), `seat ${s} keeps its printed code`);
  for (let n = 1; n <= 60; n++) assert.deepEqual(printedSeatGroups(n), printedSeatGroups(60).slice(0, n), 'a smaller head-count is a prefix of a bigger one');
  assert.deepEqual(Object.keys(CARD_COLORS), PRINTED_GROUPS, 'every group has a printed card colour');
  assert.equal(PRINTED_LAST_SEAT, 55);
});

test('a 55-seat / 7-group event on the printed layout: valid, every code unique, everybody finds somebody from another group exactly once', async () => {
  const h = await createDb();
  await h.db.query(`select game.set_admin_passcode($1)`, [DEV_PASSCODE]);
  const token = (await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE })).token;
  const groups = PRINTED_GROUPS.map((id) => ({ id, name: `${id} 组`, color: '#D5AC70' }));
  const roster = printedSeatGroups(55).map((group) => ({ group }));
  const init = await h.rpc('game_admin_init_formal', { p_token: token, p_groups: groups, p_roster: roster, p_positions: layoutSeeds(55, 'p55'), p_seed: 'p55', p_confirm: 'INIT', p_name: 'Formal' });
  assert.equal(init.ok, true);
  const ov = await h.rpc('game_admin_overview', { p_token: token, p_event: 'formal' });
  assert.equal(ov.participants.length, 55);
  const codes = cardCodes(ov.participants);
  assert.equal(new Set(codes.values()).size, 55);
  assert.deepEqual([46, 47, 48, 49, 50, 51, 55].map((s) => codes.get(s)), ['D8', 'E8', 'F8', 'A9', 'B9', 'G1', 'G5']);
  const bySeq = new Map(ov.participants.map((p) => [p.seq, p]));
  const targets = new Set();
  for (const p of ov.participants) { assert.notEqual(bySeq.get(p.target_seq).group, p.group); targets.add(p.target_seq); }
  assert.equal(targets.size, 55);
  // the pieces each group needs = the pieces the group's members must find (a group never needs its own pieces)
  const sizes = Object.fromEntries(PRINTED_GROUPS.map((x) => [x, ov.state.groups.find((g) => g.id === x).needed]));
  assert.equal(Object.values(sizes).reduce((a, b) => a + b, 0), 55);
  assert.equal(sizes.G, 5);
  await h.close();
});

test('the Excel list: card->card and name->name, sorted by group, one row per seat', () => {
  const ps = [
    { seq: 1, group: 'A', name: '小明', target_seq: 2 },
    { seq: 2, group: 'B', name: '小红', target_seq: 3 },
    { seq: 3, group: 'A', name: '玩家 3', target_seq: 2 },
  ];
  assert.equal(PAIR_HEADER.length, 8);
  assert.deepEqual(pairRows(ps, { A: 'A 组', B: 'B 组' }), [
    ['A1', '小明', 'A 组', 'B1', '小红', 'B 组', 'A 组 → B 组', 'A1 找 B1'],
    ['A2', '玩家 3', 'A 组', 'B1', '小红', 'B 组', 'A 组 → B 组', 'A2 找 B1'],
    ['B1', '小红', 'B 组', 'A2', '玩家 3', 'A 组', 'B 组 → A 组', 'B1 找 A2'],
  ]);
  assert.deepEqual(pairRows([{ seq: 1, group: 'A', name: 'x' }], {}), [['A1', 'x', 'A', '', '', '', '', '']], 'a seat that has nobody to find still gets a row');
  assert.deepEqual(pairRows(null), []);
});

test('card codes follow seat order inside each group (A1..A8, B1..B8, C1..C8, D1..D7, E1..E7, F1..F7)', () => {
  const ps = []; SIZES_45.forEach((n, gi) => { for (let i = 0; i < n; i++) ps.push({ seq: ps.length + 1, group: letter(gi) }); });
  const c = cardCodes(ps);
  assert.equal(c.get(1), 'A1'); assert.equal(c.get(2), 'A2'); assert.equal(c.get(8), 'A8');
  assert.equal(c.get(9), 'B1'); assert.equal(c.get(14), 'B6'); assert.equal(c.get(16), 'B8');
  assert.equal(c.get(20), 'C4'); assert.equal(c.get(25), 'D1'); assert.equal(c.get(31), 'D7');
  assert.equal(c.get(32), 'E1'); assert.equal(c.get(38), 'E7'); assert.equal(c.get(39), 'F1'); assert.equal(c.get(45), 'F7');
  assert.equal(new Set(c.values()).size, 45, 'every card code is unique');
  // input order must not matter
  assert.deepEqual([...cardCodes([...ps].reverse())], [...c]);
});

test('on a real formal event every seat has a unique code and every "who to find" resolves to another group\'s code', async () => {
  const h = await createDb();
  await h.db.query(`select game.set_admin_passcode($1)`, [DEV_PASSCODE]);
  const token = (await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE })).token;
  const groups = SIZES_45.map((_, i) => ({ id: letter(i), name: `${letter(i)} 组`, color: '#D5AC70' }));
  const roster = []; SIZES_45.forEach((n, gi) => { for (let i = 0; i < n; i++) roster.push({ group: letter(gi) }); });
  const init = await h.rpc('game_admin_init_formal', { p_token: token, p_groups: groups, p_roster: roster, p_positions: layoutSeeds(45, 'cc'), p_seed: 'cc', p_confirm: 'INIT', p_name: 'Formal' });
  assert.equal(init.ok, true);
  const ov = await h.rpc('game_admin_overview', { p_token: token, p_event: 'formal' });
  const c = cardCodes(ov.participants);
  assert.equal(new Set(c.values()).size, 45);
  const bySeq = new Map(ov.participants.map((p) => [p.seq, p]));
  const targets = new Set();
  for (const p of ov.participants) {
    assert.ok(p.target_seq, `seat ${p.seq} has someone to find`);
    assert.notEqual(bySeq.get(p.target_seq).group, p.group, 'a seat never has to find someone from its own group');
    assert.match(`${c.get(p.seq)} 找 ${c.get(p.target_seq)}`, /^[A-F]\d 找 [A-F]\d$/);
    targets.add(p.target_seq);
  }
  assert.equal(targets.size, 45, 'every card is somebody\'s target exactly once (nobody is left out, nobody is found twice)');
  await h.close();
});
