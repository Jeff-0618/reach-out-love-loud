import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLoginIdentity, printedCardCode } from '../../game/assets/js/login-identity.mjs';
import { createDb, DEV_PASSCODE } from '../../dev/db.mjs';
import { seatPlan } from '../../game/assets/js/cardcode.mjs';

test('scanning G1 replaces a remembered A2 directly and rejects delayed A2 responses', () => {
  const A2='a'.repeat(32),G1='b'.repeat(32),identity=createLoginIdentity(A2);
  const old=identity.capture();
  identity.adopt(G1);
  assert.equal(identity.token,G1);assert.equal(identity.isCurrent(old),false);
  const current=identity.capture();assert.equal(identity.isCurrent(current),true);
  identity.adopt(A2);assert.equal(identity.isCurrent(old),false,'even revisiting A2 must not accept an earlier A2 response');
});

test('an explicit QR replaces a tab identity; another tab cannot mutate the first tab identity', () => {
  const A2='a'.repeat(32),G1='b'.repeat(32),tab1=createLoginIdentity(G1),tab2=createLoginIdentity(A2);
  assert.equal(tab1.token,G1);tab2.adopt(G1);tab2.adopt(A2);assert.equal(tab1.token,G1);
  tab1.adopt(A2);assert.equal(tab1.token,A2);
  assert.equal(tab1.adopt('not-a-login-code'),false);assert.equal(tab1.token,A2);
  const request=tab1.capture();tab1.clear();assert.equal(tab1.isCurrent(request),false);
});

test('phone card labels match every printed card, including skipped seats and G1', () => {
  const plan=seatPlan({A:8,B:8,C:8,D:8,E:8,F:8,G:7});
  const byGroup={};for(const p of plan){byGroup[p.group]=(byGroup[p.group]||0)+1;assert.equal(printedCardCode(p.seat,p.group),p.group+byGroup[p.group]);}
  assert.equal(printedCardCode(2,'A'),'A2');assert.equal(printedCardCode(51,'G'),'G1');
});

test('only the first name saves, repeat delivery is idempotent, and resetting names preserves the entire game and printed cards', async () => {
  const h=await createDb();try{
    await h.db.query('select game.set_admin_passcode($1)',[DEV_PASSCODE]);
    const token=(await h.rpc('game_admin_login',{p_passcode:DEV_PASSCODE})).token;
    const plan=seatPlan({A:8,B:8,C:8,D:8,E:8,F:8,G:7});
    const init=await h.rpc('game_admin_init_formal',{p_token:token,p_confirm:'INIT',p_groups:[...'ABCDEFG'].map(id=>({id,name:id,color:'#D5AC70'})),p_roster:plan,p_positions:plan.map((_,i)=>({x:(i%10)/10,y:Math.floor(i/10)/6})),p_seed:'name-lock'});
    assert.equal(init.ok,true);
    let ov=await h.rpc('game_admin_overview',{p_token:token,p_event:'formal'});
    const p=ov.participants.find(p=>p.seq===51);
    const saved=await Promise.all(['First visitor','Somebody else'].map(p_name=>h.rpc('game_set_name',{p_join_token:p.join_token,p_name})));
    assert.equal(saved.filter(r=>r.ok).length,1);assert.equal(saved.filter(r=>r.error==='NAME_LOCKED').length,1);
    assert.equal((await h.rpc('game_set_name',{p_join_token:p.join_token,p_name:'First visitor'})).already_set,true);
    await h.rpc('game_admin_set_status',{p_token:token,p_event:'formal',p_status:'running'});
    const pc=ov.pieces[0];await h.rpc('game_admin_piece_action',{p_token:token,p_event:'formal',p_piece_no:pc.no,p_action:'force_claim'});
    const snapshot=async()=>({people:(await h.db.query('select id,event_id,seq,group_id,join_token,target_player_id,holder_piece_id,is_active from game.participants order by seq')).rows,pieces:(await h.db.query('select * from game.puzzle_pieces order by piece_no')).rows,keys:(await h.db.query('select * from game.seat_keys order by seat')).rows,claims:(await h.db.query('select * from game.claims order by id')).rows});
    const before=await snapshot(),state=(await h.rpc('game_state',{p_event:'formal'}));
    const reset=(await h.db.query("select game.reset_player_names((select id from game.events where slug='formal')) r")).rows[0].r;
    assert.equal(reset.reset_names,55);assert.deepEqual(await snapshot(),before);
    const after=await h.rpc('game_state',{p_event:'formal'});assert.equal(after.status,state.status);assert.equal(after.generation,state.generation);assert.equal(after.claimed,state.claimed);
    ov=await h.rpc('game_admin_overview',{p_token:token,p_event:'formal'});
    assert.ok(ov.participants.every(p=>!p.name_set&&p.name===`玩家（${p.seq}）`));
    assert.equal((await h.rpc('game_set_name',{p_join_token:p.join_token,p_name:'First visitor'})).ok,true);
    assert.equal((await h.rpc('game_set_name',{p_join_token:p.join_token,p_name:'Replacement'})).error,'NAME_LOCKED');
  }finally{await h.close();}
});
