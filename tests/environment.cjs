const assert = require('node:assert/strict');
const {createHash, randomUUID, webcrypto} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs');
const {createServer} = require('node:http');
const vm = require('node:vm');
const test = require('node:test');

const root = new URL('../', require('node:url').pathToFileURL(__filename));
const read = file => fs.readFileSync(new URL(file, root), 'utf8');
const production = JSON.parse(read('index.html').match(/id="crm-launch-profile">([^<]+)</)[1]);
const working = vm.createContext({window: {}});
vm.runInContext(read('config.js'), working);
const workConfig = working.window.CRM_CONFIG;
const publishableKey = 'sb_publishable_STAGE_FIXTURE';
const stage = {
  mode: 'test',
  origin: 'http://localhost:4173',
  path: '/MyBusinessCRM-test/',
  apiOrigin: 'https://stagefixture.supabase.co',
  keyFingerprint: createHash('sha256').update(publishableKey).digest('hex'),
};
const config = {environment: 'test', supabaseUrl: stage.apiOrigin, supabasePublishableKey: publishableKey};

function runtime(launch, page, fetch = () => assert.fail('Unexpected fetch')) {
  const clients = [];
  const context = vm.createContext({
    document: {
      documentElement: {dataset: {crmEnvironment: launch?.mode}},
      getElementById: () => launch ? {textContent: JSON.stringify(launch)} : null,
    },
    location: new URL(page),
    URL,
    Request,
    TextEncoder,
    crypto: webcrypto,
    fetch,
    supabase: {createClient: (...args) => { clients.push(args); return {}; }},
  });
  vm.runInContext(read('environment.js'), context);
  vm.runInContext(read('cloud.js'), context);
  return {context, clients};
}

test('рабочая ссылка и прежние ключи сохраняются, явный локальный режим по-прежнему доступен', async () => {
  const {context, clients} = runtime(production, production.origin + production.path);
  const settings = await context.CRMCloud.create(workConfig);
  const host = new URL(workConfig.supabaseUrl).hostname;
  assert.equal(clients.length, 1);
  assert.equal(clients[0][0], production.apiOrigin);
  assert.equal(clients[0][2].auth.storageKey, 'MyBusinessCRM.auth.' + host);
  assert.equal(clients[0][2].auth.persistSession, true);
  assert.equal(clients[0][2].auth.autoRefreshToken, true);
  assert.equal(clients[0][2].global, undefined);
  assert.equal(settings.ordersKey, 'MyBusinessCRM.orders.v1');
  assert.equal(settings.importLedgerPrefix, 'MyBusinessCRM.migrated.' + host + '.');
  assert.equal(settings.importAllowed, true);
  assert.equal(typeof settings.importOne, 'function');

  const copy = runtime(production, 'http://localhost:8080/');
  await assert.rejects(copy.context.CRMCloud.create(workConfig), /заблокировано/);
  const local = await copy.context.CRMCloud.create({...workConfig, supabasePublishableKey: ''});
  assert.equal(local.mode, 'local');
  assert.equal(local.ordersKey, 'MyBusinessCRM.orders.v1');
  assert.equal(copy.clients.length, 0);
});

test('пустой, подменённый и рабочий конфиги не запускают SDK в тестовой CRM', async () => {
  const address = stage.origin + stage.path;
  const {context, clients} = runtime(stage, address);
  const invalid = [
    undefined, {}, workConfig,
    {...config, supabasePublishableKey: ''},
    {...config, supabasePublishableKey: 'sb_publishable_WRONG_FIXTURE'},
    {...config, supabasePublishableKey: 'sb_secret_REJECT_FIXTURE'},
    {...config, supabasePublishableKey: 'legacy-fixture'},
    {...config, supabaseUrl: production.apiOrigin},
    {...config, supabaseUrl: 'https://otherfixture.supabase.co'},
    {...config, supabaseUrl: stage.apiOrigin + '.invalid'},
    {...config, supabaseUrl: stage.apiOrigin + '/?other=true'},
    {...config, supabaseUrl: stage.apiOrigin.replace('https:', 'http:')},
  ];
  for (const candidate of invalid) {
    await assert.rejects(context.CRMCloud.create(candidate), /заблокировано|Publishable key/);
  }
  assert.equal(clients.length, 0);
  for (const page of ['http://localhost:4174' + stage.path, stage.origin + '/MyBusinessCRM/']) {
    const wrongPage = runtime(stage, page);
    await assert.rejects(wrongPage.context.CRMCloud.create(config), /заблокировано/);
    assert.equal(wrongPage.clients.length, 0);
  }
  const missing = runtime(null, address);
  await assert.rejects(missing.context.CRMCloud.create(config), /заблокировано/);
  assert.equal(missing.clients.length, 0);
  await assert.rejects(
    runtime(production, address).context.CRMCloud.create({...workConfig, supabasePublishableKey: ''}),
    /заблокировано/,
  );
});

test('тестовый SDK использует отдельный ключ сессии и отклоняет сетевые запросы к другим origin', async () => {
  const requests = [];
  const {context, clients} = runtime(stage, stage.origin + stage.path, async (input, init) => {
    requests.push({url: String(input), redirect: init.redirect, cache: init.cache});
  });
  const settings = await context.CRMCloud.create(config);
  assert.equal(settings.mode, 'cloud');
  assert.equal(settings.ordersKey, 'MyBusinessCRM.test.orders.v1');
  assert.equal(settings.importAllowed, false);
  assert.equal(settings.importOne, undefined);
  assert.equal(settings.importLedgerPrefix, undefined);
  assert.equal(clients.length, 1);
  assert.equal(clients[0][0], stage.apiOrigin);
  assert.equal(clients[0][2].auth.storageKey, 'MyBusinessCRM.test.auth.stagefixture.supabase.co');

  const guardedFetch = clients[0][2].global.fetch;
  await guardedFetch(stage.apiOrigin + '/auth/v1/token', {redirect: 'follow'});
  await guardedFetch(new URL('/rest/v1/orders', stage.apiOrigin));
  await assert.rejects(guardedFetch(new Request(production.apiOrigin + '/rest/v1/orders')), /заблокировано/);
  assert.deepEqual(requests, [
    {url: stage.apiOrigin + '/auth/v1/token', redirect: 'error', cache: 'no-store'},
    {url: stage.apiOrigin + '/rest/v1/orders', redirect: 'error', cache: 'no-store'},
  ]);
});

test('подключённый SDK использует подставной тестовый Auth и PostgREST и не меняет цель при отказе', async t => {
  const user = {id: '11111111-1111-4111-a111-111111111111', email: 'fixture@example.test'};
  const token = [
    Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url'),
    Buffer.from(JSON.stringify({sub: user.id})).toString('base64url'),
    randomUUID(),
  ].join('.');
  const session = {user, access_token: token, refresh_token: randomUUID(), token_type: 'bearer', expires_in: 3600};
  const calls = [];
  let unavailable = false;
  const {context} = runtime(stage, stage.origin + stage.path, async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, stage.apiOrigin);
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    calls.push(url.pathname);
    if (unavailable) return Response.json({message: 'Fixture unavailable'}, {status: 401});
    return Response.json(url.pathname === '/auth/v1/token' ? session : []);
  });
  Object.assign(context, {
    self: context, URLSearchParams, Headers, Response, atob, btoa,
    setTimeout, clearTimeout, setInterval, clearInterval,
    WebSocket: function () { assert.fail('Unexpected WebSocket connection'); },
  });
  context.document.currentScript = {tagName: 'SCRIPT', src: stage.origin + stage.path + 'vendor/supabase.js'};
  vm.runInContext(read('vendor/supabase.js'), context);
  const adapter = await context.CRMCloud.create(config);
  t.after(() => adapter.client.auth.stopAutoRefresh());
  const credentials = {email: user.email, password: randomUUID()};
  const signedIn = await adapter.client.auth.signInWithPassword(credentials);
  assert.ifError(signedIn.error);
  assert.equal((await adapter.client.auth.getSession()).data.session.user.id, user.id);
  assert.equal((await adapter.all(user.id)).length, 0);
  assert.ifError((await adapter.client.auth.signOut({scope: 'local'})).error);
  unavailable = true;
  assert.ok((await adapter.client.auth.signInWithPassword(credentials)).error);
  assert.deepEqual(calls, ['/auth/v1/token', '/rest/v1/orders', '/auth/v1/logout', '/auth/v1/token']);
});

test('перенаправление с разрешённого адреса не доходит до второго HTTP-сервера', async t => {
  async function listen(handler) {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    return 'http://127.0.0.1:' + server.address().port;
  }
  let foreignHits = 0;
  const foreign = await listen((request, response) => {
    foreignHits++;
    response.writeHead(200).end();
  });
  let allowedHits = 0;
  const allowed = await listen((request, response) => {
    allowedHits++;
    response.writeHead(307, {location: foreign + '/never'}).end();
  });
  const {context} = runtime(stage, stage.origin + stage.path);
  const guardedFetch = context.CRMEnvironment.testFetch(allowed, fetch);
  await assert.rejects(guardedFetch(foreign + '/direct'), /заблокировано/);
  await assert.rejects(guardedFetch(allowed + '/redirect', {redirect: 'follow'}));
  assert.equal(allowedHits, 1);
  assert.equal(foreignHits, 0);
});

test('для телефона принимается только точный HTTPS-адрес частной сети и тестовый путь',async()=>{
  for(const [origin,ok] of [
    ['https://192.168.10.11:4173',true],['https://10.1.2.3:4173',true],['https://172.31.0.10:4173',true],
    ['https://172.32.0.10:4173',false],['http://192.168.1.2:4173',false],['https://192.168.10.1',false],
    ['https://192.168.1.2.invalid:4173',false],['https://example.test:4173',false],['https://127.0.0.1:4173',false]
  ]){
    const launch={...stage,origin};
    const {context,clients}=runtime(launch,origin+stage.path);
    if(ok){
      const settings=await context.CRMCloud.create(config);
      assert.equal((await context.CRMEnvironment.resolve(config)).test,true);
      assert.equal(settings.importAllowed,false);
      assert.equal(clients.length,1);
    }else{
      await assert.rejects(context.CRMCloud.create(config),/заблокировано/);
      assert.equal(clients.length,0);
    }
  }
  const moved=runtime({...stage,origin:'https://192.168.1.5:4173'},'https://192.168.1.6:4173'+stage.path);
  await assert.rejects(moved.context.CRMCloud.create(config),/заблокировано/);
});
