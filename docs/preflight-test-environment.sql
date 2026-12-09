-- Run only after verifying the project ref of the approved test project.
-- Returns CRM catalog metadata. Does not read customer rows or Auth users.
begin transaction read only;
set local statement_timeout = '15s';

with expected(schema_name, table_name) as (
  values
    ('public', 'orders'),
    ('public', 'equipment'),
    ('public', 'equipment_order_links'),
    ('public', 'equipment_expenses'),
    ('public', 'order_contractors'),
    ('public', 'equipment_meter_accounts'),
    ('public', 'equipment_meter_entries'),
    ('public', 'equipment_meter_events'),
    ('public', 'crm_order_payments'),
    ('public', 'crm_order_payment_voids'),
    ('crm_equipment_private', 'order_budgets'),
    ('crm_meter_private', 'guards'),
    ('crm_payments_private', 'order_balance')
), relations as (
  select e.*, c.oid, c.relkind, c.relrowsecurity, c.relforcerowsecurity
  from expected e
  left join pg_namespace n on n.nspname = e.schema_name
  left join pg_class c on c.relnamespace = n.oid and c.relname = e.table_name
), client_roles as (
  select oid, rolname
  from pg_roles
  where rolname in ('anon', 'authenticated')
), rpc as (
  select p.oid, p.proname, pg_get_function_identity_arguments(p.oid) as arguments,
    p.prosecdef as security_definer,
    (select value from unnest(p.proconfig) as value where value like 'search_path=%') as search_path,
    (select jsonb_object_agg(rolname, has_function_privilege(client_roles.oid, p.oid, 'EXECUTE'))
      from client_roles) as execute
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in (
    'crm_create_order_for_machine', 'crm_delete_order_with_meter', 'crm_meter_snapshot',
    'crm_meter_confirm', 'crm_record_order_payment', 'crm_void_order_payment'
  )
)
select jsonb_build_object(
  'postgres_version', current_setting('server_version'),
  'migration_history_present', to_regclass('supabase_migrations.schema_migrations') is not null,
  'tables', (
    select jsonb_agg(jsonb_build_object(
      'table', schema_name || '.' || table_name,
      'present', oid is not null,
      'kind', relkind,
      'rls_enabled', relrowsecurity,
      'rls_forced', relforcerowsecurity,
      'columns', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'column', a.attname, 'type', format_type(a.atttypid, a.atttypmod),
          'not_null', a.attnotnull, 'generated', a.attgenerated
        ) order by a.attnum), '[]'::jsonb)
        from pg_attribute a
        where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
      ),
      'constraints', (
        select coalesce(jsonb_object_agg(c.conname, pg_get_constraintdef(c.oid)), '{}'::jsonb)
        from pg_constraint c
        where c.conrelid = r.oid
      ),
      'policies', (
        select coalesce(jsonb_agg(to_jsonb(p) - 'schemaname' - 'tablename' order by p.policyname), '[]'::jsonb)
        from pg_policies p
        where p.schemaname = r.schema_name and p.tablename = r.table_name
      ),
      'triggers', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'name', t.tgname, 'enabled', t.tgenabled, 'function', t.tgfoid::regprocedure::text
        ) order by t.tgname), '[]'::jsonb)
        from pg_trigger t
        where t.tgrelid = r.oid and not t.tgisinternal
      ),
      'client_privileges', (
        select coalesce(jsonb_object_agg(roles.rolname, jsonb_build_object(
          'schema_usage', has_schema_privilege(roles.oid, r.schema_name, 'USAGE'),
          'select', has_table_privilege(roles.oid, r.oid, 'SELECT'),
          'insert', has_table_privilege(roles.oid, r.oid, 'INSERT'),
          'update', has_table_privilege(roles.oid, r.oid, 'UPDATE'),
          'delete', has_table_privilege(roles.oid, r.oid, 'DELETE'),
          'truncate', has_table_privilege(roles.oid, r.oid, 'TRUNCATE')
        )), '{}'::jsonb)
        from client_roles roles
        where r.oid is not null
      )
    ) order by schema_name, table_name)
    from relations r
  ),
  'rpc', (select coalesce(jsonb_agg(to_jsonb(rpc) - 'oid' order by proname, arguments), '[]'::jsonb) from rpc)
) as crm_inventory;

rollback;
