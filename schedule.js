/* Weekly equipment agenda. Only owner-scoped data; changes use the existing order form. */
(() => {
'use strict';
const $=id=>document.getElementById(id), core=globalThis.CRMScheduleCore;
const panel=$('agenda-panel'), form=$('order-form'), select=form.elements.agenda_machine;
const locale=new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'});
const short=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const fmt=(d,f)=>f.format(new Date(d+'T12:00:00Z'));
let runtime,week=core.monday(core.day()),owner=null, gen=0, machines=[],links=[],phase='idle', draft=null;
function available(){return !!owner&&runtime?.store?.scheduleAvailable?.();}
function el(tag,txt,cls){const node=document.createElement(tag);if(txt!==undefined)node.textContent=txt;if(cls)node.className=cls;return node;}
const active=m=>m&&!m.archived_at&&m.status!=='Неактивна';
const label=o=>o.plannedStart?o.plannedStart+'–'+o.plannedEnd:'Без времени';
function button(label,fn){const b=el('button',label,'secondary');b.type='button';b.addEventListener('click',fn);return b;}
function updateForm(){
  const allowed=available()&&!!draft;
  $('agenda-fields').hidden=!allowed;
  $('agenda-machine-field').hidden=!allowed||!!draft?.orderId||phase!=='ready';
  if(!allowed)return;
  const warning=$('agenda-warning');
  warning.hidden=true;warning.textContent='';
  if(phase!=='ready'){
    if(draft.machineId){
      warning.textContent='Выбранная машина сохранится вместе с заказом. Сейчас проверить занятость не удалось.';
      warning.hidden=false;
    }
    return;
  }
  const picked=select.value||draft.machineId||'';
  if(!draft.orderId){
    select.replaceChildren(new Option('Не выбрана',''));
    for(const m of machines.filter(active))select.add(new Option(m.name,m.id));
    if(picked&&!machines.some(m=>m.id===picked&&active(m))) select.add(new Option('Машина недоступна — выбери другую',picked));
    select.value=picked;
  }
  const ids=draft.orderId?links.filter(l=>l.order_id===draft.orderId).map(l=>l.equipment_id):
      select.value?[select.value]:[];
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
      tile.append(el('strong',o.client),el('span',label(o)+' · '+o.status,'agenda-meta'),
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
  if(!available()||location.hash!=='#orders'||!runtime.ordersReady()){if(phase!=='error')phase='idle';render();return;}
  if(!panel.open&&!draft){render();return;}
  const token=++gen, uid=owner;
  if(phase!=='ready')phase='loading';
  render();
  try{
    const api=CRMEquipmentCore.create(runtime.store);
    const [ms,ls]=await Promise.all([api.all('equipment',uid,'id,user_id,name,archived_at,status'),
      api.all('equipment_order_links',uid,'user_id,order_id,equipment_id')]);
    if(token!==gen||uid!==owner)return;
    machines=ms;links=ls;phase='ready';
  }catch{if(token===gen&&uid===owner){machines=[];links=[];phase='error';}}
  if(token===gen&&uid===owner)render();
}
function session(rt){
  runtime=rt;owner=rt?.store?.mode==='cloud'?rt?.user?.id:null;
  gen++;machines=[];links=[];draft=null;phase='idle';panel.open=false;week=core.monday(core.day());render();
}
panel.addEventListener('toggle',()=>{if(panel.open)refresh();});
$('agenda-prev').addEventListener('click',()=>{week=core.shift(week,-7);render();});
$('agenda-now').addEventListener('click',()=>{week=core.monday(core.day());render();});
$('agenda-next').addEventListener('click',()=>{week=core.shift(week,7);render();});
$('agenda-retry').addEventListener('click',()=>$('reload-orders').click());
window.addEventListener('crm-auth',e=>session(e.detail));
window.addEventListener('crm-order-form-open',e=>{
  draft=e.detail;
  select.replaceChildren(new Option('Не выбрана',''));
  updateForm();refresh();
});
$('order-dialog').addEventListener('close',()=>{if(!$('order-dialog').open)draft=null;});
for(const key of ['date','status','agenda_start','agenda_end','agenda_machine']){
  form.elements[key].addEventListener('change',()=>{if(key==='agenda_machine'&&draft)draft.machineId=select.value;updateForm();});
}
for(const type of ['crm-orders-changed','crm-participation-changed','crm-equipment-changed','hashchange'])window.addEventListener(type,refresh);
window.addEventListener('crm-orders-stale',()=>{gen++;machines=[];links=[];phase='error';render();});
session(globalThis.CRMRuntime);
})();
