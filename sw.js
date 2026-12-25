/* bxd.info Service Worker：页面外壳离线缓存（同源 GET 网络优先，失败回退缓存） */
var CACHE_VERSION = 'bxd-shell-20261225-21';
var CORE_ASSETS = [
  '/', '/index.html', '/notes.html', '/calendar.html', '/quick.html', '/widget.html', '/404.html',
  '/pico.min.css', '/style.css', '/widget.css', '/widget.js', '/calendar.css',
  '/js/theme.js', '/js/note-modal.js', '/js/site-search.js', '/js/pwa.js', '/js/wake-lock.js', '/js/calendar-common.js',
  '/assets/vendor/purify.min.js', '/assets/vendor/supabase.js', '/assets/vendor/lunar.js',
  '/site.webmanifest', '/favicon.ico', '/assets/icon-192.png', '/assets/icon-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(function (cache) {
      // 逐个缓存：某一个资源缺失不影响其余外壳
      return Promise.all(CORE_ASSETS.map(function (url) {
        return cache.add(new Request(url, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key.indexOf('bxd-shell-') === 0 && key !== CACHE_VERSION) return caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req).then(function (resp) {
      if (resp && resp.ok && resp.type === 'basic') {
        var copy = resp.clone();
        caches.open(CACHE_VERSION).then(function (cache) { cache.put(req, copy); }).catch(function () {});
      }
      return resp;
    }).catch(function () {
      return caches.match(req, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') {
          return caches.match('/index.html').then(function (idx) {
            return idx || new Response('离线状态下暂时打不开这个页面', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' }
            });
          });
        }
        return Response.error();
      });
    })
  );
});