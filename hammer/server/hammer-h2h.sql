-- Hammer head-to-head: challenge another curler (from Hammer or Headpin), then play a live game, stone by stone.
-- Money works like Headpin's virtual matches: a 1,000-token entry each when the game starts, plus an optional bet
-- (25 tokens or more) that the winner takes. Both players must be Hammer members to send, accept and play.

create table if not exists public.hammer_matches (
  id uuid primary key default gen_random_uuid(),
  a uuid not null references auth.users(id) on delete cascade,
  b uuid not null references auth.users(id) on delete cascade,
  ends smallint not null default 4 check (ends in (4, 8)),
  status text not null default 'pending' check (status in ('pending','open','live','done','declined','cancelled','expired','calledoff')),
  stake integer not null default 0 check (stake >= 0),
  a_held integer not null default 0,
  offer_by uuid,
  offer_n integer not null default 0,
  src text not null default 'hammer' check (src in ('hammer','headpin')),
  a_here timestamptz, b_here timestamptz,
  seq integer not null default 0,
  clock_who uuid, clock_at timestamptz,
  misses_a integer not null default 0, misses_b integer not null default 0,
  a_score integer, b_score integer, winner uuid, forfeit_by uuid,
  created_at timestamptz not null default now(), accepted_at timestamptz, started_at timestamptz, finished_at timestamptz,
  updated_at timestamptz not null default now(),
  check (a <> b)
);
create index if not exists hammer_matches_a on public.hammer_matches (a, status);
create index if not exists hammer_matches_b on public.hammer_matches (b, status);
alter table public.hammer_matches enable row level security;
create policy "hammer_matches: the two curlers read" on public.hammer_matches for select to authenticated using ((select auth.uid()) = a or (select auth.uid()) = b);
revoke all on public.hammer_matches from anon, authenticated;
grant select on public.hammer_matches to authenticated;

-- the game itself: kept away from the players' devices, changed only by the hammer-h2h function
create table if not exists private.hammer_match_state (
  match_id uuid primary key references public.hammer_matches(id) on delete cascade,
  state jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists private.hammer_match_events (
  match_id uuid not null references public.hammer_matches(id) on delete cascade,
  seq integer not null,
  ev jsonb not null,
  at timestamptz not null default now(),
  primary key (match_id, seq)
);
alter table private.hammer_match_state enable row level security;
alter table private.hammer_match_events enable row level security;
revoke all on private.hammer_match_state, private.hammer_match_events from anon, authenticated;

create or replace function private.hammer_name(u uuid) returns text language sql stable security definer set search_path to '' as $$
  select coalesce((select p.display_name from public.profiles p where p.user_id = u), 'A curler') $$;

-- is this curler playing a live head-to-head right now?
create or replace function private.hammer_h2h_busy(u uuid) returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.hammer_matches m where m.status = 'live' and u in (m.a, m.b)) $$;

create or replace function public.hammer_h2h_challenge(opponent uuid, ends integer default 4, stake integer default 0, src text default 'hammer')
returns uuid language plpgsql security definer set search_path to '' as $$
declare me uuid := (select auth.uid()); mid uuid; s integer := coalesce(stake, 0); e integer := coalesce(ends, 4); sr text := coalesce(src, 'hammer');
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if private.blocked(me, 'challenge') then raise exception 'Challenges are turned off for your account.' using errcode = '42501'; end if;
  if opponent is null or opponent = me then raise exception 'Pick another curler.' using errcode = '22023'; end if;
  if private.blocked(opponent, 'challenge') then raise exception 'That curler can''t be challenged right now.' using errcode = '55006'; end if;
  if e not in (4, 8) then raise exception 'Pick 4 or 8 ends.' using errcode = '22023'; end if;
  if sr not in ('hammer', 'headpin') then sr := 'hammer'; end if;
  if s < 0 or (s > 0 and s < 25) or s > 100000000 then raise exception 'A bet is 25 tokens or more, or nothing for a friendly match.' using errcode = '22023'; end if;
  if not private.hammer_is_member(me) then raise exception 'Challenges are for Hammer members. Join Hammer to challenge other curlers.' using errcode = '42501', hint = 'join'; end if;
  if not exists (select 1 from public.profiles p where p.user_id = me) then raise exception 'Set your leaderboard name first.' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles p where p.user_id = opponent) then raise exception 'That player can''t be challenged yet.' using errcode = '22023'; end if;
  if exists (select 1 from public.hammer_matches m where m.status in ('pending','open','live') and ((m.a = me and m.b = opponent) or (m.a = opponent and m.b = me))) then
    raise exception 'You already have a curling match going with %.', private.hammer_name(opponent) using errcode = '23505'; end if;
  if (select count(*) from public.hammer_matches m where m.a = me and m.status = 'pending') >= 10 then raise exception 'You have too many unanswered challenges.' using errcode = '54000'; end if;
  perform pg_advisory_xact_lock(hashtext(me::text));
  perform private.ensure_start(me);
  if private.balance(me) < 1000 + s then
    raise exception 'You need % to send this challenge (the 1,000-token entry%). You have %. Get more in the Store.', private.cash(1000 + s),
      case when s > 0 then ' plus your ' || private.cash(s) || ' bet' else '' end, private.cash(private.balance(me)) using errcode = '22023'; end if;
  insert into public.hammer_matches (a, b, ends, stake, a_held, offer_by, src) values (me, opponent, e, s, s, me, sr) returning id into mid;
  if s > 0 then insert into public.play_ledger (user_id, amount_cents, kind, ref, note) values (me, -s, 'hammer_h2h_stake', mid::text, 'Hammer challenge bet (held until the challenge is answered)'); end if;
  return mid;
end $$;

create or replace function public.hammer_h2h_counter(m uuid, amount integer)
returns text language plpgsql security definer set search_path to '' as $$
declare me uuid := (select auth.uid()); mt public.hammer_matches; v integer := coalesce(amount, -1); have integer;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if private.blocked(me, 'challenge') then raise exception 'Challenges are turned off for your account.' using errcode = '42501'; end if;
  select * into mt from public.hammer_matches where id = m and me in (a, b) for update;
  if not found or mt.status <> 'pending' then raise exception 'That challenge is no longer open.' using errcode = '22023'; end if;
  if mt.offer_by is not distinct from me then raise exception 'Wait for the other curler to answer your offer.' using errcode = '55000'; end if;
  if v < 0 or (v > 0 and v < 25) or v > 100000000 then raise exception 'A bet is 25 tokens or more, or nothing for a friendly match.' using errcode = '22023'; end if;
  if v = mt.stake then raise exception 'That is the same bet. Tap Accept to agree to it.' using errcode = '22023'; end if;
  if mt.offer_n >= 30 then raise exception 'That''s a lot of offers. Accept the last one, or leave the challenge.' using errcode = '54000'; end if;
  perform private.ensure_start(me);
  have := private.balance(me);
  if me = mt.a then have := have + mt.a_held; end if;
  if have < 1000 + v then raise exception 'You need % for that offer (the 1,000-token entry plus the bet). You have %.', private.cash(1000 + v), private.cash(have) using errcode = '22023'; end if;
  if mt.a_held > 0 then insert into public.play_ledger (user_id, amount_cents, kind, ref, note) values (mt.a, mt.a_held, 'hammer_h2h_refund', m::text || ':back:' || mt.offer_n, 'New bet offered: held bet returned'); end if;
  if me = mt.a and v > 0 then insert into public.play_ledger (user_id, amount_cents, kind, ref, note) values (me, -v, 'hammer_h2h_stake', m::text || ':hold:' || (mt.offer_n + 1), 'Hammer challenge bet (held until the challenge is answered)'); end if;
  update public.hammer_matches set stake = v, offer_by = me, offer_n = mt.offer_n + 1, a_held = case when me = mt.a then v else 0 end, updated_at = now() where id = m;
  return 'offered';
end $$;

create or replace function public.hammer_h2h_respond(m uuid, accept boolean)
returns text language plpgsql security definer set search_path to '' as $$
declare me uuid := (select auth.uid()); mt public.hammer_matches; da integer; need_me integer; other uuid; need_other integer;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  perform pg_advisory_xact_lock(hashtext(me::text));
  select * into mt from public.hammer_matches where id = m and me in (a, b) and status = 'pending' for update;
  if not found then raise exception 'That challenge is no longer open.' using errcode = '22023'; end if;
  if not coalesce(accept, false) then
    update public.hammer_matches set status = case when me = mt.a then 'cancelled' else 'declined' end, finished_at = now(), updated_at = now() where id = m;
    if mt.a_held > 0 then insert into public.play_ledger (user_id, amount_cents, kind, ref, note) values (mt.a, mt.a_held, 'hammer_h2h_refund', m::text, 'Challenge ended with no deal: bet returned'); end if;
    return 'declined';
  end if;
  if private.blocked(me, 'challenge') then raise exception 'Challenges are turned off for your account.' using errcode = '42501'; end if;
  if coalesce(mt.offer_by, mt.a) = me then raise exception 'Wait for the other curler to answer your offer.' using errcode = '55000'; end if;
  if not private.hammer_is_member(me) then raise exception 'Curling challenges are for Hammer members. Join Hammer to accept.' using errcode = '42501', hint = 'join'; end if;
  other := case when me = mt.a then mt.b else mt.a end;
  if not private.hammer_is_member(other) then raise exception '%''s Hammer membership has ended, so this match can''t start.', private.hammer_name(other) using errcode = '55006'; end if;
  perform private.ensure_start(mt.a); perform private.ensure_start(mt.b);
  da := greatest(0, mt.stake - mt.a_held);
  if me = mt.b then need_me := 1000 + mt.stake; need_other := 1000 + da; else need_me := 1000 + da; need_other := 1000 + mt.stake; end if;
  if private.balance(me) < need_me then
    raise exception 'You need % to play this match (the 1,000-token entry%). You have %. Get more in the Store.', private.cash(need_me),
      case when mt.stake > 0 then ' plus the ' || private.cash(mt.stake) || ' bet' else '' end, private.cash(private.balance(me)) using errcode = '22023'; end if;
  if private.balance(other) < need_other then raise exception '% doesn''t have enough tokens for this match right now, so it can''t start yet.', private.hammer_name(other) using errcode = '22023'; end if;
  if da > 0 then insert into public.play_ledger (user_id, amount_cents, kind, ref, note) values (mt.a, -da, 'hammer_h2h_stake', m::text || ':agreed', 'Hammer challenge bet'); end if;
  if mt.stake > 0 then insert into public.play_ledger (user_id, amount_cents, kind, ref, note) values (mt.b, -mt.stake, 'hammer_h2h_stake', m::text, 'Hammer challenge bet'); end if;
  update public.hammer_matches set status = 'open', accepted_at = now(), a_held = mt.stake, updated_at = now() where id = m;
  return 'open';
end $$;

-- refunds both bets of an accepted match that never finished
create or replace function private.hammer_h2h_refund_both(mt public.hammer_matches, why text) returns void language plpgsql security definer set search_path to '' as $$
begin
  if mt.stake > 0 then
    insert into public.play_ledger (user_id, amount_cents, kind, ref, note) values
      (mt.a, mt.stake, 'hammer_h2h_refund', mt.id::text, why), (mt.b, mt.stake, 'hammer_h2h_refund', mt.id::text, why)
    on conflict (user_id, kind, ref) do nothing;
  end if;
end $$;

-- the end of a match: scores, the winner, the bets and the XP. forfeit_by is the curler who left or ran out of time.
create or replace function private.hammer_h2h_close(m uuid, mine integer[], theirs integer[], forfeit uuid) returns jsonb language plpgsql security definer set search_path to '' as $$
declare mt public.hammer_matches; ta integer := 0; tb integer := 0; w uuid; i integer; st jsonb; cur text; xa jsonb; xb jsonb;
begin
  select * into mt from public.hammer_matches where id = m and status = 'live' for update;
  if not found then return null; end if;
  for i in 1..coalesce(array_length(mine, 1), 0) loop ta := ta + coalesce(mine[i], 0); end loop;
  for i in 1..coalesce(array_length(theirs, 1), 0) loop tb := tb + coalesce(theirs[i], 0); end loop;
  if forfeit is not null then w := case when forfeit = mt.a then mt.b else mt.a end;
  elsif ta > tb then w := mt.a; elsif tb > ta then w := mt.b; end if;
  update public.hammer_matches set status = 'done', a_score = ta, b_score = tb, winner = w, forfeit_by = forfeit, finished_at = now(), clock_who = null, updated_at = now() where id = m;
  if w is not null and mt.stake > 0 then
    insert into public.play_ledger (user_id, amount_cents, kind, ref, note) values (w, 2 * mt.stake, 'hammer_h2h_win', m::text,
      case when forfeit is null then 'Hammer challenge won' else 'Hammer challenge won: the other curler left the game' end) on conflict (user_id, kind, ref) do nothing;
  elsif w is null then perform private.hammer_h2h_refund_both(mt, 'Hammer challenge tied: bet returned'); end if;
  -- XP and the win/loss record, as a game against an expert skip; a tie or a game left before the first end counts for nobody
  select s.state into st from private.hammer_match_state s where s.match_id = m;
  if w is not null and coalesce(array_length(mine, 1), 0) >= 1 then
    cur := coalesce(st->>'curler_a', 'canadian_bowler');
    xa := private.hammer_record(mt.a, 2, mt.ends, mine, theirs, cur, false);
    cur := coalesce(st->>'curler_b', 'canadian_bowler');
    xb := private.hammer_record(mt.b, 2, mt.ends, theirs, mine, cur, false);
  end if;
  return jsonb_build_object('winner', w, 'a', ta, 'b', tb, 'stake', mt.stake, 'forfeit', forfeit, 'xp_a', xa, 'xp_b', xb);
end $$;

-- leave a challenge at any stage: before it's answered nothing is charged; before the game starts the bets come back; during the game it's a forfeit
create or replace function public.hammer_h2h_leave(m uuid) returns text language plpgsql security definer set search_path to '' as $$
declare me uuid := (select auth.uid()); mt public.hammer_matches; sc jsonb;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select * into mt from public.hammer_matches where id = m and me in (a, b) for update;
  if not found then raise exception 'That match wasn''t found.' using errcode = '22023'; end if;
  if mt.status = 'pending' then
    update public.hammer_matches set status = case when me = mt.a then 'cancelled' else 'declined' end, finished_at = now(), updated_at = now() where id = m;
    if mt.a_held > 0 then insert into public.play_ledger (user_id, amount_cents, kind, ref, note) values (mt.a, mt.a_held, 'hammer_h2h_refund', m::text, 'Challenge ended with no deal: bet returned'); end if;
    return 'left';
  elsif mt.status = 'open' then
    update public.hammer_matches set status = 'calledoff', finished_at = now(), updated_at = now() where id = m;
    perform private.hammer_h2h_refund_both(mt, 'Match called off before it started: bet returned');
    return 'calledoff';
  elsif mt.status = 'live' then
    select s.state->'scores' into sc from private.hammer_match_state s where s.match_id = m;
    perform private.hammer_h2h_close(m, coalesce((select array_agg(x::int) from jsonb_array_elements_text(sc->0) x), '{}'), coalesce((select array_agg(x::int) from jsonb_array_elements_text(sc->1) x), '{}'), me);
    return 'forfeit';
  end if;
  raise exception 'That match is already over.' using errcode = '22023';
end $$;

-- my curling matches, newest first, with the other curler's name
create or replace function public.hammer_h2h_list() returns jsonb language plpgsql volatile security definer set search_path to '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then return '[]'::jsonb; end if;
  perform private.hammer_h2h_sweep(); -- tidy up old challenges and abandoned games first
  return coalesce((select jsonb_agg(x order by x.sort desc, x.created_at desc) from (
    select m.id, m.ends, m.status, m.stake, m.offer_n, m.src, m.created_at, m.accepted_at, m.started_at, m.finished_at,
      (m.a = me) as mine, case when m.a = me then m.b else m.a end as opp, private.hammer_name(case when m.a = me then m.b else m.a end) as opp_name,
      (m.offer_by is distinct from me) as my_answer,
      case when m.a = me then m.a_score else m.b_score end as my_score, case when m.a = me then m.b_score else m.a_score end as opp_score,
      case when m.winner is null then null else m.winner = me end as won, (m.forfeit_by is not null) as forfeited,
      (m.clock_who = me) as my_turn,
      case m.status when 'live' then 4 when 'open' then 3 when 'pending' then 2 else 1 end as sort
    from public.hammer_matches m
    where me in (m.a, m.b) and (m.status in ('pending','open','live') or m.finished_at > now() - interval '7 days')
    order by sort desc, created_at desc limit 40) x), '[]'::jsonb);
end $$;

-- curlers to challenge: a name search, or (no search) your Headpin challengers, recent opponents and the Hammer leaders
create or replace function public.hammer_h2h_find(q text default '') returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare me uuid := (select auth.uid()); s text := btrim(coalesce(q, ''));
begin
  if me is null then return '[]'::jsonb; end if;
  if length(s) >= 2 then
    return coalesce((select jsonb_agg(jsonb_build_object('id', p.user_id, 'name', p.display_name, 'level', public.hammer_level(coalesce(h.xp, 0)), 'curls', h.user_id is not null, 'why', 'search') order by (h.user_id is null), lower(p.display_name))
      from (select * from public.profiles p where p.user_id <> me and p.display_name ilike replace(replace(s, '%', ''), '_', '') || '%' and not private.blocked(p.user_id, 'challenge') order by lower(p.display_name) limit 20) p
      left join public.hammer_players h on h.user_id = p.user_id), '[]'::jsonb);
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', t.u, 'name', private.hammer_name(t.u), 'level', public.hammer_level(coalesce(h.xp, 0)), 'curls', h.user_id is not null, 'why', t.why) order by t.o, coalesce(h.xp, 0) desc)
    from (select distinct on (u) u, why, o from (
        select case when m.a = me then m.b else m.a end as u, 'rival' as why, 1 as o from public.hammer_matches m where me in (m.a, m.b) and m.created_at > now() - interval '60 days'
        union all select c.friend_id, 'friend', 2 from public.challengers c where c.user_id = me
        union all select h2.user_id, 'leader', 3 from public.hammer_players h2 where h2.user_id <> me order by 3 limit 200) z
      where u <> me and exists (select 1 from public.profiles p where p.user_id = u) and not private.blocked(u, 'challenge') order by u, o) t
    left join public.hammer_players h on h.user_id = t.u
    limit 30), '[]'::jsonb);
end $$;

-- your record against one curler
create or replace function public.hammer_h2h_record(opp uuid) returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('won', count(*) filter (where winner = (select auth.uid())), 'lost', count(*) filter (where winner = opp), 'tied', count(*) filter (where winner is null))
  from public.hammer_matches where status = 'done' and (((select auth.uid()) = a and b = opp) or (a = opp and b = (select auth.uid()))) $$;

-- ---------- for the hammer-h2h function only ----------
create or replace function public.hammer_h2h_ctx(u uuid, m uuid) returns jsonb language plpgsql security definer set search_path to '' as $$
declare mt public.hammer_matches; ga public.hammer_gear; gb public.hammer_gear; st jsonb;
begin
  select * into mt from public.hammer_matches where id = m and u in (a, b);
  if not found then return null; end if;
  select * into ga from public.hammer_gear where user_id = mt.a; if ga.user_id is null then ga.broom := 'broom_1'; ga.slider := 'slider_1'; ga.jacket := 'jacket_1'; ga.cel := 'hcel_none'; end if;
  select * into gb from public.hammer_gear where user_id = mt.b; if gb.user_id is null then gb.broom := 'broom_1'; gb.slider := 'slider_1'; gb.jacket := 'jacket_1'; gb.cel := 'hcel_none'; end if;
  select s.state into st from private.hammer_match_state s where s.match_id = m;
  return jsonb_build_object('match', to_jsonb(mt), 'state', st, 'me', case when u = mt.a then 0 else 1 end,
    'names', jsonb_build_array(private.hammer_name(mt.a), private.hammer_name(mt.b)),
    'powers', jsonb_build_array(public.hammer_powers(ga), public.hammer_powers(gb)),
    'member', private.hammer_is_member(u), 'blocked', private.blocked(u, 'app'),
    'closed', coalesce((private.hammer_setting('closed'))::text::boolean, false) and not exists (select 1 from private.admins x where x.user_id = u));
end $$;

-- a curler is in the waiting room or the game; returns the match as it is now
create or replace function public.hammer_h2h_here(u uuid, m uuid) returns public.hammer_matches language plpgsql security definer set search_path to '' as $$
declare mt public.hammer_matches;
begin
  update public.hammer_matches set a_here = case when u = a then now() else a_here end, b_here = case when u = b then now() else b_here end
    where id = m and u in (a, b) returning * into mt;
  return mt;
end $$;

-- both curlers are here: charge the entries and start the game
create or replace function public.hammer_h2h_begin(m uuid, state jsonb, first_who uuid) returns text language plpgsql security definer set search_path to '' as $$
declare mt public.hammer_matches;
begin
  select * into mt from public.hammer_matches where id = m and status = 'open' for update;
  if not found then return 'gone'; end if;
  if private.h2h_low(mt.a) or private.h2h_low(mt.b) then
    update public.hammer_matches set status = 'calledoff', finished_at = now(), updated_at = now() where id = m;
    perform private.hammer_h2h_refund_both(mt, 'Match called off: not enough tokens for the entry. Bet returned');
    return 'low';
  end if;
  insert into public.play_ledger (user_id, amount_cents, kind, ref, note) values (mt.a, -1000, 'hammer_h2h_entry', m::text, 'Hammer challenge entry'), (mt.b, -1000, 'hammer_h2h_entry', m::text, 'Hammer challenge entry');
  insert into private.hammer_match_state (match_id, state) values (m, state) on conflict (match_id) do update set state = excluded.state, updated_at = now();
  update public.hammer_matches set status = 'live', started_at = now(), clock_who = first_who, clock_at = now(), seq = 0, updated_at = now() where id = m;
  return 'live';
end $$;
create or replace function private.h2h_low(u uuid) returns boolean language sql stable security definer set search_path to '' as $$ select private.balance(u) < 1000 $$;

-- saves a turn: the new game state, what happened (for the other curler's screen) and whose clock is running.
-- expect is the move number the function read; if the game moved on meanwhile nothing is saved.
create or replace function public.hammer_h2h_save(m uuid, expect integer, state jsonb, evs jsonb, next_who uuid, miss_a integer, miss_b integer) returns integer language plpgsql security definer set search_path to '' as $$
declare mt public.hammer_matches; i integer := 0; n integer := coalesce(jsonb_array_length(evs), 0);
begin
  select * into mt from public.hammer_matches where id = m and status = 'live' for update;
  if not found then return -1; end if;
  if mt.seq <> expect then return -2; end if;
  while i < n loop
    insert into private.hammer_match_events (match_id, seq, ev) values (m, mt.seq + i + 1, evs->i);
    i := i + 1;
  end loop;
  update private.hammer_match_state set state = hammer_h2h_save.state, updated_at = now() where match_id = m;
  update public.hammer_matches set seq = mt.seq + n, clock_who = next_who, clock_at = case when next_who is distinct from mt.clock_who or n > 0 then now() else clock_at end,
    misses_a = miss_a, misses_b = miss_b, updated_at = now() where id = m;
  return mt.seq + n;
end $$;

create or replace function public.hammer_h2h_events(m uuid, after integer) returns jsonb language sql stable security definer set search_path to '' as $$
  select coalesce(jsonb_agg(e.ev || jsonb_build_object('seq', e.seq) order by e.seq), '[]'::jsonb) from (select * from private.hammer_match_events where match_id = m and seq > after order by seq limit 60) e $$;

create or replace function public.hammer_h2h_finish(m uuid, mine integer[], theirs integer[], forfeit uuid) returns jsonb language sql security definer set search_path to '' as $$
  select private.hammer_h2h_close(m, mine, theirs, forfeit) $$;

-- every few minutes: old unanswered challenges expire, accepted ones nobody started are called off, and a live game whose
-- curler has been gone for 5 minutes ends as a forfeit (the hammer-h2h function handles shorter waits while someone is watching)
create or replace function private.hammer_h2h_sweep() returns void language plpgsql security definer set search_path to '' as $$
declare r public.hammer_matches; sc jsonb;
begin
  for r in select * from public.hammer_matches where status = 'pending' and created_at < now() - interval '3 days' for update skip locked loop
    update public.hammer_matches set status = 'expired', finished_at = now(), updated_at = now() where id = r.id;
    if r.a_held > 0 then insert into public.play_ledger (user_id, amount_cents, kind, ref, note) values (r.a, r.a_held, 'hammer_h2h_refund', r.id::text, 'Challenge expired: bet returned') on conflict (user_id, kind, ref) do nothing; end if;
  end loop;
  for r in select * from public.hammer_matches where status = 'open' and accepted_at < now() - interval '24 hours' for update skip locked loop
    update public.hammer_matches set status = 'calledoff', finished_at = now(), updated_at = now() where id = r.id;
    perform private.hammer_h2h_refund_both(r, 'Match called off: it wasn''t played within a day. Bet returned');
  end loop;
  for r in select * from public.hammer_matches where status = 'live' and clock_at < now() - interval '5 minutes' for update skip locked loop
    select s.state->'scores' into sc from private.hammer_match_state s where s.match_id = r.id;
    perform private.hammer_h2h_close(r.id, coalesce((select array_agg(x::int) from jsonb_array_elements_text(sc->0) x), '{}'), coalesce((select array_agg(x::int) from jsonb_array_elements_text(sc->1) x), '{}'), r.clock_who);
  end loop;
end $$;

-- phone alerts and Headpin notices for curling challenges
create or replace function private.hammer_matches_push() returns trigger language plpgsql security definer set search_path to '' as $$
declare link text := '/hammer/play?h2h=' || new.id::text; tgt uuid; who uuid; ttl text; msg text;
begin
  if tg_op = 'INSERT' and new.status = 'pending' then
    perform private.push_add(new.b, 'challenge', 'hm:' || new.id::text, '🥌 Curling challenge', private.push_name(new.a) || ' challenged you to a ' || new.ends || '-end curling match in Hammer' || case when new.stake > 0 then ' for a ' || private.cash(new.stake) || ' bet' else '' end || '. Open to say yes or no.', link);
    return null;
  end if;
  if tg_op <> 'UPDATE' then return null; end if;
  if new.status = 'pending' and new.offer_n is distinct from old.offer_n and new.offer_by is not null then
    tgt := case when new.offer_by = new.a then new.b else new.a end;
    perform private.push_add(tgt, 'challenge', 'hm:' || new.id::text || ':offer:' || new.offer_n, 'New curling offer', private.push_name(new.offer_by) || case when new.stake > 0 then ' offered a ' || private.cash(new.stake) || ' bet' else ' offered to play just for fun' end || '. Open Hammer to answer.', link);
  end if;
  if old.status = 'pending' and new.status = 'open' then
    perform private.push_add(new.a, 'challenge', 'hm:' || new.id::text || ':go', '🥌 Game on!', private.push_name(new.b) || ' accepted your curling challenge. Open Hammer to play now.', link);
  end if;
  if old.status = 'pending' and new.status in ('declined','cancelled','expired') then
    tgt := case when new.status = 'cancelled' then new.b else new.a end;
    who := case when new.status = 'cancelled' then new.a else new.b end;
    if new.status = 'declined' then ttl := private.push_name(who) || ' said no to your curling challenge'; msg := private.push_name(who) || ' turned down your Hammer challenge.' || case when old.a_held > 0 then ' Your ' || private.cash(old.a_held) || ' bet came back to you.' else '' end;
    elsif new.status = 'cancelled' then ttl := private.push_name(who) || ' took back their curling challenge'; msg := private.push_name(who) || ' withdrew the Hammer challenge they sent you, so there''s nothing to answer.';
    else ttl := 'Your curling challenge expired'; msg := private.push_name(new.b) || ' didn''t answer within 3 days.' || case when old.a_held > 0 then ' Your bet came back to you.' else '' end; end if;
    insert into private.notices (user_id, title, body) values (tgt, ttl, msg);
    perform private.push_add(tgt, 'challenge', 'hm:' || new.id::text || ':end', ttl, msg, link);
  end if;
  -- someone is waiting on the ice: tell the other curler once
  if new.status = 'open' and ((new.a_here is not null and old.a_here is null) or (new.b_here is not null and old.b_here is null)) then
    who := case when new.a_here is not null and old.a_here is null then new.a else new.b end;
    tgt := case when who = new.a then new.b else new.a end;
    perform private.push_add(tgt, 'turn', 'hm:' || new.id::text || ':wait', '🥌 ' || private.push_name(who) || ' is waiting on the ice', 'Your curling match is ready. Open Hammer to play.', link);
  end if;
  -- your turn, when you aren't looking at the game
  if new.status = 'live' and new.clock_who is not null and new.clock_who is distinct from old.clock_who then
    if (new.clock_who = new.a and (new.a_here is null or new.a_here < now() - interval '20 seconds')) or (new.clock_who = new.b and (new.b_here is null or new.b_here < now() - interval '20 seconds')) then
      perform private.push_add(new.clock_who, 'turn', 'hm:' || new.id::text || ':' || new.seq, 'Your throw', 'It''s your throw against ' || private.push_name(case when new.clock_who = new.a then new.b else new.a end) || '. Throw before your time runs out.', link);
    end if;
  end if;
  return null;
end $$;
create trigger hammer_matches_push after insert or update on public.hammer_matches for each row execute function private.hammer_matches_push();

-- who may call what
revoke all on function public.hammer_h2h_challenge(uuid, integer, integer, text), public.hammer_h2h_counter(uuid, integer), public.hammer_h2h_respond(uuid, boolean),
  public.hammer_h2h_leave(uuid), public.hammer_h2h_list(), public.hammer_h2h_find(text), public.hammer_h2h_record(uuid) from public, anon;
grant execute on function public.hammer_h2h_challenge(uuid, integer, integer, text), public.hammer_h2h_counter(uuid, integer), public.hammer_h2h_respond(uuid, boolean),
  public.hammer_h2h_leave(uuid), public.hammer_h2h_list(), public.hammer_h2h_find(text), public.hammer_h2h_record(uuid) to authenticated;
revoke all on function public.hammer_h2h_ctx(uuid, uuid), public.hammer_h2h_here(uuid, uuid), public.hammer_h2h_begin(uuid, jsonb, uuid), public.hammer_h2h_save(uuid, integer, jsonb, jsonb, uuid, integer, integer),
  public.hammer_h2h_events(uuid, integer), public.hammer_h2h_finish(uuid, integer[], integer[], uuid) from public, anon, authenticated;
grant execute on function public.hammer_h2h_ctx(uuid, uuid), public.hammer_h2h_here(uuid, uuid), public.hammer_h2h_begin(uuid, jsonb, uuid), public.hammer_h2h_save(uuid, integer, jsonb, jsonb, uuid, integer, integer),
  public.hammer_h2h_events(uuid, integer), public.hammer_h2h_finish(uuid, integer[], integer[], uuid) to service_role;
revoke all on function private.hammer_name(uuid), private.hammer_h2h_busy(uuid), private.hammer_h2h_refund_both(public.hammer_matches, text), private.hammer_h2h_close(uuid, integer[], integer[], uuid),
  private.hammer_h2h_sweep(), private.h2h_low(uuid), private.hammer_matches_push() from public, anon, authenticated;
