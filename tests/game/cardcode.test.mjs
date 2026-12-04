// The host console shows "A2 finds C7" with the SAME codes that are printed on the cards (group letter + number inside the group).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, DEV_PASSCODE } from '../../dev/db.mjs';
import { layoutSeeds } from '../../game/assets/js/layout.mjs';
import { cardCodes } from '../../game/assets/js/cardcode.mjs';

const letter = (i) => String.fromCharCode(65 + i);
const SIZES_45 = [8, 8, 8, 7, 7, 7];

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
