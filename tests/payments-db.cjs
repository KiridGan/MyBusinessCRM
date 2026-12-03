// Isolated Postgres with synthetic owners. Never accepts a remote connection string.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const A='11111111-1111-4111-a111-111111111111',B='22222222-2222-4222-a222-222222222222';
const X='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',Y='bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb';
const uid=n=>`77777777-7777-4777-a777-${String(n).padStart(12,'0')}`;
(async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create role authenticated; create role anon; create schema auth;
    create table auth.users(id uuid primary key); insert into auth.users values('${A}'),('${B}');
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to anon,authenticated;
    create table public.orders(id uuid primary key,user_id uuid not null references auth.users,amount numeric,unique(id,user_id));
    alter table public.orders enable row level security;
    create policy own_order on public.orders for all to authenticated using(auth.uid()=user_id) with check(auth.uid()=user_id);
    grant select,delete on public.orders to authenticated;
    insert into public.orders values('${X}','${A}',10000.01),('${Y}','${B}',2000);`);
  const original=await db.query('select * from public.orders order by id');
  const sql=await fs.readFile(path.join(__dirname,'../supabase/migrations/20261203_order_payments.sql'),'utf8');
  await db.exec(sql);
  assert.deepEqual((await db.query('select * from public.orders order by id')).rows,original.rows);
  assert.equal((await db.query('select id from public.crm_order_payments')).rows.length,0);
  const who=async(role,id='')=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);await db.exec('set role '+role);};
  const date=(await db.query('select current_date::text as d')).rows[0].d;
  const pay=(order,key,kind,amount,note='')=>db.query('select public.crm_record_order_payment($1,$2,$3,$4,$5,$6,$7) as id',[order,uid(key),kind,date,amount,'transfer',note]);
  await who('authenticated',A);
  const first=(await pay(X,1,'receipt',3000)).rows[0].id;
  assert.equal((await pay(X,1,'receipt',3000)).rows[0].id,first);
  await assert.rejects(pay(X,1,'receipt',3001),{code:'22023'});
  await pay(X,2,'receipt',250.01);
  await assert.rejects(pay(X,3,'refund',4000,'Too high'),{code:'23514'});
  await assert.rejects(pay(X,4,'refund',20),{code:'22023'});
  await assert.rejects(pay(X,5,'receipt',1.001),{code:'22023'});
  await pay(X,6,'refund',50,'Actual refund');
  const records=await db.query('select kind,amount from public.crm_order_payments order by created_at');
  assert.deepEqual(records.rows.map(r=>[r.kind,Number(r.amount)]),[['receipt',3000],['receipt',250.01],['refund',50]]);
  await assert.rejects(pay(Y,7,'receipt',100),{code:'42501'});
  await assert.rejects(db.exec("update public.crm_order_payments set amount=1"),{code:'42501'});
  await assert.rejects(db.exec("delete from public.crm_order_payments"),{code:'42501'});
  await assert.rejects(db.exec("select * from crm_payments_private.order_balance"),{code:'42501'});
  await assert.rejects(db.query('delete from public.orders where id=$1',[X]),{code:'23503'});
  await who('authenticated',B);assert.equal((await db.query('select * from public.crm_order_payments')).rows.length,0);
  await assert.rejects(pay(X,8,'refund',1,'Not own order'),{code:'42501'});
  await pay(Y,9,'receipt',200);
  assert.equal((await db.query('select * from public.crm_order_payments')).rows.length,1);
  await who('anon');
  await assert.rejects(pay(Y,10,'receipt',2),{code:'42501'});
  await assert.rejects(db.exec('select * from public.crm_order_payments'),{code:'42501'});
  await db.exec('reset role');
  assert.deepEqual((await db.query('select * from public.orders order by id')).rows,original.rows);
  assert.equal(Number((await db.query('select net_amount from crm_payments_private.order_balance where order_id=$1',[X])).rows[0].net_amount),3200.01);
  await assert.rejects(db.exec(sql),{code:'55000'});
  await db.exec('rollback');
  assert.equal((await db.query('select id from public.crm_order_payments')).rows.length,4);
  console.log('PASS payment SQL: no backfill, idempotency, exact balance, refund cap, authorisation, no destructive mutations and atomic migration guard.');
  const stack=new PGlite();
  try{
    await stack.exec(`create role authenticated; create role anon; create schema auth;
      create table auth.users(id uuid primary key); insert into auth.users values('${A}');
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to anon,authenticated;
      create table public.orders(id uuid primary key, user_id uuid not null references auth.users,
        created_at timestamptz not null default now(), client_name text, phone text, order_date date,
        address text, work_type text, equipment text, amount numeric, expenses numeric, status text, comment text);
      alter table public.orders enable row level security;
      create policy own_order on public.orders for all to authenticated using(auth.uid()=user_id) with check(auth.uid()=user_id);
      grant select,insert,update,delete on public.orders to authenticated;
      alter default privileges grant all on tables to anon,authenticated;
      alter default privileges grant execute on functions to anon,authenticated;`);
    for(const f of ['20261028_equipment.sql','20261031_fleet_participation.sql','20261102_equipment_usage.sql']){
      await stack.exec(await fs.readFile(path.join(__dirname,'../supabase/migrations',f),'utf8'));
    }
    await stack.query("insert into public.orders(id,user_id,amount,expenses,status) values($1,$2,10000,0,'Выполнен')",[X,A]);
    await stack.query("insert into public.equipment(id,user_id,name) values($1,$2,'Тестовая Rippa')",[uid(20),A]);
    await stack.query('insert into public.equipment_order_links(order_id,equipment_id,user_id) values($1,$2,$3)',[X,uid(20),A]);
    await stack.exec(sql);
    await stack.query("select set_config('request.jwt.claim.sub',$1,false)",[A]);
    await stack.exec('set role authenticated');
    await stack.query("select public.crm_record_order_payment($1,$2,'receipt',current_date,1000,'transfer','advance')",[X,uid(21)]);
    await assert.rejects(stack.query('select public.crm_delete_order_with_meter($1)',[X]),{code:'23503'});
    assert.equal((await stack.query('select id from public.orders where id=$1',[X])).rows.length,1);
    assert.equal((await stack.query('select equipment_id from public.equipment_order_links where order_id=$1',[X])).rows.length,1);
    assert.equal((await stack.query('select amount from public.crm_order_payments where order_id=$1',[X])).rows.length,1);
    console.log('PASS full migration stack: existing order and machine link survive rejected deletion with a recorded payment.');
  }finally{await stack.close();}
 }finally{await db.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
