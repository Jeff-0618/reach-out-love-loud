-- Staged HINTS ("提示"): from stage 4 the host can, one step at a time, tell every player who THEY should look for:
--   step 1 = the person's card number (e.g. "F7"), step 2 = the person's name.
-- Each step is its own switch in the host console and can be opened/closed at any minute.  Nothing is shown on a phone until the host
-- opens it, and a reset closes both again.  The name is read LIVE from the participant row: a name typed in beforehand and a name the
-- player types on the day are the same thing, and the hint always shows whatever the name is right now.
-- Stored in game_sessions.config -> 'hints' = {"code": bool, "name": bool}.  Re-runnable (create or replace only).

-- Host: open / close the hints for everybody.
create or replace function public.game_admin_set_hints(p_token text, p_event text, p_code boolean, p_name boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_event uuid; v_hints jsonb;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  v_hints := jsonb_build_object('code', coalesce(p_code, false), 'name', coalesce(p_name, false));
  update game.game_sessions set config = config || jsonb_build_object('hints', v_hints) where event_id = v_event;
  perform game.audit(v_event, 'set_hints', v_hints);
  perform game.bump(v_event);
  return jsonb_build_object('ok', true, 'hints', v_hints);
end $$;

-- Player: everything the phone needs (unchanged) + 'hint' = what the host has opened about the person THIS player should look for.
create or replace function public.game_player_state(p_join_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me game.participants; s game.game_sessions; g game.groups; hp game.puzzle_pieces;
  v_show_targets boolean; v_target jsonb := null; t game.participants; v_claimer text;
  v_targets jsonb := null;
  v_hist jsonb; v_gneeded int; v_gclaimed int; v_state jsonb;
  v_h_code boolean; v_h_name boolean; v_hint jsonb := null; tg game.groups; v_rank int;
begin
  if p_join_token is null or char_length(p_join_token) < 20 or char_length(p_join_token) > 200 then
    return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED');
  end if;
  select * into me from game.participants where join_token = p_join_token;
  if not found then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;

  select * into s from game.game_sessions where event_id = me.event_id;
  select * into g from game.groups where event_id = me.event_id and id = me.group_id;
  select * into hp from game.puzzle_pieces where id = me.holder_piece_id;
  -- presence (host console shows who is online); throttled to one write per 8 s per player
  if me.last_seen is null or me.last_seen < now() - interval '8 seconds' then
    update game.participants set last_seen = now() where id = me.id;
  end if;
  select dn into v_claimer from (select display_name as dn from game.participants where id = hp.claimed_by) z;
  v_show_targets := coalesce((s.config->>'show_targets')::boolean, false);

  if v_show_targets and me.target_player_id is not null then
    select * into t from game.participants where id = me.target_player_id;
    v_target := jsonb_build_object('name', t.display_name, 'code', t.participant_code, 'clue', t.clue);
  end if;
  -- EVERY piece this group still needs (a group needs as many pieces as it has members, not just one per phone)
  if v_show_targets then
    select coalesce(jsonb_agg(jsonb_build_object('name', h.display_name, 'code', h.participant_code,
                                                 'group', h.group_id, 'clue', h.clue) order by pp.piece_no), '[]'::jsonb)
      into v_targets
      from game.puzzle_pieces pp join game.participants h on h.id = pp.holder_player_id
     where pp.event_id = me.event_id and pp.owner_group_id = me.group_id and pp.status = 'available';
  end if;

  -- staged hints: only the steps the host has opened; the card number is the printed one (group letter + running number in the group)
  v_h_code := coalesce((s.config->'hints'->>'code')::boolean, false);
  v_h_name := coalesce((s.config->'hints'->>'name')::boolean, false);
  if (v_h_code or v_h_name) and me.target_player_id is not null then
    select * into t from game.participants where id = me.target_player_id;
    if found then
      select * into tg from game.groups where event_id = t.event_id and id = t.group_id;
      select count(*) into v_rank from game.participants x
       where x.event_id = t.event_id and x.group_id = t.group_id and x.seq <= t.seq;
      v_hint := jsonb_build_object(
        'code',  case when v_h_code then t.group_id || v_rank::text end,
        'group', case when v_h_code then jsonb_build_object('id', tg.id, 'name', tg.name, 'color', tg.color) end,
        'name',  case when v_h_name and t.name_set then t.display_name end,
        'name_pending', v_h_name and not t.name_set);
    end if;
  end if;

  select count(*), count(*) filter (where status = 'claimed') into v_gneeded, v_gclaimed
    from game.puzzle_pieces where event_id = me.event_id and owner_group_id = me.group_id;

  select coalesce(jsonb_agg(jsonb_build_object('at', h.created_at, 'outcome', h.outcome, 'piece_no', h.piece_no,
                                               'generation', h.generation, 'superseded', h.superseded)
                            order by h.created_at desc), '[]'::jsonb)
    into v_hist
    from (select * from game.claims where scanner_player_id = me.id
           order by created_at desc limit 12) h;

  v_state := game.state_json(me.event_id);
  return jsonb_build_object(
    'ok', true,
    'me', jsonb_build_object('name', me.display_name, 'name_set', me.name_set, 'seq', me.seq, 'code', me.participant_code,
                             'age_band', me.age_band,
                             'group', jsonb_build_object('id', g.id, 'name', g.name, 'color', g.color)),
    'event', v_state->'event', 'mode', s.mode, 'status', s.status,
    'generation', s.active_generation, 'version', s.version,
    'total', v_state->'total', 'claimed', v_state->'claimed', 'completed_at', s.completed_at,
    'my_piece', jsonb_build_object('no', hp.piece_no, 'owner_group', hp.owner_group_id,
                                   'qr_token', hp.qr_token, 'short_code', hp.short_code,
                                   'claimed', hp.status = 'claimed', 'claimed_at', hp.claimed_at,
                                   'claimed_by', case when coalesce((s.config->>'show_names')::boolean, true) then v_claimer end),
    'group_progress', jsonb_build_object('needed', v_gneeded, 'claimed', v_gclaimed),
    'target', v_target,
    'targets', v_targets,
    'hint', v_hint,
    'history', v_hist,
    'server_time', now());
end $$;

-- Reset progress: identical to before, plus the hints close again (a new round must not start with last round's hints still open).
create or replace function public.game_admin_reset(p_token text, p_event text, p_confirm text, p_start boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid; s game.game_sessions; v_cleared int; v_snap bigint;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  if p_confirm is distinct from 'RESET' then return jsonb_build_object('ok', false, 'error', 'CONFIRM_REQUIRED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  select * into s from game.game_sessions where event_id = v_event for update;
  v_snap := game.take_snapshot(v_event, 'before reset (auto)');          -- undo safety net
  update game.claims set superseded = true
   where event_id = v_event and outcome in ('success','admin_claim') and not superseded;
  update game.puzzle_pieces set status = 'available', claimed_at = null, claimed_by = null, claimed_via = null
   where event_id = v_event and status = 'claimed';
  get diagnostics v_cleared = row_count;
  update game.game_sessions
     set status = case when coalesce(p_start, false) then 'running' else 'lobby' end,
         started_at = case when coalesce(p_start, false) then now() else null end,
         completed_at = null, screen = '{}'::jsonb,
         config = config - 'hints',
         active_generation = active_generation + 1
   where event_id = v_event;
  perform game.audit(v_event, 'reset_progress',
         jsonb_build_object('cleared_pieces', v_cleared, 'old_generation', s.active_generation,
                            'new_generation', s.active_generation + 1, 'snapshot_id', v_snap,
                            'started', coalesce(p_start, false)));
  perform game.bump(v_event);
  return game.state_json(v_event);
end $$;

-- same grants rule as the core migration: only the public game_* functions are callable, the private schema stays closed
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'game\_%'
  loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('grant execute on function %s to anon, authenticated', r.sig);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema game from anon, authenticated';
  end if;
end $$;
