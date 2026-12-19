-- One statement snapshot. RLS stays in effect and the existing JS rules compute all totals.
begin;
set local lock_timeout='5s';
create function public.crm_finance_snapshot() returns jsonb
language sql stable security invoker set search_path=pg_catalog,pg_temp as $snapshot$
  with actor as (select auth.uid() as uid)
  select jsonb_build_object(
    'version',1,'user_id',uid,
    'orders',coalesce((select jsonb_agg(to_jsonb(o) order by o.id) from (
      select id,user_id,client_name,order_date,status,amount::text,expenses::text
      from public.orders where user_id=uid) o),'[]'::jsonb),
    'equipment',coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from (
      select id,user_id,name from public.equipment where user_id=uid) e),'[]'::jsonb),
    'links',coalesce((select jsonb_agg(to_jsonb(l) order by l.order_id,l.equipment_id) from (
      select user_id,order_id,equipment_id from public.equipment_order_links where user_id=uid) l),'[]'::jsonb),
    'contractors',coalesce((select jsonb_agg(to_jsonb(c) order by c.id) from (
      select id,user_id,order_id,amount::text,accounting_mode from public.order_contractors where user_id=uid) c),'[]'::jsonb),
    'expenses',coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from (
      select id,user_id,equipment_id,expense_date,category,amount::text,accounting_mode
      from public.equipment_expenses where user_id=uid) x),'[]'::jsonb),
    'payments',coalesce((select jsonb_agg(to_jsonb(p) order by p.id) from (
      select r.id,r.user_id,r.order_id,r.kind,r.paid_on,r.amount::text,r.method,r.note,r.created_at,
        case when v.payment_id is not null then jsonb_build_object('reason',v.reason,'created_at',v.created_at) end correction
      from public.crm_order_payments r left join public.crm_order_payment_voids v on v.payment_id=r.id
      where r.user_id=uid) p),'[]'::jsonb)
  ) from actor where uid is not null
$snapshot$;
revoke all on function public.crm_finance_snapshot() from public,anon,authenticated;
grant execute on function public.crm_finance_snapshot() to authenticated;
notify pgrst,'reload schema';
commit;
