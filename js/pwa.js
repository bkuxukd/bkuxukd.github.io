// 注册 Service Worker，提供离线外壳缓存（只在 https 或本机调试地址启用）
(function () {
  'use strict';
  if (!('serviceWorker' in navigator)) return;
  var host = location.hostname;
  var ok = location.protocol === 'https:' || host === 'localhost' || host === '127.0.0.1';
  if (!ok) return;
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  });
})();