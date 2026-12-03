-- =====================================================================
-- 裹着心的光 — Christmas Interactive Puzzle System : backend core
--
-- Architecture: ALL state + business rules live in PostgreSQL.
--   * Tables + private helper functions : schema `game`   (NOT exposed by the Data API)
--   * Public RPC wrappers               : schema `public`, named game_*  (SECURITY DEFINER)
--   * Browser -> Supabase REST /rpc/game_*  using only the public anon/publishable key.
--   * Authorisation is checked INSIDE each function:
--       player  -> join_token (secret, issued by admin)
--       admin   -> short-lived session token from game_admin_login(passcode)
--   * No service-role key is ever needed by (or shipped to) the browser.
--
-- Atomic claim = row lock on game_sessions (FOR UPDATE) + conditional UPDATE
-- + partial UNIQUE index (one success per piece per generation) as a backstop.
-- =====================================================================

create schema if not exists game;
revoke all on schema game from public;

-- ---------------------------------------------------------------- tables
create table if not exists game.events (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}$'),
  name        text not null,
  created_at  timestamptz not null default now()
);

create table if not exists game.game_sessions (
  id                 uuid primary key default gen_random_uuid(),
  event_id           uuid not null unique references game.events(id) on delete cascade,
  mode               text not null check (mode in ('demo','formal')),
  status             text not null default 'lobby'
                       check (status in ('lobby','running','paused','completed','ended')),
  active_generation  integer not null default 1 check (active_generation >= 1),
  version            bigint  not null default 1,
  started_at         timestamptz,
  completed_at       timestamptz,
  config             jsonb not null default '{}'::jsonb,   -- show_names, show_targets
  screen             jsonb not null default '{}'::jsonb,   -- host remote control of the big screen (banner/spotlight/timer/preview/replay)
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table if not exists game.groups (
  event_id    uuid not null references game.events(id) on delete cascade,
  id          text not null check (id ~ '^[A-Za-z0-9]{1,6}$'),
  name        text not null,
  color       text not null default '#D5AC70',
  sort_order  integer not null default 0,
  primary key (event_id, id)
);

create table if not exists game.participants (
  id                uuid primary key default gen_random_uuid(),
  event_id          uuid not null references game.events(id) on delete cascade,
  seq               integer not null check (seq >= 1),
  display_name      text not null check (char_length(display_name) between 1 and 60),
  group_id          text not null,
  participant_code  text not null,
  age_band          text,
  clue              text,
  join_token        text not null unique,          -- identity credential (secret)
  holder_piece_id   uuid,                           -- piece this person holds
  target_player_id  uuid,                           -- person this participant should look for
  auth_ref          text,                           -- reserved: external identity reference
  last_seen         timestamptz,                    -- last time this player's phone polled the server
  created_at        timestamptz not null default now(),
  unique (event_id, seq),
  unique (event_id, participant_code),
  foreign key (event_id, group_id) references game.groups(event_id, id)
);

-- a player may type their own name on first visit; until then the roster placeholder is shown
alter table game.participants add column if not exists name_set boolean not null default false;

-- PERMANENT SEAT KEYS: the secrets printed on the physical cards.  Seat N always owns the same login QR and the same puzzle QR,
-- whatever the host does later (reset, change group sizes/count, re-initialise).  Only an explicit, typed "REGEN" replaces one.
create table if not exists game.seat_keys (
  seat        integer primary key check (seat between 1 and 400),
  join_token  text not null unique,          -- encoded in the personal LOGIN QR
  qr_token    text not null unique,          -- encoded in the PUZZLE QR the seat's holder shows to others
  short_code  text not null unique,          -- typed fallback for the puzzle QR
  created_at  timestamptz not null default now()
);

create table if not exists game.puzzle_pieces (
  id               uuid primary key default gen_random_uuid(),
  event_id         uuid not null references game.events(id) on delete cascade,
  piece_no         integer not null check (piece_no >= 1),   -- public identifier on the screen
  owner_group_id   text not null,                            -- the group that NEEDS this piece
  holder_player_id uuid not null references game.participants(id) on delete cascade,
  qr_token         text not null unique,                     -- random secret encoded in the QR
  short_code       text not null unique,                     -- manual-entry fallback
  position         jsonb not null,                           -- {"x":0..1,"y":0..1} seed on the painting
  status           text not null default 'available' check (status in ('available','claimed')),
  claimed_at       timestamptz,
  claimed_by       uuid references game.participants(id) on delete set null,
  claimed_via      text check (claimed_via in ('scan','admin')),
  unique (event_id, piece_no),
  unique (event_id, holder_player_id),
  foreign key (event_id, owner_group_id) references game.groups(event_id, id),
  check ((status = 'claimed') = (claimed_at is not null))
);

do $$ begin
  alter table game.participants
    add constraint participants_holder_piece_fk
    foreign key (holder_piece_id) references game.puzzle_pieces(id)
    on delete set null deferrable initially deferred;
exception when duplicate_object then null; end $$;

create table if not exists game.claims (
  id                bigint generated always as identity primary key,
  event_id          uuid not null references game.events(id) on delete cascade,
  generation        integer not null,
  piece_id          uuid references game.puzzle_pieces(id) on delete set null,
  piece_no          integer,
  scanner_player_id uuid references game.participants(id) on delete set null,
  scanner_seq       integer,
  scanner_name      text,
  scanner_group_id  text,
  outcome           text not null check (outcome in (
                      'success','already_claimed','wrong_group','invalid_code','own_piece',
                      'not_running','stale_generation','admin_claim')),
  superseded        boolean not null default false,   -- success later withdrawn by admin
  request_id        text,
  detail            jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now()
);
-- at most ONE live success per piece per generation (backstop to the row lock)
create unique index if not exists claims_one_success_per_piece
  on game.claims (event_id, generation, piece_id)
  where outcome in ('success','admin_claim') and not superseded and piece_id is not null;
-- idempotency: same request id from the same player can only ever be recorded once
create unique index if not exists claims_request_idem
  on game.claims (scanner_player_id, request_id)
  where request_id is not null and scanner_player_id is not null;
create index if not exists claims_recent_by_player on game.claims (scanner_player_id, created_at desc);
create index if not exists claims_event_time on game.claims (event_id, created_at desc);

create table if not exists game.admin_audit (
  id          bigint generated always as identity primary key,
  event_id    uuid references game.events(id) on delete cascade,
  actor       text not null default 'admin',
  action      text not null,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create table if not exists game.admin_credentials (
  id            smallint primary key default 1 check (id = 1),
  salt          text not null,
  passcode_hash text not null,
  updated_at    timestamptz not null default now()
);
create table if not exists game.admin_sessions (
  token_hash text primary key,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen  timestamptz not null default now()
);
create table if not exists game.admin_login_failures (
  id bigint generated always as identity primary key,
  at timestamptz not null default now()
);
create table if not exists game.screen_heartbeats (
  event_id     uuid not null references game.events(id) on delete cascade,
  screen_id    text not null check (char_length(screen_id) between 4 and 64),
  last_seen    timestamptz not null default now(),
  seen_version bigint,
  lit          integer,
  net          text,
  user_agent   text,
  primary key (event_id, screen_id)
);

-- progress snapshots: taken automatically before every reset / restore, so a mistaken reset can be undone
create table if not exists game.snapshots (
  id          bigint generated always as identity primary key,
  event_id    uuid not null references game.events(id) on delete cascade,
  generation  integer not null,
  reason      text not null,
  status      text not null,
  pieces      jsonb not null,            -- [{piece_no, claimed_at, claimed_by_seq, via}]
  taken_at    timestamptz not null default now()
);
create index if not exists snapshots_event on game.snapshots (event_id, id desc);

alter table game.seat_keys          enable row level security;
alter table game.snapshots          enable row level security;
alter table game.events             enable row level security;
alter table game.game_sessions      enable row level security;
alter table game.groups             enable row level security;
alter table game.participants       enable row level security;
alter table game.puzzle_pieces      enable row level security;
alter table game.claims             enable row level security;
alter table game.admin_audit        enable row level security;
alter table game.admin_credentials  enable row level security;
alter table game.admin_sessions     enable row level security;
alter table game.admin_login_failures enable row level security;
alter table game.screen_heartbeats  enable row level security;

-- ------------------------------------------------------ private helpers
create or replace function game.hash_token(p text) returns text
language sql immutable set search_path = '' as
$$ select encode(sha256(convert_to(coalesce(p,''), 'UTF8')), 'hex') $$;

-- 244 bits of randomness (two v4 uuids) as 64 lowercase hex chars
create or replace function game.new_secret() returns text
language sql volatile set search_path = '' as
$$ select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') $$;

-- 8-char manual-entry code, alphabet without I O 0 1 ; uses only the fully random uuid bytes
create or replace function game.new_short_code() returns text
language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  b bytea := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  idx int[] := array[0,1,2,3,4,5,10,11];
  i int; out text := '';
begin
  foreach i in array idx loop
    out := out || substr(alphabet, (get_byte(b, i) % 32) + 1, 1);
  end loop;
  return out;
end $$;

-- 32 lowercase hex chars (122 random bits) - short enough for a clean, easily scanned printed QR
create or replace function game.new_token32() returns text
language sql volatile set search_path = '' as
$$ select replace(gen_random_uuid()::text, '-', '') $$;

-- Create the permanent keys of seats 1..p_n that do not exist yet. Existing seats are NEVER modified.
create or replace function game.ensure_seat_keys(p_n integer) returns integer
language plpgsql set search_path = '' as $$
declare s int; v_code text; v_tries int; v_made int := 0;
begin
  if p_n is null or p_n < 1 or p_n > 400 then raise exception 'seat count must be 1..400'; end if;
  for s in 1 .. p_n loop
    if exists (select 1 from game.seat_keys where seat = s) then continue; end if;
    v_tries := 0;
    loop
      v_code := game.new_short_code();
      exit when not exists (select 1 from game.puzzle_pieces where short_code = v_code)
            and not exists (select 1 from game.seat_keys where short_code = v_code);
      v_tries := v_tries + 1;
      if v_tries > 20 then raise exception 'could not generate unique short code'; end if;
    end loop;
    insert into game.seat_keys(seat, join_token, qr_token, short_code)
    values (s, game.new_token32(), game.new_token32(), v_code);
    v_made := v_made + 1;
  end loop;
  return v_made;
end $$;

create or replace function game.set_admin_passcode(p_passcode text) returns void
language plpgsql set search_path = '' as $$
declare v_salt text := game.new_secret();
begin
  if p_passcode is null or char_length(p_passcode) < 10 then
    raise exception 'passcode must be at least 10 characters';
  end if;
  insert into game.admin_credentials (id, salt, passcode_hash)
  values (1, v_salt, game.hash_token(v_salt || p_passcode))
  on conflict (id) do update
     set salt = excluded.salt, passcode_hash = excluded.passcode_hash, updated_at = now();
  -- changing the passcode signs everyone out  (explicit WHERE: Supabase's pg-safeupdate rejects bare DELETE/UPDATE)
  delete from game.admin_sessions where true;
end $$;

create or replace function game.admin_ok(p_token text) returns boolean
language plpgsql set search_path = '' as $$
declare v_hash text;
begin
  if p_token is null or char_length(p_token) < 20 or char_length(p_token) > 200 then return false; end if;
  v_hash := game.hash_token(p_token);
  update game.admin_sessions set last_seen = now()
   where token_hash = v_hash and expires_at > now();
  return found;
end $$;

create or replace function game.audit(p_event uuid, p_action text, p_detail jsonb default '{}'::jsonb) returns void
language sql set search_path = '' as
$$ insert into game.admin_audit(event_id, action, detail) values (p_event, p_action, coalesce(p_detail,'{}'::jsonb)) $$;

-- bump the version counter (screens/phones compare it) and push a realtime "tick" if available
create or replace function game.bump(p_event uuid) returns bigint
language plpgsql set search_path = '' as $$
declare v_version bigint; v_slug text;
begin
  update game.game_sessions set version = version + 1, updated_at = now()
   where event_id = p_event returning version into v_version;
  select slug into v_slug from game.events where id = p_event;
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    begin
      execute 'select realtime.send($1, $2, $3, false)'
        using jsonb_build_object('v', v_version), 'tick', 'game:' || v_slug;
    exception when others then null;   -- realtime is an accelerator only; polling is the source of truth
    end;
  end if;
  return v_version;
end $$;

create or replace function game.log_claim(
  p_event uuid, p_gen int, p_piece game.puzzle_pieces, p_me game.participants,
  p_outcome text, p_request text, p_detail jsonb default '{}'::jsonb) returns void
language sql set search_path = '' as $$
  insert into game.claims(event_id, generation, piece_id, piece_no, scanner_player_id, scanner_seq,
                          scanner_name, scanner_group_id, outcome, request_id, detail)
  values (p_event, p_gen, p_piece.id, p_piece.piece_no, p_me.id, p_me.seq,
          p_me.display_name, p_me.group_id, p_outcome, p_request, coalesce(p_detail,'{}'::jsonb))
$$;

create or replace function game.take_snapshot(p_event uuid, p_reason text) returns bigint
language plpgsql set search_path = '' as $$
declare s game.game_sessions; v_id bigint;
begin
  select * into s from game.game_sessions where event_id = p_event;
  insert into game.snapshots(event_id, generation, reason, status, pieces)
  select p_event, s.active_generation, left(coalesce(p_reason, ''), 80), s.status,
         coalesce(jsonb_agg(jsonb_build_object('piece_no', p.piece_no, 'claimed_at', p.claimed_at,
                  'claimed_by_seq', c.seq, 'via', p.claimed_via) order by p.piece_no)
                  filter (where p.status = 'claimed'), '[]'::jsonb)
    from game.puzzle_pieces p left join game.participants c on c.id = p.claimed_by
   where p.event_id = p_event
  returning id into v_id;
  delete from game.snapshots
   where event_id = p_event
     and id not in (select id from game.snapshots where event_id = p_event order by id desc limit 30);
  return v_id;
end $$;

-- --------------------------------------------------------- validation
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
     where p.event_id = p_event and p.owner_group_id = h.group_id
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

-- ------------------------------------------------------ initialisation
-- p_groups   : [{"id":"A","name":"琥珀组","color":"#E0A458"}, ...]
-- p_roster   : [{"name":"..","group":"A","age_band":"..","clue":".."}, ...]   (order = seq 1..N)
-- p_positions: [{"x":0.5,"y":0.13}, ...]   exactly N seeds on the painting (0..1)
-- Assignment rule: arrange holders grouped, arrange "owner slots" in the same grouped order
--   and rotate the slots by k = size of the largest group. Provided k <= N/2 this guarantees no
--   participant holds a piece owned by their own group, and group G owns exactly |G| pieces.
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
  v_pos jsonb; v_fixed boolean; v_name text; v_qr text;
begin
  if p_mode not in ('demo','formal') then raise exception 'bad mode'; end if;
  v_n := coalesce(jsonb_array_length(p_roster), 0);
  if v_n < 2 or v_n > 400 then raise exception 'roster size must be 2..400 (got %)', v_n; end if;
  if jsonb_array_length(coalesce(p_positions, '[]'::jsonb)) <> v_n then
    raise exception 'positions count (%) must equal roster size (%)', coalesce(jsonb_array_length(p_positions),0), v_n;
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
  if v_fixed then perform game.ensure_seat_keys(v_n); end if;

  -- participants ; seq = roster order = seat number. A roster entry may omit the name (placeholder "玩家 NN", the player types their own).
  for r in select e as p, o as ord from jsonb_array_elements(p_roster) with ordinality as t(e, o) loop
    if not exists (select 1 from game.groups where event_id = v_event and id = r.p->>'group') then
      raise exception 'roster entry % references unknown group %', r.ord, r.p->>'group';
    end if;
    v_name := nullif(btrim(coalesce(r.p->>'name', '')), '');
    insert into game.participants(event_id, seq, display_name, name_set, group_id, participant_code, age_band, clue, join_token)
    values (v_event, r.ord::int, coalesce(v_name, '玩家 ' || lpad(r.ord::text, 2, '0')),
            coalesce((r.p->>'name_set')::boolean, v_name is not null),
            r.p->>'group', 'P' || lpad(r.ord::text, 2, '0'),
            nullif(btrim(coalesce(r.p->>'age_band','')), ''), nullif(btrim(coalesce(r.p->>'clue','')), ''),
            case when v_fixed then (select k.join_token from game.seat_keys k where k.seat = r.ord::int) else game.new_secret() end);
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

-- ------------------------------------------------------- state builders
create or replace function game.state_json(p_event uuid) returns jsonb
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

-- =====================================================================
-- PUBLIC RPC SURFACE  (everything below is callable with the anon key)
-- =====================================================================

-- Public, read-only: what the big screen / anyone may see (no tokens, no secrets).
create or replace function public.game_state(p_event text default 'demo') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid;
begin
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  return game.state_json(v_event);
end $$;

-- Screen heartbeat: lets the admin see whether the big screen is in sync.
create or replace function public.game_screen_heartbeat(
  p_event text, p_screen_id text, p_version bigint, p_lit integer, p_net text default 'ok', p_ua text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_event uuid;
begin
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null or p_screen_id is null or char_length(p_screen_id) not between 4 and 64 then
    return jsonb_build_object('ok', false);
  end if;
  insert into game.screen_heartbeats(event_id, screen_id, last_seen, seen_version, lit, net, user_agent)
  values (v_event, p_screen_id, now(), p_version, p_lit, left(coalesce(p_net,'ok'), 16), left(coalesce(p_ua,''), 160))
  on conflict (event_id, screen_id) do update
     set last_seen = now(), seen_version = excluded.seen_version, lit = excluded.lit,
         net = excluded.net, user_agent = excluded.user_agent;
  delete from game.screen_heartbeats where last_seen < now() - interval '1 day';
  return jsonb_build_object('ok', true);
end $$;

-- Player: validate identity + return everything the phone needs.
create or replace function public.game_player_state(p_join_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me game.participants; s game.game_sessions; g game.groups; hp game.puzzle_pieces;
  v_show_targets boolean; v_target jsonb := null; t game.participants; v_claimer text;
  v_targets jsonb := null;
  v_hist jsonb; v_gneeded int; v_gclaimed int; v_state jsonb;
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
    'history', v_hist,
    'server_time', now());
end $$;

-- Player: claim a piece by scanning (token) or typing (short code). Idempotent per request id.
create or replace function public.game_claim(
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

-- Player: type / change my own display name (1-20 characters). Authorised only by the personal join token.
create or replace function public.game_set_name(p_join_token text, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me game.participants; v_name text; v_recent int;
begin
  if p_join_token is null or char_length(p_join_token) < 20 or char_length(p_join_token) > 200 then
    return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED');
  end if;
  select * into me from game.participants where join_token = p_join_token;
  if not found then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  v_name := btrim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]+', ' ', 'g'), '\s+', ' ', 'g'));
  if char_length(v_name) not between 1 and 20 then return jsonb_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  select count(*) into v_recent from game.admin_audit
   where event_id = me.event_id and actor = 'player' and action = 'player_set_name'
     and (detail->>'seq')::int = me.seq and created_at > now() - interval '10 minutes';
  if v_recent >= 10 then return jsonb_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  update game.participants set display_name = v_name, name_set = true where id = me.id;
  insert into game.admin_audit(event_id, actor, action, detail)
  values (me.event_id, 'player', 'player_set_name', jsonb_build_object('seq', me.seq, 'old', me.display_name, 'new', v_name));
  perform game.bump(me.event_id);
  return jsonb_build_object('ok', true, 'name', v_name);
end $$;

-- ----------------------------------------------------------- admin API
create or replace function public.game_admin_login(p_passcode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c game.admin_credentials; v_fail int; v_token text;
begin
  select count(*) into v_fail from game.admin_login_failures where at > now() - interval '5 minutes';
  if v_fail >= 8 then return jsonb_build_object('ok', false, 'error', 'LOCKED', 'retry_after_s', 300); end if;
  select * into c from game.admin_credentials where id = 1;
  if not found then return jsonb_build_object('ok', false, 'error', 'NOT_CONFIGURED'); end if;
  if p_passcode is null or char_length(p_passcode) > 200
     or game.hash_token(c.salt || p_passcode) <> c.passcode_hash then
    insert into game.admin_login_failures default values;
    delete from game.admin_login_failures where at < now() - interval '1 day';
    return jsonb_build_object('ok', false, 'error', 'BAD_PASSCODE');
  end if;
  v_token := game.new_secret();
  insert into game.admin_sessions(token_hash, expires_at) values (game.hash_token(v_token), now() + interval '12 hours');
  delete from game.admin_sessions where expires_at < now();
  delete from game.admin_login_failures where true;    -- (explicit WHERE: Supabase's pg-safeupdate rejects bare DELETE)
  return jsonb_build_object('ok', true, 'token', v_token, 'expires_in_s', 12 * 3600);
end $$;

create or replace function public.game_admin_logout(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  delete from game.admin_sessions where token_hash = game.hash_token(p_token);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.game_admin_events(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  return jsonb_build_object('ok', true, 'events', coalesce((
    select jsonb_agg(jsonb_build_object('slug', e.slug, 'name', e.name, 'mode', s.mode, 'status', s.status,
             'generation', s.active_generation,
             'participants', (select count(*) from game.participants p where p.event_id = e.id),
             'claimed', (select count(*) from game.puzzle_pieces p where p.event_id = e.id and p.status = 'claimed'))
           order by e.created_at)
      from game.events e join game.game_sessions s on s.event_id = e.id), '[]'::jsonb));
end $$;

create or replace function public.game_admin_overview(p_token text, p_event text, p_claim_limit integer default 300)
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

create or replace function public.game_admin_validate(p_token text, p_event text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  return game.validate_event(v_event);
end $$;

create or replace function public.game_admin_set_status(p_token text, p_event text, p_status text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid; s game.game_sessions; v_total int; v_claimed int;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  if p_status not in ('running','paused','ended') then return jsonb_build_object('ok', false, 'error', 'BAD_STATUS'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  select * into s from game.game_sessions where event_id = v_event for update;
  select count(*), count(*) filter (where status = 'claimed') into v_total, v_claimed
    from game.puzzle_pieces where event_id = v_event;
  if s.status = 'completed' and p_status in ('running','paused') then
    return jsonb_build_object('ok', false, 'error', 'ALREADY_COMPLETED');
  end if;
  update game.game_sessions
     set status = p_status,
         started_at = case when p_status = 'running' and started_at is null then now() else started_at end
   where event_id = v_event;
  perform game.audit(v_event, 'set_status', jsonb_build_object('from', s.status, 'to', p_status));
  perform game.bump(v_event);
  return game.state_json(v_event);
end $$;

-- Reset progress. Identities and ALL QR codes stay exactly as they are (printed cards keep working). Requires typed confirmation.
-- p_start = true  -> the next round is already RUNNING (scans light the screen at once);
-- p_start = false -> back to "not started" (the host presses Start when ready; scans are blocked until then).
drop function if exists public.game_admin_reset(text, text, text);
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
         active_generation = active_generation + 1
   where event_id = v_event;
  perform game.audit(v_event, 'reset_progress',
         jsonb_build_object('cleared_pieces', v_cleared, 'old_generation', s.active_generation,
                            'new_generation', s.active_generation + 1, 'snapshot_id', v_snap,
                            'started', coalesce(p_start, false)));
  perform game.bump(v_event);
  return game.state_json(v_event);
end $$;

create or replace function public.game_admin_piece_action(
  p_token text, p_event text, p_piece_no integer, p_action text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid; s game.game_sessions; pc game.puzzle_pieces; v_total int; v_claimed int;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  if p_action not in ('reset','force_claim') then return jsonb_build_object('ok', false, 'error', 'BAD_ACTION'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  select * into s from game.game_sessions where event_id = v_event for update;
  select * into pc from game.puzzle_pieces where event_id = v_event and piece_no = p_piece_no for update;
  if pc.id is null then return jsonb_build_object('ok', false, 'error', 'NO_PIECE'); end if;

  if p_action = 'reset' then
    if pc.status <> 'claimed' then return jsonb_build_object('ok', false, 'error', 'NOT_CLAIMED'); end if;
    update game.claims set superseded = true
     where event_id = v_event and piece_id = pc.id and outcome in ('success','admin_claim') and not superseded;
    update game.puzzle_pieces set status = 'available', claimed_at = null, claimed_by = null, claimed_via = null
     where id = pc.id;
    if s.status = 'completed' then
      update game.game_sessions set status = 'running', completed_at = null where event_id = v_event;
    end if;
  else
    if pc.status = 'claimed' then return jsonb_build_object('ok', false, 'error', 'ALREADY_CLAIMED'); end if;
    update game.puzzle_pieces set status = 'claimed', claimed_at = now(), claimed_by = null, claimed_via = 'admin'
     where id = pc.id;
    insert into game.claims(event_id, generation, piece_id, piece_no, outcome, detail)
    values (v_event, s.active_generation, pc.id, pc.piece_no, 'admin_claim',
            jsonb_build_object('note', left(coalesce(p_note,''), 200)));
    select count(*), count(*) filter (where status = 'claimed') into v_total, v_claimed
      from game.puzzle_pieces where event_id = v_event;
    if v_claimed >= v_total then
      update game.game_sessions set status = 'completed', completed_at = now() where event_id = v_event;
    end if;
  end if;
  perform game.audit(v_event, 'piece_' || p_action,
         jsonb_build_object('piece_no', p_piece_no, 'note', left(coalesce(p_note,''), 200),
                            'was_claimed_by', (select display_name from game.participants where id = pc.claimed_by)));
  perform game.bump(v_event);
  return game.state_json(v_event);
end $$;

create or replace function public.game_admin_update_participant(
  p_token text, p_event text, p_seq integer, p_name text, p_clue text default null, p_age_band text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_event uuid; v_old text;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 60 then
    return jsonb_build_object('ok', false, 'error', 'BAD_NAME');
  end if;
  select display_name into v_old from game.participants where event_id = v_event and seq = p_seq;
  if not found then return jsonb_build_object('ok', false, 'error', 'NO_PARTICIPANT'); end if;
  update game.participants
     set display_name = btrim(p_name), name_set = true, clue = nullif(btrim(coalesce(p_clue, '')), ''),
         age_band = nullif(btrim(coalesce(p_age_band, '')), '')
   where event_id = v_event and seq = p_seq;
  perform game.audit(v_event, 'update_participant', jsonb_build_object('seq', p_seq, 'old_name', v_old, 'new_name', btrim(p_name)));
  perform game.bump(v_event);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.game_admin_set_config(p_token text, p_event text, p_show_names boolean, p_show_targets boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_event uuid;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  update game.game_sessions
     set config = config || jsonb_build_object('show_names', p_show_names, 'show_targets', p_show_targets)
   where event_id = v_event;
  perform game.audit(v_event, 'set_config', jsonb_build_object('show_names', p_show_names, 'show_targets', p_show_targets));
  perform game.bump(v_event);
  return jsonb_build_object('ok', true);
end $$;

-- 5-person demo: 3 groups (2+2+1), 5 pieces, fixed seeds on the painting. Requires typed confirmation.
create or replace function public.game_admin_init_demo(p_token text, p_seed text, p_confirm text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_res jsonb; v_event uuid;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  if p_confirm is distinct from 'INIT' then return jsonb_build_object('ok', false, 'error', 'CONFIRM_REQUIRED'); end if;
  v_res := game.init_event(
    'demo', '5-Person Demo', 'demo',
    '[{"id":"A","name":"琥珀组","color":"#E0A458"},
      {"id":"B","name":"月白组","color":"#E9E2D0"},
      {"id":"C","name":"松绿组","color":"#7FA88B"}]'::jsonb,
    '[{"name":"测试员 1","group":"A"},{"name":"测试员 2","group":"A"},
      {"name":"测试员 3","group":"B"},{"name":"测试员 4","group":"B"},
      {"name":"测试员 5","group":"C"}]'::jsonb,
    '[{"x":0.52,"y":0.12},{"x":0.26,"y":0.50},{"x":0.72,"y":0.40},{"x":0.46,"y":0.68},{"x":0.78,"y":0.84}]'::jsonb,
    p_seed,
    '{"show_names":true,"show_targets":true}'::jsonb);
  v_event := (v_res->>'event_id')::uuid;
  -- demo clue = a friendly hint so the 5 testers can find each other
  -- (a participant's clue describes THAT participant; players are shown the clue of their target)
  update game.participants
     set clue = '找 ' || display_name || '（' || group_id || ' 组 · 编号 ' || participant_code || '）', name_set = true
   where event_id = v_event;
  perform game.audit(v_event, 'init_demo', jsonb_build_object('seed_given', nullif(p_seed, '') is not null));
  return jsonb_build_object('ok', true, 'validation', v_res->'validation', 'state', game.state_json(v_event));
end $$;

-- Formal mode: any number of groups / participants (validated). Requires typed confirmation.
create or replace function public.game_admin_init_formal(
  p_token text, p_groups jsonb, p_roster jsonb, p_positions jsonb, p_seed text, p_confirm text,
  p_name text default 'Formal Event') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_res jsonb; v_event uuid;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  if p_confirm is distinct from 'INIT' then return jsonb_build_object('ok', false, 'error', 'CONFIRM_REQUIRED'); end if;
  v_res := game.init_event('formal', coalesce(nullif(p_name, ''), 'Formal Event'), 'formal',
                           p_groups, p_roster, p_positions, p_seed,
                           '{"show_names":true,"show_targets":false}'::jsonb);
  v_event := (v_res->>'event_id')::uuid;
  perform game.audit(v_event, 'init_formal',
         jsonb_build_object('participants', jsonb_array_length(p_roster), 'groups', jsonb_array_length(p_groups)));
  return jsonb_build_object('ok', true, 'validation', v_res->'validation', 'state', game.state_json(v_event));
end $$;

-- =====================================================================
-- HOST CONSOLE: hands-on intervention tools (all admin-session protected, all audited)
-- =====================================================================

-- "The player scanned but nothing lit up": the host lights a piece ON BEHALF of a player.
-- Recorded as an admin_claim attributed to that player; the group rule is NOT enforced (host override)
-- but a mismatch is reported back so the UI can warn.
create or replace function public.game_admin_claim_for(
  p_token text, p_event text, p_piece_no integer, p_player_seq integer, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_event uuid; s game.game_sessions; pc game.puzzle_pieces; me game.participants;
  v_total int; v_claimed int; v_mismatch boolean;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  select * into s from game.game_sessions where event_id = v_event for update;
  select * into pc from game.puzzle_pieces where event_id = v_event and piece_no = p_piece_no for update;
  if pc.id is null then return jsonb_build_object('ok', false, 'error', 'NO_PIECE'); end if;
  select * into me from game.participants where event_id = v_event and seq = p_player_seq;
  if me.id is null then return jsonb_build_object('ok', false, 'error', 'NO_PARTICIPANT'); end if;
  if pc.status = 'claimed' then return jsonb_build_object('ok', false, 'error', 'ALREADY_CLAIMED'); end if;
  v_mismatch := pc.owner_group_id <> me.group_id or pc.holder_player_id = me.id;

  update game.puzzle_pieces
     set status = 'claimed', claimed_at = now(), claimed_by = me.id, claimed_via = 'admin' where id = pc.id;
  insert into game.claims(event_id, generation, piece_id, piece_no, scanner_player_id, scanner_seq,
                          scanner_name, scanner_group_id, outcome, detail)
  values (v_event, s.active_generation, pc.id, pc.piece_no, me.id, me.seq, me.display_name, me.group_id,
          'admin_claim', jsonb_build_object('note', left(coalesce(p_note, ''), 200), 'group_mismatch', v_mismatch));
  select count(*), count(*) filter (where status = 'claimed') into v_total, v_claimed
    from game.puzzle_pieces where event_id = v_event;
  if v_claimed >= v_total then
    update game.game_sessions set status = 'completed', completed_at = now() where event_id = v_event;
  end if;
  perform game.audit(v_event, 'claim_for', jsonb_build_object('piece_no', pc.piece_no, 'player_seq', me.seq,
         'player', me.display_name, 'group_mismatch', v_mismatch, 'note', left(coalesce(p_note, ''), 200)));
  perform game.bump(v_event);
  return game.state_json(v_event) || jsonb_build_object('group_mismatch', v_mismatch);
end $$;

-- Lost phone / leaked link: issue a NEW personal join link (the old one stops working immediately).
-- A permanent seat key (a PRINTED card) is only replaced when the host types REGEN - this is the only way a printed login QR can ever change.
drop function if exists public.game_admin_regen_join(text, text, integer);
create or replace function public.game_admin_regen_join(p_token text, p_event text, p_seq integer, p_confirm text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid; v_old text; v_tok text := game.new_token32(); v_name text; v_printed boolean;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  select join_token, display_name into v_old, v_name from game.participants where event_id = v_event and seq = p_seq;
  if v_old is null then return jsonb_build_object('ok', false, 'error', 'NO_PARTICIPANT'); end if;
  v_printed := exists (select 1 from game.seat_keys where seat = p_seq and join_token = v_old);
  if v_printed and p_confirm is distinct from 'REGEN' then return jsonb_build_object('ok', false, 'error', 'PRINTED_CARD'); end if;
  update game.participants set join_token = v_tok, last_seen = null where event_id = v_event and seq = p_seq;
  if v_printed then update game.seat_keys set join_token = v_tok where seat = p_seq; end if;
  perform game.audit(v_event, 'regen_join', jsonb_build_object('seq', p_seq, 'name', v_name, 'printed_card', v_printed));
  return jsonb_build_object('ok', true, 'join_token', v_tok);
end $$;

-- Lost / photographed QR card: issue a NEW QR + short code for one piece (the old ones stop working).
-- A permanent seat key (a PRINTED card) is only replaced when the host types REGEN.
drop function if exists public.game_admin_regen_qr(text, text, integer);
create or replace function public.game_admin_regen_qr(p_token text, p_event text, p_piece_no integer, p_confirm text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid; v_code text; v_tries int := 0; v_id uuid; v_old text; v_seat int; v_tok text := game.new_token32(); v_printed boolean;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  select q.id, q.qr_token, h.seq into v_id, v_old, v_seat
    from game.puzzle_pieces q join game.participants h on h.id = q.holder_player_id
   where q.event_id = v_event and q.piece_no = p_piece_no;
  if v_id is null then return jsonb_build_object('ok', false, 'error', 'NO_PIECE'); end if;
  v_printed := exists (select 1 from game.seat_keys where seat = v_seat and qr_token = v_old);
  if v_printed and p_confirm is distinct from 'REGEN' then return jsonb_build_object('ok', false, 'error', 'PRINTED_CARD'); end if;
  loop
    v_code := game.new_short_code();
    exit when not exists (select 1 from game.puzzle_pieces where short_code = v_code)
          and not exists (select 1 from game.seat_keys where short_code = v_code);
    v_tries := v_tries + 1; if v_tries > 20 then raise exception 'short code generation failed'; end if;
  end loop;
  update game.puzzle_pieces set qr_token = case when v_printed then v_tok else game.new_secret() end, short_code = v_code where id = v_id;
  if v_printed then update game.seat_keys set qr_token = v_tok, short_code = v_code where seat = v_seat; end if;
  perform game.audit(v_event, 'regen_qr', jsonb_build_object('piece_no', p_piece_no, 'seat', v_seat, 'printed_card', v_printed));
  perform game.bump(v_event);
  return jsonb_build_object('ok', true);
end $$;

-- Remote control of the big screen: banner / spotlight / timer / preview / replay.
create or replace function public.game_admin_screen(
  p_token text, p_event text, p_action text, p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid; sc jsonb; v_text text; v_secs int; v_no int; v_min int; v_label text;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  select screen into sc from game.game_sessions where event_id = v_event for update;
  p_payload := coalesce(p_payload, '{}'::jsonb);

  if p_action = 'banner' then
    v_text := left(btrim(coalesce(p_payload->>'text', '')), 120);
    if v_text = '' then return jsonb_build_object('ok', false, 'error', 'BAD_TEXT'); end if;
    v_secs := least(greatest(coalesce((p_payload->>'seconds')::int, 20), 3), 3600);
    sc := sc || jsonb_build_object('banner', jsonb_build_object(
            'text', v_text, 'until', now() + make_interval(secs => v_secs),
            'id', coalesce((sc->'banner'->>'id')::int, 0) + 1));
  elsif p_action = 'clear_banner' then
    sc := sc - 'banner';
  elsif p_action = 'spotlight' then
    v_no := (p_payload->>'piece_no')::int;
    if v_no is null then sc := sc - 'spotlight';
    else
      if not exists (select 1 from game.puzzle_pieces where event_id = v_event and piece_no = v_no) then
        return jsonb_build_object('ok', false, 'error', 'NO_PIECE');
      end if;
      v_secs := least(greatest(coalesce((p_payload->>'seconds')::int, 5), 2), 120);       -- default 5 s (host can ask for 2-120)
      sc := sc || jsonb_build_object('spotlight', jsonb_build_object(
              'piece_no', v_no, 'until', now() + make_interval(secs => v_secs),
              'id', coalesce((sc->'spotlight'->>'id')::int, 0) + 1));
    end if;
  elsif p_action = 'timer' then
    v_min := least(greatest(coalesce((p_payload->>'minutes')::int, 10), 1), 180);
    v_label := left(btrim(coalesce(p_payload->>'label', '')), 40);
    sc := sc || jsonb_build_object('timer', jsonb_build_object(
            'label', v_label, 'ends_at', now() + make_interval(mins => v_min), 'total_s', v_min * 60,
            'id', coalesce((sc->'timer'->>'id')::int, 0) + 1));
  elsif p_action = 'clear_timer' then
    sc := sc - 'timer';
  elsif p_action = 'preview' then
    sc := sc || jsonb_build_object('preview', coalesce((p_payload->>'on')::boolean, false));
  elsif p_action = 'replay' then
    sc := sc || jsonb_build_object('replay', coalesce((sc->>'replay')::int, 0) + 1);
  else
    return jsonb_build_object('ok', false, 'error', 'BAD_ACTION');
  end if;

  update game.game_sessions set screen = sc where event_id = v_event;
  perform game.audit(v_event, 'screen_' || p_action, p_payload);
  perform game.bump(v_event);
  return game.state_json(v_event);
end $$;

create or replace function public.game_admin_group_update(
  p_token text, p_event text, p_group_id text, p_name text, p_color text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid; v_old text;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 30 or p_color !~ '^#[0-9A-Fa-f]{6}$' then
    return jsonb_build_object('ok', false, 'error', 'BAD_INPUT');
  end if;
  select name into v_old from game.groups where event_id = v_event and id = p_group_id;
  if not found then return jsonb_build_object('ok', false, 'error', 'NO_GROUP'); end if;
  update game.groups set name = btrim(p_name), color = p_color where event_id = v_event and id = p_group_id;
  perform game.audit(v_event, 'group_update', jsonb_build_object('group', p_group_id, 'old_name', v_old, 'name', btrim(p_name), 'color', p_color));
  perform game.bump(v_event);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.game_admin_snapshot(p_token text, p_event text, p_reason text default 'manual') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid; v_id bigint;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  v_id := game.take_snapshot(v_event, coalesce(nullif(btrim(p_reason), ''), 'manual'));
  perform game.audit(v_event, 'snapshot', jsonb_build_object('snapshot_id', v_id));
  return jsonb_build_object('ok', true, 'snapshot_id', v_id);
end $$;

-- Undo a mistaken reset (or any change): put the pieces back exactly as they were in a snapshot.
create or replace function public.game_admin_restore(p_token text, p_event text, p_snapshot_id bigint, p_confirm text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_event uuid; s game.game_sessions; snap game.snapshots; r record; v_pid uuid; me game.participants;
  v_total int; v_claimed int; v_before bigint;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  if p_confirm is distinct from 'RESTORE' then return jsonb_build_object('ok', false, 'error', 'CONFIRM_REQUIRED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  select * into snap from game.snapshots where id = p_snapshot_id and event_id = v_event;
  if not found then return jsonb_build_object('ok', false, 'error', 'NO_SNAPSHOT'); end if;
  select * into s from game.game_sessions where event_id = v_event for update;

  v_before := game.take_snapshot(v_event, 'before restore #' || p_snapshot_id || ' (auto)');
  update game.claims set superseded = true
   where event_id = v_event and generation = s.active_generation
     and outcome in ('success','admin_claim') and not superseded;
  update game.puzzle_pieces set status = 'available', claimed_at = null, claimed_by = null, claimed_via = null
   where event_id = v_event;

  for r in select * from jsonb_to_recordset(snap.pieces)
             as x(piece_no int, claimed_at timestamptz, claimed_by_seq int, via text)
  loop
    select * into me from game.participants where event_id = v_event and seq = r.claimed_by_seq;
    update game.puzzle_pieces
       set status = 'claimed', claimed_at = coalesce(r.claimed_at, now()), claimed_by = me.id,
           claimed_via = coalesce(r.via, 'admin')
     where event_id = v_event and piece_no = r.piece_no returning id into v_pid;
    if v_pid is not null then
      insert into game.claims(event_id, generation, piece_id, piece_no, scanner_player_id, scanner_seq,
                              scanner_name, scanner_group_id, outcome, detail)
      values (v_event, s.active_generation, v_pid, r.piece_no, me.id, me.seq, me.display_name, me.group_id,
              'admin_claim', jsonb_build_object('restored_from_snapshot', p_snapshot_id));
    end if;
  end loop;

  select count(*), count(*) filter (where status = 'claimed') into v_total, v_claimed
    from game.puzzle_pieces where event_id = v_event;
  update game.game_sessions
     set status = case when v_claimed >= v_total and v_total > 0 then 'completed' else 'paused' end,
         completed_at = case when v_claimed >= v_total and v_total > 0 then now() else null end
   where event_id = v_event;
  perform game.audit(v_event, 'restore_snapshot', jsonb_build_object('snapshot_id', p_snapshot_id,
         'restored_pieces', v_claimed, 'safety_snapshot_id', v_before));
  perform game.bump(v_event);
  return game.state_json(v_event);
end $$;

-- Move the glowing "seed" of every piece to match the active painting (positions[i] -> piece_no i+1).
-- Does NOT touch tokens, QR codes, groups or progress, so cards/links already handed out stay valid.
create or replace function public.game_admin_set_positions(p_token text, p_event text, p_positions jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid; v_n int; v_i int; v_x numeric; v_y numeric;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select id into v_event from game.events where slug = lower(coalesce(p_event, 'demo'));
  if v_event is null then return jsonb_build_object('ok', false, 'error', 'NO_EVENT'); end if;
  select count(*) into v_n from game.puzzle_pieces where event_id = v_event;
  if p_positions is null or jsonb_typeof(p_positions) <> 'array' or jsonb_array_length(p_positions) <> v_n then
    return jsonb_build_object('ok', false, 'error', 'BAD_POSITIONS');
  end if;
  for v_i in 0 .. v_n - 1 loop
    v_x := (p_positions -> v_i ->> 'x')::numeric; v_y := (p_positions -> v_i ->> 'y')::numeric;
    if v_x is null or v_y is null or v_x not between 0 and 1 or v_y not between 0 and 1 then
      return jsonb_build_object('ok', false, 'error', 'BAD_POSITIONS');
    end if;
  end loop;
  for v_i in 0 .. v_n - 1 loop
    update game.puzzle_pieces
       set position = jsonb_build_object('x', (p_positions -> v_i ->> 'x')::numeric, 'y', (p_positions -> v_i ->> 'y')::numeric)
     where event_id = v_event and piece_no = v_i + 1;
  end loop;
  perform game.audit(v_event, 'set_positions', jsonb_build_object('pieces', v_n));
  perform game.bump(v_event);
  return game.state_json(v_event);
end $$;

-- Change the admin passcode from the console (needs the current passcode; signs every admin session out).
create or replace function public.game_admin_change_passcode(p_token text, p_old text, p_new text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c game.admin_credentials; v_fail int;
begin
  if not game.admin_ok(p_token) then return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED'); end if;
  select count(*) into v_fail from game.admin_login_failures where at > now() - interval '5 minutes';
  if v_fail >= 8 then return jsonb_build_object('ok', false, 'error', 'LOCKED'); end if;
  select * into c from game.admin_credentials where id = 1;
  if p_old is null or game.hash_token(c.salt || p_old) <> c.passcode_hash then
    insert into game.admin_login_failures default values;
    return jsonb_build_object('ok', false, 'error', 'BAD_PASSCODE');
  end if;
  if p_new is null or char_length(p_new) < 10 or char_length(p_new) > 200 then
    return jsonb_build_object('ok', false, 'error', 'WEAK_PASSCODE');
  end if;
  perform game.set_admin_passcode(p_new);
  insert into game.admin_audit(event_id, action, detail) values (null, 'change_passcode', '{}'::jsonb);
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------------------- permanent cards
-- Seats 1..120 get their permanent keys right away (existing seats are never touched), so cards can be printed before any roster exists.
select game.ensure_seat_keys(120);
-- testers of the 5-person demo already have names: do not ask them to type one
update game.participants p set name_set = true
  from game.game_sessions s where s.event_id = p.event_id and s.mode = 'demo' and not p.name_set;

-- ------------------------------------------------------------- grants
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
