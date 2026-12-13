-- CarKeptRight redesign: own targets, fill ups, tires, warranty, family access, AI scans, sheet import.
-- Safe to run more than once. Applied with: python3 scripts/setup.py db
--
-- Family access in one paragraph:
-- A car belongs to its owner (vehicles.user_id). The owner can give another person, by email, one of three
-- levels on that car: view, add or manage (no row means None). Every row logged on a car keeps
-- user_id = the car's owner, so plan limits and the owner's delete account keep working, and created_by
-- records who actually logged it. car_access(vehicle) answers "what may the signed in person do with this car"
-- and every security rule below uses it.

-- ---------- New columns ----------
alter table public.schedule_items
  add column if not exists custom_miles int check (custom_miles > 0),
  add column if not exists custom_months int check (custom_months > 0);

alter table public.vehicles
  add column if not exists psi_front numeric(4,1) check (psi_front between 10 and 99),
  add column if not exists psi_rear numeric(4,1) check (psi_rear between 10 and 99),
  add column if not exists tire_installed_miles int check (tire_installed_miles >= 0),
  add column if not exists tire_rated_miles int check (tire_rated_miles > 0),
  add column if not exists warranty_end date,
  add column if not exists warranty_miles int check (warranty_miles > 0);

alter table public.services
  add column if not exists created_by uuid default auth.uid() references auth.users(id) on delete set null,
  add column if not exists undo jsonb,
  add column if not exists import_key text;
alter table public.purchases
  add column if not exists created_by uuid default auth.uid() references auth.users(id) on delete set null;

-- ---------- Fill ups ----------
create table if not exists public.fuel_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  date date not null,
  odometer int not null check (odometer >= 0),
  gallons numeric(7,3) not null check (gallons > 0),
  price_per_gallon numeric(6,3) check (price_per_gallon >= 0),
  total_cost numeric(10,2) check (total_cost >= 0),
  notes text,
  undo jsonb,
  import_key text,
  created_at timestamptz not null default now()
);
create index if not exists fuel_vehicle on public.fuel_logs(vehicle_id);
create unique index if not exists services_import on public.services(vehicle_id, import_key);
create unique index if not exists fuel_import on public.fuel_logs(vehicle_id, import_key);

-- ---------- Family access ----------
create table if not exists public.vehicle_access (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  email text not null check (email = lower(email) and email like '%@%'),
  level text not null check (level in ('view','add','manage')),
  created_at timestamptz not null default now(),
  unique (vehicle_id, email)
);

-- ---------- AI scan usage (server only) ----------
create table if not exists public.ai_scans (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  vehicle_id uuid references public.vehicles(id) on delete set null,
  kind text not null,
  created_at timestamptz not null default now()
);
create index if not exists ai_scans_owner on public.ai_scans(owner_id, created_at);

-- ---------- Who may do what ----------
-- The signed in person's email, only once they have confirmed it.
create or replace function public.my_email() returns text
language sql stable security definer set search_path = public as $$
  select lower(email) from auth.users where id = auth.uid() and email_confirmed_at is not null
$$;

-- 'owner', 'manage', 'add', 'view', or null (no access).
create or replace function public.car_access(vid uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when auth.uid() is null then null
    when exists (select 1 from vehicles where id = vid and user_id = auth.uid()) then 'owner'
    else (select a.level from vehicle_access a where a.vehicle_id = vid and a.email = my_email()
          order by case a.level when 'manage' then 1 when 'add' then 2 else 3 end limit 1)
  end
$$;

-- Every car the signed in person can open, with their level and the plan that applies (the owner's).
create or replace function public.my_cars() returns table (vehicle_id uuid, level text, plan text)
language sql stable security definer set search_path = public as $$
  select v.id, car_access(v.id), plan_of(v.user_id)
  from vehicles v where car_access(v.id) is not null
$$;

-- ---------- Row owner and side effects ----------
-- Rows on a car always belong to the car's owner; created_by says who logged them.
create or replace function public.set_row_owner() returns trigger
language plpgsql security definer set search_path = public as $$
declare o uuid;
begin
  if tg_op = 'UPDATE' then
    new.vehicle_id := old.vehicle_id; new.user_id := old.user_id;
    if tg_table_name in ('services','purchases','fuel_logs') then
      if new.created_by is not null then
        new.created_by := old.created_by;  -- may be cleared (account deleted), never handed to someone else
      end if;
    end if;
    return new;
  end if;
  select user_id into o from vehicles where id = new.vehicle_id;
  if o is null then raise exception 'Vehicle not found'; end if;
  new.user_id := o;
  if tg_table_name in ('services','purchases','fuel_logs') then new.created_by := coalesce(auth.uid(), new.created_by); end if;
  return new;
end $$;

-- Nobody can hand a car to someone else by editing it.
create or replace function public.keep_vehicle_owner() returns trigger
language plpgsql as $$
begin
  new.user_id := old.user_id;
  return new;
end $$;

-- Logging a service or a fill up moves the odometer forward and marks ticked items as done.
-- What it changed is kept in "undo" so deleting the entry (or tapping Undo) puts things back.
create or replace function public.apply_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare prev jsonb := '[]'; odo int; m int;
begin
  if tg_table_name = 'services' then m := new.mileage; else m := new.odometer; end if;
  if tg_table_name = 'services' then
   if cardinality(coalesce(new.schedule_item_ids, '{}')) > 0 then
    if tg_op = 'INSERT' then
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'd', last_done_date, 'm', last_done_mileage)), '[]')
        into prev from schedule_items where id = any(new.schedule_item_ids) and vehicle_id = new.vehicle_id;
    end if;
    update schedule_items set last_done_date = new.date, last_done_mileage = coalesce(new.mileage, last_done_mileage)
      where id = any(new.schedule_item_ids) and vehicle_id = new.vehicle_id
        and (last_done_date is null or last_done_date <= new.date);
   end if;
  end if;
  select current_mileage into odo from vehicles where id = new.vehicle_id;
  if m is not null and (odo is null or m > odo) then
    update vehicles set current_mileage = m, mileage_updated_at = now() where id = new.vehicle_id;
  end if;
  if tg_op = 'INSERT' then new.undo := jsonb_build_object('items', prev, 'odo', odo); end if;
  return new;
end $$;

create or replace function public.revert_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare it jsonb; best_d date; best_m int; m int; odo int; other int;
begin
  -- Whole car being deleted: nothing to put back.
  if not exists (select 1 from vehicles where id = old.vehicle_id) then return old; end if;
  if tg_table_name = 'services' then m := old.mileage; else m := old.odometer; end if;
  if tg_table_name = 'services' then
    for it in select * from jsonb_array_elements(coalesce(old.undo->'items', '[]')) loop
      -- Only items this entry last set. Fall back to the newest other service that did this item,
      -- or to what the item said before this entry.
      if exists (select 1 from schedule_items where id = (it->>'id')::uuid and last_done_date = old.date) then
        best_d := null; best_m := null;
        select s.date, s.mileage into best_d, best_m from services s
          where s.vehicle_id = old.vehicle_id and s.id <> old.id and (it->>'id')::uuid = any(s.schedule_item_ids)
          order by s.date desc, s.mileage desc nulls last limit 1;
        if best_d is null or (it->>'d' is not null and (it->>'d')::date > best_d) then
          best_d := (it->>'d')::date; best_m := (it->>'m')::int;
        end if;
        update schedule_items set last_done_date = best_d, last_done_mileage = best_m where id = (it->>'id')::uuid;
      end if;
    end loop;
  end if;
  select current_mileage into odo from vehicles where id = old.vehicle_id;
  if m is not null and odo = m then
    select greatest(
      (old.undo->>'odo')::int,
      (select max(mileage) from services where vehicle_id = old.vehicle_id and id <> old.id),
      (select max(odometer) from fuel_logs where vehicle_id = old.vehicle_id and id <> old.id)) into other;
    if other is not null and other < odo then
      update vehicles set current_mileage = other, mileage_updated_at = now() where id = old.vehicle_id;
    end if;
  end if;
  return old;
end $$;

-- Family access rows: lower case email, owner filled in, Premium only, never yourself.
create or replace function public.check_access_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare o uuid;
begin
  select user_id into o from vehicles where id = new.vehicle_id;
  if o is null then raise exception 'Vehicle not found'; end if;
  new.owner_id := o;
  new.email := lower(trim(new.email));
  if new.email = (select lower(email) from auth.users where id = o) then
    raise exception 'That is your own email.';
  end if;
  if plan_of(o) = 'free' then
    raise exception 'PLAN_LIMIT: Family sharing is part of Premium.';
  end if;
  return new;
end $$;

-- ---------- Triggers ----------
-- Postgres runs triggers in name order: a_ runs before limits_ so plan limits see the right owner.
do $$
declare t text;
begin
  foreach t in array array['schedule_items','services','purchases','fuel_logs'] loop
    execute format('drop trigger if exists owner_check on public.%I', t);
    execute format('drop trigger if exists a_row_owner on public.%I', t);
    execute format('create trigger a_row_owner before insert or update on public.%I for each row execute function public.set_row_owner()', t);
  end loop;
  foreach t in array array['services','fuel_logs'] loop
    execute format('drop trigger if exists b_apply_log on public.%I', t);
    execute format('create trigger b_apply_log before insert on public.%I for each row execute function public.apply_log()', t);
    execute format('drop trigger if exists b_revert_log on public.%I', t);
    execute format('create trigger b_revert_log before delete on public.%I for each row execute function public.revert_log()', t);
  end loop;
end $$;
drop trigger if exists b_apply_edit on public.services;
create trigger b_apply_edit before update of date, mileage, schedule_item_ids on public.services
  for each row execute function public.apply_log();
drop trigger if exists b_apply_edit on public.fuel_logs;
create trigger b_apply_edit before update of odometer on public.fuel_logs
  for each row execute function public.apply_log();
drop trigger if exists keep_owner on public.vehicles;
create trigger keep_owner before update on public.vehicles for each row execute function public.keep_vehicle_owner();
drop trigger if exists a_access_row on public.vehicle_access;
create trigger a_access_row before insert or update on public.vehicle_access for each row execute function public.check_access_row();

-- ---------- Security rules ----------
alter table public.fuel_logs enable row level security;
alter table public.vehicle_access enable row level security;
alter table public.ai_scans enable row level security;  -- no rules: server only

do $$
declare t text;
begin
  foreach t in array array['vehicles','schedule_items','services','purchases','fuel_logs'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('drop policy if exists "car read" on public.%I', t);
    execute format('drop policy if exists "car insert" on public.%I', t);
    execute format('drop policy if exists "car update" on public.%I', t);
    execute format('drop policy if exists "car delete" on public.%I', t);
  end loop;
end $$;

-- Cars: anyone with access can see; owner or Manage can edit; only the owner adds (as themselves) or deletes.
create policy "car read" on public.vehicles for select using (user_id = auth.uid() or car_access(id) is not null);
create policy "car insert" on public.vehicles for insert with check (user_id = auth.uid());
create policy "car update" on public.vehicles for update using (car_access(id) in ('owner','manage')) with check (car_access(id) in ('owner','manage'));
create policy "car delete" on public.vehicles for delete using (user_id = auth.uid());

-- Schedule items (targets): see with any access; change with owner or Manage.
create policy "car read" on public.schedule_items for select using (car_access(vehicle_id) is not null);
create policy "car insert" on public.schedule_items for insert with check (car_access(vehicle_id) in ('owner','manage'));
create policy "car update" on public.schedule_items for update using (car_access(vehicle_id) in ('owner','manage')) with check (car_access(vehicle_id) in ('owner','manage'));
create policy "car delete" on public.schedule_items for delete using (car_access(vehicle_id) in ('owner','manage'));

-- Logged entries: see with any access; Add and up can log; Add can change or delete only their own entries.
do $$
declare t text;
begin
  foreach t in array array['services','purchases','fuel_logs'] loop
    execute format('create policy "car read" on public.%I for select using (car_access(vehicle_id) is not null)', t);
    execute format('create policy "car insert" on public.%I for insert with check (car_access(vehicle_id) in (''owner'',''manage'',''add''))', t);
    execute format('create policy "car update" on public.%I for update using (car_access(vehicle_id) in (''owner'',''manage'') or (car_access(vehicle_id) = ''add'' and created_by = auth.uid())) with check (car_access(vehicle_id) in (''owner'',''manage'',''add''))', t);
    execute format('create policy "car delete" on public.%I for delete using (car_access(vehicle_id) in (''owner'',''manage'') or (car_access(vehicle_id) = ''add'' and created_by = auth.uid()))', t);
  end loop;
end $$;

-- Access list: the car's owner manages it; a family member can see their own rows.
drop policy if exists "owner manages" on public.vehicle_access;
create policy "owner manages" on public.vehicle_access for all
  using (exists (select 1 from vehicles v where v.id = vehicle_id and v.user_id = auth.uid()))
  with check (exists (select 1 from vehicles v where v.id = vehicle_id and v.user_id = auth.uid()));
drop policy if exists "see my access" on public.vehicle_access;
create policy "see my access" on public.vehicle_access for select using (email = my_email());

-- ---------- Receipt photos ----------
-- Path is <car owner id>/<car id>/<file>. Allowed when the person's level on that car is in "levels"
-- and the first folder really is that car's owner.
create or replace function public.receipt_ok(path text, levels text[]) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare parts text[] := string_to_array(path, '/'); vid uuid; o uuid;
begin
  if cardinality(parts) < 3 or parts[2] !~ '^[0-9a-f-]{36}$' then return false; end if;
  vid := parts[2]::uuid;
  select user_id into o from vehicles where id = vid;
  return o is not null and o::text = parts[1] and car_access(vid) = any(levels);
end $$;

drop policy if exists "receipts own read" on storage.objects;
drop policy if exists "receipts own write" on storage.objects;
drop policy if exists "receipts own delete" on storage.objects;
drop policy if exists "receipts car read" on storage.objects;
drop policy if exists "receipts car write" on storage.objects;
drop policy if exists "receipts car delete" on storage.objects;
create policy "receipts car read" on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and public.receipt_ok(name, array['owner','manage','add','view']));
create policy "receipts car write" on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts' and public.receipt_ok(name, array['owner','manage','add']));
create policy "receipts car delete" on storage.objects for delete to authenticated
  using (bucket_id = 'receipts' and (public.receipt_ok(name, array['owner','manage'])
         or (owner = auth.uid() and public.receipt_ok(name, array['add']))));

grant select, insert, update, delete on public.fuel_logs, public.vehicle_access to authenticated;
grant execute on function public.car_access(uuid), public.my_cars() to authenticated;
