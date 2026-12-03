-- Cash records for CRM orders. Records only; never initiates a payment.
-- Apply once to a compatible Supabase project. No backfill and no writes to orders.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

do $check$
begin
  if to_regclass('public.crm_order_payments') is not null or to_regnamespace('crm_payments_private') is not null then
    raise exception 'Payment feature already or partially installed; inspect before proceeding' using errcode = '55000';
  end if;
  if to_regclass('public.orders') is null or not (
    select relrowsecurity from pg_class where oid = 'public.orders'::regclass
  ) then
    raise exception 'Orders and its owner policies must already exist' using errcode = '55000';
  end if;
  if exists (select 1 from pg_roles where rolname in ('anon','authenticated') and (rolsuper or rolbypassrls)) then
    raise exception 'Unsafe client role' using errcode = '55000';
  end if;
end
$check$;

create schema crm_payments_private;
revoke all on schema crm_payments_private from public, anon, authenticated;
create table crm_payments_private.order_balance (
  order_id uuid primary key,
  user_id uuid not null,
  net_amount numeric(18,2) not null default 0 check (net_amount >= 0),
  foreign key (order_id, user_id) references public.orders(id, user_id) on delete restrict
);
alter table crm_payments_private.order_balance enable row level security;
revoke all on crm_payments_private.order_balance from public, anon, authenticated;

create table public.crm_order_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  order_id uuid not null,
  request_id uuid not null,
  kind text not null check (kind in ('receipt','refund')),
  paid_on date not null check (paid_on >= date '2000-01-01' and paid_on <= date '2100-12-31'),
  amount numeric(14,2) not null check (amount > 0 and amount::text not in ('NaN','Infinity','-Infinity')),
  method text not null check (method in ('cash','transfer','card','other')),
  note text not null default '' check (char_length(note) <= 500 and (kind <> 'refund' or btrim(note) <> '')),
  created_at timestamptz not null default clock_timestamp(),
  unique (user_id, request_id),
  foreign key (order_id, user_id) references public.orders(id, user_id) on delete restrict
);
create index crm_order_payments_owner_date_idx on public.crm_order_payments(user_id, paid_on, id);
create index crm_order_payments_order_idx on public.crm_order_payments(order_id, id);
alter table public.crm_order_payments enable row level security;
revoke all on public.crm_order_payments from public, anon, authenticated;
grant select on public.crm_order_payments to authenticated;
create policy crm_order_payments_read_owner on public.crm_order_payments
  for select to authenticated using ((select auth.uid()) = user_id);

create function public.crm_record_order_payment(
  p_order_id uuid, p_request_id uuid, p_kind text, p_paid_on date, p_amount numeric, p_method text, p_note text
) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $record$
declare
  owner_id uuid := auth.uid();
  clean_note text := btrim(coalesce(p_note,''));
  prior public.crm_order_payments%rowtype;
  old_balance numeric;
  new_balance numeric;
  payment_id uuid;
begin
  if owner_id is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_order_id is null or p_request_id is null or p_kind is null or p_kind not in ('receipt','refund')
    or p_method is null or p_method not in ('cash','transfer','card','other')
    or p_paid_on is null or p_paid_on < date '2000-01-01'
    or p_paid_on > least(date '2100-12-31', (statement_timestamp() at time zone 'UTC')::date + 1)
    or p_amount is null or p_amount::text in ('NaN','Infinity','-Infinity')
    or p_amount <= 0 or p_amount > 999999999999.99 or p_amount <> round(p_amount,2)
    or char_length(clean_note) > 500 or (p_kind='refund' and clean_note='') then
    raise exception 'Invalid payment details' using errcode = '22023';
  end if;
  perform 1 from public.orders where id=p_order_id and user_id=owner_id for key share;
  if not found then raise exception 'Order unavailable' using errcode = '42501'; end if;

  -- Durable per-order balance serializes concurrent refunds and protects the order from deletion.
  insert into crm_payments_private.order_balance(order_id,user_id) values(p_order_id,owner_id)
    on conflict(order_id) do nothing;
  select net_amount into strict old_balance from crm_payments_private.order_balance
    where order_id=p_order_id and user_id=owner_id for update;

  select * into prior from public.crm_order_payments where user_id=owner_id and request_id=p_request_id;
  if found then
    if row(prior.order_id,prior.kind,prior.paid_on,prior.amount,prior.method,prior.note)
      is distinct from row(p_order_id,p_kind,p_paid_on,p_amount,p_method,clean_note) then
      raise exception 'Payment request ID already used with different details' using errcode = '22023';
    end if;
    return prior.id;
  end if;

  new_balance := old_balance + case when p_kind='receipt' then p_amount else -p_amount end;
  if new_balance < 0 then raise exception 'Refund exceeds received balance' using errcode = '23514'; end if;
  update crm_payments_private.order_balance set net_amount=new_balance where order_id=p_order_id and user_id=owner_id;
  insert into public.crm_order_payments(user_id,order_id,request_id,kind,paid_on,amount,method,note)
    values(owner_id,p_order_id,p_request_id,p_kind,p_paid_on,p_amount,p_method,clean_note) returning id into payment_id;
  return payment_id;
end
$record$;
revoke all on function public.crm_record_order_payment(uuid,uuid,text,date,numeric,text,text) from public, anon, authenticated;
grant execute on function public.crm_record_order_payment(uuid,uuid,text,date,numeric,text,text) to authenticated;
commit;
