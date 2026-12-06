-- Active people and reserve cards share the SAME 55 permanent QR identities.
-- No initialisation, no seat/group/token edits, no progress reset. Old events default to all-active.
alter table game.participants add column if not exists is_active boolean not null default true;

-- Keep the established behaviour in private implementation functions. Only the public wrappers are callable via PostgREST.


create or replace function game.state_before_roster_20261206(p_event uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  e game.events; s game.game_sessions;
  v_total int; v_claimed int; v_show boolean;
begin
  select * into e from game.events where id = p_event;
  select * into s from game.game_sessions where event_id = p_event;
  select count(*), count(*) filter (where status = 'claimed')
    into v_total, v_claimed from game.puzzle_pieces where event_id = p_event;
  v_show := coalesce((s.config->>'show_names')::boolean, true);

  return jsonb_build_object(
    'ok', true,
    'event', jsonb_build_object('slug', e.slug, 'name', e.name),
    'mode', s.mode, 'status', s.status,
    'generation', s.active_generation, 'version', s.version,
    'total', v_total, 'claimed', v_claimed,
    'started_at', s.started_at, 'completed_at', s.completed_at,
    'server_time', now(),
    'screen', s.screen,
    'groups', coalesce((
        select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'color', g.color,
                 'needed', x.needed, 'claimed', x.claimed) order by g.sort_order, g.id)
          from game.groups g
          cross join lateral (
            select count(*) as needed, count(*) filter (where p.status = 'claimed') as claimed
              from game.puzzle_pieces p where p.event_id = g.event_id and p.owner_group_id = g.id) x
         where g.event_id = p_event), '[]'::jsonb),
    'pieces', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'no', q.piece_no, 'x', q.position->'x', 'y', q.position->'y',
                 'status', q.status, 'claimed_at', q.claimed_at, 'owner', q.owner_group_id,
                 'order', q.rk, 'by', case when v_show then q.by_name end) order by q.piece_no)
          from (
            select p.piece_no, p.position, p.status, p.claimed_at, p.owner_group_id, c.display_name as by_name,
                   case when p.status = 'claimed'
                        then row_number() over (partition by p.status order by p.claimed_at, p.piece_no) end as rk
              from game.puzzle_pieces p
              left join game.participants c on c.id = p.claimed_by
             where p.event_id = p_event) q), '[]'::jsonb)
  );
end $$;
REVOKE ALL ON FUNCTION game.state_before_roster_20261206(uuid) FROM PUBLIC;


create or replace function game.player_before_roster_20261206(p_join_token text) returns jsonb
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
REVOKE ALL ON FUNCTION game.player_before_roster_20261206(text) FROM PUBLIC;


create or replace function game.claim_before_roster_20261206(
  p_join_token text, p_code text, p_request_id text, p_generation integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me game.participants; s game.game_sessions; pc game.puzzle_pieces; prev game.claims;
  v_raw text; v_tok text; v_short text; v_total int; v_claimed int; v_rows int;
  v_now timestamptz := now(); v_recent int; v_done boolean := false; v_left int; v_by text;
begin
  if p_join_token is null or char_length(p_join_token) < 20 or char_length(p_join_token) > 200 then
    return jsonb_build_object('ok', false, 'outcome', 'unauthorized');
  end if;
  select * into me from game.participants where join_token = p_join_token;
  if not found then return jsonb_build_object('ok', false, 'outcome', 'unauthorized'); end if;
  if p_request_id is not null and char_length(p_request_id) not between 8 and 80 then
    return jsonb_build_object('ok', false, 'outcome', 'bad_request');
  end if;

  -- Serialise all claims of this event. Everything below is therefore race-free.
  select * into s from game.game_sessions where event_id = me.event_id for update;

  -- Idempotent replay: same request id => same stored outcome, never a second claim.
  if p_request_id is not null then
    select * into prev from game.claims where scanner_player_id = me.id and request_id = p_request_id;
    if found then
      select count(*), count(*) filter (where status = 'claimed') into v_total, v_claimed
        from game.puzzle_pieces where event_id = me.event_id;
      return jsonb_build_object(
        'ok', prev.outcome in ('success','admin_claim'), 'outcome', prev.outcome, 'replayed', true,
        'piece_no', prev.piece_no, 'claimed', v_claimed, 'total', v_total,
        'completed', s.status = 'completed', 'generation', s.active_generation, 'version', s.version,
        'status', s.status);
    end if;
  end if;

  -- basic abuse limit (not logged, to keep the audit table bounded)
  select count(*) into v_recent from game.claims
   where scanner_player_id = me.id and created_at > v_now - interval '10 seconds';
  if v_recent >= 15 then
    return jsonb_build_object('ok', false, 'outcome', 'rate_limited');
  end if;

  select count(*), count(*) filter (where status = 'claimed') into v_total, v_claimed
    from game.puzzle_pieces where event_id = me.event_id;

  -- resolve the scanned code (QR content may be a URL like https://host/game#p=<token>)
  v_raw   := regexp_replace(btrim(coalesce(p_code, '')), '^.*[#?&]p=', '');
  v_tok   := lower(regexp_replace(left(v_raw, 400), '[^A-Za-z0-9]', '', 'g'));
  v_short := upper(v_tok);

  -- 1. stale round (admin reset / re-init happened after this phone loaded its state)
  if p_generation is null or p_generation <> s.active_generation then
    perform game.log_claim(me.event_id, s.active_generation, null, me, 'stale_generation', p_request_id,
                           jsonb_build_object('client_generation', p_generation));
    return jsonb_build_object('ok', false, 'outcome', 'stale_generation',
             'generation', s.active_generation, 'version', s.version, 'status', s.status,
             'claimed', v_claimed, 'total', v_total);
  end if;

  -- 2. activity must be running
  if s.status <> 'running' then
    perform game.log_claim(me.event_id, s.active_generation, null, me, 'not_running', p_request_id,
                           jsonb_build_object('status', s.status));
    return jsonb_build_object('ok', false, 'outcome', 'not_running', 'status', s.status,
             'generation', s.active_generation, 'version', s.version,
             'claimed', v_claimed, 'total', v_total);
  end if;

  -- 3. code must identify a piece of THIS event (64-char random token, or the 32-char permanent seat token, or the 8-char short code)
  if char_length(v_tok) in (32, 64) then
    select * into pc from game.puzzle_pieces where event_id = me.event_id and qr_token = v_tok;
  elsif char_length(v_short) = 8 then
    select * into pc from game.puzzle_pieces where event_id = me.event_id and short_code = v_short;
  end if;
  if pc.id is null then
    perform game.log_claim(me.event_id, s.active_generation, null, me, 'invalid_code', p_request_id, '{}'::jsonb);
    return jsonb_build_object('ok', false, 'outcome', 'invalid_code', 'generation', s.active_generation,
             'version', s.version, 'claimed', v_claimed, 'total', v_total);
  end if;

  -- 4. not your own QR
  if pc.holder_player_id = me.id then
    perform game.log_claim(me.event_id, s.active_generation, pc, me, 'own_piece', p_request_id, '{}'::jsonb);
    return jsonb_build_object('ok', false, 'outcome', 'own_piece', 'generation', s.active_generation,
             'version', s.version, 'claimed', v_claimed, 'total', v_total);
  end if;

  -- 5. must be a piece THIS group needs (QR is not consumed on a wrong-group scan)
  if pc.owner_group_id <> me.group_id then
    perform game.log_claim(me.event_id, s.active_generation, pc, me, 'wrong_group', p_request_id,
                           jsonb_build_object('owner_group', pc.owner_group_id));
    return jsonb_build_object('ok', false, 'outcome', 'wrong_group', 'generation', s.active_generation,
             'version', s.version, 'claimed', v_claimed, 'total', v_total,
             'owner_group', case when coalesce((s.config->>'show_targets')::boolean, false) then pc.owner_group_id end);
  end if;

  -- 6. atomic claim: conditional update + unique index backstop
  update game.puzzle_pieces
     set status = 'claimed', claimed_at = v_now, claimed_by = me.id, claimed_via = 'scan'
   where id = pc.id and status = 'available';
  get diagnostics v_rows = row_count;

  if v_rows = 0 then
    perform game.log_claim(me.event_id, s.active_generation, pc, me, 'already_claimed', p_request_id, '{}'::jsonb);
    select count(*) filter (where status = 'available') into v_left
      from game.puzzle_pieces where event_id = me.event_id and owner_group_id = me.group_id;
    select display_name into v_by from game.participants where id = pc.claimed_by;
    return jsonb_build_object('ok', false, 'outcome', 'already_claimed', 'piece_no', pc.piece_no,
             'generation', s.active_generation, 'version', s.version, 'claimed', v_claimed, 'total', v_total,
             'group_left', v_left,
             'claimed_by_name', case when coalesce((s.config->>'show_names')::boolean, true) then v_by end);
  end if;

  perform game.log_claim(me.event_id, s.active_generation, pc, me, 'success', p_request_id, '{}'::jsonb);
  v_claimed := v_claimed + 1;
  if v_claimed >= v_total then
    update game.game_sessions set status = 'completed', completed_at = v_now where event_id = me.event_id;
    v_done := true;
  end if;
  s.version := game.bump(me.event_id);
  select count(*) filter (where status = 'available') into v_left
    from game.puzzle_pieces where event_id = me.event_id and owner_group_id = me.group_id;

  return jsonb_build_object('ok', true, 'outcome', 'success', 'piece_no', pc.piece_no, 'group_left', v_left,
           'owner_group', pc.owner_group_id, 'claimed', v_claimed, 'total', v_total,
           'completed', v_done, 'generation', s.active_generation, 'version', s.version, 'replayed', false);
end $$;
REVOKE ALL ON FUNCTION game.claim_before_roster_20261206(text,text,text,integer) FROM PUBLIC;


create or replace function game.overview_before_roster_20261206(p_token text, p_event text, p_claim_limit integer default 300)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_event uuid;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  return jsonb_build_object(
    'ok', true,
    'state', game.state_json(v_event),
    'config', (select config from game.game_sessions where event_id = v_event),
    'participants', coalesce((
      select jsonb_agg(jsonb_build_object(
               'seq', p.seq, 'code', p.participant_code, 'name', p.display_name, 'name_set', p.name_set, 'group', p.group_id,
               'age_band', p.age_band, 'clue', p.clue, 'join_token', p.join_token,
               'holder_piece_no', hp.piece_no, 'target_name', t.display_name, 'target_seq', t.seq,
               'last_seen', p.last_seen,
               'age_s', case when p.last_seen is null then null else extract(epoch from (now() - p.last_seen))::int end,
               'scans', (select count(*) from game.claims k where k.scanner_player_id = p.id),
               'claimed_by_me', (select count(*) from game.claims k where k.scanner_player_id = p.id
                                  and k.outcome in ('success','admin_claim') and not k.superseded)) order by p.seq)
        from game.participants p
        left join game.puzzle_pieces hp on hp.id = p.holder_piece_id
        left join game.participants t on t.id = p.target_player_id
       where p.event_id = v_event), '[]'::jsonb),
    'pieces', coalesce((
      select jsonb_agg(jsonb_build_object(
               'no', q.piece_no, 'owner_group', q.owner_group_id, 'status', q.status,
               'holder_seq', h.seq, 'holder_name', h.display_name, 'holder_group', h.group_id,
               'qr_token', q.qr_token, 'short_code', q.short_code, 'x', q.position->'x', 'y', q.position->'y',
               'claimed_at', q.claimed_at, 'claimed_by', c.display_name, 'claimed_via', q.claimed_via) order by q.piece_no)
        from game.puzzle_pieces q
        join game.participants h on h.id = q.holder_player_id
        left join game.participants c on c.id = q.claimed_by
       where q.event_id = v_event), '[]'::jsonb),
    'claims', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', k.id, 'at', k.created_at, 'generation', k.generation, 'outcome', k.outcome,
               'superseded', k.superseded, 'piece_no', k.piece_no, 'scanner_seq', k.scanner_seq,
               'scanner_name', k.scanner_name, 'scanner_group', k.scanner_group_id,
               'request_id', k.request_id, 'detail', k.detail) order by k.id desc)
        from (select * from game.claims where event_id = v_event order by id desc
              limit least(greatest(coalesce(p_claim_limit, 300), 1), 2000)) k), '[]'::jsonb),
    'audit', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'at', a.created_at, 'actor', a.actor,
               'action', a.action, 'detail', a.detail) order by a.id desc)
        from (select * from game.admin_audit where event_id = v_event order by id desc limit 200) a), '[]'::jsonb),
    'screens', coalesce((
      select jsonb_agg(jsonb_build_object('screen_id', h.screen_id, 'last_seen', h.last_seen,
               'age_s', extract(epoch from (now() - h.last_seen))::int, 'seen_version', h.seen_version,
               'lit', h.lit, 'net', h.net, 'ua', h.user_agent) order by h.last_seen desc)
        from game.screen_heartbeats h where h.event_id = v_event
         and h.last_seen > now() - interval '1 hour'), '[]'::jsonb),
    'validation', game.validate_event(v_event),
    -- true when every login QR and puzzle QR of this event is a permanent seat key (printed cards can never go stale)
    'fixed_cards', (select count(*) > 0 and bool_and(k.join_token is not null and q.qr_token is not null)
                      from game.participants p
                      left join game.seat_keys k on k.seat = p.seq and k.join_token = p.join_token
                      left join game.puzzle_pieces q on q.id = p.holder_piece_id and q.qr_token = (select s.qr_token from game.seat_keys s where s.seat = p.seq)
                     where p.event_id = v_event),
    'screen', (select screen from game.game_sessions where event_id = v_event),
    'health', jsonb_build_object(
        'outcomes_10m', coalesce((select jsonb_object_agg(z.outcome, z.n) from (
              select outcome, count(*) as n from game.claims
               where event_id = v_event and created_at > now() - interval '10 minutes' group by outcome) z), '{}'::jsonb),
        'last_success_at', (select max(created_at) from game.claims
                             where event_id = v_event and outcome in ('success','admin_claim') and not superseded),
        'online_players', (select count(*) from game.participants where event_id = v_event and last_seen > now() - interval '20 seconds'),
        'total_players', (select count(*) from game.participants where event_id = v_event)),
    'snapshots', coalesce((
      select jsonb_agg(jsonb_build_object('id', sn.id, 'at', sn.taken_at, 'reason', sn.reason,
               'generation', sn.generation, 'claimed', jsonb_array_length(sn.pieces)) order by sn.id desc)
        from (select * from game.snapshots where event_id = v_event order by id desc limit 15) sn), '[]'::jsonb),
    'server_time', now());
end $$;
REVOKE ALL ON FUNCTION game.overview_before_roster_20261206(text,text,integer) FROM PUBLIC;


create or replace function game.validate_event(p_event uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  problems text[] := '{}';
  n_part int; n_piece int; r record;
  stats jsonb;
begin
  select count(*) into n_part  from game.participants  where event_id = p_event;
  select count(*) into n_piece from game.puzzle_pieces where event_id = p_event;

  if n_part < 2 then problems := problems || 'fewer than 2 participants'; end if;
  if n_part <> n_piece then
    problems := problems || format('participants (%s) <> pieces (%s)', n_part, n_piece);
  end if;

  -- unique piece ids / numbering 1..N without gaps
  if exists (select 1 from game.puzzle_pieces where event_id = p_event
             group by piece_no having count(*) > 1) then
    problems := problems || 'duplicate piece_no';
  end if;
  if n_piece > 0 and (select min(piece_no) from game.puzzle_pieces where event_id = p_event) <> 1
     or (select max(piece_no) from game.puzzle_pieces where event_id = p_event) <> n_piece then
    problems := problems || 'piece_no is not a contiguous 1..N range';
  end if;

  -- exactly one valid holder per piece, and one piece per holder
  if exists (select 1 from game.puzzle_pieces p
             left join game.participants h on h.id = p.holder_player_id and h.event_id = p.event_id
             where p.event_id = p_event and h.id is null) then
    problems := problems || 'piece without a valid holder (orphan piece)';
  end if;
  if exists (select 1 from game.puzzle_pieces where event_id = p_event
             group by holder_player_id having count(*) > 1) then
    problems := problems || 'a participant holds more than one piece';
  end if;
  if exists (select 1 from game.participants pa
             left join game.puzzle_pieces p on p.id = pa.holder_piece_id and p.holder_player_id = pa.id
             where pa.event_id = p_event and p.id is null) then
    problems := problems || 'participant.holder_piece_id does not match piece.holder_player_id';
  end if;

  -- owner group must exist and must NOT be the holder''s own group
  for r in
    select p.piece_no, p.owner_group_id, h.group_id as holder_group
      from game.puzzle_pieces p join game.participants h on h.id = p.holder_player_id
     where p.event_id = p_event and p.owner_group_id = h.group_id and h.is_active
  loop
    problems := problems || format('piece %s is owned by its holder''s own group %s', r.piece_no, r.owner_group_id);
  end loop;
  if exists (select 1 from game.puzzle_pieces p
             left join game.groups g on g.event_id = p.event_id and g.id = p.owner_group_id
             where p.event_id = p_event and g.id is null) then
    problems := problems || 'piece with unknown owner group';
  end if;

  -- every group must receive exactly as many pieces as it has members
  for r in
    select g.id,
           (select count(*) from game.participants x where x.event_id = g.event_id and x.group_id = g.id) as members,
           (select count(*) from game.puzzle_pieces x where x.event_id = g.event_id and x.owner_group_id = g.id) as owned
      from game.groups g where g.event_id = p_event
  loop
    if r.members <> r.owned then
      problems := problems || format('group %s has %s members but owns %s pieces', r.id, r.members, r.owned);
    end if;
  end loop;

  -- The matching graph includes active people only. Reserve cards have no target or incoming seeker.
  if exists (select 1 from game.participants p left join game.participants t on t.id=p.target_player_id
             left join game.puzzle_pieces pc on pc.id=t.holder_piece_id
             where p.event_id=p_event and p.is_active
               and (t.id is null or not t.is_active or t.event_id<>p.event_id or t.group_id=p.group_id or pc.owner_group_id<>p.group_id)) then
    problems := problems || 'active player has a missing, reserve or incompatible target';
  end if;
  if exists (select 1 from game.participants where event_id=p_event and not is_active and target_player_id is not null) then
    problems := problems || 'reserve player has a target';
  end if;
  if (select count(distinct target_player_id) from game.participants where event_id=p_event and is_active)
      <> (select count(*) from game.participants where event_id=p_event and is_active) then
    problems := problems || 'active targets are not a one-to-one permutation';
  end if;

  -- unique secrets & well-formed positions
  if (select count(distinct qr_token) from game.puzzle_pieces where event_id = p_event) <> n_piece then
    problems := problems || 'duplicate qr_token';
  end if;
  if (select count(distinct short_code) from game.puzzle_pieces where event_id = p_event) <> n_piece then
    problems := problems || 'duplicate short_code';
  end if;
  if (select count(distinct join_token) from game.participants where event_id = p_event) <> n_part then
    problems := problems || 'duplicate join_token';
  end if;
  if exists (select 1 from game.puzzle_pieces where event_id = p_event
             and (position->>'x' is null or position->>'y' is null
                  or (position->>'x')::numeric not between 0 and 1
                  or (position->>'y')::numeric not between 0 and 1)) then
    problems := problems || 'piece position missing or outside 0..1';
  end if;

  select jsonb_build_object(
           'participants', n_part, 'pieces', n_piece,
           'groups', coalesce((select jsonb_object_agg(g.id, jsonb_build_object(
                 'members', (select count(*) from game.participants x where x.event_id = g.event_id and x.group_id = g.id),
                 'owned',   (select count(*) from game.puzzle_pieces x where x.event_id = g.event_id and x.owner_group_id = g.id)))
              from game.groups g where g.event_id = p_event), '{}'::jsonb))
    into stats;

  return jsonb_build_object('ok', coalesce(array_length(problems, 1), 0) = 0,
                            'problems', to_jsonb(problems), 'stats', stats);
end $$;


-- A digest is used only as an internal invariant; the secrets themselves are never returned or changed.
create or replace function game.roster_qr_signature(p_event uuid) returns text
language sql stable set search_path='' as $$
 select md5(string_agg(p.seq::text||':'||p.join_token||':'||q.qr_token||':'||q.short_code,'|' order by p.seq))
 from game.participants p join game.puzzle_pieces q on q.id=p.holder_piece_id where p.event_id=p_event
$$;
revoke all on function game.roster_qr_signature(uuid) from public;

-- Bulk matching is allowed only before any progress. Every active person finds and is found by one active person.
-- Reserve pieces remain visible in the 55-piece painting, are owned by their printed group, and are completed by the host.
create or replace function game.configure_active_roster(p_event uuid,p_active_seats integer[],p_seed text default 'active-roster') returns jsonb
language plpgsql set search_path='' as $$
declare s game.game_sessions; n integer; k integer; i integer; candidate integer; attempt integer; group_count integer;
 source_ids uuid[]; source_groups text[]; target_ids uuid[]; target_groups text[];
 temporary_id uuid; temporary_group text; mixed boolean:=false; signature text; valid jsonb; previous_roster jsonb;
begin
 select * into s from game.game_sessions where event_id=p_event for update;
 if not found then raise exception 'NO_EVENT'; end if;
 if s.status<>'lobby' or exists(select 1 from game.puzzle_pieces where event_id=p_event and status='claimed') then
  raise exception 'ROSTER_LOCKED: matching can only be rebuilt before play'; end if;
 if p_active_seats is null or cardinality(p_active_seats)<2 or cardinality(p_active_seats)<>(select count(distinct x) from unnest(p_active_seats) x)
  or exists(select 1 from unnest(p_active_seats) x where not exists(select 1 from game.participants p where p.event_id=p_event and p.seq=x)) then
  raise exception 'BAD_ROSTER'; end if;
 signature:=game.roster_qr_signature(p_event);
 select jsonb_agg(jsonb_build_object('seq',p.seq,'active',p.is_active,'target_player_id',p.target_player_id,
   'piece_no',q.piece_no,'owner_group',q.owner_group_id) order by p.seq) into previous_roster
   from game.participants p join game.puzzle_pieces q on q.id=p.holder_piece_id where p.event_id=p_event;
 update game.participants set is_active=(seq=any(p_active_seats)),target_player_id=null where event_id=p_event;
 select count(*),count(distinct group_id),array_agg(id order by seq),array_agg(group_id order by seq)
  into n,group_count,source_ids,source_groups from game.participants where event_id=p_event and is_active;
 select max(c) into k from (select count(*) c from game.participants where event_id=p_event and is_active group by group_id) z;
 if k*2>n then raise exception 'INFEASIBLE_ACTIVE_GROUPS'; end if;
 -- Shuffle PEOPLE globally, never concatenate group blocks. Repair only same-group edges with a random valid swap.
 -- A repair always exists when max group <= n/2: an invalid g->g edge implies an outside-g -> outside-g edge.
 -- Each repair removes at least one invalid edge and introduces none, so at most n repairs are needed.
 for attempt in 0..31 loop
  select array_agg(id order by md5(coalesce(p_seed,'active-roster')||':shuffle:'||attempt||':'||seq)),
         array_agg(group_id order by md5(coalesce(p_seed,'active-roster')||':shuffle:'||attempt||':'||seq))
   into target_ids,target_groups from game.participants where event_id=p_event and is_active;
  for i in 1..n loop
   if source_groups[i]=target_groups[i] then
    select j.idx into candidate from generate_series(1,n) as j(idx)
     where source_groups[j.idx]<>source_groups[i] and target_groups[j.idx]<>source_groups[i]
     order by md5(coalesce(p_seed,'active-roster')||':repair:'||attempt||':'||i||':'||j.idx) limit 1;
    if candidate is null then raise exception 'INFEASIBLE_ACTIVE_MATCH'; end if;
    temporary_id:=target_ids[i];target_ids[i]:=target_ids[candidate];target_ids[candidate]:=temporary_id;
    temporary_group:=target_groups[i];target_groups[i]:=target_groups[candidate];target_groups[candidate]:=temporary_group;
   end if;
  end loop;
  -- With 3+ active groups, do not leave any multi-person group all searching the same other group.
  with pairs as (select source_groups[j.idx] sg,target_groups[j.idx] tg from generate_series(1,n) j(idx))
   select not exists(select 1 from pairs group by sg having count(*)>1 and count(distinct tg)<least(2,group_count-1)) into mixed;
  exit when mixed;
 end loop;
 if not mixed then raise exception 'MIXING_FAILED'; end if;
 for i in 1..n loop
  update game.participants set target_player_id=target_ids[i] where event_id=p_event and id=source_ids[i];
  update game.puzzle_pieces set owner_group_id=source_groups[i] where event_id=p_event and holder_player_id=target_ids[i];
 end loop;
 -- The remaining pieces belong to their reserve card's printed group and are host/manual-only until activation.
 update game.puzzle_pieces q set owner_group_id=p.group_id from game.participants p
  where q.event_id=p_event and q.holder_player_id=p.id and not p.is_active;
 valid:=game.validate_event(p_event);
 if not (valid->>'ok')::boolean then raise exception 'ROSTER_INVALID: %',valid; end if;
 if signature is distinct from game.roster_qr_signature(p_event) then raise exception 'QR_CHANGED'; end if;
 perform game.audit(p_event,'configure_active_roster',jsonb_build_object('active_seats',p_active_seats,'active',n,'reserve',(select count(*)-n from game.participants where event_id=p_event),'previous_roster',previous_roster));
 perform game.bump(p_event);
 return jsonb_build_object('ok',true,'active',n,'reserve',(select count(*)-n from game.participants where event_id=p_event),'total',(select count(*) from game.puzzle_pieces where event_id=p_event));
end $$;
revoke all on function game.configure_active_roster(uuid,integer[],text) from public;

create or replace function public.game_admin_configure_roster(p_token text,p_event text,p_active_seats jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare e uuid; seats integer[];
begin
 if not game.admin_ok(p_token) then return jsonb_build_object('ok',false,'error','UNAUTHORIZED'); end if;
 select id into e from game.events where slug=lower(coalesce(p_event,'formal'));
 if e is null then return jsonb_build_object('ok',false,'error','NO_EVENT'); end if;
 if jsonb_typeof(p_active_seats) is distinct from 'array' then return jsonb_build_object('ok',false,'error','BAD_ROSTER'); end if;
 if exists(select 1 from jsonb_array_elements_text(p_active_seats) x where x !~ '^[0-9]{1,3}$') then return jsonb_build_object('ok',false,'error','BAD_ROSTER'); end if;
 select array_agg(x::integer) into seats from jsonb_array_elements_text(p_active_seats) x;
 return game.configure_active_roster(e,seats,'active-roster:'||e::text);
end $$;

-- Late arrival: insert one reserve into one still-open edge. Claimed pieces and every other target stay unchanged.
-- The host must give the reserve's clue card to the affected seeker, and that seeker's former card to the newcomer.
create or replace function public.game_admin_activate_reserve(p_token text,p_event text,p_seq integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare e uuid; s game.game_sessions; newcomer game.participants; seeker game.participants; target game.participants;
 reserve_piece game.puzzle_pieces; signature text; valid jsonb;
begin
 if not game.admin_ok(p_token) then return jsonb_build_object('ok',false,'error','UNAUTHORIZED'); end if;
 select id into e from game.events where slug=lower(coalesce(p_event,'formal'));
 if e is null then return jsonb_build_object('ok',false,'error','NO_EVENT'); end if;
 select * into s from game.game_sessions where event_id=e for update;
 if s.status not in ('lobby','running','paused') then return jsonb_build_object('ok',false,'error','EVENT_CLOSED'); end if;
 select * into newcomer from game.participants where event_id=e and seq=p_seq for update;
 if not found then return jsonb_build_object('ok',false,'error','NO_PLAYER'); end if;
 if newcomer.is_active then return jsonb_build_object('ok',true,'already_active',true,'changed_pairs','[]'::jsonb); end if;
 select * into reserve_piece from game.puzzle_pieces where id=newcomer.holder_piece_id for update;
 if reserve_piece.status='claimed' then return jsonb_build_object('ok',false,'error','RESERVE_ALREADY_LIT'); end if;
 if reserve_piece.owner_group_id<>newcomer.group_id then return jsonb_build_object('ok',false,'error','INVALID_RESERVE'); end if;
 select a.* into seeker from game.participants a join game.participants b on b.id=a.target_player_id
  join game.puzzle_pieces q on q.id=b.holder_piece_id
  where a.event_id=e and a.is_active and b.is_active and a.group_id<>newcomer.group_id and b.group_id<>newcomer.group_id
   and q.status='available'
   and ((select count(distinct group_id) from game.participants where event_id=e and is_active)<3
        or (select count(distinct case when x.id=a.id then newcomer.group_id else y.group_id end)
        from game.participants x join game.participants y on y.id=x.target_player_id
        where x.event_id=e and x.is_active and x.group_id=a.group_id)>=2)
   and not exists(select 1 from game.claims c where c.event_id=e and c.generation=s.active_generation and c.scanner_player_id=a.id
                  and c.outcome in ('success','admin_claim') and not c.superseded)
  order by a.seq limit 1 for update of a,b,q;
 if not found then return jsonb_build_object('ok',false,'error','NO_OPEN_PAIR'); end if;
 select * into target from game.participants where id=seeker.target_player_id;
 signature:=game.roster_qr_signature(e);
 update game.participants set is_active=true,target_player_id=target.id where event_id=e and id=newcomer.id;
 update game.participants set target_player_id=newcomer.id where event_id=e and id=seeker.id;
 update game.puzzle_pieces set owner_group_id=seeker.group_id where event_id=e and id=reserve_piece.id;
 update game.puzzle_pieces set owner_group_id=newcomer.group_id where event_id=e and id=target.holder_piece_id;
 valid:=game.validate_event(e);
 if not (valid->>'ok')::boolean then raise exception 'ROSTER_INVALID: %',valid; end if;
 if signature is distinct from game.roster_qr_signature(e) then raise exception 'QR_CHANGED'; end if;
 perform game.audit(e,'activate_reserve',jsonb_build_object('seq',p_seq,'affected_seeker',seeker.seq,'former_target',target.seq));
 perform game.bump(e);
 return jsonb_build_object('ok',true,'active',(select count(*) from game.participants where event_id=e and is_active),
  'reserve',(select count(*) from game.participants where event_id=e and not is_active),
  'changed_pairs',jsonb_build_array(jsonb_build_object('seeker_seq',seeker.seq,'target_seq',newcomer.seq),jsonb_build_object('seeker_seq',newcomer.seq,'target_seq',target.seq)));
end $$;

-- Expose active/reserve counts without changing the 55-piece screen or the printed card ordering.
create or replace function game.state_json(p_event uuid) returns jsonb
language sql stable set search_path='' as $$
 select game.state_before_roster_20261206(p_event)||jsonb_build_object(
  'active_members',(select count(*) from game.participants where event_id=p_event and is_active),
  'reserve_members',(select count(*) from game.participants where event_id=p_event and not is_active),
  'groups',(select jsonb_agg(g||jsonb_build_object(
    'active_members',(select count(*) from game.participants p where p.event_id=p_event and p.group_id=g->>'id' and p.is_active),
    'reserve_members',(select count(*) from game.participants p where p.event_id=p_event and p.group_id=g->>'id' and not p.is_active)))
    from jsonb_array_elements(game.state_before_roster_20261206(p_event)->'groups') g))
$$;

create or replace function public.game_player_state(p_join_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb; me game.participants; n integer; pending integer;
begin
 result:=game.player_before_roster_20261206(p_join_token);
 if not coalesce((result->>'ok')::boolean,false) then return result; end if;
 select * into me from game.participants where join_token=p_join_token;
 result:=jsonb_set(result,'{me,active}',to_jsonb(me.is_active));
 select count(*),count(*) filter(where q.status='available') into n,pending
  from game.puzzle_pieces q join game.participants h on h.id=q.holder_player_id
  where q.event_id=me.event_id and q.owner_group_id=me.group_id and not h.is_active;
 result:=jsonb_set(result,'{group_progress}',(result->'group_progress')||jsonb_build_object('reserve_total',n,'reserve_left',pending));
 if not me.is_active then
  result:=result||jsonb_build_object('hint',null,'target',null,'targets','[]'::jsonb);
 elsif jsonb_typeof(result->'targets')='array' then
  result:=jsonb_set(result,'{targets}',coalesce((select jsonb_agg(t) from jsonb_array_elements(result->'targets') t
    where exists(select 1 from game.participants p where p.event_id=me.event_id and p.participant_code=t->>'code' and p.is_active)),'[]'::jsonb));
 end if;
 return result;
end $$;

alter table game.claims drop constraint if exists claims_outcome_check;
alter table game.claims add constraint claims_outcome_check check(outcome in (
 'success','already_claimed','wrong_group','invalid_code','own_piece','not_running','stale_generation','admin_claim','reserve_player','reserve_card'));
create or replace function public.game_claim(p_join_token text,p_code text,p_request_id text,p_generation integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me game.participants; s game.game_sessions; pc game.puzzle_pieces; reason text; raw text; tok text; total integer; lit integer;
begin
 select * into me from game.participants where join_token=p_join_token;
 if not found or (p_request_id is not null and char_length(p_request_id) not between 8 and 80) then
  return game.claim_before_roster_20261206(p_join_token,p_code,p_request_id,p_generation); end if;
 select * into s from game.game_sessions where event_id=me.event_id for update;
 if p_generation is distinct from s.active_generation or s.status<>'running'
  or exists(select 1 from game.claims where scanner_player_id=me.id and request_id=p_request_id)
  or (select count(*) from game.claims where scanner_player_id=me.id and created_at>now()-interval '10 seconds')>=15 then
  return game.claim_before_roster_20261206(p_join_token,p_code,p_request_id,p_generation); end if;
 if not me.is_active then reason:='reserve_player';
 else
  raw:=regexp_replace(btrim(coalesce(p_code,'')),'^.*[#?&]p=','');tok:=lower(regexp_replace(left(raw,400),'[^A-Za-z0-9]','','g'));
  select q.* into pc from game.puzzle_pieces q join game.participants h on h.id=q.holder_player_id
   where q.event_id=me.event_id and not h.is_active and (q.qr_token=tok or q.short_code=upper(tok));
  if found then reason:='reserve_card'; end if;
 end if;
 if reason is null then return game.claim_before_roster_20261206(p_join_token,p_code,p_request_id,p_generation); end if;
 perform game.log_claim(me.event_id,s.active_generation,pc,me,reason,p_request_id,'{}'::jsonb);
 select count(*),count(*) filter(where status='claimed') into total,lit from game.puzzle_pieces where event_id=me.event_id;
 return jsonb_build_object('ok',false,'outcome',reason,'generation',s.active_generation,'version',s.version,'status',s.status,'total',total,'claimed',lit);
end $$;

create or replace function public.game_admin_overview(p_token text,p_event text,p_claim_limit integer default 300) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb; e uuid;
begin
 result:=game.overview_before_roster_20261206(p_token,p_event,p_claim_limit);
 if not coalesce((result->>'ok')::boolean,false) then return result; end if;
 select id into e from game.events where slug=lower(coalesce(p_event,'demo'));
 result:=jsonb_set(result,'{participants}',coalesce((select jsonb_agg(j||jsonb_build_object('active',p.is_active) order by p.seq)
   from jsonb_array_elements(result->'participants') j join game.participants p on p.event_id=e and p.seq=(j->>'seq')::integer),'[]'::jsonb));
 result:=jsonb_set(result,'{pieces}',coalesce((select jsonb_agg(j||jsonb_build_object('reserve',not h.is_active) order by q.piece_no)
   from jsonb_array_elements(result->'pieces') j join game.puzzle_pieces q on q.event_id=e and q.piece_no=(j->>'no')::integer
   join game.participants h on h.id=q.holder_player_id),'[]'::jsonb));
 result:=jsonb_set(result,'{health}',(result->'health')||jsonb_build_object(
   'total_players',(select count(*) from game.participants where event_id=e and is_active),
   'online_players',(select count(*) from game.participants where event_id=e and is_active and last_seen>now()-interval '20 seconds'),
   'reserve_cards',(select count(*) from game.participants where event_id=e and not is_active)));
 return result;
end $$;

-- Only authenticated host sessions can use the new public actions; private helpers are not exposed.
revoke all on function public.game_admin_configure_roster(text,text,jsonb) from public;
revoke all on function public.game_admin_activate_reserve(text,text,integer) from public;
do $$ begin
 if exists(select 1 from pg_roles where rolname='anon') then
  grant execute on function public.game_admin_configure_roster(text,text,jsonb) to anon;
  grant execute on function public.game_admin_activate_reserve(text,text,integer) to anon;
 end if;
 if exists(select 1 from pg_roles where rolname='authenticated') then
  grant execute on function public.game_admin_configure_roster(text,text,jsonb) to authenticated;
  grant execute on function public.game_admin_activate_reserve(text,text,integer) to authenticated;
 end if;
end $$;
notify pgrst,'reload schema';

