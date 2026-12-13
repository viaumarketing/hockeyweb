// The scoring console's service worker, at /score/sw.js so it only ever controls /score/ (the
// site's own service worker lives at /sw.js). It keeps a copy of each console page opened on the
// device and of the app's scripts and styles, so a console reloaded at a rink with no connection
// still opens: its changes wait in the device's queue (useConsole) until the connection is back.

const SCRIPT = String.raw`
const PAGES = 'hw-score-pages-v1';
const ASSETS = 'hw-score-assets-v1';
const CONSOLE = /^\/score\/\d+\/?$/;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('hw-score-') && key !== PAGES && key !== ASSETS) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

function offlinePage() {
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>Offline · Scoring</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#020617;color:#fff;'
    + 'font:16px/1.5 system-ui,sans-serif;padding:24px;text-align:center}button{margin-top:16px;height:48px;padding:0 24px;border:0;'
    + 'border-radius:12px;background:#38bdf8;color:#020617;font-weight:700;font-size:16px}</style></head><body><main>'
    + '<h1>No connection</h1><p>This game’s console wasn’t opened on this device yet, so it can’t open offline.<br>'
    + 'Open it once with a connection: after that it opens here even when the rink’s Wi-Fi is down.</p>'
    + '<button onclick="location.reload()">Try again</button></main></body></html>';
  return new Response(html, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// a console page: the network first (the latest game sheet), the copy kept here when it is slow or gone
async function consolePage(request, path) {
  const cache = await caches.open(PAGES);
  try {
    const res = await Promise.race([
      fetch(request),
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), 6000)),
    ]);
    if (res.ok && !res.redirected && res.type === 'basic') await cache.put(path, res.clone());
    return res;
  } catch {
    return (await cache.match(path)) || offlinePage();
  }
}

// the app's scripts and styles never change at a given address: kept once fetched
async function asset(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) await cache.put(request, res.clone());
  return res;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/_next/static/')) return event.respondWith(asset(request));
  if (request.mode === 'navigate' && CONSOLE.test(url.pathname)) return event.respondWith(consolePage(request, url.pathname.replace(/\/$/, '')));
});

// the console page tells the worker what it loaded, so a reload offline finds all of it
self.addEventListener('message', event => {
  const data = event.data || {};
  if (data.type !== 'keep') return;
  event.waitUntil((async () => {
    const assets = await caches.open(ASSETS);
    const urls = (Array.isArray(data.assets) ? data.assets : []).filter(u => typeof u === 'string' && u.startsWith('/_next/static/')).slice(0, 400);
    await Promise.all(urls.map(async u => { if (!(await assets.match(u))) await assets.add(u).catch(() => {}); }));
    if (typeof data.page === 'string' && CONSOLE.test(data.page)) {
      const pages = await caches.open(PAGES);
      const path = data.page.replace(/\/$/, '');
      if (!(await pages.match(path))) await pages.add(path).catch(() => {});
      // only the latest few games stay on the device
      const keys = await pages.keys();
      for (const old of keys.slice(0, Math.max(0, keys.length - 8))) await pages.delete(old);
    }
  })());
});
`;

export function GET() {
  return new Response(SCRIPT, {
    headers: {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Service-Worker-Allowed': '/score/',
    },
  });
}
