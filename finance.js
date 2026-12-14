/* Read-only finance view. It never writes to the CRM or assumes that a completed order is paid. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const fields = {
    orders: 'id,user_id,client_name,order_date,status,amount,expenses',
    equipment: 'id,user_id,name',
    equipment_order_links: 'user_id,order_id,equipment_id',
    order_contractors: 'id,user_id,order_id,amount,accounting_mode',
    equipment_expenses: 'id,user_id,equipment_id,expense_date,category,amount,accounting_mode'
  };
  let runtime = globalThis.CRMRuntime, generation = 0, snapshot = null, loading = false;
  let pending = null;
  const upgraded = new WeakSet();
  let loadError = '';
  const rubles = new Intl.NumberFormat('ru-RU');
  const date = d => d.split('-').reverse().join('.');
  function money(cents) {
    const sign = cents < 0n ? '−' : '', abs = cents < 0n ? -cents : cents;
    return sign + rubles.format(abs / 100n) + (abs % 100n ? ',' + String(abs % 100n).padStart(2, '0') : '') + ' ₽';
  }
  function node(tag, value) {
    const el = document.createElement(tag);
    if (value !== undefined) el.textContent = value;
    return el;
  }
  function formatDate(d) {
    return [String(d.getFullYear()).padStart(4,'0'),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  }
  function setPeriod(key) {
    const now = new Date();
    const month = now.getMonth() - (key === 'previous' ? 1 : 0), year = now.getFullYear();
    $('finance-from').value = key === 'all' ? '' : formatDate(new Date(year, month, 1));
    $('finance-to').value = key === 'all' ? '' : formatDate(new Date(year, month + 1, 0));
    document.querySelectorAll('[data-finance-period]').forEach(btn =>
      btn.setAttribute('aria-pressed', btn.dataset.financePeriod === key ? 'true' : 'false'));
    render();
  }
  function table(where, caption, headings, rows) {
    const box = $(where);
    box.replaceChildren();
    if (!rows.length) {
      const empty = node('p', 'Нет записей за этот период.');
      empty.className = 'eq-hint';
      box.append(empty);
      return;
    }
    const container = node('div');
    container.className = 'finance-scroll';
    container.setAttribute('role','region');
    container.setAttribute('aria-label',caption);
    container.tabIndex = 0;
    const t = node('table');
    t.className = 'finance-table';
    t.setAttribute('aria-label',caption);
    const top = node('tr');
    for (const header of headings) {
      const el = node('th',header);
      el.scope = 'col';
      top.append(el);
    }
    const th = node('thead'), body = node('tbody');
    th.append(top);
    for (const values of rows) {
      const tr = node('tr');
      for (const value of values) {
        const monetary = typeof value === 'bigint';
        const td = node('td',monetary ? money(value) : String(value ?? '—'));
        if (monetary) td.classList.add('sum');
        if (monetary && value < 0n) td.classList.add('finance-negative');
        tr.append(td);
      }
      body.append(tr);
    }
    t.append(th,body);
    container.append(t);
    box.append(container);
  }
  function canRead() { return runtime?.store?.mode === 'cloud' && !!runtime.user?.id; }
  const visible = () => location.hash === '#finance';
  function message(value,isError=false) {
    const el = $('finance-status');
    el.classList.toggle('order-error',isError);
    el.textContent = value;
  }
  function render() {
    const signedIn = canRead();
    $('finance-content').hidden = true;
    $('finance-controls').hidden = !signedIn;
    $('finance-signin').hidden = signedIn || runtime?.store?.mode !== 'cloud';
    $('finance-refresh').disabled = loading;
    if (!signedIn) {
      message(runtime?.store?.mode === 'local' ? 'Финансовая сводка доступна только в облачном режиме. Локальные заказы не объединяются с облачными.' :
        runtime?.store?.mode === 'blocked' ? 'Подключение к CRM не настроено. Подробности во вкладке «Заказы».' : 'Войдите в CRM через вкладку «Заказы», чтобы увидеть свой отчёт.');
      return;
    }
    if (loading) { message('Загружаем заказы и расходы…'); return; }
    if (loadError) { message(loadError, true); return; }
    if (!snapshot) { message('Данные ещё не загружены.'); return; }
    const from = $('finance-from').value, to = $('finance-to').value;
    if (from && to && from > to) { message('Дата начала не может быть позже даты окончания.',true); return; }
    let report;
    try { report = CRMFinanceCore.summarize(snapshot,{from,to}); }
    catch {
      message('Не удалось сверить суммы и связи в исходных данных. Итоги скрыты, чтобы не показать неверную прибыль. Обновите сводку.',true);
      return;
    }
    const period = from && to ? date(from) + ' – ' + date(to) : from ? 'с ' + date(from) : to ? 'по ' + date(to) : 'всё время';
    const {totals,completed,orderRows,machineRows,journalRows,undated} = report;
    message('Период: '+period+(orderRows.length || journalRows.length ? '' : '. Нет записей.')+
      (snapshot.version===1?'':' Старая схема. Данные разделов могли измениться между запросами.'));
    $('finance-revenue').textContent = money(totals.revenue);
    $('finance-completed').textContent = 'Выполненных заказов: '+completed;
    $('finance-costs').textContent = money(totals.costs);
    $('finance-cost-breakdown').textContent = 'Базовые: '+money(totals.base)+' · Подрядчики сверх базовых: '+money(totals.contractors)+' · Журнал: '+money(totals.journal);
    $('finance-profit').textContent = money(totals.profit);
    $('finance-profit').classList.toggle('finance-negative',totals.profit<0n);
    $('finance-undated').hidden = !undated;
    $('finance-undated').textContent = undated ? 'Не вошли записи без даты: '+undated+'.' : '';
    for (const [id,rows] of [['order',orderRows],['machine',machineRows],['journal',journalRows]]) $('finance-'+id+'-count').textContent = '('+rows.length+')';
    table('finance-orders','Суммы по заказам',['Дата','Заказ','Статус','Выручка','Расходы по заказу','Результат'],
      orderRows.map(r=>[date(r.date),r.label,r.status,r.revenue,r.costs,r.profit]));
    table('finance-machines','Расчёт по технике',['Техника','Выручка','Расходы','Результат'],
      machineRows.map(r=>[r.name,r.revenue,r.costs,r.profit]));
    table('finance-journal','Отдельные расходы техники',['Дата','Машина','Категория','Сумма'],
      journalRows.map(r=>[date(r.date),r.machine,r.category,r.amount]));
    $('finance-content').hidden = false;
  }
  async function load(store,owner,token) {
    loading = true;
    snapshot = null;
    loadError = '';
    render();
    let legacy=false;
    try {
      const {data,error}=await store.client.rpc('crm_finance_snapshot',{}, {get:true});
      if(token!==generation||runtime.user?.id!==owner||!visible())return;
      if(!error){
        upgraded.add(store);
        const lists=['orders','equipment','links','contractors','expenses','payments'];
        if(data?.version!==1||data.user_id!==owner||
          lists.some(k=>!Array.isArray(data[k])||data[k].some(row=>row?.user_id!==owner))||
          data.payments.some(p=>!Object.hasOwn(p,'correction')||
            (p.correction!==null&&!p.correction?.reason?.trim())))throw Error('invalid-snapshot');
        CRMFinanceCore.summarize(data);
        CRMPaymentsCore.summarize(data.orders,data.payments);
        snapshot=data;
        return data;
      }
      if(error.code!=='PGRST202'||upgraded.has(store))throw error;
      legacy=true;
      const api = CRMEquipmentCore.create(store);
      const values = await Promise.all(Object.entries(fields).map(([table,cols]) => api.all(table,owner,cols)));
      if (token !== generation || runtime.user?.id !== owner || !visible()) return;
      const [orders,equipment,links,contractors,expenses] = values;
      snapshot = {orders,equipment,links,contractors,expenses};
      return null;
    } catch (e) {
      if (token !== generation) return;
      const code = String(e?.code || '');
      loadError = code === 'PGRST301' || e?.status === 401 ?
        'Сессия истекла. Войдите заново через «Заказы».' :
        'Не удалось загрузить все данные. Сводка скрыта, чтобы не показать неполные итоги. Проверьте подключение и нажмите «Обновить».';
      // Only a confirmed older schema can read the two panels independently.
      if(legacy)return null;
      throw e;
    } finally {
      if (token === generation) { pending=null; loading = false; render(); }
    }
  }
  // Both panels join the same request. Never retain a completed request across writes.
  function readReport(){
    if(!canRead()||!visible())return Promise.reject(Error('report-inactive'));
    if(!pending)pending=load(runtime.store,runtime.user.id,++generation);
    return pending;
  }
  globalThis.CRMFinanceReport={read:readReport};
  function refresh(){
    if(!canRead()||!visible()||$('payment-dialog')?.open)return;
    readReport().catch(()=>{}); // load already rendered the error
  }
  function clear() {
    generation++;
    pending=null;
    loading = false;
    snapshot = null;
    loadError = '';
    for (const id of ['finance-orders','finance-machines','finance-journal']) $(id).replaceChildren();
    for (const id of ['finance-revenue','finance-costs','finance-profit','finance-cost-breakdown','finance-completed','finance-undated','finance-order-count','finance-machine-count','finance-journal-count']) $(id).textContent = '';
    render();
  }
  window.addEventListener('crm-auth',e=>{runtime=e.detail;clear();if(visible())refresh()});
  window.addEventListener('hashchange',()=>{clear();if(visible())refresh()});
  $('finance-refresh').addEventListener('click',refresh);
  window.addEventListener('online',refresh);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
  document.querySelectorAll('[data-finance-period]').forEach(btn => btn.addEventListener('click',()=>setPeriod(btn.dataset.financePeriod)));
  for (const id of ['finance-from','finance-to']) $(id).addEventListener('change',()=>{
    document.querySelectorAll('[data-finance-period]').forEach(btn=>btn.setAttribute('aria-pressed','false'));
    render();
  });
  setPeriod('month');
  if (visible()) refresh();
})();
