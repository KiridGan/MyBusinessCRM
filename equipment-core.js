(() => {
'use strict';
const TYPES=['Свободна','В работе','На ТО','В ремонте','Неактивна'],CATEGORIES=['ТО','Ремонт','Заправка','Прочее'];
const cents=n=>Math.round(Number(n||0)*100);
// Split each order exactly once across its machines, conserving every kopeck.
// Stable UUID ordering assigns remainder kopecks consistently on every device.
function share(total,orderId,machineId,links){const ids=[...new Set(links.filter(l=>l.order_id===orderId).map(l=>l.equipment_id))].sort();const i=ids.indexOf(machineId);if(i<0)return 0;const value=cents(total),base=Math.floor(value/ids.length),remainder=value-base*ids.length;return base+(i<remainder?1:0)}
function statistics(machineId,machinesExpenses,orders,links,from,to,contractors=[]){const inside=d=>(!from||d>=from)&&(!to||d<=to);const ids=new Set(links.filter(l=>l.equipment_id===machineId).map(l=>l.order_id));const assigned=orders.filter(o=>ids.has(o.id)&&inside(o.date));const journal=machinesExpenses.filter(e=>e.equipment_id===machineId&&inside(e.expense_date));const revenue=assigned.filter(o=>o.status==='Выполнен').reduce((s,o)=>s+share(o.cost,o.id,machineId,links),0);const orderCosts=assigned.reduce((s,o)=>s+share(Number(o.expenses)+contractors.filter(c=>c.order_id===o.id&&c.accounting_mode==='additional').reduce((sum,c)=>sum+Number(c.amount),0),o.id,machineId,links),0);const extra=journal.filter(e=>e.accounting_mode==='additional').reduce((s,e)=>s+cents(e.amount),0);return {revenue:revenue/100,orderCosts:orderCosts/100,extra:extra/100,expenses:(orderCosts+extra)/100,profit:(revenue-orderCosts-extra)/100,included:journal.filter(e=>e.accounting_mode==='in_order').reduce((s,e)=>s+cents(e.amount),0)/100,orderCount:assigned.length}}
function reminder(e,today){const remaining=e.next_service_meter===null?null:Number(e.next_service_meter)-Number(e.meter_value);const overdue=(e.next_service_date&&e.next_service_date<=today)||(remaining!==null&&remaining<=0);const soon=!!(e.next_service_date&&e.next_service_date<=CRMScheduleCore.shift(today,7))||(remaining!==null&&remaining<=(e.service_warning_threshold??(e.meter_kind==='km'?100:10)));return {remaining,level:overdue?'due':soon?'soon':'ok',text:overdue?((remaining!==null&&remaining<0)||(e.next_service_date&&e.next_service_date<today)?'ТО просрочено':'Пора выполнить ТО'):soon?'Скоро плановое ТО':'ТО запланировано'}}
function error(e){const code=String(e?.code||'');if(e?.message?.startsWith('Use the actual-reading'))return 'Для изменения показаний используйте «Внести фактические показания». Единица счётчика после начала истории фиксирована.';if(e?.message?.startsWith('Meter would be negative'))return 'Изменение дало бы отрицательное показание. Сверьте фактические показания и выполните корректировку.';if(code==='40001'||code==='40P01')return 'Данные одновременно изменялись в другом окне. Эта операция отменена целиком. Повторите сохранение: введённые поля остались в форме.';if(['42P01','PGRST205','PGRST204','42703'].includes(code))return 'Таблицы техники ещё не настроены. Выполните SQL-миграцию из docs/EQUIPMENT.md и нажмите «Обновить».';if(['23503','23001'].includes(code))return 'Есть связанные заказы или записи журнала. Уберите связи перед удалением либо архивируйте технику. История сохранена.';if(code==='23505')return 'Такой инвентарный номер или привязка заказа уже существует. Обновите список и проверьте данные.';if(code==='23514')return 'Проверьте поля и суммы. Детализация не должна превышать расходы заказа. При наличии журнала нельзя менять единицу счётчика.';if(code==='42501'||code==='PGRST116')return 'Запись недоступна или действие запрещено RLS. Обновите данные и проверьте аккаунт.';if(e.message==='changed')return 'Аккаунт изменился. Повторите действие после входа.';return 'Не удалось выполнить запрос техники. Проверьте сеть и настройки Supabase. Сохранение не подтверждено; введённые данные можно отправить повторно.'}
function create(store){
const client=store.client;const check=r=>{if(r.error)throw r.error;return r.data};
async function all(table,owner,columns='*'){
  const list=[];
  let offset=0;
  for(;;){
    let query=client.from(table).select(columns).eq('user_id',owner).order(table==='equipment_order_links'?'order_id':'id');
    if(table==='equipment_order_links')query=query.order('equipment_id');
    const data=check(await query.range(offset,offset+499));
    if(!Array.isArray(data)||data.some(r=>r.user_id!==owner))throw Error('changed');
    if(!data.length)return list;
    list.push(...data);
    offset+=data.length;
  }
}
async function save(table,row,edit){const query=edit?client.from(table).update(row).eq('id',row.id).eq('user_id',row.user_id):client.from(table).insert(row);const r=await query.select('*').single();if(r.error?.code==='23505'&&!edit){const existing=check(await client.from(table).select('*').eq('id',row.id).eq('user_id',row.user_id).single());if(Object.keys(row).every(k=>existing[k]===row[k]||['amount','meter_value','next_service_meter'].includes(k)&&Number(existing[k])===row[k]))return existing}return check(r)}
async function remove(table,id,owner,equipmentId){let query=client.from(table).delete().eq(table==='equipment_order_links'?'order_id':'id',id).eq('user_id',owner);if(table==='equipment_order_links'){if(!equipmentId)throw Error('missing-machine');query=query.eq('equipment_id',equipmentId)}const data=check(await query.select('*'));if(!data?.length)throw {code:'PGRST116'}}
async function link(row){const result=await client.from('equipment_order_links').insert(row).select('*').single();if(result.error?.code==='23505')return check(await client.from('equipment_order_links').select('*').eq('order_id',row.order_id).eq('equipment_id',row.equipment_id).eq('user_id',row.user_id).single());return check(result)}
return {all,save,remove,link}}
globalThis.CRMEquipmentCore={TYPES,CATEGORIES,statistics,reminder,error,create};
})();
