// Real CRM UI against a private in-memory demo. Never mutate the owner's running demo.
process.env.TZ='Asia/Yakutsk'; // Keep fixture dates in the same week as the browser.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const fs=require('node:fs');
const path=require('node:path');
const {start}=require('../scripts/demo/server.cjs');
const output=path.join(__dirname,'..','test-results','demo-screens');
const capture=process.argv.includes('--screenshots');
const localLaunch={headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,
  ...(process.platform==='darwin'?{chromiumSandbox:true}:{}),
  args:['--disable-background-networking','--no-proxy-server']};
let stage='start';
(async()=>{
  let browser,server;
  try{
    browser=await chromium.launch(localLaunch);
    const errors=[];
    if(capture)fs.mkdirSync(output,{recursive:true});
    for(const [layout,width,height] of [['desktop',1440,1000],['mobile',390,844]]){
      server=await start({port:0,memory:true});
      const {url}=server,origin=new URL(url).origin;
      const ctx=await browser.newContext({viewport:{width,height},locale:'ru-RU',timezoneId:'Asia/Yakutsk',
        isMobile:layout==='mobile',hasTouch:layout==='mobile'});
      ctx.on('request',req=>{if(new URL(req.url()).origin!==origin)errors.push('external request');});
      const p=await ctx.newPage();
      p.setDefaultTimeout(9000);
      p.on('pageerror',err=>errors.push(err.message));
      p.on('console',msg=>{if(msg.type()==='error'&&msg.text().includes('Content Security Policy'))errors.push('CSP');});
      const el=sel=>p.locator(sel);
      const color=(selector,property='color')=>el(selector).first().evaluate((node,key)=>getComputedStyle(node)[key],property);
      const graphite='rgb(21, 37, 48)',amber='rgb(255, 176, 32)',grey='rgb(244, 246, 248)';
      const checkMenu=async key=>{
        assert.equal(await el('nav [aria-current="page"]').count(),1);
        assert.ok(await el('aside .brand img').evaluate(img=>img.naturalWidth===576&&
          img.getBoundingClientRect().right<=document.querySelector('#demo-open').getBoundingClientRect().left));
        assert.equal(await el('nav .active[aria-current="page"]').getAttribute('data-view'),key);
        assert.equal(await color('nav .active','backgroundColor'),amber);
        assert.equal(await color('nav .active'),graphite);
        assert.ok(await el('nav button').evaluateAll(nodes=>nodes.every(b=>
          b.clientHeight>=44&&b.scrollWidth<=b.clientWidth+1&&b.getBoundingClientRect().right<=innerWidth)));
      };
      const nav=async key=>{
        stage=layout+' '+key;
        await el('nav [data-view="'+key+'"]').click();
        await el(key==='home'?'#home':'#'+key+'-view').waitFor();
        await checkMenu(key);
      };
      const card=el('#order-list [data-order-id]').filter({hasText:'Траншея для водопровода'});
      const snap=async(name,scroll=null)=>{
        stage=layout+' '+name;
        await p.waitForLoadState('networkidle');
        if(scroll)await scroll.evaluate(e=>{e.scrollIntoView({behavior:'instant',block:'start'});window.scrollBy(0,-16);});
        else if(!await el('dialog[open]').count())await p.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
        const dims=await p.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]);
        assert.ok(dims[1]<=dims[0]+1,name+' overflow '+dims);
        const clipped=await p.evaluate(()=>Array.from(document.querySelectorAll('dialog[open]'))
          .filter(d=>d.scrollWidth>d.clientWidth+1).map(d=>d.id));
        assert.deepEqual(clipped,[],name+' dialog overflow');
        const cropped=await p.evaluate(()=>Array.from(document.querySelectorAll('dialog[open] select[name$="_accounting_mode"]'))
          .filter(select=>{
            const ctx=document.createElement('canvas').getContext('2d');
            ctx.font=getComputedStyle(select).font;
            return [...select.options].some(o=>ctx.measureText(o.text).width>select.clientWidth-44);
          }).map(s=>s.name));
        assert.deepEqual(cropped,[],name+' accounting labels');
        if(layout==='mobile')assert.deepEqual(await p.evaluate(()=>Array.from(document.querySelectorAll('.order-field :is(input,select,textarea)'))
          .filter(x=>x.offsetWidth&&parseFloat(getComputedStyle(x).fontSize)<16).map(x=>x.name||x.id)),[],name+' small fields');
        assert.equal(await el('#environment-error:visible,#storage-error:visible').count(),0);
        if(capture)await p.screenshot({path:path.join(output,layout+'-'+name+'.png'),animations:'disabled'});
      };
      stage=layout+' home startup';
      await p.goto(layout==='mobile'?url+'#constructor':url);
      await el('#home-cash .work-number').waitFor();
      assert.equal((await el('#home-cash .work-number').innerText()).replace(/\s/g,''),'27100₽');
      assert.ok(await el('#home-visits li').count()>=2);
      await el('#home-service li').first().waitFor();
      assert.deepEqual(await el('nav button').allTextContents(),['Главная','Заказы','Техника','Финансы']);
      await checkMenu('home');
      assert.equal(await color('aside','backgroundColor'),graphite);
      assert.equal(await color('body','backgroundColor'),grey);
      assert.equal(await color('.work-card','backgroundColor'),'rgb(255, 255, 255)');
      assert.equal(await color('.work-alert'),'rgb(155, 39, 52)');
      if(layout==='desktop')assert.ok(await el('aside').evaluate(n=>n.offsetWidth<=200));
      await snap('home');
      await p.waitForFunction(()=>navigator.serviceWorker.controller);
      assert.equal(await p.evaluate(async()=> (await navigator.serviceWorker.ready).scope),url);
      const manifest=await p.evaluate(async()=> (await fetch(document.querySelector('link[rel=manifest]').href)).json());
      assert.equal(new URL(manifest.start_url,url).href,url);
      assert.equal(manifest.display,'standalone');
      assert.equal(manifest.theme_color,'#152530');
      assert.equal(manifest.background_color,'#F4F6F8');
      assert.equal(await el('meta[name=theme-color]').getAttribute('content'),manifest.theme_color);
      assert.deepEqual(await p.evaluate(()=>caches.keys()),[]);
      await el('#demo-open').click();await snap('settings');await el('#demo-close').click();
      await nav('orders');
      await card.waitFor();
      assert.equal(await el('#order-list [data-order-id]').count(),10);
      assert.equal(await color('#add-order','backgroundColor'),amber);
      assert.equal(await color('#add-order'),graphite);
      assert.equal(await color('.status-pill[data-status="Выполнен"]'),'rgb(23, 94, 61)');
      assert.equal(await color('.status-pill[data-status="В работе"]'),'rgb(120, 69, 6)');
      await snap('orders');
      await snap('order-card',card);
      await el('#agenda-panel summary').click();
      await el('#agenda-days').getByText(/Земляные работы у гаража/).first().waitFor();
      await snap('calendar',el('#agenda-panel'));
      await el('#agenda-panel summary').click();
      await card.getByRole('button',{name:'Оплаты',exact:true}).click();
      await el('#payment-submit').waitFor();
      await snap('payments');
      if(layout==='mobile')assert.ok(await el('#payment-history .finance-scroll').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
      await el('#payment-close').click();
      await card.getByRole('button',{name:'Техника и подрядчики',exact:true}).click();
      await el('#owned-usage-list .eq-journal').first().waitFor();
      assert.match(await el('#owned-usage-list').innerText(),/6,5 ч/);
      await snap('participation');
      await el('#participation-close').click();
      await el('#add-order').click();
      await p.waitForFunction(()=>document.querySelector('#order-fleet-select').options.length>2);
      await snap('new-order');
      await el('#cancel-order').click();
      await nav('equipment');
      const machine=el('.eq-machine').filter({hasText:'Kubota'});
      await machine.click();
      await el('#eq-detail').getByText('Плановое ТО',{exact:true}).waitFor();
      assert.equal(await el('.eq-machine').count(),3);
      assert.match(await machine.innerText(),/1\s?252,5 мч/);
      await snap('equipment');
      await snap('fleet',el('#eq-machines'));
      await el('#eq-detail').getByText(/порог превышен на 2,5 мч/).waitFor();
      if(layout==='mobile')assert.ok(await el('.meter-panel .eq-actions button').first().evaluate(e=>e.clientHeight<86));
      await snap('service',el('#eq-detail').getByText('Плановое ТО',{exact:true}));
      await snap('expenses',el('#eq-detail').getByText('Журнал расходов',{exact:true}));
      await el('#eq-detail').getByRole('button',{name:'Добавить запись',exact:true}).click();
      await el('#ex-dialog').waitFor();await snap('new-expense');await el('#ex-close').click();
      await el('#eq-detail').getByRole('button',{name:'Редактировать технику'}).click();
      await snap('edit-machine');await el('#eq-cancel').click();
      await nav('finance');
      await el('#finance-content').waitFor();
      await el('#cash-due-orders button').first().waitFor();
      assert.equal((await el('#cash-due').innerText()).replace(/\s/g,''),'27100₽');
      const checkReport=async due=>{
        await el('[data-finance-period="all"]').click();
        const expected={revenue:'104800₽',costs:'40200₽',profit:'64600₽'};
        for(const [key,value] of Object.entries(expected)){
          assert.equal((await el('#finance-'+key).innerText()).replace(/\s/g,''),value,key);
        }
        assert.equal((await el('#cash-due').innerText()).replace(/\s/g,''),due);
      };
      await checkReport('27100₽');
      assert.equal(await color('[data-finance-period="all"]','backgroundColor'),amber);
      await snap('finance');
      await snap('debt',el('#cash-due-list'));
      await nav('home');
      await el('#home-cash .work-number').waitFor();
      for(const size of layout==='mobile'?[320,600]:[768,1024]){
        await p.setViewportSize({width:size,height});
        for(const view of ['home','orders','equipment','finance']){
          await nav(view);
          await p.waitForLoadState('networkidle');
          assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,view+' at '+size);
        }
      }
      await p.setViewportSize({width,height});
      await nav('orders');
      await el('#logout').click();await el('#auth-panel').waitFor();
      for(const selector of ['#owned-usage-list','#contractor-list','#participation-summary',
        '#agenda-warning','#payment-history','#eq-detail','#cash-entries','#finance-orders']){
        assert.equal(await el(selector).textContent(),'',selector+' after sign-out');
      }
      assert.equal(await el('#order-fleet-select option:not([value=""]),[name=owned_machine] option,[name=ex_order_id] option').count(),0);
      await el('#demo-open').click();await el('[data-owner="B"]').click();
      await el('#demo-open').filter({hasText:'Лесной'}).waitFor();
      await nav('orders');
      await el('#order-list').getByText(/Перевозка бытовки/).first().waitFor();
      assert.equal(await el('#order-list [data-order-id]').count(),1);
      await el('#logout').click();await el('#auth-panel').waitFor();
      await el('#login-email').selectOption('A');await el('#login-form button').click();
      await card.waitFor();
      if(layout==='desktop'){
        stage='record a partial payment';
        await card.getByRole('button',{name:'Оплаты',exact:true}).click();
        await el('#payment-form [name=amount]').fill('1000');
        await el('#payment-submit').click();
        await el('#payment-message').filter({hasText:'Операция записана.'}).waitFor();
        await el('#payment-close').click();
        await nav('finance');
        await el('#cash-due-orders button').first().waitFor();
        await checkReport('26100₽');
        await nav('orders');
        stage='CRUD';
        await el('#add-order').click();
        await el('#order-form [name=client]').fill('Проверка формы');
        await el('#order-form [name=cost]').fill('5000');
        await el('#order-form [type=submit]').click();
        const sample=el('#order-list [data-order-id]').filter({hasText:'Проверка формы'});
        await sample.waitFor();
        await sample.getByRole('button',{name:'Редактировать',exact:true}).click();
        await el('#order-form [name=comment]').fill('Вторая версия');
        await el('#order-form [type=submit]').click();
        await el('#order-dialog').waitFor({state:'hidden'});
        await p.reload();
        await sample.getByText('Вторая версия').waitFor();
        p.once('dialog',d=>d.accept());
        await sample.getByRole('button',{name:'Удалить',exact:true}).click();
        await sample.waitFor({state:'detached'});
        await p.goto(url);
        await el('#home-cash .work-number').waitFor();
        stage='offline';
        await ctx.setOffline(true);
        await p.reload();
        await el('h1').filter({hasText:'Нет подключения'}).waitFor();
        assert.equal(await color('body','backgroundColor'),grey);
        assert.equal(await color('a','backgroundColor'),amber);
        assert.equal(await color('a'),graphite);
        await ctx.setOffline(false);
        await p.reload();
        await el('#home-cash .work-number').waitFor();
      }
      assert.deepEqual(errors,[]);
      console.log('PASS '+layout+' demo, home, agenda, orders, payments, fleet, service, finance, owner switch, PWA');
      await ctx.close();
      await server.close();server=null;
    }
  }finally{if(browser)await browser.close();if(server)await server.close();}
})().catch(err=>{console.error('Stopped at',stage,err.message.slice(0,480),err.stack?.split('\n').slice(-2));process.exitCode=1;});
