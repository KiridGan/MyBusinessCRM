const assert=require('node:assert/strict'),fs=require('node:fs/promises'),{PGlite}=require('@electric-sql/pglite');
const A='11111111-1111-4111-a111-111111111111', B='22222222-2222-4222-a222-222222222222';
const id=n=>'77777777-7777-4777-a777-'+String(n).padStart(12,'0');
(async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create role authenticated; create role anon; create schema auth;
    create table auth.users(id uuid primary key); insert into auth.users values('${A}'),('${B}');
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to anon,authenticated;
    create table public.orders(id uuid primary key,user_id uuid not null references auth.users,
      created_at timestamptz not null default now(), client_name text, phone text, order_date date,
      address text, work_type text, equipment text, amount numeric, expenses numeric, status text, comment text);
    alter table public.orders enable row level security;
    create policy own_order on public.orders for all to authenticated using(auth.uid()=user_id) with check(auth.uid()=user_id);
    grant select,insert,update,delete on public.orders to authenticated;
    alter default privileges grant all on tables to anon,authenticated;
    alter default privileges grant execute on functions to anon,authenticated;`);
  for(const name of ['20261028_equipment','20261031_fleet_participation','20261102_equipment_usage','20261203_order_payments','20261203_payment_voids']){
    await db.exec(await fs.readFile(new URL('../supabase/migrations/'+name+'.sql','file://'+__filename),'utf8'));
  }
  await db.query("insert into orders(id,user_id,client_name,order_date,amount,expenses,status) values($1,$2,'Первый заказ',current_date,10000,0,'Согласован')",[id(1),A]);
  await db.query("insert into equipment(id,user_id,name,hourly_rate,meter_value) values($1,$2,'Rippa',2500,100),($3,$4,'Чужая',1200,0)",[id(2),A,id(3),B]);
  await db.query("insert into equipment(id,user_id,name,archived_at) values($1,$2,'Архив',now())",[id(4),A]);
  await db.query('insert into equipment_order_links(order_id,user_id,equipment_id,work_hours) values($1,$2,$3,4)',[id(1),A,id(2)]);
  const old=(await db.query('select to_jsonb(o) j from orders o')).rows[0].j;
  await db.exec(await fs.readFile(new URL('../supabase/migrations/20261204_equipment_agenda.sql','file://'+__filename),'utf8'));
  const check=(await db.query('select to_jsonb(o) j from orders o')).rows[0].j;
  assert.deepEqual(check,{...old,planned_start:null,planned_end:null});
  const as=async(role,uid='')=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[uid]);await db.exec('set role '+role)};
  const payload=(i,add={})=>({id:id(i),user_id:A,client_name:'Сосед',order_date:old.order_date,
    status:'Выполнен',amount:3000,expenses:0,planned_start:'14:00',planned_end:'16:00',...add});
  const quick=(o,m=id(2))=>db.query('select crm_create_order_for_machine($1,$2) id',[o,m]);
  await as('authenticated',A);
  const met=async()=>(await db.query('select crm_meter_snapshot() d')).rows[0].d.machines.find(m=>m.equipment_id===id(2));
  await db.query("select crm_meter_confirm($1,'activation',100,0,'test',$2)",[id(2),id(31)]);
  assert.equal((await quick(payload(5))).rows[0].id,id(5));
  assert.equal((await quick(payload(5))).rows[0].id,id(5));
  await assert.rejects(quick(payload(5,{amount:3001})),{code:'23505'});
  await assert.rejects(quick(payload(6),id(3)),{code:'42501'});
  await assert.rejects(quick(payload(7),id(4)),{code:'42501'});
  await assert.rejects(quick(payload(8,{user_id:B})),{code:'22023'});
  await assert.rejects(quick(payload(9,{planned_end:null})),{code:'23514'});
  await assert.rejects(quick(payload(10,{planned_start:'16:00',planned_end:'09:00'})),{code:'23514'});
  assert.equal((await db.query('select count(*) n from orders')).rows[0].n,2);
  assert.deepEqual((await db.query('select work_hours::int,work_distance::int,hourly_rate::int from equipment_order_links where order_id=$1',[id(5)])).rows,[{work_hours:0,work_distance:0,hourly_rate:2500}]);
  assert.equal(Number((await met()).current_value),100);
  await db.query("update orders set status='Выполнен' where id=$1",[id(1)]);
  await db.query('update equipment_order_links set work_hours=2 where order_id=$1',[id(5)]);
  assert.equal(Number((await met()).current_value),106);
  await db.query("update orders set planned_start='15:00',planned_end='17:00' where id=$1",[id(5)]);
  assert.equal(Number((await met()).current_value),106);
  await as('authenticated',B);assert.equal((await db.query('select count(*) n from orders')).rows[0].n,0);
  await as('anon');await assert.rejects(quick(payload(11)),{code:'42501'});
  await db.exec('reset role');
  assert.equal((await db.query('select count(*) n from crm_order_payments')).rows[0].n,0);
  assert.equal((await db.query('select count(*) n from orders')).rows[0].n,2);
  console.log('PASS agenda SQL full stack: existing orders unchanged, same-request retry, atomic order and owner machine, no cross-account/archive writes or meter change from planned time.');
 }finally{await db.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
