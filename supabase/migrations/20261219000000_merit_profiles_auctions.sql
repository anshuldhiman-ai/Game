create table if not exists public.player_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'Player',
  merit_coins bigint not null default 0 check (merit_coins >= 0),
  daily_earned integer not null default 0 check (daily_earned between 0 and 300),
  daily_date date not null default current_date,
  clean_driving_score numeric not null default 0,
  teamwork_score numeric not null default 0,
  sportsmanship_score numeric not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.merit_ledger (
  id bigint generated always as identity primary key,
  player_id uuid not null references public.player_profiles (id) on delete cascade,
  amount bigint not null,
  reason text not null check (reason in ('match_payout', 'auction_bid_escrow', 'auction_refund')),
  reference_id text not null,
  created_at timestamptz not null default now()
);

create unique index if not exists merit_ledger_match_once
  on public.merit_ledger (player_id, reference_id)
  where reason = 'match_payout';

create table if not exists public.merit_auctions (
  id uuid primary key default gen_random_uuid(),
  item_type text not null check (item_type in ('outfit', 'weapon_attribute')),
  item_key text not null,
  title text not null,
  item_data jsonb not null default '{}'::jsonb,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  minimum_bid integer not null default 25 check (minimum_bid > 0),
  bid_increment integer not null default 5 check (bid_increment > 0),
  highest_bid integer not null default 0 check (highest_bid >= 0),
  highest_bidder uuid references public.player_profiles (id),
  status text not null default 'scheduled' check (status in ('scheduled', 'live', 'closed')),
  winner_id uuid references public.player_profiles (id),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table if not exists public.player_inventory (
  id bigint generated always as identity primary key,
  player_id uuid not null references public.player_profiles (id) on delete cascade,
  auction_id uuid not null unique references public.merit_auctions (id) on delete cascade,
  item_type text not null check (item_type in ('outfit', 'weapon_attribute')),
  item_key text not null,
  item_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.custom_weapon_blueprints (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references public.player_profiles (id) on delete cascade,
  creator_name text not null,
  blueprint jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  review_note text not null default '',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'merit_auctions'
     ) then
    alter publication supabase_realtime add table public.merit_auctions;
  end if;
end;
$$;

alter table public.player_profiles enable row level security;
alter table public.merit_ledger enable row level security;
alter table public.merit_auctions enable row level security;
alter table public.player_inventory enable row level security;
alter table public.custom_weapon_blueprints enable row level security;

drop policy if exists "players read own profile" on public.player_profiles;
create policy "players read own profile"
  on public.player_profiles for select to authenticated
  using (id = auth.uid());

drop policy if exists "players read own merit ledger" on public.merit_ledger;
create policy "players read own merit ledger"
  on public.merit_ledger for select to authenticated
  using (player_id = auth.uid());

drop policy if exists "read scheduled and live auctions" on public.merit_auctions;
create policy "read scheduled and live auctions"
  on public.merit_auctions for select to authenticated
  using (status in ('scheduled', 'live'));

drop policy if exists "players read own auction inventory" on public.player_inventory;
create policy "players read own auction inventory"
  on public.player_inventory for select to authenticated
  using (player_id = auth.uid());

drop policy if exists "read approved or own weapon blueprints" on public.custom_weapon_blueprints;
create policy "read approved or own weapon blueprints"
  on public.custom_weapon_blueprints for select to authenticated
  using (
    status = 'approved'
    or creator_id = auth.uid()
    or coalesce(auth.jwt()->'app_metadata'->>'role', '') = 'admin'
  );

create or replace function public.ensure_player_profile(p_display_name text default 'Player')
returns public.player_profiles
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  profile public.player_profiles;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  insert into public.player_profiles (id, display_name)
  values (auth.uid(), left(coalesce(nullif(trim(p_display_name), ''), 'Player'), 24))
  on conflict (id) do update
    set display_name = excluded.display_name,
        updated_at = now()
  returning * into profile;

  return profile;
end;
$$;

create or replace function public.payout_match_merit(
  p_match_id uuid,
  p_display_name text,
  p_clean_driving_score numeric,
  p_teamwork_score numeric,
  p_sportsmanship_score numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  profile public.player_profiles;
  clean_score numeric;
  teamwork numeric;
  sportsmanship numeric;
  requested integer;
  payout integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if p_match_id is null then
    raise exception 'Match id is required';
  end if;

  clean_score := greatest(0, least(1000, coalesce(p_clean_driving_score, 0)));
  teamwork := greatest(0, least(100, coalesce(p_teamwork_score, 0)));
  sportsmanship := greatest(0, least(100, coalesce(p_sportsmanship_score, 0)));

  insert into public.player_profiles (id, display_name)
  values (auth.uid(), left(coalesce(nullif(trim(p_display_name), ''), 'Player'), 24))
  on conflict (id) do nothing;
  select * into profile from public.player_profiles where id = auth.uid() for update;

  if profile.daily_date <> current_date then
    update public.player_profiles
      set daily_date = current_date, daily_earned = 0
      where id = auth.uid()
      returning * into profile;
  end if;

  if exists (
    select 1 from public.merit_ledger
    where player_id = auth.uid() and reason = 'match_payout' and reference_id = p_match_id::text
  ) then
    return jsonb_build_object(
      'earned', 0,
      'balance', profile.merit_coins,
      'dailyEarned', profile.daily_earned,
      'dailyCap', 300,
      'metrics', jsonb_build_object(
        'cleanDrivingScore', clean_score,
        'teamworkScore', teamwork,
        'sportsmanshipScore', sportsmanship
      )
    );
  end if;

  requested := floor(clean_score / 100) + floor(teamwork * 5) + floor(sportsmanship * 5);
  payout := greatest(0, least(requested, 300 - profile.daily_earned));

  update public.player_profiles
    set display_name = left(coalesce(nullif(trim(p_display_name), ''), display_name), 24),
        merit_coins = merit_coins + payout,
        daily_earned = daily_earned + payout,
        clean_driving_score = clean_driving_score + clean_score,
        teamwork_score = teamwork_score + teamwork,
        sportsmanship_score = sportsmanship_score + sportsmanship,
        updated_at = now()
    where id = auth.uid()
    returning * into profile;

  insert into public.merit_ledger (player_id, amount, reason, reference_id)
  values (auth.uid(), payout, 'match_payout', p_match_id::text);

  return jsonb_build_object(
    'earned', payout,
    'balance', profile.merit_coins,
    'dailyEarned', profile.daily_earned,
    'dailyCap', 300,
    'metrics', jsonb_build_object(
      'cleanDrivingScore', clean_score,
      'teamworkScore', teamwork,
      'sportsmanshipScore', sportsmanship
    )
  );
end;
$$;

create or replace function public.place_merit_bid(p_auction_id uuid, p_bid integer)
returns public.merit_auctions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  auction public.merit_auctions;
  bidder public.player_profiles;
  required_bid integer;
  debit integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if p_bid is null or p_bid <= 0 then
    raise exception 'Bid must be positive';
  end if;

  insert into public.player_profiles (id)
  values (auth.uid())
  on conflict (id) do nothing;
  select * into auction from public.merit_auctions where id = p_auction_id for update;
  if not found then raise exception 'Auction not found'; end if;
  if auction.status = 'closed' or now() >= auction.ends_at then
    raise exception 'Auction has ended';
  end if;
  if now() < auction.starts_at then
    raise exception 'Auction has not started';
  end if;
  required_bid := greatest(auction.minimum_bid, auction.highest_bid + auction.bid_increment);
  if p_bid < required_bid then
    raise exception 'Bid must be at least % Merit Coins', required_bid;
  end if;

  select * into bidder from public.player_profiles where id = auth.uid() for update;
  debit := p_bid;
  if auction.highest_bidder = auth.uid() then
    if bidder.merit_coins + auction.highest_bid < p_bid then
      raise exception 'Insufficient available Merit Coins';
    end if;
    debit := p_bid - auction.highest_bid;
  elsif bidder.merit_coins < p_bid then
    raise exception 'Insufficient Merit Coins';
  end if;

  update public.player_profiles set merit_coins = merit_coins - debit, updated_at = now()
    where id = auth.uid();
  insert into public.merit_ledger (player_id, amount, reason, reference_id)
    values (auth.uid(), -debit, 'auction_bid_escrow', p_auction_id::text);

  if auction.highest_bidder is not null and auction.highest_bidder <> auth.uid() then
    update public.player_profiles
      set merit_coins = merit_coins + auction.highest_bid, updated_at = now()
      where id = auction.highest_bidder;
    insert into public.merit_ledger (player_id, amount, reason, reference_id)
      values (auction.highest_bidder, auction.highest_bid, 'auction_refund', p_auction_id::text);
  end if;

  update public.merit_auctions
    set highest_bid = p_bid,
        highest_bidder = auth.uid(),
        status = 'live',
        ends_at = case
          when ends_at - now() <= interval '10 seconds' then ends_at + interval '15 seconds'
          else ends_at
        end
    where id = p_auction_id
    returning * into auction;
  return auction;
end;
$$;

create or replace function public.settle_expired_merit_auctions()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  settled integer;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  with expired as (
    update public.merit_auctions
    set status = 'closed', winner_id = highest_bidder
    where status in ('scheduled', 'live') and ends_at <= now()
    returning id, winner_id, item_type, item_key, item_data
  ), inventory as (
    insert into public.player_inventory (player_id, auction_id, item_type, item_key, item_data)
      select winner_id, id, item_type, item_key, item_data
      from expired
      where winner_id is not null
      on conflict (auction_id) do nothing
      returning id
  )
  select count(*) into settled from expired;
  return settled;
end;
$$;

create or replace function public.submit_custom_weapon(p_blueprint jsonb)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  profile public.player_profiles;
  stats jsonb;
  budget integer;
  damage_points integer;
  accuracy_points integer;
  fire_rate_points integer;
  control_points integer;
  weapon_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_blueprint is null or jsonb_typeof(p_blueprint) <> 'object' then
    raise exception 'A valid weapon blueprint is required';
  end if;
  insert into public.player_profiles (id, display_name)
    values (auth.uid(), left(coalesce(nullif(trim(p_blueprint->>'creatorName'), ''), 'Player'), 24))
    on conflict (id) do nothing;
  select * into profile from public.player_profiles where id = auth.uid();
  if not found then raise exception 'Player profile is required'; end if;
  stats := p_blueprint->'stats';
  if stats is null or jsonb_typeof(stats) <> 'object' then raise exception 'Weapon stats are required'; end if;
  if stats->>'damage' is null or stats->>'accuracy' is null
     or stats->>'fireRate' is null or stats->>'control' is null then
    raise exception 'Weapon stats require damage, accuracy, fireRate, and control';
  end if;
  begin
    damage_points := (stats->>'damage')::integer;
    accuracy_points := (stats->>'accuracy')::integer;
    fire_rate_points := (stats->>'fireRate')::integer;
    control_points := (stats->>'control')::integer;
  exception when others then
    raise exception 'Weapon stats must contain integer damage, accuracy, fireRate, and control';
  end;
  if damage_points < 0 or accuracy_points < 0
     or fire_rate_points < 0 or control_points < 0 then
    raise exception 'Weapon stats cannot be negative';
  end if;
  budget := damage_points + accuracy_points + fire_rate_points + control_points;
  if budget > 100 then raise exception 'Weapon stat budget exceeds 100'; end if;
  insert into public.custom_weapon_blueprints (creator_id, creator_name, blueprint)
    values (auth.uid(), profile.display_name, p_blueprint || jsonb_build_object('creatorName', profile.display_name, 'status', 'pending'))
    returning id into weapon_id;
  return weapon_id;
end;
$$;

create or replace function public.review_custom_weapon(p_blueprint_id uuid, p_status text, p_note text default '')
returns public.custom_weapon_blueprints
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  reviewed public.custom_weapon_blueprints;
begin
  if coalesce(auth.jwt()->'app_metadata'->>'role', '') <> 'admin' then
    raise exception 'Admin role required';
  end if;
  if p_status not in ('approved', 'rejected') then
    raise exception 'Review status must be approved or rejected';
  end if;
  update public.custom_weapon_blueprints
    set status = p_status, review_note = left(coalesce(p_note, ''), 240), reviewed_at = now()
    where id = p_blueprint_id
    returning * into reviewed;
  if not found then raise exception 'Blueprint not found'; end if;
  return reviewed;
end;
$$;

revoke all on function public.ensure_player_profile(text) from public, anon;
revoke all on function public.payout_match_merit(uuid, text, numeric, numeric, numeric) from public, anon;
revoke all on function public.place_merit_bid(uuid, integer) from public, anon;
revoke all on function public.settle_expired_merit_auctions() from public, anon;
revoke all on function public.submit_custom_weapon(jsonb) from public, anon;
revoke all on function public.review_custom_weapon(uuid, text, text) from public, anon;
grant execute on function public.ensure_player_profile(text) to authenticated;
grant execute on function public.payout_match_merit(uuid, text, numeric, numeric, numeric) to authenticated;
grant execute on function public.place_merit_bid(uuid, integer) to authenticated;
grant execute on function public.settle_expired_merit_auctions() to authenticated;
grant execute on function public.submit_custom_weapon(jsonb) to authenticated;
grant execute on function public.review_custom_weapon(uuid, text, text) to authenticated;
grant select on public.player_profiles, public.merit_ledger, public.merit_auctions,
  public.player_inventory, public.custom_weapon_blueprints to authenticated;

insert into public.merit_auctions
  (item_type, item_key, title, item_data, starts_at, ends_at, minimum_bid, bid_increment)
select 'outfit', 'saffron_sentinel', 'Saffron Sentinel Outfit',
       '{"rarity":"rare","palette":["#d97706","#fff7ed"]}'::jsonb, now() + interval '1 day', now() + interval '2 days', 50, 10
where not exists (select 1 from public.merit_auctions where item_key = 'saffron_sentinel');
insert into public.merit_auctions
  (item_type, item_key, title, item_data, starts_at, ends_at, minimum_bid, bid_increment)
select 'outfit', 'monsoon_guardian', 'Monsoon Guardian Outfit',
       '{"rarity":"rare","palette":["#0f766e","#cbd5e1"]}'::jsonb, now() + interval '2 days', now() + interval '3 days', 50, 10
where not exists (select 1 from public.merit_auctions where item_key = 'monsoon_guardian');
insert into public.merit_auctions
  (item_type, item_key, title, item_data, starts_at, ends_at, minimum_bid, bid_increment)
select 'weapon_attribute', 'balanced_m416_finish', 'Balanced M416 Finish',
       '{"weaponId":"m416","attributes":{"damage":2,"accuracy":3,"control":2},"budget":7}'::jsonb,
       now() + interval '3 days', now() + interval '4 days', 75, 15
where not exists (select 1 from public.merit_auctions where item_key = 'balanced_m416_finish');
