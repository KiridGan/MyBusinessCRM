const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {launchMockBrowser,readAsset,mockAccessToken:jwt,mockPassword,mockRefreshToken,mockPage,mockRevisionMatches,reviseMockRow,blockUnexpectedRequest}=require('./fixtures/browser-environment.cjs');
const root=path.resolve(__dirname,'..'),origin='https://agenda.test',api='https://agendafixture.supabase.co';
const A='11111111-1111-4111-a111-111111111111',B='22222222-2222-4222-a222-222222222222';
const id=n=>'77777777-7777-4777-a777-'+String(n).padStart(12,'0');
const date='2026-12-04';
const stamp=date+'T04:30:00Z';
const user=id=>({id,aud:'authenticated',role:'authenticated',email:id===A?'a@example.test':'b@example.test',app_metadata:{},user_metadata:{}});
const makeSession=id=>({access_token:jwt(id),refresh_token:mockRefreshToken(id),expires_in:3600,token_type:'bearer',user:user(id)});
const rows={orders:[
 {id:id(1),user_id:A,created_at:stamp,client_name:'Основной заказ',order_date:date,status:'Согласован',amount:10000,expenses:0,
  planned_start:'09:00:00',planned_end:'12:00:00',phone:'111',address:'Основной адрес',work_type:'Котлован',equipment:'Rippa',comment:'Основной комментарий'},
 {id:id(2),user_id:B,created_at:stamp,client_name:'Чужой заказ',order_date:date,status:'Согласован',amount:1000,expenses:0,planned_start:null,planned_end:null}],
 equipment:[{id:id(10),user_id:A,name:'Rippa',archived_at:null,status:'Свободна',meter_kind:'h',hourly_rate:2500},
  {id:id(11),user_id:A,name:'Архивная машина',archived_at:stamp,status:'Свободна',meter_kind:'h',hourly_rate:1000},
  {id:id(12),user_id:A,name:'Неактивная машина',archived_at:null,status:'Неактивна',meter_kind:'h',hourly_rate:1000},
  {id:id(13),user_id:B,name:'Чужая машина',archived_at:null,status:'Свободна',meter_kind:'h',hourly_rate:1000}],
 equipment_order_links:[{user_id:A,order_id:id(1),equipment_id:id(10),work_hours:4,hourly_rate:2500}],
 equipment_expenses:[],order_contractors:[],crm_order_payments:[]};
(async()=>{
 const browser=await launchMockBrowser();
 try{
  const c=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844},timezoneId:'Asia/Novosibirsk'});
  const p=await c.newPage(), requests=[], errors=[];let legacy=false, lost=true, missingLinks=false, missingFleet=false;
  p.setDefaultTimeout(10000);
  p.on('pageerror',err=>errors.push(err.stack));
  await p.clock.setFixedTime(new Date(stamp));
  await c.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());
   const respond=(body,status=200)=>route.fulfill({status,contentType:'application/json',headers:{'x-supabase-api-version':'2024-01-01','access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-expose-headers':'X-Supabase-Api-Version'},body:JSON.stringify(body)});
   if(u.origin===api){
    requests.push([req.method(),u.pathname,req.postDataJSON()]);
    if(req.method()==='OPTIONS')return respond({});
    if(u.pathname==='/rest/v1/rpc/crm_write_at_revision')return respond({code:'PGRST202'},404);
    const encoded=req.headers().authorization?.split('.')[1];
    let owner=A;if(encoded){try{owner=JSON.parse(Buffer.from(encoded,'base64url').toString()).sub||A;}catch{}}
    if(u.pathname==='/auth/v1/token')return respond(makeSession(req.postDataJSON().email?.startsWith('b@')?B:A));
    if(u.pathname==='/auth/v1/user')return respond(user(owner));
    if(u.pathname==='/auth/v1/logout')return respond({});
    if(u.pathname==='/rest/v1/rpc/crm_meter_snapshot')return respond({machines:[],entries:[]});
    if(u.pathname==='/rest/v1/rpc/crm_create_order_for_machine'){
      const {p_order:o,p_equipment_id:m}=req.postDataJSON();
      assert.equal(o.user_id,owner);assert.equal(m,id(10));
      const prev=rows.orders.find(x=>x.id===o.id);
      if(prev){assert.deepEqual({...prev,created_at:undefined,crm_revision:undefined},{...o,created_at:undefined,crm_revision:undefined});return respond(o.id);}
      rows.orders.push({...o,created_at:stamp});
      rows.equipment_order_links.push({user_id:owner,order_id:o.id,equipment_id:m,work_hours:0,hourly_rate:2500,work_distance:0});
      if(lost){lost=false;return respond({code:'503',message:'Response lost after commit'},503);}
      return respond(o.id);
    }
    const table=u.pathname.split('/').pop(), list=rows[table];
    if(!list)throw Error('Unexpected request: '+u.pathname+' '+req.method());
    if(table==='equipment'&&missingFleet)return respond({code:'503',message:'Fleet unavailable'},503);
    if(table==='equipment_order_links'&&missingLinks){
      const retried=await p.evaluate(()=>document.getElementById('agenda-retry').dataset.mockRetried==='true');
      if(!retried)return respond({code:'503',message:'Links unavailable'},503);
      missingLinks=false;
    }
    const cols=u.searchParams.get('select')||'*';
    if(table==='orders'&&legacy&&cols.includes('planned_start'))return respond({code:'42703',message:'column orders.planned_start does not exist'},400);
    const filtered=list.filter(x=>x.user_id===owner&&(!u.searchParams.get('id')||u.searchParams.get('id')==='eq.'+x.id)&&mockRevisionMatches(x,u));
    if(req.method()==='GET')return respond(mockPage(filtered,u));
    if(table==='orders'&&req.method()==='PATCH'){
      assert.equal(filtered.length,1);const o=req.postDataJSON();assert.equal(u.searchParams.get('user_id'),'eq.'+owner);
      Object.assign(filtered[0],reviseMockRow(filtered[0],o));return respond(filtered[0]);
    }
    if(table==='orders'&&req.method()==='POST'){
      const o=req.postDataJSON();assert.equal(o.user_id,owner);const saved={...o,created_at:stamp};
      list.push(saved);return respond(saved,201);
    }
    throw Error('Unexpected write: '+u.pathname+' '+req.method());
   }
   if(u.origin!==origin)return blockUnexpectedRequest(route);
   let file=decodeURIComponent(u.pathname.slice(1))||'index.html';
   if(file==='config.js')return route.fulfill({contentType:'text/javascript',body:`window.CRM_CONFIG={supabaseUrl:${JSON.stringify(api)},supabasePublishableKey:'sb_publishable_SCHEDULEFIXTURE'};`});
   file=path.resolve(root,file); if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
   if(file.endsWith('/index.html'))return route.fulfill({contentType:'text/html; charset=utf-8',body:readAsset(file,origin,api)});
   return route.fulfill({path:file});
  });
  const button=n=>p.getByRole('button',{name:n,exact:true});
  const form=p.locator('#order-form'), field=n=>form.locator('[name="'+n+'"]'), warning=p.locator('#agenda-warning');
  const panel=p.locator('#agenda-panel'), agenda=p.locator('#agenda-days');
  async function login(email){
   await p.locator('#login-email').fill(email);
   await p.locator('#login-password').fill(mockPassword);
   await button('Войти').click();
   await p.waitForFunction(()=>document.getElementById('sync-state').textContent.startsWith('Обновлено'));
  }
  await p.goto(origin+'/#orders');
  await login('a@example.test');
  await p.waitForFunction(()=>{
   const status=document.querySelector('#order-list .status-pill[data-status="Согласован"]');
   return status?.textContent==='Согласован'&&getComputedStyle(status).backgroundColor==='rgb(255, 243, 218)';
  });
  assert.equal(await p.locator('#add-order').evaluate(n=>getComputedStyle(n).color),'rgb(21, 37, 48)');
  assert.equal(await p.locator('#add-order').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(255, 176, 32)');
  await panel.locator('summary').click();
  const next=button('Ещё заказ на этот день');
  await next.waitFor();
  assert.equal(await agenda.locator('.agenda-day').count(),7);
  assert.match(await agenda.textContent(),/Основной заказКотлован09:00–12:00/);
  assert.equal(await agenda.getByText('Чужой заказ').count(),0);
  await button('Следующая неделя').click();
  await agenda.getByText('Основной заказ').waitFor({state:'hidden'});
  await button('Текущая неделя').click();
  await next.click();
  assert.equal(await field('date').inputValue(),date);
  assert.equal(await field('agenda_machine').inputValue(),id(10));
  assert.equal(await field('equipment').inputValue(),'Rippa');
  assert.equal(await field('agenda_machine').locator('option[value="'+id(11)+'"]').count(),0);
  for(const name of ['client','phone','address','work','comment','cost','agenda_start','agenda_end'])assert.equal(await field(name).inputValue(),'',name);
  await warning.waitFor();
  assert.match(await warning.textContent(),/На этот день уже есть заказ/);
  await field('client').fill('Сосед');
  await field('cost').fill('3000');
  await field('status').selectOption('Согласован');
  await field('agenda_start').fill('10:00');await field('agenda_end').fill('11:00');
  assert.match(await warning.textContent(),/Время пересекается/);
  await field('agenda_end').fill('');
  await button('Сохранить заказ').click();
  assert.match(await p.locator('#form-error').textContent(),/Укажи оба времени/);
  await field('agenda_start').fill('12:00');await field('agenda_end').fill('14:00');
  await warning.waitFor({state:'hidden'});
  await button('Сохранить заказ').click();
  await p.waitForFunction(()=>document.getElementById('form-error').textContent.includes('Не удалось'));
  assert.equal(rows.orders.length,3);
  assert.equal(rows.equipment_order_links.length,2);
  await button('Сохранить заказ').click();
  await p.locator('#order-dialog').waitFor({state:'hidden'});
  const neighbor=rows.orders.find(x=>x.client_name==='Сосед');
  const link=rows.equipment_order_links.find(x=>x.order_id===neighbor.id);
  assert.equal(link.work_hours,0);
  assert.equal(rows.equipment_order_links.find(x=>x.order_id===id(1)).work_hours,4);
  assert.equal(rows.orders.length,3);
  const neighborTile=agenda.locator('.agenda-order').filter({hasText:'Сосед'});
  await neighborTile.getByRole('button',{name:'Открыть заказ'}).click();
  assert.equal(await field('agenda_start').inputValue(),'12:00');
  await field('agenda_start').fill('11:00');
  await warning.waitFor();
  await button('Сохранить заказ').click();
  await p.locator('#order-dialog').waitFor({state:'hidden'});
  await neighborTile.getByText('Пересечение по времени',{exact:true}).waitFor();
  for(const width of [390,1280]){
    await p.setViewportSize({width,height:844});
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  }
  await p.locator('#agenda-retry').evaluate(button=>button.addEventListener('click',()=>{
    button.dataset.mockRetried='true';
  },{capture:true,once:true}));
  missingLinks=true;await p.locator('#reload-orders').click();
  await p.getByText(/График скрыт/).waitFor();
  assert.equal(await agenda.locator('.agenda-order').count(),0);
  await button('Обновить график').click();await neighborTile.waitFor();
  await panel.locator('summary').click(); // normal entry, not the calendar shortcut
  await p.setViewportSize({width:390,height:844});
  await p.locator('#add-order').click();
  const picker=form.getByLabel('Техника',{exact:true});
  await picker.waitFor();
  await p.waitForFunction(()=>Array.from(document.querySelector('[name="agenda_machine"]').options).some(o=>o.text==='Rippa'));
  assert.equal(await field('equipment').isVisible(),false);
  assert.deepEqual(await picker.locator('option').allTextContents(),['Не выбрана','Rippa','Другая техника (вручную)']);
  await picker.selectOption(id(10));
  await field('date').fill(date);
  await field('status').selectOption('Согласован');
  await warning.waitFor();
  assert.match(await warning.textContent(),/уже есть заказ/);
  await field('client').fill('Новый заказ из формы');
  await field('cost').fill('5000');
  await button('Сохранить заказ').click();
  await p.locator('#order-dialog').waitFor({state:'hidden'});
  const regular=rows.orders.find(x=>x.client_name==='Новый заказ из формы');
  assert.equal(regular.equipment,'Rippa');
  assert.deepEqual(rows.equipment_order_links.filter(l=>l.order_id===regular.id).map(l=>[l.equipment_id,l.work_hours,l.work_distance]),[[id(10),0,0]]);
  await panel.locator('summary').click();
  await agenda.locator('.agenda-order').filter({hasText:'Новый заказ из формы'}).getByText('Rippa',{exact:true}).waitFor();
  await panel.locator('summary').click();

  // Failed fleet read is explicit. Retrying doesn't discard the form or select a machine for you.
  missingFleet=true;
  await p.locator('#add-order').click();
  await field('client').fill('Заказ с другой машиной');
  await button('Обновить список техники').waitFor();
  missingFleet=false;
  await button('Обновить список техники').click();
  await p.waitForFunction(()=>Array.from(document.querySelector('[name="agenda_machine"]').options).some(o=>o.text==='Rippa'));
  assert.equal(await field('client').inputValue(),'Заказ с другой машиной');
  assert.equal(await picker.inputValue(),'');
  await picker.selectOption('manual');
  await field('equipment').fill('Арендованный погрузчик');
  await field('cost').fill('2000');
  await button('Сохранить заказ').click();
  await p.locator('#order-dialog').waitFor({state:'hidden'});
  const manual=rows.orders.find(x=>x.client_name==='Заказ с другой машиной');
  assert.equal(manual.equipment,'Арендованный погрузчик');
  assert.equal(rows.equipment_order_links.filter(l=>l.order_id===manual.id).length,0);
  await p.locator('#logout').click();await p.locator('#auth-panel').waitFor();
  assert.equal(await agenda.textContent(),'');
  await login('b@example.test');await panel.locator('summary').click();
  await agenda.getByText('Чужой заказ',{exact:true}).waitFor();
  assert.equal(await agenda.getByText('Сосед',{exact:true}).count(),0);
  await p.locator('#logout').click();await p.locator('#auth-panel').waitFor();
  legacy=true;await p.reload();await login('a@example.test');
  assert.equal(await panel.isVisible(),false);
  await p.locator('#add-order').click();
  assert.equal(await p.locator('#agenda-fields').isVisible(),false);
  await field('client').fill('Обычный заказ в старой схеме');
  await field('cost').fill('1000');await button('Сохранить заказ').click();
  await p.locator('#order-dialog').waitFor({state:'hidden'});
  assert.equal(Object.hasOwn(rows.orders.at(-1),'planned_start'),false);
  assert.equal(requests.filter(([method,p])=>method==='POST'&&p==='/rest/v1/rpc/crm_create_order_for_machine').length,3);
  assert.deepEqual(errors,[]);
  console.log('PASS fleet picker and agenda in browser: normal creation, manual fallback, fetch retry, active owner fleet only, week, neighbor prefill, no copied private fields or hours, warning, save/retry, editing, load-error protection, mobile/desktop, account switch and legacy backend.');
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
