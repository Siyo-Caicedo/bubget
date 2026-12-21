-- Bills paid from a personal account: tick them all off on Home once a month.
alter table public.categories add column if not exists paid_outside boolean not null default false;
update public.categories set paid_outside = true
 where name in ('Mortgage', 'Car loan', 'Home insurance');
