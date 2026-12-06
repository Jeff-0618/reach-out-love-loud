-- Register a player's name once. Keep the existing account/QR identity and all game state.
create or replace function public.game_set_name(p_join_token text, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me game.participants; v_name text;
begin
  if p_join_token is null or char_length(p_join_token) < 20 or char_length(p_join_token) > 200 then
    return jsonb_build_object('ok',false,'error','UNAUTHORIZED');
  end if;
  -- Serialise two phones using the same printed card: only the first registration can win.
  select * into me from game.participants where join_token=p_join_token for update;
  if not found then return jsonb_build_object('ok',false,'error','UNAUTHORIZED'); end if;
  v_name:=btrim(regexp_replace(regexp_replace(coalesce(p_name,''),'[[:cntrl:]]+',' ','g'),'\s+',' ','g'));
  if char_length(v_name) not between 1 and 20 then return jsonb_build_object('ok',false,'error','BAD_NAME'); end if;
  if me.name_set then
    if me.display_name=v_name then
      return jsonb_build_object('ok',true,'name',me.display_name,'already_set',true);
    end if;
    return jsonb_build_object('ok',false,'error','NAME_LOCKED','name',me.display_name);
  end if;
  update game.participants set display_name=v_name,name_set=true where id=me.id;
  insert into game.admin_audit(event_id,actor,action,detail)
    values(me.event_id,'player','player_set_name',jsonb_build_object('seq',me.seq,'old',me.display_name,'new',v_name));
  perform game.bump(me.event_id);
  return jsonb_build_object('ok',true,'name',v_name);
end $$;

-- Private, deliberate operator action. No progress, targets, group, seat, or printed code is rebuilt.
create or replace function game.reset_player_names(p_event uuid) returns jsonb
language plpgsql set search_path = '' as $$
declare previous jsonb; signature text; n integer;
begin
  if not exists(select 1 from game.events where id=p_event) then raise exception 'NO_EVENT'; end if;
  perform 1 from game.participants where event_id=p_event order by seq for update;
  signature:=game.roster_qr_signature(p_event);
  select jsonb_agg(jsonb_build_object('seq',seq,'name',display_name,'name_set',name_set) order by seq)
    into previous from game.participants where event_id=p_event;
  update game.participants set display_name='玩家（'||seq::text||'）',name_set=false where event_id=p_event;
  get diagnostics n = row_count;
  if signature is distinct from game.roster_qr_signature(p_event) then raise exception 'QR_CHANGED'; end if;
  perform game.audit(p_event,'reset_player_names',jsonb_build_object('count',n,'previous_names',previous));
  perform game.bump(p_event);
  return jsonb_build_object('ok',true,'reset_names',n,'printed_codes_unchanged',true);
end $$;
revoke all on function game.reset_player_names(uuid) from public;
notify pgrst,'reload schema';
