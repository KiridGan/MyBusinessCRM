const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {run}=require('../scripts/test-supabase.cjs');
const project='ojwczpkaubyiiafrfzwb', profile={projectRef:project,publishableKey:'sb_publishable_FIXTURE'};
const env={CRM_TEST_WRITE_TARGET:project,CRM_TEST_ID_A:randomUUID(),CRM_TEST_ID_B:randomUUID(),
  CRM_TEST_EMAIL_A:'a@example.test',CRM_TEST_EMAIL_B:'b@example.test',
  CRM_TEST_PASSWORD_A:randomUUID(),CRM_TEST_PASSWORD_B:randomUUID()};
(async()=>{
  let calls=0;
  const fail=()=>{calls++;throw Error('unexpected network')};
  await assert.rejects(run(profile,{},fail),/target/);
  await assert.rejects(run({...profile,projectRef:'other'},env,fail),/target/);
  await assert.rejects(run({...profile,publishableKey:'invalid'},env,fail),/target/);
  await assert.rejects(run({...profile,publishableKey:[profile.publishableKey]},env,fail),/target/);
  await assert.rejects(run({...profile,extra:true},env,fail),/target/);
  await assert.rejects(run(profile,{...env,CRM_TEST_ID_B:env.CRM_TEST_ID_A},fail),/accounts/);
  await assert.rejects(run(profile,{...env,CRM_TEST_ID_B:env.CRM_TEST_ID_A.toUpperCase()},fail),/accounts/);
  await assert.rejects(run(profile,{...env,CRM_TEST_EMAIL_B:' A@EXAMPLE.TEST '},fail),/accounts/);
  assert.equal(calls,0);
  let closed=0;
  await assert.rejects(run(profile,env,async(url,options)=>{
    assert.equal(new URL(url).origin,'https://'+project+'.supabase.co');
    assert.equal(options.redirect,'error');
    if(new URL(url).pathname==='/auth/v1/logout'){
      assert.equal(new URL(url).searchParams.get('scope'),'local');
      closed++;
      return new Response(null,{status:204});
    }
    assert.equal(new URL(url).pathname,'/auth/v1/token');
    return Response.json({user:{id:randomUUID(),role:'authenticated'},access_token:randomUUID()});
  }),/identity/);
  assert.equal(closed,1);
  const unexpected={id:env.CRM_TEST_ID_A,role:'authenticated',is_anonymous:true};
  await assert.rejects(run(profile,env,async(url)=>{
    const path=new URL(url).pathname;
    if(path==='/auth/v1/token')return Response.json({user:unexpected,access_token:randomUUID()});
    if(path==='/auth/v1/user')return Response.json(unexpected);
    assert.equal(path,'/auth/v1/logout');
    closed++;
    return new Response(null,{status:204});
  }),/active user/);
  assert.equal(closed,2);
  await assert.rejects(run(profile,env,async(url)=>{
    if(new URL(url).pathname==='/auth/v1/logout')return Response.json({},{status:500});
    return Response.json({user:{id:randomUUID(),role:'authenticated'},access_token:randomUUID()});
  }),/logout incomplete/);
  console.log('PASS integration guard: target, explicit opt-in, distinct accounts, identity, redirects, no network');
})().catch(err=>{console.error(err.message);process.exitCode=1});
