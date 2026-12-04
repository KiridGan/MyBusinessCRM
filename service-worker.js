// Do not persist the app, configuration, customer data or API responses in Cache Storage.
const offline = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Нет подключения | Моя спецтехника</title>
<style>body{margin:0;padding:24px;background:#f3f5f7;color:#23313f;font:16px/1.5 system-ui,sans-serif}
main{max-width:28rem;margin:10vh auto;background:white;border-radius:16px;padding:24px}
h1{font-size:1.5rem}a{display:inline-block;padding:10px 16px;background:#0b625d;color:white;border-radius:8px}</style>
</head><body><main><h1>Нет подключения</h1>
<p>Для работы CRM нужен интернет. Проверьте подключение и попробуйте снова.</p>
<a href="./">Открыть CRM снова</a></main></body></html>`;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  // Only the app entry, never data/API requests or unrelated pages on a shared origin.
  url.search = '';
  url.hash = '';
  if (url.href !== self.registration.scope && url.href !== new URL('index.html', self.registration.scope).href) return;
  event.respondWith(fetch(request, {cache: 'no-store'}).catch(() => new Response(offline, {
    headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'},
    status: 503,
  })));
});
