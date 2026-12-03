// Shopify Desk service worker. Версия: 20261203132635
importScripts('rem.js?v=20261203132635');
const CACHE = 'hub-20261203132635';
const SHELL = ['./', 'index.html', 'rem.js?v=20261203132635', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'badge-96.png', 'apple-touch-icon.png', 'inter-latin.woff2', 'inter-cyrillic.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;
  if (url.pathname.endsWith('vault.json') || e.request.mode === 'navigate' || url.pathname.endsWith('index.html')) {
    e.respondWith(fetch(e.request, {cache:'no-store'}).then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
    return;
  }
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
});

/* ===== Уведомления, когда приложение закрыто ===== */
// Пересчёт расписания из свежих данных (вход запомнен на устройстве)
async function refresh(){
  const payload = await REM.loadSession(); if(!payload) return null;
  let vault;
  try{ vault = await (await fetch('vault.json', {cache:'no-store'})).json(); }catch(e){ const c = await caches.match('vault.json'); if(c) vault = await c.json(); }
  if(!vault) return null;
  const {S, A} = await REM.decrypt(payload, vault);
  const list = REM.build(S, A, await REM.get('nset'), Date.now());
  await REM.put('sched', list);
  if(await REM.get('pushOn')) { try{ await REM.upload(S, list); }catch(e){} }
  return list;
}
const withTimeout = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]);

self.addEventListener('push', e => {
  e.waitUntil((async () => {
    let list = null;
    try{ list = await withTimeout(refresh(), 8000); }catch(err){}
    if(!list) list = (await REM.get('sched')) || [];
    const n = await REM.showDue(self.registration, list, Date.now(), 12*60e3);
    if(!n){ // сервер разбудил, а показывать нечего (уже оплачено/показано) — тихо обновим значок
      try{ if(self.navigator.setAppBadge) self.navigator.setAppBadge(0); }catch(_){}
    }
  })());
});

self.addEventListener('periodicsync', e => {
  if(e.tag === 'desk-refresh') e.waitUntil((async () => { try{ const l = await refresh(); if(l) await REM.showDue(self.registration, l, Date.now()); }catch(err){} })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const tab = (e.notification.data && e.notification.data.tab) || 'today';
  e.waitUntil((async () => {
    const cs = await clients.matchAll({type:'window', includeUncontrolled:true});
    for(const c of cs){ if('focus' in c){ c.postMessage({go:tab}); return c.focus(); } }
    return clients.openWindow('./#' + tab);
  })());
});

self.addEventListener('message', e => {
  if(e.data === 'refresh') e.waitUntil(refresh().catch(()=>{}));
});
