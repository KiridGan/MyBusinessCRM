(() => {
'use strict';
const $=id=>document.getElementById(id);
const api=globalThis.CRMCloud, statuses=api.STATUSES,fields=api.FIELDS;
const form=$('order-form'),dialog=$('order-dialog'),reviewConflict=$('review-order-conflict');
const money=n=>new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',maximumFractionDigits:2}).format(n);
const cents=CRMFinanceCore.cents;
const profit=o=>Number(cents(o.cost)-cents(o.expenses))/100;
let store={mode:'blocked'},cloud=false,orders=[],editing=null,originalOrder=null,draftId=null,user=null,epoch=0,loading=false,busy=false,loaded=false,storageBroken=false,requestId=0;
let backupSnapshot=null;
window.addEventListener('load',()=>{const status=document.getElementById('participation-status');if(status&&!globalThis.CRMParticipation?.initialized){status.textContent='Не удалось запустить модуль «Техника и подрядчики». Проверьте загрузку order-participation.js, participation-core.js и equipment-core.js; обновите страницу. Заказы можно сохранять отдельно.';status.classList.add('order-error')}});
function publishSession(){globalThis.CRMRuntime={store,user,getOrders:()=>orders.slice(),ordersReady:()=>loaded&&$('storage-error').hidden,orderBusy:()=>busy,openOrder:id=>{const o=orders.find(o=>o.id===id);if(o)openForm(o)},openDraft:seed=>openForm(null,seed),renderOrders:()=>{renderOrders();controls();if(dialog.open)updateProfit()}};window.dispatchEvent(new CustomEvent('crm-auth',{detail:globalThis.CRMRuntime}))}
publishSession();
function error(text){$('storage-error').hidden=false;$('storage-error').textContent=text}
function canUse(){return store.mode==='local'||(cloud&&!!user)}
function controls(){const blocked=!canUse()||busy;for(const el of [$('add-order'),...document.querySelectorAll('#orders-view .order-actions button')])el.disabled=blocked;for(const el of form.querySelectorAll('button,input,select,textarea'))el.disabled=busy;$('reload-orders').disabled=busy||loading;$('logout').disabled=busy;$('login-form').querySelector('button').disabled=busy;$('auth-panel').hidden=!cloud||!!user;$('account-panel').hidden=!cloud||!user;$('account-email').textContent=user?.email||'';$('migration-panel').hidden=!store.importAllowed||!user;migrationInfo();}
function readLocal(){const raw=localStorage.getItem(store.ordersKey);const result=raw===null?[]:JSON.parse(raw);if(!Array.isArray(result)||!result.every(api.valid)||new Set(result.map(o=>o.id)).size!==result.length)throw Error('local-corrupt');return result}
function localConflict(){
  $('form-error').textContent='Заказ изменён или удалён в другой вкладке. Ваши правки остались в форме.';
  reviewConflict.hidden=false;
}
async function changeLocal(before,draft){
  busy=true;
  controls();
  $('order-message').textContent='';
  function write(){
    read();
    if(storageBroken){
      if(draft)$('form-error').textContent=$('storage-error').textContent;
      return;
    }
    const id=before?.id??draft.id;
    const current=orders.find(o=>o.id===id);
    if(before?(!current||!api.same(before,current)):current){
      renderOrders();
      if(draft)localConflict();
      else $('order-message').textContent='Заказ изменён или удалён в другой вкладке. Проверьте обновлённый список.';
      return;
    }
    const next=!before?[draft,...orders]:!draft?orders.filter(o=>o.id!==id)
      :orders.map(o=>o.id===id?{...o,...draft}:o);
    if(!persist(next))return;
    if(draft)dialog.close();
    renderOrders();
    $('order-message').textContent=!draft?'Заказ удалён.':before?'Заказ обновлён.':'Заказ добавлен.';
  }
  try{
    if(navigator.locks)await navigator.locks.request(store.ordersKey,write);
    else write();
  }catch{
    const message='Не удалось подтвердить запись локального заказа. Проверьте хранилище браузера.';
    if(draft)$('form-error').textContent=message;
    else error(message);
  }finally{busy=false;controls()}
}
function read(){try{orders=readLocal();storageBroken=false;loaded=true;$('storage-error').hidden=true}catch(e){storageBroken=true;loaded=false;error('Не удалось прочитать локальные заказы. Исходные данные не изменены. Не очищайте хранилище браузера; сохраните его резервную копию.')}}
function persist(next){if(storageBroken){$('form-error').textContent='Сначала устраните ошибку чтения локальных данных.';return false}try{localStorage.setItem(store.ordersKey,JSON.stringify(next));orders=next;return true}catch(e){const text='Не удалось сохранить изменения в браузере. Возможно, хранилище заполнено или запрещено. Заказ не изменён.';$('form-error').textContent=text;error(text);return false}}
for(const status of statuses){for(const select of [form.elements.status,$('order-filter')]){const option=document.createElement('option');option.value=option.textContent=status;select.append(option)}}
function node(tag,text,cls){const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el}
function renderOrders(){const list=$('order-list');list.replaceChildren();const query=$('order-search').value.trim().toLocaleLowerCase('ru-RU');const status=$('order-filter').value;const filtered=orders.filter(o=>(!status||o.status===status)&&(!query||[o.client,o.phone,o.address,o.work,o.equipment,o.comment,o.date].join(' ').toLocaleLowerCase('ru-RU').includes(query)));
$('orders-count').textContent=`Показано: ${filtered.length} из ${orders.length}`;
if(!filtered.length){const box=node('div',undefined,'empty');box.append(node('h2',orders.length?'Ничего не найдено':!canUse()?'Войдите в свой аккаунт':!loaded?'Заказы не загружены':'Заказов пока нет'),node('p',orders.length?'Измените запрос или сбросьте фильтры.':!canUse()?'Ваши заказы доступны после входа.':!loaded?'Нажмите «Обновить», чтобы повторить загрузку.':'Нажмите «Добавить заказ», чтобы записать первую заявку.'));list.append(box);return}
for(const o of filtered){
  const card=node('article',undefined,'order-item');card.dataset.orderId=o.id;
  const heading=node('div',undefined,'order-heading'), client=node('div',undefined,'order-client');
  const date=o.date.split('-').reverse().join('.');
  const time=node('time',date+(o.plannedStart&&o.plannedEnd?' · '+o.plannedStart+'–'+o.plannedEnd:''),'order-when');time.dateTime=o.date;
  client.append(node('h2',o.client),time);
  const badge=node('span',o.status,'status-pill');badge.dataset.status=o.status;heading.append(client,badge);card.append(heading);
  const contacts=node('div',undefined,'order-contacts');
  contacts.append(node('p',o.address.trim()||'Адрес не указан'),node('p',o.phone.trim()||'Телефон не указан'));
  card.append(contacts);
  const quick=node('div',undefined,'order-quick-actions');
  const link=(text,url)=>{const a=node('a',text,'order-quick-link');a.href=url;return a;};
  const phone=globalThis.CRMOrderCard?.dial(o.phone), map=globalThis.CRMOrderCard?.map(o.address);
  if(phone)quick.append(link('Позвонить',phone));
  if(map){
    const a=link('На карте',map);a.target='_blank';a.rel='noopener noreferrer';
    a.title='Поиск адреса в Яндекс Картах, новая вкладка';quick.append(a);
  }
  quick.append(node('div',undefined,'order-quick-payments'));
  card.append(quick,node('div',undefined,'order-payment-summary'));
  const facts=node('dl',undefined,'order-facts');
  const shownProfit=profit(o)-(globalThis.CRMParticipation?.extraFor(o.id)||0);
  const provisional=cloud&&!globalThis.CRMParticipation?.ready()?' (предварительно)':'';
  for(const [label,value,cls] of [['Вид работ',o.work||'—'],['Техника',o.equipment||'—'],
    ['Общая выручка',money(o.cost)],['Расходы'+provisional,money(Number(o.expenses)+(globalThis.CRMParticipation?.extraFor(o.id)||0))],
    ['Расчётная прибыль'+provisional,money(shownProfit),shownProfit<0?'negative':''],['Комментарий',o.comment||'—']]){
    const block=node('div');block.append(node('dt',label),node('dd',value,cls));facts.append(block);
  }
  card.append(facts);
  const actions=node('div',undefined,'order-actions');
  const edit=node('button','Редактировать','secondary');edit.type='button';edit.addEventListener('click',()=>openForm(o));
  const remove=node('button','Удалить','danger');remove.type='button';remove.addEventListener('click',()=>{
    if(!confirm(`Удалить заказ клиента «${o.client}» от ${date}? Это действие нельзя отменить.`))return;deleteOrder(o);
  });
  actions.append(edit,remove);card.append(actions);list.append(card);
}
window.dispatchEvent(new Event('crm-orders-rendered'))}

async function refresh(probe=false){if(!cloud||!user||loading||busy)return;const owner=user.id,version=epoch,id=++requestId;loading=true;controls();$('sync-state').textContent='Загружаем заказы…';try{const next=await store.all(owner,probe===true);if(epoch!==version||id!==requestId)return;orders=next;loaded=true;$('storage-error').hidden=true;renderOrders();window.dispatchEvent(new Event('crm-orders-changed'));$('sync-state').textContent='Обновлено: '+new Date().toLocaleTimeString('ru-RU')+'. Автообновление каждые 30 секунд.'}catch(e){if(epoch===version&&id===requestId){error(api.message(e));window.dispatchEvent(new Event('crm-orders-stale'));$('sync-state').textContent='Не удалось обновить. '+(loaded?'Показаны ранее загруженные данные.':'Повторите загрузку.')}}finally{if(epoch===version&&id===requestId){loading=false;controls()}}}
function updateProfit(){const state=document.getElementById('order-cost-state');if(state){state.hidden=!cloud||!!globalThis.CRMParticipation?.ready();state.textContent=state.hidden?'':'Данные подрядчиков не обновлены. Расчёт прибыли предварительный.'}const cost=Number(form.elements.cost.value),expenses=Number(form.elements.expenses.value);const valid=[form.elements.cost,form.elements.expenses].every(input=>input.validity.valid||input.validity.valueMissing);$('profit-preview').textContent=valid?money(profit({cost,expenses})-(globalThis.CRMParticipation?.extraFor(editing)||0)):'—'}
function openForm(order,seed){if(!canUse()||busy||dialog.open)return;originalOrder=order;editing=order?order.id:null;reviewConflict.hidden=true;draftId=editing||crypto.randomUUID();form.reset();$('form-error').textContent='';$('form-title').textContent=order?'Редактирование заказа':'Новый заказ';if(order){for(const k of fields)form.elements[k].value=order[k]}else{form.elements.date.value=CRMScheduleCore.day();form.elements.status.value=statuses[0];
if(seed?.date)form.elements.date.value=seed.date;
if(seed?.equipmentName)form.elements.equipment.value=seed.equipmentName;
}
form.elements.agenda_start.value=order?.plannedStart||'';
form.elements.agenda_end.value=order?.plannedEnd||'';
window.dispatchEvent(new CustomEvent('crm-order-form-open',{detail:{orderId:editing,draftId,machineId:seed?.machineId||''}}));
updateProfit();dialog.showModal();form.elements.client.focus()}
$('add-order').addEventListener('click',()=>openForm());for(const id of ['close-order','cancel-order'])$(id).addEventListener('click',()=>{if(!busy)dialog.close()});dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault()});form.elements.cost.addEventListener('input',updateProfit);form.elements.expenses.addEventListener('input',updateProfit);
const slotFields=[['date','date'],['plannedStart','agenda_start'],['plannedEnd','agenda_end']];
const reviewFields=fields.filter(key=>key!=='date').map(key=>[key,key]);
function reviewSlot(current,conflicts){
  // Date, start and end describe one appointment. Never combine competing intervals.
  const slot=order=>slotFields.map(([key])=>order[key]||'').join(' ');
  const draft=slotFields.map(([,name])=>form.elements[name].value).join(' ');
  if(draft===slot(originalOrder)){
    for(const [key,name] of slotFields)form.elements[name].value=current[key]||'';
  }else if(slot(current)!==slot(originalOrder)&&draft!==slot(current)){
    conflicts.push('Дата и время — '+slot(current).trim());
  }
}
reviewConflict.addEventListener('click',async ()=>{
  if(busy||!canUse()||!originalOrder)return;
  const version=epoch;
  busy=true;
  controls();
  try{
    const current=cloud?await store.get(originalOrder.id,user.id):readLocal().find(o=>o.id===editing);
    if(version!==epoch)return;
    if(!current){
      $('form-error').textContent='Заказ недоступен. Черновик остался в форме, его поля можно скопировать.';
      return;
    }
    const conflicts=[];
    reviewSlot(current,conflicts);
    for(const [key,name] of reviewFields){
      const input=form.elements[name],before=String(originalOrder[key]??''),latest=String(current[key]??'');
      const numeric=key==='cost'||key==='expenses';
      const entered=numeric&&input.value!==''?String(Number(input.value)):input.value.trim();
      if(input.value===before||entered===before)input.value=latest;
      else if(latest!==before&&entered!==latest){
        const label=input.labels?.[0]?.textContent.trim()||name;
        conflicts.push(label+' — '+(latest||'пусто'));
      }
    }
    originalOrder=current;
    reviewConflict.hidden=true;
    updateProfit();
    $('form-error').textContent=conflicts.length
      ? 'Вы и другое устройство изменили одни и те же поля. Актуальные значения ниже. Ваши значения остались в форме. Сверьте их перед сохранением.\n'+conflicts.join('\n')
      : 'Актуальные поля загружены. Ваши правки остались в форме. Проверьте заказ и сохраните его.';
  }catch(e){if(version===epoch)$('form-error').textContent=api.message(e)}
  finally{if(version===epoch){busy=false;controls()}}
});
form.addEventListener('submit',async event=>{event.preventDefault();if(!canUse()||busy)return;$('form-error').textContent='';if(!form.reportValidity())return;const order={id:draftId};
for(const key of fields){
  const entered=form.elements[key].value;
  order[key]=key==='cost'||key==='expenses'?Number(entered)
    :entered===originalOrder?.[key]?entered:entered.trim();
}
const schedule=cloud&&store.scheduleAvailable?.();
if(schedule){
  order.plannedStart=form.elements.agenda_start.value;
  order.plannedEnd=form.elements.agenda_end.value;
  if(!globalThis.CRMScheduleCore?.interval(order.plannedStart,order.plannedEnd)){$('form-error').textContent='Укажи оба времени. Окончание должно быть позже начала в тот же день.';return;}
}
const pick=globalThis.CRMOrderMachine?.selection();
const machine=!editing&&schedule?pick?.id||'':'';
if(machine&&!pick.name){$('form-error').textContent='Выбери другую машину или сохрани заказ без привязки.';return;}
if(machine)order.equipment=pick.name;
if(!api.valid(order)){$('form-error').textContent='Проверьте имя клиента, дату и неотрицательные суммы.';return}
if(!cloud){await changeLocal(originalOrder,order);return}
const version=epoch,owner=user.id;requestId++;loading=false;busy=true;controls();try{const saved=await store.save(order,owner,originalOrder,machine);if(version!==epoch)return;orders=editing?orders.map(o=>o.id===saved.id?saved:o):[saved,...orders.filter(o=>o.id!==saved.id)];loaded=true;dialog.close();$('storage-error').hidden=true;renderOrders();$('order-message').textContent=machine?'Заказ и выбранная машина сохранены. Фактические часы укажи в «Техника и подрядчики».':'Заказ сохранён в Supabase.';window.dispatchEvent(new Event('crm-orders-changed'))}catch(e){if(version===epoch){$('form-error').textContent=api.message(e);reviewConflict.hidden=e?.message!=='order-conflict'}}finally{if(version===epoch){busy=false;controls()}}});
async function deleteOrder(order){if(busy||!canUse())return;if(!cloud){await changeLocal(order,null);return}const version=epoch;requestId++;loading=false;busy=true;controls();try{await store.remove(order);if(version!==epoch)return;orders=orders.filter(o=>o.id!==order.id);renderOrders();$('order-message').textContent='Заказ удалён из Supabase.';window.dispatchEvent(new Event('crm-orders-changed'))}catch(e){if(version===epoch)error(api.message(e))}finally{if(version===epoch){busy=false;controls()}}}
$('order-search').addEventListener('input',renderOrders);$('order-filter').addEventListener('change',renderOrders);$('reset-filters').addEventListener('click',()=>{$('order-search').value='';$('order-filter').value='';renderOrders()});$('reload-orders').addEventListener('click',()=>refresh(true));
async function changeSession(session){const next=session?.user||null;if(next?.id===user?.id)return;epoch++;requestId++;loading=false;busy=false;user=next;orders=[];loaded=false;backupSnapshot=null;originalOrder=null;
editing=null;draftId=null;
if(dialog.open)dialog.close();
form.reset();$('login-form').reset();
reviewConflict.hidden=true;$('storage-error').textContent='';
$('sync-state').textContent='';$('form-error').textContent='';$('order-message').textContent='';$('storage-error').hidden=true;$('auth-error').textContent='';$('migration-message').textContent='';$('order-search').value='';$('order-filter').value='';publishSession();renderOrders();controls();migrationInfo();if(user)await refresh()}
$('login-form').addEventListener('submit',async event=>{event.preventDefault();if(busy||!cloud)return;busy=true;controls();$('auth-error').textContent='';const password=$('login-password').value;try{const {data,error:failure}=await store.client.auth.signInWithPassword({email:$('login-email').value.trim(),password});if(failure)throw failure;await changeSession(data.session)}catch(e){$('auth-error').textContent=api.message(e)}finally{$('login-password').value='';busy=false;controls()}});
$('logout').addEventListener('click',async()=>{if(busy)return;if(dialog.open&&!confirm('Выйти? Несохранённые изменения формы будут потеряны.'))return;busy=true;controls();try{const {error:failure}=await store.client.auth.signOut({scope:'local'});if(failure)throw failure;await changeSession(null)}catch(e){error('Не удалось выйти. '+api.message(e))}finally{busy=false;controls()}});
function migrationInfo(){if(!store.importAllowed||!user)return;try{const local=readLocal();$('migration-description').textContent=local.length?`Найдено локальных заказов: ${local.length}. Перенос будет выполнен только в аккаунт ${user.email}. Исходные записи останутся в браузере. Сначала скачайте резервную копию.`:'В этом браузере нет локальных заказов для переноса.';$('import-local').disabled=!local.length||busy||!backupSnapshot;$('export-local').disabled=busy}catch(e){$('migration-description').textContent='Локальные данные повреждены или недоступны. Импорт заблокирован, чтобы ничего не потерять. Резервную копию можно скачать без изменения исходных данных.';$('import-local').disabled=true}}
$('export-local').addEventListener('click',()=>{if(!store.importAllowed||!user)return;try{const raw=localStorage.getItem(store.ordersKey);const payload=JSON.stringify({format:'MyBusinessCRM.local-backup.v1',exported_at:new Date().toISOString(),source_key:store.ordersKey,raw},null,2);const url=URL.createObjectURL(new Blob([payload],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='MyBusinessCRM-orders-backup-'+new Date().toISOString().slice(0,10)+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);backupSnapshot=raw;$('migration-message').textContent='Резервная копия отправлена на скачивание. Убедитесь, что файл сохранён, прежде чем переносить заказы.';migrationInfo()}catch(e){$('migration-message').textContent='Браузер не разрешил скачать копию. Импорт не начат.'}});
$('import-local').addEventListener('click',async()=>{if(!store.importAllowed||!user||busy)return;let local;try{local=readLocal();if(!backupSnapshot||backupSnapshot!==localStorage.getItem(store.ordersKey))throw Error()}catch(e){backupSnapshot=null;migrationInfo();$('migration-message').textContent='Локальные данные изменились или недоступны. Скачайте свежую резервную копию.';return}if(!confirm(`Перенести ${local.length} заказов в аккаунт ${user.email}? Подтвердите, что резервная копия сохранена. Локальные данные останутся без изменений.`))return;
const version=epoch,owner=user.id;requestId++;loading=false;busy=true;controls();const ledgerKey=store.importLedgerPrefix+owner;let saved=0,existing=0,different=0;try{let ledger;try{ledger=JSON.parse(localStorage.getItem(ledgerKey)||'{}');if(!ledger||typeof ledger!=='object'||Array.isArray(ledger))throw Error()}catch(e){throw Error('migration-ledger')}
for(const order of local){if(version!==epoch)throw Error('session-changed');if(ledger[order.id]===JSON.stringify(order)){existing++;continue}const result=await store.importOne(order,owner);if(version!==epoch)throw Error('session-changed');if(result.state==='different'){different++;continue}if(result.state==='saved')saved++;else existing++;ledger[order.id]=JSON.stringify(order);localStorage.setItem(ledgerKey,JSON.stringify(ledger));$('migration-message').textContent=`Обработано: ${saved+existing+different} из ${local.length}.`}
$('migration-message').textContent=`Перенос завершён. Сохранено: ${saved}, уже перенесено: ${existing}, отличаются от облачной версии: ${different}. Отличающиеся записи не перезаписаны. Локальные данные и резервная копия сохранены.`;
}catch(e){if(version===epoch)$('migration-message').textContent=`Перенос остановлен. Подтверждено новых: ${saved}. `+(e.message==='migration-ledger'?'Не удалось прочитать журнал переноса. Исходные заказы сохранены.':api.message(e))+' Можно повторить перенос: существующие облачные записи не будут перезаписаны.'}finally{if(version===epoch){busy=false;controls();migrationInfo();await refresh()}}});
window.addEventListener('storage',event=>{if(store.ordersKey&&(event.key===store.ordersKey||event.key===null)){backupSnapshot=null;if(!cloud&&store.mode==='local'){read();renderOrders();if(dialog.open&&originalOrder&&(!storageBroken&&!orders.some(o=>o.id===editing&&api.same(o,originalOrder))))localConflict()}migrationInfo()}});
window.addEventListener('hashchange',()=>{if(location.hash!=='#orders'&&dialog.open&&!busy)dialog.close();if(location.hash==='#orders')refresh()});
window.addEventListener('online',refresh);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});setInterval(()=>{if(!document.hidden&&location.hash==='#orders')refresh()},30000);
controls();
(async()=>{
  try {
    store=await api.create(globalThis.CRM_CONFIG);
  } catch(e) {
    $('storage-description').textContent='Подключение не настроено. Проверьте конфигурацию.';
    if(document.documentElement.dataset.crmEnvironment==='test'){
      $('environment-error').textContent=e.message;
      $('environment-error').hidden=false;
    } else error(e.message);
    renderOrders();
    return;
  }
  cloud=store.mode==='cloud';
  publishSession();
  if(!cloud){
    $('storage-description').textContent='Supabase ещё не настроен: Publishable key добавляется в config.js. Пока заказы хранятся только в этом браузере (localStorage), без синхронизации. Очистка данных браузера удалит их.';
    read();
    renderOrders();
    controls();
    return;
  }
  $('storage-description').textContent='После входа заказы сохраняются в Supabase и доступны под вашим аккаунтом на других устройствах. Пароль не сохраняется; сессия входа хранится в этом браузере. На общем устройстве выходите из аккаунта.';
  renderOrders();
  controls();
  store.client.auth.onAuthStateChange((_event,session)=>{setTimeout(()=>changeSession(session),0)});
  store.client.auth.getSession().then(({data,error:failure})=>{
    if(failure)throw failure;
    return changeSession(data.session);
  }).catch(e=>{$('auth-error').textContent=api.message(e);controls()});
})();
})();
