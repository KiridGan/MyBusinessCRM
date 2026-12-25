-- Requires revisions and finite checks. No replacement of legacy row values.
begin;
set local lock_timeout='5s';
set local statement_timeout='120s';
lock table public.orders in access exclusive mode;
do $contract$
declare owner_att smallint;
begin
  if not exists (select from pg_constraint where conrelid='public.orders'::regclass
                 and conname='orders_finite_amounts' and convalidated)
    or to_regprocedure('public.crm_delete_order_at_revision(uuid,uuid)') is null then
    raise exception 'Missing CRM prerequisites' using errcode='55000';
  end if;
  if exists (select from public.orders o left join auth.users u on u.id=o.user_id
             where u.id is null or o.client_name is null or btrim(o.client_name)=''
               or o.order_date is null or not isfinite(o.order_date) or o.amount is null
               or o.expenses is null or o.status is null) then
    raise exception 'Incompatible order fields or owner. Review counts before retrying' using errcode='23514';
  end if;
  select attnum into strict owner_att from pg_attribute
    where attrelid='public.orders'::regclass and attname='user_id' and atttypid='uuid'::regtype;
  if exists(select from pg_constraint where conrelid='public.orders'::regclass and contype='f'
            and owner_att=any(conkey)) then
    if not exists(select from pg_constraint where conrelid='public.orders'::regclass and contype='f'
      and conkey=array[owner_att] and confrelid='auth.users'::regclass and convalidated
      and confkey=array[(select attnum from pg_attribute where attrelid='auth.users'::regclass and attname='id')]
      and confdeltype in ('a','r')) then
      raise exception 'Review existing order owner FK' using errcode='55000';
    end if;
  else
    alter table public.orders add constraint orders_user_id_fkey foreign key(user_id) references auth.users(id);
  end if;
end $contract$;
alter table public.orders
  alter column id set default gen_random_uuid(),
  alter column user_id set not null, alter column user_id set default auth.uid(),
  alter column client_name set not null, alter column client_name drop default,
  alter column order_date set not null, alter column status set not null,
  alter column status set default 'Новая заявка',
  alter column phone set default '', alter column address set default '',
  alter column work_type set default '', alter column equipment set default '', alter column comment set default '',
  alter column amount set not null, alter column amount set default 0,
  alter column expenses set not null, alter column expenses set default 0,
  add constraint crm_order_client_fields check (
    btrim(client_name)<>'' and isfinite(order_date)
    and amount between 0 and 1000000000000 and expenses between 0 and 1000000000000
    and status in ('Новая заявка','Согласован','В работе','Выполнен','Отменён'));
create index crm_orders_owner_created_idx on public.orders(user_id,created_at desc,id);
commit;
