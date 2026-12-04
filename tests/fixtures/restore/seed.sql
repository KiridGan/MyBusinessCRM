select set_config('request.jwt.claim.sub','11111111-1111-4111-a111-111111111111',false);
set role authenticated;
insert into public.equipment(id,user_id,name,hourly_rate,meter_value)
values ('aaaaaaaa-aaaa-4aaa-aaaa-000000000001',auth.uid(),'Тестовый экскаватор',2500,100);
select public.crm_meter_confirm('aaaaaaaa-aaaa-4aaa-aaaa-000000000001','activation',100,0,'Тест',
  'aaaaaaaa-aaaa-4aaa-aaaa-000000000002');
select public.crm_create_order_for_machine('{
 "id":"aaaaaaaa-aaaa-4aaa-aaaa-000000000003",
 "user_id":"11111111-1111-4111-a111-111111111111",
 "client_name":"Учебный заказ А","order_date":"2026-12-01",
 "amount":10000,"expenses":0,"status":"Согласован",
 "planned_start":"10:00","planned_end":"12:00"
}', 'aaaaaaaa-aaaa-4aaa-aaaa-000000000001');
update public.equipment_order_links set work_hours=4 where order_id='aaaaaaaa-aaaa-4aaa-aaaa-000000000003';
update public.orders set status='Выполнен' where id='aaaaaaaa-aaaa-4aaa-aaaa-000000000003';
select public.crm_record_order_payment('aaaaaaaa-aaaa-4aaa-aaaa-000000000003','aaaaaaaa-aaaa-4aaa-aaaa-000000000004',
  'receipt','2026-12-01',3000.01,'cash','');
select public.crm_void_order_payment(
  (select id from public.crm_order_payments where request_id='aaaaaaaa-aaaa-4aaa-aaaa-000000000004'),
  'Вымышленная ошибочная запись');
select public.crm_record_order_payment('aaaaaaaa-aaaa-4aaa-aaaa-000000000003','aaaaaaaa-aaaa-4aaa-aaaa-000000000005',
  'receipt','2026-12-01',2500.01,'cash','');
select public.crm_record_order_payment('aaaaaaaa-aaaa-4aaa-aaaa-000000000003','aaaaaaaa-aaaa-4aaa-aaaa-000000000006',
  'refund','2026-12-02',100,'cash','Учебный возврат');
reset role;

select set_config('request.jwt.claim.sub','22222222-2222-4222-a222-222222222222',false);
set role authenticated;
insert into public.orders(id,client_name,order_date,amount,expenses,status)
values ('bbbbbbbb-bbbb-4bbb-bbbb-000000000001','Учебный заказ Б','2026-12-01',2000,0,'Новая заявка');
reset role;
