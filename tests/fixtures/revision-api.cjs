// Run on a populated, isolated restore. The helper is deliberately independent of PostgREST.
const assert=require('node:assert/strict');
require('../../cloud.js');
const {randomUUID}=require('node:crypto');
const editable=['orders','equipment','equipment_expenses','order_contractors','equipment_order_links'];
const rpc='select public.crm_write_at_revision($1,$2,$3,$4,$5,$6) as result';
async function ownerChecks(db,actor,A,B){
  const one=async(sql,params=[])=>(await db.query(sql,params)).rows[0];
  const writer=await one(`select rolcanlogin,rolbypassrls,rolsuper,
    pg_has_role('authenticated',oid,'MEMBER') api_member,
    pg_has_role('anon',oid,'MEMBER') anon_member,
    has_schema_privilege(oid,'public','CREATE') can_create
    from pg_roles where rolname='crm_revision_writer'`);
  assert.ok(writer&&Object.values(writer).every(v=>v===false));
  assert.equal((await one(`select count(*)::int as n from pg_proc where proowner='crm_revision_writer'::regrole
    and prosecdef and pronamespace='public'::regnamespace and not has_function_privilege('anon',oid,'EXECUTE')
    and proconfig @> array['search_path=pg_catalog, pg_temp']`)).n,5);
  await actor(db,A);
  const items=[];
  const client={rpc:async(name,p)=>{
    assert.equal(name,'crm_write_at_revision');
    return {data:(await one(rpc,[p.p_table,p.p_id,p.p_equipment_id,p.p_expected_revision,p.p_action,p.p_changes])).result};
  }};
  const adapter=CRMEquipmentCore.create({client});
  for(const [index,patch] of [{comment:'Updated'},{notes:'New note'},{description:'Service'},
    {hours:2},{work_hours:2}].entries()){
    const table=editable[index];
    const row=await one('select * from public.'+table+' limit 1');
    assert.equal(row.user_id,A);
    const link=table==='equipment_order_links';
    const args=[table,link?row.order_id:row.id,link?row.equipment_id:null,row.crm_revision,'update',patch];
    items.push(args);
    const denied={code:'42501'};
    await assert.rejects(db.query('update public.'+table+' set crm_revision=gen_random_uuid()'),denied);
    await assert.rejects(db.query('delete from public.'+table),denied);
    await actor(db,null);
    await assert.rejects(db.query(rpc,args),denied);
    await actor(db,B);
    assert.deepEqual((await one(rpc,args)).result,[]);
    if(index>=2)assert.deepEqual((await one(rpc,[...args.slice(0,4),'delete',{}])).result,[]);
    await actor(db,A);
    for(const bad of [{user_id:B},{id:randomUUID()},{crm_revision:randomUUID()},{created_at:null},{}]){
      await assert.rejects(db.query(rpc,[...args.slice(0,5),bad]),{code:'22023'});
    }
    const saved=index===0?(await one(rpc,args)).result[0]:await adapter.save(table,{...row,...patch},row);
    assert.equal(saved.user_id,A);
    assert.notEqual(saved.crm_revision,row.crm_revision);
    assert.deepEqual((await one(rpc,args)).result,[]);
    args[3]=saved.crm_revision;
  }
  await assert.rejects(db.query("insert into orders(id,client_name,order_date) values ($1,'Replay',current_date) on conflict(id) do update set amount=1",[items[0][1]]),{code:'42501'});
  for(const [i,args] of items.entries()){
    const del=[...args.slice(0,4),'delete',{}];
    if(i<2)await assert.rejects(db.query(rpc,del),{code:'22023'});
    else{
      const original=await one('select * from public.'+args[0]+' where crm_revision=$1',[args[3]]);
      await adapter.remove(args[0],original);
      assert.deepEqual((await one(rpc,del)).result,[]);
    }
  }
  // After first success even a schema cache miss must not issue a direct write.
  client.rpc=async()=>({error:{code:'PGRST202'}});
  await assert.rejects(adapter.remove('order_contractors',{id:items[3][1],user_id:A,crm_revision:items[3][3]}),{code:'PGRST202'});
  await db.query('reset role');
}

async function restrictedInstaller(db){
  // Supabase's postgres can administer authenticated, but cannot delegate auth schema usage.
  await db.query(`create role crm_installer nologin createrole;
    grant authenticated to crm_installer with admin true, inherit false;
    grant usage on schema auth to crm_installer;
    alter schema public owner to crm_installer;
    alter function public.crm_delete_order_at_revision(uuid,uuid) owner to crm_installer;
    alter function public.crm_create_order_for_machine(jsonb,uuid) owner to crm_installer;
    alter function public.crm_touch_order_from_link() owner to crm_installer;
    alter function public.crm_check_machine_assignment() owner to crm_installer;`);
  for(const name of editable)await db.query('alter table public.'+name+' owner to crm_installer');
  await db.query('set role crm_installer');
}
// Compare the optimised card with the existing JS rules on the exact same MVCC snapshot.
async function balanceChecks(reader,writer,actor,A){
  await actor(reader,A);await actor(writer,A);
  async function check(){
    const {rows:[{brief,report}]}=await reader.query('select public.crm_home_balance() brief,public.crm_finance_snapshot() report');
    const cash=CRMPaymentsCore.summarize(report.orders,report.payments);
    assert.deepEqual(brief,{version:1,user_id:A,due_cents:String(cash.completedDue),open_orders:cash.completedOpen,
      unrecorded_cents:String(cash.completedUnrecorded),unchecked:cash.unrecordedCount});
    return cash;
  }
  async function pay(id,kind,amount){
    const {rows:[{payment}]}=await writer.query("select crm_record_order_payment($1,$2,$3,'2026-01-03',$4,'cash','Test') payment",[id,randomUUID(),kind,amount]);
    return payment;
  }
  const {rows}=await writer.query(`insert into orders(client_name,order_date,status,amount)
    values('Partial',date '2026-01-01','Выполнен',10.01),
          ('Reversed',date '2026-01-01','Выполнен',5.01),
          ('Voided',date '2026-01-01','Выполнен',7.02),
          ('Overpaid',date '2026-01-01','Выполнен',8),
          ('Cancelled',date '2026-01-01','Отменён',90),
          ('Zero',date '2026-01-01','Выполнен',0) returning id,crm_revision`);
  await pay(rows[0].id,'receipt','0.01');
  await pay(rows[1].id,'receipt',1);
  await pay(rows[1].id,'refund',1);
  const mistake=await pay(rows[2].id,'receipt',2);
  await writer.query("select crm_void_order_payment($1,'Test')",[mistake]);
  await pay(rows[3].id,'receipt',9);
  await pay(rows[4].id,'receipt',10);
  const before=await check();
  assert.equal(before.completedDue,9001n);
  assert.equal(before.completedUnrecorded,702n);
  await writer.query('begin');
  const {rows:[{result}]}=await writer.query(rpc,['orders',rows[0].id,null,rows[0].crm_revision,'update',{amount:11.01}]);
  assert.equal(result.length,1);
  await pay(rows[0].id,'receipt',1);
  assert.equal((await check()).completedDue,before.completedDue);
  const [during]=await Promise.all([check(),writer.query('commit')]);
  assert.equal(during.completedDue,before.completedDue);
  assert.equal((await check()).completedDue,before.completedDue);
}
module.exports={ownerChecks,restrictedInstaller,balanceChecks};
