-- Mark an erroneous journal entry without editing it or moving money.
-- Apply after 20261203_order_payments.sql. No historical entries are changed.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

create table public.crm_order_payment_voids (
  payment_id uuid primary key references public.crm_order_payments(id) on delete restrict,
  reason text not null check (char_length(btrim(reason)) between 1 and 500),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.crm_order_payment_voids enable row level security;
revoke all on public.crm_order_payment_voids from public, anon, authenticated;
grant select on public.crm_order_payment_voids to authenticated;
create policy crm_order_payment_voids_read_owner on public.crm_order_payment_voids
  for select to authenticated using (exists (
    select 1 from public.crm_order_payments p
    where p.id = payment_id and p.user_id = (select auth.uid())
  ));

create function public.crm_void_order_payment(p_payment_id uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = pg_catalog, pg_temp as $void$
declare
  owner_id uuid := auth.uid();
  clean_reason text := regexp_replace(coalesce(p_reason,''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  payment public.crm_order_payments%rowtype;
  prior_reason text;
  old_balance numeric;
  new_balance numeric;
begin
  if owner_id is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_payment_id is null or char_length(clean_reason) not between 1 and 500 then
    raise exception 'A valid payment and correction reason are required' using errcode = '22023';
  end if;
  select * into payment from public.crm_order_payments where id=p_payment_id and user_id=owner_id;
  if not found then raise exception 'Payment unavailable' using errcode = '42501'; end if;

  -- Share the original RPC's balance lock; serialize corrections with receipts and refunds.
  select net_amount into strict old_balance from crm_payments_private.order_balance
    where order_id=payment.order_id and user_id=owner_id for update;
  select reason into prior_reason from public.crm_order_payment_voids where payment_id=p_payment_id;
  if found then
    if prior_reason = clean_reason then return p_payment_id; end if;
    raise exception 'Payment already marked erroneous' using errcode = '23505';
  end if;
  new_balance := old_balance + case when payment.kind='receipt' then -payment.amount else payment.amount end;
  if new_balance < 0 then raise exception 'Correction would leave unmatched refunds' using errcode = '23514'; end if;

  update crm_payments_private.order_balance set net_amount=new_balance
    where order_id=payment.order_id and user_id=owner_id;
  insert into public.crm_order_payment_voids(payment_id,reason) values(p_payment_id,clean_reason);
  return p_payment_id;
end
$void$;
revoke all on function public.crm_void_order_payment(uuid,text) from public, anon, authenticated;
grant execute on function public.crm_void_order_payment(uuid,text) to authenticated;
notify pgrst, 'reload schema';
commit;
