/* A scheduled time is optional and is never a machine meter reading. */
(() => {
'use strict';
const DATE=/^\d{4}-\d{2}-\d{2}$/, TIME=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const busy=new Set(['Согласован','В работе']);
function day(d=new Date()){return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');}
function validDate(value){
  if(typeof value!=='string'||!DATE.test(value)||value.startsWith('0000-'))return false;
  const time=new Date(value+'T12:00:00Z');
  return !Number.isNaN(+time)&&time.toISOString().slice(0,10)===value;
}
function utc(d){if(!validDate(d))throw Error('schedule-date');return new Date(d+'T12:00:00Z');}
function shift(d,n){const t=utc(d);t.setUTCDate(t.getUTCDate()+n);return t.toISOString().slice(0,10);}
function monday(d){return shift(d,-((utc(d).getUTCDay()+6)%7));}
function interval(a='',b=''){return (!a&&!b)||(TIME.test(a)&&TIME.test(b)&&a<b);}
function conflicts(target, ids, orders, links, draft=false){
 if((!busy.has(target.status)&&!(draft&&target.status==='Новая заявка'))||!ids.length||!interval(target.plannedStart,target.plannedEnd))return [];
 const wanted=new Set(ids), linked=new Map();
 for(const x of links)if(wanted.has(x.equipment_id)){
   if(!linked.has(x.order_id))linked.set(x.order_id,[]);
   linked.get(x.order_id).push(x.equipment_id);
 }
 return orders.flatMap(o=>{
   if(o.id===target.id||o.date!==target.date||!busy.has(o.status)||!linked.has(o.id))return [];
   const uncertain=!target.plannedStart||!o.plannedStart;
   return uncertain||(o.plannedStart<target.plannedEnd&&target.plannedStart<o.plannedEnd)
     ? [{order:o,machineIds:linked.get(o.id),uncertain}]:[];
 });
}
globalThis.CRMScheduleCore={validDate,day,shift,monday,interval,conflicts};
})();
