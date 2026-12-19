/* Cash movements are separate from calculated revenue and expense. */
(() => {
  'use strict';
  const zero = () => ({received:0n, refunded:0n, net:0n});
  function update(row, entry) {
    const n=CRMFinanceCore.cents(entry.amount);
    if (n <= 0n) throw Error('payment-invalid-amount');
    if (entry.kind==='receipt') row.received+=n;
    else if (entry.kind==='refund') row.refunded+=n;
    else throw Error('payment-invalid-kind');
    row.net=row.received-row.refunded;
  }
  function summarize(orders, entries, {from='',to=''}={}) {
    const {validDate}=CRMScheduleCore;
    if ((from&&!validDate(from))||(to&&!validDate(to))||(from&&to&&from>to))throw Error('payment-invalid-period');
    const byOrder=new Map(), orderIndex=new Map(orders.map(o=>[o.id,o])), ids=new Set(), period=zero();
    if(orderIndex.size!==orders.length||orders.some(o=>!o.id))throw Error('payment-invalid-orders');
    const selected=[];
    for (const e of entries) {
      if (!e.id || ids.has(e.id) || !orderIndex.has(e.order_id) || !validDate(e.paid_on)) throw Error('payment-invalid-row');
      ids.add(e.id);
      const inPeriod=(!from || e.paid_on>=from) && (!to || e.paid_on<=to);
      if (inPeriod) selected.push(e);
      if (e.correction) continue;
      if (!byOrder.has(e.order_id)) byOrder.set(e.order_id,zero());
      update(byOrder.get(e.order_id),e);
      if (inPeriod) update(period,e);
    }
    let completedDue=0n, completedUnrecorded=0n;
    const dueOrders=[], reconcileOrders=[];
    for (const o of orders) {
      const recorded=byOrder.has(o.id), row=byOrder.get(o.id)||zero();
      if (row.net<0n) throw Error('payment-negative-net');
      const price=CRMFinanceCore.cents(o.amount ?? o.cost);
      const cancelled=o.status==='Отменён';
      row.remaining=cancelled ? null : price>row.net ? price-row.net : 0n;
      row.overpaid=!cancelled && row.net>price ? row.net-price : 0n;
      row.status=cancelled ? 'Отменён' : row.overpaid>0n ? 'Переплата' : row.remaining===0n ? 'Оплачен' : row.net>0n ? 'Частично оплачен' : recorded ? 'Не оплачен' : 'Оплаты не внесены';
      byOrder.set(o.id,row);
      if (o.status==='Выполнен' && row.remaining>0n) {
        const item={id:o.id,price,net:row.net,remaining:row.remaining};
        if(recorded){completedDue+=row.remaining;dueOrders.push(item);}
        else{completedUnrecorded+=row.remaining;reconcileOrders.push(item);}
      }
    }
    const compare=(a,b)=>a.remaining===b.remaining?a.id.localeCompare(b.id):a.remaining>b.remaining?-1:1;
    dueOrders.sort(compare);
    reconcileOrders.sort(compare);
    return {period, byOrder, selected:selected.sort((a,b)=>b.paid_on.localeCompare(a.paid_on)||String(b.created_at||'').localeCompare(String(a.created_at||''))||b.id.localeCompare(a.id)),completedDue,completedOpen:dueOrders.length,completedUnrecorded,unrecordedCount:reconcileOrders.length,dueOrders,reconcileOrders};
  }
  globalThis.CRMPaymentsCore={summarize};
})();
