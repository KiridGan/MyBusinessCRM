// No external connections. A private Unix socket, synthetic Auth and an empty restore DB.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto'),{Client}=require('pg');
const {archive,pg}=require('../scripts/crm-archive.cjs');
const {compile,read,history}=require('../scripts/schema-plan.cjs');
const countsSQL=fs.readFileSync(path.join(__dirname,'../docs/preflight-upgrade-counts.sql'),'utf8');
async function counts(c){
  const result=await c.query(countsSQL);
  return result.find(r=>r.command==='SELECT').rows[0];
}
require('../schedule-core.js');require('../finance-core.js');require('../payments-core.js');
const A=randomUUID(),B=randomUUID(),order=randomUUID(),machine=randomUUID(),request=randomUUID();
const dir=fs.mkdtempSync('/tmp/crm-pg-'),cluster=path.join(dir,'data');
const conns=[];
async function connect(database){
  const c=new Client({host:dir,port:5432,database,user:'postgres',ssl:false,statement_timeout:20000});
  await c.connect(); conns.push(c);return c;
}
async function scalar(c,sql,args=[]){return Object.values((await c.query(sql,args)).rows[0])[0];}
async function actor(c,uid){
  await c.query('reset role');
  await c.query("select set_config('request.jwt.claim.sub',$1,false)",[uid||'']);
  await c.query(uid?'set role authenticated':'set role anon');
}
async function auth(c){
  await c.query(`create schema auth;create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to anon,authenticated;`);
  await c.query('insert into auth.users values($1),($2)',[A,B]);
}
async function auditedSchema(c){
  await c.query(`alter default privileges in schema public grant all on tables to anon,authenticated;
    alter default privileges in schema public grant all on sequences to anon,authenticated;
    alter default privileges in schema public grant execute on functions to anon,authenticated;
    create table orders(id uuid primary key,created_at timestamptz not null default now(),user_id uuid default auth.uid(),
      client_name text default 'NULL', phone text default 'NULL', order_date date, address text default 'NULL',
      work_type text default 'NULL',equipment text default 'NULL',amount numeric default 0,expenses numeric default 0,
      status text not null default 'Новая заявка',comment text default 'NULL');
    alter table orders enable row level security;
    create policy r on orders for select to authenticated using ((select auth.uid())=user_id);
    create policy i on orders for insert to authenticated with check ((select auth.uid())=user_id);
    create policy u on orders for update to authenticated using ((select auth.uid())=user_id) with check ((select auth.uid())=user_id);
    create policy d on orders for delete to authenticated using ((select auth.uid())=user_id);`);
  for(const file of history)await c.query(read('migrations/'+file));
  await c.query(`grant all on equipment_order_links,equipment_expenses,order_contractors,equipment to anon,authenticated;
     revoke insert,update,select,delete on equipment_order_links,equipment_expenses,order_contractors,equipment from anon;
     revoke delete on equipment from authenticated;`);
}
async function seed(c){
  await actor(c,A);
  await c.query("insert into orders(id,client_name,order_date,amount,expenses) values($1,'Тест',date '2026-01-10',100.01,10)",[order]);
  await c.query("insert into equipment(id,name,meter_kind) values($1,'Тест','km')",[machine]);
  await c.query("select crm_meter_confirm($1,'activation',0,0,'Старт',$2)",[machine,randomUUID()]);
  await c.query("insert into equipment_order_links(order_id,equipment_id,work_distance,work_hours) values($1,$2,13.50,5)",[order,machine]);
  await c.query("insert into equipment_expenses(equipment_id,expense_date,category,amount,accounting_mode,order_id) values($1,'2026-01-10','ТО',3.01,'in_order',$2)",[machine,order]);
  await c.query("insert into order_contractors(order_id,equipment_name,contractor_name,hours,hourly_rate) values($1,'Тест','Тест',1.01,0.50)",[order]);
  await c.query("update orders set status='Выполнен' where id=$1",[order]);
  await c.query("select crm_record_order_payment($1,$2,'receipt','2026-01-10',30.01,'cash','')",[order,request]);
  const duplicate=await scalar(c,"select crm_record_order_payment($1,$2,'receipt','2026-01-10',1,'cash','')",[order,randomUUID()]);
  await c.query("select crm_void_order_payment($1,'Тест')",[duplicate]);
  await actor(c,B);
  await c.query("insert into orders(id,client_name,order_date,amount) values($1,'Б','2026-02-01',5)",[randomUUID()]);
  await c.query('reset role');
}
const tables=['orders','equipment','equipment_expenses','equipment_order_links','order_contractors',
  'equipment_meter_accounts','equipment_meter_entries','equipment_meter_events','crm_order_payments',
  'crm_order_payment_voids','crm_meter_private.guards','crm_payments_private.order_balance','crm_equipment_private.order_budgets'];
async function rows(c,omitRevision=false){
  const result={};
  for(const name of tables){
    const value="to_jsonb(t)"+(omitRevision?"-'crm_revision'":"");
    result[name]=await scalar(c,'select jsonb_agg('+value+' order by ('+value+')::text)::text from '+name+' t');
    assert.ok(result[name],name);
  }
  result.sequence=await scalar(c,'select last_value from equipment_meter_events_sequence_seq');
  return result;
}
const denied=promise=>assert.rejects(promise,{code:'42501'});
// Only the disposable pre-upgrade restore receives inconsistent synthetic rows.
async function preflightNegatives(c){
  await c.query(`create role limited_preflight nologin;
    grant usage on schema public,auth,crm_equipment_private,crm_payments_private,crm_meter_private to limited_preflight;
    grant select on all tables in schema public,auth,crm_equipment_private,crm_payments_private,crm_meter_private to limited_preflight;
    set role limited_preflight`);
  assert.equal((await counts(c)).visibility_errors,'13');
  await c.query('reset role');
  await c.query("update orders set order_date=date '10000-01-01',client_name=$1 where id=$2",['\t\u00a0',order]);
  await c.query("update equipment_meter_accounts set base_sum='NaN'");
  await c.query('update equipment_meter_events set user_id=$1 where event_type=\'activation\'',[B]);
  await c.query('update equipment_meter_entries set contribution=0');
  const check=await counts(c);
  for(const name of ['blank_client_names','invalid_client_dates','special_numbers','meter_event_owner_errors','meter_entry_errors']){
    assert.equal(check[name],'1',name);
  }
  await c.query('update equipment_meter_entries set historical_excluded=true');
  assert.equal((await counts(c)).meter_entry_errors,'0');
  await c.query('update equipment_meter_entries set user_id=$1',[B]);
  assert.equal((await counts(c)).meter_entry_errors,'1');
}
async function access(c){
  await actor(c,null);
  for(const t of tables){
    await denied(c.query('select * from '+t));
    await denied(c.query('delete from '+t+' where false'));
  }
  await denied(c.query('select crm_finance_snapshot()'));
  await denied(c.query('select crm_meter_snapshot()'));
  await denied(c.query('insert into orders(id) values(gen_random_uuid())'));
  await actor(c,B);
  for(const t of tables.slice(1,10))assert.equal(await scalar(c,'select count(*)::int from '+t),0,t);
  assert.equal(await scalar(c,'select count(*)::int from orders'),1);
  assert.equal((await c.query('delete from orders where id=$1',[order])).rowCount,0);
  assert.equal((await c.query('update orders set amount=0 where id=$1',[order])).rowCount,0);
  await denied(c.query('update orders set user_id=$1',[A]));
  await denied(c.query("select crm_record_order_payment($1,$2,'receipt','2026-01-10',1,'cash','')",[order,randomUUID()]));
  await denied(c.query("select crm_meter_confirm($1,'correction',0,1,'Тест',$2)",[machine,randomUUID()]));
  await denied(c.query('select crm_delete_order_with_meter($1)',[order]));
  assert.equal((await scalar(c,'select crm_finance_snapshot()')).orders[0].user_id,B);
  await actor(c,A);
  await denied(c.query('select * from crm_payments_private.order_balance'));
  await denied(c.query('select last_value from equipment_meter_events_sequence_seq'));
  await denied(c.query('delete from crm_order_payments where false'));
  const snap=await scalar(c,'select crm_finance_snapshot()');
  assert.equal(snap.orders.length,1);assert.equal(snap.payments.length,2);
  assert.equal(CRMFinanceCore.summarize(snap).totals.profit,8950n);
  assert.equal(CRMPaymentsCore.summarize(snap.orders,snap.payments).completedDue,7000n);
  assert.equal((await scalar(c,'select crm_meter_snapshot()')).machines[0].current_value,13.5);
  await c.query("select crm_record_order_payment($1,$2,'receipt','2026-01-10',30.01,'cash','')",[order,request]);
  assert.equal(await scalar(c,'select count(*)::int from crm_order_payments'),2);
  await c.query('reset role');
  for(const role of ['anon','authenticated'])for(const t of tables){
    assert.equal(await scalar(c,"select has_table_privilege($1::name,$2::text,'TRIGGER,REFERENCES,TRUNCATE')",[role,t]),false);
  }
}
async function parallelReports(reader){
  const writer=await connect('crm_source');
  await actor(reader,A);await actor(writer,A);
  const readReport=async()=>{
    const report=await scalar(reader,'select crm_finance_snapshot()');
    const profit=CRMFinanceCore.summarize(report).totals.profit;
    const due=CRMPaymentsCore.summarize(report.orders,report.payments).completedDue;
    assert.equal(due,7000n); // Price and receipt change by the same amount.
    return profit;
  };
  const rev=await scalar(reader,'select crm_revision from orders where id=$1',[order]);
  await writer.query('begin');
  await writer.query('update orders set amount=amount+10 where id=$1 and crm_revision=$2',[order,rev]);
  await writer.query("select crm_record_order_payment($1,$2,'receipt','2026-01-10',10,'cash','')",[order,randomUUID()]);
  assert.equal(await readReport(),8950n);
  const [during]=await Promise.all([readReport(),writer.query('commit')]);
  assert.ok([8950n,9950n].includes(during));
  assert.equal(await readReport(),9950n);
  assert.equal((await reader.query('update orders set amount=1 where id=$1 and crm_revision=$2',[order,rev])).rowCount,0);
  await assert.rejects(reader.query('select crm_delete_order_at_revision($1,$2)',[order,rev]),{code:'P0001'});
  const current=await scalar(reader,'select crm_revision from orders where id=$1',[order]);
  const restricted=err=>['23001','23503'].includes(err.code);
  await assert.rejects(reader.query('select crm_delete_order_at_revision($1,$2)',[order,current]),restricted);
  assert.equal(await scalar(reader,'select crm_revision from orders where id=$1',[order]),current);
  assert.equal((await scalar(reader,'select crm_meter_snapshot()')).machines[0].current_value,13.5);
  const insert="insert into orders(client_name,order_date) values('Тест',date '2026-01-10') returning id,crm_revision";
  const free=(await reader.query(insert)).rows[0];
  assert.equal(await scalar(reader,'select crm_delete_order_at_revision($1,$2)',[free.id,free.crm_revision]),free.id);
  const paid=(await reader.query(insert)).rows[0];
  await reader.query("select crm_record_order_payment($1,$2,'receipt','2026-01-10',1,'cash','')",[paid.id,randomUUID()]);
  await assert.rejects(reader.query('select crm_delete_order_at_revision($1,$2)',[paid.id,paid.crm_revision]),restricted);
  await reader.query('reset role');
}
async function main(){
  pg('initdb',['-D',cluster,'--locale=C','-E','UTF8','-U','postgres','--auth-local=trust','--auth-host=reject']);
  pg('pg_ctl',['-D',cluster,'-l',path.join(dir,'pg.log'),'-o',"-h '' -p 5432 -k "+dir,'-w','start']);
  try{
    const admin=await connect('postgres');
    await admin.query('create role anon;create role authenticated;');
    for(const name of ['crm_source','crm_restore_old','crm_restore_new','crm_fresh'])await admin.query('create database '+name);
    const c=await connect('crm_source'),old=await connect('crm_restore_old'),restored=await connect('crm_restore_new'),fresh=await connect('crm_fresh');
    for(const db of [c,old,restored,fresh])await auth(db);
    await auditedSchema(c);await seed(c);
    const check=await counts(c);
    assert.equal(check.review_text_null,'2');
    for(const [name,value] of Object.entries(check))if(name!=='review_text_null')assert.equal(value,'0',name);
    const original=await rows(c,true);
    const before=path.join(dir,'before'),after=path.join(dir,'after');
    archive('backup',dir,'crm_source',before);
    archive('restore',dir,'crm_restore_old',before);
    assert.deepEqual(await rows(old,true),original);
    assert.throws(()=>archive('restore',dir,'crm_restore_old',before),/empty/);
    await preflightNegatives(old);
    const plan=compile('upgrade');
    await c.query('update orders set user_id=null where user_id=$1',[B]);
    assert.equal((await counts(c)).incompatible_orders,'1');
    await assert.rejects(c.query(plan),{code:'23514'});await c.query('rollback');
    assert.equal(await scalar(c,"select to_regprocedure('crm_delete_order_at_revision(uuid,uuid)') is null"),true);
    await c.query('update orders set user_id=$1 where user_id is null',[B]);
    // Inherited access must cause a full rollback, including the earlier migrations.
    await c.query('create role fixture_reader;grant truncate on orders to fixture_reader;grant fixture_reader to anon');
    await assert.rejects(c.query(plan),{code:'55000'});await c.query('rollback');
    assert.equal(await scalar(c,"select to_regprocedure('crm_finance_snapshot()') is null"),true);
    await c.query('revoke fixture_reader from anon');
    await c.query(plan);
    assert.deepEqual(await rows(c,true),original);
    await access(c);
    await assert.rejects(c.query(plan),{code:'55000'});await c.query('rollback');
    const defaults=read('bootstrap/20261214120000_creator_defaults.sql');
    await assert.rejects(c.query(defaults),{code:'55000'});await c.query('rollback');
    await c.query("set crm.reviewed_creator='postgres'");
    await c.query(defaults);
    await c.query('begin');
    await c.query("create table future_table(id integer);create sequence future_seq;create function future_fn() returns int language sql as 'select 1'");
    assert.equal(await scalar(c,"select has_table_privilege('anon','future_table','SELECT') or has_sequence_privilege('authenticated','future_seq','USAGE') or has_function_privilege('anon','future_fn()','EXECUTE')"),false);
    await c.query('rollback');
    const saved=await rows(c);
    archive('backup',dir,'crm_source',after);
    archive('restore',dir,'crm_restore_new',after);
    assert.deepEqual(await rows(restored),saved);
    assert.deepEqual(await counts(restored),check);
    await access(restored);
    await parallelReports(c);
    fs.appendFileSync(path.join(after,'crm.dump'),'invalid');
    assert.throws(()=>archive('restore',dir,'crm_restore_new',after),/integrity/);
    await fresh.query(compile('fresh'));await seed(fresh);await access(fresh);
    await fresh.query('create policy accidental on orders for all to authenticated using(true) with check(true)');
    await access(fresh);
    console.log('PASS native PostgreSQL '+await scalar(admin,'show server_version')+' fresh + atomic upgrade, 13 populated tables, two archive restores, preflight negatives, inherited rights rollback, ACL/RLS A/B/anon, concurrent reports, stale edits, payments and km');
    await admin.query('create database crm_acceptance');
    const trial=await connect('crm_acceptance');
    const {ownerChecks,restrictedInstaller,balanceChecks}=require('./fixtures/revision-api.cjs');
    const stage=compile('hardening');
    await restored.query('create role inherited_editor;grant update(comment) on public.orders to inherited_editor;grant inherited_editor to authenticated');
    await assert.rejects(restored.query(stage),{code:'55000'});
    await restored.query('rollback;revoke inherited_editor from authenticated');
    assert.equal(await scalar(restored,"select to_regrole('crm_revision_writer') is null"),true);
    await restored.query('create policy hold_updates on orders as restrictive for update to authenticated using(false)');
    await restrictedInstaller(restored);
    await restored.query(stage.replace(/commit;\s*$/,''));
    await actor(restored,A);
    assert.deepEqual(await scalar(restored,"select public.crm_write_at_revision('orders',id,null,crm_revision,'update','{\"amount\":1}') from public.orders limit 1"),[]);
    await restored.query('rollback;reset role');
    await auth(trial);await trial.query(compile('fresh-secure'));
    await require('./fixtures/acceptance-sql.cjs')(connect,actor,A,B);
    const secure=path.join(dir,'secured');
    await admin.query('create database crm_restore_secure');
    const copy=await connect('crm_restore_secure');
    await auth(copy);
    archive('backup',dir,'crm_acceptance',secure);
    // Simulate a clean target cluster where the archive's original role is absent.
    // The source database retains its role OID. No API credentials are copied.
    await admin.query('alter role crm_revision_writer rename to source_writer');
    assert.throws(()=>archive('restore',dir,'crm_restore_secure',secure),/pg_restore failed/);
    await copy.query(`create role crm_revision_writer nologin noinherit nobypassrls;
      grant authenticated to crm_revision_writer with inherit true, set false;
      grant usage on schema public to crm_revision_writer`);
    archive('restore',dir,'crm_restore_secure',secure);
    assert.deepEqual(await rows(copy),await rows(trial));
    await ownerChecks(copy,actor,A,B);
    await balanceChecks(copy,await connect('crm_restore_secure'),actor,A);
    console.log('PASS compact balance vs snapshot: full refund, void, zero, excess, cancelled, concurrent price and payment');
    console.log('PASS restricted installer, inherited column rollback, restrictive policy, restored definer owners, stale/foreign edits, direct DML denied on 5 tables');
    if(process.argv.includes('--finance-scale')||process.argv.includes('--finance-pilot')){
      await admin.query('create database crm_scale');
      const scale=await connect('crm_scale');
      await auth(scale);
      await scale.query(compile('fresh'));
      await scale.query(read(require('../scripts/schema-plan.cjs').hardening[1]));
      await require('./finance-scale.cjs')(scale,actor,A,B);
    }
  }finally{
    await Promise.all(conns.map(c=>c.end()));
    pg('pg_ctl',['-D',cluster,'-m','fast','-w','stop']);
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e.message,e.code,e.stack?.split('\n').slice(1,4));process.exitCode=1;});
