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
