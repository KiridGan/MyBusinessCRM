-- After 20261214110000. Requires a new cluster-wide role, PostgreSQL 16+.
-- Stop all older writers. One transaction, no data rewrite.
begin;
set local search_path=pg_catalog,pg_temp;
set local lock_timeout='5s';
set local statement_timeout='120s';
lock table public.orders,public.equipment,public.equipment_order_links,
  public.equipment_expenses,public.order_contractors in access exclusive mode;

-- Fail on a pre-existing role. No login, no bypass and no membership for API roles.
create role crm_revision_writer nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant crm_revision_writer to current_user with inherit false, set true;
grant usage,create on schema public to crm_revision_writer;
-- Inherit the API role's existing RLS (including restrictive policies), auth.uid()
-- and SELECT/INSERT grants. Never grant the writer role to an API user.
grant authenticated to crm_revision_writer with inherit true, set false;
grant update on public.orders,public.equipment,public.equipment_order_links,
  public.equipment_expenses,public.order_contractors to crm_revision_writer;
grant delete on public.orders,public.equipment_order_links,public.equipment_expenses,
  public.order_contractors to crm_revision_writer;
revoke update,delete on public.orders,public.equipment,public.equipment_order_links,
  public.equipment_expenses,public.order_contractors from public,anon,authenticated;

do $guard$
declare rel regclass; api name;
begin
  if not has_schema_privilege('crm_revision_writer','auth','USAGE') or
     not has_function_privilege('crm_revision_writer','auth.uid()','EXECUTE') then
    raise exception 'Missing access to auth.uid()' using errcode='55000';
  end if;
  if exists(select from pg_roles where rolname in ('anon','authenticated','authenticator')
    and (rolsuper or rolbypassrls or pg_has_role(oid,'crm_revision_writer','MEMBER'))) then
    raise exception 'Unsafe API role' using errcode='55000';
  end if;
  foreach rel in array array['public.orders','public.equipment','public.equipment_order_links',
    'public.equipment_expenses','public.order_contractors']::regclass[] loop
    if not exists(select from pg_class c join pg_policy p on p.polrelid=c.oid
      where c.oid=rel and c.relrowsecurity and p.polname='crm_owner_boundary'
        and not p.polpermissive and p.polcmd='*' and 0=any(p.polroles))
      or not exists(select from pg_trigger where tgrelid=rel and tgname='crm_stamp_revision'
        and tgfoid='public.crm_stamp_revision()'::regprocedure and tgenabled in ('O','A')) then
      raise exception 'Require owner boundary and revision trigger on %',rel using errcode='55000';
    end if;
    foreach api in array array['anon','authenticated'] loop
      if has_any_column_privilege(api,rel,'UPDATE') or has_table_privilege(api,rel,'DELETE,TRUNCATE,TRIGGER') then
        raise exception 'Inherited write privilege on %',rel using errcode='55000';
      end if;
    end loop;
  end loop;
  if (select count(*) from pg_trigger where tgrelid='public.equipment_order_links'::regclass
      and tgenabled in ('O','A') and tgfoid in ('public.crm_touch_order_from_link()'::regprocedure,
        'public.crm_check_machine_assignment()'::regprocedure))<>2 then
    raise exception 'Missing link triggers' using errcode='55000';
  end if;
end $guard$;

-- Only these triggers and functions need locks on or updates to the five tables.
-- The two existing RPCs still check auth.uid(), including the order lock before unlinking.
alter function public.crm_delete_order_at_revision(uuid,uuid) security definer;
alter function public.crm_create_order_for_machine(jsonb,uuid) security definer;
alter function public.crm_touch_order_from_link() security definer;
alter function public.crm_check_machine_assignment() security definer;

-- One returned row means committed. Empty means stale, invisible or absent.
-- Bound parameters carry all values. Column names must be in the per-table list.
create function public.crm_write_at_revision(p_table text,p_id uuid,p_equipment_id uuid,
  p_expected_revision uuid,p_action text,p_changes jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $write$
declare
  who uuid:=auth.uid();
  allowed text[];
  predicate text:='t.id=$1 and t.user_id=$3 and t.crm_revision=$4';
  assignments text;
  statement text;
  saved jsonb;
begin
  if who is null then raise exception 'Sign in required' using errcode='42501'; end if;
  if p_id is null or p_expected_revision is null or jsonb_typeof(p_changes) is distinct from 'object'
    or (p_table='equipment_order_links') is distinct from (p_equipment_id is not null) then
    raise exception 'Invalid key, revision or patch' using errcode='22023';
  end if;
  case p_table
    when 'orders' then
      allowed:=array['client_name','phone','order_date','address','work_type','equipment','amount',
        'expenses','status','comment','planned_start','planned_end'];
    when 'equipment' then
      allowed:=array['name','model','manufacture_year','equipment_type','inventory_number','meter_kind',
        'meter_value','status','notes','next_service_date','next_service_meter','archived_at','brand',
        'registration_number','purchase_cost','hourly_rate','service_warning_threshold'];
    when 'equipment_order_links' then
      allowed:=array['work_hours','hourly_rate','work_distance'];
      predicate:='t.order_id=$1 and t.equipment_id=$2 and t.user_id=$3 and t.crm_revision=$4';
    when 'equipment_expenses' then
      allowed:=array['expense_date','category','amount','meter_value','description','accounting_mode','order_id'];
    when 'order_contractors' then
      allowed:=array['equipment_type','equipment_name','contractor_name','phone','pricing_mode',
        'hours','hourly_rate','fixed_amount','accounting_mode','comment'];
    else raise exception 'Invalid table' using errcode='22023';
  end case;
  if p_action='update' and p_changes<>'{}' and p_changes-allowed='{}' then
    select string_agg(format('%I=patch.%I',k,k),', ' order by k) into assignments
      from jsonb_object_keys(p_changes) k;
    statement:=format('update public.%I t set %s from jsonb_populate_record(null::public.%I,$5) patch
      where %s returning to_jsonb(t)',p_table,assignments,p_table,predicate);
  elsif p_action='delete' and p_changes='{}'
    and p_table in ('equipment_order_links','equipment_expenses','order_contractors') then
    statement:=format('delete from public.%I t where %s returning to_jsonb(t)',p_table,predicate);
  else
    raise exception 'Invalid action or fields' using errcode='22023';
  end if;
  execute statement into saved using p_id,p_equipment_id,who,p_expected_revision,p_changes;
  if saved is null then return '[]'::jsonb; end if;
  return jsonb_build_array(saved);
end $write$;

revoke all on function public.crm_write_at_revision(text,uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.crm_write_at_revision(text,uuid,uuid,uuid,text,jsonb) to authenticated;
alter function public.crm_write_at_revision(text,uuid,uuid,uuid,text,jsonb) owner to crm_revision_writer;
alter function public.crm_delete_order_at_revision(uuid,uuid) owner to crm_revision_writer;
alter function public.crm_create_order_for_machine(jsonb,uuid) owner to crm_revision_writer;
alter function public.crm_touch_order_from_link() owner to crm_revision_writer;
alter function public.crm_check_machine_assignment() owner to crm_revision_writer;
revoke create on schema public from crm_revision_writer;
do $verify$
declare writer oid:='crm_revision_writer'::regrole;
begin
  if has_schema_privilege(writer,'public','CREATE')
    or not pg_has_role(writer,'authenticated','USAGE')
    or has_function_privilege('authenticated','public.crm_delete_order_with_meter(uuid)','EXECUTE')
    or exists(select from pg_proc where proowner=writer and pronamespace='public'::regnamespace
      and (not prosecdef or has_function_privilege('anon',oid,'EXECUTE')
        or has_function_privilege('authenticated',oid,'EXECUTE')<>(prorettype<>'trigger'::regtype))) then
    raise exception 'Unsafe revision API privileges' using errcode='55000';
  end if;
end $verify$;
notify pgrst,'reload schema';
commit;
