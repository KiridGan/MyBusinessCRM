begin;
do $$
begin
  if (select count(*) from public.orders) <> 2
     or (select count(*) from public.crm_order_payments) <> 3
     or (select count(*) from public.crm_order_payment_voids) <> 1
     or (select net_amount from crm_payments_private.order_balance
         where order_id='aaaaaaaa-aaaa-4aaa-aaaa-000000000003') is distinct from 2400.01
  then raise exception 'Unexpected seed or recovered balance'; end if;
end $$;

select set_config('request.jwt.claim.sub','11111111-1111-4111-a111-111111111111',false);
set role authenticated;
do $$
begin
  if (select array_agg(client_name) from public.orders) is distinct from array['Учебный заказ А']
    or (select planned_end from public.orders) is distinct from '12:00'::time
    or ((public.crm_meter_snapshot()->'machines'->0->>'current_value')::numeric) is distinct from 104
  then raise exception 'Owner A order, schedule or meter mismatch'; end if;
end $$;
reset role;

select set_config('request.jwt.claim.sub','22222222-2222-4222-a222-222222222222',false);
set role authenticated;
do $$
begin
  if (select array_agg(client_name) from public.orders) is distinct from array['Учебный заказ Б']
     or exists (select from public.crm_order_payments)
     or exists (select from public.equipment)
  then raise exception 'Owner B sees data of another account'; end if;
  update public.orders set comment='Чужой заказ' where id='aaaaaaaa-aaaa-4aaa-aaaa-000000000003';
  if found then raise exception 'Owner B modified another account'; end if;
  begin
    perform public.crm_record_order_payment('aaaaaaaa-aaaa-4aaa-aaaa-000000000003',
       'aaaaaaaa-aaaa-4aaa-aaaa-000000000008','receipt','2026-12-01',10,'cash','');
    raise exception 'Owner B inserted payment in another account';
  exception when insufficient_privilege then null;
  end;
  update public.orders set comment='Свой заказ' where id='bbbbbbbb-bbbb-4bbb-bbbb-000000000001';
  if not found then raise exception 'Cannot change own order after restore'; end if;
end $$;

reset role;
set role anon;
do $$
begin
  begin
    perform * from public.orders;
    raise exception 'Anonymous public order access was not denied';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
