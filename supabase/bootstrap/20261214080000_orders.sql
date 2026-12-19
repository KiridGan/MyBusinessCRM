-- Fresh installations only. Supabase supplies auth.uid(), auth.users and API roles.
begin;
set local lock_timeout='5s';
do $base$
begin
  if to_regclass('public.orders') is not null or to_regclass('public.equipment') is not null
     or to_regnamespace('crm_equipment_private') is not null then
    raise exception 'Existing CRM found. Use the reviewed upgrade path' using errcode='55000';
  end if;
  if to_regprocedure('auth.uid()') is null or to_regclass('auth.users') is null then
    raise exception 'Supabase Auth required' using errcode='55000';
  end if;
end $base$;

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid not null default auth.uid() references auth.users(id),
  client_name text not null,
  phone text default '',
  order_date date not null,
  address text default '',
  work_type text default '',
  equipment text default '',
  amount numeric not null default 0,
  expenses numeric not null default 0,
  status text not null default 'Новая заявка',
  comment text default ''
);
alter table public.orders enable row level security;
revoke all on public.orders from public,anon,authenticated;
grant select,insert,update,delete on public.orders to authenticated;
create policy crm_orders_read on public.orders for select to authenticated using ((select auth.uid())=user_id);
create policy crm_orders_create on public.orders for insert to authenticated with check ((select auth.uid())=user_id);
create policy crm_orders_edit on public.orders for update to authenticated
  using ((select auth.uid())=user_id) with check ((select auth.uid())=user_id);
create policy crm_orders_remove on public.orders for delete to authenticated using ((select auth.uid())=user_id);
commit;
