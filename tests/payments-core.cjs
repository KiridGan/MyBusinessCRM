const assert=require('node:assert/strict');
require('../schedule-core.js');require('../finance-core.js');require('../payments-core.js');
const {summarize}=CRMPaymentsCore;
const o=(id,status,amount)=>({id,status,amount});
const e=(id,order_id,kind,amount,paid_on)=>({id,order_id,kind,amount,paid_on});
const orders=[o('a','Выполнен','10000.01'),o('b','В работе',5000),o('c','Отменён',3000),o('d','Выполнен',10),o('f','Выполнен',2000)];
const entries=[
 e('1','a','receipt',3000,'2026-11-30'),e('2','a','receipt',2000,'2026-12-01'),e('3','a','refund',50,'2026-12-02'),
 e('4','b','receipt',100,'2026-12-02'),e('5','c','receipt',300,'2026-12-02'),e('6','d','receipt',11,'2026-12-31')
];
const s=summarize(orders,entries,{from:'2026-12-01',to:'2026-12-31'});
assert.throws(()=>summarize([...orders,orders[0]],entries),/payment-invalid-orders/);
assert.throws(()=>summarize(orders,[...entries,entries[0]]),/payment-invalid-row/);
assert.throws(()=>summarize(orders,entries,{from:'2026-02-29'}),/payment-invalid-period/);
assert.throws(()=>summarize(orders,[{...entries[0],paid_on:'2026-04-31'}]),/payment-invalid-row/);
assert.deepEqual(s.period,{received:241100n,refunded:5000n,net:236100n});
assert.equal(s.byOrder.get('a').remaining,505001n);
assert.equal(s.byOrder.get('a').status,'Частично оплачен');
assert.equal(s.byOrder.get('b').remaining,490000n);
assert.equal(s.byOrder.get('c').remaining,null);
assert.equal(s.byOrder.get('d').overpaid,100n);
assert.equal(s.completedDue,505001n);assert.equal(s.completedOpen,1);assert.equal(s.completedUnrecorded,200000n);assert.equal(s.unrecordedCount,1);assert.equal(s.byOrder.get('f').status,'Оплаты не внесены');
assert.equal(summarize(orders,entries,{from:'2027-01-01'}).completedDue,s.completedDue);
assert.throws(()=>summarize(orders,[...entries,entries[0]]),/invalid-row/);
assert.throws(()=>summarize(orders,[e('x','a','refund',100,'2026-12-01')]),/negative-net/);
console.log('PASS payment math: advances, partial receipts, refunds, overpayment, cancellation, period cash and outstanding completed orders.');

const marked={reason:'Дубль'};
const fixed=summarize(orders,entries.map(x=>['1','2','3'].includes(x.id)?{...x,correction:marked}:x),{from:'2026-11-30',to:'2026-12-01'});
assert.deepEqual(fixed.period,{received:0n,refunded:0n,net:0n});
assert.equal(fixed.selected.length,2);
assert.equal(fixed.byOrder.get('a').status,'Оплаты не внесены');
assert.equal(fixed.completedDue,0n);
assert.equal(fixed.completedUnrecorded,1200001n);
const partial=summarize(orders,entries.map(x=>x.id==='2'?{...x,correction:marked}:x),{from:'2026-12-01',to:'2026-12-01'});
assert.equal(partial.period.received,0n);
assert.equal(partial.byOrder.get('a').net,295000n);
assert.equal(partial.completedDue,705001n);
console.log('PASS financial correction math: excludes by original date, retains audit history and does not invent a confirmed debt.');

assert.deepEqual(s.dueOrders,[{id:'a',price:1000001n,net:495000n,remaining:505001n}]);
assert.deepEqual(s.reconcileOrders,[{id:'f',price:200000n,net:0n,remaining:200000n}]);
assert.deepEqual(fixed.reconcileOrders.map(x=>x.id),['a','f']);
assert.deepEqual(summarize(orders,entries,{from:'2027-01-01'}).dueOrders,s.dueOrders);
const sorted=summarize([o('x','Выполнен',10),o('y','Выполнен',10),o('z','Выполнен',20),o('w','Выполнен',20)],
 [e('px','x','receipt',1,'2026-12-01'),e('py','y','receipt',1,'2026-12-01'),e('pz','z','receipt',1,'2026-12-01'),
   e('pw','w','receipt',20,'2026-12-01')]);
assert.deepEqual(sorted.dueOrders.map(x=>x.id),['z','x','y']);
assert.equal(sorted.completedDue,sorted.dueOrders.reduce((n,x)=>n+x.remaining,0n));
console.log('PASS worklists: sorting, exact sums, separate unrecorded orders, independent of period.');
