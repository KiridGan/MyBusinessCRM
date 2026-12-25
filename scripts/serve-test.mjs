import {createHash,X509Certificate} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createServer as createTLS} from 'node:https';
import profileGuard from './test-profile.cjs';
import {isIPv4} from 'node:net';
import {homedir, networkInterfaces} from 'node:os';
import {lstat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const root = new URL('../', import.meta.url);
export const testProject = profileGuard.project;
const scope = '/MyBusinessCRM-test/';
const appName = 'МехДело — тест';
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

async function loadTarget(profileFile, productionOrigin, allowedProject) {
  try {
    const profile = JSON.parse(await readFile(profileFile, 'utf8'));
    const {projectRef, publishableKey} = profile;
    if (!profileGuard.validProfile(profile,allowedProject)) return null;
    const apiOrigin = `https://${projectRef}.supabase.co`;
    if (apiOrigin === productionOrigin) return null;
    return {apiOrigin, publishableKey};
  } catch {
    return null;
  }
}

export function privateAddress(address) {
  return typeof address === 'string' && isIPv4(address) &&
    /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address);
}

async function deviceTLS(address) {
  if (!privateAddress(address) || !Object.values(networkInterfaces()).flat().some(n => n.address === address && !n.internal)) {
    throw Error('Нужен адрес частного сетевого интерфейса Mac.');
  }
  const dir = resolve(homedir(), '.config/mybusinesscrm-test');
  const keyFile = resolve(dir,'site.key');
  for (const file of [dir,keyFile]) {
    const stat = await lstat(file);
    if ((file === dir ? !stat.isDirectory() : !stat.isFile()) || (stat.mode & 0o077) || stat.uid !== process.getuid()) {
      throw Error('Проверьте права на каталог и ключ HTTPS.');
    }
  }
  const cert = await readFile(resolve(dir,'site.crt'));
  const leaf = new X509Certificate(cert);
  if (!leaf.checkIP(address) || leaf.ca || Date.now() < Date.parse(leaf.validFrom) || Date.now() >= Date.parse(leaf.validTo)) {
    throw Error('Сертификат HTTPS не подходит для этого адреса.');
  }
  return {address,cert,key:await readFile(keyFile),minVersion:'TLSv1.2'};
}

export async function createTestServer(profileFile = profileGuard.profilePath,
  {allowedProject = testProject, tls = null} = {}) {
  const [html, workerSource, manifestSource] = await Promise.all([
    readFile(new URL('index.html', root), 'utf8'),
    readFile(new URL('service-worker.js', root), 'utf8'),
    readFile(new URL('manifest.webmanifest', root), 'utf8'),
  ]);
  const entry = html.replace(/\r\n?/g, '\n');
  const production = JSON.parse(entry.match(profileTag)[2]);
  const target = await loadTarget(profileFile, production.apiOrigin, allowedProject);
  if (tls && (!target || allowedProject !== testProject || !privateAddress(tls.address))) {
    throw Error('Нужна корректная конфигурация закрытого тестового сайта.');
  }
  const stageHtml = entry.replace('data-crm-environment="production"', 'data-crm-environment="test"')
    .replace('<title>МехДело</title>', `<title>${appName}</title><meta name="apple-mobile-web-app-title" content="${appName}">`)
    .replace(/<dialog\b[^>]*>/g, tag => `${tag}<p class="test-environment-label">${label}</p>`);
  const manifest = JSON.parse(manifestSource);
  const testManifest = JSON.stringify({...manifest, id: scope + 'app', start_url: scope, scope, name: appName, short_name: 'МехДело тест'});
  const worker = workerSource
    .replace('Нет подключения | МехДело', `Нет подключения | ${appName}`)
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

  const handle = (request, response) => {
    const host = (tls ? tls.address : 'localhost') + ':' + server.address().port;
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (tls && !privateAddress(request.socket.remoteAddress)) return response.writeHead(403).end();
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
        origin: (tls ? 'https://' : 'http://') + host,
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
  };
  const server = tls ? createTLS({key:tls.key,cert:tls.cert,minVersion:'TLSv1.2'},handle) : createServer(handle);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const device = process.argv[2] === '--device';
    if (process.argv.length !== (device ? 3 : 2)) throw Error('Недопустимый режим.');
    const address = device ? process.env.CRM_TEST_SITE_IP : '127.0.0.1';
    const tls = device ? await deviceTLS(address) : null;
    const server = await createTestServer(undefined, {tls});
    server.on('error', () => { console.error('Ошибка запуска тестового сайта. Проверьте порт и адрес.'); process.exitCode = 1; });
    server.listen(4173,address,()=>console.log(label+' — '+(device?'https://'+address:'http://localhost')+':4173'+scope));
  } catch {
    console.error('Запуск заблокирован. Проверьте профиль MyBusinessCRM-test, сетевой адрес и сертификат HTTPS.');
    process.exitCode = 1;
  }
}
