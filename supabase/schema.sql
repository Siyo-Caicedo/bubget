-- =====================================================================
-- Bubget database setup
-- Paste this whole file into Supabase > SQL Editor > New query > Run.
-- Safe to run once on a brand-new project.
-- =====================================================================

-- ---------- Tables ----------------------------------------------------

create table public.households (
  id          uuid primary key default gen_random_uuid(),
  name        text not null default 'Our budget',
  invite_code text not null unique default upper(substr(md5(random()::text), 1, 6)),
  created_at  timestamptz not null default now()
);

create table public.members (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  display_name text not null,
  color        text not null default '#7c5cff',
  created_at   timestamptz not null default now()
);

create table public.categories (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households(id) on delete cascade,
  name           text not null,
  emoji          text not null default '🏷️',
  color          text not null default '#7c5cff',
  monthly_budget numeric(12,2) not null default 0,
  kind           text not null default 'spend' check (kind in ('spend','income','ignore')),
  sort           int  not null default 100,
  created_at     timestamptz not null default now()
);

create table public.transactions (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  date         date not null,
  amount       numeric(12,2) not null,           -- negative = money out, positive = money in
  description  text not null default '',
  category_id  uuid references public.categories(id) on delete set null,
  paid_by      uuid references auth.users(id) on delete set null,  -- null = joint account
  split        text not null default 'half' check (split in ('half','payer','other','settle')),
  note         text not null default '',
  source       text not null default 'manual' check (source in ('manual','import')),
  import_hash  text,
  created_by   uuid references auth.users(id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now(),
  unique (household_id, import_hash)
);
create index transactions_hh_date on public.transactions (household_id, date desc);

create table public.rules (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  pattern      text not null,
  category_id  uuid not null references public.categories(id) on delete cascade,
  created_at   timestamptz not null default now(),
  unique (household_id, pattern)
);

create table public.goals (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  name         text not null,
  emoji        text not null default '🎯',
  target       numeric(12,2) not null check (target > 0),
  saved        numeric(12,2) not null default 0,
  deadline     date,
  sort         int not null default 100,
  created_at   timestamptz not null default now()
);

create table public.goal_contributions (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  goal_id      uuid not null references public.goals(id) on delete cascade,
  amount       numeric(12,2) not null,
  user_id      uuid references auth.users(id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now()
);

create table public.push_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade default auth.uid(),
  household_id uuid not null references public.households(id) on delete cascade,
  endpoint     text not null unique,
  p256dh       text not null,
  auth         text not null,
  created_at   timestamptz not null default now()
);

-- ---------- Table access for logged-in users -----------------------
-- (Newer Supabase projects don't grant this automatically. Row Level
--  Security below still limits every row to your own household.)
grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on
  public.households, public.members, public.categories, public.transactions,
  public.rules, public.goals, public.goal_contributions, public.push_subscriptions
  to authenticated;
grant all on all tables in schema public to service_role;
revoke all on
  public.households, public.members, public.categories, public.transactions,
  public.rules, public.goals, public.goal_contributions, public.push_subscriptions
  from anon;

-- ---------- Helper: which household am I in? -------------------------

create or replace function public.my_household()
returns uuid language sql stable security definer set search_path = public as $$
  select household_id from public.members where user_id = auth.uid()
$$;

-- ---------- Row Level Security: you only ever see your own household --

alter table public.households         enable row level security;
alter table public.members            enable row level security;
alter table public.categories         enable row level security;
alter table public.transactions       enable row level security;
alter table public.rules              enable row level security;
alter table public.goals              enable row level security;
alter table public.goal_contributions enable row level security;
alter table public.push_subscriptions enable row level security;

create policy hh_read on public.households for select to authenticated
  using (id = public.my_household());
create policy hh_update on public.households for update to authenticated
  using (id = public.my_household()) with check (id = public.my_household());

create policy members_read on public.members for select to authenticated
  using (household_id = public.my_household());
create policy members_update_self on public.members for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and household_id = public.my_household());

-- Same rule for every shared table: full access inside your household only.
do $$
declare t text;
begin
  foreach t in array array['categories','transactions','rules','goals','goal_contributions'] loop
    execute format(
      'create policy %1$s_all on public.%1$s for all to authenticated
         using (household_id = public.my_household())
         with check (household_id = public.my_household())', t);
  end loop;
end $$;

create policy push_own on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and household_id = public.my_household());

-- ---------- Setup functions (create / join a household) ---------------

create or replace function public.create_household(p_display_name text, p_name text default 'Our budget')
returns uuid language plpgsql security definer set search_path = public as $$
declare hh uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if exists (select 1 from members where user_id = auth.uid()) then
    raise exception 'You are already in a household';
  end if;
  insert into households(name) values (coalesce(nullif(p_name,''),'Our budget')) returning id into hh;
  insert into members(user_id, household_id, display_name, color)
    values (auth.uid(), hh, p_display_name, '#7c5cff');

  insert into categories(household_id, name, emoji, color, monthly_budget, kind, sort) values
    (hh,'Groceries','🛒','#22c55e',1000,'spend',10),
    (hh,'Eating out','🍜','#f97316',300,'spend',20),
    (hh,'Transport','🚆','#3b82f6',250,'spend',30),
    (hh,'Bills','💡','#eab308',500,'spend',40),
    (hh,'Mortgage','🏡','#8b5cf6',0,'spend',5),
    (hh,'Home & garden','🛠️','#0ea5e9',100,'spend',50),
    (hh,'Baby','🍼','#ec4899',300,'spend',60),
    (hh,'Health','💊','#14b8a6',150,'spend',70),
    (hh,'Shopping','🛍️','#f43f5e',250,'spend',80),
    (hh,'Fun','🎉','#a855f7',200,'spend',90),
    (hh,'Subscriptions','📺','#06b6d4',60,'spend',100),
    (hh,'Other','📦','#94a3b8',200,'spend',110),
    (hh,'Income','💰','#10b981',0,'income',200),
    (hh,'Transfers','🔁','#64748b',0,'ignore',210);

  insert into goals(household_id, name, emoji, target, sort) values
    (hh,'Emergency fund','🛟',10000,10),
    (hh,'Holiday','🏝️',4000,20);
  return hh;
end $$;

create or replace function public.join_household(p_code text, p_display_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare hh uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if exists (select 1 from members where user_id = auth.uid()) then
    raise exception 'You are already in a household';
  end if;
  select id into hh from households where invite_code = upper(trim(p_code));
  if hh is null then raise exception 'That code did not match. Check it and try again.'; end if;
  if (select count(*) from members where household_id = hh) >= 2 then
    raise exception 'This budget already has two people';
  end if;
  insert into members(user_id, household_id, display_name, color)
    values (auth.uid(), hh, p_display_name, '#f472b6');
  return hh;
end $$;

revoke all on function public.create_household(text, text) from public, anon;
revoke all on function public.join_household(text, text) from public, anon;
grant execute on function public.create_household(text, text) to authenticated;
grant execute on function public.join_household(text, text) to authenticated;

-- Goal top-up in one step (adds money and logs who added it)
create or replace function public.add_to_goal(p_goal uuid, p_amount numeric)
returns void language plpgsql security invoker set search_path = public as $$
begin
  update goals set saved = greatest(0, saved + p_amount) where id = p_goal;
  if not found then raise exception 'Goal not found'; end if;
  insert into goal_contributions(household_id, goal_id, amount)
    values (public.my_household(), p_goal, p_amount);
end $$;
revoke all on function public.add_to_goal(uuid, numeric) from public, anon;
grant execute on function public.add_to_goal(uuid, numeric) to authenticated;

-- ---------- Live updates between both phones -------------------------
alter publication supabase_realtime add table
  public.transactions, public.categories, public.goals, public.rules;

-- ---------- Tiny table for the daily keep-awake ping ------------------
create table public.heartbeat (id int primary key, at timestamptz not null default now());
insert into public.heartbeat(id) values (1);
alter table public.heartbeat enable row level security;
-- (no policies: only the server-side job can touch it)
grant all on public.heartbeat to service_role;
revoke all on public.heartbeat from anon, authenticated;

-- Names for bank accounts (e.g. "XX9469" shows as "Siyo"). Safe to run once.
create table if not exists public.nicknames (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  pattern      text not null,
  label        text not null,
  created_at   timestamptz not null default now(),
  unique (household_id, pattern)
);
alter table public.nicknames enable row level security;
drop policy if exists nicknames_all on public.nicknames;
create policy nicknames_all on public.nicknames for all to authenticated
  using (household_id = public.my_household())
  with check (household_id = public.my_household());
grant select, insert, update, delete on public.nicknames to authenticated;
grant all on public.nicknames to service_role;
revoke all on public.nicknames from anon;
alter publication supabase_realtime add table public.nicknames;

alter table public.categories add column if not exists parent_id uuid references public.categories(id) on delete set null;

-- Bills paid from a personal account (ticked off on Home each month).
alter table public.categories add column if not exists paid_outside boolean not null default false;

-- Salaries for the "Left for each of you" boxes on Home. Safe to run once.
create table if not exists public.salaries (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  person       text not null,                       -- name as shown in the app, e.g. "Siyo", "Mands"
  amount       numeric(12,2) not null default 0,    -- take-home pay per pay period
  freq         text not null default 'month' check (freq in ('week','fortnight','month')),
  updated_at   timestamptz not null default now(),
  unique (household_id, person)
);
alter table public.salaries enable row level security;
drop policy if exists salaries_all on public.salaries;
create policy salaries_all on public.salaries for all to authenticated
  using (household_id = public.my_household())
  with check (household_id = public.my_household());
grant select, insert, update, delete on public.salaries to authenticated;
grant all on public.salaries to service_role;
revoke all on public.salaries from anon;
alter publication supabase_realtime add table public.salaries;

-- Personal spending: entries that belong to one person and stay out of the shared budget.
-- private = only the person who added it can see it (enforced here, not just in the app).
alter table public.transactions add column if not exists personal_of text;            -- null = shared budget; else a name, e.g. 'Siyo'
alter table public.transactions add column if not exists private boolean not null default false;
alter table public.members add column if not exists share_personal boolean not null default false;

drop policy if exists transactions_all on public.transactions;
drop policy if exists transactions_read on public.transactions;
drop policy if exists transactions_insert on public.transactions;
drop policy if exists transactions_update on public.transactions;
drop policy if exists transactions_delete on public.transactions;
create policy transactions_read on public.transactions for select to authenticated
  using (household_id = public.my_household() and (not private or created_by = auth.uid()));
create policy transactions_insert on public.transactions for insert to authenticated
  with check (household_id = public.my_household() and (not private or created_by = auth.uid()));
create policy transactions_update on public.transactions for update to authenticated
  using (household_id = public.my_household() and (not private or created_by = auth.uid()))
  with check (household_id = public.my_household() and (not private or created_by = auth.uid()));
create policy transactions_delete on public.transactions for delete to authenticated
  using (household_id = public.my_household() and (not private or created_by = auth.uid()));
