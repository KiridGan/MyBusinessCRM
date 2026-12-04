-- Initial contract for a NEW MyBusinessCRM instance on Supabase.
-- Not a production schema export. Never apply to an existing CRM database.
begin;
grant usage on schema public to anon, authenticated;
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  client_name text not null check (length(btrim(client_name)) between 1 and 200),
  phone text,
  order_date date not null,
  address text,
  work_type text,
  equipment text,
  amount numeric(15,2) not null default 0 check (amount between 0 and 1000000000000),
  expenses numeric(15,2) not null default 0 check (expenses between 0 and 1000000000000),
  status text not null default 'Новая заявка'
    check (status in ('Новая заявка', 'Согласован', 'В работе', 'Выполнен', 'Отменён')),
  comment text
);
create index orders_owner_date_idx on public.orders (user_id, order_date);
alter table public.orders enable row level security;
revoke all on table public.orders from public, anon, authenticated;
grant select,insert,update,delete on table public.orders to authenticated;
create policy orders_select_own on public.orders for select to authenticated using (auth.uid() = user_id);
create policy orders_insert_own on public.orders for insert to authenticated with check (auth.uid() = user_id);
create policy orders_update_own on public.orders for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy orders_delete_own on public.orders for delete to authenticated using (auth.uid() = user_id);
commit;
