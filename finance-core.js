/* Business-result summary. Amounts are accounted for in integer kopecks, not cash receipts. */
(() => {
  'use strict';
  const dated = value => CRMScheduleCore.validDate(value);
  function cents(input) {
    if (input === null || input === undefined || input === '') return 0n;
    let str = String(input).trim();
    if (typeof input === 'number' && Number.isFinite(input) && /e/i.test(str)) str = input.toFixed(3);
    const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(str);
    if (!m) throw Error('finance-invalid-amount');
    const fraction = (m[3] || '').padEnd(3, '0');
    const value = BigInt(m[2]) * 100n + BigInt(fraction.slice(0, 2)) + (fraction[2] >= '5' ? 1n : 0n);
    return m[1] ? -value : value;
  }
  function split(value, n) {
    const sign = value < 0n ? -1n : 1n, size = BigInt(n), abs = value * sign;
    const base = abs / size, remainder = abs % size;
    return Array.from({length: n}, (_, i) => (base + (BigInt(i) < remainder ? 1n : 0n)) * sign);
  }
  const blank = () => ({revenue: 0n, base: 0n, contractors: 0n, journal: 0n});
  function add(row, part) { for (const k of Object.keys(blank())) row[k] += part[k]; }
  function finish(row) {
    const costs = row.base + row.contractors + row.journal;
    return {...row, costs, profit: row.revenue - costs};
  }
  function byId(rows) {
    const map = new Map();
    for (const row of rows) {
      if (!row.id || map.has(row.id)) throw Error('finance-duplicate-row');
      map.set(row.id, row);
    }
    return map;
  }
  // The home balance and the finance panels must agree about RPC availability.
  // Remember capability only. Never cache a user's snapshot across refreshes.
  const upgraded = new WeakSet();
  const lists = ['orders','equipment','links','contractors','expenses','payments'];
  const missingAmount = n => !['string','number'].includes(typeof n) || !String(n).trim();
  async function readSnapshot(store, owner) {
    if (!owner) throw Error('missing-owner');
    const {data,error} = await store.client.rpc('crm_finance_snapshot', {}, {get:true});
    if (error) {
      if (error.code === 'PGRST202' && !upgraded.has(store)) return null;
      throw error;
    }
    upgraded.add(store);
    if (data?.version !== 1 || data.user_id !== owner ||
        lists.some(k => !Array.isArray(data[k]) || data[k].some(row => row?.user_id !== owner)) ||
        data.orders.some(o => !dated(o.order_date) || !o.status || missingAmount(o.expenses)) ||
        ['orders','expenses','contractors','payments'].some(k => data[k].some(r => missingAmount(r.amount))) ||
        data.payments.some(p => p.correction !== null &&
          (typeof p.correction?.reason !== 'string' || !p.correction.reason.trim()))) {
      throw Error('invalid-snapshot');
    }
    return data;
  }
  function summarize({orders, equipment, links, contractors, expenses}, {from = '', to = ''} = {}) {
    if ((from && !dated(from)) || (to && !dated(to)) || (from && to && from > to)) {
      throw Error('finance-invalid-period');
    }
    const inside = d => dated(d) && (!from || d >= from) && (!to || d <= to);
    const orderIndex = byId(orders), machineNames = byId(equipment), byMachine = new Map();
    const contractorsByOrder = new Map(), linksByOrder = new Map();
    const orderRows = [], journalRows = [], totals = blank();
    let undated = 0, completed = 0;
    for (const link of links) {
      if (!orderIndex.has(link.order_id) || !link.equipment_id) throw Error('finance-invalid-link');
      if (!linksByOrder.has(link.order_id)) linksByOrder.set(link.order_id, new Set());
      linksByOrder.get(link.order_id).add(link.equipment_id);
    }
    for (const c of byId(contractors).values()) {
      if (c.accounting_mode === 'in_order') continue;
      if (c.accounting_mode !== 'additional' || !orderIndex.has(c.order_id)) throw Error('finance-invalid-contractor');
      contractorsByOrder.set(c.order_id, (contractorsByOrder.get(c.order_id) || 0n) + cents(c.amount));
    }
    function entry(id) {
      if (!byMachine.has(id)) byMachine.set(id, {
        ...blank(), id, name: id === null ? 'Заказы без привязки к технике' : (machineNames.get(id)?.name || 'Машина без названия')
      });
      return byMachine.get(id);
    }
    for (const o of orderIndex.values()) {
      if (!dated(o.order_date)) { undated++; continue; }
      if (!inside(o.order_date)) continue;
      const done = o.status === 'Выполнен';
      if (done) completed++;
      const part = {...blank(), revenue: done ? cents(o.amount) : 0n, base: cents(o.expenses), contractors: contractorsByOrder.get(o.id) || 0n};
      add(totals, part);
      const ids = [...(linksByOrder.get(o.id) || [])].sort();
      if (!ids.length) ids.push(null);
      const slices = Object.fromEntries(Object.keys(part).map(k => [k, split(part[k], ids.length)]));
      ids.forEach((id, i) => add(entry(id), Object.fromEntries(Object.keys(part).map(k => [k, slices[k][i]]))));
      orderRows.push(finish({...part, id:o.id, label:o.client_name || 'Заказ без названия', date:o.order_date, status:o.status}));
    }
    for (const e of byId(expenses).values()) {
      if (e.accounting_mode === 'in_order') continue;
      if (e.accounting_mode !== 'additional' || !e.equipment_id) throw Error('finance-invalid-expense');
      if (!dated(e.expense_date)) { undated++; continue; }
      if (!inside(e.expense_date)) continue;
      const amount = cents(e.amount), row = entry(e.equipment_id);
      row.journal += amount;
      totals.journal += amount;
      journalRows.push({date:e.expense_date, machine:row.name, category:e.category || 'Прочее', amount});
    }
    const recentFirst = (a,b) => b.date.localeCompare(a.date);
    const machineRows = [...byMachine.values()].map(finish).sort((a,b) =>
      a.id === null ? 1 : b.id === null ? -1 : a.name.localeCompare(b.name, 'ru'));
    return {totals:finish(totals), orderRows:orderRows.sort(recentFirst), journalRows:journalRows.sort(recentFirst), machineRows, completed, undated};
  }
  globalThis.CRMFinanceCore = {cents, split, summarize, readSnapshot};
})();
