/* ===== 全站主题切换（所有页面共用） =====
   <head> 里的内联小脚本只负责首屏前写入 data-theme、避免明暗闪烁；
   这里统一处理按钮交互、图标与 Logo 切换、theme-color 元信息。 */
(function () {
    var root = document.documentElement;
    var btn = document.getElementById('themeBtn');
    var icon = document.getElementById('themeIcon');
    var logo = document.getElementById('siteLogo');
    var meta = document.querySelector('meta[name="theme-color"]');

    var LOGO_LIGHT = logo ? logo.getAttribute('src') : '';
    var LOGO_DARK = 'data:image/png;base64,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';
    var moonSVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
    var sunSVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
    var THEME_COLORS = { light: '#ffffff', dark: '#13161f' };

    function currentTheme() {
        return root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    }

    function paint() {
        var dark = currentTheme() === 'dark';
        if (icon) icon.innerHTML = dark ? sunSVG : moonSVG;
        if (logo) logo.src = dark ? LOGO_DARK : LOGO_LIGHT;
        if (meta) meta.setAttribute('content', dark ? THEME_COLORS.dark : THEME_COLORS.light);
    }

    function toggle() {
        var next = currentTheme() === 'dark' ? 'light' : 'dark';
        root.setAttribute('data-theme', next);
        localStorage.setItem('theme', next);
        paint();
    }

    if (btn) {
        btn.setAttribute('role', 'button');
        btn.addEventListener('click', toggle);
        btn.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
        });
    }

    paint();
})();