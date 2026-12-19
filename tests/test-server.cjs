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
  assert.match(page.body, /<title>Моя спецтехника — тест<\/title>/);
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
  assert.equal(install.name, 'Моя спецтехника — тест');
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
  assert.equal((await request(port, scope + 'assets/pwa/icon-192.png')).status, 200);
  assert.equal((await request(port, scope + 'assets/pwa/icon-180.png')).status, 200);
  assert.equal((await request(port, scope, 'another.test')).status, 421);
  assert.equal((await request(port, scope, undefined, 'POST')).status, 405);
  for (const path of ['/config.js', '/MyBusinessCRM/', scope + '.test-environment.local.json',
    scope + '.git/config', scope + '%2e%2e/config.js', scope + '../config.js',
    scope + 'docs/SUPABASE.md', scope + 'tests/fixtures/orders-reference.sql']) {
    assert.equal((await request(port, path)).status, 404, path);
  }
});

test('без корректного отдельного профиля сервер отвечает 503 и запрещает все соединения', async t => {
  for (const content of [
    null,
    '{invalid json',
    {...profile, projectRef: new URL(production.apiOrigin).hostname.split('.')[0]},
    {...profile, publishableKey: working.window.CRM_CONFIG.supabasePublishableKey},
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
    ['./', './', './', 'Моя спецтехника']);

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
