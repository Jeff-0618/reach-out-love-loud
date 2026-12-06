-- game.init_event: a roster entry may carry an optional "seat" so an event can use only some of the printed cards.
--
-- Why: the printed seat cards are fixed (seat n = card n, with its permanent QR keys). When the head-count or the group sizes
-- change, a printed card may have to stay in the drawer. Before this, seats were always 1..N, so skipping a card was impossible
-- without leaving an empty seat in the game (somebody would be pointed at a person who does not exist).
--
-- Usage: roster = [{"group":"A","seat":1}, {"group":"A","seat":2}, ... {"group":"B","seat":9}, ...] with strictly increasing seat numbers.
-- Without "seat" the behaviour is byte-for-byte the same as before (seat = position in the roster).
-- Seat keys (join / QR tokens) are still the permanent game.seat_keys rows; nothing here creates, changes or removes a printed key
-- (ensure_seat_keys only ADDS keys that do not exist yet).

create or replace function game.init_event(
  p_slug text, p_name text, p_mode text, p_groups jsonb, p_roster jsonb, p_positions jsonb,
  p_seed text, p_config jsonb default '{}'::jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_event uuid; v_n int; v_k int; v_gen int;
  v_seed text := coalesce(nullif(p_seed, ''), game.new_secret());
  v_group_order text[]; v_slots text[] := '{}'; v_holders uuid[] := '{}';
  v_ids uuid[]; v_pids uuid[]; v_piece_no int[]; v_owner text; v_idx int;
  r record; v_code text; v_tries int; v_piece_id uuid; v_validation jsonb;
  v_pos jsonb; v_fixed boolean; v_name text; v_qr text; v_seat int; v_max_seat int;
begin
  if p_mode not in ('demo','formal') then raise exception 'bad mode'; end if;
  v_n := coalesce(jsonb_array_length(p_roster), 0);
  if v_n < 2 or v_n > 400 then raise exception 'roster size must be 2..400 (got %)', v_n; end if;
  if jsonb_array_length(coalesce(p_positions, '[]'::jsonb)) <> v_n then
    raise exception 'positions count (%) must equal roster size (%)', coalesce(jsonb_array_length(p_positions),0), v_n;
  end if;

  -- Optional "seat": a roster entry may name the permanent seat (printed card) it uses. Without it the seat is the roster
  -- position (1..N), exactly as before. With it the seats may skip numbers (printed cards that are not handed out).
  v_max_seat := v_n;
  if exists (select 1 from jsonb_array_elements(p_roster) e where e->>'seat' is not null) then
    if exists (select 1 from jsonb_array_elements(p_roster) e where e->>'seat' is null or e->>'seat' !~ '^[0-9]{1,3}$' or (e->>'seat')::int < 1) then
      raise exception 'when "seat" is used, every roster entry needs a seat number 1..999';
    end if;
    if exists (select 1 from (select (e->>'seat')::int as s, lag((e->>'seat')::int) over (order by o) as ps
                                from jsonb_array_elements(p_roster) with ordinality as t(e, o)) z where z.ps is not null and z.s <= z.ps) then
      raise exception 'seat numbers must be strictly increasing in roster order';
    end if;
    select max((e->>'seat')::int) into v_max_seat from jsonb_array_elements(p_roster) e;
    if v_max_seat > 400 then raise exception 'seat number must be <= 400'; end if;
  end if;

  select id into v_event from game.events where slug = p_slug;
  if v_event is null then
    insert into game.events(slug, name) values (p_slug, p_name) returning id into v_event;
    insert into game.game_sessions(event_id, mode, config) values (v_event, p_mode, coalesce(p_config,'{}'::jsonb));
  else
    -- wipe previous roster/pieces; claims history of the old roster is dropped with the participants
    delete from game.claims where event_id = v_event;
    delete from game.puzzle_pieces where event_id = v_event;
    delete from game.participants where event_id = v_event;
    delete from game.groups where event_id = v_event;
    delete from game.screen_heartbeats where event_id = v_event;
    update game.events set name = p_name where id = v_event;
    update game.game_sessions
       set mode = p_mode, status = 'lobby', started_at = null, completed_at = null,
           active_generation = active_generation + 1, screen = '{}'::jsonb,
           config = coalesce(p_config, '{}'::jsonb), updated_at = now()
     where event_id = v_event;
  end if;

  -- groups
  insert into game.groups(event_id, id, name, color, sort_order)
  select v_event, g->>'id', coalesce(g->>'name', g->>'id'), coalesce(g->>'color', '#D5AC70'), (o - 1)::int
    from jsonb_array_elements(p_groups) with ordinality as t(g, o);

  -- FORMAL events use the permanent seat keys (printed cards stay valid); the demo uses throw-away random secrets.
  v_fixed := (p_mode = 'formal');
  if v_fixed then perform game.ensure_seat_keys(v_max_seat); end if;

  -- participants ; seq = seat number (= roster order unless the roster names its seats). A roster entry may omit the name (placeholder "玩家 NN", the player types their own).
  for r in select e as p, o as ord from jsonb_array_elements(p_roster) with ordinality as t(e, o) loop
    if not exists (select 1 from game.groups where event_id = v_event and id = r.p->>'group') then
      raise exception 'roster entry % references unknown group %', r.ord, r.p->>'group';
    end if;
    v_name := nullif(btrim(coalesce(r.p->>'name', '')), '');
    v_seat := coalesce((r.p->>'seat')::int, r.ord::int);
    insert into game.participants(event_id, seq, display_name, name_set, group_id, participant_code, age_band, clue, join_token)
    values (v_event, v_seat, coalesce(v_name, '玩家 ' || lpad(v_seat::text, 2, '0')),
            coalesce((r.p->>'name_set')::boolean, v_name is not null),
            r.p->>'group', 'P' || lpad(v_seat::text, 2, '0'),
            nullif(btrim(coalesce(r.p->>'age_band','')), ''), nullif(btrim(coalesce(r.p->>'clue','')), ''),
            case when v_fixed then (select k.join_token from game.seat_keys k where k.seat = v_seat) else game.new_secret() end);
  end loop;

  -- grouped holder order (deterministic from seed)
  select array_agg(gid order by ord) into v_group_order from (
    select g.id as gid, md5(v_seed || ':g:' || g.id) as ord from game.groups g
     where g.event_id = v_event and exists (select 1 from game.participants x where x.event_id = v_event and x.group_id = g.id)
  ) s;
  v_k := (select max(c) from (select count(*) c from game.participants where event_id = v_event group by group_id) z);
  if v_k * 2 > v_n then
    raise exception 'INFEASIBLE: largest group (%) is more than half of % participants - cannot give every group only other groups'' pieces', v_k, v_n;
  end if;

  foreach v_owner in array v_group_order loop
    for r in select id, md5(v_seed || ':m:' || seq) as ord from game.participants
              where event_id = v_event and group_id = v_owner order by 2 loop
      v_holders := v_holders || r.id;
      v_slots := v_slots || v_owner;
    end loop;
  end loop;

  -- piece numbers: random permutation of 1..N (so lighting order / position is independent of group)
  select array_agg(n order by md5(v_seed || ':p:' || n)) into v_piece_no from generate_series(1, v_n) n;

  for v_idx in 1 .. v_n loop
    v_owner := v_slots[((v_idx - 1 + v_k) % v_n) + 1];
    v_pos := p_positions -> (v_piece_no[v_idx] - 1);
    v_tries := 0;
    if v_fixed then
      -- the puzzle QR belongs to the SEAT of the person who carries it, never to the (re-shuffled) piece number
      select k.qr_token, k.short_code into v_qr, v_code
        from game.seat_keys k join game.participants h on h.seq = k.seat
       where h.id = v_holders[v_idx];
    else
      v_qr := game.new_secret();
      loop
        v_code := game.new_short_code();
        exit when not exists (select 1 from game.puzzle_pieces where short_code = v_code)
              and not exists (select 1 from game.seat_keys where short_code = v_code);
        v_tries := v_tries + 1;
        if v_tries > 20 then raise exception 'could not generate unique short code'; end if;
      end loop;
    end if;
    insert into game.puzzle_pieces(event_id, piece_no, owner_group_id, holder_player_id, qr_token, short_code, position)
    values (v_event, v_piece_no[v_idx], v_owner, v_holders[v_idx], v_qr, v_code,
            jsonb_build_object('x', (v_pos->>'x')::numeric, 'y', (v_pos->>'y')::numeric))
    returning id into v_piece_id;
    update game.participants set holder_piece_id = v_piece_id where id = v_holders[v_idx];
  end loop;

  -- who should each participant look for: i-th member of group G -> i-th piece owned by G
  for r in
    with members as (
      select id, group_id, row_number() over (partition by group_id order by seq) rn
        from game.participants where event_id = v_event),
    owned as (
      select owner_group_id, holder_player_id, row_number() over (partition by owner_group_id order by piece_no) rn
        from game.puzzle_pieces where event_id = v_event)
    select m.id as me, o.holder_player_id as target
      from members m join owned o on o.owner_group_id = m.group_id and o.rn = m.rn
  loop
    update game.participants set target_player_id = r.target where id = r.me;
  end loop;

  v_validation := game.validate_event(v_event);
  if not (v_validation->>'ok')::boolean then
    raise exception 'VALIDATION FAILED: %', v_validation->>'problems';
  end if;

  perform game.bump(v_event);
  return jsonb_build_object('ok', true, 'event_id', v_event, 'validation', v_validation);
end $$;
