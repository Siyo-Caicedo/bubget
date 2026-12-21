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
