(() => {
 'use strict';
 function visits(orders,today){
   const end=CRMScheduleCore.shift(today,6);
   return orders.filter(o=>['Согласован','В работе'].includes(o.status)&&o.order_date>=today&&o.order_date<=end)
     .sort((a,b)=>a.order_date.localeCompare(b.order_date)||
       (a.planned_start||'99').localeCompare(b.planned_start||'99')||a.id.localeCompare(b.id));
 }
 function service(machines,values,today){
   const current=new Map(values.map(x=>[x.equipment_id,x.current_value]));
   const active=machines.filter(m=>!m.archived_at&&m.status!=='Неактивна');
   const planned=active.filter(m=>m.next_service_date||m.next_service_meter!=null);
   const flagged=planned.map(m=>{
     // An incomplete snapshot must not turn a missed service into an all-clear.
     const effective=current.get(m.id);
     if(m.next_service_meter!=null&&(effective==null||effective===''||!Number.isFinite(Number(effective))))throw Error('invalid-meter');
     const reminder=CRMEquipmentCore.reminder({...m,next_service_meter:m.next_service_meter??null,meter_value:effective},today);
     return {machine:m,...reminder};
   }).filter(m=>m.level!=='ok').sort((a,b)=>Number(b.level==='due')-Number(a.level==='due')||a.machine.name.localeCompare(b.machine.name,'ru'));
   return {flagged,planned:planned.length,active:active.length};
 }
 const compact=new WeakSet();
 async function balance(store, owner, legacy) {
   if(!owner)throw Error('missing-owner');
   const {data,error}=await store.client.rpc('crm_home_balance',{},{get:true});
   if(!error){
     compact.add(store);
     const valid=(amount,count)=>typeof amount==='string'&&/^(0|[1-9]\d*)$/.test(amount)&&
       Number.isSafeInteger(count)&&count>=0&&(amount==='0')===(count===0)&&BigInt(amount)>=BigInt(count);
     if(data?.version!==1||data.user_id!==owner||!valid(data.due_cents,data.open_orders)||
         !valid(data.unrecorded_cents,data.unchecked))throw Error('invalid-balance');
     return {report:{completedDue:BigInt(data.due_cents),completedOpen:data.open_orders,
       completedUnrecorded:BigInt(data.unrecorded_cents),unrecordedCount:data.unchecked},legacy:false};
   }
   if(error.code!=='PGRST202'||compact.has(store))throw error;
   const snapshot=await CRMFinanceCore.readSnapshot(store,owner);
   if(snapshot)return {report:CRMPaymentsCore.summarize(snapshot.orders,snapshot.payments),legacy:false};
   const [orders,payments]=await legacy();
   if([...orders,...payments].some(r=>r.user_id!==owner) ||
      payments.some(p=>p.correction!==null &&
        (typeof p.correction?.reason!=='string'||!p.correction.reason.trim())))throw Error('incomplete-payments');
   return {report:CRMPaymentsCore.summarize(orders,payments),legacy:true};
 }
 globalThis.CRMHomeCore={visits,service,balance};
})();
