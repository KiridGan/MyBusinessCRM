/* Record already executed transactions; this UI never moves money. */
(() => {
  'use strict';
  const $ = id=>document.getElementById(id);
  const dialog=$('payment-dialog'), form=$('payment-form'), fieldset=$('payment-fields'), submit=$('payment-submit');
  const correctionForm=$('payment-correction'), correctionReason=$('payment-correction-reason');
  const correctionSubmit=$('payment-correction-submit'), correctionBack=$('payment-correction-back');
  const methods={transfer:'Перевод',cash:'Наличные',card:'Карта',other:'Другой'};
  const rubles=new Intl.NumberFormat('ru-RU');
  const cols='id,user_id,order_id,kind,paid_on,amount,method,note,created_at';
  let runtime=globalThis.CRMRuntime, generation=0, state='idle', entries=[], cashOrders=[], loading=false;
  let active=null, submitting=false, attempt=null, uncertain=false, financeOrigin=null;
  let correctionsAvailable=false, correcting=null, correctionPending=false, correctionUncertain=false;
  let refreshAfterClose=false;
  const storesWithCorrections=new WeakSet();
  const kindLabel=x=>x.kind==='refund'?'Возврат':'Поступление';
  function money(n) {
    const sign=n<0n?'−':'', abs=n<0n?-n:n;
    return sign+rubles.format(abs/100n)+(abs%100n?','+String(abs%100n).padStart(2,'0'):'')+' ₽';
  }
  function el(tag,text,cls) {
    const n=document.createElement(tag); if(text!==undefined)n.textContent=text; if(cls)n.className=cls; return n;
  }
  function date(d) {return d.split('-').reverse().join('.');}
  const today = CRMScheduleCore.day;
  function orders() {return runtime?.getOrders?.() || [];}
  function inFinance(){return location.hash==='#finance';}
  function paymentOrders(){return inFinance()?cashOrders:orders();}
  function orderName(o){return o.client_name||o.client||'Без имени';}
  function orderDay(o){
    const d=o.order_date||o.date;
    return CRMScheduleCore.validDate(d)?date(d):'Дата не указана';
  }
  function owner() {return runtime?.store?.mode==='cloud'?runtime.user?.id:null;}
  function relevant(){return ['#orders','#finance'].includes(location.hash);}
  function isMissing(e){return ['42P01','PGRST205'].includes(String(e?.code||''));}
  function readOrdersSummary(){
    const os=paymentOrders(), ids=new Set(os.map(o=>o.id));
    return CRMPaymentsCore.summarize(os,entries.filter(e=>ids.has(e.order_id)));
  }
  function guardUnload(event){
    event.preventDefault();
    event.returnValue=true;
  }
  function updateForm(){
    if(submitting||correctionPending||uncertain||correctionUncertain){
      window.addEventListener('beforeunload',guardUnload);
    }else window.removeEventListener('beforeunload',guardUnload);
    const locked=state!=='ready'||submitting||uncertain;
    fieldset.disabled=locked||!!correcting; submit.disabled=state!=='ready'||submitting||!!correcting;
    submit.textContent=submitting?'Сохраняем…':uncertain?'Проверить и повторить запись':'Записать';
    $('payment-close').disabled=submitting||correctionPending;
    correctionForm.hidden=!correcting;
    correctionReason.disabled=correctionPending||correctionUncertain;
    correctionBack.disabled=correctionPending;
    correctionSubmit.disabled=correctionPending||state!=='ready';
    correctionSubmit.textContent=correctionPending?'Сохраняем…':correctionUncertain?'Проверить и повторить':'Отметить ошибку';
  }
  function table(where, rows, includeOrder=false){
    const box=$(where);box.replaceChildren();
    if(!rows.length){box.append(el('p','Записей пока нет.','eq-hint'));return;}
    const sc=el('div',undefined,'finance-scroll');sc.tabIndex=0;
    sc.setAttribute('role','region');sc.setAttribute('aria-label','Журнал оплат и возвратов');
    const t=el('table',undefined,'finance-table'), thead=el('thead'), tbody=el('tbody'), header=el('tr');
    const columns=includeOrder?['Дата','Заказ','Операция','Способ','Сумма']:['Дата','Операция','Способ','Сумма','Примечание'];
    for(const text of columns){const th=el('th',text);th.scope='col';header.append(th);}
    thead.append(header);
    const lookup=new Map(cashOrders.map(o=>[o.id,o.client_name]));
    for(const x of rows){
      const tr=el('tr');tr.append(el('td',date(x.paid_on)));
      if(includeOrder)tr.append(el('td',lookup.get(x.order_id)||'Заказ'));
      const op=el('td',kindLabel(x)), amount=el('td',undefined,x.kind==='refund'&&!x.correction?'sum finance-negative':'sum');
      const value=money(CRMFinanceCore.cents(x.amount));
      if(x.correction){
        amount.append(el('s',value));
        op.append(el('span','Ошибочная запись: '+x.correction.reason,'payment-corrected-note'));
      }else{
        amount.textContent=value;
        if(!includeOrder&&correctionsAvailable&&!correcting&&!submitting&&!uncertain){
          const btn=el('button','Исправить запись','secondary payment-error-action');
          btn.type='button';
          btn.setAttribute('aria-label','Исправить запись: '+kindLabel(x)+', '+value+', '+date(x.paid_on));
          btn.addEventListener('click',()=>openCorrection(x.id));
          op.append(btn);
        }
      }
      tr.append(op,el('td',methods[x.method]||'—'),amount);
      if(!includeOrder)tr.append(el('td',x.note||'—'));
      Array.from(tr.cells).forEach((cell,index)=>{cell.dataset.label=columns[index];});
      tbody.append(tr);
    }
    t.append(thead,tbody);sc.append(t);box.append(sc);
  }
  function displayOrder(){
    if(!active||!dialog.open)return;
    const o=paymentOrders().find(o=>o.id===active);
    let row=null;
    try{if(state==='ready'&&o)row=readOrdersSummary().byOrder.get(o.id);}catch{/* Hide unsound totals. */}
    $('payment-order').textContent=o?orderName(o)+' · '+orderDay(o):'Заказ недоступен';
    if(row){
      $('payment-balance').textContent='Получено за вычетом возвратов: '+money(row.net)+(row.remaining===null?' · Заказ отменён':row.overpaid>0n?' · Переплата: '+money(row.overpaid):' · Осталось: '+money(row.remaining));
      const history=entries.filter(e=>e.order_id===active).sort((a,b)=>b.paid_on.localeCompare(a.paid_on)||b.created_at.localeCompare(a.created_at));
      table('payment-history',history);
    }else{
      $('payment-balance').textContent=state==='loading'?'Обновляем оплаты…':'Данные об оплатах недоступны.';
      $('payment-history').replaceChildren();
    }
    updateForm();
  }
  function displayCards(){
    const os=orders();
    let groups=null;
    try{if(state==='ready')groups=readOrdersSummary().byOrder;}catch{groups=null;}
    for(const card of document.querySelectorAll('#order-list [data-order-id]')){
      const quick=card.querySelector('.order-quick-payments'), summary=card.querySelector('.order-payment-summary');
      card.querySelector('.payment-card')?.remove();
      quick?.replaceChildren();summary?.replaceChildren();
      if(!owner()||['idle','unavailable'].includes(state))continue;
      const o=os.find(x=>x.id===card.dataset.orderId);
      if(!o)continue;
      const row=groups?.get(o.id);
      if(!row&&state!=='error'&&state!=='ready')continue;
      const wrapper=el('div',undefined,'payment-card');
      const b=el('button',row?'Оплаты':'Повторить загрузку оплат','secondary order-quick-payment');
      b.type='button';b.addEventListener('click',()=>row?openOrder(o.id,'order-card'):refresh());
      if(row)(summary||wrapper).append(el('p',row.status+' · Получено: '+money(row.net)+(row.remaining>0n?' · Осталось: '+money(row.remaining):row.overpaid>0n?' · Переплата: '+money(row.overpaid):''),'eq-hint'));
      (quick||wrapper).append(b);
      if(!quick||!summary)card.append(wrapper);
    }
  }
  function worklist(kind,items,total){
    const due=kind==='due', id='cash-'+kind;
    const label=due?'Кто ещё должен':'Нужно сверить';
    $(id+'-title').textContent=label+' · '+items.length+(items.length?' · '+money(total):'');
    const box=$(id+'-orders'); box.replaceChildren();
    if(!items.length){box.append(el('p',due?'Нет выполненных заказов с остатком по внесённым оплатам.':'Нет выполненных заказов, где нужно сверить оплаты.','eq-hint'));return;}
    const idx=new Map(cashOrders.map(o=>[o.id,o]));
    const list=el('ul',undefined,'cash-worklist');
    for(const item of items){
      const o=idx.get(item.id);
      if(!o)throw Error('payment-order-missing');
      const li=el('li',undefined,'cash-worklist-order');
      const who=el('div',undefined,'cash-worklist-name');
      who.append(el('strong',orderName(o)),el('span',orderDay(o)));
      const amounts=el('dl');
      const metrics=due?[['Заказ',item.price],['Получено за вычетом возвратов',item.net],['Осталось',item.remaining]]:[['Сумма заказа',item.price]];
      for(const [name,value] of metrics){
        const div=el('div');div.append(el('dt',name),el('dd',money(value)));amounts.append(div);
      }
      const button=el('button','Оплаты','secondary');
      button.type='button';button.dataset.cashOrder=item.id;
      button.setAttribute('aria-label','Оплаты: '+orderName(o)+', '+orderDay(o));
      button.addEventListener('click',()=>openOrder(item.id,kind));
      li.append(who,amounts,button);list.append(li);
    }
    box.append(list);
  }
  function displayCash(){
    const show=!!owner()&&location.hash==='#finance';
    $('cash-panel').hidden=!show;
    $('cash-values').hidden=true;
    $('cash-refresh').disabled=loading;
    if(!show)return;
    const status=$('cash-status');
    if(state==='unavailable'){status.textContent='Учёт оплат ещё не подключён. Расчётная сводка работает отдельно.';return;}
    if(state==='error'){status.textContent='Не удалось загрузить оплаты. Неполные итоги не показаны.';return;}
    if(state!=='ready'){status.textContent='Загружаем оплаты…';return;}
    const from=$('finance-from').value,to=$('finance-to').value;
    if(from&&to&&from>to){status.textContent='Проверьте даты периода.';return;}
    let report;
    try{report=CRMPaymentsCore.summarize(cashOrders,entries,{from,to});}
    catch{status.textContent='Не удалось сверить оплаты с заказами. Итоги скрыты.';return;}
    const p=report.period;
    const count=report.selected.filter(x=>!x.correction).length, excluded=report.selected.length-count;
    status.textContent=(count?'Операций за выбранный период: '+count+'.':'За выбранный период оплат и возвратов нет.')+
      (excluded?' Ошибочных записей исключено: '+excluded+'.':'');
    for(const [id,n] of [['cash-received',p.received],['cash-refunded',p.refunded],['cash-net',p.net],['cash-due',report.completedDue]]) $(id).textContent=money(n);
    worklist('due',report.dueOrders,report.completedDue);
    worklist('reconcile',report.reconcileOrders,report.completedUnrecorded);
    table('cash-entries',report.selected,true);
    $('cash-values').hidden=false;
  }
  function render(){displayCards();displayCash();displayOrder();}
  function reset(){
    generation++;loading=false;state='idle';entries=[];cashOrders=[];active=null;financeOrigin=null;attempt=null;uncertain=false;submitting=false;
    correctionsAvailable=false;refreshAfterClose=false;resetCorrection();$('payment-correction-result').textContent='';
    if(dialog.open)dialog.close();
    form.reset(); $('payment-history').replaceChildren();$('payment-order').textContent='';$('payment-balance').textContent='';
    $('payment-error').textContent='';$('payment-message').textContent='';
    for(const id of ['cash-entries','cash-due-orders','cash-reconcile-orders']) $(id).replaceChildren();
    $('cash-due-title').textContent='Кто ещё должен';
    $('cash-reconcile-title').textContent='Нужно сверить';
    $('cash-due-list').open=true;$('cash-reconcile-list').open=false;
    for(const id of ['cash-received','cash-refunded','cash-net','cash-due','cash-status']) $(id).textContent='';
    render();
  }
  async function readPayments(api,uid){
    const store=runtime.store;
    try{
      const rows=await api.all('crm_order_payments',uid,cols+',correction:crm_order_payment_voids(reason,created_at)');
      storesWithCorrections.add(store);
      if(rows.some(row=>!Object.hasOwn(row,'correction')||(row.correction!==null&&
        (!row.correction||typeof row.correction.reason!=='string'||!row.correction.reason.trim()))))throw Error('payment-correction-invalid');
      return {rows,available:true};
    }catch(error){
      // Missing relationship metadata alone does not mean this is a legacy ledger.
      if(error?.code!=='PGRST200'||storesWithCorrections.has(store))throw error;
      const probe=await store.client.from('crm_order_payment_voids').select('payment_id').limit(0);
      if(!isMissing(probe.error)||storesWithCorrections.has(store))throw error;
      return {rows:await api.all('crm_order_payments',uid,cols),available:false};
    }
  }
  async function refresh(){
    if(!owner()||!relevant()||loading)return;
    const uid=owner(), token=++generation, finance=location.hash==='#finance';
    loading=true;state='loading';render();
    try{
      const api=CRMEquipmentCore.create(runtime.store);
      const report=finance?await CRMFinanceReport.read():null;
      if(token!==generation||uid!==owner())return;
      if(finance&&report===undefined)throw Error('report-inactive');
      const [paymentResult,reportOrders]=report
        ? [{rows:report.payments,available:true},report.orders]
        : await Promise.all([
            readPayments(api,uid),
            finance?api.all('orders',uid,'id,user_id,client_name,order_date,amount,status'):Promise.resolve([])
          ]);
      if(token!==generation||uid!==owner())return;
      if(finance)CRMPaymentsCore.summarize(reportOrders,paymentResult.rows);
      entries=paymentResult.rows;correctionsAvailable=paymentResult.available;cashOrders=reportOrders;state='ready';
    }catch(e){if(token===generation){entries=[];cashOrders=[];state=isMissing(e)?'unavailable':'error';}}
    finally{if(token===generation){loading=false;render();}}
  }
  function resetDraft(){
    form.reset();attempt=null;uncertain=false;
    form.elements.paid_on.value=today();form.elements.paid_on.max=today();
    form.elements.note.required=false;
    $('payment-error').textContent='';
  }
  function openOrder(id,source=null){
    if(active||dialog.open||state!=='ready'||!paymentOrders().some(o=>o.id===id))return;
    financeOrigin=source;
    active=id;resetDraft();resetCorrection();$('payment-correction-result').textContent='';$('payment-message').textContent='';dialog.showModal();displayOrder();
  }
  function allowClose(){
    if(submitting||correctionPending)return false;
    if(correctionUncertain)return confirm('Исправление не подтверждено. После закрытия снова откройте историю и проверьте запись. Закрыть?');
    return !uncertain||confirm('Сохранение не подтверждено. Перед новой записью обновите историю, чтобы не продублировать оплату. Закрыть?');
  }
  function knownRejection(e){
    return ['22023','23514','42501','PGRST301','PGRST202','40001','40P01'].includes(String(e?.code||''));
  }
  function errorText(e){
    const c=String(e?.code||'');
    if(c==='23514')return 'Возврат больше полученной по этому заказу суммы.';
    if(c==='42501'||c==='PGRST301')return 'Нет доступа к заказу или истекла сессия.';
    if(c==='22023')return 'Проверьте сумму, дату и причину возврата. Если эти данные уже отправлялись, сначала обновите историю.';
    if(c==='40001'||c==='40P01')return 'Данные изменились одновременно. Запись отменена; повторите сохранение.';
    if(c==='PGRST202')return 'Функция записи оплат ещё не установлена.';
    return 'Не удалось подтвердить запись. Повторите эту же отправку или после закрытия проверьте историю. Повтор этой отправки не создаст дубль.';
  }
  form.elements.kind.addEventListener('change',()=>{form.elements.note.required=form.elements.kind.value==='refund';});
  $('payment-close').addEventListener('click',()=>{if(allowClose())dialog.close();});
  dialog.addEventListener('cancel',e=>{if(!allowClose())e.preventDefault();});
  dialog.addEventListener('close',async ()=>{if(!dialog.open&&!submitting&&!correctionPending){
    const stale=uncertain||correctionUncertain||refreshAfterClose, origin=financeOrigin, id=active, uid=owner();
    refreshAfterClose=false;
    active=null;financeOrigin=null;attempt=null;uncertain=false;resetCorrection();$('payment-history').replaceChildren();
    if(stale)await refresh();
    if(origin==='order-card'&&uid===owner()&&location.hash==='#orders'&&!dialog.open){
      const card=[...document.querySelectorAll('#order-list [data-order-id]')].find(x=>x.dataset.orderId===id);
      (card?.querySelector('.order-quick-payment')||$('orders-title')).focus();
    }else if(['due','reconcile'].includes(origin)&&uid===owner()&&inFinance()&&!dialog.open){
      const controls=$('cash-'+origin+'-orders').querySelectorAll('button[data-cash-order]');
      const target=[...controls].find(x=>x.dataset.cashOrder===id)||$('cash-'+origin+'-title');
      (state==='ready'?target:$('cash-refresh')).focus();
    }
  }});
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(!active||submitting||correcting||!owner()||state!=='ready')return;
    if(!attempt){
      if(!form.reportValidity())return;
      let c;
      try{c=CRMFinanceCore.cents(form.elements.amount.value);}catch{
        $('payment-error').textContent='Введите сумму в рублях, например 2500,50.';return;
      }
      if(c<=0n)return;
      if(form.elements.kind.value==='refund'&&!form.elements.note.value.trim()){
        $('payment-error').textContent='Укажите причину возврата.';return;
      }
      attempt={p_order_id:active,p_request_id:crypto.randomUUID(),p_kind:form.elements.kind.value,
        p_paid_on:form.elements.paid_on.value,p_amount:form.elements.amount.value,p_method:form.elements.method.value,p_note:form.elements.note.value.trim()};
    }
    const uid=owner(), target=active, payload=attempt, token=generation;
    submitting=true; updateForm(); $('payment-error').textContent='';$('payment-message').textContent='';
    try{
      const result=await runtime.store.client.rpc('crm_record_order_payment',payload);
      if(token!==generation||owner()!==uid||active!==target)return;
      if(result.error)throw result.error;
      if(typeof result.data!=='string')throw Error('payment-response-unconfirmed');
      resetDraft();$('payment-message').textContent='Операция записана.';
    }catch(err){
      if(token!==generation||owner()!==uid||active!==target)return;
      uncertain=!knownRejection(err);
      if(!uncertain)attempt=null;
      $('payment-error').textContent=errorText(err);
    }finally{
      if(token===generation&&owner()===uid&&active===target){submitting=false;updateForm();}
    }
    if(owner()===uid&&active===target&&!attempt) await refresh();
  });
  function resetCorrection(){
    correcting=null;correctionPending=false;correctionUncertain=false;correctionForm.reset();
    $('payment-correction-entry').textContent='';$('payment-correction-error').textContent='';
    updateForm();
  }
  function openCorrection(id){
    if(!correctionsAvailable||correcting||submitting||uncertain||state!=='ready')return;
    const x=entries.find(x=>x.id===id&&x.order_id===active&&!x.correction);
    if(!x)return;
    $('payment-correction-result').textContent='';
    correcting=id;
    $('payment-correction-entry').textContent=[date(x.paid_on),kindLabel(x),money(CRMFinanceCore.cents(x.amount))].join(' · ');
    displayOrder();correctionReason.focus();
  }
  correctionBack.addEventListener('click',async ()=>{
    if(correctionPending)return;
    const stale=correctionUncertain;
    resetCorrection();
    if(stale)await refresh();else displayOrder();
    $('payment-history').querySelector('button')?.focus();
  });
  correctionForm.addEventListener('submit',async e=>{
    e.preventDefault();
    if(!correcting||correctionPending||submitting||state!=='ready'||!owner())return;
    const ui=$('payment-correction-error'), reason=correctionReason.value.trim();
    if(!reason){ui.textContent='Укажите причину исправления.';return;}
    const uid=owner(), order=active, id=correcting, token=generation;
    correctionPending=true;ui.textContent='';updateForm();
    try{
      const result=await runtime.store.client.rpc('crm_void_order_payment',{p_payment_id:id,p_reason:reason});
      if(token!==generation||owner()!==uid||active!==order||correcting!==id)return;
      if(result.error)throw result.error;
      if(result.data!==id)throw Error('correction-response-unconfirmed');
      resetCorrection();
      await refresh();
      if(owner()===uid&&active===order)$('payment-correction-result').textContent=state==='ready'
        ?'Запись отмечена как ошибочная и исключена из итогов.'
        :'Запись отмечена. Не удалось обновить историю: закройте окно и повторите загрузку оплат.';
    }catch(err){
      if(token!==generation||owner()!==uid||active!==order||correcting!==id)return;
      correctionPending=false;
      correctionUncertain=!knownRejection(err)&&err?.code!=='23505';
      if(err?.code==='23505'){
        resetCorrection();await refresh();
        if(owner()===uid&&active===order)$('payment-correction-result').textContent='Запись уже была отмечена как ошибочная.';
        return;
      }
      ui.textContent=err?.code==='23514'?'После исправления возвраты превысят поступления. Проверьте записи возвратов по заказу.':
        err?.code==='22023'?'Проверьте причину исправления.':
        knownRejection(err)?errorText(err):
        'Исправление не подтверждено. Повторите эту же отправку или вернитесь к истории.';
      updateForm();
    }
  });
  $('cash-refresh').addEventListener('click',refresh);
  $('finance-refresh').addEventListener('click',refresh);
  for(const id of ['finance-from','finance-to'])$(id).addEventListener('change',displayCash);
  document.querySelectorAll('[data-finance-period]').forEach(x=>x.addEventListener('click',displayCash));
  window.addEventListener('crm-auth',e=>{runtime=e.detail;reset();refresh();});
  window.addEventListener('crm-orders-rendered',()=>{if(location.hash==='#orders'){displayCards();displayOrder();}});
  function requestRefresh(){
    if(active)refreshAfterClose=true;
    else refresh();
  }
  window.addEventListener('crm-orders-changed',()=>{if(location.hash==='#orders')requestRefresh()});
  window.addEventListener('online',()=>{if(inFinance())requestRefresh()});
  document.addEventListener('visibilitychange',()=>{if(inFinance()&&!document.hidden)requestRefresh()});
  // Back/Forward can change the section even with a modal open. Check before
  // any section resets its state, otherwise a retry loses its original request id.
  window.addEventListener('crm-before-section-change',event=>{
    if(dialog.open&&!allowClose())event.preventDefault();
  });
  window.addEventListener('hashchange',()=>{reset();refresh();});
  refresh();
})();
