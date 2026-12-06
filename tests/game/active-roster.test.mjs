import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createDb,DEV_PASSCODE} from '../../dev/db.mjs';
import {layoutSeeds} from '../../game/assets/js/layout.mjs';
import {seatPlan,cardCodes} from '../../game/assets/js/cardcode.mjs';

const SIZES={A:8,B:8,C:8,D:8,E:8,F:8,G:7};
const PLAN=seatPlan(SIZES);
const RESERVE=[24,46,47]; // C8/D8/E8; A8 is the on-floor staff member, all 51 named friends keep their printed seat.
const ACTIVE=PLAN.map(p=>p.seat).filter(s=>!RESERVE.includes(s));
async function fixture(){
 const h=await createDb();
 await h.db.query('select game.set_admin_passcode($1)',[DEV_PASSCODE]);
 h.token=(await h.rpc('game_admin_login',{p_passcode:DEV_PASSCODE})).token;
 const init=await h.rpc('game_admin_init_formal',{p_token:h.token,p_name:'Formal',p_confirm:'INIT',p_groups:Object.keys(SIZES).map(id=>({id,name:id,color:'#D5AC70'})),p_roster:PLAN,p_positions:layoutSeeds(55,'reserve-test'),p_seed:'reserve-test'});
 assert.equal(init.ok,true,JSON.stringify(init));
 h.overview=()=>h.rpc('game_admin_overview',{p_token:h.token,p_event:'formal'});
 h.configure=(seats=ACTIVE)=>h.rpc('game_admin_configure_roster',{p_token:h.token,p_event:'formal',p_active_seats:seats});
 h.start=()=>h.rpc('game_admin_set_status',{p_token:h.token,p_event:'formal',p_status:'running'});
 return h;
}
async function permanentSnapshot(h){
 return (await h.db.query(`select p.id,p.seq,p.group_id,p.display_name,p.name_set,p.join_token,q.id piece_id,q.piece_no,q.qr_token,q.short_code,q.position from game.participants p join game.puzzle_pieces q on q.id=p.holder_piece_id order by p.seq`)).rows;
}
function assertGraph(ov,activeCount){
 assert.equal(ov.participants.length,55);assert.equal(ov.pieces.length,55);assert.equal(ov.state.total,55);
 const by=new Map(ov.participants.map(p=>[p.seq,p]));const pieces=new Map(ov.pieces.map(p=>[p.holder_seq,p]));
 const active=ov.participants.filter(p=>p.active),reserve=ov.participants.filter(p=>!p.active);
 assert.equal(active.length,activeCount);assert.equal(reserve.length,55-activeCount);
 assert.equal(new Set(active.map(p=>p.target_seq)).size,activeCount);
 for(const p of active){const t=by.get(p.target_seq);assert.ok(t&&t.active);assert.notEqual(t.group,p.group);assert.notEqual(t.seq,p.seq);assert.equal(pieces.get(t.seq).owner_group,p.group);}
 for(const p of reserve){assert.equal(p.target_seq,null);assert.equal(pieces.get(p.seq).owner_group,p.group);assert.equal(pieces.get(p.seq).reserve,true);}
 assert.equal(ov.validation.ok,true,JSON.stringify(ov.validation));assert.equal(ov.fixed_cards,true);
 assert.deepEqual(Object.fromEntries(ov.state.groups.map(g=>[g.id,g.needed])),SIZES);
 return {active,reserve,by,pieces};
}
function assertMixed(ov){
 for(const g of Object.keys(SIZES)){
  const ps=ov.participants.filter(p=>p.active&&p.group===g);
  const by=new Map(ov.participants.map(p=>[p.seq,p]));
  assert.ok(new Set(ps.map(p=>by.get(p.target_seq).group)).size>=2,`${g} must search at least two different other groups`);
 }
}

test('52 actual people including A8 staff are globally mixed; 3 reserve cards have no seekers; all 55 printed QR identities remain byte-identical',async()=>{
 const h=await fixture();try{
  const before=await permanentSnapshot(h);const keys=(await h.db.query('select * from game.seat_keys order by seat')).rows;
  const generation=(await h.rpc('game_state',{p_event:'formal'})).generation;
  const r=await h.configure();assert.equal(r.ok,true);assert.equal(r.active,52);assert.equal(r.reserve,3);assert.equal(r.total,55);
  const ov=await h.overview();assertGraph(ov,52);assertMixed(ov);assert.equal(ov.state.generation,generation);
  assert.equal(ov.health.total_players,52);assert.equal(ov.health.reserve_cards,3);
  assert.deepEqual(await permanentSnapshot(h),before);
  assert.deepEqual((await h.db.query('select * from game.seat_keys order by seat')).rows,keys);
  const codes=cardCodes(ov.participants);assert.equal(codes.get(8),'A8');assert.equal(codes.get(48),'F8');assert.equal(codes.get(57),'G7');
  // Applying the same roster again is deterministic and keeps distributed clue cards stable.
  const targets=ov.participants.map(p=>[p.seq,p.target_seq]);await h.configure();
  assert.deepEqual((await h.overview()).participants.map(p=>[p.seq,p.target_seq]),targets);
 }finally{await h.close();}
});

test('52 successful scans plus 3 host lights complete the 55-piece painting; reserve scans do not consume codes; reset retains the roster and every QR',async()=>{
 const h=await fixture();try{
  await h.configure();const before=await permanentSnapshot(h);const ov=await h.overview();const {active,reserve,pieces}=assertGraph(ov,52);
  await h.rpc('game_admin_set_hints',{p_token:h.token,p_event:'formal',p_code:true,p_name:true});
  for(const p of active){const state=await h.rpc('game_player_state',{p_join_token:p.join_token});assert.equal(state.me.active,true);assert.ok(state.hint.code);}
  const reserveState=await h.rpc('game_player_state',{p_join_token:reserve[0].join_token});assert.equal(reserveState.me.active,false);assert.equal(reserveState.hint,null);assert.deepEqual(reserveState.targets,[]);
  await h.start();const gen=ov.state.generation;
  const req=randomUUID();const reservedQr=pieces.get(reserve[0].seq).qr_token;
  const blocked=await h.rpc('game_claim',{p_join_token:active[0].join_token,p_code:reservedQr,p_request_id:req,p_generation:gen});assert.equal(blocked.outcome,'reserve_card');
  const replay=await h.rpc('game_claim',{p_join_token:active[0].join_token,p_code:reservedQr,p_request_id:req,p_generation:gen});assert.equal(replay.replayed,true);assert.equal(replay.outcome,'reserve_card');
  const inactive=await h.rpc('game_claim',{p_join_token:reserve[0].join_token,p_code:pieces.get(active[0].seq).qr_token,p_request_id:randomUUID(),p_generation:gen});assert.equal(inactive.outcome,'reserve_player');
  assert.equal((await h.rpc('game_state',{p_event:'formal'})).claimed,0);
  for(const p of active){const r=await h.rpc('game_claim',{p_join_token:p.join_token,p_code:pieces.get(p.target_seq).qr_token,p_request_id:randomUUID(),p_generation:gen});assert.equal(r.ok,true,JSON.stringify(r));}
  let state=await h.rpc('game_state',{p_event:'formal'});assert.equal(state.claimed,52);assert.equal(state.status,'running');
  for(const p of reserve){const r=await h.rpc('game_admin_piece_action',{p_token:h.token,p_event:'formal',p_piece_no:pieces.get(p.seq).no,p_action:'force_claim',p_note:'reserve host light'});assert.equal(r.ok,true);}
  state=await h.rpc('game_state',{p_event:'formal'});assert.equal(state.claimed,55);assert.equal(state.status,'completed');
  await h.rpc('game_admin_reset',{p_token:h.token,p_event:'formal',p_confirm:'RESET',p_start:false});assertGraph(await h.overview(),52);assert.deepEqual(await permanentSnapshot(h),before);
 }finally{await h.close();}
});

test('a late friend uses an existing reserve QR and changes only one unfinished old pair; completed scans and all card identities stay unchanged',async()=>{
 const h=await fixture();try{
  await h.configure();const before=await permanentSnapshot(h);const ov=await h.overview();const g=assertGraph(ov,52);await h.start();
  const p=g.active[0];await h.rpc('game_claim',{p_join_token:p.join_token,p_code:g.pieces.get(p.target_seq).qr_token,p_request_id:randomUUID(),p_generation:ov.state.generation});
  const prior=await h.overview();const r=await h.rpc('game_admin_activate_reserve',{p_token:h.token,p_event:'formal',p_seq:24});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.changed_pairs.length,2);
  const after=await h.overview();assertGraph(after,53);assert.equal(after.state.claimed,1);
  const oldTargets=new Map(prior.participants.filter(x=>x.active).map(x=>[x.seq,x.target_seq]));
  assert.equal(after.participants.filter(x=>oldTargets.has(x.seq)&&oldTargets.get(x.seq)!==x.target_seq).length,1);
  const claimed=prior.pieces.find(x=>x.status==='claimed');assert.deepEqual(after.pieces.find(x=>x.no===claimed.no),claimed);
  assert.deepEqual(await permanentSnapshot(h),before);
  const again=await h.rpc('game_admin_activate_reserve',{p_token:h.token,p_event:'formal',p_seq:24});assert.equal(again.already_active,true);
 }finally{await h.close();}
});

test('all three late arrivals can join without losing cross-group mixing or changing printed codes',async()=>{
 const h=await fixture();try{
  await h.configure();const before=await permanentSnapshot(h);
  for(const [i,seq] of RESERVE.entries()){
   const r=await h.rpc('game_admin_activate_reserve',{p_token:h.token,p_event:'formal',p_seq:seq});
   assert.equal(r.ok,true,JSON.stringify(r));const ov=await h.overview();assertGraph(ov,53+i);assertMixed(ov);
  }
  assert.deepEqual(await permanentSnapshot(h),before);
 }finally{await h.close();}
});

test('host-lit reserve cards are not silently reused, and bulk rematching cannot erase game progress',async()=>{
 const h=await fixture();try{
  await h.configure();const ov=await h.overview();const pc=ov.pieces.find(p=>p.holder_seq===24);
  await h.rpc('game_admin_piece_action',{p_token:h.token,p_event:'formal',p_piece_no:pc.no,p_action:'force_claim'});
  const before=await permanentSnapshot(h);const r=await h.rpc('game_admin_activate_reserve',{p_token:h.token,p_event:'formal',p_seq:24});assert.equal(r.error,'RESERVE_ALREADY_LIT');
  await assert.rejects(()=>h.configure(),/ROSTER_LOCKED/);assert.deepEqual(await permanentSnapshot(h),before);assert.equal((await h.rpc('game_state',{p_event:'formal'})).claimed,1);
 }finally{await h.close();}
});

test('unauthorised roster changes and infeasible lists are rejected atomically',async()=>{
 const h=await fixture();try{
  const before=await permanentSnapshot(h);let r=await h.rpc('game_admin_configure_roster',{p_token:'not-an-admin-session',p_event:'formal',p_active_seats:ACTIVE});assert.equal(r.error,'UNAUTHORIZED');
  r=await h.rpc('game_admin_activate_reserve',{p_token:'not-an-admin-session',p_event:'formal',p_seq:24});assert.equal(r.error,'UNAUTHORIZED');
  await assert.rejects(()=>h.configure([1,2,3,4,5,6,7,8,9]),/INFEASIBLE/);
  await assert.rejects(()=>h.configure([1,1,9]),/BAD_ROSTER/);
  const ov=await h.overview();assert.equal(ov.participants.filter(p=>p.active).length,55);assert.deepEqual(await permanentSnapshot(h),before);
 }finally{await h.close();}
});

test('mixed assignments stay valid across seeds and also support the original 51-friend / 4-reserve request',async()=>{
 const h=await fixture();try{
  const seats=PLAN.map(p=>p.seat).filter(s=>![8,24,46,47].includes(s));const before=await permanentSnapshot(h);const signatures=new Set();
  for(let seed=0;seed<20;seed++){
   await h.db.query(`select game.configure_active_roster((select id from game.events where slug='formal'),ARRAY[${seats.join(',')}]::integer[],$1)`,['mixed-test-'+seed]);
   const ov=await h.overview();assertGraph(ov,51);assertMixed(ov);signatures.add(JSON.stringify(ov.participants.map(p=>p.target_seq)));
  }
  assert.equal(signatures.size,20);assert.deepEqual(await permanentSnapshot(h),before);
 }finally{await h.close();}
});
