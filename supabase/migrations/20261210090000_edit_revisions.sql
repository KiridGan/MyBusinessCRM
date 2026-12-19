begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

do $preflight$
begin
  if to_regprocedure('public.crm_delete_order_with_meter(uuid)') is null then
    raise exception 'Apply and verify the meter migration before adding row revisions';
  end if;
  if not has_table_privilege('authenticated', 'public.orders', 'UPDATE') then
    raise exception 'Authenticated order updates must be enabled before adding row revisions';
  end if;
end $preflight$;

-- A constant default avoids rewriting existing rows. The trigger assigns a fresh
-- value on every insert and update, including writes from older CRM clients.
alter table public.orders
  add column crm_revision uuid not null default '00000000-0000-0000-0000-000000000000';
alter table public.equipment
  add column crm_revision uuid not null default '00000000-0000-0000-0000-000000000000';
alter table public.equipment_expenses
  add column crm_revision uuid not null default '00000000-0000-0000-0000-000000000000';
alter table public.equipment_order_links
  add column crm_revision uuid not null default '00000000-0000-0000-0000-000000000000';
alter table public.order_contractors
  add column crm_revision uuid not null default '00000000-0000-0000-0000-000000000000';

create function public.crm_stamp_revision() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
begin
  new.crm_revision := gen_random_uuid();
  return new;
end $$;

revoke all on function public.crm_stamp_revision() from public, anon, authenticated;
create trigger crm_stamp_revision before insert or update on public.orders
for each row execute function public.crm_stamp_revision();
create trigger crm_stamp_revision before insert or update on public.equipment
for each row execute function public.crm_stamp_revision();
create trigger crm_stamp_revision before insert or update on public.equipment_expenses
for each row execute function public.crm_stamp_revision();
create trigger crm_stamp_revision before insert or update on public.equipment_order_links
for each row execute function public.crm_stamp_revision();
create trigger crm_stamp_revision before insert or update on public.order_contractors
for each row execute function public.crm_stamp_revision();

-- Order deletion can remove machine links. Invalidate the version whenever
-- that set changes, including when a link's hours or distance changes.
create function public.crm_touch_order_from_link() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op <> 'INSERT' then
    update public.orders set crm_revision = crm_revision
      where id = old.order_id and user_id = old.user_id;
    if not found then raise exception 'Order version could not be updated' using errcode = '42501'; end if;
  end if;
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.order_id is distinct from old.order_id) then
    update public.orders set crm_revision = crm_revision
      where id = new.order_id and user_id = new.user_id;
    if not found then raise exception 'Order version could not be updated' using errcode = '42501'; end if;
  end if;
  return null;
end $$;

revoke all on function public.crm_touch_order_from_link() from public, anon, authenticated;
create trigger crm_touch_order_from_link after insert or update or delete on public.equipment_order_links
for each row execute function public.crm_touch_order_from_link();

-- Retain the previous deletion transaction and its financial restrictions.
-- Checking the revision under the row lock closes the gap before unlinking.
create function public.crm_delete_order_at_revision(p_order_id uuid, p_expected_revision uuid) returns uuid
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
declare current_revision uuid;
begin
  select crm_revision into current_revision from public.orders
    where id = p_order_id and user_id = auth.uid() for update;
  if not found or current_revision is distinct from p_expected_revision then
    raise exception 'Order version changed or unavailable' using errcode = 'P0001';
  end if;
  return public.crm_delete_order_with_meter(p_order_id);
end $$;

revoke all on function public.crm_delete_order_at_revision(uuid, uuid) from public, anon, authenticated;
grant execute on function public.crm_delete_order_at_revision(uuid, uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
