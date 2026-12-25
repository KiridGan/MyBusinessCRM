(() => {
'use strict';
const TYPES=['Свободна','В работе','На ТО','В ремонте','Неактивна'],CATEGORIES=['ТО','Ремонт','Заправка','Прочее'];
const {cents,split}=CRMFinanceCore;
// Use the same kopeck rounding and UUID order as the finance summary.
function share(value,orderId,machineId,links){
  const ids=[...new Set(links.filter(l=>l.order_id===orderId).map(l=>l.equipment_id))].sort();
  const index=ids.indexOf(machineId);
  return index<0?0n:split(value,ids.length)[index];
}
function statistics(machineId,machinesExpenses,orders,links,from,to,contractors=[]){
  const inside=d=>(!from||d>=from)&&(!to||d<=to);
  const ids=new Set(links.filter(l=>l.equipment_id===machineId).map(l=>l.order_id));
  const assigned=orders.filter(o=>ids.has(o.id)&&inside(o.date));
  const journal=machinesExpenses.filter(e=>e.equipment_id===machineId&&inside(e.expense_date));
  let revenue=0n,orderCosts=0n,extra=0n,included=0n;
  const hired=new Map();
  for(const entry of contractors.filter(c=>c.accounting_mode==='additional')){
    hired.set(entry.order_id,(hired.get(entry.order_id)||0n)+cents(entry.amount));
  }
  for(const o of assigned){
    if(o.status==='Выполнен')revenue+=share(cents(o.cost),o.id,machineId,links);
    orderCosts+=share(cents(o.expenses),o.id,machineId,links)+share(hired.get(o.id)||0n,o.id,machineId,links);
  }
  for(const e of journal){
    if(e.accounting_mode==='additional')extra+=cents(e.amount);
    if(e.accounting_mode==='in_order')included+=cents(e.amount);
  }
  const rubles=value=>Number(value)/100;
  return {revenue:rubles(revenue),orderCosts:rubles(orderCosts),extra:rubles(extra),
    expenses:rubles(orderCosts+extra),profit:rubles(revenue-orderCosts-extra),included:rubles(included),
    orderCount:assigned.length};
}
function meterHint(machine,remaining){
  const unit=machine.meter_kind==='km'?'км':'мч';
  const value=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(Math.abs(remaining));
  if(remaining===0)return 'достигнут порог ТО';
  return (remaining<0?'порог превышен на ':'осталось ')+value+' '+unit;
}
function reminder(e,today){
  // The meter and its threshold both have scale 2 in PostgreSQL.
  const remaining=e.next_service_meter==null?null:
    Number(cents(e.next_service_meter)-cents(e.meter_value))/100;
  const overdue=(e.next_service_date&&e.next_service_date<=today)||(remaining!==null&&remaining<=0);
  const soon=!!(e.next_service_date&&e.next_service_date<=CRMScheduleCore.shift(today,7))||(remaining!==null&&remaining<=(e.service_warning_threshold??(e.meter_kind==='km'?100:10)));
  return {remaining,level:overdue?'due':soon?'soon':'ok',text:overdue?((remaining!==null&&remaining<0)||(e.next_service_date&&e.next_service_date<today)?'ТО просрочено':'Пора выполнить ТО'):soon?'Скоро плановое ТО':'ТО запланировано'}}
function error(e){if(e?.message==='page-changed')return 'Список изменился во время загрузки. Обновите данные повторно.';if(e?.message==='revision-unavailable')return 'Для безопасного изменения требуется обновление схемы Supabase. Введённые поля сохранены в форме.';if(e?.message==='row-conflict')return 'Запись изменилась на другом устройстве или стала недоступна. Введённые поля остались в форме. Перед повтором обновите данные и сверьте свои правки.';if(e?.message==='Machine unavailable')return 'Машина больше недоступна для новой привязки. Обновите парк.';const code=String(e?.code||'');if(e?.message?.startsWith('Use the actual-reading'))return 'Для изменения показаний используйте «Внести фактические показания». Единица счётчика после начала истории фиксирована.';if(e?.message?.startsWith('Meter would be negative'))return 'Изменение дало бы отрицательное показание. Сверьте фактические показания и выполните корректировку.';if(code==='40001'||code==='40P01')return 'Данные одновременно изменялись в другом окне. Эта операция отменена целиком. Повторите сохранение: введённые поля остались в форме.';if(['42P01','PGRST205','PGRST204','42703'].includes(code))return 'Таблицы техники ещё не настроены. Выполните SQL-миграцию из docs/EQUIPMENT.md и нажмите «Обновить».';if(['23503','23001'].includes(code))return 'Есть связанные заказы или записи журнала. Уберите связи перед удалением либо архивируйте технику. История сохранена.';if(code==='23505')return 'Такой инвентарный номер или привязка заказа уже существует. Обновите список и проверьте данные.';if(code==='23514')return 'Проверьте поля и суммы. Детализация не должна превышать расходы заказа. При наличии журнала нельзя менять единицу счётчика.';if(code==='42501'||code==='PGRST116')return 'Запись недоступна или действие запрещено RLS. Обновите данные и проверьте аккаунт.';if(e.message==='changed')return 'Аккаунт изменился. Повторите действие после входа.';return 'Не удалось выполнить запрос техники. Проверьте сеть и настройки Supabase. Сохранение не подтверждено; введённые данные можно отправить повторно.'}
function create(store){
const client=store.client;const check=r=>{if(r.error)throw r.error;return r.data};
async function all(table,owner,columns='*'){
  const list=[],seen=new Set();
  let offset=0;
  for(;;){
    let query=client.from(table).select(columns).eq('user_id',owner).order(table==='equipment_order_links'?'order_id':'id');
    if(table==='equipment_order_links')query=query.order('equipment_id');
    const data=check(await query.range(offset,offset+499));
    if(!Array.isArray(data)||data.some(r=>r.user_id!==owner))throw Error('changed');
    if(!data.length)return list;
    // An insert between offset pages can repeat the last item from the prior page.
    for(const row of data){
      const key=table==='equipment_order_links'?JSON.stringify([row.order_id,row.equipment_id]):row.id;
      if(seen.has(key))throw Error('page-changed');
      seen.add(key);
      list.push(row);
    }
    offset+=data.length;
  }
}
function rowKey(query,table,row){
  const owned=query.eq('user_id',row.user_id);
  return table==='equipment_order_links'
    ? owned.eq('order_id',row.order_id).eq('equipment_id',row.equipment_id)
    : owned.eq('id',row.id);
}
function write(table,original,action,changes){
  if(!CRMCloud.isRevision(original?.crm_revision))throw Error('revision-unavailable');
  return CRMCloud.writeAtRevision(client,table,original,action,changes,()=>{
    const source=client.from(table);
    const query=action==='delete'?source.delete():source.update(changes);
    const selected=rowKey(query,table,original).eq('crm_revision',original.crm_revision).select('*');
    if(action==='update')return selected.single();
    return selected.then(({data,error})=>error?{error}:data?.length===1?{data:data[0]}:{error:{code:'PGRST116'}});
  });
}
async function save(table,row,original=null){
  const matches=(value,expected)=>value===expected||
    (typeof expected==='number'&&value!==null&&Number(value)===expected);
  const changes=original
    ? Object.fromEntries(Object.entries(row).filter(([key,value])=>!matches(original[key],value)))
    : row;
  let result;
  if(original){
    if(Object.keys(changes).length)result=await write(table,original,'update',changes);
    if(result&&!result.error)return result.data;
    if(result?.error&&result.error.code!=='PGRST116')throw result.error;
  }else{
    result=await client.from(table).insert(row).select('*').single();
    if(!result.error)return result.data;
    if(result.error.code!=='23505')throw result.error;
  }
  const current=check(await rowKey(client.from(table).select('*'),table,row).maybeSingle());
  if(current&&Object.entries(changes).every(([key,value])=>matches(current[key],value)))return current;
  if(original)throw Error('row-conflict');
  throw result.error;
}
async function remove(table,original){
  const result=await write(table,original,'delete',{});
  if(result.error?.code==='PGRST116')throw Error('row-conflict');
  check(result);
}
return {all,save,remove,link:row=>save('equipment_order_links',row)}}
globalThis.CRMEquipmentCore={TYPES,CATEGORIES,statistics,reminder,meterHint,error,create};
})();
