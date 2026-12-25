const assert = require('node:assert/strict');
require('../schedule-core.js');
require('../finance-core.js');
const {cents,summarize} = globalThis.CRMFinanceCore;
const order = (id,order_date,status,amount,expenses) => ({id,client_name:id,order_date,status,amount,expenses});
const fixture = {
  orders:[order('done','2026-12-01','Выполнен','10000.01','1000'),order('open','2026-12-03','В работе',5000,200),
    order('cancel','2026-12-31','Отменён',7000,80),order('future','2027-01-01','Выполнен',10,1),order('undated',null,'Выполнен',500,0)],
  equipment:[{id:'a',name:'Rippa'},{id:'b',name:'МКСМ'}],
  links:[{order_id:'done',equipment_id:'b'},{order_id:'done',equipment_id:'a'},{order_id:'done',equipment_id:'b'}],
  contractors:[{id:'x',order_id:'done',accounting_mode:'additional',amount:'250'},{id:'y',order_id:'done',accounting_mode:'in_order',amount:70}],
  expenses:[{id:'e',equipment_id:'a',expense_date:'2026-12-19',accounting_mode:'additional',category:'ТО',amount:'400'},
    {id:'f',equipment_id:'a',expense_date:'2026-12-19',accounting_mode:'in_order',category:'Заправка',amount:'90'},
    {id:'g',equipment_id:'b',expense_date:'2026-11-30',accounting_mode:'additional',amount:'100'}]
};
const dec = summarize(fixture,{from:'2026-12-01',to:'2026-12-31'});
assert.deepEqual(dec.totals,{revenue:1000001n,base:128000n,contractors:25000n,journal:40000n,costs:193000n,profit:807001n});
assert.equal(dec.completed,1); assert.equal(dec.undated,1);
assert.deepEqual(dec.orderRows.map(x=>[x.id,x.revenue,x.costs]),[['cancel',0n,8000n],['open',0n,20000n],['done',1000001n,125000n]]);
assert.deepEqual(dec.journalRows.map(x=>x.amount),[40000n]);
const a=dec.machineRows.find(x=>x.id==='a'), b=dec.machineRows.find(x=>x.id==='b'), none=dec.machineRows.find(x=>x.id===null);
assert.deepEqual([a.revenue,a.costs,b.revenue,b.costs,none.revenue,none.costs],[500001n,102500n,500000n,62500n,0n,28000n]);
for(const name of ['revenue','costs','profit','base','contractors','journal']) assert.equal(dec.machineRows.reduce((n,x)=>n+x[name],0n),dec.totals[name]);
const empty = summarize(fixture,{from:'2026-12-04',to:'2026-12-04'});
assert.deepEqual([empty.totals.profit,empty.orderRows.length,empty.machineRows.length],[0n,0,0]);
const standalone=summarize(fixture,{from:'2026-11-30',to:'2026-11-30'});
assert.deepEqual([standalone.totals.profit,standalone.completed,standalone.journalRows.length],[-10000n,0,1]);
assert.equal(summarize(fixture,{from:'2026-12-31'}).totals.revenue,1000n);
assert.equal(summarize(fixture).totals.revenue,1001001n);
assert.equal(cents('1.005'),101n);
assert.equal(cents('-1.005'),-101n);
assert.equal(cents('1000000000000.01'),100000000000001n);
assert.throws(()=>cents('NaN'),/invalid-amount/);
assert.throws(()=>summarize(fixture,{from:'2027-01-01',to:'2026-12-01'}),/invalid-period/);
assert.throws(()=>summarize(fixture,{from:'2026-02-29'}),/invalid-period/);
assert.doesNotThrow(()=>summarize(fixture,{from:'2028-02-29'}));
assert.throws(()=>summarize({...fixture,orders:[fixture.orders[0],fixture.orders[0]]}),/duplicate-row/);
console.log('PASS finance: exact kopecks, completed revenue, real costs incl. cancelled, no duplicate costs, bounded dates, unassigned, reconciliation and invalid inputs.');
