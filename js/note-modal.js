// 阅读浮层：首页与 Notes 页共用一套
// 职责：注入浮层结构、打开/关闭、英文朗读、复制全文
// 用法：NoteModal.open({ title, meta, html }, { onOpen: function (body) {} })
// 说明：结构由本文件注入，页面里不要再写一份，避免两处走样
(function () {
    'use strict';

    var synth = window.speechSynthesis || null;
    var CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
    var ABBR = /^(Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|vs|etc|eg|ie|No)$/i;

    var dom = null;        // 浮层节点引用
    var items = [];        // 已包裹好的句子 span，按阅读顺序
    var token = 0;         // 每次启停自增，用来丢弃过期回调
    var playing = false;
    var rate = 1;
    var accent = 'en-US';
    var current = null;    // 当前打开的笔记，供复制全文用
    var linkUrl = '';      // 这一篇的固定网址，空则不显示分享链接
    var closeCb = null;    // 关闭后的回调，页面用它收回地址栏里的 ?note=
    var hits = [];         // 正文里被标出的关键词节点
    var hitIndex = -1;
    var prevTitle = null;  // 打开前的页面标题，关闭时还原
    var lastFocused = null; // 打开前的焦点元素，关闭后还回去

    // 正文字号：与 Notes 页工具栏共用同一档位与同一个本地记忆键
    var FONT_SCALES = [0.875, 1, 1.125, 1.25, 1.375, 1.5];
    var FONT_KEY = 'noteFontScale';
    // 预览宽度两档：标准 / 宽
    var WIDTH_MODES = [
        { key: 'normal', label: '标准' },
        { key: 'wide', label: '宽' }
    ];
    var WIDTH_KEY = 'bxd.noteModal.width';

    var TEMPLATE = [
        '<div class="heat-modal-card" role="dialog" aria-modal="true" aria-labelledby="noteModalTitle">',
        '  <div class="heat-modal-top">',
        '    <span class="heat-modal-meta" data-el="meta"></span>',
        '    <div class="heat-modal-actions">',
        '      <button type="button" class="note-width-btn" data-el="widthbtn" aria-label="切换预览宽度" title="切换预览宽度">',
        '        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">',
        '          <path d="M4 12h16"></path>',
        '          <path d="M8 8l-4 4 4 4"></path>',
        '          <path d="M16 8l4 4-4 4"></path>',
        '        </svg>',
        '      </button>',
        '      <button type="button" class="heat-modal-close" data-el="close" aria-label="关闭">×</button>',
        '    </div>',
        '  </div>',
        '  <h3 class="heat-modal-title" id="noteModalTitle" data-el="title"></h3>',
        '  <div class="note-modal-tools">',
        '    <button type="button" class="note-copy-all" data-el="copy" data-label="复制全文">复制全文</button>',
        '    <button type="button" class="note-copy-all" data-el="link" data-label="分享链接" hidden>分享链接</button>',
        '    <button type="button" class="note-copy-all" data-el="exportmd" data-label="导出 MD">导出 MD</button>',
        '    <button type="button" class="note-copy-all" data-el="print" data-label="打印">打印</button>',
        '    <div class="note-tools note-modal-font" data-el="fonts" aria-label="调整正文字号">',
        '      <span class="note-tools-label">字号</span>',
        '      <button type="button" class="font-btn" data-el="fontminus" aria-label="缩小文字">A−</button>',
        '      <button type="button" class="font-btn" data-el="fontplus" aria-label="放大文字">A＋</button>',
        '    </div>',
        '    <div class="kw-nav" data-el="kwnav" hidden>',
        '      <span class="kw-count" data-el="kwcount"></span>',
        '      <button type="button" class="kw-next" data-el="kwnext">下一处</button>',
        '    </div>',
        '    <div class="tts-bar" data-el="bar" hidden>',
        '      <button type="button" class="tts-play" data-el="play" aria-pressed="false">▶ 朗读</button>',
        '      <label class="tts-opt"><span>语速</span>',
        '        <select data-el="rate">',
        '          <option value="0.7">0.7×</option>',
        '          <option value="0.85">0.85×</option>',
        '          <option value="1" selected>1.0×</option>',
        '          <option value="1.15">1.15×</option>',
        '          <option value="1.3">1.3×</option>',
        '        </select>',
        '      </label>',
        '      <label class="tts-opt"><span>口音</span>',
        '        <select data-el="accent">',
        '          <option value="en-US" selected>美音</option>',
        '          <option value="en-GB">英音</option>',
        '        </select>',
        '      </label>',
        '    </div>',
        '  </div>',
        '  <details class="note-toc" data-el="toc" hidden>',
        '    <summary data-el="tocsum">目录</summary>',
        '    <ol class="note-toc-list" data-el="toclist"></ol>',
        '  </details>',
        '  <div class="heat-modal-body" data-el="body"></div>',
        '</div>'
    ].join('\n');

    // ---------- DOM ----------

    function ensureDom() {
        if (dom) return dom;

        var root = document.getElementById('noteModal');
        if (!root) {
            root = document.createElement('div');
            root.id = 'noteModal';
            root.className = 'heat-modal';
            root.hidden = true;
            root.innerHTML = TEMPLATE;
            document.body.appendChild(root);
        }

        dom = {
            root: root,
            card: root.querySelector('.heat-modal-card'),
            meta: root.querySelector('[data-el="meta"]'),
            widthBtn: root.querySelector('[data-el="widthbtn"]'),
            close: root.querySelector('[data-el="close"]'),
            title: root.querySelector('[data-el="title"]'),
            copy: root.querySelector('[data-el="copy"]'),
            link: root.querySelector('[data-el="link"]'),
            exportMd: root.querySelector('[data-el="exportmd"]'),
            print: root.querySelector('[data-el="print"]'),
            fontMinus: root.querySelector('[data-el="fontminus"]'),
            fontPlus: root.querySelector('[data-el="fontplus"]'),
            kwnav: root.querySelector('[data-el="kwnav"]'),
            kwcount: root.querySelector('[data-el="kwcount"]'),
            kwnext: root.querySelector('[data-el="kwnext"]'),
            bar: root.querySelector('[data-el="bar"]'),
            play: root.querySelector('[data-el="play"]'),
            rate: root.querySelector('[data-el="rate"]'),
            accent: root.querySelector('[data-el="accent"]'),
            toc: root.querySelector('[data-el="toc"]'),
            tocsum: root.querySelector('[data-el="tocsum"]'),
            toclist: root.querySelector('[data-el="toclist"]'),
            body: root.querySelector('[data-el="body"]')
        };

        bind();
        return dom;
    }

    function bind() {
        dom.close.addEventListener('click', close);
        dom.widthBtn.addEventListener('click', cycleWidth);
        dom.root.addEventListener('click', function (e) {
            if (e.target === dom.root) close();
        });
        document.addEventListener('keydown', function (e) {
            if (!dom.root.hidden) {
                if (e.key === 'Escape') close();
                else if (e.key === 'Tab') trapFocus(e);
            }
        });

        dom.copy.addEventListener('click', copyWhole);
        dom.link.addEventListener('click', shareLink);
        dom.exportMd.addEventListener('click', exportMarkdown);
        dom.print.addEventListener('click', printNote);
        dom.kwnext.addEventListener('click', function () { scrollToHit(hitIndex + 1); });

        dom.toclist.addEventListener('click', function (e) {
            var a = e.target && e.target.closest ? e.target.closest('a[data-toc-id]') : null;
            if (!a) return;
            e.preventDefault();
            var target = dom && dom.body ? dom.body.querySelector('#' + a.getAttribute('data-toc-id')) : null;
            if (!target) return;
            var top = target.getBoundingClientRect().top - dom.body.getBoundingClientRect().top;
            try {
                dom.body.scrollTo({ top: dom.body.scrollTop + top - 12, behavior: 'smooth' });
            } catch (err) {
                dom.body.scrollTop = dom.body.scrollTop + top - 12;
            }
        });

        dom.fontMinus.addEventListener('click', function () {
            var idx = readFontIndex();
            if (idx > 0) applyFontIndex(idx - 1);
        });
        dom.fontPlus.addEventListener('click', function () {
            var idx = readFontIndex();
            if (idx < FONT_SCALES.length - 1) applyFontIndex(idx + 1);
        });
        // Notes 页工具栏改了字号，这边同步禁用状态
        document.addEventListener('note-font-scale', function (e) {
            var idx = FONT_SCALES.indexOf(parseFloat(e.detail));
            if (idx < 0) return;
            syncFontButtons(idx);
        });

        dom.play.addEventListener('click', function () {
            if (!canSpeak()) return;
            if (playing) { stop(); return; }
            playFrom(0);
        });

        dom.rate.addEventListener('change', function () {
            rate = parseFloat(dom.rate.value) || 1;
            if (playing) playFrom(currentIndex());   // 换语速立刻用新速度重读当前句
        });

        dom.accent.addEventListener('change', function () {
            accent = dom.accent.value || 'en-US';
            if (playing) playFrom(currentIndex());
        });

        // 语音列表在部分浏览器里异步填充，这里挂个空回调即可刷新
        if (synth) {
            try { synth.onvoiceschanged = function () {}; } catch (e) {}
        }
    }

    // ---------- 正文字号 ----------
    // 改的是页面根上的 --note-scale，与 Notes 页列表共用；记在同一个 localStorage 键里

    function readFontIndex() {
        var saved;
        try { saved = parseFloat(localStorage.getItem(FONT_KEY)); } catch (e) { saved = NaN; }
        var idx = FONT_SCALES.indexOf(saved);
        return idx >= 0 ? idx : 1;
    }

    function syncFontButtons(idx) {
        if (!dom) return;
        if (typeof idx !== 'number') idx = readFontIndex();
        dom.fontMinus.disabled = idx === 0;
        dom.fontPlus.disabled = idx === FONT_SCALES.length - 1;
    }

    function applyFontIndex(idx) {
        var v = FONT_SCALES[idx];
        document.documentElement.style.setProperty('--note-scale', v);
        try { localStorage.setItem(FONT_KEY, v); } catch (e) {}
        syncFontButtons(idx);
        document.dispatchEvent(new CustomEvent('note-font-scale', { detail: v }));
    }

    // 打开浮层时把已存的档位套到页面上（首页没有字号按钮，靠这一步生效）
    function syncFontFromStore() {
        var idx = readFontIndex();
        document.documentElement.style.setProperty('--note-scale', FONT_SCALES[idx]);
        syncFontButtons(idx);
    }

    // ---------- 预览宽度（PC 两档切换） ----------

    function readWidthIndex() {
        var saved = '';
        try { saved = localStorage.getItem(WIDTH_KEY) || ''; } catch (e) {}
        if (saved === 'wide' || saved === 'full') return 1;
        return 0;
    }

    function syncWidthButton(idx) {
        if (!dom || !dom.card || !dom.widthBtn) return;
        if (typeof idx !== 'number') idx = readWidthIndex();
        var mode = WIDTH_MODES[idx] || WIDTH_MODES[0];
        if (mode.key === 'normal') dom.card.removeAttribute('data-width');
        else dom.card.setAttribute('data-width', mode.key);
        var wide = mode.key === 'wide';
        var tip = '预览宽度：' + mode.label + '（点击切换到' + (wide ? '标准' : '宽') + '）';
        dom.widthBtn.title = tip;
        dom.widthBtn.setAttribute('aria-label', tip);
        // 图标跟着“点击后要变宽还是变窄”走：标准档箭头向外，宽档箭头向内
        var heads = dom.widthBtn.querySelectorAll('svg path');
        if (heads.length >= 3) {
            heads[1].setAttribute('d', wide ? 'M4 8l4 4-4 4' : 'M8 8l-4 4 4 4');
            heads[2].setAttribute('d', wide ? 'M20 8l-4 4 4 4' : 'M16 8l4 4-4 4');
        }
    }

    function applyWidthIndex(idx) {
        var mode = WIDTH_MODES[idx] || WIDTH_MODES[0];
        try { localStorage.setItem(WIDTH_KEY, mode.key); } catch (e) {}
        syncWidthButton(idx);
    }

    function cycleWidth() {
        applyWidthIndex((readWidthIndex() + 1) % WIDTH_MODES.length);
    }

    function syncWidthFromStore() {
        syncWidthButton(readWidthIndex());
    }

    // ---------- 复制全文 ----------

    function copyWhole() {
        if (!current) return;
        // 克隆一份再取文字，去掉代码块上的“复制”按钮和文末附加区，免得混进正文
        var clone = dom.body.cloneNode(true);
        Array.prototype.forEach.call(clone.querySelectorAll('.code-btn, .note-extras'), function (b) {
            if (b.parentNode) b.parentNode.removeChild(b);
        });
        var bodyText = String(clone.textContent || '')
            .replace(/\u00a0/g, ' ')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        var text = (current.title || '无标题') + '\n\n' + bodyText;
        copyText(text, dom.copy);
    }

    // ---------- 导出 Markdown / 打印 ----------

    function cloneBodyClean() {
        if (!dom || !dom.body) return null;
        var clone = dom.body.cloneNode(true);
        Array.prototype.forEach.call(clone.querySelectorAll('.code-btn, .note-extras'), function (b) {
            if (b.parentNode) b.parentNode.removeChild(b);
        });
        return clone;
    }

    function inlineMd(node) {
        var out = '';
        Array.prototype.forEach.call(node.childNodes, function (child) {
            out += nodeToMd(child);
        });
        return out;
    }

    function nodeToMd(node) {
        if (!node) return '';
        if (node.nodeType === 3) {
            return String(node.nodeValue || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');
        }
        if (node.nodeType !== 1) return '';
        var tag = node.tagName.toLowerCase();
        if (node.classList && node.classList.contains('code-btn')) return '';
        if (tag === 'br') return '  \n';
        if (tag === 'hr') return '\n\n---\n\n';
        if (/^h[1-6]$/.test(tag)) {
            return '\n\n' + new Array(parseInt(tag.charAt(1), 10) + 1).join('#') + ' ' + inlineMd(node).trim() + '\n\n';
        }
        if (tag === 'p') return '\n\n' + inlineMd(node).trim() + '\n\n';
        if (tag === 'div') return '\n' + inlineMd(node).trim() + '\n';
        if (tag === 'pre') {
            var code = String(node.textContent || '').replace(/^\n+|\n+$/g, '');
            return '\n\n```\n' + code + '\n```\n\n';
        }
        if (tag === 'code') return '`' + String(node.textContent || '') + '`';
        if (tag === 'strong' || tag === 'b') return '**' + inlineMd(node).trim() + '**';
        if (tag === 'em' || tag === 'i') return '*' + inlineMd(node).trim() + '*';
        if (tag === 's' || tag === 'del') return '~~' + inlineMd(node).trim() + '~~';
        if (tag === 'blockquote') {
            var q = inlineMd(node).trim().split('\n').map(function (l) { return '> ' + l; }).join('\n');
            return '\n\n' + q + '\n\n';
        }
        if (tag === 'ul' || tag === 'ol') {
            var lines = [];
            var idx = 0;
            Array.prototype.forEach.call(node.children, function (li) {
                if (!li || li.tagName.toLowerCase() !== 'li') return;
                idx++;
                var marker = tag === 'ol' ? (idx + '. ') : '- ';
                var txt = inlineMd(li).replace(/\s+/g, ' ').trim();
                if (txt) lines.push(marker + txt);
            });
            return '\n\n' + lines.join('\n') + '\n\n';
        }
        if (tag === 'a') {
            var href = node.getAttribute('href') || '';
            var txt = inlineMd(node).trim();
            if (!href) return txt;
            if (!txt) return href;
            return '[' + txt + '](' + href + ')';
        }
        if (tag === 'img') {
            return '![' + (node.getAttribute('alt') || '') + '](' + (node.getAttribute('src') || '') + ')';
        }
        return inlineMd(node);
    }

    function markdownFromCurrent() {
        var title = (current && current.title) || '无标题';
        var clone = cloneBodyClean();
        var body = clone ? inlineMd(clone) : '';
        body = body
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n[ \t]+/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        var out = '# ' + title + '\n\n';
        if (current && current.meta) out += '> ' + current.meta + '\n\n';
        return out + body + '\n';
    }

    function exportMarkdown() {
        if (!current) return;
        var md = markdownFromCurrent();
        var title = String(current.title || 'note').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) || 'note';
        var blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = title + '.md';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1500);

        if (dom.exportMd) {
            var label = dom.exportMd.getAttribute('data-label') || '导出 MD';
            dom.exportMd.textContent = '已导出';
            dom.exportMd.classList.add('ok');
            setTimeout(function () {
                dom.exportMd.textContent = label;
                dom.exportMd.classList.remove('ok');
            }, 1400);
        }
    }

    function printNote() {
        if (!current) return;
        var title = (current && current.title) || '无标题';
        var meta = (current && current.meta) || '';
        var clone = cloneBodyClean();
        var bodyHtml = clone ? clone.innerHTML : '';
        var docHtml = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
            '<title>' + String(title).replace(/[<>&]/g, '') + '</title><style>' +
            '@page{size:A4;margin:18mm 16mm 20mm}' +
            'html,body{margin:0;padding:0}' +
            'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#111;font-size:12pt;line-height:1.75}' +
            'h1{font-size:20pt;line-height:1.35;margin:0 0 6pt}h2{font-size:16pt;margin:16pt 0 6pt}h3{font-size:13.5pt;margin:13pt 0 5pt}' +
            'p{margin:0 0 8pt}ul,ol{margin:0 0 8pt;padding-left:22pt}li{margin:2pt 0}' +
            'blockquote{margin:8pt 0;padding:2pt 10pt;border-left:3px solid #999;color:#444}' +
            'pre{background:#f4f4f4;padding:8pt 10pt;white-space:pre-wrap;word-break:break-word;font-size:10pt;line-height:1.55;margin:8pt 0}' +
            'code{font-family:Consolas,Menlo,monospace;font-size:.92em;background:#f4f4f4;padding:0 2pt}' +
            'pre code{background:transparent;padding:0}' +
            'img{max-width:100%;height:auto}a{color:#111;text-decoration:underline}' +
            '.note-print-meta{font-size:10pt;color:#666;margin:0 0 14pt;padding-bottom:8pt;border-bottom:1px solid #ccc}' +
            '.code-btn{display:none!important}' +
            '</style></head><body>' +
            '<h1>' + String(title).replace(/[&<>]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]; }) + '</h1>' +
            (meta ? '<p class="note-print-meta">' + String(meta).replace(/[&<>]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]; }) + '</p>' : '') +
            '<article>' + bodyHtml + '</article></body></html>';

        var old = document.getElementById('notePrintFrame');
        if (old && old.parentNode) old.parentNode.removeChild(old);
        var ifr = document.createElement('iframe');
        ifr.id = 'notePrintFrame';
        ifr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
        document.body.appendChild(ifr);
        var doc = ifr.contentWindow && ifr.contentWindow.document;
        if (!doc) { ifr.parentNode.removeChild(ifr); return; }
        doc.open();
        doc.write(docHtml);
        doc.close();
        setTimeout(function () {
            try {
                ifr.contentWindow.focus();
                ifr.contentWindow.print();
            } catch (err) {}
            setTimeout(function () {
                if (ifr.parentNode) ifr.parentNode.removeChild(ifr);
            }, 60000);
        }, 300);
    }

    // ---------- 分享链接 ----------
    // 只在页面给了 linkUrl 时才出现（Notes 页有固定网址，首页没有）
    // 手机上走系统分享面板（能直接选微信）；桌面没有像样的分享目标，就复制。

    function shareLink() {
        if (!linkUrl) return;
        var title = (current && current.title) || 'bxd.info';

        if (navigator.share && isTouchLike()) {
            navigator.share({ title: title, url: linkUrl }).catch(function (err) {
                // 用户自己在面板里点了取消，就别再弹“已复制”打扰他
                if (err && err.name === 'AbortError') return;
                copyText(linkUrl, dom.link);
            });
            return;
        }

        copyText(linkUrl, dom.link);
    }

    function isTouchLike() {
        try {
            return window.matchMedia('(pointer: coarse)').matches;
        } catch (e) {
            return false;
        }
    }

    function copyText(text, btn) {
        var label = (btn && btn.getAttribute('data-label')) || '复制';
        var done = function (ok) {
            if (!btn) return;
            btn.textContent = ok ? '已复制' : '复制失败';
            if (ok) btn.classList.add('ok');
            setTimeout(function () {
                btn.textContent = label;
                btn.classList.remove('ok');
            }, 1400);
        };

        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () { done(true); }, function () { legacyCopy(text, done); });
            return;
        }
        legacyCopy(text, done);
    }

    function legacyCopy(text, done) {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        document.body.appendChild(ta);
        ta.select();
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        done(ok);
    }

    // ---------- 代码块复制 ----------
    // 给每段代码包一层容器，右上角挂复制按钮；首页与 Notes 页的浮层共用这一份

    function decorateCodeBlocks(root) {
        if (!root) return;
        var pres = root.querySelectorAll('pre');
        Array.prototype.forEach.call(pres, function (pre) {
            if (pre.parentNode && pre.parentNode.classList && pre.parentNode.classList.contains('code-wrap')) return;
            var wrap = document.createElement('div');
            wrap.className = 'code-wrap';
            pre.parentNode.insertBefore(wrap, pre);
            wrap.appendChild(pre);

            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'code-btn';
            btn.textContent = '复制';
            btn.setAttribute('data-label', '复制');
            btn.setAttribute('aria-label', '复制这段代码');
            btn.addEventListener('click', function () {
                copyText(pre.textContent.replace(/^\n+/, '').replace(/\s+$/, ''), btn);
            });
            wrap.appendChild(btn);
        });
    }

    // ---------- 目录与相邻笔记 ----------

    function buildToc() {
        if (!dom || !dom.body || !dom.toc) return;
        var heads = dom.body.querySelectorAll('h1, h2, h3, h4');
        dom.toclist.innerHTML = '';
        var n = 0;
        Array.prototype.forEach.call(heads, function (h) {
            var text = String(h.textContent || '').replace(/\s+/g, ' ').trim();
            if (!text) return;
            // 跳过代码块或引用里的标题，只收正文结构化标题
            if (h.closest && h.closest('pre, blockquote')) return;
            n++;
            if (!h.id) h.id = 'note-h-' + n;
            var li = document.createElement('li');
            li.className = 'note-toc-item lv-' + h.tagName.toLowerCase();
            var a = document.createElement('a');
            a.href = '#' + h.id;
            a.setAttribute('data-toc-id', h.id);
            a.textContent = text;
            li.appendChild(a);
            dom.toclist.appendChild(li);
        });
        if (!n) {
            dom.toc.hidden = true;
            return;
        }
        dom.toc.hidden = false;
        dom.tocsum.textContent = '目录（' + n + '）';
        dom.toc.open = n >= 4;
    }

    // ---------- 打开 / 关闭 ----------

    function open(note, opts) {
        var d = ensureDom();
        if (!isOpen()) {
            prevTitle = document.title;
            lastFocused = document.activeElement;
        }
        current = note || {};
        linkUrl = (opts && opts.linkUrl) || '';
        closeCb = (opts && opts.onClose) || null;
        d.link.hidden = !linkUrl;
        syncFontFromStore();
        syncWidthFromStore();

        d.meta.textContent = current.meta || '';
        d.title.textContent = current.title || '无标题';
        if (current.title) document.title = current.title + ' · bxd.info';
        if (current.html) {
            d.body.innerHTML = current.html;
        } else {
            d.body.textContent = '（暂无正文）';
        }
        decorateCodeBlocks(d.body);
        buildToc();

        d.root.hidden = false;
        document.body.style.overflow = 'hidden';
        d.body.scrollTop = 0;
        prepare();
        d.close.focus();

        if (opts && typeof opts.onOpen === 'function') opts.onOpen(d.body);
    }

    // 先开浮层、正文随后异步取回来时用这个填。
    // 浮层已经关了就什么也不做，免得晚到的响应写进下一篇文章。
    function setBody(html, after) {
        if (!isOpen()) return;
        dom.body.innerHTML = html || '（暂无正文）';
        decorateCodeBlocks(dom.body);
        buildToc();
        dom.body.scrollTop = 0;
        prepare();
        if (typeof after === 'function') after(dom.body);
    }

    // 正文之后的附加区：相关笔记、反向引用等，由页面拼好 HTML 传进来。
    // 放在正文容器末尾一起滚动，不参与朗读、复制全文与 Markdown 导出。
    function setExtras(html) {
        if (!dom || !dom.body) return;
        var old = dom.body.querySelector('.note-extras');
        if (old && old.parentNode) old.parentNode.removeChild(old);
        if (!html) return;
        var box = document.createElement('div');
        box.className = 'note-extras';
        box.innerHTML = html;
        dom.body.appendChild(box);
    }

    function close() {
        if (!isOpen()) return;
        stop();
        if (dom) {
            dom.root.hidden = true;
            document.body.style.overflow = '';
            dom.body.innerHTML = '';
        }
        current = null;
        linkUrl = '';
        if (dom) {
            if (dom.toc) dom.toc.hidden = true;
        }
        if (prevTitle !== null) {
            document.title = prevTitle;
            prevTitle = null;
        }
        var back = lastFocused;
        lastFocused = null;
        if (back && typeof back.focus === 'function' && document.contains(back)) {
            try { back.focus(); } catch (err) { /* 元素已不可聚焦，忽略 */ }
        }
        // 页面在这里把地址栏的 ?note= 去掉；先取出来再清，避免回调里又开一篇
        var cb = closeCb;
        closeCb = null;
        if (typeof cb === 'function') cb();
    }

    // 焦点留在浮层卡片里：Tab 到最后一项时绕回第一项（Shift+Tab 反之）
    function trapFocus(e) {
        if (!dom) return;
        var card = dom.root.querySelector('.heat-modal-card');
        if (!card) return;
        var nodes = card.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        var list = [];
        Array.prototype.forEach.call(nodes, function (el) {
            if (el.disabled || el.hidden) return;
            if (!el.getClientRects().length) return;
            list.push(el);
        });
        if (!list.length) { e.preventDefault(); return; }
        var first = list[0];
        var last = list[list.length - 1];
        var active = document.activeElement;
        if (e.shiftKey) {
            if (active === first || !card.contains(active)) {
                e.preventDefault();
                last.focus();
            }
        } else if (active === last || !card.contains(active)) {
            e.preventDefault();
            first.focus();
        }
    }

    function isOpen() {
        return !!(dom && !dom.root.hidden);
    }

    // ---------- 关键词高亮 ----------
    // 从搜索点进来时把命中的词标出来，打开就跳到第一处。
    // 必须在分句之后做：先高亮会把句子切断，朗读会跟着断。

    function escapeReg(s) {
        return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function clearMarks() {
        var old = dom.body.querySelectorAll('mark.kw-hit');
        Array.prototype.forEach.call(old, function (m) {
            var parent = m.parentNode;
            if (!parent) return;
            parent.replaceChild(document.createTextNode(m.textContent), m);
            parent.normalize();
        });
    }

    function renderHighlight() {
        if (!dom || !dom.body) return;
        clearMarks();
        hits = [];
        hitIndex = -1;

        var kw = (current && current.keyword) || '';
        if (!kw) {
            if (dom.kwnav) dom.kwnav.hidden = true;
            return;
        }

        var re = new RegExp(escapeReg(kw), 'gi');
        var walker = document.createTreeWalker(dom.body, NodeFilter.SHOW_TEXT, null, false);
        var nodes = [];
        var n;
        while ((n = walker.nextNode())) nodes.push(n);

        nodes.forEach(function (node) {
            var text = node.nodeValue;
            if (!text) return;
            re.lastIndex = 0;
            if (!re.test(text)) return;

            var frag = document.createDocumentFragment();
            var last = 0;
            var m;
            re.lastIndex = 0;
            while ((m = re.exec(text)) !== null) {
                if (!m[0]) { re.lastIndex++; continue; }
                if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
                var mk = document.createElement('mark');
                mk.className = 'kw-hit';
                mk.textContent = m[0];
                frag.appendChild(mk);
                last = m.index + m[0].length;
            }
            if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
            if (node.parentNode) node.parentNode.replaceChild(frag, node);
        });

        hits = Array.prototype.slice.call(dom.body.querySelectorAll('mark.kw-hit'));
        if (!hits.length) {
            if (dom.kwnav) dom.kwnav.hidden = true;
            return;
        }

        dom.kwnav.hidden = false;
        scrollToHit(0);
    }

    function scrollToHit(i) {
        if (!hits.length) return;
        hitIndex = ((i % hits.length) + hits.length) % hits.length;
        Array.prototype.forEach.call(hits, function (el) { el.classList.remove('kw-cur'); });
        var el = hits[hitIndex];
        el.classList.add('kw-cur');
        dom.kwcount.textContent = (hitIndex + 1) + ' / ' + hits.length;
        try {
            el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        } catch (e) {
            el.scrollIntoView();
        }
    }

    // ---------- 朗读 ----------

    function canSpeak() {
        return !!synth && typeof window.SpeechSynthesisUtterance === 'function';
    }

    // 纯英文片段才算可读句子
    function speakable(text) {
        var s = String(text || '');
        if (!s.trim()) return false;
        if (CJK.test(s)) return false;
        return /[A-Za-z]/.test(s);
    }

    function lastWord(t) {
        var m = String(t || '').match(/([A-Za-z][A-Za-z.]*)[.!?]+$/);
        return m ? m[1] : '';
    }

    // 按 . ! ? 断句，标点留在句尾；小数点、缩写不断
    function splitSentences(text) {
        var s = String(text || '');
        var out = [];
        var buf = '';
        for (var i = 0; i < s.length; i++) {
            var ch = s.charAt(i);
            buf += ch;
            if (ch !== '.' && ch !== '!' && ch !== '?') continue;
            var next = s.charAt(i + 1);
            if (ch === '.') {
                if (/[0-9]/.test(next)) continue;                          // 3.5
                if (/^[A-Za-z]\./.test(s.slice(i + 1, i + 3))) continue;    // U.S.
                if (ABBR.test(lastWord(buf))) continue;                    // Mr. / Dr.
            }
            if (next && !/[\s"'”’)\]]/.test(next)) continue;                // a.b 不断
            out.push(buf);
            buf = '';
        }
        if (buf.trim()) out.push(buf);
        return out;
    }

    // 把正文文本节点按句包成 span，原有加粗、链接等标签都保留
    function wrapSentences(root) {
        items = [];
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
        var nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);

        nodes.forEach(function (node) {
            var parent = node.parentNode;
            if (!parent) return;
            var tag = String(parent.nodeName || '').toLowerCase();
            if (tag === 'script' || tag === 'style') return;
            if (parent.closest && parent.closest('pre, code, a, .note-extras, .note-inner-link')) return;
            var raw = node.nodeValue;
            if (!raw || !raw.trim()) return;

            var frag = document.createDocumentFragment();
            splitSentences(raw).forEach(function (piece) {
                if (!speakable(piece)) {
                    frag.appendChild(document.createTextNode(piece));
                    return;
                }
                var sp = document.createElement('span');
                sp.className = 'tts-s';
                sp.textContent = piece;
                sp.setAttribute('role', 'button');
                sp.setAttribute('tabindex', '0');
                sp.title = '点击朗读这句';
                sp.addEventListener('click', function () { speakOne(sp); });
                sp.addEventListener('keydown', function (e) {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        speakOne(sp);
                    }
                });
                frag.appendChild(sp);
            });
            parent.replaceChild(frag, node);
        });

        items = Array.prototype.slice.call(root.querySelectorAll('.tts-s'));
        return items.length;
    }

    function clearHighlight() {
        for (var i = 0; i < items.length; i++) items[i].classList.remove('is-on');
    }

    // 只让正文容器滚动，别把整页带动
    function scrollToSen(el) {
        if (!el || !dom) return;
        var box = dom.body;
        var br = box.getBoundingClientRect();
        var er = el.getBoundingClientRect();
        if (er.top < br.top + 6 || er.bottom > br.bottom - 6) {
            box.scrollTop += (er.top - br.top) - box.clientHeight * 0.3;
        }
    }

    function pickVoice() {
        if (!synth || !synth.getVoices) return null;
        var list = synth.getVoices() || [];
        if (!list.length) return null;
        var norm = function (x) { return String(x || '').replace('_', '-').toLowerCase(); };
        var want = norm(accent);
        var pool = list.filter(function (v) { return norm(v.lang).indexOf(want) === 0; });
        if (!pool.length) pool = list.filter(function (v) { return norm(v.lang).indexOf('en') === 0; });
        if (!pool.length) pool = list;
        for (var i = 0; i < pool.length; i++) {
            if (/natural|neural|online/i.test(pool[i].name || '')) return pool[i];
        }
        return pool[0];
    }

    function buildUtt(text) {
        // 正文里常有 &nbsp;，念之前统一成普通空格，避免单词黏在一起
        var plain = String(text || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
        var u = new SpeechSynthesisUtterance(plain);
        u.lang = accent;
        u.rate = rate;
        u.pitch = 1;
        var v = pickVoice();
        if (v) u.voice = v;
        return u;
    }

    function syncBtn() {
        if (!dom || !dom.play) return;
        dom.play.textContent = playing ? '■ 停止' : '▶ 朗读';
        dom.play.classList.toggle('is-playing', playing);
        dom.play.setAttribute('aria-pressed', playing ? 'true' : 'false');
    }

    // 静默停：只停声音，不动按钮状态
    function halt() {
        token++;
        try { if (synth) synth.cancel(); } catch (e) {}
        clearHighlight();
    }

    function stop() {
        halt();
        playing = false;
        syncBtn();
    }

    function speakAt(i, my) {
        if (my !== token) return;
        if (i >= items.length) {
            playing = false;
            syncBtn();
            return;
        }
        var el = items[i];
        clearHighlight();
        el.classList.add('is-on');
        scrollToSen(el);

        var u = buildUtt(el.textContent);
        var step = function () {
            if (my !== token) return;
            el.classList.remove('is-on');
            setTimeout(function () {
                if (my === token) speakAt(i + 1, my);
            }, 45);
        };
        u.onend = step;
        u.onerror = step;
        synth.speak(u);
    }

    // 整篇连读：一句接一句，边读边高亮
    function playFrom(startIndex) {
        if (!canSpeak() || !items.length) return;
        halt();
        var my = token;
        playing = true;
        syncBtn();
        var from = (typeof startIndex === 'number' && startIndex >= 0) ? startIndex : 0;
        // 部分浏览器 cancel 后立刻 speak 会失效，隔一拍再开口
        setTimeout(function () {
            if (my === token) speakAt(from, my);
        }, 60);
    }

    // 点单句：只读这一句，读完就停
    function speakOne(el) {
        if (!canSpeak()) return;
        if (!el || items.indexOf(el) < 0) return;
        halt();
        var my = token;
        playing = true;
        syncBtn();
        el.classList.add('is-on');
        scrollToSen(el);

        var u = buildUtt(el.textContent);
        var done = function () {
            if (my !== token) return;
            el.classList.remove('is-on');
            playing = false;
            syncBtn();
        };
        u.onend = done;
        u.onerror = done;
        setTimeout(function () {
            if (my === token) synth.speak(u);
        }, 40);
    }

    function currentIndex() {
        for (var i = 0; i < items.length; i++) {
            if (items[i].classList.contains('is-on')) return i;
        }
        return 0;
    }

    // 换一篇笔记时重新分句，有可读句子才显示朗读条；分完再标高亮
    function prepare() {
        if (!dom || !dom.bar) return;
        stop();
        items = [];
        var spoken = 0;
        if (canSpeak() && dom.body) {
            spoken = wrapSentences(dom.body);
        }
        dom.bar.hidden = spoken === 0;
        syncBtn();
        renderHighlight();
    }

    window.NoteModal = {
        open: open,
        setBody: setBody,
        setExtras: setExtras,
        close: close,
        isOpen: isOpen,
        body: function () { return dom ? dom.body : null; }
    };
})();
