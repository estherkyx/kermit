/* Offline support.
 * Online: always fetch the latest files from the server (skipping the browser's HTTP cache),
 * and keep a copy. Offline (or the server is very slow): use the saved copy. */
var VERSION = 'kermit-237d713099';
var ASSETS = ['./', 'index.html', 'styles.css', 'core.js', 'app.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) {
    return Promise.all(ASSETS.map(function (u) {
      return fetch(new Request(u, { cache: 'reload' })).then(function (res) { if (res.ok) return c.put(u, res); });
    }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return; // backend + rate APIs go straight to network
  e.respondWith(caches.open(VERSION).then(function (cache) {
    var network = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(function (res) {
      if (res.ok) cache.put(req, res.clone());
      return res;
    });
    var fallback = function () {
      return cache.match(req, { ignoreSearch: true }).then(function (hit) {
        return hit || (req.mode === 'navigate' ? cache.match('index.html') : null) || network;
      });
    };
    // Use the network, but don't wait more than 4s for it if we have a saved copy.
    var timeout = new Promise(function (resolve) { setTimeout(resolve, 4000); }).then(fallback);
    return Promise.race([network.catch(fallback), timeout]);
  }));
});
