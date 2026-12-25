-- Review the access change and retire clients using the old deletion RPC before rollout.
begin;
set local lock_timeout='5s';
set local statement_timeout='120s';
set local search_path=pg_catalog,pg_temp;
do $guard$
declare rel regclass; role_id oid;
begin
  if (select count(*) from pg_roles where rolname in ('anon','authenticated')
      and not (rolsuper or rolbypassrls or rolcreaterole or rolcanlogin))<>2 then
    raise exception 'Unexpected API roles' using errcode='55000';
  end if;
  foreach rel in array array['public.orders','public.equipment','public.equipment_order_links',
    'public.equipment_expenses','public.order_contractors','public.equipment_meter_accounts',
    'public.equipment_meter_entries','public.equipment_meter_events','public.crm_order_payments',
    'public.crm_order_payment_voids','crm_meter_private.guards','crm_equipment_private.order_budgets',
    'crm_payments_private.order_balance']::regclass[] loop
    if not exists(select from pg_class where oid=rel and relkind='r' and relrowsecurity) then
      raise exception 'Missing RLS on %',rel using errcode='55000';
    end if;
    for role_id in select oid from pg_roles where rolname in ('anon','authenticated') loop
      if pg_has_role(role_id,(select relowner from pg_class where oid=rel),'SET')
        or has_schema_privilege(role_id,'public','CREATE') then
        raise exception 'Unexpected ownership or CREATE' using errcode='55000';
      end if;
    end loop;
    if (select relnamespace from pg_class where oid=rel)='public'::regnamespace then
      if not exists(select from pg_policy where polrelid=rel and polpermissive
          and polcmd in ('*','r') and 'authenticated'::regrole=any(polroles)) then
        raise exception 'Expected authenticated read policy on %',rel using errcode='55000';
      end if;
      -- A later permissive policy cannot widen these owner checks.
      if rel='public.crm_order_payment_voids'::regclass then
        create policy crm_owner_boundary on public.crm_order_payment_voids as restrictive
          for all to public using (exists(select from public.crm_order_payments p
            where p.id=payment_id and p.user_id=(select auth.uid())));
      else
        execute format('create policy crm_owner_boundary on %s as restrictive for all to public
          using (user_id=(select auth.uid())) with check (user_id=(select auth.uid()))',rel);
      end if;
    end if;
  end loop;
end $guard$;

revoke all on schema crm_equipment_private,crm_meter_private,crm_payments_private from public,anon,authenticated;
revoke all on public.orders,public.equipment,public.equipment_order_links,public.equipment_expenses,
  public.order_contractors,public.equipment_meter_accounts,public.equipment_meter_entries,
  public.equipment_meter_events,public.crm_order_payments,public.crm_order_payment_voids,
  crm_meter_private.guards,crm_equipment_private.order_budgets,crm_payments_private.order_balance
  from public,anon,authenticated;
revoke all on sequence public.equipment_meter_events_sequence_seq from public,anon,authenticated;
grant select,insert,update,delete on public.orders,public.equipment_order_links,
  public.equipment_expenses,public.order_contractors to authenticated;
grant select,insert,update on public.equipment to authenticated;
grant select on public.equipment_meter_accounts,public.equipment_meter_entries,
  public.equipment_meter_events,public.crm_order_payments,public.crm_order_payment_voids to authenticated;

-- Keep RLS on both tables. Avoid granting direct EXECUTE on the unversioned helper.
create or replace function public.crm_delete_order_at_revision(p_order_id uuid, p_expected_revision uuid)
returns uuid language plpgsql security invoker set search_path=pg_catalog,pg_temp as $delete$
declare owner_id uuid:=auth.uid(); removed uuid;
begin
  perform 1 from public.orders where id=p_order_id and user_id=owner_id
    and crm_revision=p_expected_revision for update;
  if not found then
    raise exception 'Order version changed or unavailable' using errcode='P0001';
  end if;
  delete from public.equipment_order_links where order_id=p_order_id and user_id=owner_id;
  delete from public.orders where id=p_order_id and user_id=owner_id returning id into removed;
  if not found then raise exception 'Order deletion denied by policy' using errcode='42501'; end if;
  return removed;
end $delete$;

revoke all on function public.crm_delete_order_with_meter(uuid),
  public.crm_equipment_check_meter_kind(),public.crm_equipment_check_expense(),
  public.crm_equipment_check_order_budget(),public.crm_meter_sync_pair(uuid,uuid,uuid),
  public.crm_meter_link_changed(),public.crm_meter_order_changed(),public.crm_meter_protect_base(),
  public.crm_stamp_revision(),public.crm_touch_order_from_link(),public.crm_check_machine_assignment(),
  public.crm_finance_snapshot(),public.crm_meter_snapshot(),public.crm_meter_confirm(uuid,text,numeric,bigint,text,uuid),
  public.crm_record_order_payment(uuid,uuid,text,date,numeric,text,text),public.crm_void_order_payment(uuid,text),
  public.crm_create_order_for_machine(jsonb,uuid),public.crm_delete_order_at_revision(uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.crm_finance_snapshot(),public.crm_meter_snapshot(),
  public.crm_meter_confirm(uuid,text,numeric,bigint,text,uuid),
  public.crm_record_order_payment(uuid,uuid,text,date,numeric,text,text),public.crm_void_order_payment(uuid,text),
  public.crm_create_order_for_machine(jsonb,uuid),public.crm_delete_order_at_revision(uuid,uuid)
  to authenticated;

-- Direct ACL changes cannot remove inherited access. Abort if unsafe grants survive.
do $verify$
declare r record; t record;
begin
  for r in select oid,rolname from pg_roles where rolname in ('anon','authenticated') loop
    if has_sequence_privilege(r.oid,'public.equipment_meter_events_sequence_seq','SELECT,UPDATE,USAGE')
      or has_function_privilege(r.oid,'public.crm_delete_order_with_meter(uuid)','EXECUTE')
      or exists(select from pg_namespace n where n.nspname in ('crm_meter_private','crm_equipment_private','crm_payments_private')
          and has_schema_privilege(r.oid,n.oid,'USAGE,CREATE')) then
      raise exception 'Inherited CRM privileges' using errcode='55000';
    end if;
    for t in select c.oid,c.relname from pg_class c join pg_policy p on p.polrelid=c.oid
      where c.relnamespace='public'::regnamespace and p.polname='crm_owner_boundary' loop
      if has_table_privilege(r.oid,t.oid,'TRUNCATE,TRIGGER,REFERENCES')
        or has_any_column_privilege(r.oid,t.oid,'REFERENCES')
        or (current_setting('server_version_num')::int>=170000 and has_table_privilege(r.oid,t.oid,'MAINTAIN'))
        or (r.rolname='anon' and (has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE')
          or has_table_privilege(r.oid,t.oid,'DELETE')))
        or (t.relname like any(array['equipment_meter_%','crm_order_payment%'])
          and (has_any_column_privilege(r.oid,t.oid,'INSERT,UPDATE') or has_table_privilege(r.oid,t.oid,'DELETE')))
        or (t.relname='equipment' and has_table_privilege(r.oid,t.oid,'DELETE')) then
        raise exception 'Unexpected effective privileges on %',t.relname using errcode='55000';
      end if;
    end loop;
    if exists(select from pg_proc f where f.pronamespace='public'::regnamespace
      and left(f.proname,4)='crm_' and has_function_privilege(r.oid,f.oid,'EXECUTE')
      and (r.rolname='anon' or f.oid not in (
        'public.crm_finance_snapshot()'::regprocedure,'public.crm_meter_snapshot()'::regprocedure,
        'public.crm_meter_confirm(uuid,text,numeric,bigint,text,uuid)'::regprocedure,
        'public.crm_record_order_payment(uuid,uuid,text,date,numeric,text,text)'::regprocedure,
        'public.crm_void_order_payment(uuid,text)'::regprocedure,
        'public.crm_create_order_for_machine(jsonb,uuid)'::regprocedure,
        'public.crm_delete_order_at_revision(uuid,uuid)'::regprocedure))) then
      raise exception 'Unexpected callable CRM function' using errcode='55000';
    end if;
  end loop;
end $verify$;
notify pgrst,'reload schema';
commit;
