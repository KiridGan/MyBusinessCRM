// Integration tests use the real vendored Supabase SDK and intercepted HTTP only.
// No production credentials, orders or external network connections are used.
const {launchMockBrowser,readAsset,mockAccessToken:token,mockPassword,mockRefreshToken,blockUnexpectedRequest,mockRevisionMatches,reviseMockRow}=require('./fixtures/browser-environment.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),PROJECT='https://crmfixture.supabase.co';
const A='11111111-1111-4111-a111-111111111111',B='22222222-2222-4222-a222-222222222222';
const user=id=>({id,aud:'authenticated',role:'authenticated',email:id===A?'owner@example.test':'other@example.test',app_metadata:{provider:'email'},user_metadata:{},created_at:'2026-01-01T00:00:00Z'});
const session=id=>({access_token:token(id),refresh_token:mockRefreshToken(id),token_type:'bearer',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,user:user(id)});
const localOrder={id:'legacy-test-1',client:'Локальная заявка',phone:'123',date:'2026-10-28',address:'Объект',work:'Работы',equipment:'Кран',cost:100.1,expenses:20.05,status:'Новая заявка',comment:'<img src=x onerror=alert(1)>'};
(async()=>{const browser=await launchMockBrowser();try{
const accounts=new Map(),events=[];const rows=new Map(),requests=[];let failSave=false,dropAfterSave=false,deny=false,refreshes=0,omitKmSnapshot=false;const tables={equipment:new Map(),equipment_expenses:new Map(),equipment_order_links:new Map(),order_contractors:new Map()};
function minor(v){const [a,b='']=String(v||0).split('.');return BigInt(a)*100n+BigInt(b.padEnd(2,'0'))}function calc(r){return Number(r.pricing_mode==='fixed'?minor(r.fixed_amount):(minor(r.hours)*minor(r.hourly_rate)+50n)/100n)/100}function budgetOK(row){if(row.accounting_mode!=='in_order')return true;return [...tables.order_contractors.values()].filter(r=>r.order_id===row.order_id&&r.id!==row.id&&r.accounting_mode==='in_order').reduce((s,r)=>s+Number(r.amount),0)+Number(row.amount)<=Number(rows.get(row.order_id)?.expenses||0)}
function snapshot(){return {machines:[...tables.equipment.values()].filter(m=>!omitKmSnapshot||m.meter_kind!=='km').map(m=>({equipment_id:m.id,meter_kind:m.meter_kind,current_value:m.meter_value,version:0,enabled:false,has_account:false,...accounts.get(m.id)})),entries:[]}}
async function setup({local=false,secret=false,seed=false}={}){const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
await context.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());
const respond=(body,status=200)=>route.fulfill({status,contentType:'application/json',headers:{'x-supabase-api-version':'2024-01-01','access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-expose-headers':'X-Supabase-Api-Version'},body:JSON.stringify(body)});
if(url.origin===PROJECT){requests.push({method:req.method(),url:url.href,headers:req.headers(),body:req.postDataJSON()});if(req.method()==='OPTIONS')return respond({});
if(url.pathname==='/rest/v1/rpc/crm_write_at_revision')return respond({code:'PGRST202'},404);
if(url.pathname==='/rest/v1/crm_order_payments')return respond({code:'PGRST205',message:'Optional payments feature not installed in this fixture'},404);
if(url.pathname==='/rest/v1/rpc/crm_meter_snapshot')return respond(snapshot());
if(url.pathname==='/rest/v1/rpc/crm_meter_confirm'){const b=req.postDataJSON(),m=tables.equipment.get(b.p_equipment_id),a=accounts.get(m.id)||{version:0,enabled:false,current_value:m.meter_value};if(b.p_expected_version!==a.version)return respond({code:'40001'},409);const saved={...a,current_value:b.p_value,version:a.version+1,has_account:true,enabled:b.p_action==='activation'||a.enabled};accounts.set(m.id,saved);events.unshift({sequence:events.length+1,equipment_id:m.id,user_id:A,actor_id:A,created_at:new Date().toISOString(),event_type:b.p_action==='activation'?'activation':'correction',previous_value:a.current_value,new_value:b.p_value,delta:b.p_value-a.current_value,reason:b.p_reason});return respond(snapshot())}
if(url.pathname==='/rest/v1/equipment_meter_events')return respond(events.filter(e=>e.equipment_id===url.searchParams.get('equipment_id')?.slice(3)&&(!url.searchParams.get('event_type')||e.event_type===url.searchParams.get('event_type').slice(3))));
if(url.pathname==='/auth/v1/token'){const body=req.postDataJSON();if(url.searchParams.get('grant_type')==='refresh_token'){
 const owner=[A,B].find(id=>body.refresh_token===mockRefreshToken(id));
 if(!owner)return respond({error_code:'refresh_token_not_found',message:'Unrecognized mock session'},400);
 refreshes++;return respond(session(owner));
}if(body.password!==mockPassword)return respond({code:'invalid_credentials',error_code:'invalid_credentials',message:'Invalid credentials'},400);return respond(session(body.email.startsWith('other')?B:A))}
const owner=[A,B].find(id=>req.headers().authorization===`Bearer ${token(id)}`);
if(!owner)return respond({code:'PGRST301',message:'Unrecognized mock session'},401);
if(url.pathname==='/auth/v1/user')return respond(user(owner));if(url.pathname==='/auth/v1/logout')return respond({});
const tableName=url.pathname.split('/').pop();if(tables[tableName]){const table=tables[tableName],key=r=>tableName==='equipment_order_links'?r.order_id+':'+r.equipment_id:r.id;let found=[...table.values()].filter(r=>r.user_id===owner);for(const key of ['id','user_id','equipment_id','order_id']){const value=url.searchParams.get(key);if(value)found=found.filter(r=>r[key]===value.slice(3))}found=found.filter(r=>mockRevisionMatches(r,url));const single=(req.headers().accept||'').includes('object+json');if(req.method()==='GET'){const offset=Number(url.searchParams.get('offset')||0);return respond(single?(found[0]||null):found.slice(offset,offset+500))}if(failSave)return respond({code:'42501',message:'Denied'},403);if(req.method()==='POST'){const body=req.postDataJSON();assert.equal(body.user_id,owner);if(table.has(key(body))&&!req.headers().prefer?.includes('merge-duplicates'))return respond({code:'23505'},409);const saved={created_at:'2026-10-31T00:00:00Z',...(tableName==='equipment'?{archived_at:null}:{}),...table.get(key(body)),...body};if(tableName==='order_contractors'){assert.equal('amount' in body,false);saved.amount=calc(saved);if(!budgetOK(saved))return respond({code:'23514'},400);}table.set(key(saved),reviseMockRow(saved));if(dropAfterSave){dropAfterSave=false;return route.abort('failed')}return respond(table.get(key(saved)),201)}if(req.method()==='PATCH'){if(!found.length)return respond({code:'PGRST116'},406);const body=req.postDataJSON();const saved={...found[0],...body};if(tableName==='order_contractors'){assert.equal('amount' in body,false);saved.amount=calc(saved);if(!budgetOK(saved))return respond({code:'23514'},400);}table.set(key(saved),reviseMockRow(saved));return respond(table.get(key(saved)))}if(req.method()==='DELETE'){if(tableName==='equipment_order_links')assert.ok(url.searchParams.get('equipment_id'));for(const r of found)table.delete(key(r));return respond(found)}}
if(url.pathname==='/rest/v1/orders'){
let found=[...rows.values()].filter(r=>r.user_id===owner);const uid=url.searchParams.get('user_id');if(uid)found=found.filter(r=>r.user_id===uid.slice(3));const id=url.searchParams.get('id');if(id)found=found.filter(r=>r.id===id.slice(3));
found=found.filter(r=>mockRevisionMatches(r,url));
if(req.method()==='GET'){const single=(req.headers().accept||'').includes('object+json');const offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||500);found=found.slice(offset,offset+limit);return respond(single?(found[0]||null):found)}
if(deny)return respond({code:'42501',message:'RLS violation'},403);
if(failSave)return respond({code:'503',message:'Unavailable'},503);
if(req.method()==='POST'){const body=req.postDataJSON();assert.equal(body.user_id,owner);if(rows.has(body.id)&&!req.headers().prefer?.includes('ignore-duplicates'))return respond({code:'23505',message:'duplicate'},409);if(!rows.has(body.id))rows.set(body.id,reviseMockRow({created_at:'2026-10-28T00:00:00Z',...body}));if(dropAfterSave){dropAfterSave=false;return route.abort('failed')}const saved=rows.get(body.id);return respond((req.headers().accept||'').includes('object+json')?saved:[saved],201)}
if(req.method()==='PATCH'){const body=req.postDataJSON();if(body.expenses!==undefined){const included=[...tables.order_contractors.values()].filter(c=>c.order_id===found[0]?.id&&c.accounting_mode==='in_order').reduce((s,c)=>s+Number(c.amount),0);if(Number(body.expenses)<included)return respond({code:'23514'},400)}for(const row of found)rows.set(row.id,reviseMockRow(row,body));if(!found.length)return respond({code:'PGRST116'},406);return respond(rows.get(found[0].id))}
if(req.method()==='DELETE'){for(const row of found)rows.delete(row.id);return respond(found.map(r=>({id:r.id})))}
}throw Error('Unexpected API request '+url.href)}
if(url.origin==='https://crm.test'){let name=decodeURIComponent(url.pathname.replace(/^\/MyBusinessCRM\//,''));if(!name||name==='index.html')name='index.html';if(name==='config.js')return route.fulfill({contentType:'text/javascript',body:`window.CRM_CONFIG={supabaseUrl:${JSON.stringify(PROJECT)},supabasePublishableKey:${JSON.stringify(secret?'sb_secret_FORBIDDEN':local?'':'sb_publishable_TESTONLY')}};`});const file=path.join(root,name);if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});return route.fulfill({contentType:name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html; charset=utf-8',body:readAsset(file,'https://crm.test',PROJECT,'/MyBusinessCRM/')})}
return blockUnexpectedRequest(route)});
if(seed)await context.addInitScript(({order})=>{if(!localStorage.getItem('seeded')){localStorage.setItem('MyBusinessCRM.orders.v1',JSON.stringify([order]));localStorage.setItem('seeded','yes')}},{order:localOrder});
await page.goto('https://crm.test/MyBusinessCRM/#orders');return {page,context,errors}}
async function login(page,email='owner@example.test'){await page.locator('#login-email').fill(email);await page.locator('#login-password').fill(mockPassword);await page.getByRole('button',{name:'Войти',exact:true}).click();await page.locator('#account-panel').waitFor({state:'visible'});await page.waitForFunction(()=>document.getElementById('sync-state').textContent.startsWith('Обновлено'))}
async function add(page){await page.locator('#add-order').click();await page.locator('[name=client]').fill('Облачный клиент');await page.locator('[name=cost]').fill('100.10');await page.locator('[name=expenses]').fill('30.05');assert.match(await page.locator('#profit-preview').textContent(),/70,05/);await page.getByRole('button',{name:'Сохранить заказ',exact:true}).click()}

let t=await setup(),p=t.page;await login(p);
await p.getByRole('button',{name:'Техника',exact:true}).click();await p.waitForFunction(()=>!document.getElementById('eq-add').disabled);
await p.locator('#eq-add').click();await p.getByRole('button',{name:'Rippa R10',exact:true}).click();await p.locator('[name=eq_meter_value]').fill('280');await p.locator('[name=eq_next_service_meter]').fill('300');await p.getByRole('button',{name:'Сохранить технику',exact:true}).click();await p.locator('#eq-dialog').waitFor({state:'hidden'});await p.waitForFunction(()=>document.querySelector('.meter-panel')?.textContent.includes('Включить автоучёт'));
assert.match(await p.locator('#eq-detail').textContent(),/Осталось до ТО: 20/);p.on('dialog',d=>d.accept());
await p.getByRole('button',{name:'Включить автоучёт',exact:true}).click();assert.equal(await p.locator('[name=meter_actual]').inputValue(),'280');await p.locator('#meter-form button[type=submit]').click();await p.locator('#meter-dialog').waitFor({state:'hidden'});assert.equal(accounts.size,1);assert.match(await p.locator('.meter-panel').textContent(),/Автоучёт включён/);
await p.getByRole('button',{name:'Внести фактические показания',exact:true}).click();await p.locator('[name=meter_actual]').fill('284');await p.locator('[name=meter_reason]').fill('Проверка фактического счётчика');await p.locator('#meter-form button[type=submit]').click();await p.locator('#meter-dialog').waitFor({state:'hidden'});assert.match(await p.locator('#eq-detail').textContent(),/Осталось до ТО: 16/);
await p.getByRole('button',{name:'История корректировок',exact:true}).click();await p.waitForFunction(()=>document.getElementById('meter-history').textContent.includes('Проверка фактического'));
await p.getByRole('button',{name:'Редактировать технику',exact:true}).click();assert.equal(await p.locator('[name=eq_meter_value]').inputValue(),'284');assert.equal(await p.locator('[name=eq_meter_value]').evaluate(e=>e.readOnly),true);await p.locator('[name=eq_service_warning_threshold]').fill('20');await p.getByRole('button',{name:'Сохранить технику',exact:true}).click();await p.locator('#eq-dialog').waitFor({state:'hidden'});assert.equal([...tables.equipment.values()][0].meter_value,280);await p.waitForFunction(()=>document.getElementById('eq-detail').textContent.includes('Скоро плановое ТО'));
for(const width of [390,412,768,1280]){await p.setViewportSize({width,height:844});assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await p.getByRole('button',{name:'Внести фактические показания',exact:true}).click();assert.ok(await p.locator('#meter-dialog').evaluate(d=>d.getBoundingClientRect().width<=innerWidth));await p.locator('#meter-close').click()}
await p.locator('#eq-add').click();await p.getByRole('button',{name:'Газель Бизнес',exact:true}).click();await p.locator('[name=eq_meter_value]').fill('1000');await p.getByRole('button',{name:'Сохранить технику',exact:true}).click();await p.locator('#eq-dialog').waitFor({state:'hidden'});
const truckId=[...tables.equipment.keys()][1];
await p.waitForFunction(id=>!!CRMUsage.machine(id),truckId);
await p.locator('.eq-machine').filter({hasText:'Газель Бизнес'}).click();
await p.getByRole('button',{name:'Внести фактические показания',exact:true}).click();
await p.locator('[name=meter_actual]').fill('1010');
omitKmSnapshot=true;
await p.locator('#meter-reload').click();
await p.locator('#meter-error').filter({hasText:'Машины нет'}).waitFor();
assert.equal(await p.locator('#meter-form button[type=submit]').isDisabled(),true);
assert.equal(await p.locator('[name=meter_actual]').inputValue(),'1010');
omitKmSnapshot=false;
await p.locator('#meter-reload').click();
await p.locator('#meter-error').filter({hasText:'Данные обновлены'}).waitFor();
assert.equal(await p.locator('#meter-form button[type=submit]').isEnabled(),true);
assert.equal(await p.locator('[name=meter_actual]').inputValue(),'1010');
await p.locator('#meter-close').click();
await p.getByRole('button',{name:'Заказы',exact:true}).click();await add(p);await p.locator('#order-dialog').waitFor({state:'hidden'});await p.getByRole('button',{name:'Техника и подрядчики',exact:true}).click();await p.locator('[name=owned_machine]').selectOption([...tables.equipment.keys()][1]);await p.locator('[name=owned_distance]').waitFor({state:'visible'});await p.locator('[name=owned_hours]').fill('4');await p.locator('[name=owned_distance]').fill('40');await p.getByRole('button',{name:'Сохранить участие машины',exact:true}).click();await p.waitForFunction(()=>document.querySelectorAll('#owned-usage-list .eq-journal').length===1);assert.equal([...tables.equipment_order_links.values()][0].work_distance,40);assert.equal([...tables.equipment_order_links.values()][0].work_hours,4);await p.locator('#owned-usage-list').getByRole('button',{name:'Изменить часы машины',exact:true}).click();assert.equal(await p.locator('[name=owned_distance]').inputValue(),'40');// Participation may already know a machine while the meter snapshot still
// omits it. Saving hours with a hidden distance input must preserve its value.
await p.locator('#participation-done').click();
omitKmSnapshot=true;
const meterResponse=p.waitForResponse(r=>r.url().endsWith('/rpc/crm_meter_snapshot')&&r.ok());
await p.evaluate(()=>window.dispatchEvent(new Event('online')));
await meterResponse;
const kmId=[...tables.equipment.keys()][1];
await p.waitForFunction(id=>CRMUsage.available()&&!CRMUsage.machine(id),kmId);
await p.getByRole('button',{name:'Техника и подрядчики',exact:true}).click();
await p.locator('#owned-usage-list').getByRole('button',{name:'Изменить часы машины',exact:true}).click();
assert.equal(await p.locator('[name=owned_distance]').isVisible(),false);
await p.locator('[name=owned_hours]').fill('5');
await p.getByRole('button',{name:'Сохранить участие машины',exact:true}).click();
await p.waitForFunction(()=>document.getElementById('owned-usage-list').textContent.includes('5 ч'));
assert.equal([...tables.equipment_order_links.values()][0].work_distance,40);
const lastLinkWrite=requests.findLast(r=>r.method==='PATCH'&&r.url.includes('/equipment_order_links?'));
assert.equal(Object.hasOwn(lastLinkWrite.body,'work_distance'),false);
for(const [table,column] of [['equipment','meter_kind'],['equipment_order_links','work_distance']])assert.ok(requests.some(r=>{const u=new URL(r.url);return r.method==='GET'&&u.pathname.endsWith('/'+table)&&u.searchParams.get('select')?.split(',').includes(column)}),table+' must request '+column);assert.deepEqual(t.errors,[]);await t.context.close();console.log('PASS meter UI: explicit activation, manual correction/audit, effective counter, protected base, configurable TO, km input and 390/412/768/1280 layouts; mocked HTTP, real SDK.');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
