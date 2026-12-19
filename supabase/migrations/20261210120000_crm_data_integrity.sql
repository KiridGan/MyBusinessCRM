begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- Existing values are checked by PostgreSQL. If a column contains a special
-- numeric value, the whole migration fails without rewriting the row.
alter table public.orders add constraint orders_finite_amounts
  check (amount::text not in ('NaN', 'Infinity', '-Infinity')
    and expenses::text not in ('NaN', 'Infinity', '-Infinity'));
alter table public.equipment add constraint equipment_finite_values
  check (purchase_cost < 'Infinity'::numeric and hourly_rate < 'Infinity'::numeric
    and meter_value < 'Infinity'::numeric and next_service_meter < 'Infinity'::numeric);
alter table public.equipment_expenses add constraint expenses_finite_values
  check (amount < 'Infinity'::numeric and meter_value < 'Infinity'::numeric);
alter table public.equipment_order_links add constraint links_finite_values
  check (work_hours < 'Infinity'::numeric and hourly_rate < 'Infinity'::numeric);
alter table public.order_contractors add constraint contractors_finite_values
  check (hours < 'Infinity'::numeric and hourly_rate < 'Infinity'::numeric
    and fixed_amount < 'Infinity'::numeric and amount < 'Infinity'::numeric);

-- FOR SHARE serializes a new assignment with archiving/deactivation. Existing
-- links stay editable, including updates from older clients using upsert.
create function public.crm_check_machine_assignment() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    if (new.order_id, new.equipment_id, new.user_id) =
       (old.order_id, old.equipment_id, old.user_id) then return null; end if;
  end if;
  perform 1 from public.equipment
    where id = new.equipment_id and user_id = new.user_id
      and archived_at is null and status is distinct from 'Неактивна'
    for share;
  if not found then
    raise exception 'Machine unavailable' using errcode = '23514';
  end if;
  return null;
end $$;

revoke all on function public.crm_check_machine_assignment() from public, anon, authenticated;
create trigger crm_check_machine_assignment
after insert or update of order_id, equipment_id, user_id on public.equipment_order_links
for each row execute function public.crm_check_machine_assignment();
commit;
