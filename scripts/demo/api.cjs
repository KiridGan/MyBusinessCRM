// Local synthetic owners only. This module has no network client or SQL input field.
const {actor}=require('./data.cjs');
const tables=new Set(['orders','equipment','equipment_expenses','equipment_order_links','order_contractors',
  'crm_order_payments','crm_order_payment_voids','equipment_meter_events']);
const functions=new Set(['crm_finance_snapshot','crm_meter_snapshot','crm_home_balance','crm_record_order_payment',
  'crm_void_order_payment','crm_create_order_for_machine','crm_delete_order_at_revision','crm_write_at_revision','crm_meter_confirm']);
const id=key=>{
  if(typeof key!=='string'||!/^[a-z][a-z0-9_]{0,62}$/.test(key))throw Error('Bad column');
  return '"'+key+'"';
};
async function dispatch(db,request){
  const {account,table,rpc,args,insert,filters=[],sort=[],limit=500,offset=0,one}=request;
  const values=[];
  function bind(x){
    values.push(x!==null && typeof x==='object'?JSON.stringify(x):x);
    return '$'+values.length;
  }
  let sql;
  if(rpc){
    if(!functions.has(rpc))throw Error('Bad RPC');
    const params=Object.entries(args||{}).map(([k,v])=>id(k)+'=>'+bind(v));
    sql='select public.'+id(rpc)+'('+params.join(',')+') as result';
  }else{
    if(!tables.has(table))throw Error('Bad table');
    const source='public.'+id(table);
    if(insert){
      const fields=Object.keys(insert).map(id);
      sql='insert into '+source+' ('+fields.join(',')+') values ('+
        Object.values(insert).map(bind).join(',')+') returning to_jsonb('+id(table)+') as result';
    }else{
      const where=filters.map(([k,op,v])=>'t.'+id(k)+(op==='lt'?'<':'=')+bind(v));
      const order=sort.map(([k,asc])=>'t.'+id(k)+(asc?' asc':' desc'));
      if(!Number.isSafeInteger(limit)||limit<0||limit>500||!Number.isSafeInteger(offset)||offset<0)throw Error('Bad range');
      const correction=table==='crm_order_payments'?` || jsonb_build_object('correction',
        (select jsonb_build_object('reason',v.reason,'created_at',v.created_at)
        from public.crm_order_payment_voids v where v.payment_id=t.id))`:'';
      sql='select to_jsonb(t)'+correction+' as result from '+source+' t'+
        (where.length?' where '+where.join(' and '):'')+(order.length?' order by '+order.join(','):'')+
        ' limit '+bind(limit)+' offset '+bind(offset);
    }
  }
  return db.transaction(async tx=>{
    await actor(tx,account);
    const {rows}=await tx.query(sql,values);
    if(rpc)return {data:rows[0].result};
    if(one){
      if(rows.length>1||(!rows.length&&one==='single'))return {error:{code:'PGRST116'}};
      return {data:rows[0]?.result??null};
    }
    return {data:rows.map(r=>r.result)};
  });
}
module.exports={dispatch};
