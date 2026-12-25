// Adapt only the trial's REST calls to the private, disposable SQL fixture.
// No HTTP listener, real JWTs, cloud configuration, or arbitrary query fragments.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {run}=require('../../scripts/test-supabase.cjs');
const project='ojwczpkaubyiiafrfzwb';
const tables=new Set(['orders','equipment','equipment_order_links','equipment_expenses',
  'order_contractors','crm_order_payment_voids']);
const functions=new Set(['crm_write_at_revision','crm_home_balance','crm_finance_snapshot','crm_meter_snapshot','crm_create_order_for_machine',
  'crm_delete_order_at_revision','crm_meter_confirm','crm_record_order_payment','crm_void_order_payment']);
function identifier(key){
  assert.match(key,/^[a-z][a-z0-9_]*$/);
  return '"'+key+'"';
}
async function rest(db,url,method,body){
  const values=[];
  function bind(x){values.push(x);return '$'+values.length;}
  const path=url.pathname.slice('/rest/v1/'.length);
  if(path.startsWith('rpc/')){
    const name=path.slice(4);
    assert.ok(functions.has(name));
    const args=Object.entries(body||{}).map(([k,v])=>identifier(k)+'=>'+bind(v));
    return (await db.query('select public.'+identifier(name)+'('+args.join(',')+') as result',values)).rows[0].result;
  }
  assert.ok(tables.has(path));
  const table='public.'+identifier(path);
  // PostgREST returns a date as YYYY-MM-DD. node-postgres would turn it
  // into local midnight, which serializes as the previous UTC day in Yakutsk.
  const fields=url.searchParams.get('select').split(',').map(key=>
    key==='order_date'?'order_date::text as order_date':identifier(key)).join(',');
  const filters=[];
  for(const [key,value] of url.searchParams){
    if(['select','limit'].includes(key))continue;
    assert.ok(value.startsWith('eq.'));
    filters.push(identifier(key)+'='+bind(value.slice(3)));
  }
  const where=filters.length?' where '+filters.join(' and '):'';
  let sql;
  if(method==='GET')sql='select '+fields+' from '+table+where+(url.searchParams.get('limit')==='1'?' limit 1':'');
  else if(method==='POST'){
    assert.equal(filters.length,0);
    sql='insert into '+table+' ('+Object.keys(body).map(identifier).join(',')+') values ('+
        Object.values(body).map(bind).join(',')+') returning '+fields;
  }else{
    assert.ok(filters.length);
    if(method==='PATCH'){
      const updates=Object.entries(body).map(([k,v])=>identifier(k)+'='+bind(v));
      sql='update '+table+' set '+updates.join(',')+where+' returning '+fields;
    }else{
      assert.equal(method,'DELETE');
      sql='delete from '+table+where+' returning '+fields;
    }
  }
  return (await db.query(sql,values)).rows;
}
module.exports=async function trial(connect,actor,A,B){
  const sessions=new Map(),apiCalls=new Set(),env={CRM_TEST_WRITE_TARGET:project};
  const profile={projectRef:project,publishableKey:'sb_publishable_FIXTURE'};
  for(const [name,id] of [['A',A],['B',B]]){
    env['CRM_TEST_ID_'+name]=id;
    env['CRM_TEST_EMAIL_'+name]=name+'@example.test';
    env['CRM_TEST_PASSWORD_'+name]=randomUUID();
  }
  const anon=await connect('crm_acceptance');
  assert.equal(anon.database,'crm_acceptance');
  assert.ok(anon.host.startsWith('/tmp/crm-pg-'));
  await actor(anon,null);
  let mutations=0,interrupted=false;
  async function send(input,options){
    const url=new URL(input),path=url.pathname,method=options.method;
    assert.equal(url.origin,'https://'+project+'.supabase.co');
    assert.equal(options.redirect,'error');
    const body=options.body?JSON.parse(options.body):null;
    const token=options.headers.Authorization?.slice(7);
    if(path==='/auth/v1/token'){
      const name=['A','B'].find(k=>body.email===env['CRM_TEST_EMAIL_'+k]&&body.password===env['CRM_TEST_PASSWORD_'+k]);
      assert.ok(name);
      const db=await connect('crm_acceptance');
      const user={id:env['CRM_TEST_ID_'+name],role:'authenticated'};
      await actor(db,user.id);
      const key=randomUUID();
      sessions.set(key,{db,user});
      return Response.json({user,access_token:key});
    }
    const session=sessions.get(token);
    if(token)assert.ok(session);
    if(path==='/auth/v1/user')return Response.json(session.user);
    if(path==='/auth/v1/logout'){
      assert.equal(url.searchParams.get('scope'),'local');
      assert.ok(sessions.delete(token));
      return new Response(null,{status:204});
    }
    assert.ok(path.startsWith('/rest/v1/'));
    if(path.startsWith('/rest/v1/rpc/'))apiCalls.add(path.split('/').pop());
    else if(method!=='GET'){
      assert.equal(options.headers.Prefer,'return=representation');
      mutations++;
    }
    let data;
    try{data=await rest(session?.db||anon,url,method,body);}
    catch(e){
      if(!['42501','P0001','22023'].includes(e.code))throw e;
      return Response.json({code:e.code},{status:e.code==='42501'?(session?403:401):400});
    }
    if(!interrupted&&path.endsWith('/crm_record_order_payment')){
      interrupted=true;
      // The write committed, but the reply never reached this client.
      throw new TypeError('simulated lost confirmation');
    }
    return Response.json(data);
  }
  const id=await run(profile,env,send);
  assert.equal(interrupted,true);
  assert.deepEqual(apiCalls,functions);
  assert.equal(sessions.size,0);
  const before=mutations;
  await assert.rejects(run(profile,env,send),/nonempty test account/);
  assert.equal(mutations,before);
  assert.equal(sessions.size,0);
  assert.ok(id);
  console.log('PASS local trial: two owners, two A sessions, anon, 9 SQL RPC, agenda, service, meters, CAS, refunds, correction, lost confirmation, amounts, logout, nonempty rerun blocked');
};
