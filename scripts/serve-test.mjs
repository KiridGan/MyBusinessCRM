import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const root = new URL('../', import.meta.url);
const scope = '/MyBusinessCRM-test/';
const appName = 'Моя спецтехника — тест';
const label = 'ТЕСТОВАЯ СРЕДА';
const profileTag = /(<script type="application\/json" id="crm-launch-profile">)([^<]+)(<\/script>)/;
const unavailable = `<!doctype html><html lang="ru"><meta charset="utf-8"><title>${label}</title>
<h1>${label}</h1><p>Подключение заблокировано. Проверьте локальный профиль тестового проекта и перезапустите сервер.</p></html>`;
const assetTypes = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  png: 'image/png',
};

function hash(value, encoding) {
  return createHash('sha256').update(value).digest(encoding);
}

async function loadTarget(profileFile, productionOrigin, productionKey) {
  try {
    const profile = JSON.parse(await readFile(profileFile, 'utf8'));
    const {projectRef, publishableKey} = profile;
    if (Object.keys(profile).length !== 2 || typeof projectRef !== 'string' ||
      !/^[a-z0-9]+$/.test(projectRef) || typeof publishableKey !== 'string' ||
      !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey)) return null;
    const apiOrigin = `https://${projectRef}.supabase.co`;
    if (apiOrigin === productionOrigin || publishableKey === productionKey) return null;
    return {apiOrigin, publishableKey};
  } catch {
    return null;
  }
}

export async function createTestServer(profileFile = new URL('../.test-environment.local.json', import.meta.url)) {
  const [html, workerSource, manifestSource, productionConfig] = await Promise.all([
    readFile(new URL('index.html', root), 'utf8'),
    readFile(new URL('service-worker.js', root), 'utf8'),
    readFile(new URL('manifest.webmanifest', root), 'utf8'),
    readFile(new URL('config.js', root), 'utf8'),
  ]);
  const entry = html.replace(/\r\n?/g, '\n');
  const production = JSON.parse(entry.match(profileTag)[2]);
  const productionKey = productionConfig.match(/^\s*supabasePublishableKey:\s*['"](sb_publishable_[A-Za-z0-9_-]+)['"]/m)?.[1];
  const target = await loadTarget(profileFile, production.apiOrigin, productionKey);
  const stageHtml = entry.replace('data-crm-environment="production"', 'data-crm-environment="test"')
    .replace('<title>Моя спецтехника</title>', `<title>${appName}</title><meta name="apple-mobile-web-app-title" content="${appName}">`)
    .replace(/<dialog\b[^>]*>/g, tag => `${tag}<p class="test-environment-label">${label}</p>`);
  const manifest = JSON.parse(manifestSource);
  const testManifest = JSON.stringify({...manifest, id: scope + 'app', start_url: scope, scope, name: appName, short_name: 'Спецтехника тест'});
  const worker = workerSource
    .replace('Нет подключения | Моя спецтехника', `Нет подключения | ${appName}`)
    .replace('<h1>Нет подключения</h1>', `<p>${label}</p><h1>Нет подключения</h1>`)
    .replace("{cache: 'no-store'}", "{cache: 'no-store', redirect: 'error'}")
    .replace("'Cache-Control': 'no-store',", "'Cache-Control': 'no-store', 'Content-Security-Policy': \"default-src 'none'; style-src 'unsafe-inline'; form-action 'none'\",");
  const assets = new Map([
    ['manifest.webmanifest', {type: 'application/manifest+json', body: testManifest}],
    ['service-worker.js', {type: assetTypes.js, body: worker}],
  ]);
  // Only runtime assets referenced by the page or manifest are eligible to be served.
  const paths = [...stageHtml.matchAll(/\b(?:src|href)="\.\/((?:[\w-]+\/)*[\w-]+\.(?:js|css|png))"/g)].map(match => match[1]);
  for (const {src} of manifest.icons) paths.push(src.replace(/^\.\//, ''));
  await Promise.all([...new Set(paths)].filter(path => path !== 'config.js').map(async path => {
    if (!/^(?:[\w-]+\/)*[\w-]+\.(?:js|css|png)$/.test(path)) throw Error('Недопустимый путь к ресурсу тестовой CRM.');
    assets.set(path, {body: await readFile(new URL(path, root)), type: assetTypes[path.split('.').at(-1)]});
  }));
  const inlineScripts = [...stageHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(([, source]) => ` 'sha256-${hash(source, 'base64')}'`).join('');
  const policy = `default-src 'self'; connect-src ${target?.apiOrigin ?? "'none'"}; script-src 'self'${inlineScripts}; style-src 'self' 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`;

  const server = createServer((request, response) => {
    const host = `localhost:${server.address().port}`;
    const path = request.url.split('?')[0];
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', policy);
    if (request.headers.host !== host) return response.writeHead(421).end();
    if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(405, {Allow: 'GET, HEAD'}).end();
    if (!path.startsWith(scope)) return response.writeHead(404).end();
    const name = path.slice(scope.length);
    const send = (status, type, body) => response.writeHead(status, {'Content-Type': type}).end(body);
    const htmlType = 'text/html; charset=utf-8';
    const isEntry = name === '' || name === 'index.html';
    if (!target) {
      return isEntry ? send(503, htmlType, unavailable) : response.writeHead(404).end();
    }
    if (isEntry) {
      const profile = {
        mode: 'test',
        origin: `http://${host}`,
        path: scope,
        apiOrigin: target.apiOrigin,
        keyFingerprint: hash(target.publishableKey, 'hex'),
      };
      return send(200, htmlType, stageHtml.replace(profileTag, (_, open, _contents, close) =>
        open + JSON.stringify(profile) + close));
    }
    if (name === 'config.js') {
      const config = {environment: 'test', supabaseUrl: target.apiOrigin, supabasePublishableKey: target.publishableKey};
      return send(200, assetTypes.js, `window.CRM_CONFIG = Object.freeze(${JSON.stringify(config)});\n`);
    }
    if (name === 'service-worker.js') {
      response.setHeader('Service-Worker-Allowed', scope);
      response.setHeader('Content-Security-Policy', "default-src 'none'; connect-src 'self'");
    }
    const asset = assets.get(name);
    return asset ? send(200, asset.type, asset.body) : response.writeHead(404).end();
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await createTestServer();
  server.listen(4173, '127.0.0.1', () => console.log(`${label} — http://localhost:4173${scope}`));
}
