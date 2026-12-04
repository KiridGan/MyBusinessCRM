-- Single local date already in orders; a time window is optional and is not actual usage.
begin;
set local lock_timeout='5s';
set local statement_timeout='120s';

alter table public.orders
  add column planned_start time(0),
  add column planned_end time(0),
  add constraint crm_orders_planned_time_check check (
    (planned_start is null and planned_end is null) or
    (planned_start is not null and planned_end is not null and
     planned_start < planned_end and planned_end < time '24:00' and
     extract(second from planned_start)=0 and extract(second from planned_end)=0)
  );

-- Invoker uses existing RLS; creation and initial zero-hour machine link are one transaction.
create function public.crm_create_order_for_machine(p_order jsonb,p_equipment_id uuid)
returns uuid language plpgsql security invoker set search_path=pg_catalog,pg_temp as $quick$
declare
  who uuid := auth.uid();
  draft public.orders%rowtype;
  saved public.orders%rowtype;
  rate numeric;
  added uuid;
begin
  if who is null then raise exception 'Sign in required' using errcode='42501'; end if;
  select * into draft from jsonb_populate_record(null::public.orders,p_order);
  if draft.user_id is distinct from who or draft.id is null or p_equipment_id is null or draft.order_date is null
    or coalesce(btrim(draft.client_name),'')='' or draft.amount is null or draft.expenses is null
    or draft.amount::text in ('NaN','Infinity','-Infinity') or draft.expenses::text in ('NaN','Infinity','-Infinity')
    or draft.amount not between 0 and 1000000000000 or draft.expenses not between 0 and 1000000000000
    or draft.status is null or draft.status not in ('Новая заявка','Согласован','В работе','Выполнен','Отменён') then
    raise exception 'Invalid agenda order' using errcode='22023';
  end if;
  insert into public.orders(id,user_id,client_name,phone,order_date,address,work_type,equipment,amount,expenses,status,comment,planned_start,planned_end)
  values(draft.id,who,draft.client_name,draft.phone,draft.order_date,draft.address,draft.work_type,draft.equipment,
    draft.amount,draft.expenses,draft.status,draft.comment,draft.planned_start,draft.planned_end)
  on conflict(id) do nothing returning id into added;
  if added is null then
    select * into saved from public.orders where id=draft.id and user_id=who;
    if found and row(saved.client_name,saved.phone,saved.order_date,saved.address,saved.work_type,saved.equipment,
        saved.amount,saved.expenses,saved.status,saved.comment,saved.planned_start,saved.planned_end)
      is not distinct from row(draft.client_name,draft.phone,draft.order_date,draft.address,draft.work_type,draft.equipment,
        draft.amount,draft.expenses,draft.status,draft.comment,draft.planned_start,draft.planned_end)
      and exists(select 1 from public.equipment_order_links l where l.user_id=who and l.order_id=draft.id and l.equipment_id=p_equipment_id) then return draft.id;
    end if;
    raise exception 'Order request already exists with different details' using errcode='23505';
  end if;
  select hourly_rate into rate from public.equipment
    where id=p_equipment_id and user_id=who and archived_at is null and status is distinct from 'Неактивна'
    for share;
  if not found then raise exception 'Machine unavailable' using errcode='42501'; end if;
  insert into public.equipment_order_links(order_id,user_id,equipment_id,work_hours,hourly_rate)
  values(draft.id,who,p_equipment_id,0,coalesce(rate,0));
  return draft.id;
end
$quick$;
revoke all on function public.crm_create_order_for_machine(jsonb,uuid) from public,anon,authenticated;
grant execute on function public.crm_create_order_for_machine(jsonb,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
