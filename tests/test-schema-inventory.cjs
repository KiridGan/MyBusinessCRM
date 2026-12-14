const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const {PGlite} = require('@electric-sql/pglite');

const root = path.resolve(__dirname, '..');
const migrationDir = path.join(root, 'supabase', 'migrations');
const {files,history,upgrade,compile}=require('../scripts/schema-plan.cjs');
const read = file => fs.readFile(file, 'utf8');
const migration = file => read(path.join(migrationDir, file));

async function createBase(db,fixture=true) {
  await db.exec(`create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to anon, authenticated;
    alter default privileges grant all on tables to anon, authenticated;
    alter default privileges grant execute on functions to anon, authenticated;`);
  if(fixture)await db.exec(await read(path.join(__dirname, 'fixtures', 'orders-reference.sql')));
}

async function inventory(db) {
  const results = await db.exec(await read(path.join(root, 'docs', 'preflight-test-environment.sql')));
  return results.flatMap(result => result.rows).find(row => row.crm_inventory).crm_inventory;
}

test('полная цепочка устанавливается на чистой синтетической базе', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  assert.deepEqual((await fs.readdir(migrationDir)).filter(file => file.endsWith('.sql')).sort(), [...files].sort());
  const empty = await inventory(db);
  assert.equal(empty.migration_history_present, false);
  assert.equal(empty.tables.length, 13);
  assert.ok(empty.tables.every(table => !table.present));
  assert.deepEqual(empty.rpc, []);
  await createBase(db,false);
  await db.exec(compile('fresh'));
  const installed=await inventory(db);
  assert.equal(installed.read_only,'on');
  assert.ok(installed.tables.every(table=>table.present&&table.rls_enabled));
  assert.equal(installed.rpc.find(f=>f.proname==='crm_finance_snapshot').security_definer,false);
  assert.deepEqual(installed.rpc.find(f=>f.proname==='crm_delete_order_with_meter').execute,{anon:false,authenticated:false});
  for(const role of ['anon','authenticated']){
    assert.ok(Object.values(installed.meter_sequence[role]).every(v=>v===false));
    for(const t of installed.tables){
      for(const field of ['maintain','truncate','references','trigger'])assert.equal(t.client_privileges[role][field],false);
      if(role==='anon')assert.equal(t.client_privileges.anon.select,false);
    }
  }
  await db.exec(`create view public.extra_orders with (security_invoker=true) as select id from public.orders;
    revoke all on public.extra_orders from public,anon,authenticated;
    grant select on public.extra_orders to authenticated;`);
  const withView=await inventory(db);
  const view=withView.tables.find(t=>t.table==='public.extra_orders');
  assert.equal(view.expected,false);
  assert.equal(view.view_security_invoker,true);
  assert.equal(view.client_privileges.authenticated.select,true);
  assert.equal(view.client_privileges.anon.select,false);
  assert.equal(withView.schema_privileges.public.authenticated.create,false);
  assert.equal((await db.query('select count(*)::int as n from public.orders')).rows[0].n,0);
});

test('обновление синтетической CRM сохраняет записи, версии, RLS и ограничения', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await createBase(db);
  for (const file of history) await db.exec(await migration(file));
  const owner = '11111111-1111-4111-a111-111111111111';
  const other = '22222222-2222-4222-a222-222222222222';
  const order = '33333333-3333-4333-a333-333333333333';
  const machine = '44444444-4444-4444-a444-444444444444';
  const nextOrder = '55555555-5555-4555-a555-555555555555';
  await db.query('insert into auth.users values ($1), ($2)', [owner, other]);
  await db.query('insert into orders(id,user_id,client_name,amount,expenses) values ($1,$2,$3,10.05,0),($4,$2,$3,20,0)',[order,owner,'Синтетический заказ',nextOrder]);
  await db.query('insert into equipment(id,user_id,name,purchase_cost) values ($1,$2,$3,123.45)',[machine,owner,'Синтетическая машина']);
  await db.query('insert into equipment_order_links(order_id,equipment_id,user_id,work_hours) values ($1,$2,$3,4)',[order,machine,owner]);
  await db.query("insert into equipment_expenses(user_id,equipment_id,expense_date,category,amount) values ($1,$2,'2026-12-10','ТО',2.50)",[owner,machine]);
  await db.query("insert into order_contractors(user_id,order_id,equipment_name,contractor_name,hours,hourly_rate) values ($1,$2,'Тест','Тест',1.01,0.50)",[owner,order]);
  const preserved = async () => (await db.query(`select
    (select jsonb_agg(to_jsonb(o)-'crm_revision' order by id) from orders o) as orders,
    (select jsonb_agg(to_jsonb(e)-'crm_revision') from equipment e) as equipment,
    (select jsonb_agg(to_jsonb(l)-'crm_revision') from equipment_order_links l) as links,
    (select jsonb_agg(to_jsonb(e)-'crm_revision') from equipment_expenses e) as expenses,
    (select jsonb_agg(to_jsonb(c)-'crm_revision') from order_contractors c) as contractors`)).rows[0];
  const before = await preserved();
  await db.exec(await migration(upgrade[0]));
  assert.deepEqual(await preserved(),before);
  const revision = async id => (await db.query('select crm_revision from orders where id=$1',[id])).rows[0].crm_revision;

  await db.query("update equipment set purchase_cost='NaN' where id=$1",[machine]);
  const checks = await migration(upgrade[1]);
  await assert.rejects(db.exec(checks),{code:'23514'});
  await db.exec('rollback');
  assert.equal((await db.query("select count(*)::int as n from pg_constraint where conname='orders_finite_amounts'")).rows[0].n,0);
  await db.query('update equipment set purchase_cost=123.45 where id=$1',[machine]);
  await db.exec(checks);
  assert.deepEqual(await preserved(),before);

  const full = await inventory(db);
  assert.ok(full.tables.every(table => table.present));
  const table = name => full.tables.find(row => row.table === name);
  assert.equal(table('public.orders').rls_enabled, true);
  assert.equal(table('public.orders').columns.find(column => column.column === 'id').type, 'uuid');
  assert.equal(table('public.orders').columns.find(column => column.column === 'crm_revision').type, 'uuid');
  assert.ok(table('public.equipment_order_links').indexes.some(index => index.valid && index.definition.includes('order_id, equipment_id')));
  assert.ok(table('public.orders').triggers.some(trigger => trigger.definition.includes('crm_stamp_revision')));
  assert.ok(table('public.orders').policies.some(policy => policy.cmd === 'UPDATE' && policy.with_check));
  for(const relation of full.tables){
    assert.equal(relation.expected,true,relation.table);
    if(relation.table.startsWith('public.'))assert.equal(relation.rls_enabled,true,relation.table);
    for(const role of ['anon','authenticated']){
      const rights=relation.client_privileges[role];
      if(!relation.table.startsWith('public.'))assert.equal(rights.schema_usage,false,relation.table);
      for(const privilege of ['truncate','trigger','references']){
        assert.equal(rights[privilege],false,role+' '+relation.table+' '+privilege);
      }
    }
  }
  assert.equal(table('crm_meter_private.guards').client_privileges.authenticated.schema_usage, false);
  assert.equal(table('public.crm_order_payments').client_privileges.authenticated.insert, false);
  assert.ok(table('public.equipment_order_links').triggers.length > 0);
  for (const name of ['crm_record_order_payment', 'crm_void_order_payment', 'crm_meter_confirm', 'crm_create_order_for_machine', 'crm_delete_order_at_revision']) {
    const rpc = full.rpc.find(row => row.proname === name);
    assert.deepEqual(rpc.execute, {anon: false, authenticated: true}, name);
  }
  assert.deepEqual(full.functions.find(fn=>fn.proname==='crm_stamp_revision').execute,{anon:false,authenticated:false});
  assert.ok(full.client_roles.every(role=>!role.rolsuper&&!role.rolbypassrls));
  const setRole = async (role,uid) => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[uid]);
    await db.exec('set role '+role);
  };
  const oldRevision = await revision(order);
  const remove = (id,rev) => db.query('select crm_delete_order_at_revision($1,$2)',[id,rev]);
  await setRole('anon','');
  await assert.rejects(remove(order,oldRevision),{code:'42501'});
  await setRole('authenticated',other);
  await assert.rejects(remove(order,oldRevision),{code:'P0001'});
  assert.equal((await db.query("update orders set comment='Чужая правка' where id=$1 and crm_revision=$2",[order,oldRevision])).affectedRows,0);
  await setRole('authenticated',owner);
  const updated = await db.query("update orders set comment='Новая версия' where id=$1 and crm_revision=$2 returning crm_revision",[order,oldRevision]);
  assert.notEqual(updated.rows[0].crm_revision,oldRevision);
  await assert.rejects(remove(order,oldRevision),{code:'P0001'});
  await db.query("update equipment set archived_at=now() where id=$1",[machine]);
  await assert.rejects(db.query('insert into equipment_order_links(order_id,equipment_id,user_id) values ($1,$2,$3)',[nextOrder,machine,owner]),{code:'23514'});
  await assert.rejects(db.query('update equipment_order_links set order_id=$1 where order_id=$2',[nextOrder,order]),{code:'23514'});
  const beforeLinkEdit = await revision(order);
  await db.query('update equipment_order_links set work_hours=5 where order_id=$1',[order]);
  assert.notEqual(await revision(order),beforeLinkEdit);
  await assert.rejects(remove(order,beforeLinkEdit),{code:'P0001'});
  for(const statement of [
    "update orders set amount = 'Infinity'",
    "update equipment set hourly_rate = 'NaN'",
    "update equipment_expenses set amount = 'NaN'",
    "update equipment_order_links set work_hours = 'NaN'",
    "update order_contractors set fixed_amount = 'NaN'"
  ]) await assert.rejects(db.exec(statement),{code:'23514'});
  await remove(nextOrder,await revision(nextOrder));
  assert.equal((await db.query('select id from orders where id=$1',[nextOrder])).rows.length,0);
});
