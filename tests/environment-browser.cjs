const assert = require('node:assert/strict');
const test = require('node:test');
const {launchMockBrowser, mockAccessToken, mockRefreshToken, mockPassword} = require('./fixtures/browser-environment.cjs');
const {apiOrigin, scope, startTestServer} = require('./fixtures/test-server.cjs');

const user = {
  id: '11111111-1111-4111-a111-111111111111',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'stage-owner@example.test',
  app_metadata: {provider: 'email'},
  user_metadata: {},
};
const session = {user, access_token: mockAccessToken(user.id), refresh_token: mockRefreshToken(user.id), token_type: 'bearer', expires_in: 3600};
const foreignOrigin = 'https://work-fixture.invalid';
const legacyAuthKey = 'MyBusinessCRM.auth.stagefixture.supabase.co';
const testAuthKey = 'MyBusinessCRM.test.auth.stagefixture.supabase.co';

test('в тестовой CRM сессия и запросы остаются в заданном тестовом проекте', async t => {
  const stage = await startTestServer(t);
  const browser = await launchMockBrowser();
  t.after(() => browser.close());
  const context = await browser.newContext({serviceWorkers: 'block'});
  const calls = [];
  const forbidden = [];
  let substituteConfig = false;
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === stage.origin) {
      if (substituteConfig && url.pathname === scope + 'config.js') {
        return route.fulfill({contentType: 'text/javascript', body:
          "window.CRM_CONFIG={environment:'test',supabaseUrl:'https://workfixture.supabase.co',supabasePublishableKey:'sb_publishable_WORK_FIXTURE'}"});
      }
      return route.continue();
    }
    if (url.origin !== apiOrigin) {
      forbidden.push(url.href);
      return route.abort('blockedbyclient');
    }
    calls.push(url.href);
    const headers = {
      'access-control-allow-origin': stage.origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({status: 204, headers});
    if (url.pathname === '/redirect') {
      return route.fulfill({status: 307, headers: {...headers, location: foreignOrigin + '/never'}});
    }
    const json = url.pathname === '/auth/v1/token' ? session : url.pathname === '/auth/v1/user' ? user : [];
    return route.fulfill({headers, json});
  });
  const page = await context.newPage();
  await page.goto(stage.page + '#orders');
  await page.locator('#auth-panel').waitFor();
  assert.equal(await page.title(),'Заказы — МехДело — тест');
  assert.equal(await page.locator('nav button').count(),4);
  assert.equal(await page.locator('nav [aria-current=page]').getAttribute('data-view'),'orders');
  assert.equal(await page.locator('.brand img').evaluate(i=>i.naturalWidth),576);
  assert.equal(await page.locator('nav .active').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(255, 176, 32)');
  assert.equal(await page.locator('#demo-open').count(),0);
  assert.ok(await page.evaluate(()=>document.querySelector('.brand img').getBoundingClientRect().top>=
    document.querySelector('body > .test-environment-label').getBoundingClientRect().bottom));
  await page.evaluate(({authKey, value}) => {
    localStorage.setItem(authKey, JSON.stringify(value));
    localStorage.setItem('MyBusinessCRM.orders.v1', 'legacy-orders-fixture');
  }, {authKey: legacyAuthKey, value: session});
  await page.reload();
  await page.locator('#auth-panel').waitFor();
  assert.equal(calls.length, 0);

  await page.locator('#login-email').fill(user.email);
  await page.locator('#login-password').fill(mockPassword);
  await page.getByRole('button', {name: 'Войти', exact: true}).click();
  await page.locator('#account-panel').waitFor();
  await page.waitForFunction(() => document.getElementById('sync-state').textContent.startsWith('Обновлено'));
  assert.ok(calls.some(url => url.includes('/auth/v1/token')));
  assert.ok(calls.some(url => url.includes('/rest/v1/orders')));
  assert.equal(await page.locator('#migration-panel').isVisible(), false);
  assert.equal(await page.locator('body > .test-environment-label').isVisible(), true);
  await page.locator('#add-order').click();
  assert.equal(await page.locator('#order-dialog .test-environment-label').isVisible(), true);
  await page.keyboard.press('Escape');
  await page.reload();
  await page.locator('#account-panel').waitFor();
  assert.equal(await page.evaluate(key => !!localStorage.getItem(key), testAuthKey), true);

  const blocked = await page.evaluate(async ({allowed, forbidden}) => {
    window.fixtureCspViolations = [];
    document.addEventListener('securitypolicyviolation', event => window.fixtureCspViolations.push(event.effectiveDirective));
    const guardedFetch = CRMEnvironment.testFetch(allowed, fetch.bind(window));
    const outcomes = await Promise.allSettled([fetch(forbidden), guardedFetch(allowed + '/redirect')]);
    return outcomes.map(result => result.status);
  }, {allowed: apiOrigin, forbidden: foreignOrigin + '/direct'});
  assert.deepEqual(blocked, ['rejected', 'rejected']);
  await page.waitForFunction(() => window.fixtureCspViolations.includes('connect-src'));
  assert.ok(calls.includes(apiOrigin + '/redirect'));
  assert.deepEqual(forbidden, []);

  await page.locator('#logout').click();
  await page.locator('#auth-panel').waitFor();
  assert.equal(await page.evaluate(key => localStorage.getItem(key), testAuthKey), null);
  assert.notEqual(await page.evaluate(key => localStorage.getItem(key), legacyAuthKey), null);
  assert.equal(await page.evaluate(() => localStorage.getItem('MyBusinessCRM.orders.v1')), 'legacy-orders-fixture');
  const requestsBefore = calls.length;
  substituteConfig = true;
  await page.reload();
  await page.locator('#environment-error').waitFor();
  assert.equal(await page.locator('#add-order').isDisabled(), true);
  assert.equal(await page.locator('#auth-panel').isVisible(), false);
  assert.equal(calls.length, requestsBefore);
  assert.deepEqual(forbidden, []);
});

test('обновление service worker сохраняет открытый черновик, не кеширует данные и показывает маркировку офлайн', async t => {
  const stage = await startTestServer(t);
  const browser = await launchMockBrowser();
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:360,height:740}});
  await context.route('https://**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==apiOrigin)return route.abort();
    const headers={'access-control-allow-origin':stage.origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET, POST, OPTIONS'};
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
    const json=url.pathname==='/auth/v1/token'?session:url.pathname==='/auth/v1/user'?user:[];
    return route.fulfill({headers,json});
  });
  const page = await context.newPage();
  await page.goto(stage.page+'#orders');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
    document.querySelector('header').getBoundingClientRect().top>=document.querySelector('body > .test-environment-label').getBoundingClientRect().bottom));
  await page.locator('nav [data-view=home]').click();
  await page.locator('#home').waitFor();
  assert.equal(await page.locator('nav [aria-current=page]').getAttribute('data-view'),'home');
  await page.locator('nav [data-view=orders]').click();
  await page.locator('#login-email').fill(user.email);
  await page.locator('#login-password').fill(mockPassword);
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const registrations = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(reg => reg.scope));
  assert.deepEqual(registrations, [stage.page]);
  await page.locator('#add-order').click();
  const client=page.locator('#order-form [name=client]');
  await client.fill('Незавершённый заказ');
  await page.locator('#order-form [name=cost]').fill('123.45');
  stage.publishWorkerUpdate();
  await page.evaluate(async ()=>{
    const registration=await navigator.serviceWorker.ready;
    const changed=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('controllerchange timeout')),15000);
      navigator.serviceWorker.addEventListener('controllerchange',()=>{clearTimeout(timer);resolve()},{once:true});
    });
    await registration.update();
    await changed;
  });
  assert.equal(await client.isVisible(),true);
  assert.equal(await client.inputValue(),'Незавершённый заказ');
  assert.equal(await page.locator('#order-form [name=cost]').inputValue(),'123.45');
  assert.equal(await page.locator('#order-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  await context.setOffline(true);
  await page.reload({waitUntil: 'domcontentloaded'});
  assert.equal(await page.locator('h1').textContent(), 'Нет подключения');
  assert.equal(await page.getByText('ТЕСТОВАЯ СРЕДА', {exact: true}).isVisible(), true);
  await context.setOffline(false);
  await page.reload();
  await page.locator('body > .test-environment-label').waitFor();
  assert.deepEqual(await page.evaluate(() => caches.keys()), []);
});
