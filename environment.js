(() => {
  'use strict';

  const testPath = '/MyBusinessCRM-test/';
  const apiUrl = /^https:\/\/[a-z0-9]+\.supabase\.co\/?$/;
  const publishableKey = /^sb_publishable_[A-Za-z0-9_-]+$/;
  const invalid = 'Подключение заблокировано. Проверьте адрес CRM и конфигурацию Supabase.';

  function profile() {
    try {
      const launch = JSON.parse(document.getElementById('crm-launch-profile').textContent);
      if (launch.mode === document.documentElement.dataset.crmEnvironment) return launch;
    } catch {
      // Missing or malformed launch information must not enable an environment.
    }
    throw Error(invalid);
  }

  function testOrigin(origin) {
    if (/^http:\/\/localhost:\d+$/.test(origin)) return true;
    const address = new URL(origin);
    return address.protocol === 'https:' && address.port === '4173' &&
      /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address.hostname) &&
      /^\d+\.\d+\.\d+\.\d+$/.test(address.hostname);
  }

  function isEntry(launch, page) {
    return page.origin === launch.origin &&
      [launch.path, launch.path + 'index.html'].includes(page.pathname);
  }

  async function resolve(config, page = globalThis.location) {
    const launch = profile();
    if (!config || !['production', 'test'].includes(launch.mode)) throw Error(invalid);

    const test = launch.mode === 'test';
    const onTestPath = page.pathname === testPath.slice(0, -1) || page.pathname.startsWith(testPath);
    if (test !== onTestPath || config.environment !== (test ? 'test' : undefined)) throw Error(invalid);
    const key = config.supabasePublishableKey;
    const ordersKey = test ? 'MyBusinessCRM.test.orders.v1' : 'MyBusinessCRM.orders.v1';
    if (!test && key === '') return {mode: 'local', ordersKey};

    if (!isEntry(launch, page)) throw Error(invalid);
    if (test && (launch.path !== testPath || !testOrigin(launch.origin))) {
      throw Error(invalid);
    }
    if (typeof key !== 'string' || !publishableKey.test(key)) {
      throw Error('Используйте только Publishable key вида sb_publishable_… . Secret key, service_role и JWT-ключи в браузере запрещены.');
    }
    if (typeof config.supabaseUrl !== 'string' || !apiUrl.test(config.supabaseUrl)) throw Error(invalid);
    const {hostname, origin} = new URL(config.supabaseUrl);
    if (origin !== launch.apiOrigin) throw Error(invalid);

    if (test) {
      if (!globalThis.crypto?.subtle) throw Error(invalid);
      const fingerprint = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
      const hex = Array.from(new Uint8Array(fingerprint), byte => byte.toString(16).padStart(2, '0')).join('');
      if (hex !== launch.keyFingerprint) throw Error(invalid);
    }

    return {
      mode: 'cloud',
      origin,
      key,
      ordersKey,
      authKey: test ? 'MyBusinessCRM.test.auth.' + hostname : 'MyBusinessCRM.auth.' + hostname,
      importAllowed: !test,
      ...(test ? {} : {importLedgerPrefix: 'MyBusinessCRM.migrated.' + hostname + '.'}),
      test,
    };
  }

  function testFetch(origin, fetchRequest) {
    return (input, init) => {
      const target = new URL(input instanceof Request ? input.url : input);
      if (target.origin !== origin || target.username || target.password) {
        return Promise.reject(Error(invalid));
      }
      return fetchRequest(input, {...init, cache: 'no-store', redirect: 'error'});
    };
  }

  globalThis.CRMEnvironment = Object.freeze({resolve, testFetch});
})();
