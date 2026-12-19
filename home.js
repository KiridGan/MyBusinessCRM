/* Private, read-only work overview. No cloud requests without an active account. */
(() => {
'use strict';
const $=id=>document.getElementById(id);
const el=(tag,txt,cls)=>{const n=document.createElement(tag);if(txt!==undefined)n.textContent=txt;if(cls)n.className=cls;return n};
const dateFormat=new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'});
const shortDate=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',timeZone:'UTC'});
const formatDate=(d,fmt=dateFormat)=>fmt.format(new Date(d+'T12:00:00Z'));
const number=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const money=n=>number.format(n/100n)+(n%100n?','+String(n%100n).padStart(2,'0'):'')+' ₽';
const sections=['visits','cash','service'];
let runtime, generation=0, loading=false;
const here=()=>!location.hash||location.hash==='#';
const owner=()=>runtime?.store?.mode==='cloud'?runtime?.user?.id:null;
function show(){
  $('home-signin').hidden=!!owner();
  $('home-signin-note').textContent=runtime?.store?.mode==='local'
    ?'Открой заказы, чтобы работать с данными, сохранёнными в этом браузере.'
    :runtime?.store?.mode==='blocked'?'Подключение к CRM не настроено. Подробности в разделе «Заказы».'
    :'Заказы, оплаты и техника видны только в твоём аккаунте.';
  $('home-cards').hidden=!owner();$('home-refresh').hidden=!owner();$('home-refresh').disabled=loading;
  const today=CRMScheduleCore.day();$('home-date').dateTime=today;$('home-date').textContent=formatDate(today);
}
function help(kind,text){$('home-'+kind).replaceChildren(el('p',text));}
function list(kind,items,render){
  const box=$('home-'+kind), ul=el('ul',undefined,'work-data-list');
  for(const item of items.slice(0,3))ul.append(render(item));
  box.replaceChildren(ul);
  if(items.length>3)box.append(el('p','Ещё '+(items.length-3)+' в разделе «'+(kind==='visits'?'Заказы':'Техника')+'».'));
}
function paintVisits({orders,machines}){
  if(!orders.length){help('visits','На ближайшие 7 дней нет согласованных заказов.');return;}
  list('visits',orders,o=>{
    const row=el('li'),date=el('div'),detail=el('div');
    date.append(el('strong',formatDate(o.order_date,shortDate)),el('span',o.planned_start&&o.planned_end?o.planned_start.slice(0,5)+'–'+o.planned_end.slice(0,5):'Время не указано'));
    detail.append(el('strong',o.client_name||'Заказ'));
    if(o.work_type)detail.append(el('span',o.work_type));
    detail.append(el('span',machines?.get(o.id)?.join(', ')||
      (machines?'Машина не привязана':'Технику не удалось загрузить')));
    row.append(date,detail);return row;
  });
}
function paintCash({report,legacy}){
  const box=$('home-cash');
  box.replaceChildren(el('p',money(report.completedDue),'work-number'),
    el('p',report.completedOpen?'Заказов с остатком: '+report.completedOpen+'.':'Нет выполненных заказов с остатком по внесённым оплатам.'));
  if(report.unrecordedCount)box.append(el('p','Нужно сверить: '+report.unrecordedCount+'. Эти заказы не включены в долг.'));
  if(legacy)box.append(el('p','Старая схема. Заказы и оплаты загружены раздельно.'));
}
function paintService(report){
  if(!report.flagged.length){
    help('service',!report.active?'Нет активной техники.':report.planned?'Нет ближайших или просроченных ТО по заданным срокам.':'Сроки ТО пока не заданы.');return;
  }
  list('service',report.flagged,x=>{
    const row=el('li'),m=x.machine;
    const desc=[];
    if(x.remaining!==null)desc.push(CRMEquipmentCore.meterHint(m,x.remaining));
    if(m.next_service_date)desc.push('по плану '+formatDate(m.next_service_date,shortDate));
    row.append(el('strong',m.name),el('span',x.text+(desc.length?' · '+desc.join(', '):''),x.level==='due'?'work-alert':'work-soon'));
    return row;
  });
}
function session(rt){
  runtime=rt;generation++;loading=false;
  for(const s of sections)$('home-'+s).replaceChildren();
  show();refresh();
}
async function refresh(){
  const uid=owner();if(!here()||!uid||loading)return;
  loading=true;const token=++generation;show();
  for(const s of sections)help(s,'Обновляем…');
  const api=CRMEquipmentCore.create(runtime.store), today=CRMScheduleCore.day();
  const guard=()=>token===generation&&uid===owner();
  const error=(s)=>help(s,'Данные не загрузились. Нажми «Обновить».');
  const orderCols='id,user_id,client_name,work_type,order_date,status,amount';
  const base=(async()=>{
    try{return await api.all('orders',uid,orderCols+',planned_start,planned_end');}
    catch(e){if(!['42703','PGRST204'].includes(e?.code)||!/planned_(start|end)/.test(e?.message||''))throw e;return api.all('orders',uid,orderCols);}
  })();
  const machines=api.all('equipment',uid,'id,user_id,name,archived_at,status,next_service_date,next_service_meter,meter_value,meter_kind,service_warning_threshold');
  const lookups=Promise.all([machines,api.all('equipment_order_links',uid,'user_id,order_id,equipment_id')]).then(([ms,ls])=>{
    const names=new Map(ms.map(m=>[m.id,m.name])), idx=new Map();
    for(const l of ls){const name=names.get(l.equipment_id);if(!name)continue;if(!idx.has(l.order_id))idx.set(l.order_id,[]);idx.get(l.order_id).push(name);}
    return idx;
  }).catch(()=>null);
  const balance=CRMHomeCore.balance(runtime.store,uid,()=>{
    if(!guard())throw Error('inactive-session');
    return Promise.all([base,api.all('crm_order_payments',uid,'id,user_id,order_id,kind,amount,paid_on,correction:crm_order_payment_voids(reason)')]);
  });
  const snapshot=(async()=>{
    const r=await runtime.store.client.rpc('crm_meter_snapshot',{});
    if(r.error)throw r.error;
    if(!Array.isArray(r.data?.machines))throw Error('invalid-meter-snapshot');
    return r.data.machines;
  })();
  const settle=(kind,p,fn)=>p.then(data=>{if(guard())fn(data);}).catch(()=>{if(guard())error(kind)});
  await Promise.all([
    settle('visits',Promise.all([base,lookups]),([os,ms])=>paintVisits({orders:CRMHomeCore.visits(os,today),machines:ms})),
    settle('cash',balance,paintCash),
    settle('service',Promise.all([machines,snapshot]),([ms,values])=>paintService(CRMHomeCore.service(ms,values,today)))
  ]);
  if(guard()){loading=false;show();}
}
$('home-refresh').addEventListener('click',refresh);
window.addEventListener('crm-auth',e=>session(e.detail));
window.addEventListener('hashchange',()=>{if(!here()){generation++;loading=false;}else{show();refresh();}});
window.addEventListener('online',refresh);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
setInterval(()=>{if(!document.hidden)refresh();},60000);
session(globalThis.CRMRuntime);
})();
