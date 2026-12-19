(() => {
'use strict';
// All editable inputs have at most two decimal places. Avoid binary floating
// point multiplication (e.g. 1.01 hours × 0.50 must round to 0.51, like numeric).
function minor(value){const text=String(value??'0');if(!/^\d+(\.\d{1,2})?$/.test(text))throw Error('invalid-number');const [whole,fraction='']=text.split('.');return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'))}
function amountCents(row){return row.pricing_mode==='fixed'?minor(row.fixed_amount):(minor(row.hours)*minor(row.hourly_rate)+50n)/100n}
function extraFor(orderId,rows){return rows.filter(r=>r.order_id===orderId&&r.accounting_mode==='additional').reduce((sum,r)=>sum+Number(minor(r.amount)),0)/100}
function create(runtime){
const base=CRMEquipmentCore.create(runtime.store);
const columns={equipment:'id,user_id,name,status,archived_at,hourly_rate,meter_kind',equipment_order_links:'order_id,equipment_id,user_id,work_hours,hourly_rate,work_distance,crm_revision',order_contractors:'id,user_id,order_id,created_at,equipment_type,equipment_name,contractor_name,phone,pricing_mode,hours,hourly_rate,fixed_amount,amount,accounting_mode,comment,crm_revision'};
async function all(table,owner){
  let selected=columns[table]||'*';
  for(;;){
    try{return await base.all(table,owner,selected)}
    catch(e){
      const optional=['work_distance','crm_revision'].find(column=>selected.split(',').includes(column)&&
        ['42703','PGRST204'].includes(e?.code)&&e?.message?.includes(column));
      if(!optional)throw {code:e?.code,status:e?.status,resource:table};
      selected=selected.split(',').filter(column=>column!==optional).join(',');
    }
  }
}
return {
  all,remove:base.remove,
  saveContractor:(row,original)=>base.save('order_contractors',row,original),
  saveOwned:(row,original)=>base.save('equipment_order_links',row,original)
};}
globalThis.CRMParticipationCore={minor,amountCents,extraFor,create};
})();
