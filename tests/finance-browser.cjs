// Test the published entry point with the real vendored SDK and a synthetic, isolated backend.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {launchMockBrowser,readAsset,mockAccessToken:jwt,mockPassword,mockRefreshToken,mockPage,blockUnexpectedRequest}=require('./fixtures/browser-environment.cjs');
const root=path.resolve(__dirname,'..'),origin='https://crm.test',api='https://financefixtures.supabase.co';
const A='11111111-1111-4111-a111-111111111111',B='22222222-2222-4222-a222-222222222222';
const id=n=>`77777777-7777-4777-a777-${String(n).padStart(12,'0')}`;
const user=(id)=>({id,aud:'authenticated',role:'authenticated',email:id===A?'owner@example.test':'other@example.test',app_metadata:{},user_metadata:{}});
const session=id=>({access_token:jwt(id),refresh_token:mockRefreshToken(id),expires_in:3600,token_type:'bearer',user:user(id)});
const stamp='2026-12-01T12:00:00.000Z';
const order=(n,owner,client_name,order_date,status,amount,expenses)=>({id:id(n),user_id:owner,created_at:stamp,client_name,order_date,status,amount,expenses,phone:'private fixture phone',address:'private fixture address'});
const rows={
 orders:[order(1,A,'Готовый заказ','2026-12-01','Выполнен',10000.01,1000),order(2,A,'Открытый заказ','2026-12-03','В работе',5000,200),order(3,A,'Отменённый заказ','2026-12-31','Отменён',7000,80),order(4,B,'Данные другого владельца','2026-12-03','Выполнен',999999,0)],
 equipment:[{id:id(11),user_id:A,name:'Rippa'},{id:id(12),user_id:A,name:'МКСМ'}],
 equipment_order_links:[{user_id:A,order_id:id(1),equipment_id:id(11),work_hours:4},{user_id:A,order_id:id(1),equipment_id:id(12),work_hours:5}],
 order_contractors:[{id:id(21),user_id:A,order_id:id(1),amount:250,accounting_mode:'additional'},{id:id(22),user_id:A,order_id:id(1),amount:70,accounting_mode:'in_order'}],
 equipment_expenses:[{id:id(31),created_at:stamp,user_id:A,equipment_id:id(11),expense_date:'2026-12-19',amount:400,category:'ТО',accounting_mode:'additional'},
 {id:id(32),created_at:stamp,user_id:A,equipment_id:id(11),expense_date:'2026-12-19',amount:90,category:'Заправка',accounting_mode:'in_order'}]
};
const compact=str=>str.replace(/[\u00a0\u202f\s]/g,'');
(async()=>{
 const browser=await launchMockBrowser();
 try{
  const c=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}});
  const p=await c.newPage(), requests=[], errors=[]; let failJournal=false;
  p.on('pageerror',err=>errors.push(err.message));
  await c.route('**/*',route=>{
   const req=route.request(),u=new URL(req.url());
   const respond=(body,status=200)=>route.fulfill({status,contentType:'application/json',headers:{'x-supabase-api-version':'2024-01-01','access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-expose-headers':'X-Supabase-Api-Version'},body:JSON.stringify(body)});
   if(u.origin===api){
    requests.push([req.method(),u.pathname,u.searchParams.toString()]);
    if(req.method()==='OPTIONS')return respond({});
if(u.pathname==='/rest/v1/crm_order_payments')return respond({code:'PGRST205',message:'Optional payments feature not installed in this fixture'},404);
    const encoded=req.headers().authorization?.split('.')[1];
    let owner=A;
    if(encoded) { try { owner=JSON.parse(Buffer.from(encoded,'base64url').toString()).sub || A; } catch {} }
    if(u.pathname==='/auth/v1/token')return respond(session(req.postDataJSON().email.startsWith('other')?B:A));
    if(u.pathname==='/auth/v1/user')return respond(user(owner));
    if(u.pathname==='/auth/v1/logout')return respond({});
    if(u.pathname==='/rest/v1/rpc/crm_finance_snapshot')return respond({code:'PGRST202'},404);
    if(u.pathname==='/rest/v1/rpc/crm_meter_snapshot')return respond({machines:[],entries:[]});
    const list=rows[u.pathname.split('/').pop()];
    if(!list||req.method()!=='GET')throw Error('Unexpected request: '+u.pathname+' '+req.method());
    if(failJournal&&u.pathname.endsWith('/equipment_expenses'))return respond({code:'503',message:'fixture unavailable'},503);
    assert.equal(u.searchParams.get('user_id'),'eq.'+owner);
    const cols=u.searchParams.get('select');
    return respond(mockPage(list.filter(x=>x.user_id===owner),u).map(row=>cols==='*'?row:Object.fromEntries(cols.split(',').map(col=>[col,row[col]]))));
   }
   if(u.origin!==origin)return blockUnexpectedRequest(route);
   let file=decodeURIComponent(u.pathname.slice(1))||'index.html';
   if(file==='config.js')return route.fulfill({contentType:'text/javascript',body:`window.CRM_CONFIG={supabaseUrl:${JSON.stringify(api)},supabasePublishableKey:'sb_publishable_FIXTURE'};`});
   file=path.resolve(root,file); if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
   if(file.endsWith('/index.html'))return route.fulfill({contentType:'text/html; charset=utf-8',body:readAsset(file,origin,api)});
   return route.fulfill({path:file});
  });
  async function login(email){
   await p.locator('#login-email').fill(email);
   await p.locator('#login-password').fill(mockPassword);
   await p.getByRole('button',{name:'Войти',exact:true}).click();
   await p.locator('#account-panel').waitFor({state:'visible'});
   await p.waitForFunction(()=>document.getElementById('sync-state').textContent.startsWith('Обновлено'));
  }
  async function value(id,expected){const got=compact(await p.locator('#'+id).textContent());assert.equal(got,expected);}
  await p.goto(origin+'/#finance');
  await p.getByRole('heading',{name:'Финансы',exact:true}).waitFor();
  await p.getByRole('button',{name:'Перейти ко входу'}).click();
  await login('owner@example.test');
  await p.getByRole('navigation').getByRole('button',{name:'Финансы',exact:true}).click();
  await p.locator('#finance-content').waitFor();
  await p.getByRole('button',{name:'Всё время',exact:true}).click();
  await value('finance-revenue','10000,01₽');await value('finance-costs','1930₽');await value('finance-profit','8070,01₽');
  assert.match(await p.locator('#finance-machines').textContent(),/Заказы без привязки/);
  assert.doesNotMatch(await p.locator('#finance-content').textContent(),/Данные другого владельца|private fixture phone/);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),true);
  assert.equal(await p.locator('.finance-scroll').first().evaluate(e=>e.scrollWidth>e.clientWidth),true);
  await p.locator('#finance-from').fill('2026-12-19');
  await p.locator('#finance-to').fill('2026-12-19');
  await p.locator('#finance-to').dispatchEvent('change');
  await value('finance-revenue','0₽');await value('finance-profit','−400₽');
  await p.locator('#finance-from').fill('2026-12-20');
  await p.locator('#finance-from').dispatchEvent('change');
  assert.equal(await p.locator('#finance-content').isVisible(),false);
  assert.match(await p.locator('#finance-status').textContent(),/позже/);
  await p.getByRole('button',{name:'Всё время',exact:true}).click();
  const refresh=p.locator('#finance-refresh');
  failJournal=true;await refresh.click();
  await p.waitForFunction(()=>document.getElementById('finance-status').classList.contains('order-error'));
  assert.equal(await p.locator('#finance-content').isVisible(),false);
  failJournal=false;await p.evaluate(()=>window.dispatchEvent(new Event('online')));
  await p.locator('#finance-content').waitFor();
  await value('finance-profit','8070,01₽');
  await p.getByRole('navigation').getByRole('button',{name:'Заказы',exact:true}).click();
  await p.locator('#logout').click();await p.locator('#auth-panel').waitFor();
  await p.getByRole('navigation').getByRole('button',{name:'Финансы',exact:true}).click();
  await p.getByRole('button',{name:'Перейти ко входу'}).waitFor();
  assert.equal(await p.locator('#finance-content').isVisible(),false);
  assert.equal(await p.locator('#finance-revenue').textContent(),'');
  await p.getByRole('button',{name:'Перейти ко входу'}).click();
  await login('other@example.test');
  await p.getByRole('navigation').getByRole('button',{name:'Финансы',exact:true}).click();
  await p.locator('#finance-content').waitFor();
  await p.getByRole('button',{name:'Всё время',exact:true}).click();
  await value('finance-revenue','999999₽');
  assert.doesNotMatch(await p.locator('#finance-orders').textContent(),/Готовый заказ/);
  assert.ok(requests.some(([method,path,q])=>method==='GET'&&path.endsWith('/orders')&&new URLSearchParams(q).get('select')?.includes('amount,expenses')&&!new URLSearchParams(q).get('select')?.includes('phone')));
  assert.equal(requests.filter(([method,path])=>path.startsWith('/rest/v1/')&&!['GET','OPTIONS'].includes(method)&&!path.endsWith('/crm_meter_snapshot')).length,0);
  assert.deepEqual(errors,[]);
  console.log('PASS finance browser: navigation, exact totals, filters, mobile layout, incomplete-data error and retry, auth/account isolation and read-only requests.');
 } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
