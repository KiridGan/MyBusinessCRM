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
 crm_order_payments:[],
 orders:[order(1,A,'Готовый заказ','2026-12-01','Выполнен',10000.01,1000),order(2,A,'Открытый заказ','2026-12-03','В работе',5000,200),order(3,A,'Отменённый заказ','2026-12-31','Отменён',7000,80),order(4,B,'Данные другого владельца','2026-12-03','Выполнен',999999,0),order(5,A,'Старый заказ без оплат','2025-11-30','Выполнен',4000,0)],
 equipment:[{id:id(11),user_id:A,name:'Rippa'},{id:id(12),user_id:A,name:'МКСМ'}],
 equipment_order_links:[{user_id:A,order_id:id(1),equipment_id:id(11),work_hours:4},{user_id:A,order_id:id(1),equipment_id:id(12),work_hours:5}],
 order_contractors:[{id:id(21),user_id:A,order_id:id(1),amount:250,pricing_mode:'fixed',contractor_name:'Тестовый подрядчик',equipment_name:'Самосвал',accounting_mode:'additional'},{id:id(22),user_id:A,order_id:id(1),amount:70,pricing_mode:'fixed',contractor_name:'Тестовый исполнитель',equipment_name:'Доставка',accounting_mode:'in_order'}],
 equipment_expenses:[{id:id(31),user_id:A,equipment_id:id(11),expense_date:'2026-12-19',created_at:stamp,amount:400,category:'ТО',accounting_mode:'additional'},
 {id:id(32),user_id:A,equipment_id:id(11),expense_date:'2026-12-19',created_at:stamp,amount:90,category:'Заправка',accounting_mode:'in_order'}]
};
Object.assign(rows.orders[0],{phone:'8 (999) 000-00-01',address:'г. Пример, ул. Схемная, 9 & строение #2',planned_start:'09:00:00',planned_end:'12:00:00'});
Object.assign(rows.orders[1],{phone:'',address:'',planned_start:null,planned_end:null});
Object.assign(rows.orders[2],{phone:'javascript:void(0)',address:'',planned_start:null,planned_end:null});
const compact=str=>str.replace(/[\u00a0\u202f\s]/g,'');
(async()=>{
 const browser=await launchMockBrowser();
 try{
  const c=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}});
  const p=await c.newPage(), requests=[], errors=[], mapRequests=[]; let failJournal=false, lostResponse=true, lostCorrection=true, legacy=true, tableExists=false;
  let snapshotMode='missing',snapshots=0;
  p.on('pageerror',err=>errors.push(err.stack));
  await c.route('**/*',route=>{
   const req=route.request(),u=new URL(req.url());
   const respond=(body,status=200)=>route.fulfill({status,contentType:'application/json',headers:{'x-supabase-api-version':'2024-01-01','access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-expose-headers':'X-Supabase-Api-Version'},body:JSON.stringify(body)});
   if(u.origin===api){
    requests.push([req.method(),u.pathname,u.searchParams.toString()]);
    if(req.method()==='OPTIONS')return respond({});
    const encoded=req.headers().authorization?.split('.')[1];
    let owner=A;
    if(encoded) { try { owner=JSON.parse(Buffer.from(encoded,'base64url').toString()).sub || A; } catch {} }
    if(u.pathname==='/auth/v1/token')return respond(session(req.postDataJSON().email.startsWith('other')?B:A));
    if(u.pathname==='/auth/v1/user')return respond(user(owner));
    if(u.pathname==='/auth/v1/logout')return respond({});
    if(u.pathname==='/rest/v1/rpc/crm_finance_snapshot'){
     assert.equal(req.method(),'GET');
     if(snapshotMode==='missing')return respond({code:'PGRST202'},404);
     snapshots++;
     const mine=table=>rows[table].filter(r=>r.user_id===owner);
     return respond({version:1,user_id:owner,orders:snapshotMode==='foreign'?rows.orders:mine('orders'),
       equipment:mine('equipment'),links:mine('equipment_order_links'),expenses:mine('equipment_expenses'),
       contractors:mine('order_contractors'),payments:mine('crm_order_payments').map(x=>({correction:null,...x}))});
    }
    if(u.pathname==='/rest/v1/rpc/crm_meter_snapshot')return respond({machines:[],entries:[]});
    if(u.pathname==='/rest/v1/rpc/crm_void_order_payment'){
     const x=req.postDataJSON(), entry=rows.crm_order_payments.find(r=>r.id===x.p_payment_id&&r.user_id===owner);
     if(!entry)return respond({code:'42501'},403);
     if(entry.correction)return entry.correction.reason===x.p_reason?respond(entry.id):respond({code:'23505'},409);
     entry.correction={reason:x.p_reason,created_at:stamp};
     if(lostCorrection){lostCorrection=false;return respond({code:'503'},503);}
     return respond(entry.id);
    }
    if(u.pathname==='/rest/v1/rpc/crm_record_order_payment'){
     const x=req.postDataJSON();
     assert.equal(owner,A);
     const o=rows.orders.find(o=>o.id===x.p_order_id&&o.user_id===owner);
     if(!o)return respond({code:'42501',message:'Order unavailable'},403);
     const existing=rows.crm_order_payments.find(e=>e.request_id===x.p_request_id);
     if(existing)return respond(existing.id);
     const prior=rows.crm_order_payments.filter(z=>z.order_id===x.p_order_id&&!z.correction).reduce((n,z)=>n+(z.kind==='receipt'?1:-1)*Number(z.amount),0);
     if(x.p_kind==='refund'&&Number(x.p_amount)>prior)return respond({code:'23514',message:'Refund exceeds received balance'},400);
     const record={id:id(40+rows.crm_order_payments.length),user_id:owner,request_id:x.p_request_id,order_id:x.p_order_id,kind:x.p_kind,paid_on:x.p_paid_on,amount:Number(x.p_amount),method:x.p_method,note:x.p_note,created_at:stamp};
     rows.crm_order_payments.push(record);
     if(lostResponse){lostResponse=false;return respond({code:'503',message:'Synthetic response lost after commit'},503);}
     return respond(record.id);
    }
    if(u.pathname==='/rest/v1/crm_order_payment_voids'){
     assert.equal(u.searchParams.get('limit'),'0');
     return tableExists?respond([]):respond({code:'PGRST205'},404);
    }
    const list=rows[u.pathname.split('/').pop()];
    if(!list||req.method()!=='GET')throw Error('Unexpected request: '+u.pathname+' '+req.method());
    if(failJournal&&u.pathname.endsWith('/equipment_expenses'))return respond({code:'503',message:'fixture unavailable'},503);
    assert.equal(u.searchParams.get('user_id'),'eq.'+owner);
    const cols=u.searchParams.get('select');
    const embedded=cols.includes(',correction:');
    if(legacy&&embedded)return respond({code:'PGRST200'},400);
    return respond(mockPage(list.filter(x=>x.user_id===owner),u).map(row=>{
     if(cols==='*')return row;
     const item=Object.fromEntries(cols.split(',correction:')[0].split(',').map(col=>[col,row[col]]));
     if(embedded)item.correction=row.correction||null;
     return item;
    }));
   }
   if(u.origin==='https://yandex.ru'){
     mapRequests.push({url:u,referrer:req.headers().referer});
     return route.fulfill({contentType:'text/html; charset=utf-8',body:'<p>Fixture map result</p>'});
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
  await p.goto(origin+'/#orders');
  await login('owner@example.test');
  const card=p.locator('#order-list [data-order-id="'+id(1)+'"]');
  const quick=card.locator('.order-quick-actions'), call=quick.getByRole('link',{name:'Позвонить'}), maps=quick.getByRole('link',{name:'На карте'});
  assert.equal(await call.getAttribute('href'),'tel:+79990000001');
  const external=new URL(await maps.getAttribute('href'));
  assert.equal(external.origin,'https://yandex.ru');
  assert.equal(external.searchParams.get('text'),rows.orders[0].address);
  assert.equal(external.searchParams.size,1);
  assert.equal(await maps.getAttribute('rel'),'noopener noreferrer');
  assert.equal(await maps.getAttribute('target'),'_blank');
  assert.equal(await card.locator('.order-heading time').textContent(),'01.12.2026 · 09:00–12:00');
  const noContact=p.locator('#order-list [data-order-id="'+id(2)+'"]');
  assert.match(await noContact.locator('.order-contacts').textContent(),/Адрес не указан.*Телефон не указан/);
  assert.equal(await noContact.locator('.order-quick-actions a').count(),0);
  assert.equal(await p.locator('#order-list [data-order-id="'+id(3)+'"] .order-quick-actions a').count(),0);
  const pay=quick.getByRole('button',{name:'Оплаты',exact:true});
  await pay.waitFor();
  const geometry=await pay.evaluate(b=>({
    height:b.getBoundingClientRect().height,top:b.getBoundingClientRect().top,
    facts:b.closest('.order-item').querySelector('.order-facts').getBoundingClientRect().top
  }));
  assert.ok(geometry.height>=44&&geometry.top<geometry.facts,JSON.stringify(geometry));
  assert.equal(mapRequests.length,0);
  const popupPromise=c.waitForEvent('page',{timeout:8000});await maps.click();const popup=await popupPromise;
  await popup.getByText('Fixture map result').waitFor();
  assert.equal(mapRequests.length,1);
  assert.equal(mapRequests[0].url.searchParams.get('text'),rows.orders[0].address);
  assert.equal(mapRequests[0].referrer,undefined);
  await popup.close();
  await pay.click();
  const dlg=p.getByRole('dialog',{name:'Оплаты по заказу'});
  const submit=dlg.locator('#payment-submit');
  assert.match(await dlg.locator('#payment-balance').textContent(),/Получено за вычетом возвратов: 0/);
  const fields=(k)=>dlg.locator('[name="'+k+'"]');
  async function fill(kind,amount,day,note=''){
   await fields('kind').selectOption(kind);
   await fields('paid_on').fill(day);
   await fields('amount').fill(amount);
   await fields('note').fill(note);
  }
  async function saved(n,status){
   await p.waitForFunction(({n,status})=>document.querySelectorAll('#payment-history tbody tr').length===n&&document.getElementById('payment-balance').textContent.replace(/[\u00a0\u202f\s]/g,'').includes(status),{n,status});
  }
  await fill('receipt','3000','2025-12-01');await submit.click();
  await p.getByRole('button',{name:'Проверить и повторить запись'}).waitFor();
  assert.equal(await fields('amount').isDisabled(),true);
  assert.equal(rows.crm_order_payments.length,1);
  // Navigating within the app must not silently discard the retry key.
  async function declineNavigation(){
    let warned=false;
    const dismiss=async d=>{warned=d.message().includes('не подтвержден');await d.dismiss();};
    p.once('dialog',dismiss);
    await p.evaluate(()=>{location.hash='finance';});
    await p.waitForFunction(()=>location.hash==='#orders',{},{timeout:3000});
    p.off('dialog',dismiss);
    assert.ok(warned,'missing unconfirmed operation warning');
    assert.equal(await p.evaluate(()=>location.hash),'#orders');
    assert.equal(await dlg.isVisible(),true);
    assert.equal(await p.locator('#orders-view').isVisible(),true);
    assert.equal(await p.locator('#finance-view').isVisible(),false);
  }
  await declineNavigation();
  assert.equal(await fields('amount').inputValue(),'3000');
  await submit.click();await saved(1,'Полученозавычетомвозвратов:3000₽');
  assert.equal(rows.crm_order_payments.length,1);
  await fill('receipt','2000','2025-12-02');await submit.click();await saved(2,'Полученозавычетомвозвратов:5000₽');
  await fill('refund','6000','2025-12-03','Проверка лимита');await submit.click();
  await p.waitForFunction(()=>document.getElementById('payment-error').textContent.includes('больше полученной'));
  assert.equal(rows.crm_order_payments.length,2);
  await p.waitForFunction(()=>!document.getElementById('payment-submit').disabled);
  await fill('refund','50','2025-12-03','Фактический возврат');await submit.click();await saved(3,'Осталось:5050,01₽');
  assert.equal(await dlg.getByRole('button',{name:/Исправить запись/}).count(),0);
  await dlg.getByRole('button',{name:'Закрыть',exact:true}).click();
  tableExists=true;
  await p.locator('#reload-orders').click();
  await quick.getByRole('button',{name:'Повторить загрузку оплат'}).waitFor();
  assert.equal(await pay.count(),0);
  legacy=false;
  await p.getByRole('navigation').getByRole('button',{name:'Техника',exact:true}).click();
  await p.getByRole('navigation').getByRole('button',{name:'Заказы',exact:true}).click();
  await card.getByRole('button',{name:'Оплаты',exact:true}).click();
  await dlg.getByRole('button',{name:/Исправить запись: Поступление, 2.*000/}).click();
  const cause=dlg.getByLabel('Причина исправления');
  const correct=dlg.getByRole('button',{name:'Отметить ошибку'});
  await cause.fill('Дублирующая запись');
  await correct.click();
  const retry=dlg.getByRole('button',{name:'Проверить и повторить'});
  await retry.waitFor();
  assert.equal(await cause.isDisabled(),true);
  await declineNavigation();
  assert.equal(await cause.inputValue(),'Дублирующая запись');
  await retry.click();
  await saved(3,'Осталось:7050,01₽');
  await dlg.getByText('Ошибочная запись: Дублирующая запись').waitFor();
  assert.equal(rows.crm_order_payments.length,3);
  assert.equal(rows.crm_order_payments.filter(x=>x.correction).length,1);
  await dlg.getByRole('button',{name:'Закрыть',exact:true}).click();
  await p.waitForFunction(()=>document.activeElement?.classList.contains('order-quick-payment'));
  if(process.env.ORDER_CARD_PREVIEW)await card.screenshot({path:process.env.ORDER_CARD_PREVIEW});
  await p.getByRole('navigation').getByRole('button',{name:'Финансы',exact:true}).click();
  await p.getByRole('button',{name:'Всё время',exact:true}).click();
  await p.locator('#cash-values').waitFor();
  await value('cash-received','3000₽');await value('cash-refunded','50₽');await value('cash-net','2950₽');await value('cash-due','7050,01₽');
  // A stale relationship cache must never restore a corrected receipt to totals.
  legacy=true;
  await p.locator('#cash-refresh').click();
  await p.locator('#cash-status').getByText(/Неполные итоги/).waitFor();
  assert.equal(await p.locator('#cash-values').isVisible(),false);
  legacy=false;
  snapshotMode='ready';
  await p.evaluate(()=>window.dispatchEvent(new Event('online')));
  await p.locator('#cash-values').waitFor();
  assert.equal(snapshots,1);
  snapshotMode='foreign';
  await p.locator('#finance-refresh').click();
  await p.locator('#cash-status').getByText(/Неполные итоги/).waitFor();
  assert.equal(await p.locator('#finance-content').isVisible(),false);
  snapshotMode='ready';
  await p.locator('#cash-refresh').click();
  await p.locator('#finance-content').waitFor();
  snapshotMode='missing';
  await p.locator('#cash-refresh').click();
  await p.locator('#cash-status').getByText(/Неполные итоги/).waitFor();
  assert.equal(await p.locator('#finance-content').isVisible(),false);
  snapshotMode='ready';
  await p.locator('#finance-refresh').click();
  await p.locator('#cash-values').waitFor();
  assert.equal(snapshots,4);
  await value('cash-net','2950₽');
  await p.getByText('Оплаты и возвраты за период',{exact:true}).click();
  await p.locator('#cash-entries').getByText('Ошибочная запись: Дублирующая запись').waitFor();
  await p.locator('#finance-content').waitFor();
  await value('finance-profit','12070,01₽');
  await p.locator('#finance-from').fill('2025-12-03');
  await p.locator('#finance-to').fill('2025-12-03');
  await p.locator('#finance-to').dispatchEvent('change');
  await value('cash-net','−50₽');await value('cash-due','7050,01₽');
  const due=p.locator('#cash-due-list'), reconcile=p.locator('#cash-reconcile-list');
  const workButton=(scope,name)=>scope.getByRole('button',{name:new RegExp('Оплаты: '+name)});
  await workButton(due,'Готовый заказ').waitFor();
  assert.match(compact(await due.locator('.cash-worklist-order').textContent()),/Заказ10000,01₽Полученозавычетомвозвратов2950₽Осталось7050,01₽/);
  assert.equal(await due.getByText('Старый заказ без оплат',{exact:true}).count(),0);
  assert.equal(await due.getByText('Открытый заказ',{exact:true}).count(),0);
  assert.equal(await due.getByText('Отменённый заказ',{exact:true}).count(),0);
  await workButton(due,'Готовый заказ').click();
  assert.equal(await p.evaluate(()=>location.hash),'#finance');
  assert.match(await dlg.locator('#payment-order').textContent(),/Готовый заказ · 01.12.2026/);
  await dlg.getByText('Ошибочная запись: Дублирующая запись').waitFor();
  await dlg.getByRole('button',{name:'Закрыть',exact:true}).click();
  await reconcile.getByText(/Нужно сверить/).first().click();
  await workButton(reconcile,'Старый заказ без оплат').click();
  assert.match(await dlg.locator('#payment-order').textContent(),/Старый заказ без оплат · 30.11.2025/);
  await fill('receipt','1000','2025-12-01');await submit.click();await saved(1,'Осталось:3000₽');
  await dlg.getByRole('button',{name:'Закрыть',exact:true}).click();
  await workButton(due,'Старый заказ без оплат').waitFor();
  await reconcile.getByText('Нет выполненных заказов, где нужно сверить оплаты.',{exact:true}).waitFor();
  await p.waitForFunction(()=>document.activeElement?.id==='cash-reconcile-title');
  await value('cash-net','−50₽');await value('cash-due','10050,01₽');
  assert.deepEqual(await due.locator('.cash-worklist-name strong').allTextContents(),['Готовый заказ','Старый заказ без оплат']);
  // Closing an unconfirmed attempt requires a new read before another payment.
  await workButton(due,'Старый заказ без оплат').click();
  lostResponse=true;
  await fill('receipt','0.01','2025-12-01');await submit.click();
  await p.getByRole('button',{name:'Проверить и повторить запись'}).waitFor();
  p.once('dialog',d=>d.accept());
  await dlg.locator('#payment-close').click();
  await p.waitForFunction(()=>document.querySelector('#cash-due').textContent.replace(/\s/g,'')==='10050₽');
  await workButton(due,'Старый заказ без оплат').click();
  await saved(2,'Осталось:2999,99₽');
  await dlg.locator('#payment-close').click();
  assert.equal(rows.crm_order_payments.length,5);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),true);
  await p.getByRole('navigation').getByRole('button',{name:'Заказы',exact:true}).click();
  await p.locator('#logout').click();await p.locator('#auth-panel').waitFor();
  await p.getByRole('navigation').getByRole('button',{name:'Финансы',exact:true}).click();
  assert.equal(await p.locator('#cash-panel').isVisible(),false);
  assert.equal(await p.locator('#cash-net').textContent(),'');
  assert.equal(requests.filter(([method,p])=>method==='POST'&&p==='/rest/v1/rpc/crm_record_order_payment').length,7);
  assert.equal(requests.filter(([method,p])=>method==='POST'&&p==='/rest/v1/rpc/crm_void_order_payment').length,2);
  assert.equal(await p.locator('#cash-due-orders').textContent(),'');
  assert.equal(await p.locator('#cash-reconcile-orders').textContent(),'');
  await p.getByRole('navigation').getByRole('button',{name:'Заказы',exact:true}).click();
  await login('other@example.test');
  await p.getByRole('navigation').getByRole('button',{name:'Финансы',exact:true}).click();
  await p.locator('#cash-values').waitFor();
  await p.locator('#cash-reconcile-title').click();
  await workButton(reconcile,'Данные другого владельца').waitFor();
  await p.setViewportSize({width:1280,height:840});
  assert.equal(await workButton(reconcile,'Данные другого владельца').isVisible(),true);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),true);
  assert.equal(await reconcile.getByText('Старый заказ без оплат',{exact:true}).count(),0);
  await p.getByRole('navigation').getByRole('button',{name:'Заказы',exact:true}).click();
  const otherCard=p.locator('#order-list [data-order-id="'+id(4)+'"]');
  await otherCard.getByText(/Получено: 0 ₽/).waitFor();
  // The backend has received a confirmed payment from another device.
  rows.crm_order_payments.push({
   id:id(70),user_id:B,order_id:id(4),kind:'receipt',paid_on:'2026-12-03',
   amount:125.50,method:'transfer',note:'',created_at:stamp,
  });
  await p.locator('#reload-orders').click();
  await otherCard.getByText(/Получено: 125,50 ₽/).waitFor();
  assert.equal(requests.filter(([method,p])=>method==='POST'&&p==='/rest/v1/rpc/crm_record_order_payment').length,7);
  assert.deepEqual(errors,[]);
  console.log('PASS payment UI: advance, second receipt, same-ID retry after lost reply, refund rejection and valid refund, finance filters, calculated profit unchanged, mobile, logout, legacy API and repeat-safe corrections, finance worklists, direct modal, live list transition, focus and account isolation.');
 } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
