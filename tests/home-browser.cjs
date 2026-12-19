const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {launchMockBrowser,readAsset,mockAccessToken:jwt,mockPassword,mockRefreshToken,mockPage,blockUnexpectedRequest}=require('./fixtures/browser-environment.cjs');
const root=path.resolve(__dirname,'..'),origin='https://home.test',api='https://homefixture.supabase.co';
const A='11111111-1111-4111-a111-111111111111',B='22222222-2222-4222-a222-222222222222';
const id=n=>'77777777-7777-4777-a777-'+String(n).padStart(12,'0');
const day='2026-12-04',stamp=day+'T04:30:00Z';
const user=id=>({id,aud:'authenticated',role:'authenticated',email:id===A?'a@example.test':'b@example.test',app_metadata:{},user_metadata:{}});
const makeSession=id=>({access_token:jwt(id),refresh_token:mockRefreshToken(id),expires_in:3600,token_type:'bearer',user:user(id)});
const o=(n,u,client,status,date,amount,start=null,end=null)=>({id:id(n),user_id:u,created_at:stamp,client_name:client,status,order_date:date,amount,expenses:0,planned_start:start,planned_end:end});
const m=(n,name,extra={})=>({id:id(n),user_id:A,name,archived_at:null,status:'Свободна',meter_value:100,next_service_date:null,next_service_meter:null,service_warning_threshold:10,meter_kind:'hours',...extra});
const rows={orders:[
 o(1,A,'Котлован под септик','Согласован',day,12000,'09:00:00','12:00:00'),
 o(2,A,'Траншея на участке','В работе','2026-12-06',15000),
 o(3,A,'Отменено','Отменён',day,12000),o(4,A,'Новая заявка','Новая заявка',day,12000),
 o(5,A,'Завершённый заказ','Выполнен','2026-11-25',10000),o(6,A,'К сверке','Выполнен','2026-11-26',4000),
 o(7,A,'Вне недели','Согласован','2026-12-11',15000),
 o(8,B,'Заказ другого аккаунта','Согласован',day,15000)
],equipment:[m(11,'Rippa R10',{next_service_meter:110}),m(12,'Газель',{next_service_date:'2026-12-09',meter_kind:'km'}),
 m(13,'Архивный МКСМ',{archived_at:stamp,next_service_date:'2026-11-10'})],
 equipment_order_links:[{user_id:A,order_id:id(1),equipment_id:id(11)}],
 equipment_expenses:[],order_contractors:[],crm_order_payments:[
  {id:id(21),user_id:A,order_id:id(5),kind:'receipt',paid_on:'2026-11-25',amount:3000,correction:null},
  {id:id(22),user_id:A,order_id:id(5),kind:'receipt',paid_on:'2026-11-25',amount:1000,correction:{reason:'Дубль'}}
 ]};
(async()=>{
 const browser=await launchMockBrowser();
 try{
  const c=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844},timezoneId:'Asia/Novosibirsk'});
  const p=await c.newPage(), requests=[], errors=[];let failCash=false,failFleet=false,atomic=false,compact=false;
  p.on('pageerror',err=>errors.push(err.stack));
  await p.clock.setFixedTime(new Date(stamp));
  await c.route('**/*',route=>{
   const req=route.request(),u=new URL(req.url());
   const respond=(body,status=200)=>route.fulfill({status,contentType:'application/json',headers:{'x-supabase-api-version':'2024-01-01','access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-expose-headers':'X-Supabase-Api-Version'},body:JSON.stringify(body)});
   if(u.origin===api){
    requests.push([req.method(),u.pathname,u.searchParams.get('user_id')]);
    if(req.method()==='OPTIONS')return respond({});
    const encoded=req.headers().authorization?.split('.')[1];
    let owner=A;if(encoded){try{owner=JSON.parse(Buffer.from(encoded,'base64url').toString()).sub||A;}catch{}}
    if(u.pathname==='/auth/v1/token')return respond(makeSession(req.postDataJSON().email?.startsWith('b@')?B:A));
    if(u.pathname==='/auth/v1/user')return respond(user(owner));
    if(u.pathname==='/auth/v1/logout')return respond({});
    if(u.pathname==='/rest/v1/rpc/crm_home_balance'){
      if(!compact)return respond({code:'PGRST202'},404);
      assert.equal(req.method(),'GET');
      return respond({version:1,user_id:owner,due_cents:owner===A?'700501':'0',
        open_orders:owner===A?1:0,unrecorded_cents:'0',unchecked:0});
    }
    if(u.pathname==='/rest/v1/rpc/crm_finance_snapshot'){
      if(!atomic)return respond({code:'PGRST202'},404);
      assert.equal(req.method(),'GET');
      // The independent visits response still has the old price.
      const mine=k=>rows[k].filter(row=>row.user_id===owner);
      return respond({version:1,user_id:owner,equipment:mine('equipment'),expenses:[],contractors:[],
        links:mine('equipment_order_links'),payments:mine('crm_order_payments'),
        orders:mine('orders').map(o=>o.id===id(5)?{...o,amount:'10005.01'}:o)});
    }
    if(u.pathname==='/rest/v1/rpc/crm_meter_snapshot')return failFleet
      ?respond({code:'503',message:'Meter unavailable'},503):respond({machines:owner===A?[{equipment_id:id(11),current_value:112}]:[],entries:[]});
    const table=u.pathname.split('/').pop(), list=rows[table];
    if(!list||req.method()!=='GET')throw Error('Unexpected request: '+u.pathname+' '+req.method());
    if(failCash&&table==='crm_order_payments')return respond({code:'503',message:'Payments unavailable'},503);
    assert.equal(u.searchParams.get('user_id'),'eq.'+owner);
    return respond(mockPage(list.filter(x=>x.user_id===owner),u));
   }
   if(u.origin!==origin)return blockUnexpectedRequest(route);
   let file=decodeURIComponent(u.pathname.slice(1))||'index.html';
   if(file==='config.js')return route.fulfill({contentType:'text/javascript',body:`window.CRM_CONFIG={supabaseUrl:${JSON.stringify(api)},supabasePublishableKey:'sb_publishable_HOMEFIXTURE'};`});
   file=path.resolve(root,file); if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
   if(file.endsWith('/index.html'))return route.fulfill({contentType:'text/html; charset=utf-8',body:readAsset(file,origin,api)});
   return route.fulfill({path:file});
  });
  const button=n=>p.getByRole('button',{name:n,exact:true});
  async function login(email){
   await p.locator('#login-email').fill(email);
   await p.locator('#login-password').fill(mockPassword);
   await button('Войти').click();
   await p.waitForFunction(()=>document.getElementById('sync-state').textContent.startsWith('Обновлено'));
  }
  await p.goto(origin+'/');
  await p.getByRole('heading',{name:'Сводка на сегодня',exact:true}).waitFor();
  await p.getByRole('heading',{name:'Рабочий обзор после входа'}).waitFor();
  assert.equal(await p.locator('#home-cards').isVisible(),false);
  assert.equal(requests.filter(x=>x[1].startsWith('/rest/v1/')).length,0);
  await p.getByRole('link',{name:'Открыть заказы'}).click();
  await login('a@example.test');
  const brand=p.getByRole('link',{name:'Моя спецтехника, главная'});
  await brand.click();
  const v=p.locator('#home-visits'), cash=p.locator('#home-cash'), svc=p.locator('#home-service');
  await v.getByText('Котлован под септик').waitFor();
  assert.match(await v.textContent(),/09:00–12:00.*Rippa R10/);
  assert.match(await v.textContent(),/Время не указано.*Траншея на участке.*Машина не привязана/);
  assert.equal(await v.locator('li').count(),2);
  await cash.locator('.work-number').waitFor();
  assert.equal((await cash.locator('.work-number').textContent()).replace(/\s/g,''),'7000₽');
  assert.match(await cash.textContent(),/раздельно/);
  assert.match(await cash.textContent(),/Нужно сверить: 1/);
  await svc.getByText(/ТО просрочено · порог превышен на 2 мч/).waitFor();
  assert.equal(await p.locator('body').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(243, 246, 248)');
  assert.equal(await p.locator('.work-action').first().evaluate(n=>getComputedStyle(n).color),'rgb(11, 98, 93)');
  assert.equal(await p.locator('.work-alert').first().evaluate(n=>getComputedStyle(n).color),'rgb(155, 39, 52)');
  assert.match(await svc.textContent(),/Газель.*Скоро плановое ТО/);
  assert.equal(await svc.getByText('Архивный МКСМ').count(),0);
  for(const width of [320,390,1280]){
    await p.setViewportSize({width,height:844});
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    assert.ok(await p.locator('#home-title').evaluate(h=>parseFloat(getComputedStyle(h).fontSize)<=25));
    assert.ok(await p.locator('.work-overview').evaluate(h=>h.getBoundingClientRect().height<=85));
  }
  if(process.env.HOME_PREVIEW) {
    await p.setViewportSize({width:390,height:844});
    await p.screenshot({path:process.env.HOME_PREVIEW,fullPage:true});
  }
  failCash=true;failFleet=true;await button('Обновить').click();
  await cash.getByText(/Данные не загрузились/).waitFor();await svc.getByText(/Данные не загрузились/).waitFor();
  await v.getByText('Котлован под септик').waitFor();
  assert.equal(await cash.locator('.work-number').count(),0);
  failCash=false;failFleet=false;await button('Обновить').click();await cash.locator('.work-number').waitFor();
  atomic=true;failCash=true;await button('Обновить').click();
  await cash.locator('.work-number').waitFor();
  assert.equal((await cash.locator('.work-number').textContent()).replace(/\s/g,''),'7005,01₽');
  assert.doesNotMatch(await cash.textContent(),/раздельно/);
  atomic=false;failCash=false;await button('Обновить').click();
  await cash.getByText(/Данные не загрузились/).waitFor();
  assert.equal(await cash.locator('.work-number').count(),0);
  compact=true;
  const start=requests.length;
  await p.setViewportSize({width:320,height:844});
  await button('Обновить').click();
  await cash.locator('.work-number').waitFor();
  assert.equal((await cash.locator('.work-number').textContent()).replace(/\s/g,''),'7005,01₽');
  assert.equal(requests.slice(start).some(([,p])=>p.endsWith('/crm_finance_snapshot')),false);
  atomic=true;
  for(const [name,hash] of [['К финансам','#finance'],['К технике','#equipment'],['К заказам','#orders']]){
    await p.getByRole('link',{name}).click();
    assert.equal(await p.evaluate(()=>location.hash),hash);
    await brand.click();await v.getByText('Котлован под септик').waitFor();
  }
  await p.getByRole('link',{name:'К заказам'}).click();
  await p.locator('#logout').click();await p.locator('#auth-panel').waitFor();
  assert.equal(await v.textContent(),'');
  await login('b@example.test');await brand.click();await v.getByText('Заказ другого аккаунта').waitFor();
  assert.equal(await v.getByText('Котлован под септик').count(),0);
  assert.equal(requests.filter(([method,p])=>p.startsWith('/rest/v1/')&&!['GET','OPTIONS'].includes(method)&&p!=='/rest/v1/rpc/crm_meter_snapshot').length,0);
  assert.deepEqual(errors,[]);
  console.log('PASS home: mobile/desktop, real SDK, auth isolation, no writes, confirmed visits and exact debt, effective meter, independent errors/retry, all section links.');
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
