// Dumpling service worker: offline shell + Android share target.
const SHELL = 'dumpling-v2';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'db.js', 'brain.js', 'importers.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL && k !== 'share-inbox' && k !== 'dumpling-cdn').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) { e.respondWith(takeShare(e.request)); return; }
  if (e.request.method !== 'GET') return;
  if (url.hostname.includes('googleapis.com') && !url.hostname.startsWith('fonts')) return; // Gemini: always live
  if (url.origin === location.origin) {
    // network-first for the app itself so updates land, cache fallback offline
    e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(SHELL).then(x => x.put(e.request, c)); return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
  } else if (/fonts\.(googleapis|gstatic)\.com|cdnjs\.cloudflare\.com/.test(url.hostname)) {
    e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(res => { const c = res.clone(); caches.open('dumpling-cdn').then(x => x.put(e.request, c)); return res; })));
  }
});

async function takeShare(req) {
  const fd = await req.formData();
  const c = await caches.open('share-inbox');
  const base = new URL('share-inbox/', self.registration.scope).href;
  const files = fd.getAll('files').filter(f => f && f.size);
  let i = 0;
  for (const f of files) await c.put(base + 'file-' + i++, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'shared') } }));
  await c.put(base + 'meta', new Response(JSON.stringify({ title: fd.get('title') || '', text: fd.get('text') || '', url: fd.get('url') || '', n: i })));
  return Response.redirect(new URL('./?share=1', self.registration.scope).href, 303);
}
