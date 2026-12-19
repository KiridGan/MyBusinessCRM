// Integration tests use the real vendored Supabase SDK and intercepted HTTP only.
// No production credentials, orders or external network connections are used.
const {launchMockBrowser,readAsset,mockAccessToken:token,mockPassword,mockRefreshToken,blockUnexpectedRequest,mockRevisionMatches,reviseMockRow}=require('./fixtures/browser-environment.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),PROJECT='https://crmfixture.supabase.co';
const A='11111111-1111-4111-a111-111111111111',B='22222222-2222-4222-a222-222222222222';
const user=id=>({id,aud:'authenticated',role:'authenticated',email:id===A?'owner@example.test':'other@example.test',app_metadata:{provider:'email'},user_metadata:{},created_at:'2026-01-01T00:00:00Z'});
const session=id=>({access_token:token(id),refresh_token:mockRefreshToken(id),token_type:'bearer',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,user:user(id)});
const localOrder={id:'legacy-test-1',client:'Локальная заявка',phone:'123',date:'2026-10-28',address:'Объект',work:'Работы',equipment:'Кран',cost:100.1,expenses:20.05,status:'Новая заявка',comment:'<img src=x onerror=alert(1)>',plannedStart:'10:00',plannedEnd:'12:00'};
(async()=>{const browser=await launchMockBrowser();try{
const rows=new Map(),requests=[];let failSave=false,dropAfterSave=false,deny=false,refreshes=0,apiPageSize=500,legacyRevision=false;
async function setup({local=false,secret=false,seed=false}={}){const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
await context.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());
const respond=(body,status=200)=>route.fulfill({status,contentType:'application/json',headers:{'x-supabase-api-version':'2024-01-01','access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-expose-headers':'X-Supabase-Api-Version'},body:JSON.stringify(body)});
if(url.origin===PROJECT){requests.push({method:req.method(),url:url.href,headers:req.headers(),body:req.postDataJSON()});if(req.method()==='OPTIONS')return respond({});
if(url.pathname==='/rest/v1/crm_order_payments')return respond({code:'PGRST205',message:'Optional payments feature not installed in this fixture'},404);
if(url.pathname.startsWith('/rest/v1/rpc/crm_meter')||url.pathname==='/rest/v1/rpc/crm_delete_order_with_meter')return respond({code:'PGRST202',message:'optional meter migration not installed'},404);
if(url.pathname==='/auth/v1/token'){const body=req.postDataJSON();if(url.searchParams.get('grant_type')==='refresh_token'){
 const owner=[A,B].find(id=>body.refresh_token===mockRefreshToken(id));
 if(!owner)return respond({error_code:'refresh_token_not_found',message:'Unrecognized mock session'},400);
 refreshes++;return respond(session(owner));
}if(body.password!==mockPassword)return respond({code:'invalid_credentials',error_code:'invalid_credentials',message:'Invalid credentials'},400);return respond(session(body.email.startsWith('other')?B:A))}
const owner=[A,B].find(id=>req.headers().authorization===`Bearer ${token(id)}`);
if(!owner)return respond({code:'PGRST301',message:'Unrecognized mock session'},401);
if(url.pathname==='/auth/v1/user')return respond(user(owner));if(url.pathname==='/auth/v1/logout')return respond({});
if(url.pathname==='/rest/v1/rpc/crm_write_at_revision'){
  const {p_table,p_action,p_id:id,p_equipment_id,p_expected_revision:expected,p_changes}=req.postDataJSON();
  assert.equal(p_table,'orders');assert.equal(p_action,'update');assert.equal(p_equipment_id,null);
  if(deny)return respond({code:'42501'},403);
  if(failSave)return respond({code:'503'},503);
  const old=rows.get(id);
  if(old?.user_id!==owner||old.crm_revision!==expected)return respond([]);
  rows.set(id,reviseMockRow(old,p_changes));
  if(dropAfterSave){dropAfterSave=false;return route.abort('failed')}
  return respond([rows.get(id)]);
}
if(url.pathname==='/rest/v1/rpc/crm_delete_order_at_revision'){
  const {p_order_id:id,p_expected_revision:expected}=req.postDataJSON();
  const row=rows.get(id);
  if(row?.user_id!==owner||row.crm_revision!==expected)return respond({code:'P0001',message:'Order version changed or unavailable'},400);
  rows.delete(id);
  return respond(id);
}
if(['/rest/v1/equipment','/rest/v1/equipment_order_links','/rest/v1/order_contractors','/rest/v1/equipment_expenses'].includes(url.pathname)&&req.method()==='GET')return respond([]);if(url.pathname==='/rest/v1/orders'){
if(legacyRevision&&url.searchParams.get('select')?.includes('crm_revision'))return respond({code:'42703',message:'column orders.crm_revision does not exist'},400);
let found=[...rows.values()].filter(r=>r.user_id===owner);const uid=url.searchParams.get('user_id');if(uid)found=found.filter(r=>r.user_id===uid.slice(3));const id=url.searchParams.get('id');if(id)found=found.filter(r=>r.id===id.slice(3));
found=found.filter(r=>mockRevisionMatches(r,url));
if(req.method()==='GET'){const single=(req.headers().accept||'').includes('object+json');const offset=Number(url.searchParams.get('offset')||0),limit=Math.min(Number(url.searchParams.get('limit')||500),apiPageSize);found=found.slice(offset,offset+limit);if(legacyRevision)found=found.map(({crm_revision,...r})=>r);return respond(single?(found[0]||null):found)}
if(deny)return respond({code:'42501',message:'RLS violation'},403);
if(failSave)return respond({code:'503',message:'Unavailable'},503);
if(req.method()==='POST'){const body=req.postDataJSON();assert.equal(body.user_id,owner);if(rows.has(body.id)&&!req.headers().prefer?.includes('ignore-duplicates'))return respond({code:'23505',message:'duplicate'},409);if(!rows.has(body.id))rows.set(body.id,reviseMockRow({created_at:'2026-10-28T00:00:00Z',...body}));if(dropAfterSave){dropAfterSave=false;return route.abort('failed')}const saved=rows.get(body.id);return respond((req.headers().accept||'').includes('object+json')?saved:[saved],201)}
if(req.method()==='PATCH')throw Error('direct PATCH');
}throw Error('Unexpected API request '+url.href)}
if(url.origin==='https://crm.test'){let name=decodeURIComponent(url.pathname.replace(/^\/MyBusinessCRM\//,''));if(!name||name==='index.html')name='index.html';if(name==='config.js')return route.fulfill({contentType:'text/javascript',body:`window.CRM_CONFIG={supabaseUrl:${JSON.stringify(PROJECT)},supabasePublishableKey:${JSON.stringify(secret?'sb_secret_FORBIDDEN':local?'':'sb_publishable_TESTONLY')}};`});const file=path.join(root,name);if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});return route.fulfill({contentType:name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html; charset=utf-8',body:readAsset(file,'https://crm.test',PROJECT,'/MyBusinessCRM/')})}
return blockUnexpectedRequest(route)});
if(seed)await context.addInitScript(({order})=>{if(!localStorage.getItem('seeded')){localStorage.setItem('MyBusinessCRM.orders.v1',JSON.stringify([order]));localStorage.setItem('seeded','yes')}},{order:localOrder});
await page.goto('https://crm.test/MyBusinessCRM/#orders');return {page,context,errors}}
async function login(page,email='owner@example.test'){await page.locator('#login-email').fill(email);await page.locator('#login-password').fill(mockPassword);await page.getByRole('button',{name:'Войти',exact:true}).click();await page.locator('#account-panel').waitFor({state:'visible'});await page.waitForFunction(()=>document.getElementById('sync-state').textContent.startsWith('Обновлено'))}
async function add(page){await page.locator('#add-order').click();await page.locator('[name=client]').fill('Облачный клиент');await page.locator('[name=cost]').fill('100.10');await page.locator('[name=expenses]').fill('30.05');assert.match(await page.locator('#profit-preview').textContent(),/70,05/);await page.getByRole('button',{name:'Сохранить заказ',exact:true}).click()}
let t=await setup({seed:true});const p=t.page;assert.equal(await p.locator('#auth-panel').isVisible(),true);assert.equal(await p.locator('#add-order').isDisabled(),true);assert.equal(await p.locator('.order-item h2').filter({hasText:'Локальная заявка'}).count(),0);
await p.locator('#login-email').fill('owner@example.test');await p.locator('#login-password').fill('wrong');await p.getByRole('button',{name:'Войти',exact:true}).click();await p.waitForFunction(()=>document.getElementById('auth-error').textContent.includes('Неверный'));await login(p);
await add(p);await p.locator('#order-dialog').waitFor({state:'hidden'});assert.equal(rows.size,1);await p.reload();await p.locator('.order-item h2').filter({hasText:'Облачный клиент'}).waitFor();
await p.getByRole('button',{name:'Редактировать',exact:true}).click();await p.locator('[name=expenses]').fill('120');await p.locator('[name=status]').selectOption('В работе');await p.getByRole('button',{name:'Сохранить заказ',exact:true}).click();await p.locator('#order-dialog').waitFor({state:'hidden'});assert.match(await p.locator('.negative').textContent(),/19,90/);
await p.locator('#order-search').fill('нет такого');assert.equal(await p.locator('.order-item h2').filter({hasText:'Облачный клиент'}).count(),0);await p.locator('#reset-filters').click();await p.locator('#order-filter').selectOption('Выполнен');assert.equal(await p.locator('.order-actions .danger').count(),0);await p.locator('#reset-filters').click();
// Server-side rejection keeps the user's draft and never claims success.
failSave=true;await add(p);await p.waitForFunction(()=>document.getElementById('form-error').textContent.includes('Не удалось'));assert.equal(await p.locator('#order-dialog').evaluate(e=>e.open),true);assert.equal(rows.size,1);failSave=false;deny=true;await p.getByRole('button',{name:'Сохранить заказ',exact:true}).click();await p.waitForFunction(()=>document.getElementById('form-error').textContent.includes('RLS'));deny=false;
// Simulate a committed INSERT whose response is lost. Retry must retain its UUID.
dropAfterSave=true;await p.getByRole('button',{name:'Сохранить заказ',exact:true}).click();await p.waitForFunction(()=>document.getElementById('form-error').textContent.includes('Не удалось'));assert.equal(rows.size,2);await p.getByRole('button',{name:'Сохранить заказ',exact:true}).click();await p.locator('#order-dialog').waitFor({state:'hidden'});assert.equal(rows.size,2);
assert.equal(await p.locator('#import-local').isDisabled(),true);const download=p.waitForEvent('download');await p.locator('#export-local').click();await download;p.once('dialog',d=>d.accept());await p.locator('#import-local').click();await p.waitForFunction(()=>document.getElementById('migration-message').textContent.includes('Перенос завершён'));assert.equal(rows.size,3);const raw=await p.evaluate(()=>localStorage.getItem('MyBusinessCRM.orders.v1'));assert.deepEqual(JSON.parse(raw),[localOrder]);assert.equal(await p.locator('.order-item img').count(),0);p.once('dialog',d=>d.accept());await p.locator('#import-local').click();await p.waitForFunction(()=>document.getElementById('migration-message').textContent.includes('уже перенесено: 1'));assert.equal(rows.size,3);
// Two independent browser sessions edit the same order. No automatic retry can
// overwrite the winner, and comparison preserves fields entered on this device.
let second=await setup();await login(second.page);assert.equal(await second.page.locator('#order-list .order-item').count(),3);
const targetId=[...rows.values()].find(r=>r.status==='В работе').id;
rows.get(targetId).planned_start='09:00';
rows.get(targetId).planned_end='12:00';
await Promise.all([p,second.page].map(async page=>{
  await page.locator('#reload-orders').click();
  await page.locator('#order-list').getByText(/09:00–12:00/).waitFor();
}));
const card=page=>page.locator(`#order-list [data-order-id="${targetId}"]`);
const edit=page=>card(page).getByRole('button',{name:'Редактировать',exact:true}).click();
const submit=page=>page.getByRole('button',{name:'Сохранить заказ',exact:true}).click();
await edit(p);await edit(second.page);
await p.locator('[name=agenda_start]').fill('08:00');
await second.page.locator('[name=agenda_end]').fill('14:00');
await p.locator('[name=comment]').fill('Мой черновик');
await second.page.locator('[name=comment]').fill('Запись второго устройства');
await second.page.locator('[name=phone]').fill('12345');
await submit(second.page);await second.page.locator('#order-dialog').waitFor({state:'hidden'});
await p.evaluate(()=>window.dispatchEvent(new Event('online')));
await submit(p);await p.getByText('Заказ изменился на другом устройстве или стал недоступен.',{exact:false}).waitFor();
assert.equal(await p.locator('[name=comment]').inputValue(),'Мой черновик');
assert.equal(rows.get(targetId).comment,'Запись второго устройства');
await p.locator('#review-order-conflict').click();
await p.getByText(/Актуальные значения ниже/).waitFor();
assert.match(await p.locator('#form-error').textContent(),/Запись второго устройства/);
assert.match(await p.locator('#form-error').textContent(),/09:00 14:00/);
assert.equal(await p.locator('[name=agenda_end]').inputValue(),'12:00');
assert.equal(await p.locator('[name=agenda_start]').inputValue(),'08:00');
assert.equal(await p.locator('[name=comment]').inputValue(),'Мой черновик');
assert.equal(await p.locator('[name=phone]').inputValue(),'12345');
dropAfterSave=true;await submit(p);await p.getByText(/Изменения не подтверждены/).waitFor();
const confirmedRevision=rows.get(targetId).crm_revision;
await submit(p);await p.locator('#order-dialog').waitFor({state:'hidden'});
assert.equal(rows.get(targetId).crm_revision,confirmedRevision);
assert.equal(rows.get(targetId).comment,'Мой черновик');
second.page.once('dialog',d=>d.accept());
await card(second.page).getByRole('button',{name:'Удалить',exact:true}).click();
await second.page.getByText(/Обновите список и проверьте карточку/).waitFor();
assert.equal(rows.size,3);
await second.context.close();
await p.setViewportSize({width:390,height:844});assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);p.once('dialog',d=>d.dismiss());await p.locator('#order-list .danger').first().click();assert.equal(rows.size,3);p.once('dialog',d=>d.accept());await p.locator('#order-list .danger').first().click();await p.waitForFunction(()=>document.querySelectorAll('#order-list .order-item').length===2);assert.equal(rows.size,2);
await p.evaluate(()=>{window.fixtureAuthOrderCounts=[];window.addEventListener('crm-auth',e=>fixtureAuthOrderCounts.push(e.detail.getOrders().length))});
await p.locator('#logout').click();await p.locator('#auth-panel').waitFor({state:'visible'});assert.equal(await p.locator('#order-list .order-item').count(),0);await login(p,'other@example.test');assert.equal(await p.locator('#order-list .order-item').count(),0);
assert.deepEqual(await p.evaluate(()=>window.fixtureAuthOrderCounts),[0,0]);assert.deepEqual(t.errors,[]);await t.context.close();
// Expired stored session is refreshed by the real SDK, without asking for a password.
t=await setup();await login(t.page);await t.page.evaluate(()=>{const key=Object.keys(localStorage).find(k=>k.startsWith('MyBusinessCRM.auth.'));const s=JSON.parse(localStorage.getItem(key));s.expires_at=1;localStorage.setItem(key,JSON.stringify(s))});await t.page.reload();await t.page.locator('#account-panel').waitFor({state:'visible'});assert.ok(refreshes>0);await t.context.close();
// Without configuration the previous browser-only workflow still works.
t=await setup({local:true});await add(t.page);await t.page.locator('#order-dialog').waitFor({state:'hidden'});await t.page.reload();assert.equal(await t.page.locator('#order-list .order-item').count(),1);await t.context.close();
// Both tabs share localStorage. Hold a lock to force writes to queue on stale snapshots.
t=await setup({local:true,seed:true});
const first=t.page, other=await t.context.newPage();
await other.goto(first.url());
const localCard=page=>page.locator('[data-order-id="legacy-test-1"] .order-actions');
for(const page of [first,other])await localCard(page).locator('.secondary').click();
await first.locator('[name=comment]').fill('Черновик первой вкладки');
await other.locator('[name=phone]').fill('456');
await submit(other);
await first.waitForFunction(()=>CRMRuntime.getOrders()[0].phone==='456');
assert.equal(await first.locator('#order-dialog').isVisible(),true);
await submit(first);
await first.locator('#review-order-conflict').click();
assert.equal(await first.locator('[name=comment]').inputValue(),'Черновик первой вкладки');
assert.equal(await first.locator('[name=phone]').inputValue(),'456');
await submit(first);
await first.locator('#order-dialog').waitFor({state:'hidden'});
const readStored=()=>first.evaluate(()=>JSON.parse(localStorage.getItem('MyBusinessCRM.orders.v1')));
assert.deepEqual(await readStored(),[{...localOrder,comment:'Черновик первой вкладки',phone:'456'}]);
await first.evaluate(()=>new Promise(acquired=>navigator.locks.request('MyBusinessCRM.orders.v1',()=>new Promise(release=>{window.release=release;acquired()}))));
await Promise.all([add(first),add(other)]);
assert.equal((await readStored()).length,1);
await first.evaluate(()=>window.release());
await first.waitForFunction(()=>CRMRuntime.getOrders().length===3);
assert.equal(new Set((await readStored()).map(o=>o.id)).size,3);
// Simulate a delayed storage event. Delete must compare with disk, even when the list is stale.
await first.evaluate(()=>{
  const key='MyBusinessCRM.orders.v1';
  const rows=JSON.parse(localStorage.getItem(key));
  rows.find(o=>o.id==='legacy-test-1').phone='777';
  localStorage.setItem(key,JSON.stringify(rows));
});
first.once('dialog',d=>d.accept());
await localCard(first).locator('.danger').click();
await first.locator('#order-message').getByText(/другой вкладке/).waitFor();
assert.equal((await readStored()).find(o=>o.id==='legacy-test-1').phone,'777');
await localCard(first).locator('.secondary').click();
await first.locator('[name=client]').fill('Мой черновик');
other.once('dialog',d=>d.accept());
await localCard(other).locator('.danger').click();
await first.waitForFunction(()=>CRMRuntime.getOrders().length===2);
await submit(first);
await first.locator('#review-order-conflict').click();
assert.match(await first.locator('#form-error').textContent(),/недоступен/);
assert.equal(await first.locator('[name=client]').inputValue(),'Мой черновик');
assert.equal((await readStored()).length,2);
assert.deepEqual(t.errors,[]);
await t.context.close();
console.log('PASS local tabs: draft survives updates and deletion, parallel adds keep both rows, saved agenda preserved.');
// Secret keys are blocked before any API request; original data stays untouched.
const count=requests.length;t=await setup({secret:true,seed:true});assert.match(await t.page.locator('#storage-error').textContent(),/Secret key/);assert.equal(await t.page.locator('#add-order').isDisabled(),true);assert.equal(requests.length,count);assert.deepEqual(JSON.parse(await t.page.evaluate(()=>localStorage.getItem('MyBusinessCRM.orders.v1'))),[localOrder]);await t.context.close();
// Import never overwrites a different cloud version, and safely resumes a lost response.
t=await setup({seed:true});await login(t.page);const migratedId=await t.page.evaluate(async ({owner,id})=>(await CRMCloud.create(CRM_CONFIG)).migrationId(id,owner),{owner:A,id:localOrder.id});rows.set(migratedId,{id:migratedId,user_id:A,created_at:'2026-10-28T00:00:00Z',planned_start:null,planned_end:null,client_name:'Изменено в облаке',phone:localOrder.phone,order_date:localOrder.date,address:localOrder.address,work_type:localOrder.work,equipment:localOrder.equipment,amount:localOrder.cost,expenses:localOrder.expenses,status:localOrder.status,comment:localOrder.comment});
let dl=t.page.waitForEvent('download');await t.page.locator('#export-local').click();await dl;t.page.once('dialog',d=>d.accept());await t.page.locator('#import-local').click();await t.page.waitForFunction(()=>document.getElementById('migration-message').textContent.includes('отличаются от облачной версии: 1'));assert.equal(rows.get(migratedId).client_name,'Изменено в облаке');
await t.page.evaluate(order=>localStorage.setItem('MyBusinessCRM.orders.v1',JSON.stringify([{...order,id:'legacy-lost-response'}])),localOrder);dl=t.page.waitForEvent('download');await t.page.locator('#export-local').click();await dl;const sizeBefore=rows.size;dropAfterSave=true;t.page.once('dialog',d=>d.accept());await t.page.locator('#import-local').click();await t.page.waitForFunction(()=>document.getElementById('migration-message').textContent.includes('Перенос остановлен'));assert.equal(rows.size,sizeBefore+1);t.page.once('dialog',d=>d.accept());await t.page.locator('#import-local').click();await t.page.waitForFunction(()=>document.getElementById('migration-message').textContent.includes('Перенос завершён'));assert.equal(rows.size,sizeBefore+1);await t.context.close();
// Adapter contract: all rows beyond the PostgREST page limit and round-trip mapping.
t=await setup();await login(t.page,'other@example.test');
for(let i=0;i<1001;i++){const id='33333333-3333-4333-a333-'+String(i).padStart(12,'0');rows.set(id,{id,user_id:B,created_at:'2026-10-28T00:00:00Z',client_name:'Проверка страниц',phone:null,order_date:'2026-10-28',address:null,work_type:null,equipment:null,amount:'100.10',expenses:'20.05',status:'Новая заявка',comment:null,planned_start:null,planned_end:null})}
const contract=await t.page.evaluate(async ({owner,order})=>{const adapter=await CRMCloud.create(CRM_CONFIG);const all=await adapter.all(owner);const mapped=CRMCloud.toRow({...order,id:crypto.randomUUID()},owner);const round=CRMCloud.fromRow(mapped);return {count:all.length,round,local:order,mapped}}, {owner:B,order:localOrder});assert.equal(contract.count,1001);assert.equal(contract.round.client,localOrder.client);assert.equal(contract.mapped.user_id,B);assert.equal(contract.mapped.amount,100.1);await t.context.close();
apiPageSize=100;
t=await setup();await login(t.page,'other@example.test');
assert.equal(await t.page.locator('#order-list .order-item').count(),1001);
assert.match(await t.page.locator('#orders-count').textContent(),/1001 из 1001/);
await t.context.close();
legacyRevision=true;
t=await setup();await login(t.page,'other@example.test');
await t.page.getByRole('button',{name:'Редактировать',exact:true}).first().click();
await t.page.locator('[name=comment]').fill('Проверка старой схемы');
const writes=requests.filter(r=>r.method==='POST'&&r.url.endsWith('/rpc/crm_write_at_revision')).length;
await submit(t.page);await t.page.getByText(/требуется обновление схемы Supabase/).waitFor();
assert.equal(requests.filter(r=>r.method==='POST'&&r.url.endsWith('/rpc/crm_write_at_revision')).length,writes);
assert.equal(await t.page.locator('[name=comment]').inputValue(),'Проверка старой схемы');
legacyRevision=false;
await t.page.locator('#cancel-order').click();
await t.page.locator('#reload-orders').click();
await t.page.waitForFunction(()=>!!CRMRuntime.getOrders()[0]?.revision);
assert.equal(requests.filter(r=>r.method==='POST'&&r.url.endsWith('/rpc/crm_write_at_revision')).length,writes);
await t.context.close();
console.log('PASS order revisions: two-device conflict, draft comparison, stale deletion, lost update confirmation and legacy read compatibility.');
console.log('PASS: real SDK mocked HTTP — login errors, Auth/session restore+refresh, cloud CRUD, RLS error, failed/lost response retries, profit, filters, mobile, two devices, account isolation, backup+idempotent migration, unchanged local source, local fallback, secret-key rejection.');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
