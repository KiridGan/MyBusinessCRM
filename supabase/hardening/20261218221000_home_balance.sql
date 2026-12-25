-- Single owner, one MVCC snapshot. Payments are rounded individually, as in cents().
begin;
set local search_path=pg_catalog,pg_temp;
set local lock_timeout='5s';
create function public.crm_home_balance() returns jsonb
language sql stable security invoker set search_path=pg_catalog,pg_temp as $home$
  with actor as (select auth.uid() as uid),
  paid as (
    select p.order_id, sum(case p.kind when 'refund' then -round(p.amount*100)
      else round(p.amount*100) end) as net
    from public.crm_order_payments p
    where p.user_id=(select uid from actor) and not exists
      (select from public.crm_order_payment_voids v where v.payment_id=p.id)
    group by p.order_id
  ), balances as (
    select p.net is not null as recorded, round(o.amount*100)-coalesce(p.net,0) as remaining
    from public.orders o left join paid p on p.order_id=o.id
    where o.user_id=(select uid from actor) and o.status='Выполнен'
  ), totals as (
    select coalesce(sum(remaining) filter (where recorded),0)::text as due,
      count(*) filter (where recorded) as open_orders,
      coalesce(sum(remaining) filter (where not recorded),0)::text as unrecorded,
      count(*) filter (where not recorded) as unchecked
    from balances where remaining>0
  )
  select jsonb_build_object('version',1,'user_id',uid,
    'due_cents',due,'open_orders',open_orders,'unrecorded_cents',unrecorded,'unchecked',unchecked)
  from actor,totals where uid is not null and not exists (select from paid where net<0)
$home$;
revoke all on function public.crm_home_balance() from public,anon,authenticated;
grant execute on function public.crm_home_balance() to authenticated;
do $verify$
begin
  if has_function_privilege('anon','public.crm_home_balance()','EXECUTE')
    or not has_function_privilege('authenticated','public.crm_home_balance()','EXECUTE') then
    raise exception 'Unexpected effective access to balance' using errcode='55000';
  end if;
end $verify$;
notify pgrst,'reload schema';
commit;
