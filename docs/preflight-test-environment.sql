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
), targets as (
  select * from expected
  union
  select n.nspname::text, c.relname::text
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in (select schema_name from expected)
    and c.relkind in ('r', 'p', 'v', 'm', 'f')
    and not exists (select 1 from pg_depend d
      where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
), relations as (
  select e.*, c.oid, c.relkind, c.relowner, c.relrowsecurity, c.relforcerowsecurity,
    exists (select 1 from expected x where (x.schema_name, x.table_name) = (e.schema_name, e.table_name)) as expected,
    (select option_value from pg_options_to_table(c.reloptions) where option_name = 'security_invoker') as view_invoker
  from targets e
  left join pg_namespace n on n.nspname = e.schema_name
  left join pg_class c on c.relnamespace = n.oid and c.relname = e.table_name
), client_roles as (
  select oid, rolname, rolbypassrls, rolsuper, rolinherit
  from pg_roles
  where rolname in ('anon', 'authenticated')
), functions as (
  select p.oid, n.nspname as schema_name, p.proname,
    pg_get_function_identity_arguments(p.oid) as arguments,
    pg_get_function_result(p.oid) as result,
    pg_get_userbyid(p.proowner) as owner,
    p.prosecdef as security_definer,
    md5(pg_get_functiondef(p.oid)) as definition_hash,
    (select value from unnest(p.proconfig) as value where value like 'search_path=%') as search_path,
    (select jsonb_object_agg(rolname, has_function_privilege(client_roles.oid, p.oid, 'EXECUTE'))
      from client_roles) as execute
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where p.prokind in ('f', 'p') and n.nspname in (
    'public', 'crm_equipment_private', 'crm_meter_private', 'crm_payments_private')
    and not exists (select 1 from pg_depend d
      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
), rpc as (
  select * from functions where schema_name = 'public' and proname in (
    'crm_create_order_for_machine', 'crm_delete_order_with_meter', 'crm_delete_order_at_revision',
    'crm_meter_snapshot', 'crm_meter_confirm', 'crm_record_order_payment', 'crm_void_order_payment',
    'crm_finance_snapshot', 'crm_write_at_revision', 'crm_home_balance')
)
select jsonb_build_object(
  'postgres_version', current_setting('server_version'),
  'timezone', current_setting('TimeZone'),
  'read_only', current_setting('transaction_read_only'),
  'meter_sequence', (select jsonb_object_agg(rolname,jsonb_build_object(
    'select',has_sequence_privilege(oid,to_regclass('public.equipment_meter_events_sequence_seq'),'SELECT'),
    'usage',has_sequence_privilege(oid,to_regclass('public.equipment_meter_events_sequence_seq'),'USAGE'),
    'update',has_sequence_privilege(oid,to_regclass('public.equipment_meter_events_sequence_seq'),'UPDATE')
  )) from client_roles),
  'creator_defaults', (select coalesce(jsonb_agg(jsonb_build_object(
    'scope',coalesce(n.nspname::text,'global'),'kind',d.defaclobjtype,
    'role',coalesce(r.rolname::text,'PUBLIC'),'privilege',a.privilege_type
  ) order by n.nspname,d.defaclobjtype,r.rolname,a.privilege_type), '[]'::jsonb) from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) a
    left join pg_namespace n on n.oid=d.defaclnamespace
    left join client_roles r on r.oid=a.grantee
    where (n.nspname='public' or d.defaclnamespace=0)
      and (a.grantee=0 or r.oid is not null)
      and d.defaclrole=(select relowner from pg_class where oid=to_regclass('public.orders'))),
  'migration_history_present', to_regclass('supabase_migrations.schema_migrations') is not null,
  'client_roles', (select jsonb_agg(to_jsonb(client_roles) - 'oid' order by rolname) from client_roles),
  'schema_privileges', (select coalesce(jsonb_object_agg(n.nspname, (
      select jsonb_object_agg(rolname, jsonb_build_object(
        'usage', has_schema_privilege(client_roles.oid, n.oid, 'USAGE'),
        'create', has_schema_privilege(client_roles.oid, n.oid, 'CREATE')
      )) from client_roles
    )), '{}'::jsonb) from pg_namespace n where n.nspname in (select schema_name from expected)),
  'schema_objects', (select coalesce(jsonb_agg(jsonb_build_object(
    'name', n.nspname || '.' || c.relname, 'kind', c.relkind
  ) order by n.nspname, c.relname), '[]'::jsonb)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'crm_equipment_private', 'crm_meter_private', 'crm_payments_private')
      and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')),
  'tables', (
    select jsonb_agg(jsonb_build_object(
      'table', schema_name || '.' || table_name,
      'present', oid is not null,
      'expected', expected,
      'kind', relkind,
      'view_security_invoker', case when relkind = 'v' then coalesce(view_invoker::boolean, false) end,
      'owner', pg_get_userbyid(relowner),
      'rls_enabled', relrowsecurity,
      'rls_forced', relforcerowsecurity,
      'columns', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'column', a.attname, 'type', format_type(a.atttypid, a.atttypmod),
          'not_null', a.attnotnull, 'generated', a.attgenerated, 'identity', a.attidentity,
          'default', (select pg_get_expr(d.adbin, d.adrelid) from pg_attrdef d
            where d.adrelid = a.attrelid and d.adnum = a.attnum),
          'client_privileges', (select jsonb_object_agg(rolname, jsonb_build_object(
            'select', has_column_privilege(client_roles.oid, r.oid, a.attnum, 'SELECT'),
            'insert', has_column_privilege(client_roles.oid, r.oid, a.attnum, 'INSERT'),
            'update', has_column_privilege(client_roles.oid, r.oid, a.attnum, 'UPDATE'),
            'references', has_column_privilege(client_roles.oid, r.oid, a.attnum, 'REFERENCES')
          )) from client_roles)
        ) order by a.attnum), '[]'::jsonb)
        from pg_attribute a
        where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
      ),
      'constraints', (
        select coalesce(jsonb_object_agg(c.conname, pg_get_constraintdef(c.oid)), '{}'::jsonb)
        from pg_constraint c
        where c.conrelid = r.oid
      ),
      'unvalidated_constraints', (
        select coalesce(jsonb_agg(c.conname order by c.conname), '[]'::jsonb)
        from pg_constraint c
        where c.conrelid = r.oid and not c.convalidated
      ),
      'indexes', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'name', i.indexrelid::regclass::text, 'valid', i.indisvalid, 'ready', i.indisready,
          'definition', pg_get_indexdef(i.indexrelid)
        ) order by i.indexrelid::regclass::text), '[]'::jsonb)
        from pg_index i where i.indrelid = r.oid
      ),
      'policies', (
        select coalesce(jsonb_agg(to_jsonb(p) - 'schemaname' - 'tablename' order by p.policyname), '[]'::jsonb)
        from pg_policies p
        where p.schemaname = r.schema_name and p.tablename = r.table_name
      ),
      'triggers', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'name', t.tgname, 'enabled', t.tgenabled, 'function', t.tgfoid::regprocedure::text,
          'definition', pg_get_triggerdef(t.oid)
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
          'references', has_table_privilege(roles.oid, r.oid, 'REFERENCES'),
          'trigger', has_table_privilege(roles.oid, r.oid, 'TRIGGER'),
          'maintain', case when current_setting('server_version_num')::int>=170000
            then has_table_privilege(roles.oid,r.oid,'MAINTAIN') else false end,
          'truncate', has_table_privilege(roles.oid, r.oid, 'TRUNCATE')
        )), '{}'::jsonb)
        from client_roles roles
        where r.oid is not null
      )
    ) order by schema_name, table_name)
    from relations r
  ),
  'rpc', (select coalesce(jsonb_agg(to_jsonb(rpc) - 'oid' order by proname, arguments), '[]'::jsonb) from rpc),
  'functions', (select coalesce(jsonb_agg(to_jsonb(functions) - 'oid'
    order by schema_name, proname, arguments), '[]'::jsonb) from functions)
) as crm_inventory;

rollback;
