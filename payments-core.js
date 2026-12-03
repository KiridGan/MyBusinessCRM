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
    if (from && to && from > to) throw Error('payment-invalid-period');
    const byOrder=new Map(), orderIndex=new Map(orders.map(o=>[o.id,o])), ids=new Set(), period=zero();
    const selected=[];
    for (const e of entries) {
      if (!e.id || ids.has(e.id) || !orderIndex.has(e.order_id) || !/^\d{4}-\d{2}-\d{2}$/.test(e.paid_on||'')) throw Error('payment-invalid-row');
      ids.add(e.id);
      const inPeriod=(!from || e.paid_on>=from) && (!to || e.paid_on<=to);
      if (inPeriod) selected.push(e);
      if (e.correction) continue;
      if (!byOrder.has(e.order_id)) byOrder.set(e.order_id,zero());
      update(byOrder.get(e.order_id),e);
      if (inPeriod) update(period,e);
    }
    let completedDue=0n, completedOpen=0, completedUnrecorded=0n, unrecordedCount=0;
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
        if(recorded){completedDue+=row.remaining;completedOpen++;}
        else{completedUnrecorded+=row.remaining;unrecordedCount++;}
      }
    }
    return {period, byOrder, selected:selected.sort((a,b)=>b.paid_on.localeCompare(a.paid_on)||String(b.created_at||'').localeCompare(String(a.created_at||''))||b.id.localeCompare(a.id)),completedDue,completedOpen,completedUnrecorded,unrecordedCount};
  }
  globalThis.CRMPaymentsCore={summarize};
})();
