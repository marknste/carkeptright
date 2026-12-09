-- Car History Book: database setup
-- Every table has Row Level Security (RLS): each person can only ever see their own rows.
-- Plan limits (free vs paid) are enforced here in the database, so they cannot be bypassed from the browser.

create extension if not exists pgcrypto;

-- ---------- Profiles (one per account) ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  plan text not null default 'free' check (plan in ('free','plus','business')),
  plan_status text,
  plan_interval text,
  current_period_end timestamptz,
  stripe_customer_id text unique,
  stripe_subscription_id text,
  reminder_email boolean not null default true,
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email) values (new.id, new.email) on conflict do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Vehicles ----------
create table if not exists public.vehicles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nickname text,
  year int check (year between 1950 and 2100),
  make text not null,
  model text not null,
  trim text,
  vin text,
  fuel_type text not null default 'gas' check (fuel_type in ('gas','diesel','hybrid','electric')),
  purchase_date date,
  purchase_mileage int check (purchase_mileage >= 0),
  current_mileage int check (current_mileage >= 0),
  mileage_updated_at timestamptz default now(),
  created_at timestamptz not null default now()
);
create index if not exists vehicles_user on public.vehicles(user_id);

-- ---------- Maintenance schedule items ----------
create table if not exists public.schedule_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  name text not null,
  interval_miles int check (interval_miles > 0),
  interval_months int check (interval_months > 0),
  last_done_date date,
  last_done_mileage int,
  notes text,
  sort int default 0,
  created_at timestamptz not null default now()
);
create index if not exists schedule_vehicle on public.schedule_items(vehicle_id);

-- ---------- Service log ----------
create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  date date not null,
  mileage int,
  title text not null,
  schedule_item_ids uuid[] default '{}',
  shop text,
  cost numeric(10,2),
  notes text,
  receipt_paths text[] not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists services_vehicle on public.services(vehicle_id);

-- ---------- Purchases (tires, batteries, parts) with warranty ----------
create table if not exists public.purchases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  category text not null default 'tires',
  description text not null,
  brand text,
  date date not null,
  mileage int,
  cost numeric(10,2),
  vendor text,
  warranty_expires date,
  warranty_miles int,
  warranty_notes text,
  receipt_paths text[] not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists purchases_vehicle on public.purchases(vehicle_id);

-- ---------- Shareable report links ----------
create table if not exists public.share_links (
  token text primary key default encode(gen_random_bytes(18), 'hex'),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);

-- ---------- Reminder history (stops repeat emails) ----------
create table if not exists public.reminder_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  item_key text not null,
  sent_at timestamptz not null default now()
);
create index if not exists reminder_log_key on public.reminder_log(user_id, item_key);

-- ---------- Row Level Security ----------
alter table public.profiles enable row level security;
alter table public.vehicles enable row level security;
alter table public.schedule_items enable row level security;
alter table public.services enable row level security;
alter table public.purchases enable row level security;
alter table public.share_links enable row level security;
alter table public.reminder_log enable row level security;

drop policy if exists "own profile read" on public.profiles;
create policy "own profile read" on public.profiles for select using (id = auth.uid());
drop policy if exists "own profile update" on public.profiles;
create policy "own profile update" on public.profiles for update using (id = auth.uid());
-- People may only change their reminder setting; plan fields are changed only by the Stripe webhook.
revoke update on public.profiles from authenticated, anon;
grant update (reminder_email) on public.profiles to authenticated;

do $$
declare t text;
begin
  foreach t in array array['vehicles','schedule_items','services','purchases','share_links'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('create policy "own rows" on public.%I for all using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
end $$;
-- reminder_log: no policies, so only the server can use it.

-- Child rows must point at a vehicle the same person owns.
create or replace function public.check_vehicle_owner() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from vehicles where id = new.vehicle_id and user_id = new.user_id) then
    raise exception 'Vehicle not found';
  end if;
  return new;
end $$;

-- ---------- Plan limits ----------
create or replace function public.plan_of(uid uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select case when plan_status in ('active','trialing','past_due') or plan = 'free' then plan else 'free' end
                   from profiles where id = uid), 'free')
$$;

create or replace function public.vehicle_limit(p text) returns int language sql immutable as $$
  select case p when 'business' then 25 when 'plus' then 5 else 1 end
$$;

create or replace function public.enforce_limits() returns trigger
language plpgsql security definer set search_path = public as $$
declare p text := plan_of(new.user_id);
declare n int;
declare photos int;
begin
  if tg_table_name = 'vehicles' then
    select count(*) into n from vehicles where user_id = new.user_id;
    if n >= vehicle_limit(p) then
      raise exception 'PLAN_LIMIT: Your % plan allows % vehicle(s). Upgrade to add more.', p, vehicle_limit(p);
    end if;
  elsif tg_table_name = 'purchases' and tg_op = 'INSERT' and p = 'free' then
    select count(*) into n from purchases where user_id = new.user_id;
    if n >= 3 then
      raise exception 'PLAN_LIMIT: The free plan includes 3 purchase records. Upgrade for unlimited.';
    end if;
  elsif tg_table_name = 'share_links' and p = 'free' then
    raise exception 'PLAN_LIMIT: Shareable buyer links are a Plus feature.';
  end if;
  if tg_table_name in ('services','purchases') and p = 'free' then
    select coalesce(sum(cardinality(receipt_paths)),0) into photos from (
      select receipt_paths from services where user_id = new.user_id and id <> new.id
      union all select receipt_paths from purchases where user_id = new.user_id and id <> new.id) x;
    if photos + cardinality(new.receipt_paths) > 10 then
      raise exception 'PLAN_LIMIT: The free plan includes 10 receipt photos. Upgrade for unlimited.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists limits_vehicles on public.vehicles;
create trigger limits_vehicles before insert on public.vehicles for each row execute function public.enforce_limits();
drop trigger if exists limits_purchases on public.purchases;
create trigger limits_purchases before insert or update on public.purchases for each row execute function public.enforce_limits();
drop trigger if exists limits_services on public.services;
create trigger limits_services before insert or update on public.services for each row execute function public.enforce_limits();
drop trigger if exists limits_share on public.share_links;
create trigger limits_share before insert on public.share_links for each row execute function public.enforce_limits();

do $$
declare t text;
begin
  foreach t in array array['schedule_items','services','purchases','share_links'] loop
    execute format('drop trigger if exists owner_check on public.%I', t);
    execute format('create trigger owner_check before insert or update on public.%I for each row execute function public.check_vehicle_owner()', t);
  end loop;
end $$;

-- ---------- Receipt photo storage (private) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 5242880, array['image/jpeg','image/png','image/webp','image/heic','application/pdf'])
on conflict (id) do nothing;

drop policy if exists "receipts own read" on storage.objects;
create policy "receipts own read" on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "receipts own write" on storage.objects;
create policy "receipts own write" on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "receipts own delete" on storage.objects;
create policy "receipts own delete" on storage.objects for delete to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);
