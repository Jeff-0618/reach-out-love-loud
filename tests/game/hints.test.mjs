// Staged hints ("提示"): the host opens "who should I look for" for every player one step at a time (card number, then name).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, DEV_PASSCODE } from '../../dev/db.mjs';
import { layoutSeeds } from '../../game/assets/js/layout.mjs';
import { cardCodes } from '../../game/assets/js/cardcode.mjs';

const letter = (i) => String.fromCharCode(65 + i);
const SIZES_45 = [8, 8, 8, 7, 7, 7];

async function formal45(h, roster) {
  await h.db.query(`select game.set_admin_passcode($1)`, [DEV_PASSCODE]);
  const token = (await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE })).token;
  const groups = SIZES_45.map((_, i) => ({ id: letter(i), name: `${letter(i)} 组`, color: '#D5AC70' }));
  const r = roster || (() => { const x = []; SIZES_45.forEach((n, gi) => { for (let i = 0; i < n; i++) x.push({ group: letter(gi) }); }); return x; })();
  const init = await h.rpc('game_admin_init_formal', { p_token: token, p_groups: groups, p_roster: r, p_positions: layoutSeeds(45, 'hh'), p_seed: 'hh', p_confirm: 'INIT', p_name: 'Formal' });
  assert.equal(init.ok, true);
  return token;
}
const overview = (h, token) => h.rpc('game_admin_overview', { p_token: token, p_event: 'formal' });
const phone = (h, p) => h.rpc('game_player_state', { p_join_token: p.join_token });
const setHints = (h, token, code, name) => h.rpc('game_admin_set_hints', { p_token: token, p_event: 'formal', p_code: code, p_name: name });

test('nothing is shown on a phone until the host opens a step; each step is independent', async () => {
  const h = await createDb();
  const token = await formal45(h);
  const ov = await overview(h, token);
  const me = ov.participants.find((p) => p.seq === 2);
  assert.equal((await phone(h, me)).hint, null, 'closed by default');

  assert.equal((await setHints(h, token, true, false)).ok, true);
  const s1 = (await phone(h, me)).hint;
  assert.match(s1.code, /^[A-F][1-8]$/);
  assert.equal(s1.name, null, 'step 2 is still closed');
  assert.equal(s1.name_pending, false);
  assert.equal(s1.group.id, s1.code[0]);

  assert.equal((await setHints(h, token, true, true)).ok, true);
  const s2 = (await phone(h, me)).hint;
  assert.equal(s2.code, s1.code);
  assert.equal(s2.name_pending, true, 'the target has not entered a name yet');
  assert.equal(s2.name, null);

  // the name step alone (without the number) is allowed too
  await setHints(h, token, false, true);
  const s3 = (await phone(h, me)).hint;
  assert.equal(s3.code, null); assert.equal(s3.group, null);

  assert.equal((await setHints(h, token, false, false)).ok, true);
  assert.equal((await phone(h, me)).hint, null, 'closing it hides everything again');
  await h.close();
});

test('the number on the phone is the printed card number of the person to find, for every one of the 45 players', async () => {
  const h = await createDb();
  const token = await formal45(h);
  await setHints(h, token, true, false);
  const ov = await overview(h, token);
  const codes = cardCodes(ov.participants);
  const bySeq = new Map(ov.participants.map((p) => [p.seq, p]));
  for (const p of ov.participants) {
    const st = await phone(h, p);
    assert.equal(st.hint.code, codes.get(p.target_seq), `seat ${p.seq} (${codes.get(p.seq)}) should be told ${codes.get(p.target_seq)}`);
    assert.notEqual(bySeq.get(p.target_seq).group, p.group, 'always somebody from another group');
  }
  await h.close();
});

test('the name is always the target\'s CURRENT name: pre-entered, typed by the player on the day, or edited by the host', async () => {
  const h = await createDb();
  const token = await formal45(h);
  await setHints(h, token, true, true);
  let ov = await overview(h, token);
  const seeker = ov.participants.find((p) => p.seq === 1);
  const target = ov.participants.find((p) => p.seq === seeker.target_seq);

  assert.equal((await phone(h, seeker)).hint.name_pending, true);
  // the target types their own name on their phone
  assert.equal((await h.rpc('game_set_name', { p_join_token: target.join_token, p_name: 'Mary' })).ok, true);
  let hint = (await phone(h, seeker)).hint;
  assert.equal(hint.name, 'Mary'); assert.equal(hint.name_pending, false);
  // the host corrects it later: the hint follows
  await h.rpc('game_admin_update_participant', { p_token: token, p_event: 'formal', p_seq: target.seq, p_name: 'Mary Tan', p_clue: null, p_age_band: null });
  assert.equal((await phone(h, seeker)).hint.name, 'Mary Tan');
  // and the host console sees the same pairing with the name filled in
  ov = await overview(h, token);
  assert.equal(ov.participants.find((p) => p.seq === target.seq).name, 'Mary Tan');
  assert.equal(ov.participants.find((p) => p.seq === target.seq).name_set, true);
  await h.close();
});

test('a name typed in beforehand shows at once, and is still the name if the player later keeps / changes it', async () => {
  const h = await createDb();
  const roster = []; SIZES_45.forEach((n, gi) => { for (let i = 0; i < n; i++) roster.push({ group: letter(gi), name: `Person ${letter(gi)}${i + 1}` }); });
  const token = await formal45(h, roster);
  await setHints(h, token, true, true);
  const ov = await overview(h, token);
  const codes = cardCodes(ov.participants);
  for (const p of ov.participants) {
    const hint = (await phone(h, p)).hint;
    assert.equal(hint.name, `Person ${codes.get(p.target_seq)}`);
    assert.equal(hint.name_pending, false);
  }
  const seeker = ov.participants[0], target = ov.participants.find((p) => p.seq === seeker.target_seq);
  assert.equal((await h.rpc('game_set_name', { p_join_token: target.join_token, p_name: 'Renamed' })).error, 'NAME_LOCKED');
  assert.equal((await phone(h, seeker)).hint.name, target.name);
  await h.close();
});

test('only the host can open hints; a bad event is refused; players never receive another player\'s secrets', async () => {
  const h = await createDb();
  const token = await formal45(h);
  assert.equal((await h.rpc('game_admin_set_hints', { p_token: 'x'.repeat(30), p_event: 'formal', p_code: true, p_name: true })).ok, false);
  assert.equal((await h.rpc('game_admin_set_hints', { p_token: token, p_event: 'nope', p_code: true, p_name: true })).error, 'NO_EVENT');
  await setHints(h, token, true, true);
  const ov = await overview(h, token);
  const st = await phone(h, ov.participants[0]);
  const text = JSON.stringify(st.hint);
  for (const p of ov.participants) assert.ok(!text.includes(p.join_token), 'no login token inside the hint');
  assert.deepEqual(Object.keys(st.hint).sort(), ['code', 'group', 'name', 'name_pending']);
  await h.close();
});

test('a reset closes the hints again (and keeps everything else); the host console reports the open steps', async () => {
  const h = await createDb();
  const token = await formal45(h);
  await setHints(h, token, true, true);
  let ov = await overview(h, token);
  assert.deepEqual(ov.config.hints, { code: true, name: true });
  assert.ok(ov.audit.some((a) => a.action === 'set_hints'), 'opening a hint is written to the audit log');

  const me = ov.participants[0];
  const r = await h.rpc('game_admin_reset', { p_token: token, p_event: 'formal', p_confirm: 'RESET', p_start: true });
  assert.equal(r.ok ?? true, true);
  ov = await overview(h, token);
  assert.equal(ov.config.hints, undefined, 'hints closed by the reset');
  assert.equal((await phone(h, me)).hint, null);
  assert.equal(ov.config.show_names, true, 'other settings are untouched');
  assert.equal(ov.state.status, 'running');
  // the pairing itself did not change
  assert.equal(ov.participants[0].target_seq, me.target_seq);
  await h.close();
});
