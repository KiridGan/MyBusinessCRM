// Opt in via node tests/release-db.cjs --finance-scale. Only the disposable cluster.
const assert = require('node:assert/strict');
function stats(values) {
  const sorted = values.slice().sort((a,b) => a-b);
  const n = sorted.length, middle = Math.floor(n/2);
  const median = n%2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
  return {median,p95:sorted[Math.ceil(n*0.95)-1],max:sorted[n-1]};
}

async function sample(db, owner, size) {
  const start = performance.now();
  const {rows:[{payload}]} = await db.query('select public.crm_finance_snapshot()::text as payload');
  const received = performance.now();
  const report = JSON.parse(payload);
  const parsed = performance.now();
  const {totals,completed} = CRMFinanceCore.summarize(report);
  const cash = CRMPaymentsCore.summarize(report.orders,report.payments);
  const done = performance.now();
  assert.equal(report.version,1);
  assert.equal(report.user_id,owner);
  assert.equal(report.orders.length,size);
  assert.equal(report.payments.length,size/10);
  assert.ok(report.orders.every(r=>r.user_id===owner) && report.payments.every(r=>r.user_id===owner));
  assert.equal(completed,size*4/5);
  assert.equal(totals.profit,BigInt(completed)*10001n-BigInt(size)*1000n);
  assert.equal(cash.period.net,BigInt(size/10)*3001n);
  assert.equal(cash.completedDue,BigInt(size/10)*7000n);
  assert.equal(cash.completedUnrecorded,BigInt(completed-size/10)*10001n);
  return {bytes:Buffer.byteLength(payload),queryMs:received-start,parseMs:parsed-received,
    computeMs:done-parsed,totalMs:done-start};
}

module.exports = async function measure(db, actor, owner, other) {
  assert.equal(db.database,'crm_scale');
  assert.ok(db.host.startsWith('/tmp/crm-pg-'));
  await db.query("set statement_timeout='120s'");
  await actor(db,other);
  await db.query("insert into orders(client_name,order_date) values ('B',date '2025-01-01')");
  let first = 1;
  const pilot = process.argv.includes('--finance-pilot');
  for (const size of pilot ? [100,1000,10000] : [1000,10000,100000]) {
    await actor(db,owner);
    await db.query(`insert into public.orders(id,client_name,order_date,status,amount,expenses)
      select md5('scale-'||i)::uuid, 'Заказ '||i, date '2025-01-01'+(i%365),
        case when i%5=0 then 'Согласован' else 'Выполнен' end, 100.01, 10.00
      from generate_series($1::int,$2::int) i`,[first,size]);
    await db.query(`select count(public.crm_record_order_payment(md5('scale-'||i)::uuid,
      md5('receipt-'||i)::uuid,'receipt',date '2025-01-01'+(i%365),30.01,'cash',''))
      from generate_series($1::int,$2::int,10) i`,[first,size]);
    first=size+1;
    await db.query('reset role; analyze public.orders; analyze public.crm_order_payments');
    await actor(db,owner);
    const firstRead=await sample(db,owner,size);
    const runs=[];
    for(let i=0;i<(pilot?30:3);i++) runs.push(await sample(db,owner,size));
    const result = {orders:size,samples:runs.length};
    if(pilot)result.firstMs=Number(firstRead.totalMs.toFixed(1));
    for (const key of Object.keys(runs[0])) {
      const {median,p95,max}=stats(runs.map(r=>r[key]));
      result[key] = Number(median.toFixed(1));
      if(pilot&&key==='totalMs'){
        result.p95Ms=Number(p95.toFixed(1));
        result.maxMs=Number(max.toFixed(1));
      }
    }
    console.log('Synthetic local snapshot medians',JSON.stringify(result));
  }
};
