/* Supabase adapter. The browser uses only a publishable key and the user's JWT. */
(() => {
'use strict';
const STATUSES=['Новая заявка','Согласован','В работе','Выполнен','Отменён'];
const FIELDS=['client','phone','address','work','equipment','date','status','cost','expenses','comment'];
const COLUMNS='id,created_at,user_id,client_name,phone,order_date,address,work_type,equipment,amount,expenses,status,comment';
const AGENDA_COLUMNS=',planned_start,planned_end';
const REVISION_COLUMN=',crm_revision';
const missingColumn=(e,pattern)=>['42703','PGRST204'].includes(e?.code)&&pattern.test(e?.message||'');
const planned=o=>[o.plannedStart||'',o.plannedEnd||''];
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function valid(o){return o&&typeof o.id==='string'&&FIELDS.every(k=>['cost','expenses'].includes(k)?typeof o[k]==='number'&&Number.isFinite(o[k])&&o[k]>=0&&o[k]<=1e12:typeof o[k]==='string')&&!!o.client.trim()&&CRMScheduleCore.validDate(o.date)&&STATUSES.includes(o.status)&&(!planned(o).some(Boolean)||globalThis.CRMScheduleCore?.interval(...planned(o))===true)}
function toRow(o,userId,withAgenda=false){if(!valid(o)||!UUID.test(o.id)||!UUID.test(userId))throw Error('invalid-data');return {id:o.id,user_id:userId,client_name:o.client,phone:o.phone,order_date:o.date,address:o.address,work_type:o.work,equipment:o.equipment,amount:o.cost,expenses:o.expenses,status:o.status,comment:o.comment,...(withAgenda?{planned_start:o.plannedStart||null,planned_end:o.plannedEnd||null}:{})}}
function fromRow(r){const o={id:r.id,client:r.client_name,phone:r.phone??'',date:r.order_date,address:r.address??'',work:r.work_type??'',equipment:r.equipment??'',cost:r.amount===null?NaN:Number(r.amount),expenses:r.expenses===null?NaN:Number(r.expenses),status:r.status,comment:r.comment??''};if(Object.hasOwn(r,'planned_start')&&Object.hasOwn(r,'planned_end')){o.plannedStart=r.planned_start?.slice(0,5)||'';o.plannedEnd=r.planned_end?.slice(0,5)||'';}if(Object.hasOwn(r,'crm_revision')){
  if(!UUID.test(r.crm_revision))throw Error('schema-mismatch');
  o.revision=r.crm_revision;
}
if(!UUID.test(o.id)||!valid(o))throw Error('schema-mismatch');return o}
function same(a,b){return FIELDS.every(k=>a[k]===b[k])&&planned(a).every((v,i)=>v===planned(b)[i])}
function message(e){if(e?.message==='order-page-changed')return 'Список изменился во время загрузки. Обновите заказы повторно.';const code=String(e?.code||'');if(e?.message==='revision-unavailable')return 'Для безопасного изменения облачного заказа требуется обновление схемы Supabase. Введённые поля остались в форме.';if(e?.message==='order-conflict')return 'Заказ изменился на другом устройстве или стал недоступен. Введённые поля остались в форме.';if(e?.message==='delete-conflict')return 'Заказ изменился или стал недоступен. Обновите список и проверьте карточку перед удалением.';if(e?.message==='Machine unavailable')return 'Машина больше недоступна. Новый заказ не создан. Выбери другую машину или сохрани без привязки.';if(e?.message==='schedule-unavailable')return 'График пока не подключён. Обновите список заказов и попробуйте снова.';if(e?.message?.startsWith('Meter would be negative'))return 'Изменение дало бы отрицательное показание счётчика. Сверьте фактические показания техники и выполните корректировку; заказ не изменён.';if(code==='40001'||code==='40P01')return 'Заказ одновременно изменялся в другом окне. Операция отменена целиком; повторите сохранение. Введённые поля остались в форме.';if(['23503','23001'].includes(code)&&/crm_order_payments|order_balance/i.test(String(e?.message||'')+' '+String(e?.details||'')))return 'Заказ нельзя удалить: у него есть история оплат. Отмените заказ и при необходимости внесите фактический возврат.';if(['23503','23001'].includes(code))return 'Есть связанные записи техники. Сначала откройте «Техника», уберите все привязки заказа к машинам и связанные записи журнала. История не удалена.';if(e?.message==='schema-mismatch')return 'Структура заказов в Supabase отличается от ожидаемой. Проверьте типы полей, суммы и значения статусов по инструкции docs/SUPABASE.md. Данные не изменены.';if(e?.message==='session-changed')return 'Аккаунт изменился. Откройте заказ заново.';if(e?.message==='invalid-data')return 'Проверьте поля заказа и тип идентификаторов: ожидается UUID.';if(['PGRST116','42501'].includes(code))return 'Заказ недоступен или изменение запрещено. Обновите список и проверьте RLS-политики для вашего пользователя.';if(code==='23514')return 'Проверьте поля и статус заказа. Расходы нельзя уменьшить ниже уже внесённой детализации журнала техники. Сначала исправьте связанные записи.';if(['42P01','42703','PGRST204','PGRST205','22P02','23514'].includes(code))return 'Таблица orders, типы полей или статусы не соответствуют настройкам CRM. Проверьте docs/SUPABASE.md.';if(code==='23505')return 'Заказ с этим идентификатором уже существует. Обновите список; повторный заказ не создан.';if(e?.status===401||code==='PGRST301'||code==='refresh_token_not_found'||code==='refresh_token_already_used')return 'Сессия истекла. Войдите заново; несохранённые изменения не отправлены.';if(code==='invalid_credentials')return 'Неверный email или пароль.';if(code==='email_not_confirmed')return 'Email не подтверждён. Проверьте пользователя в Supabase Authentication.';if(e?.status===429)return 'Слишком много попыток. Подождите немного и повторите.';return 'Не удалось связаться с Supabase или выполнить запрос. Проверьте интернет, адрес проекта, Publishable key и RLS. Изменения не подтверждены; форму можно отправить повторно.'}
// A missing RPC permits the previous revision-filtered API only before discovery.
// Never replay a failed request via another transport.
const versioned=new WeakSet();
async function writeAtRevision(client,table,row,action,changes,legacy){
 const link=table==='equipment_order_links';
 const id=link?row.order_id:row.id;
 const {data,error}=await client.rpc('crm_write_at_revision',{
   p_table:table,p_id:id,p_equipment_id:link?row.equipment_id:null,
   p_expected_revision:row.crm_revision,p_action:action,p_changes:changes
 });
 if(error){
   if(error.code==='PGRST202'&&!versioned.has(client))return legacy();
   throw error;
 }
 versioned.add(client);
 if(!Array.isArray(data)||data.length>1)throw Error('schema-mismatch');
 if(!data.length)return {error:{code:'PGRST116'}};
 const saved=data[0];
 if(saved?.user_id!==row.user_id||!UUID.test(saved.crm_revision)||
    (link?saved.order_id!==id||saved.equipment_id!==row.equipment_id:saved.id!==id)||
    (action==='update')===(saved.crm_revision===row.crm_revision))throw Error('schema-mismatch');
 return {data:saved};
}
async function create(config){
 const settings=await CRMEnvironment.resolve(config);
 if(settings.mode==='local')return settings;
 const {origin:url,key,authKey,ordersKey,importAllowed,importLedgerPrefix,test}=settings;
 if(!globalThis.supabase?.createClient)throw Error('Не удалось загрузить библиотеку Supabase. Проверьте наличие vendor/supabase.js на GitHub Pages.');
 const options={auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false,storageKey:authKey}};
 if(test)options.global={fetch:CRMEnvironment.testFetch(url,globalThis.fetch.bind(globalThis))};
 const client=supabase.createClient(url,key,options);
 const table=()=>client.from('orders');
 function check(error){if(error)throw error}
 let agenda=null,revision=null;
 const selectColumns=(withAgenda,withRevision)=>COLUMNS+(withAgenda?AGENDA_COLUMNS:'')+(withRevision?REVISION_COLUMN:'');
 async function all(userId,probe=false){
   let withAgenda=probe||agenda!==false,withRevision=probe||revision!==false;
   for(;;){
     const result=[],seen=new Set();let offset=0;
     try{
       for(;;){
         const {data,error}=await table().select(selectColumns(withAgenda,withRevision)).eq('user_id',userId).order('created_at',{ascending:false}).order('id').range(offset,offset+499);
         check(error);if(!Array.isArray(data))throw Error('schema-mismatch');
         if(!data.length)break;
         for(const r of data){
           if(r.user_id!==userId)throw Error('schema-mismatch');
           if(seen.has(r.id))throw Error('order-page-changed');
           seen.add(r.id);
           result.push(fromRow(r));
         }
         // PostgREST may cap a nonempty page below the requested length.
         offset+=data.length;
       }
       agenda=withAgenda&&result.every(r=>Object.hasOwn(r,'plannedStart'));
       revision=withRevision;
       return result;
     }catch(e){
       if(withAgenda&&agenda!==true&&missingColumn(e,/\bplanned_(start|end)\b/))withAgenda=false;
       else if(withRevision&&revision!==true&&missingColumn(e,/\bcrm_revision\b/))withRevision=false;
       else throw e;
     }
   }
 }
 const columns=()=>selectColumns(agenda===true,revision===true);
 async function get(id,userId){const {data,error}=await table().select(columns()).eq('id',id).eq('user_id',userId).maybeSingle();check(error);if(data&&data.user_id!==userId)throw Error('schema-mismatch');return data?fromRow(data):null}
 async function save(o,userId,original,machineId=''){
   if(agenda!==true&&(planned(o).some(Boolean)||machineId))throw Error('schedule-unavailable');
   const row=toRow(o,userId,agenda===true);
   if(machineId){
     if(original||!UUID.test(machineId))throw Error('invalid-data');
     const {data,error}=await client.rpc('crm_create_order_for_machine',{p_order:row,p_equipment_id:machineId});
     check(error);if(data!==o.id)throw Error('schedule-unconfirmed');
     const verified=await get(o.id,userId);
     if(!verified)throw Error('schedule-unconfirmed');
     return verified;
   }
   if(original){
     if(original.id!==o.id)throw Error('invalid-data');
     if(!UUID.test(original.revision))throw Error('revision-unavailable');
     const previous=toRow(original,userId,agenda===true);
     const changes=Object.fromEntries(Object.entries(row).filter(([key,value])=>value!==previous[key]));
     if(Object.keys(changes).length){
       const {data,error}=await writeAtRevision(client,'orders',{...row,crm_revision:original.revision},
         'update',changes,()=>table().update(changes).eq('id',o.id).eq('user_id',userId)
           .eq('crm_revision',original.revision).select(columns()).single());
       if(!error)return fromRow(data);
       if(error.code!=='PGRST116')throw error;
     }
     const current=await get(o.id,userId);
     // A lost response can leave the intended values already committed.
     if(current&&(!Object.keys(changes).length||same(current,o)))return current;
     throw Error('order-conflict');
   }
   const {data,error}=await table().insert(row).select(columns()).single();
   if(error?.code==='23505'){
     const existing=await get(o.id,userId);
     if(existing&&same(existing,o))return existing;
   }
   check(error);
   return fromRow(data);
 }
 async function remove(order){
   if(!UUID.test(order.revision))throw Error('revision-unavailable');
   const {data,error}=await client.rpc('crm_delete_order_at_revision',{
     p_order_id:order.id,p_expected_revision:order.revision
   });
   if(error?.code==='P0001'&&error.message==='Order version changed or unavailable')throw Error('delete-conflict');
   check(error);
   if(data!==order.id)throw Error('delete-conflict');
 }
 async function migrationId(localId,userId){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['MyBusinessCRM.orders.v1',new URL(url).hostname,userId,localId])));const hex=Array.from(new Uint8Array(bytes).slice(0,16),b=>b.toString(16).padStart(2,'0')).join('');return hex.slice(0,8)+'-'+hex.slice(8,12)+'-8'+hex.slice(13,16)+'-a'+hex.slice(17,20)+'-'+hex.slice(20)}
 async function importOne(localOrder,userId){const o={...localOrder,id:await migrationId(localOrder.id,userId)};const existing=await get(o.id,userId);if(existing)return {id:o.id,state:same(o,existing)?'existing':'different'};
 // Never overwrite a row on conflict, even after a lost response or concurrent import.
 if(planned(o).some(Boolean)&&agenda!==true)throw Error('schedule-unavailable');
 const {error}=await table().upsert(toRow(o,userId,agenda===true),{onConflict:'id',ignoreDuplicates:true}).select('id');check(error);const verified=await get(o.id,userId);if(!verified)throw {code:'42501'};return {id:o.id,state:same(o,verified)?'saved':'different'}}
 return {mode:'cloud',client,all,get,save,remove,ordersKey,importAllowed,importLedgerPrefix,
   ...(importAllowed?{importOne,migrationId}:{}),scheduleAvailable:()=>agenda===true};
}
globalThis.CRMCloud={writeAtRevision,isRevision:value=>UUID.test(value),create,toRow,fromRow,valid,same,message,STATUSES,FIELDS};
})();
