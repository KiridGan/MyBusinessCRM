-- Separate consent required for aggregate checks over data. Returns counts only.
begin transaction read only;
set local statement_timeout='30s';
with allocated as (
  select order_id,sum(amount) amount from (
    select order_id,amount from public.order_contractors where accounting_mode='in_order'
    union all select order_id,amount from public.equipment_expenses where accounting_mode='in_order'
  ) t group by order_id
), paid as (
  select p.order_id,p.user_id,sum(case when v.payment_id is not null then 0
    when p.kind='refund' then -p.amount else p.amount end) amount
  from public.crm_order_payments p left join public.crm_order_payment_voids v on v.payment_id=p.id
  group by p.order_id,p.user_id
)
select
  (select count(*) from public.orders o left join auth.users u on u.id=o.user_id
   where u.id is null or o.client_name is null or btrim(o.client_name)=''
    or o.order_date is null or not isfinite(o.order_date) or o.status is null
    or o.status not in ('Новая заявка','Согласован','В работе','Выполнен','Отменён')
    or o.amount is null or o.expenses is null or o.amount not between 0 and 1000000000000
    or o.expenses not between 0 and 1000000000000) as incompatible_orders,
  (select count(*) from public.orders where 'NULL' in (client_name,phone,address,work_type,equipment,comment)) as review_text_null,
  (select count(*) from public.orders where round(amount,2)<>amount or round(expenses,2)<>expenses) as review_precision,
  (select count(*) from (
    select unnest(array[purchase_cost,hourly_rate,meter_value,next_service_meter]) n from public.equipment
    union all select unnest(array[amount,meter_value]) from public.equipment_expenses
    union all select unnest(array[work_hours,hourly_rate,work_distance]) from public.equipment_order_links
    union all select unnest(array[hours,hourly_rate,fixed_amount,amount]) from public.order_contractors
   ) x where n::text in ('NaN','Infinity','-Infinity')) as special_numbers,
  (select count(*) from public.orders o left join allocated a on a.order_id=o.id
    left join crm_equipment_private.order_budgets b on b.order_id=o.id
    where coalesce(b.allocated,0)<>coalesce(a.amount,0)
      or (b.order_id is not null and (b.budget is distinct from o.expenses or b.user_id is distinct from o.user_id))
  ) as budget_mismatches,
  (select count(*) from paid p full join crm_payments_private.order_balance b using(order_id,user_id)
    where p.amount is distinct from b.net_amount or p.amount<0) as payment_mismatches,
  (select count(*) from public.equipment_meter_accounts a join public.equipment e on e.id=a.equipment_id
    where a.user_id<>e.user_id or a.meter_kind<>e.meter_kind
       or a.base_value+coalesce((select sum(contribution) from public.equipment_meter_entries
          where equipment_id=a.equipment_id),0)-a.base_sum<0) as meter_mismatches;
rollback;
