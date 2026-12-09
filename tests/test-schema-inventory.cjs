const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const {PGlite} = require('@electric-sql/pglite');

const root = path.resolve(__dirname, '..');
const migrationDir = path.join(root, 'supabase', 'migrations');
// Existing filenames are historical. The journal must exist before its correction.
const files = [
  '20261028_equipment.sql',
  '20261031_fleet_participation.sql',
  '20261102_equipment_usage.sql',
  '20261203_order_payments.sql',
  '20261203_payment_voids.sql',
  '20261204_equipment_agenda.sql',
];

test('инвентаризация тестового проекта показывает отсутствующие и установленные объекты без чтения строк CRM', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const read = file => fs.readFile(file, 'utf8');
  const query = await read(path.join(root, 'docs', 'preflight-test-environment.sql'));
  async function inventory() {
    const results = await db.exec(query);
    return results.flatMap(result => result.rows).find(row => row.crm_inventory).crm_inventory;
  }
  assert.deepEqual((await fs.readdir(migrationDir)).filter(file => file.endsWith('.sql')).sort(), [...files].sort());
  const empty = await inventory();
  assert.equal(empty.migration_history_present, false);
  assert.equal(empty.tables.length, 13);
  assert.ok(empty.tables.every(table => !table.present));
  assert.deepEqual(empty.rpc, []);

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
  await db.exec(await read(path.join(__dirname, 'fixtures', 'orders-reference.sql')));
  for (const file of files) await db.exec(await read(path.join(migrationDir, file)));

  const full = await inventory();
  assert.ok(full.tables.every(table => table.present));
  const table = name => full.tables.find(row => row.table === name);
  assert.equal(table('public.orders').rls_enabled, true);
  assert.equal(table('public.orders').columns.find(column => column.column === 'id').type, 'uuid');
  assert.ok(table('public.orders').policies.some(policy => policy.cmd === 'UPDATE' && policy.with_check));
  assert.equal(table('public.equipment').client_privileges.authenticated.truncate, false);
  assert.equal(table('crm_meter_private.guards').client_privileges.authenticated.schema_usage, false);
  assert.equal(table('public.crm_order_payments').client_privileges.authenticated.insert, false);
  assert.ok(table('public.equipment_order_links').triggers.length > 0);
  for (const name of ['crm_record_order_payment', 'crm_void_order_payment', 'crm_meter_confirm', 'crm_create_order_for_machine']) {
    const rpc = full.rpc.find(row => row.proname === name);
    assert.deepEqual(rpc.execute, {anon: false, authenticated: true}, name);
  }
});
