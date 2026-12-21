const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const http = require('node:http');
const test = require('node:test');
const vm = require('node:vm');
const {profile, apiOrigin, scope, startTestServer} = require('./fixtures/test-server.cjs');

const production = JSON.parse(readFileSync(require.resolve('../index.html'), 'utf8')
  .match(/id="crm-launch-profile">([^<]+)</)[1]);
const working = vm.createContext({window: {}});
vm.runInContext(readFileSync(require.resolve('../config.js'), 'utf8'), working);

function request(port, path, host = `localhost:${port}`, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({hostname: '127.0.0.1', port, path, method, headers: {host}}, res => {
      res.setEncoding('utf8');
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body}));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

test('тестовый сервер выдаёт только тестовый комплект и ограничивает сетевые соединения', async t => {
  const {port, origin} = await startTestServer(t);
  const page = await request(port, scope);
  const config = await request(port, scope + 'config.js');
  const manifest = await request(port, scope + 'manifest.webmanifest');
  const worker = await request(port, scope + 'service-worker.js');
  const settings = JSON.parse(page.body.match(/id="crm-launch-profile">([^<]+)</)[1]);
  assert.deepEqual(settings, {
    mode: 'test', origin, path: scope, apiOrigin,
    keyFingerprint: createHash('sha256').update(profile.publishableKey).digest('hex'),
  });
  assert.match(page.body, /<title>МехДело — тест<\/title>/);
  assert.match(page.body, /data-crm-environment="test"/);
  assert.equal((page.body.match(/ТЕСТОВАЯ СРЕДА/g) || []).length, 5);
  const mainScript = page.body.match(/<script>([\s\S]*?)<\/script>/)[1];
  const hash = createHash('sha256').update(mainScript).digest('base64');
  const csp = page.headers['content-security-policy'];
  assert.equal(csp.match(/connect-src ([^;]+)/)[1], apiOrigin);
  assert.ok(csp.includes(`script-src 'self' 'sha256-${hash}'`));
  assert.ok(csp.includes("form-action 'none'"));
  const context = vm.createContext({window: {}});
  vm.runInContext(config.body, context);
  assert.equal(context.window.CRM_CONFIG.environment, 'test');
  assert.equal(context.window.CRM_CONFIG.supabaseUrl, apiOrigin);
  assert.equal(context.window.CRM_CONFIG.supabasePublishableKey, profile.publishableKey);

  const install = JSON.parse(manifest.body);
  assert.equal(install.id, scope + 'app');
  assert.equal(install.start_url, scope);
  assert.equal(install.scope, scope);
  assert.equal(install.name, 'МехДело — тест');
  assert.equal(install.theme_color,'#152530');
  assert.match(page.body,/class="brand home-brand".*mehdelo\/logo\.png/);
  assert.match(page.body,/href="\.\/mehdelo\.css"/);
  assert.doesNotMatch(page.body,/demo-open|demo\.js|demo\.css/);
  assert.equal(page.headers['referrer-policy'],'no-referrer');
  assert.equal(page.headers['x-content-type-options'],'nosniff');
  for(const icon of install.icons){
    assert.ok(icon.src.startsWith('./assets/brand/mehdelo/'));
    assert.equal((await request(port,scope+icon.src.slice(2))).status,200);
  }
  assert.equal(worker.headers['service-worker-allowed'], scope);
  assert.equal(worker.headers['content-security-policy'], "default-src 'none'; connect-src 'self'");
  assert.match(worker.body, /ТЕСТОВАЯ СРЕДА/);
  assert.match(worker.body, /redirect: 'error'/);
  assert.doesNotMatch(worker.body, /caches\./);
  for (const result of [page, config, manifest, worker]) {
    assert.equal(result.status, 200);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.equal(result.body.includes(production.apiOrigin), false);
    assert.equal(result.body.includes(working.window.CRM_CONFIG.supabasePublishableKey), false);
  }
  assert.equal((await request(port, scope + 'assets/brand/mehdelo/app-192.png')).status, 200);
  assert.equal((await request(port, scope + 'assets/brand/mehdelo/touch-180.png')).status, 200);
  assert.equal((await request(port, scope, 'another.test')).status, 421);
  assert.equal((await request(port, scope, undefined, 'POST')).status, 405);
  for (const path of ['/config.js', '/MyBusinessCRM/', scope + '.test-environment.local.json',
    scope + '.git/config', scope + '%2e%2e/config.js', scope + '../config.js',
    scope + 'assets/brand/mehdelo/original.png', scope + 'demo.js', scope + 'site.key', scope + 'docs/SUPABASE.md', scope + 'tests/fixtures/orders-reference.sql']) {
    assert.equal((await request(port, path)).status, 404, path);
  }
});

test('без корректного отдельного профиля сервер отвечает 503 и запрещает все соединения', async t => {
  for (const content of [
    null,
    '{invalid json',
    {...profile, projectRef: new URL(production.apiOrigin).hostname.split('.')[0]},
    {...profile, publishableKey: working.window.CRM_CONFIG.supabasePublishableKey},
    {...profile, projectRef: 'anotherprojectname'},
    {...profile, projectRef: 'stagefixture.supabase.co'},
    {...profile, publishableKey: 'sb_secret_REJECT_FIXTURE'},
    {...profile, databasePassword: 'INVALID_FIXTURE'},
  ]) {
    const {port} = await startTestServer(t, content);
    const page = await request(port, scope);
    assert.equal(page.status, 503);
    assert.match(page.body, /ТЕСТОВАЯ СРЕДА/);
    assert.match(page.headers['content-security-policy'], /connect-src 'none'/);
    assert.doesNotMatch(page.body, /sb_publishable|sb_secret|INVALID_FIXTURE|<script/);
    assert.equal((await request(port, scope + 'config.js')).status, 404);
    assert.equal((await request(port, scope + 'service-worker.js')).status, 404);
  }
});

test('service worker обрабатывает только вход в тестовую PWA и выдаёт обозначенный офлайн-экран', async t => {
  const {port, origin, page} = await startTestServer(t);
  const worker = await request(port, scope + 'service-worker.js');
  const manifest = JSON.parse(readFileSync(require.resolve('../manifest.webmanifest'), 'utf8'));
  assert.deepEqual([manifest.id, manifest.start_url, manifest.scope, manifest.name],
    ['./', './', './', 'МехДело']);

  const handlers = new Map();
  const requests = [];
  vm.runInNewContext(worker.body, {
    URL,
    Response,
    self: {
      registration: {scope: page},
      addEventListener: (type, handler) => handlers.set(type, handler),
    },
    fetch: async (req, options) => {
      requests.push([req.url, options.cache, options.redirect]);
      throw new TypeError('Fixture offline');
    },
  });
  let intercepted;
  for (const [url, mode] of [[apiOrigin + '/rest/v1/orders', 'cors'], [origin + '/MyBusinessCRM/', 'navigate']]) {
    handlers.get('fetch')({request: {url, method: 'GET', mode}, respondWith: result => { intercepted = result; }});
  }
  assert.equal(intercepted, undefined);
  assert.deepEqual(requests, []);
  handlers.get('fetch')({
    request: {url: page + 'index.html?offline=true', method: 'GET', mode: 'navigate'},
    respondWith: result => { intercepted = result; },
  });
  const offline = await intercepted;
  assert.equal(offline.status, 503);
  assert.match(await offline.text(), /ТЕСТОВАЯ СРЕДА/);
  assert.equal(offline.headers.get('cache-control'), 'no-store');
  assert.deepEqual(requests, [[page + 'index.html?offline=true', 'no-store', 'error']]);
});

test('штатный сервер не принимает даже корректно оформленный профиль другого проекта',async t=>{
  const {createTestServer,privateAddress}=await import('../scripts/serve-test.mjs');
  for(const v of ['0.0.0.0','127.0.0.1','172.32.0.0','::','192.168.1.2.invalid','192.168.1.999'])assert.equal(privateAddress(v),false);
  for(const v of ['10.0.0.5','172.16.0.2','192.168.0.4'])assert.equal(privateAddress(v),true);
  const fs=require('node:fs/promises');
  const dir=await fs.mkdtemp(require('node:path').join(require('node:os').tmpdir(),'crm-profile-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=dir+'/profile.json';
  await fs.writeFile(file,JSON.stringify(profile),{mode:0o600});
  const server=await createTestServer(file);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  assert.equal((await request(server.address().port,scope)).status,503);
  await assert.rejects(createTestServer(file,{tls:{address:'192.168.1.8'}}),/конфигурация/);
});

test('профиль создаётся только для подтверждённого проекта после проверки Auth, без перезаписи',async t=>{
  const {configure,origin,validProfile,project}=require('../scripts/test-profile.cjs');
  const fs=require('node:fs/promises');
  const dir=await fs.mkdtemp(require('node:path').join(require('node:os').tmpdir(),'crm-profile-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=dir+'/profile.json';
  assert.equal(project,'ojwczpkaubyiiafrfzwb');
  assert.equal(validProfile({projectRef:project,publishableKey:working.window.CRM_CONFIG.supabasePublishableKey}),false);
  let calls=0;
  const send=async(url,options)=>{
    calls++;
    assert.equal(url,origin+'/auth/v1/settings');
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    return Response.json({external:{email:true,anonymous:false},disable_signup:true});
  };
  await assert.rejects(configure('invalid',send,file),/profile/);
  await assert.rejects(configure(profile.publishableKey,async()=>new Response(null,{status:401}),file),/settings/);
  await assert.rejects(configure(profile.publishableKey,async()=>Response.json({external:{email:false}}),file),/email/);
  assert.equal(calls,0);
  assert.deepEqual(await configure(profile.publishableKey,send,file),{signupDisabled:true,anonymousDisabled:true});
  assert.equal((await fs.stat(file)).mode&0o777,0o600);
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),{projectRef:project,publishableKey:profile.publishableKey});
  await assert.rejects(configure(profile.publishableKey,send,file),/profile/);
  assert.equal(calls,1);
});
