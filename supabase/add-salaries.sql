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
