// 全站搜索 / 命令面板：Ctrl+K（或点导航搜索图标）搜工具、页面与公开笔记
(function () {
  'use strict';
  if (window.__bxdSiteSearch) return;
  window.__bxdSiteSearch = true;

  var SUPABASE_URL = 'https://ugvszzraxmsiehoyaeaj.supabase.co';
  var SUPABASE_ANON_KEY = 'sb_publishable_vox3cXHeDsalhdqqcMDSzw_vjE2oy5H';
  var NOTES_CACHE_KEY = 'bxd.search.notes.v1';
  var NOTES_TTL = 10 * 60 * 1000;

  var TOOLS = [
    { id: 'drums', title: '鼓机', desc: '步进节奏 / 节拍型 / 变速', kw: '鼓机 节拍 节奏 打击乐 drum beat 拍号' },
    { id: 'metro', title: '节拍器', desc: 'BPM、拍号、重音与 tap', kw: '节拍器 速度 bpm 拍号 metronome tap' },
    { id: 'scaleTrain', title: '音阶跟练', desc: '音阶识别与跟唱练习', kw: '音阶 跟练 视唱 唱名 scale' },
    { id: 'staff', title: '五线谱认音', desc: '初级 / 中级 / 高级认音', kw: '五线谱 认音 视奏 加线 升降号 谱表' },
    { id: 'fret', title: '指板速认', desc: '吉他指板音名速认', kw: '指板 吉他 音名 速认 fret' },
    { id: 'ear', title: '练耳', desc: '音程与和弦听辨', kw: '练耳 听辨 音程 和弦 ear' },
    { id: 'interval', title: '音程计算器', desc: '音程名称与音数计算', kw: '音程 计算 半音 度数 interval' },
    { id: 'circle', title: '五度圈', desc: '调号与近关系调', kw: '五度圈 调号 关系调 circle fifths' },
    { id: 'chord', title: '和弦速查', desc: '和弦构成与试听', kw: '和弦 构成 速查 chord 三和弦 七和弦' },
    { id: 'keyboard', title: '键盘对照', desc: '音名 / 和弦 / 音程，支持电脑键盘和 MIDI', kw: '键盘 钢琴 音名 和弦 音程 midi qwerty' },
    { id: 'scale', title: '音阶指板', desc: '各调音阶在指板上的位置', kw: '音阶 指板 位置 scale' },
    { id: 'prog', title: '和弦进行', desc: '进行编辑、播放与分享', kw: '和弦 进行 伴奏 播放 分享 progression' },
    { id: 'tab', title: '乐谱工具', desc: '曲库、播放与跟练', kw: '六线谱 乐谱工具 曲库 吉他 谱 tab alphaTab 跟练' },
    { id: 'tuner', title: '调音工具', desc: '标准调弦与麦克风调音', kw: '调音 调音器 调音工具 吉他 麦克风 tuner' }
  ];
  var PAGES = [
    { title: '首页', desc: '站点说明与入口', url: '/index.html', kw: 'home 首页 主页' },
    { title: 'Notes 笔记', desc: '公开笔记列表、标签与搜索', url: '/notes.html', kw: 'notes 笔记 文章 标签' },
    { title: 'Calendar 日历', desc: '公历、农历、节气、节假日与私密日程', url: '/calendar.html', kw: 'calendar 日历 日程 农历 节气 节假日 天气' },
    { title: 'Quick 速记', desc: '登录后快速录入笔记', url: '/quick.html', kw: 'quick 速记 新建 保存 录入' },
    { title: 'Widget 工具', desc: '音乐练习与乐理小工具', url: '/widget.html', kw: 'widget 工具 组件 练习 乐理' },
    { title: '管理后台', desc: '笔记管理', url: '/admin-notes.html', kw: 'admin 后台 管理 登录' }
  ];

  var overlay, input, listEl, searchBtn;
  var results = [];
  var active = 0;
  var notes = [];
  var notesLoaded = false;
  var notesLoading = false;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function normalize(s) {
    return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function isWidgetPage() {
    return /(?:^|\/)widget\.html$/.test(location.pathname) || /\/widget\/?$/.test(location.pathname);
  }

  function injectStyle() {
    if (document.getElementById('siteSearchStyle')) return;
    var css = [
      '.nav-search-btn{display:inline-flex;align-items:center;justify-content:center;height:30px;width:auto;margin:0;padding:0 0.18rem;line-height:1;border:0;border-radius:var(--pico-border-radius);background:transparent;box-shadow:none;color:var(--pico-primary);cursor:pointer}',
      '.nav-search-btn:hover{background:var(--pico-card-background-color);box-shadow:none;color:var(--pico-primary-hover)}',
      '.nav-search-btn:focus{box-shadow:none}',
      '.nav-search-btn:focus-visible{outline:2px solid var(--pico-primary);outline-offset:2px}',
      '.nav-search-btn svg{width:0.8rem;height:0.8rem;display:block;stroke:currentColor}',
      '.ss-overlay{position:fixed;inset:0;z-index:10050;background:rgba(15,23,42,.34);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);display:flex;align-items:flex-start;justify-content:center;padding:12vh 14px 24px;box-sizing:border-box}',
      '.ss-overlay[hidden]{display:none}',
      '[data-theme="dark"] .ss-overlay{background:rgba(0,0,0,.55)}',
      '@keyframes ssPaletteIn{from{opacity:0;transform:translateY(8px) scale(.99)}to{opacity:1;transform:none}}',
      '.ss-panel{width:min(640px,100%);max-height:70vh;display:flex;flex-direction:column;background:var(--pico-card-background-color,#fff);color:var(--pico-color);border:1px solid var(--pico-muted-border-color);border-radius:14px;box-shadow:0 24px 60px -24px rgba(15,23,42,.55);overflow:hidden;animation:ssPaletteIn .16s ease}',
      '[data-theme="dark"] .ss-panel{box-shadow:0 24px 64px -22px rgba(0,0,0,.9)}',
      '.ss-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--pico-muted-border-color)}',
      '.ss-head svg{width:1rem;height:1rem;flex:none;opacity:.65}',
      '.ss-input{flex:1;min-width:0;margin:0!important;padding:.35rem .2rem!important;border:0!important;box-shadow:none!important;background:transparent!important;font-size:1rem;outline:none}',
      '.ss-close{width:1.9rem;height:1.9rem;min-width:1.9rem;margin:0 0 0 2px;padding:0;display:flex;align-items:center;justify-content:center;border:0;border-radius:0;background:transparent;box-shadow:none;color:var(--pico-muted-color);font-size:1.1rem;line-height:1;cursor:pointer;flex:none}',
      '.ss-close:hover{background:rgba(148,163,184,.16);color:var(--pico-color)}',
      '.ss-close:focus-visible{outline:2px solid var(--pico-primary);outline-offset:2px}',
      '.ss-list{overflow:auto;padding:6px;flex:1}',
      '.ss-group{font-size:.72rem;color:var(--pico-muted-color);padding:8px 8px 4px;letter-spacing:.04em}',
      '.ss-item{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;text-align:left;padding:8px 9px;border:0;background:transparent;color:inherit;cursor:pointer;border-radius:0}',
      '.ss-item:hover,.ss-item.is-active{background:rgba(1,119,173,.07)}',
      '[data-theme="dark"] .ss-item:hover,[data-theme="dark"] .ss-item.is-active{background:rgba(1,170,255,.14)}',
      '.ss-item-title{display:block;font-weight:600;font-size:.92rem;line-height:1.35}',
      '.ss-item-desc{display:block;font-size:.78rem;color:var(--pico-muted-color);line-height:1.4;margin-top:1px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:480px}',
      '.ss-item-tag{font-size:.7rem;color:var(--pico-muted-color);flex:none}',
      '.ss-empty{padding:22px 12px;text-align:center;color:var(--pico-muted-color);font-size:.86rem}',
      '@media(max-width:640px){.ss-overlay{padding:8vh 8px 16px}.ss-panel{max-height:78vh}.ss-item-desc{max-width:64vw}}'
    ].join('\n');
    var st = document.createElement('style');
    st.id = 'siteSearchStyle';
    st.textContent = css;
    document.head.appendChild(st);
  }

  function ensureUi() {
    injectStyle();
    if (overlay) return;
    var nav = document.querySelector('header nav') || document.querySelector('nav');
    var ul = nav ? nav.querySelector('ul:last-of-type') : null;
    if (ul && !document.getElementById('siteSearchBtn')) {
      var themeBtn = document.getElementById('themeBtn');
      var anchorLi = themeBtn && themeBtn.closest ? themeBtn.closest('li') : null;
      var li = document.createElement('li');
      li.className = 'nav-search-li';
      searchBtn = document.createElement('button');
      searchBtn.type = 'button';
      searchBtn.id = 'siteSearchBtn';
      searchBtn.className = 'nav-search-btn';
      searchBtn.title = '搜索（Ctrl+K）';
      searchBtn.setAttribute('aria-label', '站内搜索（Ctrl+K）');
      searchBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg>';
      li.appendChild(searchBtn);
      if (anchorLi && anchorLi.parentNode === ul) ul.insertBefore(li, anchorLi);
      else ul.appendChild(li);
      searchBtn.addEventListener('click', openPalette);
    }

    overlay = document.createElement('div');
    overlay.id = 'siteSearchOverlay';
    overlay.className = 'ss-overlay';
    overlay.hidden = true;
    overlay.innerHTML = [
      '<div class="ss-panel" role="dialog" aria-modal="true" aria-label="站内搜索">',
      '  <div class="ss-head">',
      '    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg>',
      '    <input id="siteSearchInput" class="ss-input" type="search" placeholder="搜工具、页面或笔记…" autocomplete="off" spellcheck="false">',
      '    <button type="button" class="ss-close" aria-label="关闭搜索" title="关闭（Esc）">×</button>',
      '  </div>',
      '  <div id="siteSearchList" class="ss-list" role="listbox"></div>',
      '</div>'
    ].join('');
    document.body.appendChild(overlay);
    input = overlay.querySelector('#siteSearchInput');
    listEl = overlay.querySelector('#siteSearchList');
    var closeBtn = overlay.querySelector('.ss-close');

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closePalette();
    });
    if (closeBtn) closeBtn.addEventListener('click', closePalette);
    input.addEventListener('input', renderResults);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); moveActive(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveActive(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); if (results[active]) go(results[active]); }
      else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
    });
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (!overlay.hidden) closePalette(); else openPalette();
      } else if (e.key === 'Escape' && !overlay.hidden) {
        closePalette();
      }
    });
  }

  function openPalette() {
    ensureUi();
    overlay.hidden = false;
    document.documentElement.style.overflow = 'hidden';
    input.value = '';
    active = 0;
    renderResults();
    input.focus();
    loadNotes(false);
  }

  function closePalette() {
    if (!overlay) return;
    overlay.hidden = true;
    document.documentElement.style.overflow = '';
  }

  function readNotesCache() {
    try {
      var d = JSON.parse(localStorage.getItem(NOTES_CACHE_KEY) || 'null');
      if (d && Array.isArray(d.items)) return d;
    } catch (e) {}
    return null;
  }

  function loadNotes(force) {
    if (notesLoading) return;
    var cached = readNotesCache();
    if (cached && cached.items) {
      notes = cached.items;
      notesLoaded = true;
      if (!force && Date.now() - (cached.t || 0) < NOTES_TTL) { renderResults(); return; }
      renderResults();
    }
    if (cached && !force && Date.now() - (cached.t || 0) < NOTES_TTL) return;
    notesLoading = true;
    fetch(SUPABASE_URL + '/rest/v1/notes?select=id,title,category,tags,created_at,updated_at&is_public=eq.true&order=updated_at.desc&limit=300', {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY }
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (arr) {
      notesLoading = false;
      notes = (Array.isArray(arr) ? arr : []).map(function (n) {
        return { id: n.id, title: n.title || '无标题', category: n.category || '', tags: n.tags || [], updated_at: n.updated_at || n.created_at || '' };
      });
      notesLoaded = true;
      try { localStorage.setItem(NOTES_CACHE_KEY, JSON.stringify({ t: Date.now(), items: notes })); } catch (e) {}
      if (overlay && !overlay.hidden) renderResults();
    }).catch(function () {
      notesLoading = false;
      if (overlay && !overlay.hidden) renderResults();
    });
  }

  function currentResults(qRaw) {
    var q = normalize(qRaw);
    var terms = q ? q.split(' ') : [];
    var out = [];

    function match(text) {
      if (!terms.length) return true;
      var t = normalize(text);
      return terms.every(function (w) { return t.indexOf(w) >= 0; });
    }

    TOOLS.forEach(function (t) {
      if (match(t.title + ' ' + t.desc + ' ' + t.kw + ' ' + t.id)) {
        out.push({ group: '工具', title: t.title, desc: t.desc, kind: 'tool', panel: t.id });
      }
    });
    PAGES.forEach(function (p) {
      if (match(p.title + ' ' + p.desc + ' ' + p.kw)) {
        out.push({ group: '页面', title: p.title, desc: p.desc, kind: 'page', url: p.url });
      }
    });
    notes.forEach(function (n) {
      var tags = Array.isArray(n.tags) ? n.tags.join(' ') : '';
      if (match((n.title || '') + ' ' + tags + ' ' + (n.category || ''))) {
        out.push({ group: '笔记', title: n.title || '无标题', desc: (n.category || '笔记') + (tags ? ' · ' + tags : ''), kind: 'note', id: n.id });
      }
    });

    if (!q) {
      out = out.filter(function (x) { return x.kind !== 'note'; }).slice(0, 14);
    } else {
      out = out.slice(0, 40);
    }
    return out;
  }

  function renderResults() {
    if (!listEl) return;
    results = currentResults(input ? input.value : '');
    active = Math.min(active, Math.max(0, results.length - 1));
    if (!results.length) {
      var msg = notesLoading ? '正在加载笔记…' : '没有找到匹配项';
      listEl.innerHTML = '<div class="ss-empty">' + esc(msg) + '</div>';
      return;
    }
    var html = '';
    var lastGroup = '';
    results.forEach(function (r, i) {
      if (r.group !== lastGroup) {
        html += '<div class="ss-group">' + esc(r.group) + '</div>';
        lastGroup = r.group;
      }
      var tag = r.kind === 'tool' ? '打开工具' : (r.kind === 'note' ? '笔记' : '页面');
      html += '<button type="button" class="ss-item' + (i === active ? ' is-active' : '') + '" data-idx="' + i + '" role="option">' +
        '<span><span class="ss-item-title">' + esc(r.title) + '</span><span class="ss-item-desc">' + esc(r.desc || '') + '</span></span>' +
        '<span class="ss-item-tag">' + esc(tag) + '</span></button>';
    });
    listEl.innerHTML = html;
    Array.prototype.forEach.call(listEl.querySelectorAll('.ss-item'), function (btn) {
      btn.addEventListener('click', function () {
        var idx = parseInt(btn.getAttribute('data-idx'), 10);
        if (results[idx]) go(results[idx]);
      });
      btn.addEventListener('mousemove', function () {
        var idx = parseInt(btn.getAttribute('data-idx'), 10);
        if (idx !== active) setActive(idx);
      });
    });
  }

  function setActive(idx) {
    if (!listEl) return;
    active = idx;
    Array.prototype.forEach.call(listEl.querySelectorAll('.ss-item'), function (btn) {
      btn.classList.toggle('is-active', parseInt(btn.getAttribute('data-idx'), 10) === idx);
    });
    var cur = listEl.querySelector('.ss-item.is-active');
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  }

  function moveActive(delta) {
    if (!results.length) return;
    var n = (active + delta + results.length) % results.length;
    setActive(n);
  }

  function go(r) {
    closePalette();
    if (r.kind === 'tool') {
      if (isWidgetPage()) {
        var btn = document.querySelector('.rail-item[data-panel="' + r.panel + '"]');
        if (btn) { btn.click(); return; }
      }
      location.href = '/widget.html#' + r.panel;
      return;
    }
    if (r.kind === 'page') {
      location.href = r.url;
      return;
    }
    if (r.kind === 'note') {
      location.href = '/notes.html?note=' + encodeURIComponent(r.id);
    }
  }

  function boot() {
    ensureUi();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();