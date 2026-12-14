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
  await assert.rejects(run(profile,{...env,CRM_TEST_ID_B:env.CRM_TEST_ID_A},fail),/accounts/);
  assert.equal(calls,0);
  await assert.rejects(run(profile,env,async(url,options)=>{
    assert.equal(new URL(url).origin,'https://'+project+'.supabase.co');
    assert.equal(options.redirect,'error');
    assert.equal(new URL(url).pathname,'/auth/v1/token');
    return Response.json({user:{id:randomUUID(),role:'authenticated'},access_token:randomUUID()});
  }),/identity/);
  console.log('PASS integration guard: target, explicit opt-in, distinct accounts, identity, redirects, no network');
})().catch(err=>{console.error(err.message);process.exitCode=1});
