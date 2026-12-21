-- One-off: subcategories + SiYo's "PCM Budget" sheet (Dec 2026). Run once.
alter table public.categories add column if not exists parent_id uuid references public.categories(id) on delete set null;

do $$
declare
  h uuid := (select household_id from public.members where user_id = '98bdc937-bd77-4cc3-bd4d-b10d8f5657f9');
  home uuid; bills uuid; car uuid; misc uuid; subs uuid; elec uuid; gym uuid; apps uuid;
begin
  -- Groups
  insert into categories(household_id,name,emoji,color,monthly_budget,kind,sort) values (h,'Home','🏠','#8b5cf6',0,'spend',10) returning id into home;
  update categories set emoji='💡', monthly_budget=0, sort=20 where household_id=h and name='Bills' returning id into bills;
  insert into categories(household_id,name,emoji,color,monthly_budget,kind,sort) values (h,'Car','🚗','#3b82f6',0,'spend',30) returning id into car;
  update categories set monthly_budget=750, sort=40 where household_id=h and name='Groceries';
  insert into categories(household_id,name,emoji,color,monthly_budget,kind,sort) values (h,'Personal','🙋','#f472b6',1600,'spend',50);
  insert into categories(household_id,name,emoji,color,monthly_budget,kind,sort) values (h,'Misc','🧺','#94a3b8',800,'spend',60) returning id into misc;
  update categories set emoji='📺', monthly_budget=0, sort=70 where household_id=h and name='Subscriptions' returning id into subs;
  insert into categories(household_id,name,emoji,color,monthly_budget,kind,sort) values (h,'Joint savings','🐷','#10b981',100,'spend',80);
  update categories set monthly_budget=11500 where household_id=h and name='Income';

  -- Home
  update categories set parent_id=home, monthly_budget=5631, sort=1 where household_id=h and name='Mortgage';
  insert into categories(household_id,name,emoji,color,monthly_budget,kind,sort,parent_id) values
    (h,'Deposit mortgage','🏦','#7c3aed',770,'spend',2,home),
    (h,'Home insurance','🛡️','#6366f1',130.70,'spend',3,home),
    (h,'Council rates','🏛️','#a855f7',207,'spend',4,home);
  update categories set parent_id=home, monthly_budget=0, sort=5 where household_id=h and name='Home & garden';

  -- Bills
  insert into categories(household_id,name,emoji,color,monthly_budget,kind,sort,parent_id) values
    (h,'Water','💧','#0ea5e9',100,'spend',1,bills),
    (h,'Internet','🌐','#06b6d4',73,'spend',2,bills),
    (h,'Electricity','⚡','#eab308',110,'spend',3,bills),
    (h,'Gas','🔥','#f97316',60,'spend',4,bills);
  select id into elec from categories where household_id=h and name='Electricity';
  update transactions set category_id=elec where household_id=h and category_id=bills;

  -- Car
  insert into categories(household_id,name,emoji,color,monthly_budget,kind,sort,parent_id) values
    (h,'Rego','📄','#60a5fa',77,'spend',1,car),
    (h,'Car insurance','🛡️','#2563eb',85,'spend',2,car),
    (h,'Car loan','💳','#1d4ed8',1110,'spend',3,car);

  -- Misc holds the everyday categories (no budgets of their own)
  update categories set parent_id=misc, monthly_budget=0
   where household_id=h and name in ('Eating out','Transport','Baby','Health','Shopping','Fun','Other');

  -- Subscriptions
  insert into categories(household_id,name,emoji,color,monthly_budget,kind,sort,parent_id) values
    (h,'Streaming','🎬','#ef4444',0,'spend',1,subs),
    (h,'Phone','📱','#14b8a6',0,'spend',2,subs),
    (h,'Apps & cloud','☁️','#38bdf8',0,'spend',3,subs),
    (h,'Gym','🏋️','#22c55e',0,'spend',4,subs);
  select id into gym from categories where household_id=h and name='Gym';
  select id into apps from categories where household_id=h and name='Apps & cloud';
  update transactions set category_id=gym where household_id=h and description ilike 'fitness passport%';
  update transactions set category_id=apps where household_id=h and description = 'Ring';
end $$;

select coalesce(p.name || ' › ', '') || c.name as category, c.monthly_budget
from categories c left join categories p on p.id = c.parent_id
where c.kind = 'spend' order by coalesce(p.sort, c.sort), c.parent_id nulls first, c.sort;
select sum(monthly_budget) as total_monthly_budget from categories where kind = 'spend';
