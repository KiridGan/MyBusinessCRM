// Starts an isolated native PostgreSQL, never accepts a production database URL.
// Two real backend connections race under RC, RR and SERIALIZABLE.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto');
const A='11111111-1111-4111-a111-111111111111';
async function freePort(){const server=net.createServer();await new Promise((r,j)=>server.once('error',j).listen(0,'127.0.0.1',r));const port=server.address().port;await new Promise(r=>server.close(r));return port}
(async()=>{const {default:EmbeddedPostgres}=await import('embedded-postgres');const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crm-equipment-pg-'));let started=false;const errors=[];const server=new EmbeddedPostgres({databaseDir:path.join(dir,'db'),port:await freePort(),user:'postgres',password:crypto.randomUUID(),persistent:false,postgresFlags:['-h','127.0.0.1','-k',dir],onLog:()=>{},onError:e=>errors.push(String(e))});let admin;const clients=[];try{
await server.initialise();await server.start();started=true;admin=server.getPgClient();await admin.connect();
await admin.query(`create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key);insert into auth.users values('${A}');create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon;
create table public.orders(id uuid primary key,user_id uuid not null references auth.users,created_at timestamptz not null default now(),client_name text,phone text,order_date date,address text,work_type text,equipment text,amount numeric,expenses numeric,status text,comment text);
alter table public.orders enable row level security;create policy orders_owner on public.orders for all to authenticated using(auth.uid()=user_id) with check(auth.uid()=user_id);grant select,insert,update,delete on public.orders to authenticated;`);
await admin.query('alter default privileges grant all on tables to anon,authenticated;alter default privileges grant execute on functions to anon,authenticated');const beforePolicies=(await admin.query("select * from pg_policies where tablename='orders'")).rows;await admin.query(await fs.readFile(path.join(__dirname,'../supabase/migrations/20261028_equipment.sql'),'utf8'));await admin.query(await fs.readFile(path.join(__dirname,'../supabase/migrations/20261031_fleet_participation.sql'),'utf8'));assert.deepEqual((await admin.query("select * from pg_policies where tablename='orders'")).rows,beforePolicies);
async function client(){const c=server.getPgClient();await c.connect();clients.push(c);await c.query(`set role authenticated;set statement_timeout='8s';set lock_timeout='6s';`);await c.query("select set_config('request.jwt.claim.sub',$1,false)",[A]);return c}
const x=await client(),y=await client();const pid=(await y.query('select pg_backend_pid() pid')).rows[0].pid;
async function fixture(budget=100){const order=crypto.randomUUID(),m1=crypto.randomUUID(),m2=crypto.randomUUID();await admin.query('insert into orders(id,user_id,expenses) values($1,$2,$3)',[order,A,budget]);await admin.query('insert into equipment(id,user_id,name) values($1,$3,$4),($2,$3,$5)',[m1,m2,A,'Машина 1','Машина 2']);await admin.query('insert into equipment_order_links(order_id,equipment_id,user_id) values($1,$2,$4),($1,$3,$4)',[order,m1,m2,A]);return {order,m1,m2}}
function expense(f,amount,m=f.m1){return {text:"insert into equipment_expenses(id,user_id,equipment_id,expense_date,category,amount,accounting_mode,order_id) values($1,$2,$3,'2026-10-28','Ремонт',$4,'in_order',$5) returning id",values:[crypto.randomUUID(),A,m,amount,f.order]}}
const header=(f,n)=>({text:'update orders set expenses=$1 where id=$2',values:[n,f.order]});
async function invariant(f){const r=(await admin.query(`select o.expenses::text budget,b.budget::text mirror,b.allocated::text allocated,((select coalesce(sum(e.amount),0) from equipment_expenses e where e.order_id=o.id and e.accounting_mode='in_order')+(select coalesce(sum(c.amount),0) from order_contractors c where c.order_id=o.id and c.accounting_mode='in_order'))::text actual from orders o left join crm_equipment_private.order_budgets b on b.order_id=o.id where o.id=$1`,[f.order])).rows[0];assert.ok(Number(r.actual)<=Number(r.budget));if(r.allocated!==null){assert.equal(Number(r.allocated),Number(r.actual));assert.equal(Number(r.mirror),Number(r.budget))}return r}
async function lockWait(pending){const deadline=Date.now()+5000;while(Date.now()<deadline){const r=await admin.query('select wait_event_type from pg_stat_activity where pid=$1',[pid]);if(r.rows[0]?.wait_event_type==='Lock')return;if(pending.done)throw Error('Follower did not wait on the serialization lock: '+pending.result?.error?.code);await new Promise(r=>setTimeout(r,10))}throw Error('No lock wait observed')}
let cases=0;
async function race(level,first,second,expected,{rollback=false}={}){await x.query('begin isolation level '+level);await y.query('begin isolation level '+level);await y.query('select count(*) from orders');await x.query(first);const state={done:false};const result=y.query(second).then(data=>({data}),error=>({error})).then(r=>{state.done=true;state.result=r;return r});await lockWait(state);await x.query(rollback?'rollback':'commit');const r=await result;if(expected==='ok'||expected==='stale'){assert.ok(!r.error,r.error?.message);if(expected==='stale')assert.equal(r.data.rowCount,0);await y.query('commit')}else{assert.ok(r.error,'Race incorrectly committed both writes');assert.equal(r.error.code,expected);await y.query('rollback')}cases++}
for(const level of ['read committed','repeatable read','serializable']){
let f=await fixture();await race(level,expense(f,80),header(f,50),level==='read committed'?'23514':'40001');assert.equal(Number((await invariant(f)).actual),80);
f=await fixture();await race(level,header(f,50),expense(f,80,f.m2),level==='read committed'?'23514':'40001');assert.equal(Number((await invariant(f)).actual),0);
f=await fixture();await race(level,expense(f,60),expense(f,60,f.m2),level==='read committed'?'23514':'40001');assert.equal(Number((await invariant(f)).actual),60);
f=await fixture();const existing=await admin.query(expense(f,40));const update={text:'update equipment_expenses set amount=80 where id=$1',values:[existing.rows[0].id]};await race(level,header(f,60),update,level==='read committed'?'23514':'40001');assert.equal(Number((await invariant(f)).actual),40);
}
// Successful serialization and rollback must release the exact reservation.
let f=await fixture();await race('read committed',expense(f,40),expense(f,50,f.m2),'ok');assert.equal(Number((await invariant(f)).actual),90);
f=await fixture();await race('read committed',expense(f,80),header(f,50),'ok',{rollback:true});assert.equal(Number((await invariant(f)).actual),0);
f=await fixture();const row=(await admin.query(expense(f,60))).rows[0];await race('read committed',{text:'delete from equipment_expenses where id=$1',values:[row.id]},header(f,0),'ok');assert.equal(Number((await invariant(f)).actual),0);
// RR transaction with an old snapshot must not miss a freshly created ledger.
f=await fixture();await y.query('begin isolation level repeatable read');await y.query('select count(*) from crm_equipment_private.order_budgets').catch(()=>{});await y.query('rollback'); // Direct access is intentionally forbidden.
await y.query('begin isolation level repeatable read');await y.query('select count(*) from equipment_expenses');await x.query(expense(f,80));const stale=await y.query(header(f,50)).then(()=>null,e=>e);assert.equal(stale?.code,'40001');await y.query('rollback');await invariant(f);cases++;
// Moving/switching a detail updates both counters atomically; failed move rolls back both.
const source=await fixture(),dest=await fixture();await admin.query('insert into equipment_order_links(order_id,equipment_id,user_id) values($1,$2,$3)',[dest.order,source.m1,A]);const detail=(await x.query(expense(source,70))).rows[0];await x.query(expense(dest,40));const failedMove=await x.query('update equipment_expenses set order_id=$1 where id=$2',[dest.order,detail.id]).then(()=>null,e=>e);assert.equal(failedMove?.code,'23514');assert.equal(Number((await invariant(source)).actual),70);assert.equal(Number((await invariant(dest)).actual),40);await x.query(header(dest,120));await x.query('update equipment_expenses set order_id=$1 where id=$2',[dest.order,detail.id]);assert.equal(Number((await invariant(source)).actual),0);assert.equal(Number((await invariant(dest)).actual),110);await x.query("update equipment_expenses set accounting_mode='additional',order_id=null where id=$1",[detail.id]);assert.equal(Number((await invariant(dest)).actual),40);cases++;
// Contractor generated amounts share the exact same serialized budget as journal details.
function contractor(f,amount){return {text:"insert into order_contractors(id,user_id,order_id,equipment_name,contractor_name,pricing_mode,hours,hourly_rate,accounting_mode) values($1,$2,$3,'Привлечённая машина','Подрядчик','hourly',1,$4,'in_order') returning id,amount",values:[crypto.randomUUID(),A,f.order,amount]}}
for(const level of ['read committed','repeatable read','serializable']){
 let f=await fixture();await race(level,expense(f,60),contractor(f,60),level==='read committed'?'23514':'40001');await invariant(f);
 f=await fixture();await race(level,contractor(f,80),header(f,50),level==='read committed'?'23514':'40001');await invariant(f);
 f=await fixture();await race(level,header(f,50),contractor(f,80),level==='read committed'?'23514':'40001');await invariant(f);
 f=await fixture();const c=(await x.query(contractor(f,40))).rows[0];await race(level,header(f,60),{text:'update order_contractors set hourly_rate=80 where id=$1',values:[c.id]},level==='read committed'?'23514':'40001');await invariant(f);
}
f=await fixture();const c=(await x.query(contractor(f,60))).rows[0];await race('read committed',{text:"update order_contractors set accounting_mode='additional' where id=$1",values:[c.id]},header(f,0),'ok');assert.equal(Number((await invariant(f)).actual),0);
const decimal=(await x.query({text:"insert into order_contractors(user_id,order_id,equipment_name,contractor_name,hours,hourly_rate) values($1,$2,'Модель','Контрагент',1.01,0.50) returning amount",values:[A,f.order]})).rows[0];assert.equal(Number(decimal.amount),0.51);
// Physical machine deletion is no longer available to the authenticated API role.
const cannotDelete=await x.query('delete from equipment where id=$1',[f.m1]).then(()=>null,e=>e);assert.equal(cannotDelete?.code,'42501');
// No ordinary API role can forge/reset the counter or call trigger functions directly.
for(const q of ["truncate public.equipment","select * from crm_equipment_private.order_budgets","update crm_equipment_private.order_budgets set allocated=0","select public.crm_equipment_check_expense()"]){const e=await x.query(q).then(()=>null,e=>e);assert.equal(e?.code,'42501')}
for(const file of ['20261102_equipment_usage.sql','20261203_order_payments.sql','20261203_payment_voids.sql','20261210090000_edit_revisions.sql','20261210120000_crm_data_integrity.sql']){
  await admin.query(await fs.readFile(path.join(__dirname,'../supabase/migrations',file),'utf8'));
}
const orderRevision=async id=>(await admin.query('select crm_revision from orders where id=$1',[id])).rows[0].crm_revision;
f=await fixture();
let expected=await orderRevision(f.order);
const edit=(comment,revision)=>({
  text:'update orders set comment=$1 where id=$2 and crm_revision=$3 returning crm_revision',
  values:[comment,f.order,revision]
});
await race('read committed',edit('Сохранённая версия',expected),edit('Устаревший черновик',expected),'stale');
assert.equal((await admin.query('select comment from orders where id=$1',[f.order])).rows[0].comment,'Сохранённая версия');
expected=await orderRevision(f.order);
await race('read committed',edit('Отменённая транзакция',expected),edit('Повтор после отката',expected),'ok',{rollback:true});
assert.equal((await admin.query('select comment from orders where id=$1',[f.order])).rows[0].comment,'Повтор после отката');

expected=await orderRevision(f.order);
await race('read committed',
  {text:'update equipment_order_links set work_hours=7 where order_id=$1 and equipment_id=$2',values:[f.order,f.m1]},
  {text:'select crm_delete_order_at_revision($1,$2)',values:[f.order,expected]},'P0001');
assert.equal((await admin.query('select work_hours::int as hours from equipment_order_links where order_id=$1 and equipment_id=$2',[f.order,f.m1])).rows[0].hours,7);
await x.query('select crm_delete_order_at_revision($1,$2)',[f.order,await orderRevision(f.order)]);
assert.equal((await admin.query('select count(*)::int as n from equipment_order_links where order_id=$1',[f.order])).rows[0].n,0);

const parked=await fixture(),target=await fixture();
await race('read committed',
  {text:'update equipment set archived_at=now() where id=$1',values:[parked.m1]},
  {text:'insert into equipment_order_links(order_id,equipment_id,user_id) values($1,$2,$3)',values:[target.order,parked.m1,A]},'23514');
console.log('PASS native revisions: two concurrent editors, writer rollback, stale deletion after link change, and archive versus new assignment.');
function payment(order,kind,amount){
  return {
    text:"select crm_record_order_payment($1,$2,$3,date '2025-12-01',$4,'cash','Проверка') as id",
    values:[order,crypto.randomUUID(),kind,amount]
  };
}
async function checkJournal(order,expectedCount,expectedAmount){
  const {rows}=await admin.query(`
    select b.net_amount::text as balance,count(*)::int as records,
      sum(case when v.payment_id is not null then 0 when p.kind='refund' then -p.amount else p.amount end)::numeric(18,2)::text as actual
    from crm_payments_private.order_balance b join crm_order_payments p using (order_id)
    left join crm_order_payment_voids v on v.payment_id=p.id
    where b.order_id=$1 group by b.net_amount`,[order]);
  assert.deepEqual(rows,[{balance:expectedAmount,records:expectedCount,actual:expectedAmount}]);
}
const paid=(await fixture()).order, receipt=payment(paid,'receipt','100.01');
await race('read committed',receipt,receipt,'ok');
await checkJournal(paid,1,'100.01');
await race('read committed',payment(paid,'refund','60.01'),payment(paid,'refund','40.01'),'23514');
await checkJournal(paid,2,'40.00');
await race('read committed',payment(paid,'refund','38.99'),payment(paid,'refund','40.00'),'ok',{rollback:true});
await checkJournal(paid,3,'0.00');
for(const voidFirst of [true,false]){
  const order=(await fixture()).order;
  const record=(await x.query(payment(order,'receipt','50.01'))).rows[0];
  const correction={text:"select crm_void_order_payment($1,'Повтор')",values:[record.id]};
  const refund=payment(order,'refund','50.00');
  await race('read committed',voidFirst?correction:refund,voidFirst?refund:correction,'23514');
  await checkJournal(order,voidFirst?1:2,voidFirst?'0.00':'0.01');
}
console.log('PASS native payments: duplicate receipt, conflicting refunds, rollback, correction versus refund in both orders.');
const version=(await admin.query('show server_version')).rows[0].server_version;console.log(`PASS native PostgreSQL ${version}: ${cases} two-connection races/move scenarios, RC/RR/SERIALIZABLE, both operation orders, budget increases/decreases, two machines, rollback/delete, stale first-ledger snapshot, private-ledger protection; committed SUM(in_order) never exceeds orders.expenses.`);
}finally{await Promise.all(clients.map(c=>c.end().catch(()=>{})));if(admin)await admin.end().catch(()=>{});if(started)await server.stop();await fs.rm(dir,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
