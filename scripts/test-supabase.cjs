// Opt-in integration, never part of npm test. Synthetic users on the confirmed project only.
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const project='ojwczpkaubyiiafrfzwb';
const origin='https://'+project+'.supabase.co';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function requireCheck(ok,label){if(!ok)throw Error(label);}
async function run(profile,env,send){
  requireCheck(env.CRM_TEST_WRITE_TARGET===project&&profile.projectRef===project&&
    Object.keys(profile).length===2&&/^sb_publishable_[a-zA-Z0-9_-]+$/.test(profile.publishableKey),'target');
  const accounts=['A','B'].map(s=>({email:env['CRM_TEST_EMAIL_'+s],password:env['CRM_TEST_PASSWORD_'+s],id:env['CRM_TEST_ID_'+s]}));
  requireCheck(accounts.every(a=>a.email&&a.password&&uuid.test(a.id))&&accounts[0].id!==accounts[1].id,'accounts');
  async function request(session,path,method='GET',body){
    const headers={apikey:profile.publishableKey,'Content-Type':'application/json'};
    if(session)headers.Authorization='Bearer '+session.access_token;
    if(path.startsWith('/rest/v1/orders')&&method!=='GET')headers.Prefer='return=representation';
    const response=await send(origin+path,{method,headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
    const data=response.status===204?null:await response.json();
    return {ok:response.ok,status:response.status,data};
  }
  async function login({email,password,id}){
    const r=await request(null,'/auth/v1/token?grant_type=password','POST',{email,password});
    requireCheck(r.ok&&r.data?.access_token&&r.data.user?.id===id&&r.data.user.role==='authenticated','identity');
    return r.data;
  }
  const sessions=[];
  try{
    for(const account of [...accounts,accounts[0]])sessions.push(await login(account));
    const [a,b,a2]=sessions;
    const id=randomUUID(),key=randomUUID();
    const rows='/rest/v1/orders?select=id,user_id,crm_revision';
    const target=rows+'&id=eq.'+id;
    const anon=await request(null,target);
    requireCheck([401,403].includes(anon.status)&&anon.data?.code==='42501','anon read');
    const order={id,user_id:a.user.id,client_name:'CRM integration '+id,order_date:'2026-01-01',amount:'10.01',expenses:'1.00',status:'Выполнен'};
    const created=await request(a,rows,'POST',order);
    const rev=created.data?.[0]?.crm_revision;
    requireCheck(created.ok&&created.data.length===1&&created.data[0].id===id&&uuid.test(rev),'insert');
    const blocked=async (session,method,body)=>{
      const r=await request(session,target,method,body);
      requireCheck((r.ok&&Array.isArray(r.data)&&r.data.length===0)||
        ([401,403].includes(r.status)&&r.data?.code==='42501'),'isolation');
    };
    await blocked(null,'PATCH',{comment:'synthetic'});
    await blocked(b,'GET');
    await blocked(b,'PATCH',{comment:'synthetic'});
    await blocked(a,'PATCH',{user_id:b.user.id});
    const observed=await request(a2,target);
    requireCheck(observed.ok&&observed.data?.[0]?.crm_revision===rev,'second device');
    const cas=target+'&crm_revision=eq.'+rev;
    const edits=await Promise.all([a,a2].map((s,i)=>request(s,cas,'PATCH',{comment:'synthetic '+i})));
    requireCheck(edits.every(x=>x.ok&&Array.isArray(x.data))&&edits.map(x=>x.data.length).sort().join()==='0,1','stale update');
    const payload={p_order_id:id,p_request_id:key,p_kind:'receipt',p_paid_on:'2026-01-01',p_amount:'3.01',p_method:'cash',p_note:''};
    const rpc='/rest/v1/rpc/crm_record_order_payment';
    const other=await request(b,rpc,'POST',payload);
    requireCheck(other.data?.code==='42501'&&!other.ok,'foreign RPC');
    const receipts=await Promise.all([a,a2].map(s=>request(s,rpc,'POST',payload)));
    requireCheck(receipts.every(x=>x.ok&&uuid.test(x.data))&&receipts[0].data===receipts[1].data,'payment replay');
    for(const s of [a,b]){
      const report=await request(s,'/rest/v1/rpc/crm_finance_snapshot');
      const data=report.data;
      requireCheck(report.ok&&data.version===1&&data.user_id===s.user.id&&
        ['orders','equipment','links','contractors','expenses','payments'].every(k=>
          Array.isArray(data[k])&&data[k].every(row=>row.user_id===s.user.id)),'snapshot owner');
      requireCheck(data.orders.filter(x=>x.id===id).length===(s===a?1:0)&&
        data.payments.filter(x=>x.order_id===id).length===(s===a?1:0),'snapshot rows');
    }
    return id;
  }finally{
    await Promise.all(sessions.map(s=>request(s,'/auth/v1/logout?scope=local','POST').catch(()=>null)));
  }
}
module.exports={run};
if(require.main===module){
  Promise.resolve().then(()=>run(JSON.parse(readFileSync(join(__dirname,'../.test-environment.local.json'),'utf8')),process.env,fetch))
    .then(id=>console.log('PASS synthetic order '+id+' retained for review'))
    .catch(()=>{console.error('Integration stopped. Check consent, project profile, test identities and run state. Synthetic rows may remain.');process.exitCode=1;});
}
