// 练习时保持屏幕常亮：多个工具可同时登记，全部停下后才释放
(function () {
  'use strict';
  var owners = {};
  var sentinel = null;
  var requesting = false;

  function count() { return Object.keys(owners).length; }

  function sync() {
    if (!('wakeLock' in navigator)) return;
    if (count() > 0 && document.visibilityState === 'visible') {
      if (sentinel || requesting) return;
      requesting = true;
      navigator.wakeLock.request('screen').then(function (lock) {
        requesting = false;
        sentinel = lock;
        try {
          lock.addEventListener('release', function () {
            if (sentinel === lock) sentinel = null;
            if (count() > 0 && document.visibilityState === 'visible') sync();
          });
        } catch (e) {}
      }, function () { requesting = false; });
    } else if (count() === 0 && sentinel) {
      var old = sentinel;
      sentinel = null;
      try { old.release(); } catch (e) {}
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') sync();
  });

  window.BxdWake = {
    add: function (name) { owners[String(name)] = 1; sync(); },
    remove: function (name) { delete owners[String(name)]; sync(); },
    has: function (name) { return !!owners[String(name)]; },
    supported: function () { return 'wakeLock' in navigator; }
  };
})();