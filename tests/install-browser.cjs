const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {chromium} = require('playwright');
const {build} = require('../scripts/build-release.cjs');

(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crm-install-'));
  const release = path.join(tmp, 'release');
  let server, browser, networkDown = false;
  try {
    await assert.rejects(build(release, 'https://vrbbhmwwelfpgvvffsap.supabase.co', 'sb_publishable_test'));
    await assert.rejects(build(release, 'https://test.supabase.co', 'sb_secret_no'));
    await build(release, '', '', true);
    await assert.rejects(build(release, '', '', true), {code: 'EEXIST'});
    assert.doesNotMatch(await fs.readFile(path.join(release, 'config.js'), 'utf8'), /supabase\.co|sb_publishable_/);
    assert.deepEqual((await fs.readdir(path.join(release, 'vendor'))).sort(), ['SUPABASE-LICENSE.txt', 'supabase.js']);
    const mime = {'.js':'text/javascript','.css':'text/css','.html':'text/html; charset=utf-8',
      '.webmanifest':'application/manifest+json','.png':'image/png'};
    server = http.createServer(async (req, res) => {
      if (networkDown) return req.socket.destroy();
      try {
        const pathname = new URL(req.url, 'http://localhost').pathname.replace(/^\/MyBusinessCRM(?=\/)/, '');
        const file = pathname === '/' ? 'index.html' : pathname.slice(1);
        if (!/^[\w./-]+$/.test(file) || file.split('/').includes('..')) throw Error('Not found');
        const body = await fs.readFile(path.join(release, file));
        res.writeHead(200, {'Content-Type':mime[path.extname(file)] || 'text/plain','Cache-Control':'no-store'});
        res.end(body);
      } catch { res.writeHead(404); res.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH, args:['--no-sandbox']});
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (const prefix of ['/', '/MyBusinessCRM/']) {
      const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', err => pageErrors.push(err.message));
      const base = origin + prefix;
      await page.goto(base);
      await page.getByRole('heading', {name:'Сводка на сегодня'}).waitFor();
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
      assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), base);
      const cdp = await context.newCDPSession(page);
      const manifest = await cdp.send('Page.getAppManifest');
      assert.deepEqual(manifest.errors, []);
      const data = JSON.parse(manifest.data);
      assert.equal(data.display, 'standalone');
      assert.equal(new URL(data.start_url, manifest.url).href, base);
      assert.equal(new URL(data.scope, manifest.url).href, base);
      const installability = await cdp.send('Page.getInstallabilityErrors');
      assert.deepEqual(installability.installabilityErrors, []);
      const apple = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
      for (const [url, size] of [[apple,180], ...data.icons.map(icon => [icon.src, parseInt(icon.sizes)])]) {
        const png = Buffer.from(await (await context.request.get(new URL(url, base).href)).body());
        assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
        assert.equal(png.readUInt32BE(16), size);
        assert.equal(png.readUInt32BE(20), size);
      }
      await page.goto(base + '#orders');
      await page.getByRole('heading', {name:'Заказы', exact:true}).waitFor();
      const missing = await page.goto(base + 'missing.html');
      assert.equal(missing.status(),404);
      await page.goto(base);
      networkDown = true;
      const fallback = await page.goto(base + 'index.html#orders');
      assert.equal(fallback.status(), 503);
      await page.getByRole('heading', {name:'Нет подключения'}).waitFor();
      assert.equal(await page.locator('#order-list').count(),0);
      assert.deepEqual(await page.evaluate(() => caches.keys()), []);
      networkDown = false;
      await page.getByRole('link', {name:'Открыть CRM снова'}).click();
      await page.getByRole('heading', {name:'Сводка на сегодня'}).waitFor();
      assert.deepEqual(pageErrors, []);
      await context.close();
    }
    console.log('PASS installability, icons, app entry, safe offline fallback and recovery at both root and subpath.');
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await fs.rm(tmp, {recursive:true,force:true});
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
