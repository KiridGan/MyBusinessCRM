// Opt in only. The CLI uses fresh synthetic accounts on the confirmed test project.
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {project,origin,profilePath,validProfile,promptMac}=require('./test-profile.cjs');
for(const name of ['schedule','finance','payments','equipment','home'])require('../'+name+'-core.js');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const isID=id=>typeof id==='string'&&uuid.test(id);
class CheckFailed extends Error {}
function check(ok,label){if(!ok)throw new CheckFailed(label);}
async function run(profile,env,send){
  check(env.CRM_TEST_WRITE_TARGET===project&&validProfile(profile),'target');
  const accounts=['A','B'].map(s=>({email:env['CRM_TEST_EMAIL_'+s],password:env['CRM_TEST_PASSWORD_'+s],id:env['CRM_TEST_ID_'+s]}));
  check(accounts.every(a=>a.email?.trim()&&a.password&&isID(a.id))&&
    accounts[0].id.toLowerCase()!==accounts[1].id.toLowerCase()&&
    accounts[0].email.trim().toLowerCase()!==accounts[1].email.trim().toLowerCase(),'accounts');
  const sessions=[];
  async function request(session,path,method='GET',body){
    const headers={apikey:profile.publishableKey,'Content-Type':'application/json'};
    if(session)headers.Authorization='Bearer '+session.access_token;
    if(path.startsWith('/rest/v1/')&&!path.includes('/rpc/')&&method!=='GET')headers.Prefer='return=representation';
    const response=await send(origin+path,{method,headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
    const data=response.status===204?null:await response.json();
    return {ok:response.ok,status:response.status,data};
  }
  async function login({email,password,id}){
    const r=await request(null,'/auth/v1/token?grant_type=password','POST',{email,password});
    // Even an unexpected identity must have its newly issued session signed out.
    if(r.ok&&r.data?.access_token)sessions.push(r.data);
    check(r.ok&&r.data?.access_token&&r.data.user?.id===id&&r.data.user.role==='authenticated','identity');
    const who=await request(r.data,'/auth/v1/user');
    check(who.ok&&who.data?.id===id&&who.data.role==='authenticated'&&!who.data.is_anonymous,'active user');
    return r.data;
  }
  let failure,result;
  try{
    for(const account of [...accounts,accounts[0]])await login(account);
    check(new Set(sessions.map(s=>s.access_token)).size===3,'independent sessions');
    result=await exercise(request,...sessions);
  }catch(error){failure=error;}
  const loggedOut=await Promise.all(sessions.map(s=>request(s,'/auth/v1/logout?scope=local','POST').then(r=>r.ok,()=>false)));
  if(!loggedOut.every(Boolean))throw new CheckFailed('logout incomplete',{cause:failure});
  if(failure)throw failure;
  return result;
}

async function exercise(request,a,b,a2){
  const rest='/rest/v1/',rpc=rest+'rpc/',owner=a.user.id;
  const orderRows=rest+'orders?select=id,user_id,crm_revision,comment,status,order_date,planned_start,planned_end';
  const id=randomUUID(),target=orderRows+'&id=eq.'+id;
  const day='2026-01-10',devices=[a,a2];
  async function must(session,path,method,body){
    const r=await request(session,path,method,body);
    check(r.ok,'request '+path.split('?')[0]);
    return r.data;
  }
  async function one(...args){
    const rows=await must(...args);
    check(Array.isArray(rows)&&rows.length===1&&rows[0].user_id===args[0].user.id,'owned row');
    return rows[0];
  }
  async function blocked(session,path,method,body){
    const r=await request(session,path,method,body);
    check((session&&r.ok&&Array.isArray(r.data)&&r.data.length===0)||
      ([401,403].includes(r.status)&&r.data?.code==='42501'),'isolation');
  }
  async function expectError(session,name,payload,code){
    const r=await request(session,rpc+name,'POST',payload);
    check(!r.ok&&r.data?.code===code,'rejection '+name);
  }
  const store=s=>({client:{rpc:async name=>({data:await must(s,rpc+name)})}});
  const report=s=>CRMFinanceCore.readSnapshot(store(s),s.user.id);
  const meters=s=>must(s,rpc+'crm_meter_snapshot','POST',{});
  // Refuse to mix a new trial with previous runs or unrelated business data.
  for(const s of [a,b]){
    for(const table of ['orders','equipment']){
      const rows=await must(s,rest+table+'?select=id&limit=1');
      check(Array.isArray(rows)&&!rows.length,'nonempty test account');
    }
    const f=await report(s);
    check(['orders','payments','equipment','links','contractors','expenses'].every(k=>!f[k].length),'initial report');
    check((await meters(s)).machines.length===0,'initial fleet');
  }
  await blocked(null,target);
  await blocked(null,rpc+'crm_finance_snapshot');
  const draft={id,user_id:owner,client_name:'Synthetic A',order_date:day,status:'Согласован',amount:'100.01',
    expenses:'10.00',phone:'',address:'',work_type:'',equipment:'',comment:'',planned_start:'09:00',planned_end:'10:00'};
  const tempID=randomUUID(),other=orderRows+'&id=eq.'+tempID;
  const temp=await one(b,orderRows,'POST',{...draft,id:tempID,user_id:b.user.id,client_name:'Synthetic B'});
  check(temp.id===tempID&&isID(temp.crm_revision),'B insert');
  await blocked(a,other);
  const remove='crm_delete_order_at_revision';
  const removal={p_order_id:tempID,p_expected_revision:temp.crm_revision};
  await expectError(a,remove,removal,'P0001');
  check(await must(b,rpc+remove,'POST',removal)===tempID&&(await must(b,other)).length===0,'versioned delete');

  const km=randomUUID(),hours=randomUUID();
  const fleet=rest+'equipment?select=id,user_id,name,status,meter_kind,meter_value,next_service_meter';
  for(const [machine,kind] of [[km,'km'],[hours,'hours']]){
    const created=await one(a,fleet,'POST',{id:machine,name:'Synthetic '+kind,meter_kind:kind,next_service_meter:kind==='km'?12:100});
    check(created.id===machine,'equipment');
    await blocked(b,fleet+'&id=eq.'+machine);
    const activation={p_equipment_id:machine,p_action:'activation',p_value:0,p_expected_version:0,
      p_reason:'Synthetic',p_request_id:randomUUID()};
    await expectError(b,'crm_meter_confirm',activation,'42501');
    await must(a,rpc+'crm_meter_confirm','POST',activation);
  }
  const quick={p_order:draft,p_equipment_id:km};
  for(const s of devices)check(await must(s,rpc+'crm_create_order_for_machine','POST',quick)===id,'repeat create');
  const initial=await one(a2,target);
  check(initial.id===id&&isID(initial.crm_revision)&&CRMHomeCore.visits([initial],day).length===1&&
    initial.planned_start==='09:00:00'&&initial.planned_end==='10:00:00','agenda');
  await blocked(null,target,'PATCH',{comment:'synthetic'});
  await blocked(b,target);
  await blocked(b,target,'PATCH',{comment:'synthetic'});
  await blocked(b,target,'DELETE');
  await blocked(a,target,'PATCH',{user_id:b.user.id});

  const write='crm_write_at_revision';
  const mutation=(revision,changes)=>({p_table:'orders',p_id:id,p_equipment_id:null,
    p_expected_revision:revision,p_action:'update',p_changes:changes});
  const edit=(s,rev,changes)=>must(s,rpc+write,'POST',mutation(rev,changes));
  await blocked(a,target,'PATCH',{comment:'No revision'});
  await blocked(a,target,'DELETE');
  await blocked(null,rpc+write,'POST',mutation(initial.crm_revision,{amount:1}));
  await blocked(null,rpc+'crm_home_balance');
  await expectError(a,write,mutation(null,{amount:1}),'22023');
  await expectError(a,write,mutation(initial.crm_revision,{user_id:b.user.id}),'22023');
  check((await edit(b,initial.crm_revision,{amount:1})).length===0,'foreign revision');
  const pendingEdits=await Promise.allSettled(devices.map((s,i)=>edit(s,initial.crm_revision,{comment:'Synthetic '+i})));
  check(pendingEdits.every(x=>x.status==='fulfilled'),'edit confirmation');
  const edits=pendingEdits.map(x=>x.value);
  check(edits.every(Array.isArray)&&edits.map(x=>x.length).sort().join()==='0,1','stale update');
  const winner=edits.flat()[0];
  check(winner.id===id&&winner.user_id===owner&&winner.comment==='Synthetic '+edits.findIndex(rows=>rows.length)&&
    winner.crm_revision!==initial.crm_revision&&isID(winner.crm_revision),'version change');
  for(const s of devices){
    const row=await one(s,target);
    check(row.crm_revision===winner.crm_revision&&row.comment===winner.comment,'sync');
  }
  const links=rest+'equipment_order_links?select=user_id,order_id,equipment_id,crm_revision';
  const linkPath=links+'&order_id=eq.'+id+'&equipment_id=eq.'+km;
  const link=await one(a,linkPath);
  check(isID(link.crm_revision),'link version');
  await blocked(a,linkPath,'PATCH',{work_hours:2});
  const linkEdit={...mutation(link.crm_revision,{work_distance:'13.50',work_hours:1}),
    p_table:'equipment_order_links',p_equipment_id:km};
  const revised=await one(a,rpc+write,'POST',linkEdit);
  check(revised.crm_revision!==link.crm_revision,'link edited');
  check(!(await must(a2,rpc+write,'POST',{...linkEdit,p_action:'delete',p_changes:{}})).length,'stale unlink');
  await one(a,links,'POST',{order_id:id,equipment_id:hours,work_distance:10,work_hours:'5.25'});
  await expectError(a2,remove,{p_order_id:id,p_expected_revision:winner.crm_revision},'P0001');
  check((await edit(a2,winner.crm_revision,{amount:1})).length===0,'stale after link');
  await one(a,rest+'equipment_expenses?select=id,user_id','POST',{
    order_id:id,equipment_id:km,expense_date:day,category:'ТО',amount:'3.01',accounting_mode:'in_order'});
  await one(a,rest+'order_contractors?select=id,user_id','POST',{
    order_id:id,equipment_name:'Synthetic',contractor_name:'Synthetic',hours:'1.01',hourly_rate:'0.50'});
  for(const status of ['Выполнен','Отменён','Выполнен']){
    const row=await one(a,target);
    check(isID(row.crm_revision)&&(await edit(a,row.crm_revision,{status})).length===1,'order status');
    const {machines}=await meters(a2),value=machine=>Number(machines.find(x=>x.equipment_id===machine)?.current_value);
    const done=status==='Выполнен';
    check(machines.length===2&&value(km)===(done?13.5:0)&&value(hours)===(done?5.25:0),'meter rollback');
    const reminders=CRMHomeCore.service(await must(a2,fleet),machines,day);
    check(reminders.flagged.some(x=>x.machine.id===km&&x.level==='due')===done,'service');
  }

  const payment={p_order_id:id,p_request_id:randomUUID(),p_kind:'receipt',p_paid_on:day,
    p_amount:'30.01',p_method:'cash',p_note:''};
  const record='crm_record_order_payment',pay=(s,body)=>must(s,rpc+record,'POST',body);
  await expectError(b,record,payment,'42501');
  // Settle both requests before sign-out. Only a transport failure may be
  // retried, once and with the original idempotency key and payload.
  const attempts=await Promise.allSettled(devices.map(s=>request(s,rpc+record,'POST',payment)));
  const receipts=[];
  for(const [i,outcome] of attempts.entries()){
    if(outcome.status==='rejected'&&!(outcome.reason instanceof TypeError)&&
      !['AbortError','TimeoutError'].includes(outcome.reason?.name))throw outcome.reason;
    const r=outcome.status==='fulfilled'?outcome.value:await request(devices[i],rpc+record,'POST',payment);
    check(r.ok,'receipt');
    receipts.push(r.data);
  }
  check(isID(receipts[0])&&receipts[0]===receipts[1],'payment replay');
  await expectError(a,record,{...payment,p_amount:31},'22023');
  await pay(a,{...payment,p_request_id:randomUUID(),p_kind:'refund',p_amount:5,p_note:'Synthetic'});
  const mistaken=await pay(a,{...payment,p_request_id:randomUUID()});
  check(isID(mistaken)&&mistaken!==receipts[0],'second receipt');
  const correction={p_payment_id:mistaken,p_reason:'Synthetic duplicate'};
  await expectError(b,'crm_void_order_payment',correction,'42501');
  for(const s of devices)check(await must(s,rpc+'crm_void_order_payment','POST',correction)===mistaken,'repeat correction');
  await blocked(b,rest+'crm_order_payment_voids?select=payment_id&payment_id=eq.'+mistaken);
  for(const s of devices){
    const f=await report(s);
    check(f.orders.length===1&&f.orders[0].id===id&&f.payments.length===3&&
      f.payments.filter(x=>x.correction).length===1&&f.payments.find(x=>x.id===mistaken)?.correction?.reason===correction.p_reason,'journal');
    const {totals}=CRMFinanceCore.summarize(f);
    const cash=CRMPaymentsCore.summarize(f.orders,f.payments);
    check(totals.profit===8950n&&totals.costs===1051n&&cash.period.net===2501n&&
      cash.completedDue===7500n&&cash.completedUnrecorded===0n,'kopecks and debt');
  }
  for(const s of [...devices,b]){
    const balance=await CRMHomeCore.balance(store(s),s.user.id,()=>{throw new CheckFailed('legacy read');});
    check(balance.report.completedDue===(s===b?0n:7500n)&&balance.report.completedOpen===(s===b?0:1)&&
      !balance.report.unrecordedCount,'server balance');
  }
  const empty=await report(b);
  check(['orders','equipment','links','contractors','expenses','payments'].every(k=>!empty[k].length)&&
    (await meters(b)).machines.length===0,'B visibility');
  return id;
}
module.exports={run};
if(require.main===module){
  Promise.resolve().then(()=>{
    const profile=JSON.parse(readFileSync(profilePath,'utf8'));
    check(process.env.CRM_TEST_WRITE_TARGET===project&&validProfile(profile),'target');
    const inputs={...process.env};
    if(process.argv[2]==='--mac'){
      for(const owner of ['A','B']){
        for(const [field,label] of [['ID','UID'],['EMAIL','Email'],['PASSWORD','Пароль']]){
          inputs['CRM_TEST_'+field+'_'+owner]=promptMac('Тестовый владелец '+owner+' · '+label);
        }
      }
    }
    return run(profile,inputs,fetch);
  })
    .then(()=>console.log('PASS synthetic acceptance. Test records retained for review.'))
    .catch(e=>{
      console.error('Integration stopped. '+(e instanceof CheckFailed?e.message:'Check local profile and network.')+
        ' Check test sessions and existing run state before retrying.');
      process.exitCode=1;
    });
}
