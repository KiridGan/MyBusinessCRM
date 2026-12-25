const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {start}=require('../scripts/demo/server.cjs');
const {owners}=require('../scripts/demo/data.cjs');
(async()=>{
  const {url,close}=await start({port:0,memory:true});
  try{
    const origin=new URL(url).origin;
    const post=(body,from=origin)=>fetch(url+'query',{method:'POST',
      headers:{'Content-Type':'application/json','X-Mehdelo-Demo':'1',Origin:from},body:JSON.stringify(body)});
    const query=async(payload,account='A')=>(await post({account,...payload})).json();
    const rpc=(name,args={},account)=>query({rpc:name,args},account);
    const rows=(table,account)=>query({table},account).then(r=>r.data);
    const page=await fetch(url);
    assert.equal(page.status,200);
    assert.match(page.headers.get('content-security-policy'),/connect-src 'self'/);
    assert.equal(page.headers.get('cache-control'),'no-store');
    const html=await page.text();
    assert.match(html,/Временная смена. Изменения исчезнут/);
    assert.doesNotMatch(html,/supabase\.co|type="password"|sb_publishable_|sb_secret_/);
    for(const [,name] of html.matchAll(/(?:src|href)="\.\/([^"]+)"/g))assert.equal((await fetch(url+name)).status,200,name);
    assert.doesNotMatch(html,/assets\/pwa\/|class="logo"/);
    const artwork='./assets/brand/mehdelo/';
    const manifest=await (await fetch(url+'manifest.webmanifest')).json();
    assert.deepEqual(manifest.icons.map(i=>[i.sizes,i.purpose]),[
      ['192x192','any'],['512x512','any'],['512x512','maskable']]);
    async function checkPNG(src,w,h){
      assert.ok(src.startsWith(artwork));
      const response=await fetch(new URL(src,url));
      assert.equal(response.headers.get('content-type'),'image/png');
      const image=Buffer.from(await response.arrayBuffer());
      assert.equal(image.toString('hex',0,8),'89504e470d0a1a0a');
      assert.deepEqual([image.readUInt32BE(16),image.readUInt32BE(20)],[w,h]);
    }
    for(const {src,sizes} of manifest.icons)await checkPNG(src,...sizes.split('x').map(Number));
    for(const [file,size] of [['favicon-16.png',16],['favicon-32.png',32],['touch-180.png',180]]){
      assert.ok(html.includes('href="'+artwork+file+'"'));
      await checkPNG(artwork+file,size,size);
    }
    await checkPNG(artwork+'logo.png',576,192);
    for(const name of ['assets/brand/mehdelo/original.png','config.js','.test-environment.local.json','scripts/demo/server.cjs','../config.js','environment.js'])
      assert.equal((await fetch(url+name)).status,404);
    assert.equal((await post({account:'A',table:'orders'},'https://unrelated.invalid')).status,403);
    assert.ok((await query({table:'orders'},'X')).error);
    assert.ok((await query({table:'auth.users'})).error);
    assert.ok((await rpc('crm_delete_order_with_meter')).error);
    const orders=await rows('orders');
    assert.equal(orders.length,10);
    assert.equal((await rows('orders','B')).length,1);
    assert.equal((await rows('equipment')).length,3);
    assert.equal((await rows('equipment','B')).length,0);
    assert.equal((await rows('equipment_expenses')).length,5);
    assert.equal((await rpc('crm_home_balance')).data.due_cents,'2710000');
    assert.equal((await rpc('crm_home_balance')).data.unrecorded_cents,'1600000');
    const machines=(await rpc('crm_meter_snapshot')).data.machines;
    assert.deepEqual(machines.map(m=>Number(m.current_value)).sort((a,b)=>a-b),[827,1252.5,48246]);
    const id=randomUUID();
    const {data:created}=await query({table:'orders',one:'single',insert:{id,client_name:'Тест',
      order_date:'2026-01-03',user_id:owners.A,amount:123.45,status:'Выполнен'}});
    assert.equal(created.id,id);
    const patch={p_table:'orders',p_id:id,p_equipment_id:null,p_action:'update',
      p_changes:{comment:'Принято'},p_expected_revision:created.crm_revision};
    assert.deepEqual((await rpc('crm_write_at_revision',patch,'B')).data,[]);
    const outcomes=await Promise.all([rpc('crm_write_at_revision',patch),rpc('crm_write_at_revision',patch)]);
    assert.deepEqual(outcomes.map(x=>x.data.length).sort(),[0,1]);
    const payment={p_order_id:id,p_request_id:randomUUID(),p_kind:'receipt',p_paid_on:'2026-01-03',
      p_amount:23.45,p_method:'cash',p_note:'Тест'};
    const receipt=await rpc('crm_record_order_payment',payment);
    assert.ok(receipt.data);
    assert.equal((await rpc('crm_record_order_payment',payment)).data,receipt.data);
    assert.equal((await rpc('crm_home_balance')).data.due_cents,'2720000');
    assert.equal((await rpc('crm_home_balance',{},'B')).data.due_cents,'0');
    console.log('PASS isolated demo: assets, origin checks, two parks, fleet, hours, km, debt, edits, payment replay');
  }finally{await close();}
})().catch(err=>{console.error(err.message,err.stack?.split('\n').slice(-2));process.exitCode=1;});
