/* Weekly equipment agenda. Only owner-scoped data; changes use the existing order form. */
(() => {
'use strict';
const $=id=>document.getElementById(id), core=globalThis.CRMScheduleCore;
const panel=$('agenda-panel'), form=$('order-form'), select=form.elements.agenda_machine;
const locale=new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'});
const short=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const fmt=(d,f)=>f.format(new Date(d+'T12:00:00Z'));
const MANUAL='manual';
let runtime,week=core.monday(core.day()),owner=null, gen=0, machines=[],links=[],phase='idle', machinePhase='idle', draft=null;
function available(){return !!owner&&runtime?.store?.scheduleAvailable?.();}
function el(tag,txt,cls){const node=document.createElement(tag);if(txt!==undefined)node.textContent=txt;if(cls)node.className=cls;return node;}
const active=m=>m&&!m.archived_at&&m.status!=='Неактивна';
const label=o=>o.plannedStart?o.plannedStart+'–'+o.plannedEnd:'Без времени';
function button(label,fn){const b=el('button',label,'secondary');b.type='button';b.addEventListener('click',fn);return b;}
function selection(){
  return draft&&!draft.orderId&&available()&&draft.machineId&&draft.machineId!==MANUAL
    ? {id:draft.machineId,name:draft.machineName||''} : null;
}
globalThis.CRMOrderMachine=Object.freeze({selection});
function updateForm(){
  const allowed=available()&&!!draft;
  $('agenda-fields').hidden=!allowed;
  const picker=allowed&&!draft.orderId;
  if(picker&&!draft.pickerShown){
    // Orders can be opened while the backend capability check is still loading.
    if(!draft.machineId&&form.elements.equipment.value.trim())draft.machineId=MANUAL;
    draft.pickerShown=true;
  }
  $('agenda-machine-field').hidden=!picker;
  $('order-equipment-text').hidden=picker&&draft.machineId!==MANUAL;
  $('order-equipment-label').textContent=draft?.orderId?'Описание техники':'Техника (вручную)';
  $('agenda-machine-retry').hidden=!picker||machinePhase!=='error';
  if(!allowed)return;
  if(picker){
    const picked=draft.machineId||'';
    const fleet=machines.filter(active);
    const availableMachine=fleet.find(m=>m.id===picked);
    if(availableMachine&&!draft.machineName)draft.machineName=availableMachine.name;
    // Keep a selected name stable across asynchronous reloads and retries.
    const options=[new Option('Не выбрана',''),
      ...fleet.map(m=>new Option(m.id===picked?draft.machineName||m.name:m.name,m.id))];
    if(picked!==MANUAL&&picked&&!availableMachine)
      options.push(new Option(draft.machineName||'Выбранная машина',picked));
    options.push(new Option('Другая техника (вручную)',MANUAL));
    // Do not rebuild the options on date/status changes or reset keyboard selection.
    if(select.options.length!==options.length||options.some((o,i)=>select.options[i].value!==o.value||select.options[i].text!==o.text))
      select.replaceChildren(...options);
    select.value=picked;
    $('agenda-machine-state').textContent=machinePhase==='error'?'Не удалось загрузить список техники.':
      machinePhase!=='ready'?'Загружаем твою технику…':
      picked&&picked!==MANUAL&&!availableMachine?'Этой машины больше нет в активном парке. Выбери другую или повтори сохранение, если связь оборвалась.':
      picked&&picked!==MANUAL?'Машина будет привязана к заказу. Фактические часы добавляются позже.':
      fleet.length?'':'В активном парке пока нет техники. Можно сохранить заказ без машины.';
  }
  const warning=$('agenda-warning');
  warning.hidden=true;warning.textContent='';
  if(phase!=='ready'||!runtime.ordersReady()){
    if(selection()){
      warning.textContent='Сейчас не удалось проверить занятость машины. Привязка будет проверена при сохранении.';
      warning.hidden=false;
    }
    return;
  }
  const ids=draft.orderId?links.filter(l=>l.order_id===draft.orderId).map(l=>l.equipment_id):
      selection()?[selection().id]:[];
  const hits=core.conflicts({id:draft.orderId??draft.draftId,date:form.elements.date.value,
    status:form.elements.status.value,plannedStart:form.elements.agenda_start.value,plannedEnd:form.elements.agenda_end.value},ids,runtime.getOrders(),links,true);
  if(hits.length){
    const unknown=hits.every(h=>h.uncertain);
    warning.textContent=(unknown?'На этот день уже есть заказ, время указано не везде: ':'Время пересекается с заказом: ')+
      hits.map(h=>h.order.client+' ('+label(h.order)+')').join(', ')+'. Сохранить можно.';
    warning.hidden=false;
  }
}
function render(){
  const show=available();
  panel.hidden=!show; $('agenda-days').replaceChildren();$('agenda-state').textContent='';$('agenda-retry').hidden=true;
  if(!show){updateForm();return;}
  $('agenda-range').textContent=fmt(week,short)+' — '+fmt(core.shift(week,6),short);
  if(!panel.open){updateForm();return;}
  if(phase!=='ready'||!runtime.ordersReady()){
    $('agenda-state').textContent=phase==='error'?'Не удалось сверить технику и заказы. График скрыт, чтобы не показать ложные свободные даты.':'Загружаем заказы и технику…';
    $('agenda-retry').hidden=phase!=='error';
    updateForm();return;
  }
  const orders=runtime.getOrders(), idx=new Map(machines.map(m=>[m.id,m]));
  const orderLinks=new Map();for(const l of links){if(!orderLinks.has(l.order_id))orderLinks.set(l.order_id,[]);orderLinks.get(l.order_id).push(l.equipment_id);}
  for(let i=0;i<7;i++){
    const date=core.shift(week,i), day=el('section',undefined,'agenda-day');
    day.append(el('h3',fmt(date,locale)+(date===core.day()?' · сегодня':'')));
    const dayOrders=orders.filter(o=>o.date===date&&o.status!=='Отменён').sort((a,b)=>(a.plannedStart||'').localeCompare(b.plannedStart||'')||a.client.localeCompare(b.client,'ru'));
    if(!dayOrders.length)day.append(el('p','Заказов в графике нет','eq-hint'));
    for(const o of dayOrders){
      const ids=orderLinks.get(o.id)||[];
      const tile=el('article',undefined,'agenda-order');
      tile.append(el('strong',o.client));
      if(o.work)tile.append(el('span',o.work,'agenda-meta'));
      tile.append(el('span',label(o)+' · '+o.status,'agenda-meta'),
        button('Открыть заказ',()=>runtime.openOrder(o.id)));
      for(const mid of ids.length?ids:[null]){
        const m=idx.get(mid), row=el('div',undefined,'agenda-machine');
        row.append(el('span',m?m.name+(m.archived_at?' (архив)':''):'Машина не привязана'));
        const hits=mid?core.conflicts(o,[mid],dayOrders,links):[];
        if(hits.length)row.append(el('small',hits.some(h=>!h.uncertain)?'Пересечение по времени':'Есть другой заказ, время не уточнено','agenda-warning'));
        if(active(m))row.append(button('Ещё заказ на этот день',()=>runtime.openDraft({date,machineId:m.id,equipmentName:m.name})));
        tile.append(row);
      }
      day.append(tile);
    }
    $('agenda-days').append(day);
  }
  updateForm();
}
async function refresh(){
  if(!available()||location.hash!=='#orders'){render();return;}
  if(!panel.open&&!draft){render();return;}
  const token=++gen, uid=owner;
  if(phase!=='ready')phase='loading';
  if(machinePhase!=='ready')machinePhase='loading';
  render();
  const api=CRMEquipmentCore.create(runtime.store);
  const [ms,ls]=await Promise.allSettled([api.all('equipment',uid,'id,user_id,name,archived_at,status'),
    api.all('equipment_order_links',uid,'user_id,order_id,equipment_id')]);
  if(token!==gen||uid!==owner)return;
  machines=ms.status==='fulfilled'?ms.value:[];
  links=ls.status==='fulfilled'?ls.value:[];
  machinePhase=ms.status==='fulfilled'?'ready':'error';
  phase=ms.status==='fulfilled'&&ls.status==='fulfilled'?'ready':'error';
  render();
}
function session(rt){
  runtime=rt;owner=rt?.store?.mode==='cloud'?rt?.user?.id:null;
  gen++;machines=[];links=[];draft=null;phase=machinePhase='idle';panel.open=false;week=core.monday(core.day());
  select.replaceChildren(new Option('Не выбрана',''));
  $('agenda-warning').textContent='';$('agenda-warning').hidden=true;
  $('agenda-machine-state').textContent='';
  render();
}
panel.addEventListener('toggle',()=>{if(panel.open)refresh();});
$('agenda-prev').addEventListener('click',()=>{week=core.shift(week,-7);render();});
$('agenda-now').addEventListener('click',()=>{week=core.monday(core.day());render();});
$('agenda-next').addEventListener('click',()=>{week=core.shift(week,7);render();});
$('agenda-retry').addEventListener('click',()=>$('reload-orders').click());
$('agenda-machine-retry').addEventListener('click',refresh);
window.addEventListener('crm-auth',e=>session(e.detail));
window.addEventListener('crm-order-form-open',e=>{
  draft={...e.detail,machineName:e.detail.machineId?form.elements.equipment.value:''};
  updateForm();refresh();
});
$('order-dialog').addEventListener('close',()=>{if(!$('order-dialog').open)draft=null;});
for(const key of ['date','status','agenda_start','agenda_end','agenda_machine']){
  form.elements[key].addEventListener('change',()=>{if(key==='agenda_machine'&&draft){
    const before=draft.machineId;
    draft.machineId=select.value;
    draft.machineName=machines.find(m=>m.id===select.value)?.name||'';
    if(select.value===MANUAL&&before!==MANUAL)form.elements.equipment.value='';
    if(!select.value)form.elements.equipment.value='';
    if(draft.machineName)form.elements.equipment.value=draft.machineName;
  }updateForm();});
}
for(const type of ['crm-orders-changed','crm-participation-changed','crm-equipment-changed','hashchange'])window.addEventListener(type,refresh);
window.addEventListener('crm-orders-stale',()=>{gen++;links=[];phase='error';render();});
session(globalThis.CRMRuntime);
})();
