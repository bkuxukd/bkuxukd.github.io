    (function () {
        'use strict';

        // ===== 共用音频上下文：三个组件共享一个，省资源也避开浏览器的并发限制 =====
        var AC = null;
        var noiseBuf = null;

        // 全局声音控制
        var masterState = { vol: 80, muted: false };
        try {
            var savedMaster = JSON.parse(localStorage.getItem('bxd.master.v1') || 'null');
            if (savedMaster && typeof savedMaster === 'object') {
                var mv = parseInt(savedMaster.vol, 10);
                if (!isNaN(mv)) masterState.vol = Math.min(100, Math.max(0, mv));
                masterState.muted = !!savedMaster.muted;
            }
        } catch (e) {}
        var MASTER = null;
        var masterListeners = [];

        function onMasterChange(fn) {
            if (typeof fn === 'function') masterListeners.push(fn);
        }
        function notifyMasterChange() {
            var level = masterLevel();
            for (var i = 0; i < masterListeners.length; i++) {
                try { masterListeners[i](level, masterState.muted); } catch (e) {}
            }
        }

        function masterLevel() {
            return masterState.muted ? 0 : masterState.vol / 100;
        }
        function masterOut(c) {
            if (!MASTER) {
                MASTER = c.createGain();
                MASTER.gain.value = masterLevel();
                MASTER.connect(c.destination);
            }
            return MASTER;
        }
        function applyMasterGain() {
            if (!MASTER) return;
            try {
                var c = audioCtx();
                MASTER.gain.setTargetAtTime(masterLevel(), c.currentTime, 0.012);
            } catch (e) {
                MASTER.gain.value = masterLevel();
            }
        }
        function saveMaster() {
            try { localStorage.setItem('bxd.master.v1', JSON.stringify(masterState)); } catch (e) {}
        }

        function audioCtx() {
            if (!AC) {
                var Ctor = window.AudioContext || window.webkitAudioContext;
                AC = new Ctor();
                masterOut(AC);
            }
            if (AC.state === 'suspended') AC.resume();
            return AC;
        }

        // ===== Tap 测速：各工具共用 =====
        function bindTapBpm(btn, input, min, max, onSet) {
            if (!btn || !input) return;
            var taps = [];
            var label = btn.textContent || 'Tap 测速';
            var idleTimer = 0;
            var resetTimer = 0;
            function resetLabel() {
                btn.textContent = label;
            }
            btn.addEventListener('click', function () {
                var now = performance.now();
                if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
                taps.push(now);
                if (taps.length > 6) taps.shift();
                if (taps.length < 2) {
                    btn.textContent = 'Tap…';
                    clearTimeout(idleTimer);
                    idleTimer = setTimeout(function () {
                        if (taps.length < 2) {
                            taps = [];
                            resetLabel();
                        }
                    }, 2000);
                    return;
                }
                var sum = 0;
                for (var i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
                var v = Math.round(60000 / (sum / (taps.length - 1)));
                v = Math.max(min, Math.min(max, v));
                input.value = String(v);
                if (typeof onSet === 'function') onSet(v);
                btn.textContent = 'Tap ' + v;
                clearTimeout(resetTimer);
                resetTimer = setTimeout(resetLabel, 1600);
            });
        }

        (function initMasterUI() {
            var volEl = document.getElementById('masterVol');
            var valEl = document.getElementById('masterVolVal');
            var muteEl = document.getElementById('masterMute');
            if (!volEl || !valEl || !muteEl) return;
            function sync() {
                volEl.value = String(masterState.vol);
                valEl.textContent = masterState.muted ? '静音' : masterState.vol + '%';
                muteEl.textContent = masterState.muted ? '取消静音' : '静音';
                muteEl.setAttribute('aria-pressed', masterState.muted ? 'true' : 'false');
                applyMasterGain();
                notifyMasterChange();
            }
            volEl.addEventListener('input', function () {
                masterState.vol = Math.min(100, Math.max(0, parseInt(volEl.value, 10) || 0));
                saveMaster();
                sync();
            });
            muteEl.addEventListener('click', function () {
                masterState.muted = !masterState.muted;
                saveMaster();
                sync();
                muteEl.blur();
            });
            sync();
        })();

        // iOS Safari / 微信内置浏览器：手势时再尝试解锁音频
        document.addEventListener('pointerdown', function () {
            if (AC && AC.state === 'suspended') {
                try { AC.resume(); } catch (e) {}
            }
        }, true);

        function noiseBuffer(c) {
            if (!noiseBuf) {
                var len = Math.floor(c.sampleRate * 2);
                noiseBuf = c.createBuffer(1, len, c.sampleRate);
                var data = noiseBuf.getChannelData(0);
                for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
            }
            return noiseBuf;
        }

        function noiseSource(c) {
            var src = c.createBufferSource();
            src.buffer = noiseBuffer(c);
            return src;
        }

        function env(c, gain, t, attack, release) {
            var g = c.createGain();
            g.gain.setValueAtTime(0, t);
            g.gain.linearRampToValueAtTime(gain, t + attack);
            g.gain.exponentialRampToValueAtTime(0.0001, t + attack + release);
            return g;
        }

        // 通用发声：一串 MIDI 音，step 为 0 时齐奏，大于 0 时依次扫过
        function blip(c, midis, start, dur, step, gain) {
            midis.forEach(function (m, i) {
                var o = c.createOscillator();
                var g = c.createGain();
                var t = start + i * (step || 0);
                var amp = gain || 0.16;
                o.type = 'triangle';
                o.frequency.value = 440 * Math.pow(2, (m - 69) / 12);
                g.gain.setValueAtTime(0, t);
                g.gain.linearRampToValueAtTime(amp, t + 0.016);
                g.gain.setValueAtTime(amp, t + Math.max(0.06, dur - 0.09));
                g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
                o.connect(g);
                g.connect(masterOut(c));
                o.start(t);
                o.stop(t + dur + 0.03);
            });
        }

        // 拨弦音色：三角波打底 + 锯齿给点毛刺，低通过掉刺耳的高频，快起慢落
        function pluck(c, midi, t, gain) {
            var f = 440 * Math.pow(2, (midi - 69) / 12);
            var o1 = c.createOscillator();
            var o2 = c.createOscillator();
            var lp = c.createBiquadFilter();
            var g = c.createGain();
            var amp = gain || 0.1;

            o1.type = 'triangle';
            o2.type = 'sawtooth';
            o1.frequency.value = f;
            o2.frequency.value = f * 1.003;
            lp.type = 'lowpass';
            lp.frequency.value = 2400;
            lp.Q.value = 0.7;

            g.gain.setValueAtTime(0, t);
            g.gain.linearRampToValueAtTime(amp, t + 0.006);
            g.gain.exponentialRampToValueAtTime(0.0001, t + 1.15);

            o1.connect(lp);
            o2.connect(lp);
            lp.connect(g);
            g.connect(masterOut(c));
            o1.start(t);
            o2.start(t);
            o1.stop(t + 1.2);
            o2.stop(t + 1.2);
        }

        // ===================================================================
        // 本机状态记忆：整页共用一份 localStorage，读写失败时静默降级
        // ===================================================================
        var WState = (function () {
            var KEY = 'bxd.widget.v1';
            var data = {};
            try {
                data = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
            } catch (e) { data = {}; }
            function save() {
                try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* 忽略配额或隐私模式报错 */ }
            }
            return {
                get: function (section) { return data[section]; },
                set: function (section, value) {
                    data[section] = value;
                    save();
                }
            };
        })();

        // ===================================================================
        // 练习时屏幕常亮：各工具按需登记，全部停下后释放
        // ===================================================================
        function wakeOn(key) {
            if (window.BxdWake) window.BxdWake.add(key);
        }
        function wakeOff(key) {
            if (window.BxdWake) window.BxdWake.remove(key);
        }

        // ===================================================================
        // 练习记录总览（本机存储）：今日练习次数、今日正确率、连续练习天数
        // ===================================================================
        var Practice = (function () {
            var KEY = 'bxd.practice.v1';
            var MAX_DAYS = 90;
            var data = { days: {} };
            var lastTouch = {};
            var TOUCH_GAP = 10 * 60 * 1000;

            try {
                var raw = JSON.parse(localStorage.getItem(KEY) || 'null');
                if (raw && typeof raw === 'object' && raw.days && typeof raw.days === 'object') {
                    data = raw;
                }
            } catch (e) {}

            function pad(n) { return n < 10 ? '0' + n : '' + n; }
            function dayKey(d) {
                d = d || new Date();
                return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
            }
            function shiftDay(key, delta) {
                var p = key.split('-');
                var d = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
                d.setDate(d.getDate() + delta);
                return d;
            }
            function save() {
                var keys = Object.keys(data.days || {}).sort();
                if (keys.length > MAX_DAYS) {
                    var keep = keys.slice(keys.length - MAX_DAYS);
                    var next = {};
                    keep.forEach(function (k) { next[k] = data.days[k]; });
                    data.days = next;
                }
                try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) {}
            }
            function ensureDay() {
                var k = dayKey();
                if (!data.days[k] || typeof data.days[k] !== 'object') {
                    data.days[k] = { count: 0, total: 0, correct: 0, tools: {} };
                }
                var day = data.days[k];
                if (typeof day.count !== 'number') day.count = 0;
                if (typeof day.total !== 'number') day.total = 0;
                if (typeof day.correct !== 'number') day.correct = 0;
                if (!day.tools || typeof day.tools !== 'object') day.tools = {};
                return day;
            }
            function hasPractice(day) {
                return !!(day && ((day.count || 0) > 0 || (day.total || 0) > 0));
            }
            function summary() {
                var today = data.days[dayKey()] || null;
                var count = today ? (today.count || 0) : 0;
                var total = today ? (today.total || 0) : 0;
                var correct = today ? (today.correct || 0) : 0;
                var acc = total > 0 ? Math.round(correct / total * 100) : null;

                var cursor = new Date();
                if (!hasPractice(today)) cursor.setDate(cursor.getDate() - 1);
                var streak = 0;
                var guard = 0;
                while (guard < 3660) {
                    guard++;
                    var d = data.days[dayKey(cursor)];
                    if (!hasPractice(d)) break;
                    streak++;
                    cursor.setDate(cursor.getDate() - 1);
                }
                return { count: count, total: total, correct: correct, acc: acc, streak: streak };
            }
            function paint() {
                var s = summary();
                var c = document.getElementById('poCount');
                var a = document.getElementById('poAcc');
                var st = document.getElementById('poStreak');
                if (c) c.textContent = String(s.count);
                if (a) a.textContent = s.acc === null ? '—' : (s.acc + '%');
                if (st) st.textContent = String(s.streak);
            }

            var clearBtn = document.getElementById('poClear');
            if (clearBtn) {
                clearBtn.addEventListener('click', function () {
                    if (!window.confirm('清空本机的练习统计？今日次数、正确率和连续天数都会归零。')) return;
                    data = { days: {} };
                    lastTouch = {};
                    save();
                    paint();
                });
            }
            paint();

            return {
                touch: function (tool) {
                    var now = Date.now();
                    if (lastTouch[tool] && now - lastTouch[tool] < TOUCH_GAP) return;
                    lastTouch[tool] = now;
                    var day = ensureDay();
                    day.count++;
                    day.tools[tool] = (day.tools[tool] || 0) + 1;
                    save();
                    paint();
                },
                answer: function (tool, ok) {
                    var day = ensureDay();
                    day.total++;
                    if (ok) day.correct++;
                    save();
                    paint();
                },
                summary: summary,
                paint: paint
            };
        })();
        function practiceTouch(tool) { Practice.touch(tool); }
        function practiceAnswer(tool, ok) { Practice.answer(tool, !!ok); }

        // ===================================================================
        // 设置与收藏备份：跨电脑迁移 Widget 偏好、主题、收藏、练习记录
        // ===================================================================
        (function initBackup() {
            var KEYS = [
                'bxd.widget.v1', 'bxd.master.v1', 'theme', 'noteFontScale',
                'bxd.noteModal.width',
                'bxd.notes.favs.v1', 'bxd.notes.sort', 'bxd.practice.v1',
                'bxd.tabs.meta.v1', 'bxd.prog.saved.v1'
            ];
            var exportBtn = document.getElementById('widgetExportBtn');
            var importFile = document.getElementById('widgetImportFile');
            var msgEl = document.getElementById('widgetBackupMsg');
            function say(msg, kind) {
                if (!msgEl) return;
                msgEl.textContent = msg || '';
                msgEl.className = 'backup-msg' + (kind ? ' ' + kind : '');
            }
            if (exportBtn) {
                exportBtn.addEventListener('click', function () {
                    var payload = {
                        app: 'bxd.info',
                        kind: 'widget-backup',
                        version: 1,
                        exportedAt: new Date().toISOString(),
                        data: {}
                    };
                    var n = 0;
                    KEYS.forEach(function (k) {
                        try {
                            var v = localStorage.getItem(k);
                            if (v !== null) { payload.data[k] = v; n++; }
                        } catch (e) {}
                    });
                    try {
                        var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
                        var url = URL.createObjectURL(blob);
                        var a = document.createElement('a');
                        var d = new Date();
                        var stamp = d.getFullYear() + (d.getMonth() < 9 ? '0' : '') + (d.getMonth() + 1) + (d.getDate() < 10 ? '0' : '') + d.getDate();
                        a.href = url;
                        a.download = 'bxd-backup-' + stamp + '.json';
                        document.body.appendChild(a);
                        a.click();
                        document.body.removeChild(a);
                        setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
                        say('已导出 ' + n + ' 项设置', 'ok');
                    } catch (e) {
                        say('导出失败：浏览器不支持下载', 'err');
                    }
                });
            }
            if (importFile) {
                importFile.addEventListener('change', function () {
                    var file = importFile.files && importFile.files[0];
                    if (!file) return;
                    var reader = new FileReader();
                    reader.onload = function () {
                        try {
                            var obj = JSON.parse(String(reader.result || ''));
                            if (!obj || obj.app !== 'bxd.info' || obj.kind !== 'widget-backup' || !obj.data || typeof obj.data !== 'object') {
                                throw new Error('bad format');
                            }
                            var n = 0;
                            KEYS.forEach(function (k) {
                                if (Object.prototype.hasOwnProperty.call(obj.data, k) && typeof obj.data[k] === 'string') {
                                    try { localStorage.setItem(k, obj.data[k]); n++; } catch (e) {}
                                }
                            });
                            if (!n) {
                                say('备份里没有可导入的设置项', 'err');
                                importFile.value = '';
                                return;
                            }
                            say('已导入 ' + n + ' 项设置，正在刷新…', 'ok');
                            setTimeout(function () { location.reload(); }, 600);
                        } catch (e) {
                            say('导入失败：不是有效的备份文件', 'err');
                        }
                        importFile.value = '';
                    };
                    reader.onerror = function () {
                        say('导入失败：文件读不出来', 'err');
                        importFile.value = '';
                    };
                    reader.readAsText(file, 'utf-8');
                });
            }
        })();

        // ===================================================================
        // 一、鼓机
        // ===================================================================
        var drumsApi = (function initDrums() {
            var TRACKS = [
                { id: 'pedal',  label: '踩镲（带踏板）', short: '踩镲' },
                { id: 'midtom', label: '中鼓', short: '中鼓' },
                { id: 'floor',  label: '落地鼓', short: '落地鼓' },
                { id: 'ride',   label: '节奏镲', short: '节奏镲' },
                { id: 'hat',    label: '高帽镲', short: '高帽镲' },
                { id: 'snare',  label: '军鼓', short: '军鼓' },
                { id: 'kick',   label: '底鼓', short: '底鼓' }
            ];

            var sig = { num: 4, den: 4 };
            var STEPS = 16;
            var PER_BEAT = 4;

            var grid = document.getElementById('drumGrid');
            var mixStrip = document.getElementById('drumMixStrip');
            var drumMq = window.matchMedia ? window.matchMedia('(max-width: 640px)') : { matches: false };
            var playBtn = document.getElementById('drumPlay');
            var bpmInput = document.getElementById('drumBpm');
            var sigSelect = document.getElementById('drumSig');
            var presetSelect = document.getElementById('drumPreset');
            var clearBtn = document.getElementById('drumClear');
            var meterInfo = document.getElementById('drumMeter');

            function isNarrowGrid() {
                return !!drumMq.matches;
            }

            var pattern = {};
            TRACKS.forEach(function (t) { pattern[t.id] = {}; });

            var padEls = {};
            var headEls = [];
            var mix = {};
            var muteEls = {};
            var volEls = {};
            TRACKS.forEach(function (t) { mix[t.id] = { mute: false, vol: 1 }; });

            function saveDrums() {
                var pat = {};
                TRACKS.forEach(function (t) {
                    var arr = [];
                    for (var s = 0; s < STEPS; s++) if (pattern[t.id][s]) arr.push(s);
                    pat[t.id] = arr;
                });
                var tracks = {};
                TRACKS.forEach(function (t) {
                    tracks[t.id] = { mute: !!mix[t.id].mute, vol: mix[t.id].vol };
                });
                WState.set('drums', {
                    bpm: Math.min(220, Math.max(40, parseInt(bpmInput.value, 10) || 90)),
                    sig: sigSelect.value,
                    preset: presetSelect.value,
                    pattern: pat,
                    tracks: tracks
                });
            }

            function syncMix(trackId) {
                var m = mix[trackId];
                var btn = muteEls[trackId];
                var sl = volEls[trackId];
                if (btn) {
                    btn.classList.toggle('is-muted', !!m.mute);
                    btn.setAttribute('aria-pressed', m.mute ? 'true' : 'false');
                }
                if (sl) sl.value = String(Math.round(m.vol * 100));
            }

            // 拖动涂画：按下确定涂/擦方向，划过其它格子时保持同一方向
            var drag = null;

            function padFromTarget(target) {
                var el = target && target.closest ? target.closest('.drum-pad') : null;
                return (el && grid.contains(el)) ? el : null;
            }

            function applyDragToPad(pad) {
                var trackId = pad.dataset.track;
                var step = parseInt(pad.dataset.step, 10);
                if (!trackId || isNaN(step)) return;
                if (!!pattern[trackId][step] === drag.value) return;
                setPad(trackId, step, drag.value);
                if (drag.value && !playing) hit(trackId, audioCtx().currentTime + 0.01);
            }

            function recalcMeter() {
                PER_BEAT = 16 / sig.den;
                STEPS = sig.num * PER_BEAT;
                meterInfo.textContent = STEPS + ' 格 / 小节';
            }

            // 预设用「第几拍 + 拍内第几格」描述，任何拍号都成立
            var PRESETS = {
                rock: {
                    kick:  [[0, 0], [2, 0]],
                    snare: [[1, 0], [3, 0]],
                    hat:   [[0, 0], [0, 2], [1, 0], [1, 2], [2, 0], [2, 2], [3, 0], [3, 2]]
                },
                shuffle: {
                    kick:  [[0, 0], [2, 0], [2, 2]],
                    snare: [[1, 0], [3, 0]],
                    hat:   [[0, 0], [0, 3], [1, 2], [2, 0], [2, 3], [3, 2]]
                },
                four: {
                    kick:  [[0, 0], [1, 2], [2, 0]],
                    snare: [[1, 0], [3, 0]],
                    hat:   [[0, 0], [0, 2], [1, 0], [1, 2], [2, 0], [2, 2], [3, 0], [3, 2]],
                    ride:  [[0, 0], [2, 0]]
                },
                half: {
                    kick:  [[0, 0]],
                    snare: [[2, 0]],
                    hat:   [[0, 0], [1, 0], [2, 0], [3, 0]],
                    pedal: [[0, 2], [1, 2], [2, 2], [3, 2]]
                }
            };

            function buildGrid() {
                var mobile = isNarrowGrid();
                grid.innerHTML = '';
                mixStrip.innerHTML = '';
                mixStrip.classList.toggle('is-on', mobile);
                grid.classList.toggle('is-mobile', mobile);
                headEls = [];
                padEls = {};
                muteEls = {};
                volEls = {};
                TRACKS.forEach(function (t) { padEls[t.id] = []; });

                function makePad(t, tIdx, s) {
                    var beatStart = s % PER_BEAT === 0;
                    var pad = document.createElement('button');
                    pad.type = 'button';
                    pad.className = 'drum-pad' + (beatStart ? ' is-beat' : '') + (beatStart && s > 0 ? ' drum-beat-gap' : '');
                    pad.setAttribute('aria-label', t.label + ' 第 ' + (s + 1) + ' 格');
                    pad.setAttribute('aria-pressed', pattern[t.id][s] ? 'true' : 'false');
                    pad.dataset.track = t.id;
                    pad.dataset.step = String(s);
                    pad.addEventListener('click', function (e) {
                        // 鼠标/触摸已在 pointerdown 处理，这里只接键盘或辅助技术触发的 click
                        if (e.detail !== 0) return;
                        var on = toggle(t.id, s);
                        if (on && !playing) hit(t.id, audioCtx().currentTime + 0.01);
                    });
                    pad.addEventListener('keydown', function (e) {
                        var narrow = isNarrowGrid();
                        var ds = 0, dt = 0;
                        if (e.key === 'ArrowLeft') { if (narrow) dt = -1; else ds = -1; }
                        else if (e.key === 'ArrowRight') { if (narrow) dt = 1; else ds = 1; }
                        else if (e.key === 'ArrowUp') { if (narrow) ds = -1; else dt = -1; }
                        else if (e.key === 'ArrowDown') { if (narrow) ds = 1; else dt = 1; }
                        else return;
                        e.preventDefault();
                        var ns = s + ds;
                        var nt = tIdx + dt;
                        if (ns < 0) ns = 0;
                        if (ns >= STEPS) ns = STEPS - 1;
                        if (nt < 0) nt = 0;
                        if (nt >= TRACKS.length) nt = TRACKS.length - 1;
                        var nextId = TRACKS[nt].id;
                        if (padEls[nextId] && padEls[nextId][ns]) padEls[nextId][ns].focus();
                    });
                    padEls[t.id][s] = pad;
                    return pad;
                }

                function makeMix(t) {
                    var box = document.createElement('div');
                    box.className = 'drum-mix' + (mobile ? ' drum-mix-item' : '');
                    if (mobile) {
                        var nm = document.createElement('span');
                        nm.className = 'drum-mix-name';
                        nm.textContent = t.short || t.label;
                        box.appendChild(nm);
                    }
                    var mBtn = document.createElement('button');
                    mBtn.type = 'button';
                    mBtn.className = 'drum-mute';
                    mBtn.textContent = 'M';
                    mBtn.title = '静音 ' + t.label;
                    mBtn.setAttribute('aria-label', t.label + ' 静音');
                    mBtn.setAttribute('aria-pressed', mix[t.id].mute ? 'true' : 'false');
                    mBtn.addEventListener('click', function () {
                        mix[t.id].mute = !mix[t.id].mute;
                        syncMix(t.id);
                        saveDrums();
                    });
                    var vol = document.createElement('input');
                    vol.type = 'range';
                    vol.className = 'drum-vol';
                    vol.min = '0';
                    vol.max = '100';
                    vol.step = '1';
                    vol.value = String(Math.round(mix[t.id].vol * 100));
                    vol.setAttribute('aria-label', t.label + ' 音量');
                    vol.addEventListener('input', function () {
                        mix[t.id].vol = parseInt(vol.value, 10) / 100;
                        saveDrums();
                    });
                    box.appendChild(mBtn);
                    box.appendChild(vol);
                    muteEls[t.id] = mBtn;
                    volEls[t.id] = vol;
                    syncMix(t.id);
                    return box;
                }

                if (mobile) {
                    // 竖排：行为时间步，列为音轨；混音区移到格子下方
                    grid.style.gridTemplateColumns = 'var(--step-label) repeat(' + TRACKS.length + ', minmax(0, 1fr))';
                    var corner = document.createElement('div');
                    corner.className = 'drum-header drum-corner';
                    corner.textContent = '拍';
                    grid.appendChild(corner);
                    TRACKS.forEach(function (t) {
                        var th = document.createElement('div');
                        th.className = 'drum-header drum-track-head';
                        th.textContent = t.short || t.label;
                        th.title = t.label;
                        grid.appendChild(th);
                    });
                    for (var s = 0; s < STEPS; s++) {
                        var beatStartM = s % PER_BEAT === 0;
                        var stepHead = document.createElement('div');
                        stepHead.className = 'drum-header drum-step-head' + (beatStartM ? ' is-beat' : '') + (beatStartM && s > 0 ? ' drum-beat-gap' : '');
                        if (beatStartM) stepHead.textContent = String(s / PER_BEAT + 1);
                        else if (PER_BEAT >= 4 && s % PER_BEAT === PER_BEAT / 2) stepHead.textContent = '&';
                        else stepHead.textContent = '·';
                        grid.appendChild(stepHead);
                        headEls.push(stepHead);
                        TRACKS.forEach(function (t, tIdx) {
                            grid.appendChild(makePad(t, tIdx, s));
                        });
                    }
                    TRACKS.forEach(function (t) { mixStrip.appendChild(makeMix(t)); });
                } else {
                    grid.style.gridTemplateColumns = 'var(--track-label) repeat(' + STEPS +
                        ', minmax(var(--pad-min), var(--pad-max))) var(--track-mix)';
                    var cornerD = document.createElement('div');
                    cornerD.className = 'drum-rowlabel';
                    grid.appendChild(cornerD);

                    for (var s2 = 0; s2 < STEPS; s2++) {
                        var head = document.createElement('div');
                        head.className = 'drum-header' + (s2 % PER_BEAT === 0 ? ' is-beat' : '');
                        head.textContent = s2 % PER_BEAT === 0 ? String(s2 / PER_BEAT + 1) : '';
                        grid.appendChild(head);
                        headEls.push(head);
                    }
                    var mixHead = document.createElement('div');
                    mixHead.className = 'drum-header';
                    mixHead.textContent = '混音';
                    grid.appendChild(mixHead);

                    TRACKS.forEach(function (t, tIdx) {
                        var label = document.createElement('div');
                        label.className = 'drum-rowlabel';
                        label.textContent = t.label;
                        label.title = t.label;
                        grid.appendChild(label);
                        for (var s3 = 0; s3 < STEPS; s3++) {
                            grid.appendChild(makePad(t, tIdx, s3));
                        }
                        grid.appendChild(makeMix(t));
                    });
                }

                repaint();
            }

            function setPad(trackId, step, on, silent) {
                if (!padEls[trackId] || !padEls[trackId][step]) return;
                if (on) pattern[trackId][step] = true;
                else delete pattern[trackId][step];
                var el = padEls[trackId][step];
                el.classList.toggle('is-on', !!on);
                el.setAttribute('aria-pressed', on ? 'true' : 'false');
                if (!silent) saveDrums();
            }

            function toggle(trackId, step) {
                var on = !pattern[trackId][step];
                setPad(trackId, step, on);
                return on;
            }

            function repaint() {
                TRACKS.forEach(function (t) {
                    for (var s = 0; s < STEPS; s++) {
                        var el = padEls[t.id][s];
                        if (el) {
                            el.classList.toggle('is-on', !!pattern[t.id][s]);
                            el.setAttribute('aria-pressed', pattern[t.id][s] ? 'true' : 'false');
                        }
                    }
                });
            }

            function applyPreset(name, skipSave) {
                TRACKS.forEach(function (t) { pattern[t.id] = {}; });
                var p = PRESETS[name] || {};
                Object.keys(p).forEach(function (trackId) {
                    p[trackId].forEach(function (pair) {
                        var beat = pair[0], offset = pair[1];
                        if (beat >= sig.num || offset >= PER_BEAT) return;
                        var step = beat * PER_BEAT + offset;
                        if (step < STEPS) pattern[trackId][step] = true;
                    });
                });
                repaint();
                if (!skipSave) saveDrums();
            }

            function clearAll() {
                TRACKS.forEach(function (t) { pattern[t.id] = {}; });
                repaint();
                saveDrums();
            }

            function changeMeter(value) {
                var parts = value.split('/');
                var wasPlaying = playing;
                if (wasPlaying) stop();

                sig = { num: parseInt(parts[0], 10), den: parseInt(parts[1], 10) };
                recalcMeter();

                TRACKS.forEach(function (t) {
                    Object.keys(pattern[t.id]).forEach(function (k) {
                        if (parseInt(k, 10) >= STEPS) delete pattern[t.id][k];
                    });
                });

                buildGrid();
                if (wasPlaying) start();
                saveDrums();
            }

            // ----- 鼓声合成 -----
            var synth = {
                kick: function (c, t, out) {
                    var o = c.createOscillator();
                    o.type = 'sine';
                    o.frequency.setValueAtTime(150, t);
                    o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
                    var g = env(c, 1, t, 0.002, 0.30);
                    o.connect(g); g.connect(out);
                    o.start(t); o.stop(t + 0.34);
                },
                snare: function (c, t, out) {
                    var n = noiseSource(c);
                    var bp = c.createBiquadFilter();
                    bp.type = 'bandpass';
                    bp.frequency.value = 1900;
                    bp.Q.value = 0.9;
                    var g1 = env(c, 0.9, t, 0.001, 0.18);
                    n.connect(bp); bp.connect(g1); g1.connect(out);
                    n.start(t); n.stop(t + 0.22);

                    var o = c.createOscillator();
                    o.type = 'triangle';
                    o.frequency.setValueAtTime(190, t);
                    var g2 = env(c, 0.35, t, 0.001, 0.09);
                    o.connect(g2); g2.connect(out);
                    o.start(t); o.stop(t + 0.12);
                },
                hat: function (c, t, out) {
                    var n = noiseSource(c);
                    var hp = c.createBiquadFilter();
                    hp.type = 'highpass';
                    hp.frequency.value = 7800;
                    var g = env(c, 0.42, t, 0.001, 0.055);
                    n.connect(hp); hp.connect(g); g.connect(out);
                    n.start(t); n.stop(t + 0.09);
                },
                pedal: function (c, t, out) {
                    var n = noiseSource(c);
                    var hp = c.createBiquadFilter();
                    hp.type = 'highpass';
                    hp.frequency.value = 6200;
                    var g = env(c, 0.3, t, 0.001, 0.10);
                    n.connect(hp); hp.connect(g); g.connect(out);
                    n.start(t); n.stop(t + 0.14);
                },
                ride: function (c, t, out) {
                    var n = noiseSource(c);
                    var hp = c.createBiquadFilter();
                    hp.type = 'highpass';
                    hp.frequency.value = 5200;
                    var g = env(c, 0.28, t, 0.001, 0.55);
                    n.connect(hp); hp.connect(g); g.connect(out);
                    n.start(t); n.stop(t + 0.6);

                    [430, 570].forEach(function (f) {
                        var o = c.createOscillator();
                        o.type = 'square';
                        o.frequency.value = f;
                        var og = env(c, 0.05, t, 0.001, 0.35);
                        o.connect(og); og.connect(out);
                        o.start(t); o.stop(t + 0.4);
                    });
                },
                floor: function (c, t, out) {
                    var o = c.createOscillator();
                    o.type = 'sine';
                    o.frequency.setValueAtTime(130, t);
                    o.frequency.exponentialRampToValueAtTime(78, t + 0.18);
                    var g = env(c, 0.9, t, 0.002, 0.32);
                    o.connect(g); g.connect(out);
                    o.start(t); o.stop(t + 0.36);
                },
                midtom: function (c, t, out) {
                    var o = c.createOscillator();
                    o.type = 'sine';
                    o.frequency.setValueAtTime(190, t);
                    o.frequency.exponentialRampToValueAtTime(120, t + 0.14);
                    var g = env(c, 0.8, t, 0.002, 0.22);
                    o.connect(g); g.connect(out);
                    o.start(t); o.stop(t + 0.26);

                    var n = noiseSource(c);
                    var bp = c.createBiquadFilter();
                    bp.type = 'bandpass';
                    bp.frequency.value = 900;
                    var ng = env(c, 0.12, t, 0.001, 0.08);
                    n.connect(bp); bp.connect(ng); ng.connect(out);
                    n.start(t); n.stop(t + 0.12);
                }
            };

            function hit(trackId, when) {
                var m = mix[trackId];
                if (m && (m.mute || m.vol <= 0)) return;
                var c = audioCtx();
                var fn = synth[trackId];
                if (!fn) return;
                var bus = c.createGain();
                bus.gain.value = m ? m.vol : 1;
                bus.connect(masterOut(c));
                fn(c, when, bus);
            }

            // ----- 调度器：look-ahead -----
            var playing = false;
            var timer = null;
            var nextTime = 0;
            var currentStep = 0;
            var queue = [];
            var rafId = null;

            function secondsPerStep() {
                var bpm = Math.min(220, Math.max(40, parseFloat(bpmInput.value) || 90));
                return 60 / bpm / 4;
            }

            function schedule() {
                var c = audioCtx();
                var ahead = 0.12;
                while (nextTime < c.currentTime + ahead) {
                    var step = currentStep;
                    TRACKS.forEach(function (t) {
                        if (pattern[t.id][step]) hit(t.id, nextTime);
                    });
                    queue.push({ step: step, time: nextTime });
                    nextTime += secondsPerStep();
                    currentStep = (currentStep + 1) % STEPS;
                }
            }

            function paintPlayhead() {
                if (!playing) return;
                var now = audioCtx().currentTime;
                var activeStep = -1;
                while (queue.length && queue[0].time <= now) {
                    activeStep = queue[0].step;
                    queue.shift();
                }
                if (activeStep >= 0) {
                    for (var s = 0; s < STEPS; s++) {
                        var on = s === activeStep;
                        if (headEls[s]) headEls[s].classList.toggle('is-now', on);
                        TRACKS.forEach(function (t) {
                            if (padEls[t.id][s]) padEls[t.id][s].classList.toggle('is-now', on);
                        });
                    }
                }
                rafId = requestAnimationFrame(paintPlayhead);
            }

            function start() {
                var c = audioCtx();
                wakeOn('drums');
                practiceTouch('drums');
                playing = true;
                currentStep = 0;
                queue = [];
                nextTime = c.currentTime + 0.1;
                playBtn.textContent = '■ 停止';
                playBtn.classList.add('is-playing');
                timer = setInterval(schedule, 25);
                schedule();
                paintPlayhead();
            }

            function stop() {
                wakeOff('drums');
                playing = false;
                if (timer) clearInterval(timer);
                timer = null;
                if (rafId) cancelAnimationFrame(rafId);
                rafId = null;
                playBtn.textContent = '▶ 播放';
                playBtn.classList.remove('is-playing');
                for (var s = 0; s < STEPS; s++) {
                    if (headEls[s]) headEls[s].classList.remove('is-now');
                    TRACKS.forEach(function (t) {
                        if (padEls[t.id] && padEls[t.id][s]) padEls[t.id][s].classList.remove('is-now');
                    });
                }
            }

            playBtn.addEventListener('click', function () {
                if (playing) stop(); else start();
            });
            clearBtn.addEventListener('click', clearAll);
            presetSelect.addEventListener('change', function () {
                applyPreset(presetSelect.value);
            });
            sigSelect.addEventListener('change', function () {
                changeMeter(sigSelect.value);
            });
            bpmInput.addEventListener('input', saveDrums);
            bindTapBpm(document.getElementById('drumTap'), bpmInput, 40, 220, saveDrums);

            grid.addEventListener('pointerdown', function (e) {
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                var pad = padFromTarget(e.target);
                if (!pad) return;
                var trackId = pad.dataset.track;
                var step = parseInt(pad.dataset.step, 10);
                if (!trackId || isNaN(step)) return;
                drag = { pointerId: e.pointerId, value: !pattern[trackId][step] };
                setPad(trackId, step, drag.value);
                if (drag.value && !playing) hit(trackId, audioCtx().currentTime + 0.01);
            });
            document.addEventListener('pointermove', function (e) {
                if (!drag || e.pointerId !== drag.pointerId) return;
                var el = document.elementFromPoint(e.clientX, e.clientY);
                var pad = padFromTarget(el);
                if (pad) applyDragToPad(pad);
            });
            function endDrag(e) {
                if (!drag) return;
                if (e && e.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
                drag = null;
            }
            document.addEventListener('pointerup', endDrag);
            document.addEventListener('pointercancel', endDrag);

            // 恢复本机保存的设置与节奏型
            var saved = WState.get('drums') || {};
            if (saved.tracks) {
                TRACKS.forEach(function (t) {
                    var st = saved.tracks[t.id];
                    if (!st) return;
                    mix[t.id].mute = !!st.mute;
                    var v = typeof st.vol === 'number' ? st.vol : 1;
                    mix[t.id].vol = Math.max(0, Math.min(1, v));
                });
            }
            if (saved.bpm) {
                bpmInput.value = Math.min(220, Math.max(40, parseInt(saved.bpm, 10) || 90));
            }
            if (saved.sig && Array.prototype.some.call(sigSelect.options, function (o) { return o.value === saved.sig; })) {
                sigSelect.value = saved.sig;
            }
            if (saved.preset && Array.prototype.some.call(presetSelect.options, function (o) { return o.value === saved.preset; })) {
                presetSelect.value = saved.preset;
            }
            var parts = (sigSelect.value || '4/4').split('/');
            sig = { num: parseInt(parts[0], 10), den: parseInt(parts[1], 10) };
            recalcMeter();
            buildGrid();

            var hasSavedPattern = saved.pattern && typeof saved.pattern === 'object';
            if (hasSavedPattern) {
                TRACKS.forEach(function (t) {
                    var arr = saved.pattern[t.id];
                    if (!Array.isArray(arr)) return;
                    arr.forEach(function (idx) {
                        idx = parseInt(idx, 10);
                        if (idx >= 0 && idx < STEPS) pattern[t.id][idx] = true;
                    });
                });
                repaint();
            } else {
                applyPreset(presetSelect.value || 'rock', true);
            }

            // 手机横竖屏或窗口跨过断点时，按新布局重建网格，节奏数据不变
            var lastNarrow = isNarrowGrid();
            function onDrumLayoutChange() {
                var nowNarrow = isNarrowGrid();
                if (nowNarrow === lastNarrow) return;
                lastNarrow = nowNarrow;
                var was = playing;
                if (was) stop();
                buildGrid();
                if (was) start();
            }
            if (drumMq.addEventListener) drumMq.addEventListener('change', onDrumLayoutChange);
            else if (drumMq.addListener) drumMq.addListener(onDrumLayoutChange);

            return {
                stop: stop,
                start: start,
                isPlaying: function () { return playing; },
                setBpm: function (v) {
                    var n = Math.min(220, Math.max(40, parseInt(v, 10) || 90));
                    bpmInput.value = n;
                    saveDrums();
                }
            };
        })();

        // ===================================================================
        // 二、节拍器
        // ===================================================================
        var metroApi = null;
        function ensureMetro() {
            if (metroApi) return metroApi;
            metroApi = (function initMetronome() {
            var playBtn = document.getElementById('metroPlay');
            var bpmInput = document.getElementById('metroBpm');
            var rangeInput = document.getElementById('metroRange');
            var sigSelect = document.getElementById('metroSig');
            var subSelect = document.getElementById('metroSub');
            var toneSelect = document.getElementById('metroTone');
            var accentBox = document.getElementById('metroAccent');
            var countInBox = document.getElementById('metroCountIn');
            var tapBtn = document.getElementById('metroTap');
            var termEl = document.getElementById('metroTerm');
            var dotsBox = document.getElementById('metroDots');
            var beatLabel = document.getElementById('metroBeat');

            var playing = false;
            var timer = null;
            var nextTime = 0;
            var idx = 0;
            var countInLeft = 0;
            var queue = [];
            var rafId = null;
            var dots = [];
            var taps = [];

            function saveMetro() {
                WState.set('metro', {
                    bpm: bpm(),
                    sig: sigSelect.value,
                    sub: subSelect.value,
                    tone: toneSelect.value,
                    accent: accentBox.checked,
                    countIn: countInBox.checked
                });
            }

            function termOf(v) {
                if (v < 50) return 'Largo · 广板';
                if (v < 66) return 'Adagio · 柔板';
                if (v < 108) return 'Andante · 行板';
                if (v < 120) return 'Moderato · 中板';
                if (v < 156) return 'Allegro · 快板';
                if (v < 200) return 'Vivace · 活泼地';
                return 'Presto · 急板';
            }

            function updateTerm() {
                if (termEl) termEl.textContent = termOf(bpm());
            }

            function num() {
                return parseInt((sigSelect.value || '4/4').split('/')[0], 10);
            }

            function subCount() {
                return parseInt(subSelect.value, 10) || 1;
            }

            function bpm() {
                return Math.min(240, Math.max(30, parseFloat(bpmInput.value) || 80));
            }

            function buildDots() {
                dotsBox.innerHTML = '';
                dots = [];
                var n = num();
                for (var i = 0; i < n; i++) {
                    var d = document.createElement('span');
                    d.className = 'metro-dot' + (i === 0 ? ' is-accent' : '');
                    dotsBox.appendChild(d);
                    dots.push(d);
                }
                beatLabel.textContent = playing ? '1 / ' + n : '待开始';
            }

            function oscClick(c, t, wave, freq, peak, attack, decay, drop) {
                var o = c.createOscillator();
                var g = env(c, peak, t, attack, decay);
                o.type = wave;
                if (drop && drop !== 1) {
                    o.frequency.setValueAtTime(freq * drop, t);
                    o.frequency.exponentialRampToValueAtTime(freq, t + attack + 0.012);
                } else {
                    o.frequency.setValueAtTime(freq, t);
                }
                o.connect(g); g.connect(masterOut(c));
                o.start(t); o.stop(t + attack + decay + 0.02);
            }

            function noiseClick(c, t, freq, q, peak, decay) {
                var src = noiseSource(c);
                var flt = c.createBiquadFilter();
                flt.type = 'bandpass';
                flt.frequency.setValueAtTime(freq, t);
                flt.Q.setValueAtTime(q, t);
                var g = env(c, peak, t, 0.001, decay);
                src.connect(flt); flt.connect(g); g.connect(masterOut(c));
                src.start(t); src.stop(t + decay + 0.02);
            }

            function click(c, t, type) {
                var timbre = toneSelect.value;
                var isAccent = type === 'accent';
                var isSub = type === 'sub';

                if (timbre === 'wood') {
                    var fw = isAccent ? 1280 : isSub ? 720 : 960;
                    var pw = isAccent ? 0.34 : isSub ? 0.12 : 0.27;
                    oscClick(c, t, 'sine', fw, pw, 0.002, isSub ? 0.035 : 0.065, 1.35);
                    noiseClick(c, t, fw * 2.1, 4.5, pw * 0.32, 0.018);
                } else if (timbre === 'stick') {
                    var fs = isAccent ? 2600 : isSub ? 1700 : 2100;
                    var ps = isAccent ? 0.30 : isSub ? 0.10 : 0.23;
                    noiseClick(c, t, fs, 2.4, ps, 0.026);
                    oscClick(c, t, 'triangle', fs * 0.62, ps * 0.5, 0.001, 0.018, 1.15);
                } else if (timbre === 'bell') {
                    var fb = isAccent ? 1046.5 : isSub ? 659.3 : 880;
                    var pb = isAccent ? 0.25 : isSub ? 0.08 : 0.18;
                    var db = isAccent ? 0.62 : isSub ? 0.15 : 0.42;
                    oscClick(c, t, 'sine', fb, pb, 0.002, db, 1);
                    oscClick(c, t, 'sine', fb * 2.76, pb * 0.34, 0.002, db * 0.55, 1);
                    oscClick(c, t, 'sine', fb * 5.4, pb * 0.14, 0.002, db * 0.3, 1);
                } else if (timbre === 'mech') {
                    var fm = isAccent ? 2600 : isSub ? 1900 : 2300;
                    var low = isAccent ? 480 : isSub ? 340 : 420;
                    var am = isAccent ? 0.16 : isSub ? 0.065 : 0.12;
                    var lm = isAccent ? 0.24 : isSub ? 0.09 : 0.18;
                    noiseClick(c, t, fm, 1.4, am, 0.022);
                    oscClick(c, t, 'triangle', low, lm, 0.002, isSub ? 0.03 : 0.05, 1.2);
                } else {
                    var o = c.createOscillator();
                    var g = c.createGain();
                    o.type = 'triangle';
                    o.frequency.setValueAtTime(isAccent ? 1760 : isSub ? 880 : 1150, t);
                    var peak = isSub ? 0.14 : 0.32;
                    g.gain.setValueAtTime(0, t);
                    g.gain.linearRampToValueAtTime(peak, t + 0.001);
                    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
                    o.connect(g); g.connect(masterOut(c));
                    o.start(t); o.stop(t + 0.07);
                }
            }

            function schedule() {
                var c = audioCtx();
                var ahead = 0.12;
                var per = 60 / bpm() / subCount();
                var sub = subCount();
                var n = num();
                while (nextTime < c.currentTime + ahead) {
                    if (countInLeft > 0) {
                        var cBeat = n - countInLeft;
                        var cType = (cBeat === 0 && accentBox.checked) ? 'accent' : 'beat';
                        click(c, nextTime, cType);
                        queue.push({ time: nextTime, beat: cBeat, count: true });
                        nextTime += 60 / bpm();
                        countInLeft--;
                        if (countInLeft === 0) idx = 0;
                        continue;
                    }
                    var within = idx % sub;
                    var beat = Math.floor(idx / sub) % n;
                    var isBeat = within === 0;
                    var type = isBeat ? ((beat === 0 && accentBox.checked) ? 'accent' : 'beat') : 'sub';
                    click(c, nextTime, type);
                    if (isBeat) queue.push({ time: nextTime, beat: beat });
                    nextTime += per;
                    idx++;
                }
            }

            function paint() {
                if (!playing) return;
                var now = audioCtx().currentTime;
                var active = null;
                while (queue.length && queue[0].time <= now) {
                    active = queue.shift();
                }
                if (active) {
                    dots.forEach(function (d, i) {
                        d.classList.toggle('is-on', i === active.beat);
                    });
                    beatLabel.textContent = (active.count ? '预备 ' : '') + (active.beat + 1) + ' / ' + num();
                }
                rafId = requestAnimationFrame(paint);
            }

            function start() {
                var c = audioCtx();
                wakeOn('metro');
                practiceTouch('metro');
                playing = true;
                idx = 0;
                countInLeft = countInBox.checked ? num() : 0;
                queue = [];
                nextTime = c.currentTime + 0.1;
                playBtn.textContent = '■ 停止';
                playBtn.classList.add('is-playing');
                timer = setInterval(schedule, 25);
                schedule();
                paint();
            }

            function stop() {
                wakeOff('metro');
                playing = false;
                countInLeft = 0;
                if (timer) clearInterval(timer);
                timer = null;
                if (rafId) cancelAnimationFrame(rafId);
                rafId = null;
                playBtn.textContent = '▶ 开始';
                playBtn.classList.remove('is-playing');
                dots.forEach(function (d) { d.classList.remove('is-on'); });
                beatLabel.textContent = '待开始';
            }

            playBtn.addEventListener('click', function () {
                if (playing) stop(); else start();
            });

            sigSelect.addEventListener('change', function () {
                var was = playing;
                if (was) stop();
                buildDots();
                if (was) start();
                saveMetro();
            });

            subSelect.addEventListener('change', function () {
                var was = playing;
                if (was) stop();
                if (was) start();
                saveMetro();
            });

            toneSelect.addEventListener('change', function () {
                saveMetro();
                if (!playing) {
                    var c = audioCtx();
                    click(c, c.currentTime + 0.02, 'beat');
                }
            });
            accentBox.addEventListener('change', saveMetro);
            countInBox.addEventListener('change', saveMetro);

            // BPM 数字框与滑块双向同步
            function setBpmValue(v) {
                v = Math.min(240, Math.max(30, v || 80));
                bpmInput.value = v;
                rangeInput.value = v;
                updateTerm();
                saveMetro();
            }

            function syncBpm(from) {
                var v = Math.min(240, Math.max(30, parseInt(from.value, 10) || 80));
                if (from === bpmInput) rangeInput.value = v;
                else bpmInput.value = v;
                updateTerm();
                saveMetro();
            }
            bpmInput.addEventListener('input', function () { syncBpm(bpmInput); });
            rangeInput.addEventListener('input', function () { syncBpm(rangeInput); });

            tapBtn.addEventListener('click', function () {
                var now = performance.now();
                if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
                taps.push(now);
                if (taps.length > 6) taps.shift();
                if (taps.length < 2) {
                    tapBtn.textContent = 'Tap…';
                    return;
                }
                var sum = 0;
                for (var i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
                var v = Math.round(60000 / (sum / (taps.length - 1)));
                setBpmValue(v);
                tapBtn.textContent = 'Tap 测速';
            });

            // 恢复本机保存的设置
            var saved = WState.get('metro') || {};
            if (saved.bpm) {
                var sv = Math.min(240, Math.max(30, parseInt(saved.bpm, 10) || 80));
                bpmInput.value = sv;
                rangeInput.value = sv;
            }
            if (saved.sig && Array.prototype.some.call(sigSelect.options, function (o) { return o.value === saved.sig; })) {
                sigSelect.value = saved.sig;
            }
            if (saved.sub && Array.prototype.some.call(subSelect.options, function (o) { return o.value === saved.sub; })) {
                subSelect.value = saved.sub;
            }
            if (saved.tone && Array.prototype.some.call(toneSelect.options, function (o) { return o.value === saved.tone; })) {
                toneSelect.value = saved.tone;
            }
            if (typeof saved.accent === 'boolean') accentBox.checked = saved.accent;
            if (typeof saved.countIn === 'boolean') countInBox.checked = saved.countIn;

            updateTerm();
            buildDots();

            return { stop: stop };
        })();
            return metroApi;
        }

        // ===================================================================
        // 三、音程计算器
        // ===================================================================
        var intervalReady = false;
        function ensureInterval() {
            if (intervalReady) return;
            intervalReady = true;
            (function initInterval() {
            var NAT = [0, 2, 4, 5, 7, 9, 11];          // C D E F G A B 的半音位置
            var LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
            var DEGREE_CN = { 1: '一度', 2: '二度', 3: '三度', 4: '四度', 5: '五度', 6: '六度', 7: '七度', 8: '八度' };
            var BASE_SEMI = { 1: 0, 2: 2, 3: 4, 4: 5, 5: 7, 6: 9, 7: 11, 8: 12 };
            var PERFECT = { 1: true, 4: true, 5: true, 8: true };

            var notesBox = document.getElementById('ivNotes');
            var altersBox = document.getElementById('ivAlters');
            var spellingBox = document.getElementById('ivSpelling');
            var piano = document.getElementById('piano');
            var resultBox = document.getElementById('ivResult');
            var rowsBox = document.getElementById('ivRows');

            var base = { step: 0, alter: 0 };         // 基准音，默认 C
            var target = { step: 2, alter: 0, oct: 0 }; // 目标音，默认 E
            var spelling = 1;                          // 黑键写作：1 升号 / -1 降号

            // 键盘：8 个白键 + 5 个黑键，外加高八度的 C
            var WHITE = [
                { step: 0, oct: 0, label: 'C' },
                { step: 1, oct: 0, label: 'D' },
                { step: 2, oct: 0, label: 'E' },
                { step: 3, oct: 0, label: 'F' },
                { step: 4, oct: 0, label: 'G' },
                { step: 5, oct: 0, label: 'A' },
                { step: 6, oct: 0, label: 'B' },
                { step: 0, oct: 1, label: 'C' }
            ];
            // 黑键：left 位置 = (左邻白键序号 + 1) × 12.5% - 黑键半宽
            var BLACK = [
                { sharp: { step: 0, alter: 1 }, flat: { step: 1, alter: -1 }, pos: 0, label: 'C' },
                { sharp: { step: 1, alter: 1 }, flat: { step: 2, alter: -1 }, pos: 1, label: 'D' },
                { sharp: { step: 3, alter: 1 }, flat: { step: 4, alter: -1 }, pos: 3, label: 'F' },
                { sharp: { step: 4, alter: 1 }, flat: { step: 5, alter: -1 }, pos: 4, label: 'G' },
                { sharp: { step: 5, alter: 1 }, flat: { step: 6, alter: -1 }, pos: 5, label: 'A' }
            ];

            var ALTER_SYM = { '-2': '♭♭', '-1': '♭', '0': '', '1': '♯', '2': '♯♯' };

            function noteName(step, alter) {
                return LETTERS[step] + (ALTER_SYM[String(alter)] || '');
            }

            function absOf(step, alter, oct) {
                return NAT[step] + alter + (oct || 0) * 12;
            }

            // 核心算法：给两个音（含八度），算度数、性质、方向
            function intervalInfo(bStep, bAlter, tStep, tAlter, tOct) {
                var bAbs = absOf(bStep, bAlter, 0);
                var tAbs = absOf(tStep, tAlter, tOct);
                var raw = tAbs - bAbs;
                var a = Math.abs(raw);
                var up = raw >= 0;

                // 音级距离：取「低音 → 高音」的字母差，方向不影响度数
                var letterDiff = ((up ? tStep - bStep : bStep - tStep) + 7) % 7;
                var degree = letterDiff + 1;
                // 同一个音名跨八度（C 到 C'）：半音差超过六就按八度算
                if (letterDiff === 0 && a >= 6) degree = 8;

                var baseSemi = BASE_SEMI[degree];
                if (baseSemi === undefined) baseSemi = BASE_SEMI[degree - 7] + 12;
                var diff = a - baseSemi;
                var perfect = !!PERFECT[degree];

                var quality;
                if (diff === 0) quality = perfect ? '纯' : '大';
                else if (diff === 1) quality = '增';
                else if (diff === 2) quality = '倍增';
                else if (diff === -1) quality = perfect ? '减' : '小';
                else if (diff === -2) quality = perfect ? '倍减' : '减';
                else quality = diff < 0 ? '倍减' : '倍增';

                return {
                    degree: degree,
                    quality: quality,
                    name: quality + DEGREE_CN[degree],
                    semis: a,
                    raw: raw,
                    up: up,
                    from: noteName(bStep, bAlter),
                    to: noteName(tStep, tAlter) + (tOct ? "'" : '')
                };
            }

            // 转位：度数 9 - d，半音 12 - a，性质互换
            function invert(info) {
                if (info.degree > 8 || info.semis > 12) return null;
                var q = info.quality;
                var flipped = q === '大' ? '小' : q === '小' ? '大'
                    : q === '增' ? '减' : q === '减' ? '增'
                    : q === '倍增' ? '倍减' : q === '倍减' ? '倍增' : '纯';
                var d = 9 - info.degree;
                return { name: flipped + DEGREE_CN[d], semis: 12 - info.semis, degree: d };
            }

            // 常见等音写法（只覆盖调内会用到的那些）
            var ENHARMONIC = {
                0: ['C'],
                1: ['C♯', 'D♭'],
                2: ['D'],
                3: ['D♯', 'E♭'],
                4: ['E'],
                5: ['F'],
                6: ['F♯', 'G♭'],
                7: ['G'],
                8: ['G♯', 'A♭'],
                9: ['A'],
                10: ['A♯', 'B♭'],
                11: ['B']
            };

            function enharmonicOf(step, alter) {
                var pc = ((NAT[step] + alter) % 12 + 12) % 12;
                var list = ENHARMONIC[pc] || [];
                var self = noteName(step, alter);
                var others = list.filter(function (x) { return x !== self; });
                return others;
            }

            // ----- 基准音选择器 -----
            function buildBasePicker() {
                notesBox.innerHTML = '';
                LETTERS.forEach(function (letter, i) {
                    var b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'iv-note' + (base.step === i ? ' is-on' : '');
                    b.textContent = letter;
                    b.addEventListener('click', function () {
                        base.step = i;
                        renderAll();
                    });
                    notesBox.appendChild(b);
                });

                altersBox.innerHTML = '';
                [{ v: -1, t: '♭' }, { v: 0, t: '♮' }, { v: 1, t: '♯' }].forEach(function (item) {
                    var b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'iv-note' + (base.alter === item.v ? ' is-on' : '');
                    b.textContent = item.t;
                    b.addEventListener('click', function () {
                        base.alter = item.v;
                        renderAll();
                    });
                    altersBox.appendChild(b);
                });

                spellingBox.innerHTML = '';
                [{ v: 1, t: '♯' }, { v: -1, t: '♭' }].forEach(function (item) {
                    var b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'iv-note' + (spelling === item.v ? ' is-on' : '');
                    b.textContent = item.t;
                    b.setAttribute('aria-label', item.v > 0 ? '黑键写作升号' : '黑键写作降号');
                    b.addEventListener('click', function () {
                        spelling = item.v;
                        renderAll();
                    });
                    spellingBox.appendChild(b);
                });
            }

            // ----- 键盘 -----
            function buildPiano() {
                piano.innerHTML = '';
                WHITE.forEach(function (w, i) {
                    var b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'pk pk-white';
                    b.textContent = w.label + (w.oct ? "'" : '');
                    b.dataset.i = i;
                    b.addEventListener('click', function () {
                        setTarget({ step: w.step, alter: 0, oct: w.oct }, true);
                    });
                    piano.appendChild(b);
                });

                BLACK.forEach(function (bk) {
                    var b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'pk pk-black';
                    var spec = spelling > 0 ? bk.sharp : bk.flat;
                    b.textContent = noteName(spec.step, spec.alter);
                    b.style.left = 'calc(' + (bk.pos + 1) + ' * 12.5% - 3.875%)';
                    b.addEventListener('click', function () {
                        setTarget({ step: spec.step, alter: spec.alter, oct: 0 }, false);
                    });
                    b.dataset.black = bk.label;
                    piano.appendChild(b);
                });
            }

            function setTarget(t, allowSame) {
                if (!allowSame && target.step === t.step && target.alter === t.alter && target.oct === t.oct) return;
                target = t;
                playPair();
                renderAll();
            }

            // ----- 结果 -----
            function renderResult() {
                var info = intervalInfo(base.step, base.alter, target.step, target.alter, target.oct);
                var inv = invert(info);
                var enh = enharmonicOf(target.step, target.alter);

                var parts = [];
                parts.push('<span class="iv-pair">' + info.from + ' → ' + info.to + '</span>');
                parts.push('<span class="iv-name">' + info.name + '</span>');
                parts.push('<span class="iv-meta">' + info.semis + ' 个半音 · ' +
                    (info.raw === 0 ? '同音' : info.up ? '上行' : '下行') + '</span>');
                if (inv) {
                    parts.push('<span class="iv-meta">转位 ' + inv.name + '（' + inv.semis + ' 个半音）</span>');
                }
                if (enh.length) {
                    parts.push('<span class="iv-meta">同音异名 ' + enh.join(' / ') + '</span>');
                }
                parts.push('<button type="button" class="w-btn" id="ivPlay">试听</button>');
                resultBox.innerHTML = parts.join('');

                var playBtn = document.getElementById('ivPlay');
                if (playBtn) playBtn.addEventListener('click', playPair);
            }

            // ----- 音程表 -----
            function renderTable() {
                var rows = [];
                for (var d = 1; d <= 8; d++) {
                    var tStep = (base.step + d - 1) % 7;
                    for (var alt = -1; alt <= 1; alt++) {
                        // 一度只有「不低于基准音」的写法才有意义
                        if (d === 1 && alt < base.alter) continue;
                        var tAbs = NAT[tStep] + alt;
                        var bAbs = NAT[base.step] + base.alter;
                        var oct = (d === 8) ? 1 : (tAbs < bAbs ? 1 : 0);
                        var info = intervalInfo(base.step, base.alter, tStep, alt, oct);
                        if (info.quality.indexOf('倍') === 0) continue;
                        rows.push({ info: info, step: tStep, alter: alt, oct: oct });
                    }
                }
                rows.sort(function (a, b) {
                    if (a.info.semis !== b.info.semis) return a.info.semis - b.info.semis;
                    return a.info.degree - b.info.degree;
                });

                var cur = intervalInfo(base.step, base.alter, target.step, target.alter, target.oct);
                rowsBox.innerHTML = '';
                rows.forEach(function (r) {
                    var tr = document.createElement('tr');
                    var same = r.info.semis === cur.semis && r.info.degree === cur.degree;
                    if (same) tr.className = 'is-current';

                    var td1 = document.createElement('td');
                    td1.textContent = r.info.name;
                    var td2 = document.createElement('td');
                    td2.textContent = r.info.to;
                    var td3 = document.createElement('td');
                    td3.className = 'num';
                    td3.textContent = String(r.info.semis);
                    tr.appendChild(td1);
                    tr.appendChild(td2);
                    tr.appendChild(td3);

                    tr.addEventListener('click', function () {
                        target = { step: r.step, alter: r.alter, oct: r.oct };
                        playPair();
                        renderAll();
                    });
                    rowsBox.appendChild(tr);
                });
            }

            // ----- 试听 -----
            function midiOf(step, alter, oct) {
                return 60 + (oct || 0) * 12 + NAT[step] + alter;
            }

            function tone(c, midi, t, dur) {
                var o = c.createOscillator();
                var g = c.createGain();
                o.type = 'triangle';
                o.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
                g.gain.setValueAtTime(0, t);
                g.gain.linearRampToValueAtTime(0.22, t + 0.02);
                g.gain.setValueAtTime(0.22, t + dur - 0.06);
                g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
                o.connect(g); g.connect(masterOut(c));
                o.start(t); o.stop(t + dur + 0.02);
            }

            function playPair() {
                var c = audioCtx();
                var t = c.currentTime + 0.03;
                var m1 = midiOf(base.step, base.alter, 0);
                var m2 = midiOf(target.step, target.alter, target.oct);
                tone(c, m1, t, 0.5);
                tone(c, m2, t + 0.42, 0.7);
            }

            // ----- 统一重绘 -----
            function renderAll() {
                buildBasePicker();
                buildPiano();
                // 键盘高亮：基准音所在白键 / 目标音
                Array.prototype.forEach.call(piano.querySelectorAll('.pk'), function (el) {
                    el.classList.remove('is-base', 'is-target');
                });
                var whites = piano.querySelectorAll('.pk-white');
                if (base.alter === 0 && whites[base.step]) whites[base.step].classList.add('is-base');
                Array.prototype.forEach.call(piano.querySelectorAll('.pk'), function (el) {
                    if (el.classList.contains('pk-white')) {
                        var i = parseInt(el.dataset.i, 10);
                        var w = WHITE[i];
                        if (w.step === target.step && target.alter === 0 && w.oct === target.oct) {
                            el.classList.add('is-target');
                        }
                    } else {
                        var label = el.dataset.black;
                        var spec = target.alter === 0 ? null : (target.alter > 0
                            ? BLACK.filter(function (b) { return b.label === label; })[0].sharp
                            : BLACK.filter(function (b) { return b.label === label; })[0].flat);
                        if (spec && spec.step === target.step && spec.alter === target.alter) {
                            el.classList.add('is-target');
                        }
                    }
                });
                renderResult();
                renderTable();
            }

            renderAll();
        })();
        }

        // ===================================================================
        // 四、调音器
        // ===================================================================
        var tunerApi = null;
        function ensureTuner() {
            if (tunerApi) return tunerApi;
            tunerApi = (function initTuner() {
            var NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
            var NOTE_NAMES_FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
            var PRESETS = {
                guitar: { flat: false, notes: [40, 45, 50, 55, 59, 64] },   // E2 A2 D3 G3 B3 E4
                half:   { flat: true,  notes: [39, 44, 49, 54, 58, 63] },   // E♭2 A♭2 D♭3 G♭3 B♭3 E♭4
                dropd:  { flat: false, notes: [38, 45, 50, 55, 59, 64] },   // D2 A2 D3 G3 B3 E4
                dadgad: { flat: false, notes: [38, 45, 50, 55, 57, 62] },   // D2 A2 D3 G3 A3 D4
                ukulele:{ flat: false, notes: [67, 60, 64, 69] },           // G4 C4 E4 A4
                bass:   { flat: false, notes: [28, 33, 38, 43] }            // E1 A1 D2 G2
            };

            var toggleBtn = document.getElementById('tunerToggle');
            var presetSel = document.getElementById('tunerPreset');
            var refSel = document.getElementById('tunerRef');
            var holdChk = document.getElementById('tunerHold');
            var noteEl = document.getElementById('tunerNote');
            var centsEl = document.getElementById('tunerCents');
            var freqEl = document.getElementById('tunerFreq');
            var needle = document.getElementById('tunerNeedle');
            var stringsBox = document.getElementById('tunerStrings');

            var stream = null;
            var ctx = null;
            var analyser = null;
            var samples = null;
            var timer = 0;
            var idleTicks = 0;
            var history = [];
            var stringChips = [];

            function saveTuner() {
                WState.set('tuner', { preset: presetSel.value, ref: refSel.value, hold: holdChk.checked });
            }

            function noteNameOf(midi, flat) {
                var names = flat ? NOTE_NAMES_FLAT : NOTE_NAMES;
                return names[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
            }

            function highlightString(midiFloat) {
                var p = PRESETS[presetSel.value] || PRESETS.guitar;
                var best = -1, bestDiff = 99;
                if (typeof midiFloat === 'number' && !isNaN(midiFloat)) {
                    p.notes.forEach(function (m, i) {
                        var d = Math.abs(m - midiFloat);
                        if (d < bestDiff) { bestDiff = d; best = i; }
                    });
                }
                stringChips.forEach(function (chip, i) {
                    chip.classList.toggle('is-near', best >= 0 && i === best && bestDiff <= 2);
                });
            }

            function renderStrings() {
                if (!stringsBox) return;
                var p = PRESETS[presetSel.value] || PRESETS.guitar;
                stringsBox.innerHTML = '';
                stringChips = [];
                p.notes.forEach(function (m, i) {
                    var chip = document.createElement('span');
                    chip.className = 'tuner-str';
                    var b = document.createElement('b');
                    b.textContent = noteNameOf(m, p.flat);
                    var s = document.createElement('span');
                    s.textContent = '第 ' + (i + 1) + ' 弦';
                    chip.appendChild(b);
                    chip.appendChild(s);
                    stringsBox.appendChild(chip);
                    stringChips.push(chip);
                });
                highlightString(null);
            }

            function setNeedle(cents) {
                var pct = 50 + Math.max(-50, Math.min(50, cents)) * 0.9;
                needle.style.left = pct + '%';
            }

            function setInTune(on) {
                needle.classList.toggle('is-in-tune', on);
                noteEl.classList.toggle('is-in-tune', on);
                centsEl.classList.toggle('is-in-tune', on);
            }

            function clearReadout(text) {
                noteEl.textContent = '--';
                noteEl.classList.add('is-idle');
                centsEl.textContent = text || '未开始';
                freqEl.textContent = '';
                setInTune(false);
                setNeedle(0);
                highlightString(null);
            }

            // 自相关：先降采样到一半，2048 点让低频的周期峰更稳
            function detect(buf, sampleRate) {
                var N = 2048;
                var dec = new Float32Array(N);
                var rms = 0;
                for (var i = 0; i < N; i++) {
                    dec[i] = buf[i * 2];
                    rms += dec[i] * dec[i];
                }
                rms = Math.sqrt(rms / N);
                if (rms < 0.004) return 0;

                var sr = sampleRate / 2;
                var minLag = Math.max(2, Math.floor(sr / 1400));
                var maxLag = Math.min(N - 2, Math.floor(sr / 35));
                var c = new Float32Array(maxLag + 2);

                for (var lag = minLag; lag <= maxLag; lag++) {
                    var sum = 0;
                    var n = N - lag;
                    for (var j = 0; j < n; j++) sum += dec[j] * dec[j + lag];
                    c[lag] = sum / n;
                }

                var maxVal = 0;
                for (var lag2 = minLag; lag2 <= maxLag; lag2++) {
                    if (c[lag2] > maxVal) maxVal = c[lag2];
                }
                if (maxVal <= 0) return 0;

                // 取第一个够高的局部峰，避免落到二倍周期上（低八度错判）
                var th = maxVal * 0.88;
                var best = -1;
                for (var lag3 = minLag + 1; lag3 < maxLag; lag3++) {
                    if (c[lag3] >= th && c[lag3] >= c[lag3 - 1] && c[lag3] >= c[lag3 + 1]) {
                        best = lag3;
                        break;
                    }
                }
                if (best < 0) return 0;

                var x1 = c[best - 1], x2 = c[best], x3 = c[best + 1];
                var a = (x1 + x3 - 2 * x2) / 2;
                var b = (x3 - x1) / 2;
                var lagF = best;
                if (a) lagF = best - b / (2 * a);
                if (lagF <= 0) return 0;

                var freq = sr / lagF;
                if (freq < 35 || freq > 1500) return 0;
                return freq;
            }

            function tick() {
                if (!analyser || !samples) return;
                analyser.getFloatTimeDomainData(samples);
                var f = detect(samples, ctx.sampleRate);
                var ref = parseFloat(refSel.value) || 440;

                if (f > 0) {
                    idleTicks = 0;
                    history.push(f);
                    if (history.length > 5) history.shift();
                    var sorted = history.slice().sort(function (x, y) { return x - y; });
                    f = sorted[Math.floor(sorted.length / 2)];

                    var midi = 69 + 12 * Math.log(f / ref) / Math.LN2;
                    var nearest = Math.round(midi);
                    var cents = (midi - nearest) * 100;
                    var name = NOTE_NAMES[((nearest % 12) + 12) % 12] + (Math.floor(nearest / 12) - 1);

                    noteEl.textContent = name;
                    noteEl.classList.remove('is-idle');
                    centsEl.textContent = (cents >= 0 ? '+' : '') + cents.toFixed(0) + ' 音分';
                    freqEl.textContent = f.toFixed(1) + ' Hz';
                    setNeedle(cents);
                    setInTune(Math.abs(cents) <= 5);
                    highlightString(midi);
                } else {
                    idleTicks++;
                    if (!holdChk.checked || idleTicks > 25) {
                        history = [];
                        clearReadout(holdChk.checked ? '等声音…' : '没听到稳定的音');
                    }
                }
            }

            function stop() {
                wakeOff('tuner');
                if (!stream && !timer) return;
                if (timer) {
                    clearInterval(timer);
                    timer = 0;
                }
                if (stream) {
                    stream.getTracks().forEach(function (t) { t.stop(); });
                    stream = null;
                }
                if (ctx) {
                    try { ctx.close(); } catch (e) {}
                    ctx = null;
                }
                analyser = null;
                samples = null;
                history = [];
                idleTicks = 0;
                toggleBtn.textContent = '▶ 开始收音';
                toggleBtn.classList.remove('is-playing');
                toggleBtn.disabled = false;
                clearReadout('已停止');
            }

            function start() {
                if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                    centsEl.textContent = '这个环境拿不到麦克风（需要 https 页面）';
                    return;
                }
                toggleBtn.disabled = true;
                toggleBtn.textContent = '正在请求麦克风…';

                navigator.mediaDevices.getUserMedia({
                    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
                }).then(function (s) {
                    stream = s;
                    var Ctor = window.AudioContext || window.webkitAudioContext;
                    ctx = new Ctor();
                    var src = ctx.createMediaStreamSource(s);
                    analyser = ctx.createAnalyser();
                    analyser.fftSize = 4096;
                    src.connect(analyser);
                    samples = new Float32Array(analyser.fftSize);

                    toggleBtn.disabled = false;
                    toggleBtn.textContent = '■ 停止';
                    toggleBtn.classList.add('is-playing');
                    centsEl.textContent = '正在听…';
                    wakeOn('tuner');
                    practiceTouch('tuner');
                    timer = setInterval(tick, 70);
                }).catch(function (err) {
                    toggleBtn.disabled = false;
                    toggleBtn.textContent = '▶ 开始收音';
                    var msg = err && err.name === 'NotAllowedError'
                        ? '麦克风权限被拒绝，在地址栏权限里允许后重试'
                        : '打不开麦克风：' + (err && err.message ? err.message : '未知错误');
                    centsEl.textContent = msg;
                });
            }

            toggleBtn.addEventListener('click', function () {
                if (stream) stop(); else start();
            });
            refSel.addEventListener('change', function () { history = []; saveTuner(); });
            holdChk.addEventListener('change', saveTuner);
            presetSel.addEventListener('change', function () {
                history = [];
                renderStrings();
                saveTuner();
            });

            var savedTuner = WState.get('tuner') || {};
            if (savedTuner.preset && Array.prototype.some.call(presetSel.options, function (o) { return o.value === savedTuner.preset; })) {
                presetSel.value = savedTuner.preset;
            }
            if (savedTuner.ref && Array.prototype.some.call(refSel.options, function (o) { return o.value === savedTuner.ref; })) {
                refSel.value = savedTuner.ref;
            }
            if (typeof savedTuner.hold === 'boolean') holdChk.checked = savedTuner.hold;

            renderStrings();
            clearReadout('未开始');

            return { stop: stop };
        })();
            return tunerApi;
        }

        // ===================================================================
        // 五、五度圈
        // ===================================================================
        var circleReady = false;
        function ensureCircle() {
            if (circleReady) return;
            circleReady = true;
            (function initCircle() {
            var NAT = [0, 2, 4, 5, 7, 9, 11];
            var LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
            var MAJ = [0, 2, 4, 5, 7, 9, 11];
            var ALTER_SYM = { '-2': '♭♭', '-1': '♭', '0': '', '1': '♯', '2': '♯♯' };
            var NS = 'http://www.w3.org/2000/svg';

            // 顺时针：升号方向 → 降号方向
            var KEYS = [
                { name: 'C',  L: 0, a: 0,  sig: 0 },
                { name: 'G',  L: 4, a: 0,  sig: 1 },
                { name: 'D',  L: 1, a: 0,  sig: 2 },
                { name: 'A',  L: 5, a: 0,  sig: 3 },
                { name: 'E',  L: 2, a: 0,  sig: 4 },
                { name: 'B',  L: 6, a: 0,  sig: 5 },
                { name: 'F♯', L: 3, a: 1,  sig: 6 },
                { name: 'D♭', L: 1, a: -1, sig: -5 },
                { name: 'A♭', L: 5, a: -1, sig: -4 },
                { name: 'E♭', L: 2, a: -1, sig: -3 },
                { name: 'B♭', L: 6, a: -1, sig: -2 },
                { name: 'F',  L: 3, a: 0,  sig: -1 }
            ];
            var MAJ_Q = ['', 'm', 'm', '', '', 'm', 'dim'];
            var MAJ_R = ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°'];
            var MIN_Q = ['m', 'dim', '', 'm', 'm', '', ''];
            var MIN_R = ['i', 'ii°', 'III', 'iv', 'v', 'VI', 'VII'];

            var svg = document.getElementById('c5Svg');
            var nameEl = document.getElementById('c5Name');
            var sigEl = document.getElementById('c5Sig');
            var scaleEl = document.getElementById('c5Scale');
            var chordsEl = document.getElementById('c5Chords');
            var playBtn = document.getElementById('c5Play');

            var CX = 160, CY = 160, R1 = 152, R2 = 106, R3 = 62;
            var sel = { i: 0, mode: 'major' };
            var hubText = null;

            function polar(r, deg) {
                var rad = (deg - 90) * Math.PI / 180;
                return [CX + r * Math.cos(rad), CY + r * Math.sin(rad)];
            }

            function segPath(rIn, rOut, a1, a2) {
                var p1 = polar(rOut, a1), p2 = polar(rOut, a2);
                var p3 = polar(rIn, a2), p4 = polar(rIn, a1);
                var f = function (n) { return n.toFixed(2); };
                return 'M' + f(p1[0]) + ' ' + f(p1[1]) +
                    ' A' + rOut + ' ' + rOut + ' 0 0 1 ' + f(p2[0]) + ' ' + f(p2[1]) +
                    ' L' + f(p3[0]) + ' ' + f(p3[1]) +
                    ' A' + rIn + ' ' + rIn + ' 0 0 0 ' + f(p4[0]) + ' ' + f(p4[1]) + ' Z';
            }

            // 大调音阶：字母按级数排，升降由半音差倒推，所以双升双降也对
            function scaleOf(k) {
                var root = ((NAT[k.L] + k.a) % 12 + 12) % 12;
                var out = [];
                for (var i = 0; i < 7; i++) {
                    var L = (k.L + i) % 7;
                    var step = MAJ[i];
                    var target = (root + step) % 12;
                    var alter = target - NAT[L];
                    while (alter > 2) alter -= 12;
                    while (alter < -2) alter += 12;
                    out.push({
                        name: LETTERS[L] + (ALTER_SYM[String(alter)] || ''),
                        semi: target,      // 音级（0–11），判断调内音用
                        abs: root + step,  // 实际音高：从主音往上逐级排，跨八度不回折
                        L: L,
                        a: alter
                    });
                }
                return out;
            }

            // 关系小调：大调第六级起，前两个音落到下一个八度
            function minorOf(sc) {
                var out = [];
                for (var i = 0; i < 7; i++) {
                    var s = sc[(i + 5) % 7];
                    var oct = ((i + 5) >= 7 ? 12 : 0);
                    out.push({
                        name: s.name,
                        semi: s.semi + oct,
                        abs: s.abs + oct
                    });
                }
                return out;
            }

            function minorLabel(k) {
                return scaleOf(k)[5].name + 'm';
            }

            function sigText(n) {
                if (n === 0) return '没有升降号';
                var sharps = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
                var flats = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
                if (n > 0) {
                    return n + ' 个升号：' + sharps.slice(0, n).map(function (x) { return x + '♯'; }).join(' ');
                }
                var m = -n;
                return m + ' 个降号：' + flats.slice(0, m).map(function (x) { return x + '♭'; }).join(' ');
            }

            function accidMark(n) {
                if (n === 0) return '—';
                var ch = n > 0 ? '♯' : '♭';
                var s = '';
                for (var i = 0; i < Math.abs(n); i++) s += ch;
                return s;
            }

            function el(tag, attrs) {
                var e = document.createElementNS(NS, tag);
                Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
                return e;
            }

            function buildSvg() {
                var frag = document.createDocumentFragment();

                KEYS.forEach(function (k, i) {
                    var a1 = i * 30 - 15;
                    var a2 = a1 + 30;

                    [['major', R2, R1], ['minor', R3, R2]].forEach(function (ring) {
                        var mode = ring[0], rIn = ring[1], rOut = ring[2];
                        var g = el('g', { class: 'seg' });
                        var p = el('path', { d: segPath(rIn, rOut, a1, a2) });
                        p.setAttribute('class', 'seg-bg' + (i % 2 ? ' is-alt' : ''));
                        p.dataset.index = i;
                        p.dataset.mode = mode;
                        g.appendChild(p);

                        var m = polar((rIn + rOut) / 2, i * 30);
                        var t = el('text', { x: m[0].toFixed(1), y: m[1].toFixed(1) });
                        t.textContent = mode === 'major' ? k.name : minorLabel(k);
                        g.appendChild(t);
                        frag.appendChild(g);
                    });
                });

                hubText = el('text', { x: CX, y: CY - 3, class: 'c5-hub' });
                frag.appendChild(hubText);

                var hubSub = el('text', { x: CX, y: CY + 15, class: 'c5-hub-sub' });
                hubSub.textContent = '调号';
                frag.appendChild(hubSub);

                svg.appendChild(frag);
            }

            function renderSide() {
                var k = KEYS[sel.i];
                var majorSc = scaleOf(k);
                var isMinor = sel.mode === 'minor';
                var sc = isMinor ? minorOf(majorSc) : majorSc;

                nameEl.textContent = (isMinor ? sc[0].name + ' 小调' : k.name + ' 大调');
                sigEl.textContent = (isMinor ? '关系小调，调号同 ' + k.name + ' 大调 · ' : '') + sigText(k.sig);

                scaleEl.innerHTML = '';
                sc.forEach(function (s, i) {
                    var d = document.createElement('span');
                    d.className = 'c5-deg';
                    d.innerHTML = '<b>' + (i + 1) + '</b>' + s.name;
                    scaleEl.appendChild(d);
                });

                var qual = isMinor ? MIN_Q : MAJ_Q;
                var rom = isMinor ? MIN_R : MAJ_R;
                chordsEl.innerHTML = '';

                // 取第 n 级；跨过七级就整体抬一个八度，免得和弦音高低颠倒
                function at(n) {
                    return sc[n % 7].abs + (n >= 7 ? 12 : 0);
                }

                for (var i = 0; i < 7; i++) {
                    var tones = [sc[i % 7], sc[(i + 2) % 7], sc[(i + 4) % 7]];
                    var pitches = [at(i), at(i + 2), at(i + 4)];
                    var tr = document.createElement('tr');
                    var td1 = document.createElement('td');
                    td1.textContent = rom[i];
                    var td2 = document.createElement('td');
                    td2.textContent = sc[i % 7].name + qual[i];
                    var td3 = document.createElement('td');
                    td3.textContent = tones.map(function (t) { return t.name; }).join(' ');
                    tr.appendChild(td1);
                    tr.appendChild(td2);
                    tr.appendChild(td3);
                    tr.addEventListener('click', (function (semis) {
                        return function () {
                            var c = audioCtx();
                            var midis = semis.map(function (v) { return 48 + v; });
                            blip(c, midis, c.currentTime + 0.04, 0.95, 0.04, 0.12);
                        };
                    })(pitches));
                    chordsEl.appendChild(tr);
                }
            }

            function render() {
                Array.prototype.forEach.call(svg.querySelectorAll('.seg-bg'), function (p) {
                    var on = parseInt(p.dataset.index, 10) === sel.i && p.dataset.mode === sel.mode;
                    p.classList.toggle('is-on', on);
                    p.parentNode.classList.toggle('is-on', on);
                });
                hubText.textContent = accidMark(KEYS[sel.i].sig);
                renderSide();
            }

            svg.addEventListener('click', function (e) {
                var t = e.target;
                if (!t.dataset || t.dataset.index === undefined) return;
                var i = parseInt(t.dataset.index, 10);
                var mode = t.dataset.mode;
                if (i === sel.i && mode === sel.mode) return;
                sel.i = i;
                sel.mode = mode;
                render();
            });

            playBtn.addEventListener('click', function () {
                var k = KEYS[sel.i];
                var majorSc = scaleOf(k);
                var sc = sel.mode === 'minor' ? minorOf(majorSc) : majorSc;
                var semis = sc.map(function (s) { return s.abs; });
                semis.push(semis[0] + 12);

                var c = audioCtx();
                var t0 = c.currentTime + 0.05;
                semis.forEach(function (s, i) {
                    blip(c, [48 + s], t0 + i * 0.3, 0.28, 0, 0.15);
                });
            });

            buildSvg();
            render();
        })();
        }

        // ===================================================================
        // 六、和弦速查
        // ===================================================================
        // ===================================================================
        // 和弦公共数据：和弦速查 / 进行练习 / 指板识别共用
        // ===================================================================
        var CHORD = (function () {
            var NAT = [0, 2, 4, 5, 7, 9, 11];
            var LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
            var ALTER_SYM = { '-2': '♭♭', '-1': '♭', '0': '', '1': '♯', '2': '♯♯' };
            var ROOT_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
            var FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
            var ROOT_L = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
            var ROOT_A = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
            // 一弦到六弦的空弦音级：s = 0 是一弦（细弦），画在指板图最上面
            var STR_PC = [4, 11, 7, 2, 9, 4];

            var TYPES = [
                { id: 'maj',  label: '大三',   suffix: '',     degs: [1, 3, 5],       ivs: [0, 4, 7] },
                { id: 'min',  label: '小三',   suffix: 'm',    degs: [1, 3, 5],       ivs: [0, 3, 7] },
                { id: '7',    label: '属七',   suffix: '7',    degs: [1, 3, 5, 7],    ivs: [0, 4, 7, 10] },
                { id: 'maj7', label: '大七',   suffix: 'maj7', degs: [1, 3, 5, 7],    ivs: [0, 4, 7, 11] },
                { id: 'm7',   label: '小七',   suffix: 'm7',   degs: [1, 3, 5, 7],    ivs: [0, 3, 7, 10] },
                { id: 'm7b5', label: '半减七', suffix: 'm7♭5', degs: [1, 3, 5, 7],    ivs: [0, 3, 6, 10] },
                { id: 'dim',  label: '减三',   suffix: 'dim',  degs: [1, 3, 5],       ivs: [0, 3, 6] },
                { id: 'dim7', label: '减七',   suffix: 'dim7', degs: [1, 3, 5, 7],    ivs: [0, 3, 6, 9] },
                { id: 'aug',  label: '增三',   suffix: 'aug',  degs: [1, 3, 5],       ivs: [0, 4, 8] },
                { id: 'sus2', label: '挂二',   suffix: 'sus2', degs: [1, 2, 5],       ivs: [0, 2, 7] },
                { id: 'sus4', label: '挂四',   suffix: 'sus4', degs: [1, 4, 5],       ivs: [0, 5, 7] },
                { id: '6',    label: '大六',   suffix: '6',    degs: [1, 3, 5, 6],    ivs: [0, 4, 7, 9] },
                { id: 'm6',   label: '小六',   suffix: 'm6',   degs: [1, 3, 5, 6],    ivs: [0, 3, 7, 9] },
                { id: 'add9', label: '加九',   suffix: 'add9', degs: [1, 3, 5, 9],    ivs: [0, 4, 7, 14] },
                { id: '9',    label: '属九',   suffix: '9',    degs: [1, 3, 5, 7, 9], ivs: [0, 4, 7, 10, 14] }
            ];

            // 常用开放把位：六弦到一弦，-1 不弹，0 空弦
            var OPEN_SHAPES = {
                '0:maj': [-1, 3, 2, 0, 1, 0],
                '0:maj7': [-1, 3, 2, 0, 0, 0],
                '0:7': [-1, 3, 2, 3, 1, 0],
                '2:maj': [-1, -1, 0, 2, 3, 2],
                '2:min': [-1, -1, 0, 2, 3, 1],
                '2:7': [-1, -1, 0, 2, 1, 2],
                '4:maj': [0, 2, 2, 1, 0, 0],
                '4:min': [0, 2, 2, 0, 0, 0],
                '4:7': [0, 2, 0, 1, 0, 0],
                '5:maj': [1, 3, 3, 2, 1, 1],
                '7:maj': [3, 2, 0, 0, 0, 3],
                '7:7': [3, 2, 0, 0, 0, 1],
                '9:maj': [-1, 0, 2, 2, 2, 0],
                '9:min': [-1, 0, 2, 2, 1, 0],
                '9:7': [-1, 0, 2, 0, 2, 0],
                '11:7': [-1, 2, 1, 2, 0, 2],
                '11:min': [-1, 2, 4, 4, 3, 2]
            };

            // 可平移的横按指型：e 为六弦根音 E 型，a 为五弦根音 A 型（六弦到一弦的相对品位，-1 不弹）
            var BARRE = {
                maj:   { e: [0, 2, 2, 1, 0, 0],  a: [-1, 0, 2, 2, 2, 0] },
                min:   { e: [0, 2, 2, 0, 0, 0],  a: [-1, 0, 2, 2, 1, 0] },
                '7':   { e: [0, 2, 0, 1, 0, 0],  a: [-1, 0, 2, 0, 2, 0] },
                maj7:  { e: [0, 2, 1, 1, 0, 0],  a: [-1, 0, 2, 1, 2, 0] },
                m7:    { e: [0, 2, 0, 0, 0, 0],  a: [-1, 0, 2, 0, 1, 0] },
                m7b5:  { e: [0, 1, 0, 0, 3, 0],  a: [-1, 0, 1, 0, 1, -1] },
                dim:   { e: [0, 1, 2, 0, -1, -1], a: [-1, 0, 1, 2, 1, -1] },
                dim7:  { e: [0, 1, 2, 0, 2, 0],  a: [-1, 0, 1, 2, 1, 2] },
                aug:   { e: [0, 3, 2, 1, 1, 0],  a: [-1, 0, 3, 2, 2, 1] },
                sus2:  { a: [-1, 0, 2, 2, 0, 0] },
                sus4:  { e: [0, 2, 2, 2, 0, 0],  a: [-1, 0, 2, 2, 3, 0] },
                '6':   { e: [0, 2, 2, 1, 2, 0],  a: [-1, 0, 2, 2, 2, 2] },
                m6:    { e: [0, 2, 2, 0, 2, 0],  a: [-1, 0, 2, 2, 1, 2] },
                add9:  { e: [0, 2, 2, 1, 0, 2] },
                '9':   { e: [0, 2, 0, 1, 0, 2] }
            };

            var BY_ID = {};
            TYPES.forEach(function (t) { BY_ID[t.id] = t; });

            // 写法 → 类型 id。大小写有别：M7 是大七，m7 是小七
            var SUFFIX = {
                '': 'maj', 'maj': 'maj', 'M': 'maj', 'Ma': 'maj', 'MA': 'maj', 'Δ': 'maj',
                'm': 'min', 'min': 'min', '-': 'min',
                '7': '7', 'dom7': '7',
                'maj7': 'maj7', 'M7': 'maj7', 'Ma7': 'maj7', 'MA7': 'maj7', 'Δ7': 'maj7',
                'm7': 'm7', 'min7': 'm7', '-7': 'm7',
                'm7b5': 'm7b5', 'm7♭5': 'm7b5', 'ø': 'm7b5', 'ø7': 'm7b5',
                'dim': 'dim', '°': 'dim', 'o': 'dim',
                'dim7': 'dim7', '°7': 'dim7', 'o7': 'dim7',
                'aug': 'aug', '+': 'aug', '+5': 'aug',
                'sus2': 'sus2',
                'sus4': 'sus4', 'sus': 'sus4',
                '6': '6', 'm6': 'm6', 'min6': 'm6', '-6': 'm6',
                'add9': 'add9',
                '9': '9'
            };

            function pcOf(pc) {
                return (NAT[ROOT_L[pc]] + ROOT_A[pc]) % 12;
            }

            function setKey(pcs) {
                return pcs.slice().sort(function (a, b) { return a - b; }).join(',');
            }

            // root 可选：传进 parse 的结果，就按用户写的根音拼写推组成音（B♭ 而不是 A♯）
            function tonesOf(pc, type, root) {
                var L = root ? root.li : ROOT_L[pc];
                var rootSemi = root ? root.semi : pcOf(pc);
                return {
                    rootSemi: rootSemi,
                    tones: type.ivs.map(function (semi, idx) {
                        var deg = type.degs[idx];
                        var tl = (L + deg - 1) % 7;
                        var target = (rootSemi + semi) % 12;
                        var alt = target - NAT[tl];
                        while (alt > 2) alt -= 12;
                        while (alt < -2) alt += 12;
                        return {
                            name: LETTERS[tl] + (ALTER_SYM[String(alt)] || ''),
                            pc: target,
                            deg: deg,
                            alt: alt
                        };
                    })
                };
            }

            // 指型从六弦到一弦排列，空弦音级按六弦到一弦写；最多列 6 个不同把位
            var SHAPE_STR = [4, 9, 2, 7, 11, 4];
            var SHAPE_MAX = 6;
            var SHAPE_TOP = 15;
            var shapeCache = {};

            function shift(shape, f) {
                return shape.map(function (v) { return v < 0 ? -1 : v + f; });
            }

            // 和弦音的必需/可用音级：四个音以上的和弦允许省掉纯五度，其余特征音必须齐全
            function shapeSpec(pc, type) {
                var four = type.degs.length >= 4;
                var req = [], all = [];
                type.ivs.forEach(function (iv, i) {
                    var off = ((iv % 12) + 12) % 12;
                    var p = (pc + off) % 12;
                    if (all.indexOf(p) < 0) all.push(p);
                    if (!(four && type.degs[i] === 5 && off === 7) && req.indexOf(p) < 0) req.push(p);
                });
                return { pc: pc, req: req, all: all };
            }

            // 估算左手指法数：相邻同品可合用一根手指，最低品可横按；超过 4 指的不算可弹指型
            function fingerGroups(arr, cf, ct, barreF) {
                var n = 0, prev = -1;
                for (var s = 0; s < 6; s++) {
                    var f = arr[s];
                    if (f <= 0) { prev = -1; continue; }
                    if (s >= cf && s <= ct && f === barreF) { prev = -1; continue; }
                    if (prev !== f) n++;
                    prev = f;
                }
                return n;
            }

            function shapeFingers(arr) {
                var best = fingerGroups(arr, -1, -1, -1);
                var minF = 0;
                for (var i = 0; i < 6; i++) if (arr[i] > 0 && (!minF || arr[i] < minF)) minF = arr[i];
                if (!minF) return 0;
                var s = 0;
                while (s < 6) {
                    if (arr[s] >= minF) {
                        var a = s;
                        while (s < 6 && arr[s] >= minF) s++;
                        var b = s - 1, eqs = 0;
                        for (var k = a; k <= b; k++) if (arr[k] === minF) eqs++;
                        if (eqs >= 2 && b > a) {
                            var n = 1 + fingerGroups(arr, a, b, minF);
                            if (n < best) best = n;
                        }
                    } else s++;
                }
                return best;
            }

            function shapeStats(arr, spec) {
                var sounding = 0, first = -1, seen = [];
                for (var s = 0; s < 6; s++) {
                    if (arr[s] < 0) continue;
                    sounding++;
                    if (first < 0) first = s;
                    var p = (SHAPE_STR[s] + arr[s]) % 12;
                    if (seen.indexOf(p) < 0) seen.push(p);
                }
                if (sounding < 4 || first < 0 || first > 3) return null;
                if ((SHAPE_STR[first] + arr[first]) % 12 !== spec.pc) return null;
                for (var i = 0; i < spec.all.length; i++) if (seen.indexOf(spec.all[i]) < 0) return null;
                for (var j = 0; j < spec.req.length; j++) if (seen.indexOf(spec.req[j]) < 0) return null;
                var minF = 99, maxF = 0, hasOpen = false;
                for (var t = 0; t < 6; t++) {
                    if (arr[t] === 0) hasOpen = true;
                    if (arr[t] > 0) {
                        if (arr[t] < minF) minF = arr[t];
                        if (arr[t] > maxF) maxF = arr[t];
                    }
                }
                if (minF === 99) { minF = 0; maxF = 0; }
                if (hasOpen && maxF > 4) return null;
                var span = maxF ? maxF - minF : 0;
                var barreMin = false;
                if (minF > 0) {
                    var q = 0;
                    while (q < 6) {
                        if (arr[q] >= minF) {
                            var qa = q;
                            while (q < 6 && arr[q] >= minF) q++;
                            var qb = q - 1, eqs = 0;
                            for (var k2 = qa; k2 <= qb; k2++) if (arr[k2] === minF) eqs++;
                            if (eqs >= 2) barreMin = true;
                        } else q++;
                    }
                }
                if (span > (barreMin ? 4 : 3)) return null;
                var fingers = shapeFingers(arr);
                if (fingers > 4) return null;
                return { sounding: sounding, first: first, minF: minF, maxF: maxF, hasOpen: hasOpen, span: span, fingers: fingers };
            }

            // 每个 根音 × 类型 都先放常用开放把位和可平移的 E/A 型横按，再枚举不同把位的正位指型补到 6 个
            function shapes(pc, type) {
                var key = pc + ':' + type.id;
                if (shapeCache[key]) return shapeCache[key];
                var spec = shapeSpec(pc, type);
                var reqIdx = {};
                spec.req.forEach(function (p, i) { reqIdx[p] = i; });
                var full = (1 << spec.req.length) - 1;
                var opts = [], suffix = [0, 0, 0, 0, 0, 0, 0];
                for (var s = 0; s < 6; s++) {
                    var list0 = [-1];
                    for (var f0 = 0; f0 <= SHAPE_TOP; f0++) {
                        if (spec.all.indexOf((SHAPE_STR[s] + f0) % 12) >= 0) list0.push(f0);
                    }
                    opts.push(list0);
                }
                for (var s2 = 5; s2 >= 0; s2--) {
                    var m = suffix[s2 + 1];
                    for (var oi = 0; oi < opts[s2].length; oi++) {
                        var of = opts[s2][oi];
                        if (of >= 0) {
                            var op = (SHAPE_STR[s2] + of) % 12;
                            if (reqIdx[op] !== undefined) m |= 1 << reqIdx[op];
                        }
                    }
                    suffix[s2] = m;
                }

                var cands = [], arr = [0, 0, 0, 0, 0, 0];
                function dfs(s, mask, started, muted) {
                    if ((mask | suffix[s]) !== full) return;
                    if (s === 6) {
                        if (mask !== full) return;
                        var st = shapeStats(arr, spec);
                        if (st) cands.push({ frets: arr.slice(), st: st });
                        return;
                    }
                    var list = opts[s];
                    for (var i = 0; i < list.length; i++) {
                        var f = list[i];
                        arr[s] = f;
                        if (f < 0) {
                            dfs(s + 1, mask, started, started ? true : muted);
                        } else {
                            if (muted) continue;
                            var p = (SHAPE_STR[s] + f) % 12;
                            var ni = reqIdx[p];
                            dfs(s + 1, ni !== undefined ? (mask | (1 << ni)) : mask, true, false);
                        }
                    }
                }
                dfs(0, 0, false, false);

                var out = [], seen = {}, used = {};
                function add(frets, label, bk) {
                    var k = frets.join(',');
                    if (seen[k]) return false;
                    var st = shapeStats(frets, spec);
                    if (!st || st.fingers > 4) return false;
                    seen[k] = 1;
                    out.push({ frets: frets.slice(), label: label, st: st, baseKey: bk });
                    if (bk) used[bk] = 1;
                    return true;
                }
                var curated = OPEN_SHAPES[key];
                if (curated) {
                    var cMin = 99;
                    curated.forEach(function (v) { if (v > 0 && v < cMin) cMin = v; });
                    add(curated, curated.indexOf(0) >= 0 ? '开放把位' : '常用把位', curated.indexOf(0) >= 0 ? 'open' : 'p' + cMin);
                }
                var tpl = BARRE[type.id] || {};
                var f5 = ((pc - 9) % 12 + 12) % 12;
                var f6 = ((pc - 4) % 12 + 12) % 12;
                if (tpl.a) {
                    var fa = shift(tpl.a, f5);
                    if (Math.max.apply(null, fa) <= SHAPE_TOP) {
                        add(fa, f5 === 0 ? '开放把位' : 'A 型 · 第 ' + f5 + ' 品', fa.indexOf(0) >= 0 ? 'open' : 'p' + f5);
                    }
                }
                if (tpl.e) {
                    var fe = shift(tpl.e, f6);
                    if (Math.max.apply(null, fe) <= SHAPE_TOP) {
                        add(fe, f6 === 0 ? '开放把位' : 'E 型 · 第 ' + f6 + ' 品', fe.indexOf(0) >= 0 ? 'open' : 'p' + f6);
                    }
                }

                var scored = [];
                cands.forEach(function (c) {
                    var k = c.frets.join(',');
                    if (seen[k]) return;
                    var st = c.st;
                    var bk = st.hasOpen ? 'open' : 'p' + st.minF;
                    if (used[bk]) return;
                    var tr = 0;
                    for (var i = 5; i >= 0; i--) { if (c.frets[i] >= 0) break; tr++; }
                    var score = st.fingers * 12 + st.span * 3 + (st.hasOpen ? 0 : st.minF * 0.8) +
                        (st.first === 0 ? 0 : st.first === 1 ? 0.5 : 2.5) - st.sounding * 1.5 + tr * 0.6;
                    scored.push({ frets: c.frets, st: st, bk: bk, score: score });
                });
                scored.sort(function (x, y) {
                    return x.st.minF - y.st.minF || x.score - y.score || y.st.sounding - x.st.sounding;
                });
                for (var si = 0; si < scored.length && out.length < SHAPE_MAX; si++) {
                    var sc = scored[si];
                    if (used[sc.bk]) continue;
                    var lbl = sc.st.hasOpen ? '开放把位' : '第 ' + sc.st.minF + ' 品';
                    if (add(sc.frets, lbl, sc.bk)) used[sc.bk] = 1;
                }
                out.sort(function (x, y) {
                    var xv = x.baseKey === 'open' ? 0 : x.st.minF;
                    var yv = y.baseKey === 'open' ? 0 : y.st.minF;
                    return xv - yv;
                });
                shapeCache[key] = out;
                return out;
            }

            function svg(frets) {
                var NStr = 6, NFret = 5;
                var x0 = 20, y0 = 30, sx = 16, sy = 21;
                var maxF = 0;
                frets.forEach(function (f) { if (f > maxF) maxF = f; });

                var pressed = frets.filter(function (f) { return f > 0; });
                var start = 1;
                if (maxF > NFret && pressed.length) {
                    start = Math.min.apply(null, pressed);
                }

                var parts = [];
                var k, y, x;
                for (k = 0; k <= NFret; k++) {
                    y = y0 + k * sy;
                    parts.push('<line class="' + (k === 0 && start === 1 ? 'nut' : 'str') +
                        '" x1="' + x0 + '" y1="' + y + '" x2="' + (x0 + (NStr - 1) * sx) + '" y2="' + y + '" />');
                }
                for (var i = 0; i < NStr; i++) {
                    x = x0 + i * sx;
                    parts.push('<line class="str" x1="' + x + '" y1="' + y0 + '" x2="' + x +
                        '" y2="' + (y0 + NFret * sy) + '" />');
                }
                frets.forEach(function (f, i) {
                    x = x0 + i * sx;
                    if (f < 0) {
                        parts.push('<text class="mark" x="' + x + '" y="' + (y0 - 8) + '">×</text>');
                    } else if (f === 0) {
                        parts.push('<text class="mark" x="' + x + '" y="' + (y0 - 8) + '">○</text>');
                    } else {
                        var rel = f - start;
                        if (rel >= 0 && rel < NFret) {
                            parts.push('<circle class="dot" cx="' + x + '" cy="' +
                                (y0 + (rel + 0.5) * sy) + '" r="5.4" />');
                        }
                    }
                });
                if (start > 1) {
                    parts.push('<text class="fret-no" x="10" y="' + (y0 + 0.5 * sy) + '">' + start + 'fr</text>');
                }
                return '<svg viewBox="0 0 116 148" role="img">' + parts.join('') + '</svg>';
            }

            // 建议指法：1=食指 2=中指 3=无名指 4=小指。四指以内优先每弦一指，超过四指时用最少的横按/小横按覆盖
            function fingerPlan(frets) {
                var fingers = [0, 0, 0, 0, 0, 0];
                var fretted = [], i;
                for (i = 0; i < 6; i++) if (frets[i] > 0) fretted.push(i);
                if (!fretted.length) return { fingers: fingers, barres: [], ok: true };

                if (fretted.length <= 4) {
                    var order = fretted.slice().sort(function (a, b) { return frets[a] - frets[b] || a - b; });
                    for (i = 0; i < order.length; i++) fingers[order[i]] = i + 1;
                    return { fingers: fingers, barres: [], ok: true };
                }

                // 候选横按：同一品两端有音、中间各弦品位不低于它且不是空弦/制音
                var cands = [];
                for (var a = 0; a < 6; a++) {
                    var f = frets[a];
                    if (f <= 0) continue;
                    var b = a;
                    while (b + 1 < 6 && frets[b + 1] > 0 && frets[b + 1] >= f) b++;
                    while (b > a && frets[b] !== f) b--;
                    if (b > a) {
                        var covers = [];
                        for (var j = a; j <= b; j++) if (frets[j] === f) covers.push(j);
                        if (covers.length >= 2) cands.push({ a: a, b: b, fret: f, covers: covers });
                    }
                }

                var used = [false, false, false, false, false, false];
                var best = null;
                function dfs(actions) {
                    if (best && actions.length >= best.length) return;
                    var first = -1;
                    for (var s = 0; s < 6; s++) {
                        if (frets[s] > 0 && !used[s]) { first = s; break; }
                    }
                    if (first < 0) {
                        if (!best || actions.length < best.length) best = actions.slice();
                        return;
                    }
                    if (actions.length >= 4) return;

                    used[first] = true;
                    actions.push({ type: 'single', a: first, b: first, fret: frets[first], covers: [first] });
                    dfs(actions);
                    actions.pop();
                    used[first] = false;

                    for (var ci = 0; ci < cands.length; ci++) {
                        var c = cands[ci];
                        if (c.a !== first) continue;
                        for (var q = 0; q < c.covers.length; q++) used[c.covers[q]] = true;
                        actions.push({ type: 'barre', a: c.a, b: c.b, fret: c.fret, covers: c.covers });
                        dfs(actions);
                        actions.pop();
                        for (var q2 = 0; q2 < c.covers.length; q2++) used[c.covers[q2]] = false;
                    }
                }
                dfs([]);

                if (!best || best.length > 4) {
                    return { fingers: [0, 0, 0, 0, 0, 0], barres: [], ok: false };
                }
                best.sort(function (x, y) {
                    if (x.fret !== y.fret) return x.fret - y.fret;
                    var xb = x.type === 'barre' ? 0 : 1;
                    var yb = y.type === 'barre' ? 0 : 1;
                    if (xb !== yb) return xb - yb;
                    return x.a - y.a;
                });
                var barres = [];
                for (var fi = 0; fi < best.length; fi++) {
                    var act = best[fi];
                    var fnum = fi + 1;
                    for (var c2 = 0; c2 < act.covers.length; c2++) fingers[act.covers[c2]] = fnum;
                    if (act.type === 'barre') {
                        barres.push({ a: act.a, b: act.b, fret: act.fret, finger: fnum });
                    }
                }
                return { fingers: fingers, barres: barres, ok: true };
            }

            // 把六弦品位数组解析成每根弦的音名、和弦音级和根音标记
            function shapeDetail(frets, pc, type) {
                var info = tonesOf(pc, type);
                var byPc = {};
                info.tones.forEach(function (t) { byPc[t.pc] = t; });
                var notes = frets.map(function (f, i) {
                    if (f < 0) {
                        return { i: i, str: 6 - i, fret: -1, mute: true, open: false, pc: -1, name: '', deg: 0, alt: 0, isRoot: false };
                    }
                    var p = (SHAPE_STR[i] + f) % 12;
                    var t = byPc[p];
                    return {
                        i: i, str: 6 - i, fret: f, mute: false, open: f === 0,
                        pc: p,
                        name: t ? t.name : ROOT_NAMES[p],
                        deg: t ? t.deg : 0,
                        alt: t ? t.alt : 0,
                        isRoot: p === info.rootSemi
                    };
                });
                var plan = fingerPlan(frets);
                var sounding = 0;
                notes.forEach(function (n) { if (!n.mute) sounding++; });
                return {
                    tones: info.tones,
                    notes: notes,
                    fingers: plan.fingers,
                    barres: plan.barres,
                    fingerOk: plan.ok,
                    sounding: sounding
                };
            }

            // 弹窗用大指板图：音名视图在圆点里写音名，指法视图写手指编号并画横按条
            function detailSvg(frets, detail, view) {
                var NStr = 6, NFret = 5;
                var x0 = 34, y0 = 40, sx = 22, sy = 27, r = 10.2;
                var maxF = 0, i, k, x, y;
                frets.forEach(function (f) { if (f > maxF) maxF = f; });
                var pressed = frets.filter(function (f) { return f > 0; });
                var start = 1;
                if (maxF > NFret && pressed.length) start = Math.min.apply(null, pressed);
                var fingerView = view === 'finger' && detail.fingerOk;
                var parts = [];

                for (k = 0; k <= NFret; k++) {
                    y = y0 + k * sy;
                    parts.push('<line class="' + (k === 0 && start === 1 ? 'nut' : 'str') +
                        '" x1="' + x0 + '" y1="' + y + '" x2="' + (x0 + (NStr - 1) * sx) + '" y2="' + y + '" />');
                }
                for (i = 0; i < NStr; i++) {
                    x = x0 + i * sx;
                    parts.push('<line class="str" x1="' + x + '" y1="' + y0 + '" x2="' + x + '" y2="' + (y0 + NFret * sy) + '" />');
                    parts.push('<text class="str-no" x="' + x + '" y="' + (y0 + NFret * sy + 17) + '">' + (6 - i) + '</text>');
                }

                if (fingerView && detail.barres && detail.barres.length) {
                    detail.barres.forEach(function (b) {
                        var by = y0 + (b.fret - start + 0.5) * sy;
                        var bx1 = x0 + b.a * sx - r + 1;
                        var bx2 = x0 + b.b * sx + r - 1;
                        parts.push('<rect class="barre" x="' + bx1 + '" y="' + (by - r + 1) +
                            '" width="' + (bx2 - bx1) + '" height="' + (2 * r - 2) + '" rx="' + (r - 1) + '" />');
                        parts.push('<text class="dot-txt is-finger" x="' + ((bx1 + bx2) / 2) + '" y="' + (by + 4.2) + '">' + b.finger + '</text>');
                    });
                }

                frets.forEach(function (f, idx) {
                    x = x0 + idx * sx;
                    if (f < 0) {
                        parts.push('<text class="mark" x="' + x + '" y="' + (y0 - 14) + '">×</text>');
                    } else if (f === 0) {
                        parts.push('<text class="mark" x="' + x + '" y="' + (y0 - 14) + '">○</text>');
                    } else {
                        var rel = f - start;
                        if (rel < 0 || rel >= NFret) return;
                        y = y0 + (rel + 0.5) * sy;
                        var info = detail.notes[idx];
                        if (fingerView) {
                            var barCovered = false;
                            if (detail.barres) {
                                for (var bq = 0; bq < detail.barres.length; bq++) {
                                    var bb = detail.barres[bq];
                                    if (idx >= bb.a && idx <= bb.b && f === bb.fret) { barCovered = true; break; }
                                }
                            }
                            if (barCovered) return;
                            var fin = detail.fingers[idx];
                            parts.push('<circle class="dot' + (info.isRoot ? ' is-root' : '') + '" cx="' + x + '" cy="' + y + '" r="' + r + '" />');
                            if (fin) {
                                parts.push('<text class="dot-txt is-finger' + (info.isRoot ? ' is-root' : '') + '" x="' + x +
                                    '" y="' + (y + 4.2) + '">' + fin + '</text>');
                            }
                        } else {
                            parts.push('<circle class="dot' + (info.isRoot ? ' is-root' : '') + '" cx="' + x + '" cy="' + y + '" r="' + r + '" />');
                            var fs = info.name.length > 1 ? 10 : 12;
                            parts.push('<text class="dot-txt' + (info.isRoot ? ' is-root' : '') + '" x="' + x + '" y="' +
                                (y + fs * 0.36) + '" font-size="' + fs + '">' + info.name + '</text>');
                        }
                    }
                });
                if (start > 1) {
                    parts.push('<text class="fret-no" x="11" y="' + (y0 + 0.5 * sy + 4) + '">' + start + 'fr</text>');
                }
                return '<svg class="ch-modal-svg" viewBox="0 0 168 204" role="img">' + parts.join('') + '</svg>';
            }

            // ===== 进行练习的扩展和弦解析 =====
            // 和弦速查仍只列 15 种带指型的类型；进行练习按通用和弦记号解析，覆盖 5、6/9、9、11、13、sus、add、变化音等写法
            var EXT_CACHE = {};
            var EXT_SPECIAL = {
                '5':    { id: '5',    label: '强力和弦', suffix: '5',    degs: [1, 5],          ivs: [0, 7] },
                '6/9':  { id: '6/9',  label: '六九',     suffix: '6/9',  degs: [1, 3, 5, 6, 9], ivs: [0, 4, 7, 9, 14] },
                'm6/9': { id: 'm6/9', label: '小六九',   suffix: 'm6/9', degs: [1, 3, 5, 6, 9], ivs: [0, 3, 7, 9, 14] }
            };
            var DEG_SEMI = { 1: 0, 2: 2, 3: 4, 4: 5, 5: 7, 6: 9, 7: 11, 9: 14, 11: 17, 13: 21 };

            function normSuffix(suf) {
                var s = String(suf || '').trim();
                s = s.replace(/♯/g, '#').replace(/♭/g, 'b');
                s = s.replace(/[（）()\[\]{}\s,_]/g, '');
                s = s.replace(/Δ|△/g, 'maj');
                if (s === 'ø' || s === 'ø7') return 'm7b5';
                if (/^[°º]$/.test(s) || s === 'o') return 'dim';
                if (/^[°º]7$/.test(s) || s === 'o7') return 'dim7';
                if (s === '+' || s === '+5') return 'aug';
                if (s === '+7') return 'aug7';
                if (s === '69') return '6/9';
                if (s === 'm69') return 'm6/9';
                if (s === '7M' || s === '7maj') return 'maj7';
                if (/^-/.test(s)) s = 'm' + s.slice(1);
                var mm = /^(?:min|Min|MIN|m)(?:maj|Maj|MAJ|M)(\d*)$/.exec(s);
                if (mm) return 'mMaj' + mm[1];
                s = s.replace(/major/gi, 'maj').replace(/minor/gi, 'm');
                s = s.replace(/^min/i, 'm');
                s = s.replace(/^MAJ/, 'maj').replace(/^Maj/, 'maj');
                s = s.replace(/^DIM/i, 'dim').replace(/^AUG/i, 'aug').replace(/^SUS/i, 'sus');
                s = s.replace(/^ADD/i, 'add').replace(/^NO/i, 'no').replace(/^OMIT/i, 'no');
                s = s.replace(/^MA(?=\d|$)/, 'maj').replace(/^M(?=\d|$)/, 'maj');
                s = s.replace(/^(\d+)-5$/, '$1b5').replace(/^(\d+)\+5$/, '$1#5');
                s = s.replace(/^(m\d+)-5$/, '$1b5').replace(/^(m\d+)\+5$/, '$1#5');
                return s;
            }

            // 通用后缀解析：maj7#11、9sus4、7b9#11、add9、no3、m7b5、13 等组合都能拆
            function buildExtType(s) {
                if (!s) return BY_ID.maj;
                if (EXT_SPECIAL[s]) return EXT_SPECIAL[s];
                if (EXT_CACHE[s]) return EXT_CACHE[s];

                var quality = 'maj', rest = s, explicitMaj = false;
                if (/^maj/.test(rest)) { explicitMaj = true; rest = rest.slice(3); }
                else if (/^min/.test(rest)) { quality = 'min'; rest = rest.slice(3); }
                else if (/^m/.test(rest)) { quality = 'min'; rest = rest.slice(1); }
                else if (/^dim/.test(rest)) { quality = 'dim'; rest = rest.slice(3); }
                else if (/^aug/.test(rest)) { quality = 'aug'; rest = rest.slice(3); }
                else if (/^sus2/.test(rest)) { quality = 'sus2'; rest = rest.slice(4); }
                else if (/^sus4/.test(rest)) { quality = 'sus4'; rest = rest.slice(4); }
                else if (/^sus/.test(rest)) { quality = 'sus4'; rest = rest.slice(3); }

                if (quality !== 'maj') {
                    var mmaj = /^(?:maj|Maj|MAJ|M)/.exec(rest);
                    if (mmaj) { explicitMaj = true; rest = rest.slice(mmaj[0].length); }
                }

                var tones = [];
                function addTone(deg, semi) {
                    for (var i = 0; i < tones.length; i++) {
                        if (tones[i].deg === deg && tones[i].semi === semi) return;
                    }
                    tones.push({ deg: deg, semi: semi });
                }
                function setTone(deg, semi) {
                    var found = false;
                    for (var i = 0; i < tones.length; i++) {
                        if (tones[i].deg === deg) { tones[i].semi = semi; found = true; }
                    }
                    if (!found) tones.push({ deg: deg, semi: semi });
                }
                function removeTone(deg) {
                    tones = tones.filter(function (t) { return t.deg !== deg; });
                }
                function hasDeg(deg) {
                    return tones.some(function (t) { return t.deg === deg; });
                }

                if (quality === 'maj') { addTone(1, 0); addTone(3, 4); addTone(5, 7); }
                else if (quality === 'min') { addTone(1, 0); addTone(3, 3); addTone(5, 7); }
                else if (quality === 'dim') { addTone(1, 0); addTone(3, 3); addTone(5, 6); }
                else if (quality === 'aug') { addTone(1, 0); addTone(3, 4); addTone(5, 8); }
                else if (quality === 'sus2') { addTone(1, 0); addTone(2, 2); addTone(5, 7); }
                else if (quality === 'sus4') { addTone(1, 0); addTone(4, 5); addTone(5, 7); }

                function seventhSemi() {
                    if (explicitMaj) return 11;
                    return quality === 'dim' ? 9 : 10;
                }

                var i = 0;
                while (i < rest.length) {
                    var sub = rest.slice(i);
                    if (sub.indexOf('sus2') === 0) { removeTone(3); addTone(2, 2); i += 4; continue; }
                    if (sub.indexOf('sus4') === 0) { removeTone(3); addTone(4, 5); i += 4; continue; }
                    if (sub.indexOf('sus') === 0) { removeTone(3); addTone(4, 5); i += 3; continue; }
                    if (sub.indexOf('alt') === 0) {
                        if (!hasDeg(7)) addTone(7, 10);
                        removeTone(5);
                        removeTone(9);
                        addTone(5, 6); addTone(5, 8);
                        addTone(9, 13); addTone(9, 15);
                        i += 3;
                        continue;
                    }
                    if (sub.indexOf('maj') === 0) { explicitMaj = true; i += 3; continue; }

                    var wm = /^(add|no|omit)([b#]?)(\d+)/.exec(sub);
                    if (wm) {
                        var wdeg = parseInt(wm[3], 10);
                        if (!DEG_SEMI.hasOwnProperty(String(wdeg))) return null;
                        var walt = wm[2] === 'b' ? -1 : wm[2] === '#' ? 1 : 0;
                        if (wm[1] === 'add') addTone(wdeg, DEG_SEMI[wdeg] + walt);
                        else removeTone(wdeg);
                        i += wm[0].length;
                        continue;
                    }

                    var tm = /^([b#]?)(\d+)/.exec(sub);
                    if (!tm) return null;
                    var deg = parseInt(tm[2], 10);
                    if (!DEG_SEMI.hasOwnProperty(String(deg))) return null;
                    var alter = tm[1] === 'b' ? -1 : tm[1] === '#' ? 1 : 0;
                    if (alter) {
                        if (deg === 3 || deg === 5 || deg === 6 || deg === 7) {
                            setTone(deg, DEG_SEMI[deg] + alter);
                        } else {
                            // 降/升九音、十一音等替换掉同度自然音；同时写 b9 与 #9 时两个都保留
                            for (var ti = tones.length - 1; ti >= 0; ti--) {
                                if (tones[ti].deg === deg && tones[ti].semi === DEG_SEMI[deg]) tones.splice(ti, 1);
                            }
                            addTone(deg, DEG_SEMI[deg] + alter);
                        }
                    } else if (deg === 5) {
                        removeTone(3);
                        setTone(5, 7);
                    } else if (deg === 6) {
                        addTone(6, 9);
                    } else if (deg === 7) {
                        addTone(7, seventhSemi());
                    } else if (deg === 9) {
                        if (!hasDeg(7)) addTone(7, seventhSemi());
                        addTone(9, 14);
                    } else if (deg === 11) {
                        if (!hasDeg(7)) addTone(7, seventhSemi());
                        if (!hasDeg(9)) addTone(9, 14);
                        addTone(11, 17);
                    } else if (deg === 13) {
                        if (!hasDeg(7)) addTone(7, seventhSemi());
                        if (!hasDeg(9)) addTone(9, 14);
                        addTone(13, 21);
                    } else if (deg === 2 || deg === 4) {
                        addTone(deg, DEG_SEMI[deg]);
                    } else {
                        return null;
                    }
                    i += tm[0].length;
                }

                if (!tones.length) return null;
                tones.sort(function (a, b) { return a.semi - b.semi; });
                var dispSuf = /^[b#]/.test(s) ? '(' + s + ')' : s;
                var type = {
                    id: 'ext:' + s,
                    label: s,
                    suffix: dispSuf,
                    degs: tones.map(function (t) { return t.deg; }),
                    ivs: tones.map(function (t) { return t.semi; })
                };
                EXT_CACHE[s] = type;
                return type;
            }

            function lookupType(suf) {
                if (SUFFIX.hasOwnProperty(suf)) return BY_ID[SUFFIX[suf]];
                var ns = normSuffix(suf);
                if (SUFFIX.hasOwnProperty(ns)) return BY_ID[SUFFIX[ns]];
                if (EXT_SPECIAL[ns]) return EXT_SPECIAL[ns];
                return buildExtType(ns);
            }

            // 解析「C」「Am7」「F♯m7♭5」「B♭/D」「C5」「C7b9#11」这类写法
            function parse(text) {
                if (!text) return null;
                var raw = String(text).trim();
                if (!raw) return null;
                raw = raw.replace(/^\((.*)\)$/, '$1').trim();

                // 兼容升降号写在根音前面的写法：#Fm → F#m，bB → Bb
                var lead = /^([#♯b♭])([A-Ga-g])(.*)$/.exec(raw);
                if (lead) raw = lead[2] + lead[1] + lead[3];

                var bass = null, body = raw;
                var bm = /^(.*)\/([A-Ga-g])([#♯b♭]{0,2})$/.exec(raw);
                if (bm) {
                    body = bm[1];
                    var bli = LETTERS.indexOf(bm[2].toUpperCase());
                    var bsemi = NAT[bli], bacc = bm[3], bdisp = '';
                    for (var bi = 0; bi < bacc.length; bi++) {
                        var bup = (bacc.charAt(bi) === '#' || bacc.charAt(bi) === '♯');
                        bsemi += bup ? 1 : -1;
                        bdisp += bup ? '♯' : '♭';
                    }
                    bass = {
                        li: bli,
                        semi: ((bsemi % 12) + 12) % 12,
                        name: LETTERS[bli] + bdisp
                    };
                }

                var m = /^([A-Ga-g])([#♯b♭]{0,2})(.*)$/.exec(body);
                if (!m) return null;

                var li = LETTERS.indexOf(m[1].toUpperCase());
                var acc = m[2];
                var suf = m[3].trim();

                var semi = NAT[li];
                var accDisp = '';
                for (var i = 0; i < acc.length; i++) {
                    var up = (acc.charAt(i) === '#' || acc.charAt(i) === '♯');
                    semi += up ? 1 : -1;
                    accDisp += up ? '♯' : '♭';
                }
                semi = ((semi % 12) + 12) % 12;

                var type = lookupType(suf);
                if (!type) return null;

                var pc = -1, p;
                for (p = 0; p < 12; p++) {
                    if (ROOT_L[p] === li && pcOf(p) === semi) { pc = p; break; }
                }
                if (pc < 0) {
                    for (p = 0; p < 12; p++) {
                        if (pcOf(p) === semi) { pc = p; break; }
                    }
                }

                return {
                    pc: pc,
                    type: type,
                    li: li,
                    semi: semi,
                    rootName: LETTERS[li] + accDisp,
                    bass: bass,
                    label: LETTERS[li] + accDisp + type.suffix + (bass ? '/' + bass.name : '')
                };
            }

            // 把一串和弦写法拆开（空格、逗号、竖线、斜杠都算分隔）
            function parseList(text) {
                var out = [];
                String(text || '').split(/[\s,|、，；;]+/).forEach(function (tok) {
                    if (!tok || /^[-–—]+$/.test(tok)) return;
                    var c = parse(tok);
                    if (c) out.push(c);
                    else out.push({ bad: tok });
                });
                return out;
            }

            // 指板识别专用：完整的和弦定义（不用于上方“和弦速查”的 15 种常用指型）
            // req 是决定和弦性质的必需音程（相对根音的半音数），opt 是允许省略的音程
            var DETECT_TYPES = [
                { id: '5', label: '强力和弦', suffix: '5', degs: [1, 5], ivs: [0, 7], req: [0, 7], opt: [] },
                { id: 'maj', label: '大三和弦', suffix: '', degs: [1, 3, 5], ivs: [0, 4, 7], req: [0, 4], opt: [7] },
                { id: 'min', label: '小三和弦', suffix: 'm', degs: [1, 3, 5], ivs: [0, 3, 7], req: [0, 3], opt: [7] },
                { id: 'dim', label: '减三和弦', suffix: 'dim', degs: [1, 3, 5], ivs: [0, 3, 6], req: [0, 3, 6], opt: [] },
                { id: 'aug', label: '增三和弦', suffix: 'aug', degs: [1, 3, 5], ivs: [0, 4, 8], req: [0, 4, 8], opt: [] },
                { id: 'sus2', label: '挂二和弦', suffix: 'sus2', degs: [1, 2, 5], ivs: [0, 2, 7], req: [0, 2], opt: [7] },
                { id: 'sus4', label: '挂四和弦', suffix: 'sus4', degs: [1, 4, 5], ivs: [0, 5, 7], req: [0, 5], opt: [7] },
                { id: '6', label: '大六和弦', suffix: '6', degs: [1, 3, 5, 6], ivs: [0, 4, 7, 9], req: [0, 4, 9], opt: [7] },
                { id: 'm6', label: '小六和弦', suffix: 'm6', degs: [1, 3, 5, 6], ivs: [0, 3, 7, 9], req: [0, 3, 9], opt: [7] },
                { id: '69', label: '六九和弦', suffix: '6/9', degs: [1, 3, 5, 6, 9], ivs: [0, 4, 7, 9, 2], req: [0, 4, 9, 2], opt: [7] },
                { id: 'm69', label: '小六九和弦', suffix: 'm6/9', degs: [1, 3, 5, 6, 9], ivs: [0, 3, 7, 9, 2], req: [0, 3, 9, 2], opt: [7] },
                { id: '7', label: '属七和弦', suffix: '7', degs: [1, 3, 5, 7], ivs: [0, 4, 7, 10], req: [0, 4, 10], opt: [7] },
                { id: 'maj7', label: '大七和弦', suffix: 'maj7', degs: [1, 3, 5, 7], ivs: [0, 4, 7, 11], req: [0, 4, 11], opt: [7] },
                { id: 'm7', label: '小七和弦', suffix: 'm7', degs: [1, 3, 5, 7], ivs: [0, 3, 7, 10], req: [0, 3, 10], opt: [7] },
                { id: 'mMaj7', label: '小大七和弦', suffix: 'mMaj7', degs: [1, 3, 5, 7], ivs: [0, 3, 7, 11], req: [0, 3, 11], opt: [7] },
                { id: '7sus4', label: '属七挂四和弦', suffix: '7sus4', degs: [1, 4, 5, 7], ivs: [0, 5, 7, 10], req: [0, 5, 10], opt: [7] },
                { id: '7add11', label: '属七加十一和弦', suffix: '7add11', degs: [1, 3, 5, 7, 11], ivs: [0, 4, 7, 10, 5], req: [0, 4, 10, 5], opt: [7] },
                { id: 'maj7s11', label: '大七升十一和弦', suffix: 'maj7♯11', degs: [1, 3, 5, 7, 11], ivs: [0, 4, 7, 11, 6], req: [0, 4, 11, 6], opt: [7] },
                { id: 'm7b5', label: '半减七和弦', suffix: 'm7♭5', degs: [1, 3, 5, 7], ivs: [0, 3, 6, 10], req: [0, 3, 6, 10], opt: [] },
                { id: 'dim7', label: '减七和弦', suffix: 'dim7', degs: [1, 3, 5, 7], ivs: [0, 3, 6, 9], req: [0, 3, 6, 9], opt: [] },
                { id: '7b5', label: '降五属七和弦', suffix: '7♭5', degs: [1, 3, 5, 7], ivs: [0, 4, 6, 10], req: [0, 4, 6, 10], opt: [] },
                { id: '7s5', label: '升五属七和弦', suffix: '7♯5', degs: [1, 3, 5, 7], ivs: [0, 4, 8, 10], req: [0, 4, 8, 10], opt: [] },
                { id: 'add9', label: '加九和弦', suffix: 'add9', degs: [1, 3, 5, 9], ivs: [0, 4, 7, 2], req: [0, 4, 2], opt: [7] },
                { id: 'madd9', label: '小三加九和弦', suffix: 'madd9', degs: [1, 3, 5, 9], ivs: [0, 3, 7, 2], req: [0, 3, 2], opt: [7] },
                { id: '9', label: '属九和弦', suffix: '9', degs: [1, 3, 5, 7, 9], ivs: [0, 4, 7, 10, 2], req: [0, 4, 10, 2], opt: [7] },
                { id: 'maj9', label: '大九和弦', suffix: 'maj9', degs: [1, 3, 5, 7, 9], ivs: [0, 4, 7, 11, 2], req: [0, 4, 11, 2], opt: [7] },
                { id: 'm9', label: '小九和弦', suffix: 'm9', degs: [1, 3, 5, 7, 9], ivs: [0, 3, 7, 10, 2], req: [0, 3, 10, 2], opt: [7] },
                { id: '7b9', label: '属七降九和弦', suffix: '7♭9', degs: [1, 3, 5, 7, 9], ivs: [0, 4, 7, 10, 1], req: [0, 4, 10, 1], opt: [7] },
                { id: '7s9', label: '属七升九和弦', suffix: '7♯9', degs: [1, 3, 5, 7, 9], ivs: [0, 4, 7, 10, 3], req: [0, 4, 10, 3], opt: [7] },
                { id: '9sus4', label: '属九挂四和弦', suffix: '9sus4', degs: [1, 4, 5, 7, 9], ivs: [0, 5, 7, 10, 2], req: [0, 5, 10, 2], opt: [7] },
                { id: '9s11', label: '属九升十一和弦', suffix: '9♯11', degs: [1, 3, 5, 7, 9, 11], ivs: [0, 4, 7, 10, 2, 6], req: [0, 4, 10, 2, 6], opt: [7] },
                { id: 'maj9s11', label: '大九升十一和弦', suffix: 'maj9♯11', degs: [1, 3, 5, 7, 9, 11], ivs: [0, 4, 7, 11, 2, 6], req: [0, 4, 11, 2, 6], opt: [7] },
                { id: '11', label: '属十一和弦', suffix: '11', degs: [1, 3, 5, 7, 9, 11], ivs: [0, 4, 7, 10, 2, 5], req: [0, 4, 10, 5], opt: [7, 2] },
                { id: 'm11', label: '小十一和弦', suffix: 'm11', degs: [1, 3, 5, 7, 9, 11], ivs: [0, 3, 7, 10, 2, 5], req: [0, 3, 10, 5], opt: [7, 2] },
                { id: '13', label: '属十三和弦', suffix: '13', degs: [1, 3, 5, 7, 9, 13], ivs: [0, 4, 7, 10, 2, 9], req: [0, 4, 10, 9], opt: [7, 2] },
                { id: 'maj13', label: '大十三和弦', suffix: 'maj13', degs: [1, 3, 5, 7, 9, 13], ivs: [0, 4, 7, 11, 2, 9], req: [0, 4, 11, 9], opt: [7, 2] },
                { id: 'm13', label: '小十三和弦', suffix: 'm13', degs: [1, 3, 5, 7, 9, 13], ivs: [0, 3, 7, 10, 2, 9], req: [0, 3, 10, 9], opt: [7, 2] },
                { id: '7s11', label: '属七升十一和弦', suffix: '7♯11', degs: [1, 3, 5, 7, 11], ivs: [0, 4, 7, 10, 6], req: [0, 4, 10, 6], opt: [7] },
                { id: '7b13', label: '属七降十三和弦', suffix: '7♭13', degs: [1, 3, 5, 7, 13], ivs: [0, 4, 7, 10, 8], req: [0, 4, 10, 8], opt: [7, 2] },
                { id: 'add11', label: '加十一和弦', suffix: 'add11', degs: [1, 3, 5, 11], ivs: [0, 4, 7, 5], req: [0, 4, 5], opt: [7] }
            ];

            // 根音写法优先用常用调号，避免把 B♭ 写成 A♯、把 E♭ 写成 D♯
            var DETECT_ROOTS = [
                { name: 'C', li: 0 }, { name: 'D♭', li: 1 }, { name: 'D', li: 1 },
                { name: 'E♭', li: 2 }, { name: 'E', li: 2 }, { name: 'F', li: 3 },
                { name: 'F♯', li: 3 }, { name: 'G', li: 4 }, { name: 'A♭', li: 5 },
                { name: 'A', li: 5 }, { name: 'B♭', li: 6 }, { name: 'B', li: 6 }
            ];
            var FB_OPEN_MIDI = [64, 59, 55, 50, 45, 40]; // 1 弦→6 弦
            var INTERVAL_NAMES = ['纯一度', '小二度', '大二度', '小三度', '大三度', '纯四度',
                '三全音', '纯五度', '小六度', '大六度', '小七度', '大七度'];
            var INTERVAL_STEPS = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6];

            var DEG_MAJOR_SEMI = { 1: 0, 2: 2, 3: 4, 4: 5, 5: 7, 6: 9, 7: 11, 9: 2, 11: 5, 13: 9 };
            function degLabel(t, rootPc) {
                var base = DEG_MAJOR_SEMI[t.deg];
                if (base === undefined) base = ((t.deg % 7) * 2) % 12;
                var actual = ((t.pc - rootPc) % 12 + 12) % 12;
                var diff = actual - base;
                while (diff > 6) diff -= 12;
                while (diff < -6) diff += 12;
                return (ALTER_SYM[String(diff)] || '') + t.deg;
            }

            // 同一个音级的升/降两种字母拼法，用于两音音程和不构成和弦时的音名拼写
            var SPELL_OPTIONS = [
                [{ li: 0, alt: 0 }],
                [{ li: 1, alt: -1 }, { li: 0, alt: 1 }],
                [{ li: 1, alt: 0 }],
                [{ li: 2, alt: -1 }, { li: 1, alt: 1 }],
                [{ li: 2, alt: 0 }],
                [{ li: 3, alt: 0 }],
                [{ li: 3, alt: 1 }, { li: 4, alt: -1 }],
                [{ li: 4, alt: 0 }],
                [{ li: 4, alt: 1 }, { li: 5, alt: -1 }],
                [{ li: 5, alt: 0 }],
                [{ li: 6, alt: -1 }, { li: 5, alt: 1 }],
                [{ li: 6, alt: 0 }]
            ];

            function altName(li, alt) {
                return LETTERS[li] + (ALTER_SYM[String(alt)] || '');
            }

            // 从低音向上拼写一组音名：在升降两种方案里选变化记号最少的写法
            // 例如 G♯–A 会写成 G♯→A，而不是 A♭→B♭♭
            function spellSetAbove(bassPc, semis) {
                var opts = SPELL_OPTIONS[bassPc];
                var best = null;
                opts.forEach(function (o) {
                    var names = {};
                    var cost = Math.abs(o.alt);
                    var ok = true;
                    for (var i = 0; i < semis.length; i++) {
                        var sm = ((semis[i] % 12) + 12) % 12;
                        var steps = INTERVAL_STEPS[sm];
                        var tl = (o.li + steps) % 7;
                        var target = (bassPc + sm) % 12;
                        var alt = target - NAT[tl];
                        while (alt > 2) alt -= 12;
                        while (alt < -2) alt += 12;
                        names[sm] = altName(tl, alt);
                        cost += Math.abs(alt);
                        if (Math.abs(alt) > 1) ok = false;
                    }
                    var cand = { bassName: altName(o.li, o.alt), names: names, cost: cost, clean: ok };
                    if (!best ||
                        (cand.clean && !best.clean) ||
                        (cand.clean === best.clean && cand.cost < best.cost)) {
                        best = cand;
                    }
                });
                return best;
            }

            function inversionLabel(type, bassIdx) {
                if (bassIdx <= 0) return '原位';
                var triad = type.degs.length === 3;
                var seventh = type.degs.length === 4 && type.degs[3] === 7;
                if (triad && bassIdx === 1) return '第一转位';
                if (triad && bassIdx === 2) return '第二转位';
                if (seventh && bassIdx >= 1 && bassIdx <= 3) {
                    return ['', '第一转位', '第二转位', '第三转位'][bassIdx];
                }
                return '转位';
            }

            // 一个定义能否覆盖当前音级集合：必需音必须齐全，不能有多余音，缺的只能是 opt 里的音
            function matchDetectType(rootPc, type, order, pcs, bassPc) {
                var present = {};
                pcs.forEach(function (p) { present[p] = true; });
                for (var i = 0; i < type.req.length; i++) {
                    if (!present[(rootPc + type.req[i]) % 12]) return null;
                }
                var want = [];
                type.ivs.forEach(function (iv) {
                    var p = (rootPc + ((iv % 12) + 12) % 12) % 12;
                    if (want.indexOf(p) < 0) want.push(p);
                });
                for (var j = 0; j < pcs.length; j++) {
                    if (want.indexOf(pcs[j]) < 0) return null;
                }
                var missingAllowed = [];
                for (var k = 0; k < type.opt.length; k++) {
                    var op = (rootPc + type.opt[k]) % 12;
                    if (!present[op]) missingAllowed.push(op);
                }
                var missing = want.filter(function (p) { return !present[p]; });
                for (var m = 0; m < missing.length; m++) {
                    if (missingAllowed.indexOf(missing[m]) < 0) return null;
                }

                var info = tonesOf(rootPc, type, { li: DETECT_ROOTS[rootPc].li, semi: rootPc });
                var tones = info.tones.map(function (t) {
                    return {
                        name: t.name,
                        pc: t.pc,
                        deg: t.deg,
                        alt: t.alt,
                        degText: degLabel(t, rootPc)
                    };
                });
                var sounding = tones.filter(function (t) { return !!present[t.pc]; });
                var omitted = tones.filter(function (t) { return !present[t.pc]; });
                var bassTone = null;
                tones.forEach(function (t) { if (t.pc === bassPc) bassTone = t; });
                if (!bassTone) return null;

                var bassIdx = -1;
                type.ivs.forEach(function (iv, idx) {
                    if ((rootPc + ((iv % 12) + 12) % 12) % 12 === bassPc && bassIdx < 0) bassIdx = idx;
                });
                var inv = inversionLabel(type, bassIdx);
                var omitText = '';
                if (omitted.length) {
                    omitText = '省 ' + omitted.map(function (t) { return t.degText + ' 音'; }).join('、') +
                        '（' + omitted.map(function (t) { return t.name; }).join('、') + '）';
                }
                var baseName = tones[0].name + type.suffix;
                var symmetric = type.id === 'aug' || type.id === 'dim7';
                var name = baseName + (!symmetric && bassPc !== rootPc ? '/' + bassTone.name : '');

                return {
                    root: rootPc,
                    type: type,
                    typeLabel: type.label,
                    order: order,
                    name: name,
                    baseName: baseName,
                    tones: tones,
                    sounding: sounding,
                    omitted: omitted,
                    omitText: omitText,
                    bassPc: bassPc,
                    bassName: bassTone.name,
                    bassText: inv + ' · 低音 ' + bassTone.name,
                    isRootBass: bassPc === rootPc
                };
            }

            // 指板位置 → 和弦识别结果。notes: [{s: 0..5（0 是一弦）, f}]
            // 低音按实际 MIDI 音高判断；两音先按纯五度强力和弦或音程解释
            function identify(notes) {
                if (!notes || !notes.length) return null;

                var sorted = notes.map(function (n) {
                    var midi = FB_OPEN_MIDI[n.s] + n.f;
                    return { s: n.s, f: n.f, midi: midi, pc: ((midi % 12) + 12) % 12 };
                }).sort(function (a, b) { return (a.midi - b.midi) || (b.s - a.s); });

                var pcs = [], seen = {};
                sorted.forEach(function (n) {
                    if (!seen[n.pc]) { seen[n.pc] = true; pcs.push(n.pc); }
                });
                var bassPc = sorted[0].pc;
                var bassName = DETECT_ROOTS[bassPc].name;
                var candidates = [];

                if (pcs.length >= 3) {
                    for (var r = 0; r < 12; r++) {
                        for (var ti = 0; ti < DETECT_TYPES.length; ti++) {
                            var m = matchDetectType(r, DETECT_TYPES[ti], ti, pcs, bassPc);
                            if (m) candidates.push(m);
                        }
                    }
                } else if (pcs.length === 2) {
                    // 两个音只接受完全匹配的定义（如 C5），不把 C+E 硬当成省略五音的 C 大三和弦
                    for (var r2 = 0; r2 < 12; r2++) {
                        for (var t2 = 0; t2 < DETECT_TYPES.length; t2++) {
                            var m2 = matchDetectType(r2, DETECT_TYPES[t2], t2, pcs, bassPc);
                            if (m2 && !m2.omitted.length && m2.isRootBass) candidates.push(m2);
                        }
                    }
                }

                candidates.sort(function (a, b) {
                    if (a.omitted.length !== b.omitted.length) return a.omitted.length - b.omitted.length;
                    var ar = a.isRootBass ? 0 : 1;
                    var br = b.isRootBass ? 0 : 1;
                    if (ar !== br) return ar - br;
                    if (a.order !== b.order) return a.order - b.order;
                    return a.root - b.root;
                });

                var primary = candidates.length ? candidates[0] : null;
                // 只保留与主结果同等完整度的其它读法；主结果完整时不再搭配“省音”读法，避免凑数
                // 备选名称里不显示带重升/重降的斜杠低音，主结果本身不受影响
                var ranked = [];
                if (primary) {
                    ranked.push(primary);
                    candidates.slice(1).forEach(function (c) {
                        if (c.omitted.length === primary.omitted.length && !/♭♭|♯♯/.test(c.name)) {
                            ranked.push(c);
                        }
                    });
                }
                var kind, dyad = null, single = null, unmatched = null;
                var nameMap = {};

                if (primary) {
                    kind = 'chord';
                    primary.tones.forEach(function (t) { nameMap[t.pc] = t.name; });
                } else if (pcs.length === 1) {
                    kind = 'single';
                    single = { name: bassName };
                    nameMap[bassPc] = bassName;
                } else if (pcs.length === 2) {
                    kind = 'dyad';
                    var otherPc = pcs[0] === bassPc ? pcs[1] : pcs[0];
                    var semi = (otherPc - bassPc + 12) % 12;
                    var sp2 = spellSetAbove(bassPc, [semi]);
                    dyad = {
                        left: sp2.bassName,
                        right: sp2.names[semi],
                        interval: INTERVAL_NAMES[semi],
                        semi: semi
                    };
                    nameMap[bassPc] = sp2.bassName;
                    nameMap[otherPc] = sp2.names[semi];
                } else {
                    kind = 'unmatched';
                    var semis = [];
                    pcs.forEach(function (p) {
                        if (p !== bassPc) semis.push((p - bassPc + 12) % 12);
                    });
                    var sp3 = spellSetAbove(bassPc, semis);
                    var ivs = semis.map(function (sm) {
                        return { name: sp3.names[sm], interval: INTERVAL_NAMES[sm], semi: sm };
                    });
                    ivs.sort(function (a, b) { return a.semi - b.semi; });
                    unmatched = { bassName: sp3.bassName, intervals: ivs };
                    nameMap[bassPc] = sp3.bassName;
                    pcs.forEach(function (p) {
                        if (p !== bassPc) nameMap[p] = sp3.names[(p - bassPc + 12) % 12];
                    });
                }

                var outNotes = sorted.map(function (n) {
                    return {
                        s: n.s, f: n.f, midi: n.midi, pc: n.pc,
                        name: nameMap[n.pc] || DETECT_ROOTS[n.pc].name
                    };
                });

                return {
                    kind: kind,
                    pcs: pcs,
                    names: pcs.map(function (p) { return DETECT_ROOTS[p].name; }),
                    bassPc: bassPc,
                    bassName: bassName,
                    notes: outNotes,
                    chords: ranked.slice(0, 6),
                    primary: primary,
                    dyad: dyad,
                    single: single,
                    unmatched: unmatched
                };
            }

            return {
                TYPES: TYPES,
                STR_PC: STR_PC,
                ROOT_NAMES: ROOT_NAMES,
                FLAT_NAMES: FLAT_NAMES,
                ALTER_SYM: ALTER_SYM,
                pcOf: pcOf,
                tonesOf: tonesOf,
                shapes: shapes,
                svg: svg,
                shapeDetail: shapeDetail,
                detailSvg: detailSvg,
                parse: parse,
                parseList: parseList,
                identify: identify
            };
        })();

        var chordsReady = false;
        function ensureChords() {
            if (chordsReady) return;
            chordsReady = true;
            (function initChords() {
            var TYPES = CHORD.TYPES;
            var ROOT_NAMES = CHORD.ROOT_NAMES;
            var ALTER_SYM = CHORD.ALTER_SYM;

            var typeSel = document.getElementById('chType');
            var nameEl = document.getElementById('chName');
            var tonesEl = document.getElementById('chTones');
            var pcsEl = document.getElementById('chPcs');
            var shapesEl = document.getElementById('chShapes');
            var playBtn = document.getElementById('chPlay');
            var keySel = document.getElementById('chKey');
            var capoSel = document.getElementById('chCapo');
            var progIn = document.getElementById('chProg');
            var capoOut = document.getElementById('chCapoOut');
            var capoApplyBtn = document.getElementById('chCapoApply');

            var modal = document.getElementById('chModal');
            var modalTitle = document.getElementById('chModalTitle');
            var modalKicker = document.getElementById('chModalKicker');
            var modalSvg = document.getElementById('chModalSvg');
            var modalTags = document.getElementById('chModalTags');
            var modalTones = document.getElementById('chModalTones');
            var modalFingering = document.getElementById('chModalFingering');
            var modalStrings = document.getElementById('chModalStrings');
            var modalViewBtns = modal ? modal.querySelectorAll('[data-ch-view]') : [];
            var modalCloseBtn = document.getElementById('chModalClose');
            var modalPrev = document.getElementById('chModalPrev');
            var modalNext = document.getElementById('chModalNext');
            var modalCount = document.getElementById('chModalCount');
            var modalNav = document.getElementById('chModalNav');
            var modalPlay = document.getElementById('chModalPlay');
            var modalPanel = modal ? modal.querySelector('.ch-modal-panel') : null;
            var shapeList = [];
            var modalIdx = -1;
            var modalView = 'note';
            var modalOpener = null;

            var cur = { pc: 0, type: 0 };

            function saveChord() {
                WState.set('chord', { pc: cur.pc, type: cur.type });
            }

            function toneOf(type) {
                return CHORD.tonesOf(cur.pc, type);
            }

            function shapesFor(pc, type) {
                return CHORD.shapes(pc, type);
            }

            function shapeSVG(frets) {
                return CHORD.svg(frets);
            }

            function playChord() {
                var info = toneOf(TYPES[cur.type]);
                var base = 52 + info.rootSemi;
                var midis = TYPES[cur.type].ivs.map(function (s) { return base + s; });
                var c = audioCtx();
                blip(c, midis, c.currentTime + 0.04, 1.0, 0.035, 0.12);
            }

            function renderModal() {
                var s = shapeList[modalIdx];
                if (!s || !modal) return;
                var type = TYPES[cur.type];
                var chordName = ROOT_NAMES[cur.pc] + type.suffix;
                var info = toneOf(type);
                var detail = CHORD.shapeDetail(s.frets, cur.pc, type);
                if (modalView === 'finger' && !detail.fingerOk) modalView = 'note';

                modalKicker.textContent = '和弦指型 · ' + type.label + (type.suffix ? '（' + type.suffix + '）' : '');
                modalTitle.textContent = chordName;
                modalSvg.innerHTML = CHORD.detailSvg(s.frets, detail, modalView);
                var svgEl = modalSvg.querySelector('svg');
                if (svgEl) svgEl.setAttribute('aria-label', chordName + ' ' + s.label + ' 指型图');

                for (var bi = 0; bi < modalViewBtns.length; bi++) {
                    var btn = modalViewBtns[bi];
                    var v = btn.getAttribute('data-ch-view');
                    var on = v === modalView;
                    btn.classList.toggle('is-on', on);
                    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
                    if (v === 'finger') {
                        btn.disabled = !detail.fingerOk;
                        btn.title = detail.fingerOk ? '' : '这个指型的自动指法暂时没法确定';
                    }
                }

                var tags = ['<span class="ch-modal-tag is-strong">' + s.label + '</span>'];
                if (s.st && s.st.span > 0) tags.push('<span class="ch-modal-tag">跨度 ' + s.st.span + ' 品</span>');
                var maxFin = 0;
                detail.fingers.forEach(function (f) { if (f > maxFin) maxFin = f; });
                if (maxFin) tags.push('<span class="ch-modal-tag">用 ' + maxFin + ' 指</span>');
                if (detail.barres && detail.barres.length) tags.push('<span class="ch-modal-tag">含横按</span>');
                tags.push('<span class="ch-modal-tag">' + detail.sounding + ' 根弦发声</span>');
                modalTags.innerHTML = tags.join('');

                var used = {};
                detail.notes.forEach(function (n) { if (!n.mute) used[n.pc] = true; });
                modalTones.innerHTML = info.tones.map(function (t) {
                    var lab = (ALTER_SYM[String(t.alt)] || '') + t.deg;
                    var has = !!used[t.pc];
                    return '<span class="ch-tone' + (has ? '' : ' is-omit') + '" title="' +
                        (has ? '这个指型弹到了这个音' : '这个指型省略了这个音') + '"><b>' + t.name +
                        '</b><i>' + lab + '</i></span>';
                }).join('');

                var fNames = { 1: '食指', 2: '中指', 3: '无名指', 4: '小指' };
                var finParts = [];
                if (detail.barres && detail.barres.length) {
                    detail.barres.forEach(function (b) {
                        var range = b.a === b.b ? (6 - b.a) + ' 弦' : (6 - b.b) + '–' + (6 - b.a) + ' 弦';
                        finParts.push('<span class="ch-fin"><b>' + fNames[b.finger] + '</b>横按 ' + range + ' ' + b.fret + ' 品</span>');
                    });
                }
                detail.notes.forEach(function (n, idx) {
                    if (n.fret <= 0) return;
                    var f = detail.fingers[idx];
                    if (!f) return;
                    if (detail.barres) {
                        for (var q = 0; q < detail.barres.length; q++) {
                            var b = detail.barres[q];
                            if (idx >= b.a && idx <= b.b && n.fret === b.fret && f === b.finger) return;
                        }
                    }
                    finParts.push('<span class="ch-fin"><b>' + fNames[f] + '</b>' + n.str + ' 弦 ' + n.fret + ' 品</span>');
                });
                if (!finParts.length) finParts.push('<span class="ch-fin">这个指型没有按弦</span>');
                var legend = detail.fingerOk
                    ? '<div class="ch-modal-legend">图上数字 1 食指 · 2 中指 · 3 无名指 · 4 小指；自动推算，仅供参考</div>'
                    : '<div class="ch-modal-legend">这个指型的自动指法没法可靠确定，建议按音名自行安排。</div>';
                modalFingering.innerHTML = '<div class="ch-modal-fin-list">' + finParts.join('') + '</div>' + legend;

                modalStrings.innerHTML = detail.notes.map(function (n) {
                    if (n.mute) return '<span class="is-mute"><b>' + n.str + ' 弦</b>×</span>';
                    if (n.open) return '<span><b>' + n.str + ' 弦</b>空弦<em>' + n.name + '</em></span>';
                    return '<span><b>' + n.str + ' 弦</b>' + n.fret + ' 品<em>' + n.name + '</em></span>';
                }).join('');

                if (modalNav) modalNav.hidden = shapeList.length <= 1;
                if (modalCount) modalCount.textContent = (modalIdx + 1) + ' / ' + shapeList.length;
                if (modalPrev) modalPrev.disabled = modalIdx <= 0;
                if (modalNext) modalNext.disabled = modalIdx >= shapeList.length - 1;
            }

            function openModal(idx, opener) {
                if (!modal || !shapeList[idx]) return;
                modalIdx = idx;
                modalView = 'note';
                modalOpener = opener || document.activeElement;
                modal.hidden = false;
                document.body.classList.add('ch-modal-open');
                renderModal();
                if (modalCloseBtn) modalCloseBtn.focus();
            }

            function closeModal() {
                if (!modal || modal.hidden) return;
                modal.hidden = true;
                document.body.classList.remove('ch-modal-open');
                var back = modalOpener;
                modalOpener = null;
                if (back && back.focus) {
                    try { back.focus(); } catch (e) {}
                }
            }

            function stepModal(delta) {
                if (!modal || modal.hidden) return;
                var next = modalIdx + delta;
                if (next < 0 || next >= shapeList.length) return;
                modalIdx = next;
                renderModal();
                var target = delta > 0 ? modalNext : modalPrev;
                if (target && target.disabled) target = delta > 0 ? modalPrev : modalNext;
                if (target && !target.disabled && target.offsetParent !== null) target.focus();
            }

            function render() {
                if (modal && !modal.hidden) closeModal();
                var type = TYPES[cur.type];
                var info = toneOf(type);
                var rootSemi = info.rootSemi;
                var tones = info.tones;

                nameEl.textContent = ROOT_NAMES[cur.pc] + type.suffix;

                tonesEl.innerHTML = tones.map(function (t) {
                    var lab = (ALTER_SYM[String(t.alt)] || '') + t.deg;
                    return '<span class="ch-tone"><b>' + t.name + '</b><i>' + lab + '</i></span>';
                }).join('');

                var byPc = {};
                tones.forEach(function (t) { byPc[t.pc] = t; });

                pcsEl.innerHTML = '';
                for (var i = 0; i < 12; i++) {
                    var hit = byPc[i];
                    var b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'ch-pc' + (hit ? (i === rootSemi ? ' is-root' : ' is-on') : '');
                    b.textContent = hit ? hit.name : ROOT_NAMES[i];
                    b.dataset.pc = i;
                    b.setAttribute('aria-label', ROOT_NAMES[i] + ' 作根音');
                    b.addEventListener('click', function () {
                        cur.pc = parseInt(this.dataset.pc, 10);
                        render();
                        saveChord();
                    });
                    pcsEl.appendChild(b);
                }

                var list = shapesFor(cur.pc, type);
                shapeList = list;
                shapesEl.innerHTML = '';
                if (!list.length) {
                    var p = document.createElement('p');
                    p.className = 'ch-noshape';
                    p.textContent = '这个类型没配指型，看上面的组成音在琴上自己找位置吧。';
                    shapesEl.appendChild(p);
                } else {
                    list.forEach(function (s, idx) {
                        var card = document.createElement('button');
                        card.type = 'button';
                        card.className = 'ch-shape';
                        card.setAttribute('aria-label', nameEl.textContent + '，' + s.label + '，查看指型详情');
                        card.innerHTML = shapeSVG(s.frets) + '<span class="cap">' + s.label + '</span>';
                        card.addEventListener('click', function () { openModal(idx, card); });
                        shapesEl.appendChild(card);
                    });
                }
            }

            TYPES.forEach(function (t, i) {
                var o = document.createElement('option');
                o.value = i;
                o.textContent = t.label + (t.suffix ? '（' + t.suffix + '）' : '');
                typeSel.appendChild(o);
            });
            var savedChord = WState.get('chord') || {};
            if (typeof savedChord.pc === 'number' && savedChord.pc >= 0 && savedChord.pc < 12) cur.pc = savedChord.pc;
            if (typeof savedChord.type === 'number' && savedChord.type >= 0 && savedChord.type < TYPES.length) cur.type = savedChord.type;
            typeSel.value = String(cur.type);
            typeSel.addEventListener('change', function () {
                cur.type = parseInt(typeSel.value, 10) || 0;
                render();
                saveChord();
            });

            playBtn.addEventListener('click', playChord);

            if (modal) {
                if (modalCloseBtn) modalCloseBtn.addEventListener('click', closeModal);
                var modalMask = modal.querySelector('.ch-modal-mask');
                if (modalMask) modalMask.addEventListener('click', closeModal);
                if (modalPlay) modalPlay.addEventListener('click', playChord);
                if (modalPrev) modalPrev.addEventListener('click', function () { stepModal(-1); });
                if (modalNext) modalNext.addEventListener('click', function () { stepModal(1); });
                for (var vb = 0; vb < modalViewBtns.length; vb++) {
                    modalViewBtns[vb].addEventListener('click', function () {
                        if (this.disabled) return;
                        modalView = this.getAttribute('data-ch-view');
                        renderModal();
                    });
                }
                document.addEventListener('keydown', function (e) {
                    if (!modal || modal.hidden) return;
                    if (e.key === 'Escape') {
                        e.preventDefault();
                        closeModal();
                    } else if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        stepModal(-1);
                    } else if (e.key === 'ArrowRight') {
                        e.preventDefault();
                        stepModal(1);
                    } else if (e.key === 'Tab' && modalPanel) {
                        var focusables = Array.prototype.filter.call(
                            modalPanel.querySelectorAll('button:not([disabled])'),
                            function (el) { return el.offsetParent !== null; }
                        );
                        if (!focusables.length) return;
                        var first = focusables[0], last = focusables[focusables.length - 1];
                        if (e.shiftKey && document.activeElement === first) {
                            e.preventDefault();
                            last.focus();
                        } else if (!e.shiftKey && document.activeElement === last) {
                            e.preventDefault();
                            first.focus();
                        }
                    }
                });
            }

            // ===== 变调夹 / 移调助手 =====
            var FLAT_KEY_PREF = { 0: false, 1: true, 2: false, 3: true, 4: false, 5: true, 6: false, 7: false, 8: true, 9: false, 10: true, 11: false };
            var NAT_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

            function rootPcOf(letter, acc) {
                var pc = NAT_PC[String(letter).toUpperCase()];
                if (typeof pc !== 'number') return -1;
                for (var i = 0; i < String(acc || '').length; i++) {
                    var ch = acc.charAt(i);
                    if (ch === '#' || ch === '♯') pc += 1;
                    else if (ch === 'b' || ch === '♭') pc -= 1;
                }
                return ((pc % 12) + 12) % 12;
            }

            function transposeToken(tok, shift, useFlat) {
                var m = /^([A-Ga-g])([#♯b♭]{0,2})([^\/]*)(?:\/([A-Ga-g])([#♯b♭]{0,2}))?$/.exec(tok);
                if (!m) return null;
                var names = useFlat ? CHORD.FLAT_NAMES : CHORD.ROOT_NAMES;
                var pc = rootPcOf(m[1], m[2]);
                if (pc < 0) return null;
                var out = names[(pc + shift + 120) % 12] + (m[3] || '');
                if (m[4]) {
                    var bassPc = rootPcOf(m[4], m[5]);
                    if (bassPc >= 0) out += '/' + names[(bassPc + shift + 120) % 12];
                }
                return out;
            }

            function saveCapo() {
                WState.set('capo', {
                    key: keySel.value,
                    capo: capoSel.value,
                    prog: progIn.value
                });
            }

            function renderCapo() {
                if (!capoOut) return;
                var keyPc = parseInt(keySel.value, 10) || 0;
                var capo = parseInt(capoSel.value, 10) || 0;
                var useFlat = !!FLAT_KEY_PREF[keyPc];
                var names = useFlat ? CHORD.FLAT_NAMES : CHORD.ROOT_NAMES;
                var playPc = ((keyPc - capo) % 12 + 12) % 12;
                var keyName = names[keyPc];
                var playKey = names[playPc];

                capoOut.innerHTML = '';
                var sum = document.createElement('p');
                sum.className = 'ch-capo-sum';
                if (capo === 0) {
                    sum.textContent = '原调 ' + keyName + ' · 不用变调夹；下面的按法就是原调和弦本身。';
                } else {
                    sum.textContent = '原调 ' + keyName + ' · 变调夹 ' + capo + ' 品 → 按法调 ' + playKey +
                        '：按 ' + playKey + ' 调的和弦指法弹，实际发声回到 ' + keyName + ' 调。';
                }
                capoOut.appendChild(sum);

                var tokens = String(progIn.value || '').split(/[\s,|、，；;]+/).filter(Boolean);
                if (!tokens.length) {
                    var empty = document.createElement('span');
                    empty.className = 'ch-capo-sum';
                    empty.textContent = '输入一串和弦，例如 D A Bm G。';
                    capoOut.appendChild(empty);
                    return;
                }
                var bad = 0;
                tokens.forEach(function (tok) {
                    var out = transposeToken(tok, -capo, useFlat);
                    var item = document.createElement('span');
                    item.className = 'ch-capo-item' + (out === null ? ' is-bad' : '');
                    if (out === null) {
                        bad++;
                        var s = document.createElement('span');
                        s.textContent = tok;
                        item.appendChild(s);
                    } else {
                        var from = document.createElement('span');
                        from.className = 'from';
                        from.textContent = tok;
                        var arrow = document.createElement('span');
                        arrow.className = 'from';
                        arrow.textContent = '→';
                        var to = document.createElement('span');
                        to.className = 'to';
                        to.textContent = out;
                        item.appendChild(from);
                        item.appendChild(arrow);
                        item.appendChild(to);
                    }
                    capoOut.appendChild(item);
                });
                if (bad) {
                    var warn = document.createElement('p');
                    warn.className = 'ch-capo-sum';
                    warn.textContent = '有 ' + bad + ' 个写法没认出来，已标红；用 A–G 根音加常见后缀、斜杠低音，例如 C、Am7、F♯m7♭5、D/F♯。';
                    capoOut.appendChild(warn);
                }
            }

            keySel.addEventListener('change', function () { renderCapo(); saveCapo(); });
            capoSel.addEventListener('change', function () { renderCapo(); saveCapo(); });
            progIn.addEventListener('input', function () { renderCapo(); saveCapo(); });
            if (capoApplyBtn) {
                capoApplyBtn.addEventListener('click', function () {
                    var keyPc = parseInt(keySel.value, 10) || 0;
                    var capo = parseInt(capoSel.value, 10) || 0;
                    if (!capo) { renderCapo(); return; }
                    var useFlat = !!FLAT_KEY_PREF[keyPc];
                    var parts = String(progIn.value || '').split(/([\s,|、，；;]+)/);
                    var out = [];
                    var changed = false;
                    parts.forEach(function (part) {
                        if (!part) return;
                        if (/^[\s,|、，；;]+$/.test(part)) { out.push(part); return; }
                        var t = transposeToken(part, -capo, useFlat);
                        if (t === null) out.push(part);
                        else { out.push(t); changed = true; }
                    });
                    if (changed) {
                        progIn.value = out.join('').trim();
                        renderCapo();
                        saveCapo();
                    }
                });
            }

            var savedCapo = WState.get('capo') || {};
            if (savedCapo.key && Array.prototype.some.call(keySel.options, function (o) { return o.value === String(savedCapo.key); })) {
                keySel.value = String(savedCapo.key);
            }
            if (savedCapo.capo && Array.prototype.some.call(capoSel.options, function (o) { return o.value === String(savedCapo.capo); })) {
                capoSel.value = String(savedCapo.capo);
            }
            if (typeof savedCapo.prog === 'string') progIn.value = savedCapo.prog;

            renderCapo();
            render();
        })();
        }

        // ===================================================================
        // 七、和弦进行练习
        // ===================================================================
        var progApi = null;
        function ensureProg() {
            if (progApi) return progApi;
            progApi = (function initProg() {
            var playBtn = document.getElementById('progPlay');
            var bpmIn = document.getElementById('progBpm');
            var beatsSel = document.getElementById('progBeats');
            var patSel = document.getElementById('progPat');
            var textIn = document.getElementById('progText');
            var addBtn = document.getElementById('progAddBtn');
            var clearBtn = document.getElementById('progClear');
            var addMsg = document.getElementById('progAddMsg');
            var demoSel = document.getElementById('progDemo');
            var loopChk = document.getElementById('progLoop');
            var drumsChk = document.getElementById('progDrums');
            var keySel = document.getElementById('progKey');
            var upBtn = document.getElementById('progUp');
            var downBtn = document.getElementById('progDown');
            var metaEl = document.getElementById('progMeta');
            var stripEl = document.getElementById('progStrip');
            var strumEl = document.getElementById('progStrum');
            var savedSel = document.getElementById('progSaved');
            var saveBtn = document.getElementById('progSaveBtn');
            var delBtn = document.getElementById('progDeleteBtn');
            var shareBtn = document.getElementById('progShareBtn');
            var shareMsg = document.getElementById('progShareMsg');
            var PROG_LIST_KEY = 'bxd.prog.saved.v1';

            // 每项 8 个八分位：D 下扫、U 上扫、A 分解、'' 不弹
            var PATTERNS = [
                { id: 'quarter', label: '四分 · 每拍一下', slots: ['D', '', 'D', '', 'D', '', 'D', ''] },
                { id: 'eighth',  label: '八分 · 下上下上', slots: ['D', 'U', 'D', 'U', 'D', 'U', 'D', 'U'] },
                { id: 'folk',    label: '民谣 · 下 下上 上 下上', slots: ['D', '', 'D', 'U', 'U', '', 'D', 'U'] },
                { id: 'common',  label: '常见 · 下 下上 下 下上', slots: ['D', '', 'D', 'U', 'D', '', 'D', 'U'] },
                { id: 'all',     label: '八分 · 全部下扫', slots: ['D', 'D', 'D', 'D', 'D', 'D', 'D', 'D'] },
                { id: 'arp',     label: '分解 · 根 三 五 三', slots: ['A', '', 'A', '', 'A', '', 'A', ''] },
                { id: 'pop',     label: '流行 · 下 下上 下上 下上', slots: ['D', '', 'D', 'U', 'D', 'U', 'D', 'U'] },
                { id: 'island',  label: '海岛 · 下 下上 上 下上', slots: ['D', '', 'D', 'U', '', 'U', 'D', 'U'] },
                { id: 'drive',   label: '行进 · 下 下 下上 下上', slots: ['D', '', 'D', '', 'D', 'U', 'D', 'U'] },
                { id: 'sync',    label: '切分 · 下 下上 上 下', slots: ['D', '', 'D', 'U', '', 'U', 'D', ''] },
                { id: 'reggae',  label: '雷鬼 · 反拍上扫', slots: ['', 'U', '', 'U', '', 'U', '', 'U'] },
                { id: 'bigend',  label: '重拍 · 下 下 下 下上', slots: ['D', '', 'D', '', 'D', '', 'D', 'U'] }
            ];

            var patIdx = 0;
            var tokens = [];
            var chords = [];
            var cells = [];
            var slots = [];
            var playing = false;
            var timer = null;
            var rafId = 0;
            var audioAt = 0;
            var nextSlot = 0;
var pending = [];
            var overlayActive = false;

            var FLAT_KEYS = { 1: true, 3: true, 5: true, 8: true, 10: true };

            function namesForKey(pc) {
                return FLAT_KEYS[((pc % 12) + 12) % 12] ? CHORD.FLAT_NAMES : CHORD.ROOT_NAMES;
            }

            function curKeyPc() {
                return parseInt(keySel.value, 10) || 0;
            }

            function esc(s) {
                return String(s).replace(/[&<>"]/g, function (ch) {
                    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch];
                });
            }

            function bpm() {
                var v = parseInt(bpmIn.value, 10);
                if (isNaN(v)) v = 80;
                return Math.max(30, Math.min(220, v));
            }

            function beats() {
                return parseInt(beatsSel.value, 10) || 4;
            }

            function stepSec() {
                return 30 / bpm();
            }

            function beatLabel(i) {
                return (i % 2 === 0) ? String(i / 2 + 1) : '&';
            }

            function tokenizeProg(text) {
                var out = [];
                String(text || '').split(/[\s,|、，；;]+/).forEach(function (tok) {
                    if (!tok || /^[-–—]+$/.test(tok)) return;
                    out.push(tok);
                });
                return out;
            }

            function normalizeTokens(text) {
                return tokenizeProg(text).map(function (tok) {
                    var p = CHORD.parse(tok);
                    return p ? p.label : tok;
                });
            }

            function progText() {
                return tokens.join(' ');
            }

            function saveProg() {
                WState.set('prog', {
                    bpm: bpm(),
                    beats: beatsSel.value,
                    pat: patIdx,
                    loop: loopChk.checked,
                    text: progText(),
                    drums: drumsChk.checked,
                    key: curKeyPc()
                });
            }

            function currentProgSnapshot() {
                return {
                    text: progText(),
                    bpm: bpm(),
                    beats: beatsSel.value,
                    pat: patIdx,
                    loop: loopChk.checked,
                    drums: drumsChk.checked,
                    key: curKeyPc()
                };
            }

            var savedProgs = [];
            try {
                var rawSaved = JSON.parse(localStorage.getItem(PROG_LIST_KEY) || '[]');
                if (Array.isArray(rawSaved)) {
                    savedProgs = rawSaved.filter(function (p) { return p && typeof p === 'object' && p.id && p.text != null; });
                }
            } catch (e) { savedProgs = []; }

            function persistSavedProgs() {
                try { localStorage.setItem(PROG_LIST_KEY, JSON.stringify(savedProgs)); } catch (e) {}
            }

            var shareMsgTimer = 0;
            function sayProg(msg, kind) {
                if (!shareMsg) return;
                if (shareMsgTimer) clearTimeout(shareMsgTimer);
                shareMsg.textContent = msg || '';
                shareMsg.className = 'w-field prog-msg' + (kind ? ' ' + kind : '');
                if (msg) {
                    shareMsgTimer = setTimeout(function () {
                        shareMsg.textContent = '';
                        shareMsg.className = 'w-field prog-msg';
                    }, 2800);
                }
            }

            var addMsgTimer = 0;
            function sayAdd(msg, kind) {
                if (!addMsg) return;
                if (addMsgTimer) clearTimeout(addMsgTimer);
                addMsg.textContent = msg || '';
                addMsg.className = 'w-field prog-msg' + (kind ? ' ' + kind : '');
                if (msg) {
                    addMsgTimer = setTimeout(function () {
                        addMsg.textContent = '';
                        addMsg.className = 'w-field prog-msg';
                    }, 2600);
                }
            }

            function renderSavedOptions(selId) {
                if (!savedSel) return;
                savedSel.innerHTML = '';
                var o0 = document.createElement('option');
                o0.value = '';
                o0.textContent = savedProgs.length ? '选择已保存的进行…' : '还没有保存的进行';
                savedSel.appendChild(o0);
                savedProgs.forEach(function (p) {
                    var o = document.createElement('option');
                    o.value = String(p.id);
                    o.textContent = p.name || '未命名进行';
                    savedSel.appendChild(o);
                });
                if (selId) savedSel.value = String(selId);
            }

            function applyProgSnapshot(p) {
                if (!p) return;
                if (playing) stop();
                tokens = normalizeTokens(p.text != null ? String(p.text) : '');
                textIn.value = '';
                sayAdd('', '');
                var b = parseInt(p.bpm, 10);
                bpmIn.value = isNaN(b) ? '80' : String(Math.min(220, Math.max(30, b)));
                if (p.beats && Array.prototype.some.call(beatsSel.options, function (o) { return o.value === String(p.beats); })) {
                    beatsSel.value = String(p.beats);
                }
                if (typeof p.pat === 'number' && p.pat >= 0 && p.pat < PATTERNS.length) {
                    patIdx = p.pat;
                    patSel.value = String(patIdx);
                }
                if (typeof p.loop === 'boolean') loopChk.checked = p.loop;
                if (typeof p.drums === 'boolean') drumsChk.checked = p.drums;
                if (typeof p.key === 'number' && p.key >= 0 && p.key < 12) {
                    keySel.value = String(p.key);
                }
                lastKeyPc = curKeyPc();
                renderStrip();
                renderStrum();
                renderMeta();
                saveProg();
            }

            function copyProgLink(url) {
                var done = function (ok) {
                    if (ok) {
                        sayProg('已复制分享链接', 'ok');
                    } else {
                        try { window.prompt('自动复制没成功，请手动复制下面的分享链接：', url); } catch (e) {}
                        sayProg('已生成分享链接', 'err');
                    }
                };
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(url).then(function () { done(true); }, function () {
                        var ta = document.createElement('textarea');
                        ta.value = url;
                        ta.style.position = 'fixed';
                        ta.style.top = '-1000px';
                        document.body.appendChild(ta);
                        ta.select();
                        var ok = false;
                        try { ok = document.execCommand('copy'); } catch (e) {}
                        document.body.removeChild(ta);
                        done(ok);
                    });
                    return;
                }
                var ta = document.createElement('textarea');
                ta.value = url;
                ta.style.position = 'fixed';
                ta.style.top = '-1000px';
                document.body.appendChild(ta);
                ta.select();
                var ok = false;
                try { ok = document.execCommand('copy'); } catch (e) {}
                document.body.removeChild(ta);
                done(ok);
            }

            function transposeToken(tok, delta, names) {
                var parsed = CHORD.parse(tok);
                if (!parsed) return tok;
                var m = /^([A-Ga-g])([#♯b♭]{0,2})(.*)$/.exec(tok);
                if (!m) return tok;
                var rest = m[3];
                var sm = /^(.*)\/([A-Ga-g])([#♯b♭]{0,2})$/.exec(rest);
                var bass = sm ? { letter: sm[2], acc: sm[3] } : null;
                if (sm) rest = sm[1];
                var np = ((parsed.semi + delta) % 12 + 12) % 12;
                var out = names[np] + rest;
                if (bass) {
                    var bp = CHORD.parse(bass.letter + bass.acc);
                    if (bp) out += '/' + names[((bp.semi + delta) % 12 + 12) % 12];
                    else out += '/' + bass.letter + bass.acc;
                }
                return out;
            }

            function transposeProgTokens(delta, keyPc) {
                if (!delta) return;
                var names = namesForKey(keyPc);
                tokens = tokens.map(function (tok) {
                    return transposeToken(tok, delta, names);
                });
            }

            function transpositionNote() {
                return drumsChk.checked ? ' · 叠加鼓机伴奏已开启' : '';
            }

            function renderMeta() {
                var keyPc = curKeyPc();
                var keyName = CHORD.FLAT_NAMES[keyPc];
                metaEl.className = 'prog-meta';
                metaEl.innerHTML = '原调 <b>' + keyName + '</b>' + transpositionNote();
            }

            function renderStrip() {
                chords = tokens.map(function (tok) {
                    var p = CHORD.parse(tok);
                    return p || { bad: tok };
                });
                stripEl.innerHTML = '';
                renderMeta();

                if (!chords.length) {
                    stripEl.innerHTML = '<span class="prog-empty">输入一个和弦开始，比如 C、Am、F</span>';
                    cells = [];
                    if (clearBtn) clearBtn.hidden = true;
                    return;
                }

                chords.forEach(function (ch, idx) {
                    if (idx > 0) {
                        var dash = document.createElement('span');
                        dash.className = 'prog-dash';
                        dash.setAttribute('aria-hidden', 'true');
                        dash.textContent = '-';
                        stripEl.appendChild(dash);
                    }
                    var d = document.createElement('button');
                    d.type = 'button';
                    if (ch.bad) {
                        d.className = 'prog-cell is-bad';
                        d.innerHTML = '<b>' + esc(ch.bad) + '</b>';
                        d.title = '认不出这个和弦：' + ch.bad + '（点击删除）';
                        d.setAttribute('aria-label', '删除认不出的和弦 ' + ch.bad);
                    } else {
                        var info = CHORD.tonesOf(ch.pc, ch.type, ch);
                        var tones = info.tones.map(function (t) { return t.name; }).join(' ');
                        d.className = 'prog-cell';
                        d.innerHTML = '<b>' + esc(ch.label) + '</b>';
                        d.title = ch.label + '（' + tones + '）· 点击删除';
                        d.setAttribute('aria-label', '删除和弦 ' + ch.label + '，组成音 ' + tones);
                    }
                    d.addEventListener('click', function () { removeToken(idx); });
                    stripEl.appendChild(d);
                });
                cells = stripEl.querySelectorAll('.prog-cell');
                if (clearBtn) clearBtn.hidden = false;
            }

            function removeToken(idx) {
                if (idx < 0 || idx >= tokens.length) return;
                tokens.splice(idx, 1);
                if (playing && !tokens.length) stop();
                renderStrip();
                saveProg();
            }

            function addFromInput() {
                var raw = String(textIn.value || '').trim();
                if (!raw) return false;
                var parts = tokenizeProg(raw);
                if (!parts.length) {
                    textIn.value = '';
                    return false;
                }
                var labels = [], bad = [];
                parts.forEach(function (tok) {
                    var p = CHORD.parse(tok);
                    if (p) labels.push(p.label); else bad.push(tok);
                });
                if (bad.length) {
                    sayAdd('认不出：' + bad.join('、'), 'err');
                    return false;
                }
                tokens = tokens.concat(labels);
                textIn.value = '';
                sayAdd('已添加 ' + labels.join('、'), 'ok');
                renderStrip();
                saveProg();
                return true;
            }

            function renderStrum() {
                var pat = PATTERNS[patIdx];
                strumEl.innerHTML = '';
                pat.slots.forEach(function (tok, i) {
                    var d = document.createElement('div');
                    d.className = 'strum-slot' + (tok ? ' is-hit' : '');
                    d.innerHTML = (tok === 'D' ? '↓' : tok === 'U' ? '↑' : tok === 'A' ? '♪' : '·') +
                        '<span>' + beatLabel(i) + '</span>';
                    strumEl.appendChild(d);
                });
                slots = strumEl.querySelectorAll('.strum-slot');
            }

            function schedule(t, slot) {
                if (!chords.length) return;
                var perChord = beats() * 2;
                var idx = Math.floor(slot / perChord) % chords.length;
                var inChord = slot % perChord;
                var chord = chords[idx];

                if (chord && !chord.bad) {
                    var c = audioCtx();
                    var info = CHORD.tonesOf(chord.pc, chord.type);
                    var base = 48 + info.rootSemi;
                    if (base > 55) base -= 12;
                    var ivs = chord.type.ivs;
                    var token = PATTERNS[patIdx].slots[inChord % 8];

                    if (token === 'D') {
                        ivs.forEach(function (s, i) {
                            pluck(c, base + s, t + i * 0.012, 0.075);
                        });
                    } else if (token === 'U') {
                        ivs.slice(0, 3).map(function (s) { return base + s + 12; })
                            .reverse()
                            .forEach(function (m, i) { pluck(c, m, t + i * 0.01, 0.055); });
                    } else if (token === 'A') {
                        var seq = [0, 1, 2, 1];
                        var pickSemi = ivs[Math.min(seq[Math.floor(inChord / 2) % 4], ivs.length - 1)];
                        pluck(c, base + pickSemi + 12, t, 0.085);
                    }
                }

                pending.push({ t: t, slot: slot, chordIdx: idx });
            }

            function flash(ev) {
                var perChord = beats() * 2;
                var inChord = ev.slot % perChord;
                for (var i = 0; i < cells.length; i++) {
                    cells[i].classList.toggle('is-now', i === ev.chordIdx);
                }
                for (var j = 0; j < slots.length; j++) {
                    slots[j].classList.toggle('is-now', j === inChord % 8);
                }
            }

            function uiLoop() {
                if (!playing) return;
                var now = audioCtx().currentTime;
                for (var i = 0; i < pending.length; i++) {
                    if (pending[i].t <= now) {
                        flash(pending[i]);
                        pending.splice(i, 1);
                        i--;
                    }
                }
                rafId = requestAnimationFrame(uiLoop);
            }

            function scheduler() {
                if (!playing) return;
                if (!chords.length) { stop(); return; }
                var c = audioCtx();
                var horizon = c.currentTime + 0.14;
                var total = chords.length * beats() * 2;

                while (audioAt < horizon) {
                    if (!loopChk.checked && nextSlot >= total) {
                        stop();
                        return;
                    }
                    schedule(audioAt, nextSlot);
                    audioAt += stepSec();
                    nextSlot++;
                }
            }

function startOverlay() {
                if (!drumsChk.checked) return;
                drumsApi.setBpm(bpm());
                drumsApi.start();
                overlayActive = true;
            }

            function stopOverlay() {
                if (!overlayActive) return;
                drumsApi.stop();
                overlayActive = false;
            }

            function start() {
                renderStrip();
                if (!chords.length) return;
                wakeOn('prog');
                practiceTouch('prog');
                playing = true;
                playBtn.textContent = '■ 停止';
                playBtn.classList.add('is-playing');
                startOverlay();
                audioAt = audioCtx().currentTime + 0.1;
                nextSlot = 0;
                pending = [];
                timer = setInterval(scheduler, 25);
                scheduler();
                rafId = requestAnimationFrame(uiLoop);
            }

            function stop() {
                wakeOff('prog');
                playing = false;
                stopOverlay();
                if (timer) { clearInterval(timer); timer = null; }
                if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
                pending = [];
                playBtn.textContent = '▶ 播放';
                playBtn.classList.remove('is-playing');
                Array.prototype.forEach.call(cells, function (el) { el.classList.remove('is-now'); });
                Array.prototype.forEach.call(slots, function (el) { el.classList.remove('is-now'); });
            }

            PATTERNS.forEach(function (p, i) {
                var o = document.createElement('option');
                o.value = String(i);
                o.textContent = p.label;
                patSel.appendChild(o);
            });
            CHORD.FLAT_NAMES.forEach(function (nm, pc) {
                var ko = document.createElement('option');
                ko.value = String(pc);
                ko.textContent = nm;
                keySel.appendChild(ko);
            });
            // 恢复本机保存的设置
            var savedProg = WState.get('prog') || {};
            tokens = normalizeTokens(savedProg.text != null ? String(savedProg.text) : 'C G Am F');
            if (savedProg.bpm) bpmIn.value = Math.min(220, Math.max(30, parseInt(savedProg.bpm, 10) || 80));
            if (savedProg.beats && Array.prototype.some.call(beatsSel.options, function (o) { return o.value === String(savedProg.beats); })) {
                beatsSel.value = String(savedProg.beats);
            }
            if (typeof savedProg.pat === 'number' && savedProg.pat >= 0 && savedProg.pat < PATTERNS.length) {
                patIdx = savedProg.pat;
                patSel.value = String(patIdx);
            }
            if (typeof savedProg.loop === 'boolean') loopChk.checked = savedProg.loop;
            if (typeof savedProg.drums === 'boolean') drumsChk.checked = savedProg.drums;
            if (typeof savedProg.key === 'number' && savedProg.key >= 0 && savedProg.key < 12) {
                keySel.value = String(savedProg.key);
            }

            // 分享链接里的参数优先于本机上次设置
            try {
                var sp = new URLSearchParams(location.search);
                if (sp.has('prog')) {
                    tokens = normalizeTokens(sp.get('prog') || '');
                    var sb = parseInt(sp.get('bpm'), 10);
                    if (!isNaN(sb)) bpmIn.value = String(Math.min(220, Math.max(30, sb)));
                    var sbeats = sp.get('beats');
                    if (sbeats && Array.prototype.some.call(beatsSel.options, function (o) { return o.value === sbeats; })) {
                        beatsSel.value = sbeats;
                    }
                    var spat = parseInt(sp.get('pat'), 10);
                    if (!isNaN(spat) && spat >= 0 && spat < PATTERNS.length) {
                        patIdx = spat;
                        patSel.value = String(patIdx);
                    }
                    var skey = parseInt(sp.get('key'), 10);
                    if (!isNaN(skey) && skey >= 0 && skey < 12) keySel.value = String(skey);
                    if (sp.get('loop') === '1') loopChk.checked = true;
                    if (sp.get('loop') === '0') loopChk.checked = false;
                    if (sp.get('drums') === '1') drumsChk.checked = true;
                    if (sp.get('drums') === '0') drumsChk.checked = false;
                    sayProg('已从分享链接载入进行', 'ok');
                }
            } catch (e) {}

            var lastKeyPc = curKeyPc();

            function writeKey(newPc, delta) {
                newPc = ((newPc % 12) + 12) % 12;
                transposeProgTokens(delta, newPc);
                keySel.value = String(newPc);
                lastKeyPc = newPc;
                renderStrip();
                saveProg();
            }

            playBtn.addEventListener('click', function () {
                if (playing) stop(); else start();
            });
            textIn.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    addFromInput();
                } else if (e.key === 'Backspace' && !textIn.value && tokens.length) {
                    e.preventDefault();
                    removeToken(tokens.length - 1);
                } else if (e.key === 'Escape' && textIn.value) {
                    textIn.value = '';
                    sayAdd('', '');
                }
            });
            textIn.addEventListener('input', function () {
                if (addMsg && addMsg.textContent) sayAdd('', '');
            });
            if (addBtn) {
                addBtn.addEventListener('click', function () {
                    addFromInput();
                    textIn.focus();
                });
            }
            if (clearBtn) {
                clearBtn.addEventListener('click', function () {
                    if (!tokens.length) return;
                    tokens = [];
                    textIn.value = '';
                    sayAdd('', '');
                    if (playing) stop();
                    renderStrip();
                    saveProg();
                });
            }
            bpmIn.addEventListener('input', function () {
                if (overlayActive) drumsApi.setBpm(bpm());
                saveProg();
            });
            bpmIn.addEventListener('change', function () {
                bpmIn.value = bpm();
                if (overlayActive) drumsApi.setBpm(bpm());
                saveProg();
            });
            bindTapBpm(document.getElementById('progTap'), bpmIn, 30, 220, function (v) {
                if (overlayActive) drumsApi.setBpm(v);
                saveProg();
            });
            beatsSel.addEventListener('change', function () {
                if (playing) { stop(); start(); }
                saveProg();
            });
            patSel.addEventListener('change', function () {
                patIdx = parseInt(patSel.value, 10) || 0;
                renderStrum();
                saveProg();
            });
            demoSel.addEventListener('change', function () {
                if (!demoSel.value) return;
                var opt = demoSel.options[demoSel.selectedIndex];
                var kp = opt && opt.getAttribute('data-key') !== null ? parseInt(opt.getAttribute('data-key'), 10) : 0;
                if (isNaN(kp) || kp < 0 || kp > 11) kp = 0;
                tokens = normalizeTokens(demoSel.value);
                textIn.value = '';
                sayAdd('', '');
                keySel.value = String(kp);
                lastKeyPc = kp;
                demoSel.value = '';
                renderStrip();
                saveProg();
                if (playing) { stop(); start(); }
            });
            loopChk.addEventListener('change', saveProg);
            drumsChk.addEventListener('change', function () {
                if (playing) {
                    if (drumsChk.checked) startOverlay(); else stopOverlay();
                }
                renderMeta();
                saveProg();
            });
            keySel.addEventListener('change', function () {
                var newPc = curKeyPc();
                var delta = newPc - lastKeyPc;
                if (delta > 6) delta -= 12;
                if (delta < -6) delta += 12;
                transposeProgTokens(delta, newPc);
                lastKeyPc = newPc;
                renderStrip();
                saveProg();
            });
            upBtn.addEventListener('click', function () {
                writeKey(lastKeyPc + 1, 1);
            });
            downBtn.addEventListener('click', function () {
                writeKey(lastKeyPc - 1, -1);
            });

            if (savedSel) {
                savedSel.addEventListener('change', function () {
                    var id = savedSel.value;
                    if (!id) return;
                    for (var i = 0; i < savedProgs.length; i++) {
                        if (String(savedProgs[i].id) === id) {
                            applyProgSnapshot(savedProgs[i]);
                            sayProg('已载入「' + (savedProgs[i].name || '未命名进行') + '」', 'ok');
                            return;
                        }
                    }
                });
            }
            if (saveBtn) {
                saveBtn.addEventListener('click', function () {
                    var def = String(progText() || '').trim().slice(0, 24) || '我的进行';
                    var name = window.prompt('给这个进行起个名字：', def);
                    if (name === null) return;
                    name = String(name).trim() || '未命名进行';
                    var snap = currentProgSnapshot();
                    snap.id = 'p' + Date.now();
                    snap.name = name;
                    snap.savedAt = Date.now();
                    savedProgs.unshift(snap);
                    if (savedProgs.length > 30) savedProgs.length = 30;
                    persistSavedProgs();
                    renderSavedOptions(snap.id);
                    sayProg('已保存「' + name + '」', 'ok');
                });
            }
            if (delBtn) {
                delBtn.addEventListener('click', function () {
                    var id = savedSel ? savedSel.value : '';
                    if (!id) { sayProg('先在下拉里选一个要删除的进行', 'err'); return; }
                    for (var i = 0; i < savedProgs.length; i++) {
                        if (String(savedProgs[i].id) === id) {
                            var nm = savedProgs[i].name || '未命名进行';
                            if (!window.confirm('删除已保存的进行「' + nm + '」？')) return;
                            savedProgs.splice(i, 1);
                            persistSavedProgs();
                            renderSavedOptions('');
                            sayProg('已删除「' + nm + '」', 'ok');
                            return;
                        }
                    }
                });
            }
            if (shareBtn) {
                shareBtn.addEventListener('click', function () {
                    var snap = currentProgSnapshot();
                    var sp = new URLSearchParams();
                    sp.set('prog', snap.text || '');
                    sp.set('bpm', String(snap.bpm));
                    sp.set('beats', String(snap.beats));
                    sp.set('pat', String(snap.pat));
                    sp.set('key', String(snap.key));
                    sp.set('loop', snap.loop ? '1' : '0');
                    sp.set('drums', snap.drums ? '1' : '0');
                    var url = location.origin + location.pathname + '?' + sp.toString() + '#prog';
                    copyProgLink(url);
                });
            }
            try {
                var shareParams = new URLSearchParams(location.search);
                if (shareParams.has('prog')) {
                    saveProg();
                }
            } catch (e) {}
            renderSavedOptions('');

            renderStrip();
            renderStrum();

            return { stop: stop };
        })();
            return progApi;
        }

        // ===================================================================
        // 八、指板速认 / 和弦识别
        // ===================================================================
        var fretApi = null;
        function ensureFret() {
            if (fretApi) return fretApi;
            fretApi = (function initFret() {
            var svg = document.getElementById('fbSvg');
            var side = document.getElementById('fbSide');
            var statusEl = document.getElementById('fbStatus');
            var quizBtn = document.getElementById('fbModeQuiz');
            var findBtn = document.getElementById('fbModeFind');
            var earBtn = document.getElementById('fbModeEar');
            var clearBtn = document.getElementById('fbClear');
            var nextBtn = document.getElementById('fbNext');
            var replayBtn = document.getElementById('fbReplay');
            var rangeSel = document.getElementById('fbRange');
            var rangeField = document.getElementById('fbRangeField');
            var refField = document.getElementById('fbRefField');
            var refChk = document.getElementById('fbRef');
            var earRangeField = document.getElementById('fbEarRangeField');
            var earRangeSel = document.getElementById('fbEarRange');
            var earWrongField = document.getElementById('fbEarWrongField');
            var earWrongChk = document.getElementById('fbEarOnlyWrong');
            var clearStatsBtn = document.getElementById('fbClearStats');
            var card = document.getElementById('fretCard');

            var NFRET = 12;        // 指板画到 12 品
            var SX = 13;           // 左边弦号那一列的宽度
            var X0 = 32 + SX;      // 一品左边界
            var DX = 24;
            var Y0 = 22;
            var DY = 28;
            var OPEN_X = 12 + SX;  // 空弦那一列的中心

            var mode = 'quiz';
            var maxFret = 7;       // 出题最多到几品，由“范围”决定
            var picked = {};
            var target = null;
            var last = null;
            var locked = false;

            // 今日统计、最佳连对与最近错题：认音练习 / 听音找位分开记
            var EAR_RANGES = {
                low: { lo: 40, hi: 69, label: '空弦–5 品' },
                mid: { lo: 45, hi: 76, label: '5–12 品' },
                all: { lo: 40, hi: 76, label: '全把位' }
            };
            var earRangeVal = 'all';
            function todayKey() {
                var d = new Date();
                return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
            }
            function blankModeStat() {
                return { right: 0, total: 0, streak: 0, best: 0, wrong: {}, recent: [] };
            }
            function normModeStat(raw) {
                var out = blankModeStat();
                if (!raw || typeof raw !== 'object') return out;
                out.right = Math.max(0, parseInt(raw.right, 10) || 0);
                out.total = Math.max(out.right, parseInt(raw.total, 10) || 0);
                out.streak = Math.max(0, parseInt(raw.streak, 10) || 0);
                out.best = Math.max(out.streak, parseInt(raw.best, 10) || 0);
                if (raw.wrong && typeof raw.wrong === 'object') {
                    Object.keys(raw.wrong).forEach(function (k) {
                        var n = parseInt(raw.wrong[k], 10) || 0;
                        if (n > 0) out.wrong[k] = n;
                    });
                }
                if (Array.isArray(raw.recent)) {
                    out.recent = raw.recent.filter(function (x) { return typeof x === 'string'; }).slice(0, 3);
                }
                return out;
            }
            function carryBest(raw) {
                var out = blankModeStat();
                if (raw && typeof raw === 'object') out.best = Math.max(0, parseInt(raw.best, 10) || 0);
                return out;
            }
            function loadFretStats() {
                var raw = WState.get('fretStats');
                var td = todayKey();
                if (raw && raw.day === td) {
                    return { day: td, quiz: normModeStat(raw.quiz), ear: normModeStat(raw.ear) };
                }
                return { day: td, quiz: carryBest(raw && raw.quiz), ear: carryBest(raw && raw.ear) };
            }
            function saveFretStats() { WState.set('fretStats', fretStats); }
            function addRecent(st, label) {
                st.recent = [label].concat(st.recent.filter(function (x) { return x !== label; })).slice(0, 3);
            }
            function recentText(st) {
                return st.recent.length ? st.recent.join(' · ') : '暂无';
            }
            function statLineHtml(st) {
                return '今日答对 <b>' + st.right + '/' + st.total + '</b> · 连对 <b>' + st.streak +
                    '</b> · 最佳 <b>' + st.best + '</b>';
            }
            var fretStats = loadFretStats();

            // 听音找位（第三模式）的状态
            var earTarget = null;
            var earTried = false;
            var earDone = false;
            var earHit = null;
            var wrongDots = {};
            var earTimer = null;
            var quizTimer = null;

            function cxOf(f) { return f === 0 ? OPEN_X : X0 + (f - 0.5) * DX; }
            function cyOf(s) { return Y0 + s * DY; }
            function pcAt(s, f) { return (CHORD.STR_PC[s] + f) % 12; }

            function buildBoard() {
                var rightEdge = X0 + NFRET * DX;
                var bottom = Y0 + 5 * DY;
                var parts = [];
                var i, s, f;

                for (i = 0; i <= NFRET; i++) {
                    var x = X0 + i * DX;
                    parts.push('<line class="' + (i === 0 ? 'fb-nut' : 'fb-line') +
                        '" x1="' + x + '" y1="' + Y0 + '" x2="' + x + '" y2="' + bottom + '" />');
                }
                for (s = 0; s < 6; s++) {
                    parts.push('<line class="fb-line" x1="' + OPEN_X + '" y1="' + cyOf(s) +
                        '" x2="' + rightEdge + '" y2="' + cyOf(s) + '" />');
                }
                // 左边一列弦号：s = 0 是一弦（最细），画在最上面
                for (s = 0; s < 6; s++) {
                    parts.push('<text class="fb-str" x="' + (SX / 2 + 1) + '" y="' + cyOf(s) +
                        '">' + (s + 1) + '</text>');
                }
                for (f = 1; f <= NFRET; f++) {
                    parts.push('<text class="fb-num" x="' + (X0 + (f - 0.5) * DX) +
                        '" y="' + (bottom + 14) + '">' + f + '</text>');
                }

                for (s = 0; s < 6; s++) {
                    for (f = 0; f <= NFRET; f++) {
                        parts.push('<circle class="fb-dot" data-s="' + s + '" data-f="' + f +
                            '" cx="' + cxOf(f) + '" cy="' + cyOf(s) + '" r="8.2" tabindex="0" role="button" aria-label="' +
                            (s + 1) + ' 弦 ' + (f === 0 ? '空弦' : f + ' 品') + '" />');
                    }
                }

                svg.innerHTML = parts.join('');
                svg.setAttribute('viewBox', '0 0 ' + (rightEdge + 22) + ' ' + (bottom + 24));
            }

            function paintDots() {
                var dots = svg.querySelectorAll('.fb-dot');
                Array.prototype.forEach.call(dots, function (d) {
                    var s = parseInt(d.getAttribute('data-s'), 10);
                    var f = parseInt(d.getAttribute('data-f'), 10);
                    var k = s + '-' + f;
                    d.classList.remove('is-on', 'is-target', 'is-ok', 'is-wrong', 'is-sol');
                    d.setAttribute('tabindex', mode === 'quiz' ? '-1' : '0');
                    if (mode === 'quiz') {
                        d.classList.toggle('is-on', !!picked[k]);
                        d.classList.toggle('is-target', !!(target && target.s === s && target.f === f));
                        // 一揭晓就变绿：那个位置本来就是正确答案，标红反而误导
                        d.classList.toggle('is-ok', !!(last && last.s === s && last.f === f));
                    } else if (mode === 'find') {
                        d.classList.toggle('is-on', !!picked[k]);
                    } else {
                        if (wrongDots[k]) d.classList.add('is-wrong');
                        if (earDone && earTarget && pcAt(s, f) === earTarget.pc) d.classList.add('is-sol');
                        if (earHit && earHit.s === s && earHit.f === f) d.classList.add('is-ok');
                    }
                });
            }

            function renderQuizSide() {
                side.innerHTML = '';

                var keys = document.createElement('div');
                keys.className = 'fb-keys';
                CHORD.ROOT_NAMES.forEach(function (nm, pc) {
                    var b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'fb-key';
                    b.textContent = nm;
                    b.addEventListener('click', function () { answer(pc, b); });
                    keys.appendChild(b);
                });
                side.appendChild(keys);

                var st = fretStats.quiz;
                var stEl = document.createElement('p');
                stEl.className = 'fb-stat';
                stEl.innerHTML = statLineHtml(st);
                side.appendChild(stEl);

                var recEl = document.createElement('p');
                recEl.className = 'fb-recent';
                recEl.textContent = '最近错题：' + recentText(st);
                side.appendChild(recEl);
            }

            function escFb(s) {
                return String(s).replace(/[&<>"]/g, function (ch) {
                    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch];
                });
            }

            function renderFindSide() {
                var notes = [];
                Object.keys(picked).forEach(function (k) {
                    var p = k.split('-');
                    notes.push({ s: parseInt(p[0], 10), f: parseInt(p[1], 10) });
                });

                if (!notes.length) {
                    side.innerHTML = '<p class="fb-empty">在指板上点位置。点错再点一下取消；两个音按音程或强力和弦判断，三个音以上按和弦结构判断。</p>';
                    return;
                }

                var res = CHORD.identify(notes);
                var html = '';

                if (res.kind === 'chord') {
                    var m = res.chords[0];
                    html += '<div class="fb-result">';
                    html += '<div class="fb-head"><span class="fb-chord">' + escFb(m.name) + '</span>' +
                        '<span class="fb-tag">' + escFb(m.typeLabel) + '</span>';
                    if (m.omitText) html += '<span class="fb-tag is-accent">' + escFb(m.omitText) + '</span>';
                    html += '</div>';
                    html += '<span class="fb-notes">组成：' + m.sounding.map(function (t) {
                        return escFb(t.name) + '（' + escFb(t.degText) + '）';
                    }).join(' · ') + '</span>';
                    html += '<span class="fb-alt">' + escFb(m.bassText) + '</span>';
                    var alts = res.chords.slice(1, 4);
                    if (alts.length) {
                        html += '<span class="fb-alt">同一组音也可读作：' + alts.map(function (a) {
                            return escFb(a.name) + (a.omitText ? '（' + escFb(a.omitText) + '）' : '');
                        }).join(' / ') + '。</span>';
                    }
                    html += '</div>';
                } else if (res.kind === 'dyad') {
                    html += '<div class="fb-result">';
                    html += '<div class="fb-head"><span class="fb-chord">' + escFb(res.dyad.left) + ' → ' +
                        escFb(res.dyad.right) + '</span><span class="fb-tag">' + escFb(res.dyad.interval) + '</span></div>';
                    html += '<span class="fb-notes">目前只有两个不同音级，还不能确定完整和弦；再加一个音试试。</span>';
                    html += '</div>';
                } else if (res.kind === 'single') {
                    html += '<div class="fb-result">';
                    html += '<div class="fb-head"><span class="fb-chord">' + escFb(res.single.name) +
                        '</span><span class="fb-tag">单音</span></div>';
                    html += '<span class="fb-notes">只点到一个音级（可能在不同把位重复），再加一个音试试。</span>';
                    html += '</div>';
                } else {
                    html += '<div class="fb-result">';
                    html += '<div class="fb-head"><span class="fb-chord is-plain">不构成标准和弦</span></div>';
                    html += '<span class="fb-notes">低音 ' + escFb(res.unmatched.bassName) + '；其余音：' +
                        res.unmatched.intervals.map(function (it) {
                            return escFb(it.name) + '（' + escFb(it.interval) + '）';
                        }).join(' · ') + '。</span>';
                    html += '</div>';
                }

                html += '<p class="fb-stat">' + res.notes.map(function (n2) {
                    return (n2.s + 1) + ' 弦 ' + (n2.f === 0 ? '空弦' : n2.f + ' 品') +
                        ' · ' + escFb(n2.name);
                }).join('<br>') + '</p>';

                side.innerHTML = html;
            }

            function renderEarSide() {
                var st = fretStats.ear;
                var rng = EAR_RANGES[earRangeVal] || EAR_RANGES.all;
                side.innerHTML = '<p class="fb-empty">听一个音，在左边指板上点出它所在的任意位置——只要音名对了，哪根弦、第几品都行。' +
                    (refChk.checked ? '开始时会先给一个低音 C 当参照。' : '') +
                    '当前音域：' + rng.label + '。</p>' +
                    '<p class="fb-stat">' + statLineHtml(st) + '</p>' +
                    '<p class="fb-recent">最近错题：' + recentText(st) + '</p>';
            }

            function renderSide() {
                if (mode === 'quiz') renderQuizSide();
                else if (mode === 'find') renderFindSide();
                else renderEarSide();
            }

            function playMidi(midi) {
                var c = audioCtx();
                blip(c, [midi], c.currentTime + 0.03, 0.8, 0, 0.17);
            }

            function playEarTarget() {
                if (!earTarget) return;
                var c = audioCtx();
                var t = c.currentTime + 0.03;
                if (refChk.checked) {
                    blip(c, [48], t, 0.5, 0, 0.14);
                    blip(c, [earTarget.midi], t + 0.72, 0.8, 0, 0.17);
                } else {
                    blip(c, [earTarget.midi], t, 0.8, 0, 0.17);
                }
            }

            function randomMidiForPc(pc, rng) {
                var first = rng.lo + ((pc - (rng.lo % 12) + 12) % 12);
                if (first > rng.hi) return null;
                var count = Math.floor((rng.hi - first) / 12) + 1;
                return first + Math.floor(Math.random() * count) * 12;
            }

            function newEarQuestion() {
                if (earTimer) { clearTimeout(earTimer); earTimer = null; }
                var rng = EAR_RANGES[earRangeVal] || EAR_RANGES.all;
                var st = fretStats.ear;
                var wrongKeys = Object.keys(st.wrong);
                var pc = null;
                if (earWrongChk.checked && wrongKeys.length) {
                    pc = parseInt(wrongKeys[Math.floor(Math.random() * wrongKeys.length)], 10);
                }
                var midi = null;
                if (pc !== null && !isNaN(pc)) midi = randomMidiForPc(pc, rng);
                if (midi === null) midi = rng.lo + Math.floor(Math.random() * (rng.hi - rng.lo + 1));
                earTarget = { midi: midi };
                earTarget.pc = earTarget.midi % 12;
                earTried = false;
                earDone = false;
                earHit = null;
                wrongDots = {};
                statusEl.textContent = (refChk.checked ? '先听参照 C，再听目标音' : '听目标音，在指板上找') +
                    ' · ' + rng.label;
                renderEarSide();
                paintDots();
                if (card && !card.hidden) playEarTarget();
            }

            function earAnswer(s, f) {
                if (!earTarget || earDone) return;
                var st = fretStats.ear;
                var pc = pcAt(s, f);
                var where = (s + 1) + ' 弦 ' + (f === 0 ? '空弦' : f + ' 品');
                var targetName = CHORD.ROOT_NAMES[earTarget.pc];
                if (pc === earTarget.pc) {
                    if (!earTried) {
                        st.total++;
                        st.right++;
                        st.streak++;
                        if (st.streak > st.best) st.best = st.streak;
                        delete st.wrong[earTarget.pc];
                        st.recent = st.recent.filter(function (x) { return x !== targetName; });
                        practiceTouch('fret');
                        practiceAnswer('fretEar', true);
                    } else {
                        st.right++;
                        delete st.wrong[earTarget.pc];
                        addRecent(st, targetName);
                    }
                    saveFretStats();
                    earTried = true;
                    earDone = true;
                    earHit = { s: s, f: f };
                    wrongDots = {};
                    statusEl.textContent = '对了：' + where + ' = ' + targetName;
                    renderEarSide();
                    paintDots();
                    playMidi(earTarget.midi);
                    earTimer = setTimeout(function () {
                        earTimer = null;
                        if (mode === 'ear' && card && !card.hidden) newEarQuestion();
                    }, 1150);
                } else {
                    if (!earTried) {
                        earTried = true;
                        st.total++;
                        st.streak = 0;
                        st.wrong[earTarget.pc] = (st.wrong[earTarget.pc] || 0) + 1;
                        saveFretStats();
                        practiceTouch('fret');
                        practiceAnswer('fretEar', false);
                    }
                    wrongDots[s + '-' + f] = true;
                    statusEl.textContent = '那里是 ' + CHORD.ROOT_NAMES[pc] + '，不是目标音' +
                        (refChk.checked ? '，先听参照 C 再听目标音' : '，再听一遍');
                    renderEarSide();
                    paintDots();
                }
            }

            function newQuestion() {
                if (mode !== 'quiz') return;
                target = {
                    s: Math.floor(Math.random() * 6),
                    f: 1 + Math.floor(Math.random() * maxFret)
                };
                last = null;
                locked = false;
                nextBtn.hidden = true;
                statusEl.textContent = '';
                renderSide();
                paintDots();
            }

            function answer(pc, btn) {
                if (!target || locked) return;
                locked = true;
                var st = fretStats.quiz;
                var want = pcAt(target.s, target.f);
                var ok = (pc === want);
                var where = (target.s + 1) + ' 弦 ' + target.f + ' 品';
                var name = CHORD.ROOT_NAMES[want];

                st.total++;
                practiceTouch('fret');
                practiceAnswer('fret', ok);
                if (ok) {
                    st.right++;
                    st.streak++;
                    if (st.streak > st.best) st.best = st.streak;
                    delete st.wrong[name];
                    st.recent = st.recent.filter(function (x) { return x !== name; });
                } else {
                    st.streak = 0;
                    st.wrong[name] = (st.wrong[name] || 0) + 1;
                    addRecent(st, name);
                }
                saveFretStats();
                last = { s: target.s, f: target.f, ok: ok };

                btn.classList.add(ok ? 'is-right' : 'is-wrong');
                paintDots();

                // 统计只重写这两行，不重建整块，免得把刚标红的按钮抹掉
                var stat = side.querySelector('.fb-stat');
                if (stat) stat.innerHTML = statLineHtml(st);
                var recentEl = side.querySelector('.fb-recent');
                if (recentEl) recentEl.textContent = '最近错题：' + recentText(st);

                if (ok) {
                    statusEl.textContent = where + ' = ' + name;
                    if (quizTimer) clearTimeout(quizTimer);
                    quizTimer = setTimeout(function () {
                        quizTimer = null;
                        if (mode === 'quiz') newQuestion();
                    }, 620);       // 对了就往下走，别拖节奏
                } else {
                    statusEl.textContent = '答错：' + where + ' = ' + name;
                    nextBtn.hidden = false;             // 停在原位，等你自己确认
                }
            }

            function setMode(m) {
                if (earTimer) { clearTimeout(earTimer); earTimer = null; }
                if (quizTimer) { clearTimeout(quizTimer); quizTimer = null; }
                mode = m;
                quizBtn.classList.toggle('is-playing', m === 'quiz');
                findBtn.classList.toggle('is-playing', m === 'find');
                earBtn.classList.toggle('is-playing', m === 'ear');
                clearBtn.hidden = (m !== 'find');
                rangeField.hidden = (m !== 'quiz');   // 抽题范围只对认音练习有意义
                earRangeField.hidden = (m !== 'ear');
                earWrongField.hidden = (m !== 'ear');
                replayBtn.hidden = (m !== 'ear');
                refField.hidden = (m !== 'ear');
                nextBtn.hidden = true;
                svg.classList.toggle('is-quiz', m === 'quiz');
                Array.prototype.forEach.call(svg.querySelectorAll('.fb-dot'), function (d) {
                    d.setAttribute('tabindex', m === 'quiz' ? '-1' : '0');
                });
                picked = {};
                target = null;
                last = null;
                locked = false;
                earTarget = null;
                earTried = false;
                earDone = false;
                earHit = null;
                wrongDots = {};
                statusEl.textContent = '';

                if (m === 'quiz') {
                    newQuestion();
                } else if (m === 'find') {
                    renderSide();
                    paintDots();
                } else {
                    renderEarSide();
                    paintDots();
                    newEarQuestion();
                }
            }

            function stop() {
                if (earTimer) { clearTimeout(earTimer); earTimer = null; }
            }

            function enter() {
                if (mode !== 'ear' || !card || card.hidden) return;
                if (earTarget && earDone) {
                    // 上一题答对后切走页面：计时器被取消，回来直接出一题新的，别停在已揭晓的题上
                    newEarQuestion();
                    return;
                }
                if (earTarget && !earDone) {
                    var rngNow = EAR_RANGES[earRangeVal] || EAR_RANGES.all;
                    statusEl.textContent = (refChk.checked ? '先听参照 C，再听目标音' : '听目标音，在指板上找') +
                        ' · ' + rngNow.label;
                    playEarTarget();
                }
            }

            function saveFret() {
                WState.set('fret', {
                    range: rangeSel.value,
                    mode: mode,
                    ref: refChk.checked,
                    earRange: earRangeVal,
                    earWrong: earWrongChk.checked
                });
            }

            function fretDotTap(s, f) {
                if (isNaN(s) || isNaN(f)) return;
                if (mode === 'ear') {
                    earAnswer(s, f);
                    return;
                }
                if (mode !== 'find') return;
                var k = s + '-' + f;
                if (picked[k]) delete picked[k];
                else picked[k] = true;
                paintDots();
                renderSide();
            }

            svg.addEventListener('click', function (e) {
                var t = e.target;
                if (!t || !t.classList || !t.classList.contains('fb-dot')) return;
                fretDotTap(parseInt(t.getAttribute('data-s'), 10), parseInt(t.getAttribute('data-f'), 10));
            });
            svg.addEventListener('keydown', function (e) {
                if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
                var t = e.target;
                if (!t || !t.classList || !t.classList.contains('fb-dot')) return;
                e.preventDefault();
                fretDotTap(parseInt(t.getAttribute('data-s'), 10), parseInt(t.getAttribute('data-f'), 10));
            });

            quizBtn.addEventListener('click', function () {
                setMode('quiz');
                saveFret();
            });
            findBtn.addEventListener('click', function () {
                setMode('find');
                saveFret();
            });
            earBtn.addEventListener('click', function () {
                setMode('ear');
                saveFret();
            });
            clearBtn.addEventListener('click', function () {
                picked = {};
                paintDots();
                renderSide();
            });
            replayBtn.addEventListener('click', function () {
                if (mode !== 'ear' || !earTarget || earDone) return;
                statusEl.textContent = '再听：' + (refChk.checked ? '参照 C → 目标音' : '目标音');
                playEarTarget();
            });
            refChk.addEventListener('change', function () {
                saveFret();
                if (mode === 'ear') {
                    renderEarSide();
                    if (!earDone && card && !card.hidden) playEarTarget();
                }
            });

            // 答错时停着不走，靠这个按钮往下翻
            nextBtn.addEventListener('click', function () {
                if (mode === 'quiz' && locked) newQuestion();
            });

            earRangeSel.addEventListener('change', function () {
                earRangeVal = EAR_RANGES[earRangeSel.value] ? earRangeSel.value : 'all';
                saveFret();
                if (mode === 'ear') newEarQuestion();
            });
            earWrongChk.addEventListener('change', function () {
                saveFret();
                if (mode === 'ear') newEarQuestion();
            });
            clearStatsBtn.addEventListener('click', function () {
                fretStats = { day: todayKey(), quiz: blankModeStat(), ear: blankModeStat() };
                saveFretStats();
                statusEl.textContent = '记录已清空';
                renderSide();
                paintDots();
                clearStatsBtn.blur();
            });

            var savedFret = WState.get('fret') || {};
            if (savedFret.range && Array.prototype.some.call(rangeSel.options, function (o) { return o.value === String(savedFret.range); })) {
                rangeSel.value = String(savedFret.range);
            }
            if (typeof savedFret.ref === 'boolean') refChk.checked = savedFret.ref;
            if (savedFret.earRange && EAR_RANGES[savedFret.earRange]) earRangeVal = savedFret.earRange;
            earRangeSel.value = earRangeVal;
            if (typeof savedFret.earWrong === 'boolean') earWrongChk.checked = savedFret.earWrong;
            rangeSel.addEventListener('change', function () {
                maxFret = parseInt(rangeSel.value, 10) || 7;
                if (mode === 'quiz') newQuestion();
                saveFret();
            });

            maxFret = parseInt(rangeSel.value, 10) || 7;
            buildBoard();
            var initialMode = savedFret.mode === 'find' || savedFret.mode === 'ear' ? savedFret.mode : 'quiz';
            setMode(initialMode);

            return { stop: stop, enter: enter };
        })();
            return fretApi;
        }

        // ===================================================================
        // 九、练耳
        // ===================================================================
var earReady = false;
        function ensureEar() {
            if (earReady) return;
            earReady = true;
            (function initEar() {
            var kindSel = document.getElementById('earKind');
            var replayBtn = document.getElementById('earReplay');
            var nextBtn = document.getElementById('earNext');
            var rootChk = document.getElementById('earRoot');
            var scopeSel = document.getElementById('earScope');
            var dirSel = document.getElementById('earDir');
            var dirField = document.getElementById('earDirField');
            var onlyWrongChk = document.getElementById('earOnlyWrong');
            var resetBtn = document.getElementById('earReset');
            var scoreEl = document.getElementById('earScore');
            var statsEl = document.getElementById('earStats');
            var optsEl = document.getElementById('earOpts');
            var feedEl = document.getElementById('earFeed');

            var INTERVALS = [
                { n: 1, label: '小二度' },
                { n: 2, label: '大二度' },
                { n: 3, label: '小三度' },
                { n: 4, label: '大三度' },
                { n: 5, label: '纯四度' },
                { n: 6, label: '增四 · 减五' },
                { n: 7, label: '纯五度' },
                { n: 8, label: '小六度' },
                { n: 9, label: '大六度' },
                { n: 10, label: '小七度' },
                { n: 11, label: '大七度' },
                { n: 12, label: '纯八度' }
            ];

            var CHORD_IDS = ['maj', 'min', 'dim', 'aug', '7', 'maj7', 'm7', 'm7b5', 'sus4'];
            var CHORDS = CHORD.TYPES.filter(function (t) {
                return CHORD_IDS.indexOf(t.id) >= 0;
            });
            var TRIAD_IDS = ['maj', 'min', 'dim', 'aug'];
            var TRIAD_CHORDS = CHORDS.filter(function (t) {
                return TRIAD_IDS.indexOf(t.id) >= 0;
            });

            var SCOPES = {
                interval: [
                    { v: 'all', label: '全部（1–12 半音）' },
                    { v: 'p5', label: '五度以内（1–7 半音）' }
                ],
                chord: [
                    { v: 'all', label: '全部（含七和弦、挂留）' },
                    { v: 'triad', label: '三和弦（大/小/减/增）' }
                ]
            };

            function blankStat() {
                return { right: 0, total: 0, streak: 0, best: 0, wrong: {} };
            }

            function normalizeStats(raw) {
                var out = { interval: blankStat(), chord: blankStat() };
                if (!raw || typeof raw !== 'object') return out;
                ['interval', 'chord'].forEach(function (k) {
                    var s = raw[k];
                    if (!s || typeof s !== 'object') return;
                    out[k].right = Math.max(0, parseInt(s.right, 10) || 0);
                    out[k].total = Math.max(out[k].right, parseInt(s.total, 10) || 0);
                    out[k].streak = Math.max(0, parseInt(s.streak, 10) || 0);
                    out[k].best = Math.max(out[k].streak, parseInt(s.best, 10) || 0);
                    if (s.wrong && typeof s.wrong === 'object') {
                        Object.keys(s.wrong).forEach(function (w) {
                            var n = parseInt(s.wrong[w], 10) || 0;
                            if (n > 0) out[k].wrong[w] = n;
                        });
                    }
                });
                return out;
            }

            var savedEar = WState.get('ear') || {};
            var stats = normalizeStats(savedEar.stats);
            var scopeByKind = {
                interval: (savedEar.scopeInterval === 'p5' || savedEar.scopeInterval === 'all') ? savedEar.scopeInterval : 'all',
                chord: (savedEar.scopeChord === 'triad' || savedEar.scopeChord === 'all') ? savedEar.scopeChord : 'all'
            };

            function saveEar() {
                WState.set('ear', {
                    kind: kindSel.value,
                    root: rootChk.checked,
                    scopeInterval: scopeByKind.interval,
                    scopeChord: scopeByKind.chord,
                    dir: dirSel.value,
                    onlyWrong: onlyWrongChk.checked,
                    stats: stats
                });
            }

            var q = null;
            var locked = false;

            function shuffle(a) {
                for (var i = a.length - 1; i > 0; i--) {
                    var j = Math.floor(Math.random() * (i + 1));
                    var tmp = a[i];
                    a[i] = a[j];
                    a[j] = tmp;
                }
                return a;
            }

            function sample(arr, n, skip) {
                var pool = arr.filter(function (x) { return x !== skip; });
                return shuffle(pool).slice(0, n);
            }

            function intervalPool() {
                return scopeByKind.interval === 'p5'
                    ? INTERVALS.filter(function (it) { return it.n <= 7; })
                    : INTERVALS;
            }

            function chordPool() {
                return scopeByKind.chord === 'triad' ? TRIAD_CHORDS : CHORDS;
            }

            function keyOfTarget(kind, target) {
                return kind === 'interval' ? String(target.n) : target.id;
            }

            function wrongItems(kind, pool) {
                var st = stats[kind];
                return pool.filter(function (it) { return st.wrong[keyOfTarget(kind, it)] > 0; });
            }

            function renderScopeOptions() {
                var kind = kindSel.value;
                var list = SCOPES[kind] || SCOPES.interval;
                scopeSel.innerHTML = '';
                list.forEach(function (it) {
                    var o = document.createElement('option');
                    o.value = it.v;
                    o.textContent = it.label;
                    scopeSel.appendChild(o);
                });
                var cur = scopeByKind[kind];
                if (!list.some(function (it) { return it.v === cur; })) {
                    cur = 'all';
                    scopeByKind[kind] = cur;
                }
                scopeSel.value = cur;
                dirField.hidden = (kind !== 'interval');
            }

            function statLine(kind, label) {
                var s = stats[kind];
                var pct = s.total ? Math.round(s.right / s.total * 100) + '%' : '—';
                var wrongCount = Object.keys(s.wrong).length;
                return '<b>' + label + '</b> ' + s.right + '/' + s.total + '（' + pct + '）' +
                    ' · 连对 ' + s.streak + ' · 最佳 ' + s.best +
                    ' · 错题 ' + wrongCount + ' 题';
            }

            function updateStatsUI() {
                statsEl.innerHTML = statLine('interval', '音程') + '<br>' + statLine('chord', '和弦');
                var kind = kindSel.value;
                var s = stats[kind];
                if (!s.total) {
                    scoreEl.textContent = '正确率 —';
                } else {
                    scoreEl.textContent = '正确率 ' + Math.round(s.right / s.total * 100) + '%（' +
                        s.right + '/' + s.total + '）· 连对 ' + s.streak;
                }
            }

            function play() {
                if (!q) return;
                var c = audioCtx();
                var t0 = c.currentTime + 0.06;

                if (q.kind === 'interval') {
                    var lo = q.low;
                    var hi = q.high;
                    var dir = q.dir || 'up';
                    if (rootChk.checked) {
                        blip(c, [lo], t0, 0.5, 0, 0.16);
                        var t1 = t0 + 0.68;
                        if (dir === 'harm') {
                            blip(c, [lo, hi], t1, 0.8, 0, 0.13);
                        } else if (dir === 'down') {
                            blip(c, [hi], t1, 0.62, 0, 0.16);
                            blip(c, [lo], t1 + 0.6, 0.62, 0, 0.16);
                        } else {
                            blip(c, [hi], t1, 0.7, 0, 0.16);
                        }
                    } else if (dir === 'harm') {
                        blip(c, [lo, hi], t0, 0.95, 0, 0.13);
                    } else if (dir === 'down') {
                        blip(c, [hi], t0, 0.62, 0, 0.16);
                        blip(c, [lo], t0 + 0.62, 0.62, 0, 0.16);
                    } else {
                        blip(c, [lo], t0, 0.62, 0, 0.16);
                        blip(c, [hi], t0 + 0.62, 0.7, 0, 0.16);
                    }
                } else {
                    var midis = q.target.ivs.map(function (s) { return q.base + s; });
                    if (rootChk.checked) {
                        blip(c, [q.base], t0, 0.45, 0, 0.15);
                        midis.forEach(function (m, i) { pluck(c, m, t0 + 0.64 + i * 0.02, 0.085); });
                    } else {
                        midis.forEach(function (m, i) { pluck(c, m, t0 + i * 0.02, 0.085); });
                    }
                }
            }

            function renderOpts() {
                optsEl.innerHTML = '';
                q.opts.forEach(function (o) {
                    var b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'ear-opt';
                    b.textContent = q.kind === 'interval'
                        ? (o.n + ' 个半音 · ' + o.label)
                        : o.label;
                    b.addEventListener('click', function () { answer(o, b); });
                    optsEl.appendChild(b);
                });
            }

            function answer(o, btn) {
                if (locked || !q) return;
                locked = true;

                var kind = q.kind;
                var st = stats[kind];
                var ok = (o === q.target);
                var key = keyOfTarget(kind, q.target);

                st.total++;
                practiceTouch('ear');
                practiceAnswer('ear', ok);
                if (ok) {
                    st.right++;
                    st.streak++;
                    if (st.streak > st.best) st.best = st.streak;
                    if (onlyWrongChk.checked && st.wrong[key]) delete st.wrong[key];
                } else {
                    st.streak = 0;
                    st.wrong[key] = (st.wrong[key] || 0) + 1;
                }
                saveEar();
                updateStatsUI();

                btn.classList.add(ok ? 'is-right' : 'is-wrong');

                if (!ok) {
                    var btns = optsEl.querySelectorAll('.ear-opt');
                    var idx = q.opts.indexOf(q.target);
                    if (btns[idx]) btns[idx].classList.add('is-right');
                }

                feedEl.className = 'ear-feed ' + (ok ? 'is-right' : 'is-wrong');
                if (ok) {
                    feedEl.textContent = '对了 · ' + q.target.label +
                        (onlyWrongChk.checked ? '（已从错题本移出）' : '');
                } else {
                    feedEl.textContent = '正确答案：' + q.target.label + '（已记入错题本）';
                }

                if (ok) setTimeout(newQuestion, 850);
            }

            function newQuestion() {
                var base = 48 + Math.floor(Math.random() * 8);
                var kind = kindSel.value;

                if (kind === 'interval') {
                    var pool = intervalPool();
                    var tgt = pool[Math.floor(Math.random() * pool.length)];
                    if (onlyWrongChk.checked) {
                        var wlist = wrongItems('interval', pool);
                        if (wlist.length) tgt = wlist[Math.floor(Math.random() * wlist.length)];
                    }
                    var dir = dirSel.value;
                    if (dir !== 'up' && dir !== 'down' && dir !== 'harm') dir = 'up';
                    q = {
                        kind: 'interval',
                        low: base,
                        high: base + tgt.n,
                        dir: dir,
                        target: tgt,
                        opts: shuffle(sample(pool, Math.min(3, pool.length - 1), tgt).concat([tgt]))
                    };
                } else {
                    var poolC = chordPool();
                    var tgt2 = poolC[Math.floor(Math.random() * poolC.length)];
                    if (onlyWrongChk.checked) {
                        var wc = wrongItems('chord', poolC);
                        if (wc.length) tgt2 = wc[Math.floor(Math.random() * wc.length)];
                    }
                    q = {
                        kind: 'chord',
                        base: base,
                        target: tgt2,
                        opts: shuffle(sample(poolC, Math.min(3, poolC.length - 1), tgt2).concat([tgt2]))
                    };
                }

                locked = false;
                feedEl.className = 'ear-feed';
                feedEl.textContent = '听，然后选一个';
                renderOpts();
                play();
            }

            kindSel.addEventListener('change', function () {
                renderScopeOptions();
                newQuestion();
                saveEar();
            });
            scopeSel.addEventListener('change', function () {
                scopeByKind[kindSel.value] = scopeSel.value;
                saveEar();
                newQuestion();
            });
            dirSel.addEventListener('change', function () {
                saveEar();
                if (q && q.kind === 'interval' && !locked) play();
            });
            onlyWrongChk.addEventListener('change', function () {
                saveEar();
                if (q && !locked) newQuestion();
            });
            resetBtn.addEventListener('click', function () {
                stats = { interval: blankStat(), chord: blankStat() };
                saveEar();
                updateStatsUI();
                feedEl.className = 'ear-feed';
                feedEl.textContent = '统计与错题本已清空';
            });
            replayBtn.addEventListener('click', function () {
                if (!q) { newQuestion(); return; }
                play();
            });
            nextBtn.addEventListener('click', newQuestion);
            rootChk.addEventListener('change', function () {
                saveEar();
                if (q && !locked) play();
            });

            // 恢复本机保存的选项
            if (savedEar.kind === 'chord' || savedEar.kind === 'interval') kindSel.value = savedEar.kind;
            if (typeof savedEar.root === 'boolean') rootChk.checked = savedEar.root;
            if (savedEar.dir === 'up' || savedEar.dir === 'down' || savedEar.dir === 'harm') dirSel.value = savedEar.dir;
            if (typeof savedEar.onlyWrong === 'boolean') onlyWrongChk.checked = savedEar.onlyWrong;
            renderScopeOptions();
            updateStatsUI();

            // 初次进入先给一个明确的入口：点下去再来声音，也顺便满足浏览器的播放手势要求
            (function greet() {
                optsEl.innerHTML = '';
                var b = document.createElement('button');
                b.type = 'button';
                b.className = 'ear-opt';
                b.textContent = '▶ 开始第一题';
                b.addEventListener('click', newQuestion);
                optsEl.appendChild(b);
                feedEl.textContent = '选好类型和范围，点上面开始听';
            })();
        })();
        }

        // ===================================================================
        // 音阶调式共用表（音阶指板 / 音阶跟练）
        // ===================================================================
        var SCALE_MODES = [
            { id: 'major',      label: '大调',       ivs: [0, 2, 4, 5, 7, 9, 11],     degs: ['1', '2', '3', '4', '5', '6', '7'] },
            { id: 'minor',      label: '自然小调',   ivs: [0, 2, 3, 5, 7, 8, 10],     degs: ['1', '2', '♭3', '4', '5', '♭6', '♭7'] },
            { id: 'pentaMaj',   label: '大调五声',   ivs: [0, 2, 4, 7, 9],            degs: ['1', '2', '3', '5', '6'] },
            { id: 'pentaMin',   label: '小调五声',   ivs: [0, 3, 5, 7, 10],           degs: ['1', '♭3', '4', '5', '♭7'] },
            { id: 'blues',      label: '布鲁斯',     ivs: [0, 3, 5, 6, 7, 10],        degs: ['1', '♭3', '4', '♭5', '5', '♭7'] },
            { id: 'dorian',     label: '多利亚',     ivs: [0, 2, 3, 5, 7, 9, 10],     degs: ['1', '2', '♭3', '4', '5', '6', '♭7'] },
            { id: 'phrygian',   label: '弗里吉亚',   ivs: [0, 1, 3, 5, 7, 8, 10],     degs: ['1', '♭2', '♭3', '4', '5', '♭6', '♭7'] },
            { id: 'lydian',     label: '利底亚',     ivs: [0, 2, 4, 6, 7, 9, 11],     degs: ['1', '2', '3', '♯4', '5', '6', '7'] },
            { id: 'mixolydian', label: '混合利底亚', ivs: [0, 2, 4, 5, 7, 9, 10],     degs: ['1', '2', '3', '4', '5', '6', '♭7'] },
            { id: 'locrian',    label: '洛克里亚',   ivs: [0, 1, 3, 5, 6, 8, 10],     degs: ['1', '♭2', '♭3', '4', '♭5', '♭6', '♭7'] },
            { id: 'harmonic',   label: '和声小调',   ivs: [0, 2, 3, 5, 7, 8, 11],     degs: ['1', '2', '♭3', '4', '5', '♭6', '7'] }
        ];

        // ===================================================================
        // 十一、音阶指板
        // ===================================================================
        var scaleApi = null;
        function ensureScale() {
            if (scaleApi) return scaleApi;
            scaleApi = (function initScale() {
            var MODES = SCALE_MODES;
            var OPEN_MIDI = [64, 59, 55, 50, 45, 40];
            var FLAT_ROOTS = { 1: true, 3: true, 5: true, 6: true, 8: true, 10: true };

            var rootSel = document.getElementById('scRoot');
            var modeSel = document.getElementById('scMode');
            var rangeSel = document.getElementById('scRange');
            var labelSel = document.getElementById('scLabel');
            var ascBtn = document.getElementById('scAsc');
            var descBtn = document.getElementById('scDesc');
            var readoutEl = document.getElementById('scReadout');
            var nowEl = document.getElementById('scNow');
            var svg = document.getElementById('scSvg');

            var NFRET = 12;
            var SX = 13;
            var X0 = 32 + SX;
            var DX = 24;
            var Y0 = 22;
            var DY = 28;
            var OPEN_X = 12 + SX;
            var dotEls = [];
            var labEls = [];

            function cxOf(f) { return f === 0 ? OPEN_X : X0 + (f - 0.5) * DX; }
            function cyOf(s) { return Y0 + s * DY; }
            function pcAt(s, f) { return (CHORD.STR_PC[s] + f) % 12; }

            function buildBoard() {
                var rightEdge = X0 + NFRET * DX;
                var bottom = Y0 + 5 * DY;
                var parts = [];
                var i, s, f;
                for (i = 0; i <= NFRET; i++) {
                    var x = X0 + i * DX;
                    parts.push('<line class="' + (i === 0 ? 'fb-nut' : 'fb-line') +
                        '" x1="' + x + '" y1="' + Y0 + '" x2="' + x + '" y2="' + bottom + '" />');
                }
                for (s = 0; s < 6; s++) {
                    parts.push('<line class="fb-line" x1="' + OPEN_X + '" y1="' + cyOf(s) +
                        '" x2="' + rightEdge + '" y2="' + cyOf(s) + '" />');
                    parts.push('<text class="fb-str" x="' + (SX / 2 + 1) + '" y="' + cyOf(s) + '">' + (s + 1) + '</text>');
                }
                for (f = 1; f <= NFRET; f++) {
                    parts.push('<text class="fb-num" x="' + (X0 + (f - 0.5) * DX) +
                        '" y="' + (bottom + 14) + '">' + f + '</text>');
                }
                dotEls = [];
                labEls = [];
                for (s = 0; s < 6; s++) {
                    for (f = 0; f <= NFRET; f++) {
                        var key = s + '-' + f;
                        parts.push('<circle class="sc-dot" data-s="' + s + '" data-f="' + f +
                            '" data-k="' + key + '" cx="' + cxOf(f) + '" cy="' + cyOf(s) +
                            '" r="9.2" tabindex="0" role="button" aria-label="" />');
                        parts.push('<text class="sc-lab" data-lab="' + key + '" x="' + cxOf(f) +
                            '" y="' + cyOf(s) + '"></text>');
                    }
                }
                svg.innerHTML = parts.join('');
                svg.setAttribute('viewBox', '0 0 ' + (rightEdge + 22) + ' ' + (bottom + 24));
                dotEls = Array.prototype.slice.call(svg.querySelectorAll('.sc-dot'));
                labEls = Array.prototype.slice.call(svg.querySelectorAll('.sc-lab'));
            }

            var saved = WState.get('scale') || {};
            var rootPc = parseInt(saved.root, 10);
            if (isNaN(rootPc) || rootPc < 0 || rootPc > 11) rootPc = 0;
            var modeId = saved.mode || 'major';
            if (!MODES.some(function (m) { return m.id === modeId; })) modeId = 'major';
            var labelVal = saved.label === 'note' ? 'note' : 'deg';
            var rangeVal = saved.range || '0-5';
            if (!Array.prototype.some.call(rangeSel.options, function (o) { return o.value === rangeVal; })) rangeVal = '0-5';

            function getMode() {
                for (var i = 0; i < MODES.length; i++) if (MODES[i].id === modeId) return MODES[i];
                return MODES[0];
            }

            function noteNamePc(pc) {
                return FLAT_ROOTS[rootPc] ? CHORD.FLAT_NAMES[pc] : CHORD.ROOT_NAMES[pc];
            }

            function scaleInfo(pc) {
                var mode = getMode();
                var iv = (pc - rootPc + 12) % 12;
                for (var i = 0; i < mode.ivs.length; i++) {
                    if (mode.ivs[i] === iv) {
                        return { inScale: true, root: iv === 0, deg: mode.degs[i], index: i };
                    }
                }
                return { inScale: false, root: false, deg: '', index: -1 };
            }

            function activeRange() {
                var parts = String(rangeSel.value || '0-5').split('-');
                return { lo: parseInt(parts[0], 10) || 0, hi: parseInt(parts[1], 10) || 12 };
            }

            function renderReadout() {
                var mode = getMode();
                var names = mode.ivs.map(function (iv) {
                    return noteNamePc((rootPc + iv) % 12);
                });
                readoutEl.innerHTML = '<b>' + noteNamePc(rootPc) + ' ' + mode.label + '</b>' +
                    '<span>级数：' + mode.degs.join(' ') + '</span>' +
                    '<span>音名：' + names.join(' ') + '</span>';
            }

            function paint() {
                var rng = activeRange();
                var useNote = labelSel.value === 'note';
                dotEls.forEach(function (d, i) {
                    var s = parseInt(d.getAttribute('data-s'), 10);
                    var f = parseInt(d.getAttribute('data-f'), 10);
                    var inRange = f >= rng.lo && f <= rng.hi;
                    var pc = pcAt(s, f);
                    var info = scaleInfo(pc);
                    d.classList.toggle('is-in', !!(inRange && info.inScale));
                    d.classList.toggle('is-root', !!(inRange && info.inScale && info.root));
                    d.classList.toggle('is-out', !inRange);
                    var posLabel = (s + 1) + ' 弦 ' + (f === 0 ? '空弦' : f + ' 品');
                    if (!inRange) {
                        d.setAttribute('tabindex', '-1');
                        d.setAttribute('aria-disabled', 'true');
                        d.setAttribute('aria-label', posLabel + '，不在当前音域');
                    } else {
                        d.setAttribute('tabindex', '0');
                        d.setAttribute('aria-disabled', 'false');
                        d.setAttribute('aria-label', posLabel + '，' + noteNamePc(pc) +
                            (info.inScale ? '，' + info.deg + ' 级' : '，不在当前音阶'));
                    }
                    var lab = labEls[i];
                    if (!inRange || !info.inScale) {
                        lab.textContent = '';
                    } else {
                        lab.textContent = useNote ? noteNamePc(pc) : info.deg;
                    }
                });
            }

            function render() {
                renderReadout();
                paint();
            }

            var seqDir = null;
            var seqTimers = [];
            var seqNowTimer = null;

            function clearNowDots() {
                dotEls.forEach(function (d) { d.classList.remove('is-now'); });
            }

            function stopSeq(silent) {
                wakeOff('scale');
                seqTimers.forEach(function (t) { clearTimeout(t); });
                seqTimers = [];
                if (seqNowTimer) { clearTimeout(seqNowTimer); seqNowTimer = null; }
                seqDir = null;
                ascBtn.classList.remove('is-playing');
                descBtn.classList.remove('is-playing');
                clearNowDots();
                if (!silent) nowEl.textContent = '已停止';
            }

            function stop() {
                stopSeq(true);
            }

            function playSeq(dir) {
                var prev = seqDir;
                stopSeq(true);
                if (prev === dir) {
                    nowEl.textContent = '已停止';
                    return;
                }
                seqDir = dir;
                wakeOn('scale');
                practiceTouch('scale');
                (dir === 'asc' ? ascBtn : descBtn).classList.add('is-playing');
                var mode = getMode();
                var rootMidi = 48 + rootPc;
                var midis = [];
                var degs = [];
                mode.ivs.forEach(function (iv, i) {
                    midis.push(rootMidi + iv);
                    degs.push(mode.degs[i]);
                });
                midis.push(rootMidi + 12);
                degs.push('1');
                if (dir === 'desc') {
                    midis.reverse();
                    degs.reverse();
                }
                var idx = 0;
                function step() {
                    if (!seqDir) return;
                    var c = audioCtx();
                    var midi = midis[idx];
                    var pc = midi % 12;
                    pluck(c, midi, c.currentTime + 0.02, 0.13);
                    clearNowDots();
                    dotEls.forEach(function (d) {
                        if (pcAt(parseInt(d.getAttribute('data-s'), 10), parseInt(d.getAttribute('data-f'), 10)) === pc) {
                            d.classList.add('is-now');
                        }
                    });
                    var info = scaleInfo(pc);
                    nowEl.textContent = '播放：' + noteNamePc(pc) + ' · ' + (info.deg || '') + ' 级';
                    idx++;
                    if (idx < midis.length) {
                        seqTimers.push(setTimeout(step, 340));
                    } else {
                        seqTimers.push(setTimeout(function () {
                            if (seqNowTimer) { clearTimeout(seqNowTimer); seqNowTimer = null; }
                            seqNowTimer = setTimeout(function () {
                                if (!seqDir) return;
                                stopSeq(true);
                                nowEl.textContent = '播放结束';
                            }, 420);
                        }, 340));
                    }
                }
                step();
            }

            function scaleDotTap(s, f) {
                var rng = activeRange();
                if (f < rng.lo || f > rng.hi) return;
                var pc = pcAt(s, f);
                var midi = OPEN_MIDI[s] + f;
                var c = audioCtx();
                pluck(c, midi, c.currentTime + 0.02, 0.16);
                var info = scaleInfo(pc);
                var where = (s + 1) + ' 弦 · ' + (f === 0 ? '空弦' : f + ' 品');
                nowEl.textContent = where + ' · ' + noteNamePc(pc) + (info.inScale ? ' · ' + info.deg + ' 级' : ' · 不在 ' + noteNamePc(rootPc) + ' ' + getMode().label + '里');
            }

            svg.addEventListener('click', function (e) {
                var t = e.target;
                if (!t || !t.classList || !t.classList.contains('sc-dot')) return;
                scaleDotTap(parseInt(t.getAttribute('data-s'), 10), parseInt(t.getAttribute('data-f'), 10));
            });
            svg.addEventListener('keydown', function (e) {
                if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
                var t = e.target;
                if (!t || !t.classList || !t.classList.contains('sc-dot')) return;
                e.preventDefault();
                scaleDotTap(parseInt(t.getAttribute('data-s'), 10), parseInt(t.getAttribute('data-f'), 10));
            });

            // 填充调式选项
            MODES.forEach(function (m) {
                var op = document.createElement('option');
                op.value = m.id;
                op.textContent = m.label;
                modeSel.appendChild(op);
            });
            rootSel.value = String(rootPc);
            modeSel.value = modeId;
            rangeSel.value = rangeVal;
            labelSel.value = labelVal;

            rootSel.addEventListener('change', function () {
                rootSel.blur();
                stopSeq(true);
                rootPc = parseInt(rootSel.value, 10) || 0;
                render();
                saveScale();
                nowEl.textContent = '点任意位置试听；上行 / 下行按一个八度播放';
            });
            modeSel.addEventListener('change', function () {
                modeSel.blur();
                stopSeq(true);
                modeId = modeSel.value;
                render();
                saveScale();
                nowEl.textContent = '点任意位置试听；上行 / 下行按一个八度播放';
            });
            rangeSel.addEventListener('change', function () {
                stopSeq(true);
                render();
                saveScale();
            });
            labelSel.addEventListener('change', function () {
                paint();
                saveScale();
            });
            ascBtn.addEventListener('click', function () { playSeq('asc'); ascBtn.blur(); });
            descBtn.addEventListener('click', function () { playSeq('desc'); descBtn.blur(); });

            function saveScale() {
                WState.set('scale', { root: rootPc, mode: modeId, range: rangeSel.value, label: labelSel.value });
            }

            buildBoard();
            render();

            return { stop: stop };
        })();
            return scaleApi;
        }

        // ===================================================================
        // 音阶跟练
        // ===================================================================
        var scaleTrainApi = null;
        function ensureScaleTrain() {
            if (scaleTrainApi) return scaleTrainApi;
            scaleTrainApi = (function initScaleTrain() {
            var rootSel = document.getElementById('sgRoot');
            var modeSel = document.getElementById('sgMode');
            var rangeSel = document.getElementById('sgRange');
            var octSel = document.getElementById('sgOct');
            var dirSel = document.getElementById('sgDir');
            var bpmIn = document.getElementById('sgBpm');
            var playBtn = document.getElementById('sgPlay');
            var loopChk = document.getElementById('sgLoop');
            var soundChk = document.getElementById('sgSound');
            var readoutEl = document.getElementById('sgReadout');
            var nowEl = document.getElementById('sgNow');
            var svg = document.getElementById('sgSvg');

            var OPEN_MIDI = [64, 59, 55, 50, 45, 40];
            var FLAT_ROOTS = { 1: true, 3: true, 5: true, 6: true, 8: true, 10: true };
            var NFRET = 12;
            var SX = 13;
            var X0 = 32 + SX;
            var DX = 24;
            var Y0 = 22;
            var DY = 28;
            var OPEN_X = 12 + SX;
            var dotEls = [];
            var labEls = [];

            function cxOf(f) { return f === 0 ? OPEN_X : X0 + (f - 0.5) * DX; }
            function cyOf(s) { return Y0 + s * DY; }
            function pcAt(s, f) { return (OPEN_MIDI[s] + f) % 12; }

            function buildBoard() {
                var rightEdge = X0 + NFRET * DX;
                var bottom = Y0 + 5 * DY;
                var parts = [];
                var i, s, f;
                for (i = 0; i <= NFRET; i++) {
                    var x = X0 + i * DX;
                    parts.push('<line class="' + (i === 0 ? 'fb-nut' : 'fb-line') +
                        '" x1="' + x + '" y1="' + Y0 + '" x2="' + x + '" y2="' + bottom + '" />');
                }
                for (s = 0; s < 6; s++) {
                    parts.push('<line class="fb-line" x1="' + OPEN_X + '" y1="' + cyOf(s) +
                        '" x2="' + rightEdge + '" y2="' + cyOf(s) + '" />');
                    parts.push('<text class="fb-str" x="' + (SX / 2 + 1) + '" y="' + cyOf(s) + '">' + (s + 1) + '</text>');
                }
                for (f = 1; f <= NFRET; f++) {
                    parts.push('<text class="fb-num" x="' + (X0 + (f - 0.5) * DX) +
                        '" y="' + (bottom + 14) + '">' + f + '</text>');
                }
                dotEls = [];
                labEls = [];
                for (s = 0; s < 6; s++) {
                    for (f = 0; f <= NFRET; f++) {
                        var key = s + '-' + f;
                        parts.push('<circle class="sc-dot" data-s="' + s + '" data-f="' + f +
                            '" data-midi="' + (OPEN_MIDI[s] + f) + '" data-k="' + key +
                            '" cx="' + cxOf(f) + '" cy="' + cyOf(s) + '" r="9.2" />');
                        parts.push('<text class="sc-lab" data-lab="' + key + '" x="' + cxOf(f) +
                            '" y="' + cyOf(s) + '"></text>');
                    }
                }
                svg.innerHTML = parts.join('');
                svg.setAttribute('viewBox', '0 0 ' + (rightEdge + 22) + ' ' + (bottom + 24));
                dotEls = Array.prototype.slice.call(svg.querySelectorAll('.sc-dot'));
                labEls = Array.prototype.slice.call(svg.querySelectorAll('.sc-lab'));
            }

            var saved = WState.get('scaleTrain') || {};
            var rootPc = parseInt(saved.root, 10);
            if (isNaN(rootPc) || rootPc < 0 || rootPc > 11) rootPc = 0;
            var modeId = saved.mode || 'major';
            if (!SCALE_MODES.some(function (m) { return m.id === modeId; })) modeId = 'major';
            var rangeVal = saved.range || '0-5';
            if (!Array.prototype.some.call(rangeSel.options, function (o) { return o.value === rangeVal; })) rangeVal = '0-5';
            var octVal = parseInt(saved.oct, 10) === 2 ? 2 : 1;
            var dirVal = saved.dir === 'up' || saved.dir === 'down' || saved.dir === 'updown' ? saved.dir : 'updown';
            var loopVal = saved.loop !== false;
            var soundVal = saved.sound !== false;

            var seq = [];
            var playing = false;
            var timer = null;
            var rafId = 0;
            var audioAt = 0;
            var nextStep = 0;
            var pending = [];

            function getMode() {
                for (var i = 0; i < SCALE_MODES.length; i++) if (SCALE_MODES[i].id === modeId) return SCALE_MODES[i];
                return SCALE_MODES[0];
            }
            function noteNamePc(pc) {
                return FLAT_ROOTS[rootPc] ? CHORD.FLAT_NAMES[pc] : CHORD.ROOT_NAMES[pc];
            }
            function scaleInfo(pc) {
                var mode = getMode();
                var iv = (pc - rootPc + 12) % 12;
                for (var i = 0; i < mode.ivs.length; i++) {
                    if (mode.ivs[i] === iv) return { inScale: true, root: iv === 0, deg: mode.degs[i], index: i };
                }
                return { inScale: false, root: false, deg: '', index: -1 };
            }
            function activeRange() {
                var parts = String(rangeSel.value || '0-5').split('-');
                return { lo: parseInt(parts[0], 10) || 0, hi: parseInt(parts[1], 10) || 12 };
            }
            function bpm() {
                var v = parseInt(bpmIn.value, 10);
                if (isNaN(v)) v = 70;
                return Math.max(30, Math.min(200, v));
            }
            function saveScaleTrain() {
                WState.set('scaleTrain', {
                    root: rootPc,
                    mode: modeId,
                    range: rangeSel.value,
                    oct: octVal,
                    dir: dirVal,
                    bpm: bpm(),
                    loop: loopChk.checked,
                    sound: soundChk.checked
                });
            }

            function renderReadout() {
                var mode = getMode();
                var names = mode.ivs.map(function (iv) { return noteNamePc((rootPc + iv) % 12); });
                readoutEl.innerHTML = '<b>' + noteNamePc(rootPc) + ' ' + mode.label + '</b>' +
                    '<span>级数：' + mode.degs.join(' ') + '</span>' +
                    '<span>音名：' + names.join(' ') + '</span>';
            }

            function paintBoard() {
                var rng = activeRange();
                dotEls.forEach(function (d, i) {
                    var s = parseInt(d.getAttribute('data-s'), 10);
                    var f = parseInt(d.getAttribute('data-f'), 10);
                    var inRange = f >= rng.lo && f <= rng.hi;
                    var info = scaleInfo(pcAt(s, f));
                    d.classList.toggle('is-in', !!(inRange && info.inScale));
                    d.classList.toggle('is-root', !!(inRange && info.inScale && info.root));
                    d.classList.toggle('is-out', !inRange);
                    labEls[i].textContent = (inRange && info.inScale) ? info.deg : '';
                });
            }

            function clearNow() {
                dotEls.forEach(function (d) { d.classList.remove('is-now'); });
            }

            function buildSeq() {
                var rng = activeRange();
                var mode = getMode();
                var posByMidi = {};
                var lowestRoot = null;
                for (var s = 0; s < 6; s++) {
                    for (var f = rng.lo; f <= rng.hi; f++) {
                        var midi = OPEN_MIDI[s] + f;
                        if (!posByMidi[midi]) posByMidi[midi] = [];
                        posByMidi[midi].push({ s: s, f: f });
                        if (midi % 12 === rootPc && (lowestRoot === null || midi < lowestRoot)) {
                            lowestRoot = midi;
                        }
                    }
                }
                if (lowestRoot === null) return [];
                var maxMidi = lowestRoot + 12 * octVal;
                var out = [];
                for (var m = lowestRoot; m <= maxMidi; m++) {
                    var iv = (m - rootPc + 12) % 12;
                    var degIdx = mode.ivs.indexOf(iv);
                    if (degIdx < 0) continue;
                    if (!posByMidi[m]) break;
                    out.push({
                        midi: m,
                        pc: m % 12,
                        deg: mode.degs[degIdx],
                        pos: posByMidi[m]
                    });
                }
                return out;
            }

            function applyDir(base) {
                if (!base.length) return [];
                if (dirVal === 'down') return base.slice().reverse();
                if (dirVal === 'updown') {
                    var out = base.slice();
                    for (var i = base.length - 2; i >= 0; i--) out.push(base[i]);
                    return out;
                }
                return base.slice();
            }

            function refreshSeq() {
                seq = applyDir(buildSeq());
                if (playing) return;
                clearNow();
                if (!seq.length) {
                    nowEl.textContent = '当前把位里排不出这个音阶，换个把位试试';
                    return;
                }
                var dirName = dirVal === 'up' ? '上行' : dirVal === 'down' ? '下行' : '上下行';
                nowEl.textContent = '共 ' + seq.length + ' 个音（' + dirName + '）· 点「开始」跟着高亮弹';
            }

            function clickAt(c, t, accent) {
                var o = c.createOscillator();
                var g = c.createGain();
                o.type = 'square';
                o.frequency.setValueAtTime(accent ? 1500 : 1000, t);
                g.gain.setValueAtTime(0, t);
                g.gain.linearRampToValueAtTime(accent ? 0.065 : 0.042, t + 0.002);
                g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
                o.connect(g);
                g.connect(masterOut(c));
                o.start(t);
                o.stop(t + 0.06);
            }

            function schedule(t, n, c) {
                var item = seq[n % seq.length];
                if (soundChk.checked) pluck(c, item.midi, t, 0.13);
                else clickAt(c, t, n % 4 === 0);
                pending.push({ t: t, n: n, item: item });
            }

            function markNow(item, n) {
                clearNow();
                var posSet = {};
                item.pos.forEach(function (p) { posSet[p.s + '-' + p.f] = true; });
                dotEls.forEach(function (d) {
                    var k = d.getAttribute('data-s') + '-' + d.getAttribute('data-f');
                    if (posSet[k]) d.classList.add('is-now');
                });
                var disp = (n % seq.length) + 1;
                var oct = Math.floor(item.midi / 12) - 1;
                var pos = item.pos.map(function (p) {
                    return (p.s + 1) + ' 弦 ' + (p.f === 0 ? '空弦' : p.f + ' 品');
                }).join(' / ');
                nowEl.textContent = '第 ' + disp + '/' + seq.length + ' 音 · ' +
                    noteNamePc(item.pc) + oct + ' · ' + item.deg + ' 级 · ' + pos;
            }

            function scheduler() {
                if (!playing) return;
                var c = audioCtx();
                var horizon = c.currentTime + 0.12;
                while (audioAt < horizon) {
                    if (!loopChk.checked && nextStep >= seq.length) return;
                    schedule(audioAt, nextStep, c);
                    audioAt += 60 / bpm();
                    nextStep++;
                }
            }

            function uiLoop() {
                if (!playing) return;
                var now = audioCtx().currentTime;
                while (pending.length && pending[0].t <= now) {
                    var ev = pending.shift();
                    markNow(ev.item, ev.n);
                }
                if (!loopChk.checked && nextStep >= seq.length && !pending.length) {
                    stop(true);
                    nowEl.textContent = '完成一遍 · 共 ' + seq.length + ' 个音';
                    return;
                }
                rafId = requestAnimationFrame(uiLoop);
            }

            function start() {
                if (!seq.length) refreshSeq();
                if (!seq.length) return;
                wakeOn('scaleTrain');
                practiceTouch('scaleTrain');
                playing = true;
                playBtn.textContent = '■ 停止';
                playBtn.classList.add('is-playing');
                audioAt = audioCtx().currentTime + 0.08;
                nextStep = 0;
                pending = [];
                timer = setInterval(scheduler, 25);
                scheduler();
                rafId = requestAnimationFrame(uiLoop);
            }

            function stop(silent) {
                wakeOff('scaleTrain');
                playing = false;
                if (timer) { clearInterval(timer); timer = null; }
                if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
                pending = [];
                clearNow();
                playBtn.textContent = '▶ 开始';
                playBtn.classList.remove('is-playing');
                if (!silent && seq.length) nowEl.textContent = '已停止 · 共 ' + seq.length + ' 个音';
            }

            function rebuild(save) {
                if (playing) stop(true);
                paintBoard();
                refreshSeq();
                if (save) saveScaleTrain();
            }

            SCALE_MODES.forEach(function (m) {
                var op = document.createElement('option');
                op.value = m.id;
                op.textContent = m.label;
                modeSel.appendChild(op);
            });
            rootSel.value = String(rootPc);
            modeSel.value = modeId;
            rangeSel.value = rangeVal;
            octSel.value = String(octVal);
            dirSel.value = dirVal;
            var savedBpm = parseInt(saved.bpm, 10);
            if (!isNaN(savedBpm)) bpmIn.value = String(Math.max(30, Math.min(200, savedBpm)));
            bpmIn.value = String(bpm());
            loopChk.checked = loopVal;
            soundChk.checked = soundVal;

            rootSel.addEventListener('change', function () {
                rootSel.blur();
                rootPc = parseInt(rootSel.value, 10) || 0;
                renderReadout();
                rebuild(true);
            });
            modeSel.addEventListener('change', function () {
                modeSel.blur();
                modeId = modeSel.value;
                renderReadout();
                rebuild(true);
            });
            rangeSel.addEventListener('change', function () {
                rebuild(true);
            });
            octSel.addEventListener('change', function () {
                octVal = parseInt(octSel.value, 10) === 2 ? 2 : 1;
                rebuild(true);
            });
            dirSel.addEventListener('change', function () {
                dirVal = dirSel.value;
                rebuild(true);
            });
            bpmIn.addEventListener('input', function () {
                if (bpmIn.value === '') return;
                saveScaleTrain();
            });
            bpmIn.addEventListener('change', function () {
                bpmIn.value = String(bpm());
                saveScaleTrain();
            });
            bindTapBpm(document.getElementById('sgTap'), bpmIn, 30, 200, function () {
                saveScaleTrain();
            });
            loopChk.addEventListener('change', saveScaleTrain);
            soundChk.addEventListener('change', saveScaleTrain);
            playBtn.addEventListener('click', function () {
                if (playing) stop(false); else start();
                playBtn.blur();
            });
            svg.addEventListener('click', function (e) {
                if (playing) return;
                var t = e.target;
                if (!t || !t.classList || !t.classList.contains('sc-dot')) return;
                var s = parseInt(t.getAttribute('data-s'), 10);
                var f = parseInt(t.getAttribute('data-f'), 10);
                var rng = activeRange();
                if (f < rng.lo || f > rng.hi) return;
                var midi = OPEN_MIDI[s] + f;
                var pc = midi % 12;
                var info = scaleInfo(pc);
                pluck(audioCtx(), midi, audioCtx().currentTime + 0.02, 0.16);
                var oct = Math.floor(midi / 12) - 1;
                nowEl.textContent = (s + 1) + ' 弦 · ' + (f === 0 ? '空弦' : f + ' 品') +
                    ' · ' + noteNamePc(pc) + oct +
                    (info.inScale ? ' · ' + info.deg + ' 级' : ' · 不在当前音阶');
            });

            buildBoard();
            renderReadout();
            paintBoard();
            refreshSeq();

            return {
                stop: function () { stop(true); }
            };
        })();
            return scaleTrainApi;
        }

// ===================================================================
        // 十二、五线谱认音
        // ===================================================================
        var staffApi = null;
        function ensureStaff() {
            if (staffApi) return staffApi;
            staffApi = (function initStaff() {
            var LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
            var SEMI = [0, 2, 4, 5, 7, 9, 11];
            var CLEFS = {
                treble: {
                    label: '高音谱号',
                    glyph: '𝄞',
                    baseDia: 4 * 7 + 2, // 最下面一条线 E4
                    basicLo: 4 * 7 + 2, // E4
                    basicHi: 5 * 7 + 3, // F5
                    ledgerLo: 4 * 7 + 0, // C4
                    ledgerHi: 6 * 7 + 0 // C6
                },
                bass: {
                    label: '低音谱号',
                    glyph: '𝄢',
                    baseDia: 2 * 7 + 4, // 最下面一条线 G2
                    basicLo: 2 * 7 + 4, // G2
                    basicHi: 3 * 7 + 5, // A3
                    ledgerLo: 2 * 7 + 2, // E2
                    ledgerHi: 4 * 7 + 0 // C4
                }
            };
            var ACC_CHOICES = { 0: [0, 1], 1: [-1, 1], 2: [-1], 3: [1], 4: [-1, 1], 5: [-1, 1], 6: [-1] };
            var KEY12 = ['C', 'C♯/D♭', 'D', 'D♯/E♭', 'E', 'F', 'F♯/G♭', 'G', 'G♯/A♭', 'A', 'A♯/B♭', 'B'];
            var LINE_NAMES = ['第一线', '第一间', '第二线', '第二间', '第三线', '第三间', '第四线', '第四间', '第五线'];

            var clefSel = document.getElementById('stClef');
            var levelSel = document.getElementById('stLevel');
            var listenBtn = document.getElementById('stListen');
            var nextBtn = document.getElementById('stNext');
            var statEl = document.getElementById('stStat');
            var svg = document.getElementById('stSvg');
            var keysEl = document.getElementById('stKeys');
            var feedEl = document.getElementById('stFeed');
            var holdChk = document.getElementById('stHold');
            var clearBtn = document.getElementById('stClear');
            var recentEl = document.getElementById('stRecent');

            var q = null;
            var answered = false;
            var right = 0, total = 0, streak = 0, best = 0, recent = [];
            var nextTimer = null;

            function todayKey() {
                var d = new Date();
                return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
            }
            function loadStaffStats() {
                var raw = WState.get('staffStats') || {};
                best = Math.max(0, parseInt(raw.best, 10) || 0);
                if (raw.day === todayKey()) {
                    right = Math.max(0, parseInt(raw.right, 10) || 0);
                    total = Math.max(right, parseInt(raw.total, 10) || 0);
                    streak = Math.max(0, parseInt(raw.streak, 10) || 0);
                    if (streak > best) best = streak;
                    var rec = Array.isArray(raw.recent) ? raw.recent : (Array.isArray(raw.wrong) ? raw.wrong : []);
                    recent = rec.filter(function (x) { return typeof x === 'string'; }).slice(0, 3);
                } else if (raw.day) {
                    WState.set('staffStats', { day: todayKey(), right: 0, total: 0, streak: 0, best: best, recent: [] });
                }
            }
            function saveStaffStats() {
                WState.set('staffStats', {
                    day: todayKey(), right: right, total: total,
                    streak: streak, best: best, recent: recent
                });
            }
            function addRecent(label) {
                recent = [label].concat(recent.filter(function (x) { return x !== label; })).slice(0, 3);
            }
            function updateRecent() {
                recentEl.textContent = '最近错题：' + (recent.length ? recent.join(' · ') : '暂无');
            }

            var saved = WState.get('staff') || {};
            if (saved.clef === 'bass' || saved.clef === 'treble') clefSel.value = saved.clef;
            if (saved.level === 'basic' || saved.level === 'ledger' || saved.level === 'accLedger') levelSel.value = saved.level;
            else if (saved.level === 'acc') levelSel.value = 'accLedger';
            if (typeof saved.hold === 'boolean') holdChk.checked = saved.hold;

            function noteLabel(t) {
                return LETTERS[t.step] + (t.alter === 1 ? '♯' : t.alter === -1 ? '♭' : '');
            }

            // 等音提示：升号给降号写法，降号给升号写法
            var ENH_SHARP = { 1: 'C♯', 3: 'D♯', 6: 'F♯', 8: 'G♯', 10: 'A♯' };
            var ENH_FLAT = { 1: 'D♭', 3: 'E♭', 6: 'G♭', 8: 'A♭', 10: 'B♭' };
            function enharmonicText(t) {
                if (t.alter === 1 && ENH_FLAT[t.pc]) return '也可写作 ' + ENH_FLAT[t.pc];
                if (t.alter === -1 && ENH_SHARP[t.pc]) return '也可写作 ' + ENH_SHARP[t.pc];
                return '';
            }

            function positionText(y) {
                var step = Math.round((134 - y) / 8);
                if (step >= 0 && step <= 8) return LINE_NAMES[step];
                if (step > 8) {
                    var k = Math.round(step / 2) - 4;
                    var cn = k === 1 ? '一' : k === 2 ? '二' : k === 3 ? '三' : String(k);
                    return '上加' + cn + (step % 2 === 0 ? '线' : '间');
                }
                var k2 = Math.round(-step / 2);
                var cn2 = k2 === 1 ? '一' : k2 === 2 ? '二' : k2 === 3 ? '三' : String(k2);
                return '下加' + cn2 + (step % 2 === 0 ? '线' : '间');
            }

            function makeTarget() {
                var clefKey = clefSel.value === 'bass' ? 'bass' : 'treble';
                var clef = CLEFS[clefKey];
                var level = levelSel.value;
                var withLedger = level === 'ledger' || level === 'accLedger';
                var withAcc = level === 'accLedger';
                var lo = withLedger ? clef.ledgerLo : clef.basicLo;
                var hi = withLedger ? clef.ledgerHi : clef.basicHi;
                var pool = [];
                for (var oct = 1; oct <= 7; oct++) {
                    for (var step = 0; step < 7; step++) {
                        var dia = oct * 7 + step;
                        if (dia >= lo && dia <= hi) pool.push({ step: step, oct: oct, dia: dia });
                    }
                }
                var nat = pool[Math.floor(Math.random() * pool.length)];
                var alter = 0;
                if (withAcc && Math.random() < 0.72) {
                    var choices = ACC_CHOICES[nat.step];
                    alter = choices[Math.floor(Math.random() * choices.length)];
                    if (alter === 0) {
                        // 选到 0 时尽量换成该字母可用的变音，让“含升降号”名副其实
                        var nz = choices.filter(function (v) { return v !== 0; });
                        if (nz.length) alter = nz[Math.floor(Math.random() * nz.length)];
                    }
                }
                var pc = (SEMI[nat.step] + alter + 12) % 12;
                var midi = (nat.oct + 1) * 12 + SEMI[nat.step] + alter;
                var y = 134 - (nat.dia - clef.baseDia) * 8;
                return {
                    clefKey: clefKey, step: nat.step, oct: nat.oct, alter: alter,
                    pc: pc, midi: midi, y: y, dia: nat.dia
                };
            }

            function renderStaff(t) {
                var clef = CLEFS[t.clefKey];
                var x = 178;
                var y = t.y;
                var parts = [];
                var i;
                parts.push('<text class="st-clef-label" x="28" y="18">' + clef.label + '</text>');
                parts.push('<text class="st-clef" x="' + (t.clefKey === 'treble' ? 18 : 22) + '" y="' +
                    (t.clefKey === 'treble' ? 104 : 92) + '">' + clef.glyph + '</text>');
                var ys = [70, 86, 102, 118, 134];
                ys.forEach(function (ly) {
                    parts.push('<line class="st-line" x1="56" y1="' + ly + '" x2="292" y2="' + ly + '" />');
                });
                if (y < 70) {
                    for (var ly2 = 54; ly2 >= y; ly2 -= 16) {
                        parts.push('<line class="st-ledger" x1="' + (x - 16) + '" y1="' + ly2 + '" x2="' + (x + 16) + '" y2="' + ly2 + '" />');
                    }
                } else if (y > 134) {
                    for (var ly3 = 150; ly3 <= y; ly3 += 16) {
                        parts.push('<line class="st-ledger" x1="' + (x - 16) + '" y1="' + ly3 + '" x2="' + (x + 16) + '" y2="' + ly3 + '" />');
                    }
                }
                if (t.alter !== 0) {
                    parts.push('<text class="st-acc" x="' + (x - 26) + '" y="' + (y + 6) + '">' +
                        (t.alter === 1 ? '♯' : '♭') + '</text>');
                }
                parts.push('<ellipse class="st-note" cx="' + x + '" cy="' + y +
                    '" rx="7.2" ry="5.2" transform="rotate(-20 ' + x + ' ' + y + ')" />');
                if (y >= 102) {
                    parts.push('<line class="st-stem" x1="' + (x + 6.8) + '" y1="' + (y - 1) +
                        '" x2="' + (x + 6.8) + '" y2="' + (y - 34) + '" />');
                } else {
                    parts.push('<line class="st-stem" x1="' + (x - 6.8) + '" y1="' + (y + 1) +
                        '" x2="' + (x - 6.8) + '" y2="' + (y + 34) + '" />');
                }
                svg.innerHTML = parts.join('');
            }

            function renderKeys() {
                var level = levelSel.value;
                var acc = level === 'accLedger';
                keysEl.className = 'st-keys' + (acc ? ' is-12' : '');
                keysEl.innerHTML = '';
                if (acc) {
                    for (var pc = 0; pc < 12; pc++) {
                        (function (p) {
                            var b = document.createElement('button');
                            b.type = 'button';
                            b.className = 'fb-key st-key';
                            b.textContent = KEY12[p];
                            b.addEventListener('click', function () { answer(p, b); });
                            keysEl.appendChild(b);
                        })(pc);
                    }
                } else {
                    LETTERS.forEach(function (nm, i) {
                        var b = document.createElement('button');
                        b.type = 'button';
                        b.className = 'fb-key st-key';
                        b.textContent = nm;
                        b.addEventListener('click', function () { answer(SEMI[i], b); });
                        keysEl.appendChild(b);
                    });
                }
            }

            function updateStat() {
                statEl.textContent = '今日 ' + right + '/' + total + ' · 连对 ' + streak + ' · 最佳 ' + best;
                updateRecent();
            }

            function scheduleNext() {
                if (nextTimer) { clearTimeout(nextTimer); nextTimer = null; }
                nextTimer = setTimeout(function () {
                    nextTimer = null;
                    if (document.getElementById('staffCard').hidden) return;
                    nextQuestion();
                }, 950);
            }

            function playMidi(midi) {
                var c = audioCtx();
                blip(c, [midi], c.currentTime + 0.03, 0.8, 0, 0.17);
            }

            function nextQuestion() {
                if (nextTimer) { clearTimeout(nextTimer); nextTimer = null; }
                q = makeTarget();
                q.tried = false;
                answered = false;
                renderStaff(q);
                renderKeys();
                feedEl.className = 'st-feed';
                feedEl.textContent = '看上面的音符，选出它的音名';
            }

            function answer(pc, btn) {
                if (!q || answered) return;
                if (pc === q.pc) {
                    answered = true;
                    var label = noteLabel(q);
                    if (!q.tried) {
                        total++;
                        right++;
                        streak++;
                        if (streak > best) best = streak;
                        recent = recent.filter(function (x) { return x !== label; });
                        practiceTouch('staff');
                        practiceAnswer('staff', true);
                    } else {
                        right++;
                        addRecent(label);
                    }
                    saveStaffStats();
                    q.tried = true;
                    btn.classList.remove('is-wrong');
                    btn.classList.add('is-right');
                    playMidi(q.midi);
                    feedEl.className = 'st-feed is-right';
                    var msg = '对了：' + label + '（' + positionText(q.y) + '）';
                    var enh = enharmonicText(q);
                    if (enh) msg += ' · ' + enh;
                    if (holdChk.checked) msg += ' · 点「换一题」继续';
                    feedEl.textContent = msg;
                    updateStat();
                    if (!holdChk.checked) scheduleNext();
                } else {
                    if (!q.tried) {
                        q.tried = true;
                        total++;
                        streak = 0;
                        saveStaffStats();
                        updateStat();
                        practiceTouch('staff');
                        practiceAnswer('staff', false);
                    }
                    btn.classList.add('is-wrong');
                    feedEl.className = 'st-feed is-wrong';
                    feedEl.textContent = '不对，再看看它在线上还是间里' + (q.alter !== 0 ? '，注意前面的升降号' : '');
                }
            }

            function stop() {
                if (nextTimer) { clearTimeout(nextTimer); nextTimer = null; }
            }

            function clearStats() {
                stop();
                right = 0; total = 0; streak = 0; best = 0; recent = [];
                saveStaffStats();
                updateStat();
            }

            clefSel.addEventListener('change', function () {
                clefSel.blur();
                stop();
                save();
                nextQuestion();
            });
            levelSel.addEventListener('change', function () {
                levelSel.blur();
                stop();
                save();
                nextQuestion();
            });
            holdChk.addEventListener('change', function () {
                save();
                if (holdChk.checked) {
                    if (nextTimer) { clearTimeout(nextTimer); nextTimer = null; }
                    if (q && answered) feedEl.textContent = feedEl.textContent.replace(' · 点「换一题」继续', '') + ' · 点「换一题」继续';
                } else if (answered && !nextTimer) {
                    scheduleNext();
                }
            });
            listenBtn.addEventListener('click', function () {
                if (q) playMidi(q.midi);
                listenBtn.blur();
            });
            nextBtn.addEventListener('click', function () {
                nextQuestion();
                nextBtn.blur();
            });
            clearBtn.addEventListener('click', function () {
                clearStats();
                feedEl.className = 'st-feed';
                feedEl.textContent = '记录已清空，继续认音吧';
                clearBtn.blur();
            });

            function save() {
                WState.set('staff', { clef: clefSel.value, level: levelSel.value, hold: holdChk.checked });
            }

            loadStaffStats();
            updateStat();
            nextQuestion();

            return { stop: stop };
        })();
            return staffApi;
        }

        // ===================================================================
        // 十三、六线谱（原 Tab 页，进入时再按需加载 alphaTab）
        // ===================================================================
        var tabApi = null;
        function ensureTab() {
            if (tabApi) return tabApi;
            tabApi = (function initTab() {
            var fileInput = document.getElementById('atFile');
            var playBtn = document.getElementById('atPlay');
            var stopBtn = document.getElementById('atStop');
            var speedSel = document.getElementById('atSpeed');
            var trackSel = document.getElementById('atTrack');
            var loopChk = document.getElementById('atLoop');
            var precisionChk = document.getElementById('atPrecision');
            var presBar = document.getElementById('atPrecisionBar');
            var barASel = document.getElementById('atBarA');
            var barBSel = document.getElementById('atBarB');
            var countInChk = document.getElementById('atCountIn');
            var clickChk = document.getElementById('atClick');
            var presHint = document.getElementById('atPresHint');
            var stage = document.getElementById('atStage');
            var emptyBox = document.getElementById('atEmpty');
            var host = document.getElementById('atHost');
            var statusEl = document.getElementById('atStatus');
            if (!fileInput || !host || !stage || !statusEl) {
                return { enter: function () {}, stop: function () {} };
            }

            var api = null;
            var score = null;
            var playing = false;
            var paused = false;
            var pendingLoad = null;
            var engineLoading = false;
            var engineWaiters = [];
            var libStarted = false;
            var entered = false;
            var bootTip = document.getElementById('atBoot');
            var bootTipTimer = 0;
            var barStarts = [];
            var barCount = 0;
            var countingIn = false;
            var countInTimer = 0;
            var countGain = null;
            var LOCAL_FILE = location.protocol === 'file:';
            var LOCAL_FILE_TIP = '当前是直接打开本地文件（file://），浏览器不允许这种方式加载六线谱音源，所以无法试听和读取谱库。请双击 tools 里的「本地预览.bat」用本地服务打开，或使用线上 bxd.info。';

            function cancelCountIn() {
                if (countInTimer) { clearTimeout(countInTimer); countInTimer = 0; }
                if (countGain) {
                    try { countGain.disconnect(); } catch (e) {}
                    countGain = null;
                }
                countingIn = false;
                syncPresHint();
            }

            function calcBarStarts(s) {
                var bars = (s && s.masterBars) ? s.masterBars : [];
                var out = [0];
                var TICKS_QUARTER = 960;
                for (var i = 0; i < bars.length; i++) {
                    var b = bars[i];
                    var dur = 0;
                    try {
                        if (b && typeof b.calculateDuration === 'function') dur = b.calculateDuration();
                    } catch (e) {}
                    if (!dur) {
                        var num = (b && b.timeSignatureNumerator) || 4;
                        var den = (b && b.timeSignatureDenominator) || 4;
                        dur = TICKS_QUARTER * 4 * num / den;
                    }
                    out.push(out[i] + dur);
                }
                return { starts: out, count: bars.length };
            }

            function fillBars(s) {
                var info = calcBarStarts(s);
                barStarts = info.starts;
                barCount = info.count;
                if (!barASel || !barBSel) return;
                barASel.innerHTML = '';
                barBSel.innerHTML = '';
                for (var i = 0; i < barCount; i++) {
                    var oa = document.createElement('option');
                    oa.value = i;
                    oa.textContent = '第 ' + (i + 1) + ' 小节';
                    barASel.appendChild(oa);
                    var ob = document.createElement('option');
                    ob.value = i;
                    ob.textContent = '第 ' + (i + 1) + ' 小节';
                    barBSel.appendChild(ob);
                }
                if (barCount) {
                    barASel.value = '0';
                    barBSel.value = String(Math.min(barCount - 1, 3));
                }
            }

            function syncedRange() {
                if (!barStarts.length || !barASel || !barBSel) return null;
                var a = parseInt(barASel.value, 10) || 0;
                var b = parseInt(barBSel.value, 10) || a;
                if (a < 0) a = 0;
                if (a >= barCount) a = barCount - 1;
                if (b < a) b = a;
                if (b >= barCount) b = barCount - 1;
                return { a: a, b: b, startTick: barStarts[a], endTick: barStarts[b + 1] };
            }

            function syncPresHint() {
                if (!presHint) return;
                if (countingIn) return;
                if (precisionChk && precisionChk.checked) {
                    var r = syncedRange();
                    if (r) {
                        presHint.textContent = '循环 ' + (r.a + 1) + '–' + (r.b + 1) + ' 小节';
                        return;
                    }
                }
                presHint.textContent = '';
            }

            function applyTabLoop() {
                if (!api) return;
                var prec = !!(precisionChk && precisionChk.checked) && barCount > 0;
                if (prec) {
                    var r = syncedRange();
                    if (r) {
                        try {
                            api.playbackRange = { startTick: r.startTick, endTick: r.endTick };
                            api.isLooping = true;
                        } catch (e) {}
                    }
                } else {
                    try {
                        api.playbackRange = null;
                        api.isLooping = !!(loopChk && loopChk.checked);
                    } catch (e) {}
                }
                syncTabVolumes();
                syncPresHint();
            }

            function syncTabVolumes() {
                if (!api) return;
                var prec = !!(precisionChk && precisionChk.checked);
                try {
                    api.metronomeVolume = (prec && clickChk && clickChk.checked) ? 0.55 : 0;
                    api.countInVolume = 0;   // 起拍倒数用页面自己的点击声，声音更可控
                } catch (e) {}
            }

            function syncPrecisionUI() {
                if (!precisionChk) return;
                var on = !precisionChk.disabled;
                var prec = on && precisionChk.checked;
                if (presBar) presBar.hidden = !prec;
                if (barASel) barASel.disabled = !prec || !barCount;
                if (barBSel) barBSel.disabled = !prec || !barCount;
                if (countInChk) countInChk.disabled = !prec;
                if (clickChk) clickChk.disabled = !prec;
                if (loopChk) loopChk.disabled = prec;
                applyTabLoop();
            }

            function playCountInThenPlay() {
                var c = audioCtx();
                var range = syncedRange();
                var barIdx = range ? range.a : 0;
                var mb = (score && score.masterBars && score.masterBars[barIdx]) || null;
                var beats = (mb && mb.timeSignatureNumerator) || 4;
                var den = (mb && mb.timeSignatureDenominator) || 4;
                var baseBpm = (score && score.tempo) ? score.tempo : 120;
                var speed = +speedSel.value || 1;
                var beatSec = (60 / (baseBpm * speed)) * (4 / den);
                if (!isFinite(beatSec) || beatSec <= 0) beatSec = 0.5;
                beats = Math.max(1, Math.min(12, beats));
                if (countGain) { try { countGain.disconnect(); } catch (e) {} }
                countGain = c.createGain();
                countGain.gain.value = 1;
                countGain.connect(masterOut(c));
                var t0 = c.currentTime + 0.08;
                for (var i = 0; i < beats; i++) {
                    var t = t0 + i * beatSec;
                    var o = c.createOscillator();
                    var g = c.createGain();
                    o.type = 'square';
                    o.frequency.value = i === 0 ? 1320 : 880;
                    g.gain.setValueAtTime(0.0001, t);
                    g.gain.exponentialRampToValueAtTime(i === 0 ? 0.5 : 0.3, t + 0.003);
                    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
                    o.connect(g);
                    g.connect(countGain);
                    o.start(t);
                    o.stop(t + 0.07);
                }
                countingIn = true;
                var left = beats;
                if (presHint) presHint.textContent = '预备 ' + left + ' 拍…';
                var tickIn = function () {
                    if (!countingIn) return;
                    left--;
                    if (left > 0) {
                        if (presHint) presHint.textContent = '预备 ' + left + ' 拍…';
                        countInTimer = setTimeout(tickIn, beatSec * 1000);
                    } else {
                        countInTimer = 0;
                        countingIn = false;
                        if (countGain) { try { countGain.disconnect(); } catch (e) {} countGain = null; }
                        syncPresHint();
                        if (api) api.play();
                    }
                };
                countInTimer = setTimeout(tickIn, beatSec * 1000);
            }

            // 引擎没到位之前，先别让人对着白屏干等
            function hideBootTip() {
                if (bootTipTimer) {
                    clearTimeout(bootTipTimer);
                    bootTipTimer = 0;
                }
                if (bootTip && bootTip.parentNode) bootTip.parentNode.removeChild(bootTip);
                bootTip = null;
            }

            function loadEngine(cb) {
                if (typeof alphaTab !== 'undefined') {
                    hideBootTip();
                    if (cb) cb();
                    return;
                }
                if (cb) engineWaiters.push(cb);
                if (engineLoading) return;
                engineLoading = true;

                if (bootTip) bootTip.textContent = '正在加载谱面引擎…';
                bootTipTimer = setTimeout(function () {
                    if (bootTip && bootTip.parentNode) {
                        bootTip.textContent = '引擎还没下载完。这块约 1.2 MB，网慢的时候第一次要等一会儿；进过一次之后就快了。';
                    }
                }, 18000);

                var s = document.createElement('script');
                s.src = 'vendor/alphatab/alphaTab.min.js';
                s.async = true;
                s.onload = function () {
                    engineLoading = false;
                    if (typeof alphaTab === 'undefined') {
                        engineWaiters = [];
                        if (bootTipTimer) {
                            clearTimeout(bootTipTimer);
                            bootTipTimer = 0;
                        }
                        if (bootTip) bootTip.textContent = '谱面引擎加载异常，重新进入这个工具再试。';
                        status('谱面引擎加载异常，重新进入这个工具再试。', true);
                        return;
                    }
                    hideBootTip();
                    var ws = engineWaiters;
                    engineWaiters = [];
                    for (var i = 0; i < ws.length; i++) {
                        try { ws[i](); } catch (e) {}
                    }
                    if (pendingLoad) {
                        var p = pendingLoad;
                        pendingLoad = null;
                        loadArray(p.buf, p.name);
                    }
                };
                s.onerror = function () {
                    engineLoading = false;
                    engineWaiters = [];
                    if (bootTipTimer) {
                        clearTimeout(bootTipTimer);
                        bootTipTimer = 0;
                    }
                    if (bootTip) bootTip.textContent = '谱面引擎没加载出来，检查网络后重新进入这个工具。';
                    status('谱面引擎没加载出来，检查网络后再试。', true);
                };
                document.head.appendChild(s);
            }

            // 手机上五线谱太挤，只给六线谱；宽屏两行都给
            function narrow() { return window.innerWidth < 760; }

            function settings() {
                var n = narrow();
                return {
                    core: {
                        useWorkers: false,
                        fontDirectory: 'vendor/alphatab/font/'
                    },
                    display: {
                        layoutMode: alphaTab.LayoutMode.Page,
                        // 两行都画。纯六线谱时 alphaTab 会把拍号压在 T A B 字母上，看不清。
                        staveProfile: alphaTab.StaveProfile.ScoreTab,
                        scale: n ? 0.66 : 1.0,
                        // 手机上每行只放一小节，字才不至于糊成一片
                        barsPerRow: n ? 1 : 0
                    },
                    player: {
                        enablePlayer: true,
                        soundFont: 'vendor/alphatab/soundfont/sonivox.sf3',
                        scrollMode: alphaTab.ScrollMode.Continuous,
                        metronomeVolume: (precisionChk && precisionChk.checked && clickChk && clickChk.checked) ? 0.55 : 0,
                        countInVolume: 0
                    }
                };
            }

            function status(txt, isErr) {
                statusEl.innerHTML = '';
                var s = document.createElement('span');
                if (isErr) s.className = 'err';
                s.textContent = txt || '';
                statusEl.appendChild(s);
            }

            function setEnabled(on) {
                playBtn.disabled = !on;
                stopBtn.disabled = !on;
                speedSel.disabled = !on;
                trackSel.disabled = !on || trackSel.options.length < 2;
                if (precisionChk) precisionChk.disabled = !on;
                syncPrecisionUI();
            }

            function forceTwoStaves(s) {
                var changed = false;
                (s.tracks || []).forEach(function (t) {
                    if (t.isPercussion) return;
                    (t.staves || []).forEach(function (st) {
                        if (st.isPercussion) return;
                        if (st.showStandardNotation === false) { st.showStandardNotation = true; changed = true; }
                        if (st.showTablature === false) { st.showTablature = true; changed = true; }
                    });
                });
                return changed;
            }

            function boot() {
                if (api) return true;
                if (typeof alphaTab === 'undefined') return false;
                api = new alphaTab.AlphaTabApi(host, settings());
                api.isLooping = loopChk.checked;
                api.playbackSpeed = +speedSel.value || 1;
                api.masterVolume = masterLevel();
                api.metronomeVolume = 0;
                api.countInVolume = 0;

                api.scoreLoaded.on(function (s) {
                    score = s;
                    // 有些 GP 文件把轨道存成"只显示六线谱"，拍号会跟 T A B 标记挤在一块。
                    // 统一拉成五线谱 + 六线谱两行；鼓轨不动。
                    if (forceTwoStaves(s)) {
                        setTimeout(function () { if (api) api.render(); }, 30);
                    }
                    emptyBox.hidden = true;
                    fillTracks(s);
                    fillBars(s);
                    setEnabled(true);
                    if (precisionChk && precisionChk.checked) {
                        applyTabLoop();
                    } else {
                        try { api.playbackRange = null; } catch (e2) {}
                        syncPresHint();
                    }
                    var n = s.tracks ? s.tracks.length : 0;
                    status('已载入：' + (s.title || '未命名') + ' · ' + n + ' 轨 · ' + (s.masterBars ? s.masterBars.length : '?') + ' 小节');
                });

                api.playerStateChanged.on(function (e) {
                    countingIn = false;
                    playing = e.state === alphaTab.synth.PlayerState.Playing;
                    paused = e.state === alphaTab.synth.PlayerState.Paused;
                    playBtn.textContent = playing ? '暂停' : '播放';
                    playBtn.classList.toggle('is-main', !playing);
                    if (playing) {
                        wakeOn('tab');
                        practiceTouch('tab');
                    } else {
                        wakeOff('tab');
                    }
                    if (!playing) syncPresHint();
                });

                api.error.on(function (e) {
                    var m = (e && e.message) ? e.message : String(e);
                    if (/No compatible importer/i.test(m)) {
                        m = '这不是 Guitar Pro / MusicXML / Capella 谱，或者文件已经坏了。';
                    } else if (/Unexpected end of/i.test(m) || /corrupt/i.test(m)) {
                        m = '文件像是没下完整，重新下一份再试。';
                    }
                    status('打不开：' + m, true);
                });

                api.renderFinished.on(function () {
                    host.style.minHeight = '';
                });

                api.playerReady.on(function () { /* 音色库就绪，播放时会自动加载 */ });

                hideBootTip();
                return true;
            }

            function fillTracks(s) {
                trackSel.innerHTML = '';
                if (!s.tracks) return;
                s.tracks.forEach(function (t, i) {
                    var o = document.createElement('option');
                    o.value = i;
                    o.textContent = t.name || ('音轨 ' + (i + 1));
                    trackSel.appendChild(o);
                });
                trackSel.disabled = s.tracks.length < 2;
            }

            function loadArray(buf, name) {
                if (!api) {
                    if (typeof alphaTab === 'undefined') {
                        pendingLoad = { buf: buf, name: name };
                        loadEngine();
                        return;
                    }
                    if (!boot()) return;
                }
                status('正在解析 ' + name + '…');
                try {
                    api.load(new Uint8Array(buf));
                } catch (e) {
                    status('打不开这个文件：' + e.message, true);
                }
            }

            function loadFile(f) {
                if (!f) return;
                var r = new FileReader();
                r.onload = function () { loadArray(r.result, f.name); };
                r.onerror = function () { status('读不了这个文件。', true); };
                r.readAsArrayBuffer(f);
            }

            // 谱库：读 tabs/index.json，点一条就从站内取文件
            var libBox = document.getElementById('atLib');
            var libList = document.getElementById('atLibList');
            var libMeta = document.getElementById('atLibMeta');
            var libSearch = document.getElementById('atLibSearch');
            var libFilter = document.getElementById('atLibFilter');
            var libDiff = document.getElementById('atLibDiff');
            var TAB_META_KEY = 'bxd.tabs.meta.v1';
            var libItems = [];
            var libCurrent = '';

            function loadTabMeta() {
                try {
                    var raw = JSON.parse(localStorage.getItem(TAB_META_KEY) || 'null');
                    if (raw && typeof raw === 'object') {
                        return {
                            favs: Array.isArray(raw.favs) ? raw.favs.map(String) : [],
                            recent: (raw.recent && typeof raw.recent === 'object') ? raw.recent : {}
                        };
                    }
                } catch (e) {}
                return { favs: [], recent: {} };
            }
            var tabMeta = loadTabMeta();
            function saveTabMeta() {
                try { localStorage.setItem(TAB_META_KEY, JSON.stringify(tabMeta)); } catch (e) {}
            }
            function toggleTabFav(name) {
                var i = tabMeta.favs.indexOf(name);
                if (i >= 0) tabMeta.favs.splice(i, 1); else tabMeta.favs.unshift(name);
                saveTabMeta();
                renderLibList();
            }
            function markTabPractice(name) {
                if (!name) return;
                tabMeta.recent[name] = Date.now();
                saveTabMeta();
            }
            function fmtRecent(ts) {
                if (!ts) return '';
                var d = new Date(ts);
                if (isNaN(d.getTime())) return '';
                var m = d.getMonth() + 1;
                var day = d.getDate();
                return (m < 10 ? '0' + m : m) + '/' + (day < 10 ? '0' + day : day);
            }

            function fmtSize(n) {
                if (!n) return '';
                if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
                return Math.max(1, Math.round(n / 1024)) + ' KB';
            }

            function renderLibList() {
                if (!libList) return;
                libList.innerHTML = '';
                if (!libItems.length) {
                    var hint = document.createElement('li');
                    hint.className = 'at-lib-hint';
                    hint.innerHTML = '还没有谱。把 <code>.gp5</code> / <code>.gpx</code> / <code>.gp</code> 放进 <code>tabs/</code> 目录，跑一次「更新谱库.bat」。';
                    libList.appendChild(hint);
                    if (libMeta) libMeta.textContent = '0 首';
                    return;
                }
                var q = libSearch ? libSearch.value.toLowerCase().trim() : '';
                var words = q ? q.split(/\s+/) : [];
                var filter = libFilter ? libFilter.value : 'all';
                var diff = (libDiff && !libDiff.hidden) ? libDiff.value : '';
                var favs = tabMeta.favs || [];
                var recent = tabMeta.recent || {};

                var shown = libItems.filter(function (it) {
                    var hay = [it.title, it.artist, it.difficulty, it.format, it.file].join(' ').toLowerCase();
                    for (var i = 0; i < words.length; i++) {
                        if (hay.indexOf(words[i]) < 0) return false;
                    }
                    if (diff && String(it.difficulty) !== diff) return false;
                    if (filter === 'fav' && favs.indexOf(it.file) < 0) return false;
                    if (filter === 'recent' && !recent[it.file]) return false;
                    return true;
                });
                if (filter === 'recent') {
                    shown.sort(function (a, b) { return (recent[b.file] || 0) - (recent[a.file] || 0); });
                }

                shown.forEach(function (it) {
                    var name = it.file;
                    var isFav = favs.indexOf(name) >= 0;
                    var li = document.createElement('li');
                    li.className = 'at-lib-li';

                    var b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'at-lib-item' + (name === libCurrent ? ' is-current' : '');
                    b.title = '打开 ' + name;

                    var nm = document.createElement('span');
                    nm.className = 'nm';
                    nm.textContent = it.title || name.replace(/\.[^.]+$/, '');

                    var mt = document.createElement('span');
                    mt.className = 'mt';
                    var parts = [];
                    if (it.artist) parts.push(it.artist);
                    if (it.format) parts.push(String(it.format).toUpperCase());
                    if (it.difficulty) parts.push(it.difficulty);
                    if (it.size) parts.push(fmtSize(it.size));
                    if (recent[name]) parts.push('练过 ' + fmtRecent(recent[name]));
                    mt.textContent = parts.join(' · ');
                    mt.title = mt.textContent;

                    b.appendChild(nm);
                    b.appendChild(mt);
                    b.addEventListener('click', function () { openFromLib(name, b); });

                    var star = document.createElement('button');
                    star.type = 'button';
                    star.className = 'at-lib-star' + (isFav ? ' is-on' : '');
                    star.textContent = isFav ? '★' : '☆';
                    star.title = isFav ? '取消收藏' : '收藏这首谱';
                    star.setAttribute('aria-label', isFav ? '取消收藏 ' + name : '收藏 ' + name);
                    star.addEventListener('click', function (e) {
                        e.preventDefault();
                        e.stopPropagation();
                        toggleTabFav(name);
                    });

                    li.appendChild(b);
                    li.appendChild(star);
                    libList.appendChild(li);
                });

                if (!shown.length) {
                    var empty = document.createElement('li');
                    empty.className = 'at-lib-empty';
                    empty.textContent = '没有符合条件的谱，换个关键词或筛选条件试试。';
                    libList.appendChild(empty);
                }
                if (libMeta) {
                    var filtering = !!(q || diff || filter !== 'all');
                    libMeta.textContent = filtering ? (shown.length + ' / ' + libItems.length + ' 首') : (libItems.length + ' 首');
                }
            }

            if (libSearch) libSearch.addEventListener('input', renderLibList);
            if (libFilter) libFilter.addEventListener('change', renderLibList);
            if (libDiff) libDiff.addEventListener('change', renderLibList);

            function openFromLib(name, btn) {
                libCurrent = name;
                markTabPractice(name);
                renderLibList();
                practiceTouch('tab');
                status('正在取 ' + name + '…');
                fetch('tabs/' + encodeURIComponent(name))
                    .then(function (r) {
                        if (!r.ok) throw new Error('HTTP ' + r.status);
                        return r.arrayBuffer();
                    })
                    .then(function (buf) { loadArray(buf, name); })
                    .catch(function (e) {
                        status('取不到 ' + name + '：' + e.message, true);
                    });
            }

            function loadLib() {
                if (libStarted || !libBox || !libList || !libMeta) return;
                libStarted = true;
                if (LOCAL_FILE) {
                    var localHint = document.createElement('li');
                    localHint.className = 'at-lib-hint';
                    localHint.textContent = '直接双击本地网页时，浏览器不让页面读取 tabs 目录和音源，所以谱库列表和试听都用不了。请双击 tools\\本地预览.bat 用本地服务打开，或者用线上 bxd.info；也可以继续点「选择谱文件」看谱。';
                    libList.appendChild(localHint);
                    libMeta.textContent = '本地文件模式';
                    libBox.hidden = false;
                    return;
                }
                fetch('tabs/index.json', { cache: 'no-store' })
                    .then(function (r) {
                        if (!r.ok) throw new Error('HTTP ' + r.status);
                        return r.json();
                    })
                    .then(function (data) {
                        var items = (data && data.items) || [];
                        libItems = [];
                        items.forEach(function (it) {
                            var name = (typeof it === 'string') ? it : (it && it.file);
                            if (!name) return;
                            libItems.push({
                                file: name,
                                title: (it && it.title) ? String(it.title) : name.replace(/\.[^.]+$/, ''),
                                artist: (it && it.artist) ? String(it.artist) : '',
                                difficulty: (it && it.difficulty) ? String(it.difficulty) : '',
                                format: (it && it.format) ? String(it.format) : ((name.match(/\.([^.]+)$/) || ['', ''])[1]),
                                size: (it && it.size) || 0
                            });
                        });

                        if (libDiff) {
                            var diffs = [];
                            libItems.forEach(function (it) {
                                if (it.difficulty && diffs.indexOf(it.difficulty) < 0) diffs.push(it.difficulty);
                            });
                            libDiff.innerHTML = '';
                            if (diffs.length) {
                                var allOpt = document.createElement('option');
                                allOpt.value = '';
                                allOpt.textContent = '全部难度';
                                libDiff.appendChild(allOpt);
                                diffs.forEach(function (v) {
                                    var o = document.createElement('option');
                                    o.value = v;
                                    o.textContent = v;
                                    libDiff.appendChild(o);
                                });
                                libDiff.hidden = false;
                            } else {
                                libDiff.hidden = true;
                            }
                        }
                        renderLibList();
                        libBox.hidden = false;
                    })
                    .catch(function () { /* 没建索引就不显示这一块 */ });
            }

            fileInput.addEventListener('change', function () {
                loadFile(fileInput.files && fileInput.files[0]);
                fileInput.value = '';
            });

            playBtn.addEventListener('click', function () {
                if (!api) return;
                if (LOCAL_FILE) {
                    status(LOCAL_FILE_TIP, true);
                    return;
                }
                if (countingIn) {
                    cancelCountIn();
                    playBtn.textContent = '播放';
                    playBtn.classList.add('is-main');
                    return;
                }
                if (!playing) {
                    var prec = !!(precisionChk && precisionChk.checked);
                    var range = prec ? syncedRange() : null;
                    if (range) {
                        applyTabLoop();
                        var tp = api.tickPosition || 0;
                        if (tp < range.startTick || tp >= range.endTick) {
                            try { api.tickPosition = range.startTick; } catch (e) {}
                        }
                    }
                    if (range && countInChk && countInChk.checked && !paused) {
                        playCountInThenPlay();
                        return;
                    }
                }
                api.playPause();
            });

            stopBtn.addEventListener('click', function () {
                if (!api) return;
                cancelCountIn();
                api.stop();
                paused = false;
                syncPresHint();
            });

            speedSel.addEventListener('change', function () {
                if (!api) return;
                api.playbackSpeed = +speedSel.value || 1;
            });

            loopChk.addEventListener('change', function () {
                if (!api) return;
                if (precisionChk && precisionChk.checked) return;
                api.isLooping = loopChk.checked;
            });

            if (precisionChk) {
                precisionChk.addEventListener('change', function () {
                    cancelCountIn();
                    syncPrecisionUI();
                    if (precisionChk.checked && api && !playing && !paused) {
                        var r0 = syncedRange();
                        if (r0) { try { api.tickPosition = r0.startTick; } catch (e) {} }
                    }
                });
            }
            function onBarRangeChange(e) {
                if (!barASel || !barBSel) return;
                var a = parseInt(barASel.value, 10) || 0;
                var b = parseInt(barBSel.value, 10) || 0;
                if (b < a) {
                    if (e && e.target === barASel) barBSel.value = String(a);
                    else barASel.value = String(b);
                }
                applyTabLoop();
                if (api && !playing && !paused) {
                    var rb = syncedRange();
                    if (rb) { try { api.tickPosition = rb.startTick; } catch (e2) {} }
                }
            }
            if (barASel) barASel.addEventListener('change', onBarRangeChange);
            if (barBSel) barBSel.addEventListener('change', onBarRangeChange);
            if (countInChk) countInChk.addEventListener('change', function () { cancelCountIn(); syncPresHint(); });
            if (clickChk) clickChk.addEventListener('change', syncTabVolumes);

            trackSel.addEventListener('change', function () {
                if (!api || !score) return;
                var t = score.tracks[+trackSel.value];
                if (t) api.renderTracks([t]);
            });

            // 拖进来就排版
            ['dragenter', 'dragover'].forEach(function (ev) {
                stage.addEventListener(ev, function (e) {
                    e.preventDefault();
                    stage.classList.add('is-drop');
                });
            });
            ['dragleave', 'drop'].forEach(function (ev) {
                stage.addEventListener(ev, function (e) {
                    e.preventDefault();
                    stage.classList.remove('is-drop');
                });
            });
            stage.addEventListener('drop', function (e) {
                var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
                if (f) loadFile(f);
            });

            // 窗口跨过断点就重排（转屏、拖窗口大小）
            var lastNarrow = narrow();
            function relayoutIfNarrowChanged() {
                if (!api || !score) {
                    lastNarrow = narrow();
                    return;
                }
                if (narrow() === lastNarrow) return;
                lastNarrow = narrow();
                forceTwoStaves(score);
                api.updateSettings(settings());
                applyTabLoop();
                var i = +trackSel.value || 0;
                var t = score.tracks && score.tracks[i];
                if (t) api.renderTracks([t]); else api.render();
            }
            var rt = 0;
            window.addEventListener('resize', function () {
                clearTimeout(rt);
                rt = setTimeout(relayoutIfNarrowChanged, 300);
            });

            // 全局音量 / 静音同步到 alphaTab 合成器
            onMasterChange(function (level) {
                if (!api) return;
                try { api.masterVolume = level; } catch (e) {}
            });

            function enter() {
                if (!entered) {
                    entered = true;
                    loadLib();
                }
                loadEngine(function () {
                    if (!api) boot();
                    relayoutIfNarrowChanged();
                });
            }

            function stop() {
                cancelCountIn();
                wakeOff('tab');
                if (!api) return;
                try { api.stop(); } catch (e) {}
                playing = false;
                paused = false;
                playBtn.textContent = '播放';
                playBtn.classList.add('is-main');
                syncPresHint();
            }

            setEnabled(false);
            return { enter: enter, stop: stop };
        })();
            return tabApi;
        }

        // ===================================================================
        // 十三、键盘对照：音名 / 和弦 / 音程共用一个钢琴键盘
        // ===================================================================
        var keyboardApi = null;
        function ensureKeyboard() {
            if (keyboardApi) return keyboardApi;
            keyboardApi = (function initKeyboard() {
                var rootSel = document.getElementById('kbRoot');
                var accSel = document.getElementById('kbAcc');
                var typeField = document.getElementById('kbTypeField');
                var typeSel = document.getElementById('kbType');
                var instSel = document.getElementById('kbInst');
                var playBtn = document.getElementById('kbPlay');
                var titleEl = document.getElementById('kbTitle');
                var subEl = document.getElementById('kbSub');
                var chipsEl = document.getElementById('kbChips');
                var board = document.getElementById('kbBoard');
                var tipEl = document.getElementById('kbTip');
                var card = document.getElementById('keyboardCard');
                var midiBtn = document.getElementById('kbMidi');
                var midiStatus = document.getElementById('kbMidiStatus');
                var tabBtns = card ? card.querySelectorAll('.kb-tab') : [];
                if (!rootSel || !accSel || !typeSel || !instSel || !playBtn || !titleEl || !subEl || !chipsEl || !board) {
                    return { stop: function () {} };
                }

                var LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
                var LETTER_PC = [0, 2, 4, 5, 7, 9, 11];
                var WHITE_SET = { 0: 1, 2: 1, 4: 1, 5: 1, 7: 1, 9: 1, 11: 1 };
                var KB_LO = 60;
                var KB_HI = 84;
                var WHITE_N = 15;
                var DEFAULT_TIP = '点琴键也可以单独试听；绿色圆点是当前对照的音。';

                // 只取能在 C4–C6 两个八度内完整摆下的和弦（九和弦会跨到键盘外）
                var CHORD_LIST = CHORD.TYPES.filter(function (t) {
                    var mx = 0;
                    (t.ivs || [0]).forEach(function (v) { if (v > mx) mx = v; });
                    return mx <= 12;
                });
                var INTERVAL_LIST = [
                    { id: 'P1', label: '纯一度', st: 0, deg: 1 },
                    { id: 'm2', label: '小二度', st: 1, deg: 2 },
                    { id: 'M2', label: '大二度', st: 2, deg: 2 },
                    { id: 'm3', label: '小三度', st: 3, deg: 3 },
                    { id: 'M3', label: '大三度', st: 4, deg: 3 },
                    { id: 'P4', label: '纯四度', st: 5, deg: 4 },
                    { id: 'A4', label: '增四度', st: 6, deg: 4 },
                    { id: 'd5', label: '减五度', st: 6, deg: 5 },
                    { id: 'P5', label: '纯五度', st: 7, deg: 5 },
                    { id: 'm6', label: '小六度', st: 8, deg: 6 },
                    { id: 'M6', label: '大六度', st: 9, deg: 6 },
                    { id: 'm7', label: '小七度', st: 10, deg: 7 },
                    { id: 'M7', label: '大七度', st: 11, deg: 7 },
                    { id: 'P8', label: '纯八度', st: 12, deg: 8 }
                ];
                var CHORD_MAP = {};
                CHORD_LIST.forEach(function (t) { CHORD_MAP[t.id] = t; });
                var INTERVAL_MAP = {};
                INTERVAL_LIST.forEach(function (iv) { INTERVAL_MAP[iv.id] = iv; });

                var saved = WState.get('keyboard') || {};
                var mode = (saved.mode === 'chord' || saved.mode === 'interval') ? saved.mode : 'note';
                var rootLi = parseInt(saved.root, 10);
                if (isNaN(rootLi) || rootLi < 0 || rootLi > 6) rootLi = 0;
                var acc = parseInt(saved.acc, 10);
                if (isNaN(acc) || acc < -1 || acc > 1) acc = 0;
                var chordId = CHORD_MAP[saved.chord] ? saved.chord : 'maj';
                var intervalId = INTERVAL_MAP[saved.interval] ? saved.interval : 'P1';
                var inst = (saved.inst === 'epiano' || saved.inst === 'organ') ? saved.inst : 'piano';

                function accSym(a) {
                    if (a === 0) return '';
                    if (a === 1) return '♯';
                    if (a === -1) return '♭';
                    if (a === 2) return '♯♯';
                    if (a === -2) return '♭♭';
                    return a > 0 ? new Array(a + 1).join('♯') : new Array(-a + 1).join('♭');
                }
                function accCn(a) {
                    if (a === 1) return '升';
                    if (a === -1) return '降';
                    if (a === 2) return '重升';
                    if (a === -2) return '重降';
                    return '';
                }
                function fullNameFromMidi(midi) {
                    var pc = ((midi % 12) + 12) % 12;
                    var names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
                    return names[pc] + (Math.floor(midi / 12) - 1);
                }
                // 按指定字母拼写一个 MIDI 音：用来保留升降号的理论写法（C♯ 的大三度是 E♯，不是 F）
                function spellWithLetter(li, midi) {
                    var nat = LETTER_PC[li];
                    var pc = ((midi % 12) + 12) % 12;
                    var diff = pc - nat;
                    if (diff > 6) diff -= 12;
                    if (diff < -6) diff += 12;
                    var letter = LETTERS[li];
                    var sym = letter + accSym(diff);
                    var oct = Math.round((midi - nat - diff) / 12) - 1;
                    return {
                        li: li,
                        letter: letter,
                        acc: diff,
                        midi: midi,
                        sym: sym,
                        cn: accCn(diff) + letter,
                        oct: oct,
                        full: sym + oct
                    };
                }

                function rootNote() {
                    var pc = ((LETTER_PC[rootLi] + acc) % 12 + 12) % 12;
                    var midi = 60 + LETTER_PC[rootLi] + acc;
                    while (midi < 60) midi += 12;
                    while (midi > 71) midi -= 12;
                    var sp = spellWithLetter(rootLi, midi);
                    sp.pc = pc;
                    return sp;
                }

                function buildChordNotes(root, type) {
                    var rootM = root.midi;
                    var out = [];
                    for (var i = 0; i < type.ivs.length; i++) {
                        var deg = type.degs[i] || (i + 1);
                        var li = (root.li + deg - 1) % 7;
                        out.push(spellWithLetter(li, rootM + type.ivs[i]));
                    }
                    return out;
                }

                function buildIntervalNotes(root, iv) {
                    var rootM = root.midi;
                    var li2 = (root.li + iv.deg - 1) % 7;
                    return [root, spellWithLetter(li2, rootM + iv.st)];
                }

                function buildBoard() {
                    board.innerHTML = '';
                    var whiteIdx = 0;
                    for (var m = KB_LO; m <= KB_HI; m++) {
                        var pc = m % 12;
                        var btn = document.createElement('button');
                        btn.type = 'button';
                        var isWhite = !!WHITE_SET[pc];
                        btn.className = 'kb-key ' + (isWhite ? 'kb-white' : 'kb-black');
                        btn.dataset.midi = String(m);
                        btn.setAttribute('aria-label', fullNameFromMidi(m));
                        var dot = document.createElement('span');
                        dot.className = 'kb-dot';
                        btn.appendChild(dot);
                        var lab = document.createElement('span');
                        lab.className = 'kb-key-label';
                        btn.appendChild(lab);
                        if (isWhite) {
                            whiteIdx++;
                        } else {
                            btn.style.left = (whiteIdx / WHITE_N * 100) + '%';
                        }
                        board.appendChild(btn);
                    }
                }

                function paintKeys(notes) {
                    var map = {};
                    notes.forEach(function (n) { map[String(n.midi)] = n.sym; });
                    Array.prototype.forEach.call(board.querySelectorAll('.kb-key'), function (el) {
                        var on = !!map[el.dataset.midi];
                        el.classList.toggle('is-on', on);
                        el.setAttribute('aria-pressed', on ? 'true' : 'false');
                        var lab = el.querySelector('.kb-key-label');
                        if (lab) lab.textContent = on ? map[el.dataset.midi] : '';
                    });
                }

                function renderChips(label, items) {
                    chipsEl.innerHTML = '';
                    var lab = document.createElement('span');
                    lab.className = 'kb-chips-label';
                    lab.textContent = label;
                    chipsEl.appendChild(lab);
                    items.forEach(function (it) {
                        var chip = document.createElement('span');
                        chip.className = 'kb-chip';
                        chip.textContent = it.text;
                        if (it.title) chip.title = it.title;
                        chipsEl.appendChild(chip);
                    });
                }

                function fillRootOptions() {
                    rootSel.innerHTML = '';
                    LETTERS.forEach(function (name, i) {
                        var o = document.createElement('option');
                        o.value = String(i);
                        o.textContent = name;
                        rootSel.appendChild(o);
                    });
                }

                function fillTypeOptions() {
                    typeSel.innerHTML = '';
                    if (mode === 'chord') {
                        CHORD_LIST.forEach(function (t) {
                            var o = document.createElement('option');
                            o.value = t.id;
                            o.textContent = t.label + '和弦';
                            typeSel.appendChild(o);
                        });
                        typeSel.value = chordId;
                        typeField.hidden = false;
                    } else if (mode === 'interval') {
                        INTERVAL_LIST.forEach(function (iv) {
                            var o = document.createElement('option');
                            o.value = iv.id;
                            o.textContent = iv.label;
                            typeSel.appendChild(o);
                        });
                        typeSel.value = intervalId;
                        typeField.hidden = false;
                    } else {
                        typeField.hidden = true;
                    }
                }

                function saveKbState() {
                    WState.set('keyboard', {
                        mode: mode,
                        root: rootLi,
                        acc: acc,
                        chord: chordId,
                        interval: intervalId,
                        inst: inst
                    });
                }

                // ----- 发声：三种乐器音色，全部走全局音量 -----
                function kbTone(c, midi, t, dur, gain, kind) {
                    var f = 440 * Math.pow(2, (midi - 69) / 12);
                    var g = c.createGain();
                    g.connect(masterOut(c));
                    if (kind === 'organ') {
                        g.gain.setValueAtTime(0, t);
                        g.gain.linearRampToValueAtTime(gain, t + 0.02);
                        g.gain.setValueAtTime(gain, t + Math.max(0.05, dur - 0.1));
                        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
                        var o1 = c.createOscillator();
                        o1.type = 'sawtooth';
                        o1.frequency.value = f;
                        var lp = c.createBiquadFilter();
                        lp.type = 'lowpass';
                        lp.frequency.value = 1600;
                        o1.connect(lp); lp.connect(g);
                        o1.start(t); o1.stop(t + dur + 0.04);
                        var o2 = c.createOscillator();
                        o2.type = 'sine';
                        o2.frequency.value = f * 2;
                        var g2 = c.createGain();
                        g2.gain.value = 0.28;
                        o2.connect(g2); g2.connect(g);
                        o2.start(t); o2.stop(t + dur + 0.04);
                    } else if (kind === 'epiano') {
                        g.gain.setValueAtTime(0, t);
                        g.gain.linearRampToValueAtTime(gain, t + 0.015);
                        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
                        var e1 = c.createOscillator();
                        e1.type = 'sine'; e1.frequency.value = f; e1.connect(g);
                        e1.start(t); e1.stop(t + dur + 0.03);
                        var e2 = c.createOscillator();
                        e2.type = 'triangle'; e2.frequency.value = f * 2;
                        var eg = c.createGain(); eg.gain.value = 0.22;
                        e2.connect(eg); eg.connect(g);
                        e2.start(t); e2.stop(t + dur + 0.03);
                        var e3 = c.createOscillator();
                        e3.type = 'sine'; e3.frequency.value = f * 3;
                        var eg2 = c.createGain(); eg2.gain.value = 0.08;
                        e3.connect(eg2); eg2.connect(g);
                        e3.start(t); e3.stop(t + dur + 0.03);
                    } else {
                        g.gain.setValueAtTime(0, t);
                        g.gain.linearRampToValueAtTime(gain, t + 0.008);
                        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain * 0.45), t + 0.16);
                        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
                        var p1 = c.createOscillator();
                        p1.type = 'triangle'; p1.frequency.value = f; p1.connect(g);
                        p1.start(t); p1.stop(t + dur + 0.03);
                        var p2 = c.createOscillator();
                        p2.type = 'sine'; p2.frequency.value = f * 2;
                        var pg = c.createGain(); pg.gain.value = 0.22;
                        p2.connect(pg); pg.connect(g);
                        p2.start(t); p2.stop(t + dur + 0.03);
                        var p3 = c.createOscillator();
                        p3.type = 'sine'; p3.frequency.value = f * 3;
                        var pg2 = c.createGain(); pg2.gain.value = 0.06;
                        p3.connect(pg2); pg2.connect(g);
                        p3.start(t); p3.stop(t + dur + 0.03);
                    }
                }

                function kbPlaySequence(midis, step, dur, gain) {
                    if (!midis.length) return;
                    var c = audioCtx();
                    var t0 = c.currentTime + 0.04;
                    for (var i = 0; i < midis.length; i++) {
                        kbTone(c, midis[i], t0 + i * step, dur, gain, inst);
                    }
                }

                var currentPlay = null;

                function render() {
                    var root = rootNote();
                    var notes = [];
                    var chipItems = [];
                    var chipLabel = '音名：';
                    if (mode === 'note') {
                        var occ = [];
                        for (var m = KB_LO; m <= KB_HI; m++) {
                            if (m % 12 === root.pc) occ.push(spellWithLetter(rootLi, m));
                        }
                        notes = occ;
                        chipItems = occ.map(function (n) { return { text: n.full, title: n.full }; });
                        chipLabel = '出现位置：';
                        titleEl.textContent = root.cn;
                        subEl.textContent = root.sym + ' · ' + occ.map(function (n) { return n.full; }).join('、');
                        currentPlay = { midis: occ.map(function (n) { return n.midi; }), step: 0.22, dur: 0.95, gain: 0.15 };
                    } else if (mode === 'chord') {
                        var type = CHORD_MAP[chordId] || CHORD_LIST[0];
                        notes = buildChordNotes(root, type);
                        chipItems = notes.map(function (n) { return { text: n.sym, title: n.full }; });
                        chipLabel = '和弦的音：';
                        titleEl.textContent = root.sym + ' ' + type.label + '和弦';
                        subEl.textContent = '按法：' + notes.map(function (n) { return n.full; }).join(' · ');
                        currentPlay = { midis: notes.map(function (n) { return n.midi; }), step: 0.03, dur: 1.5, gain: 0.085 };
                    } else {
                        var iv = INTERVAL_MAP[intervalId] || INTERVAL_LIST[0];
                        notes = buildIntervalNotes(root, iv);
                        chipItems = notes.map(function (n) { return { text: n.sym, title: n.full }; });
                        chipLabel = '音程的音：';
                        titleEl.textContent = root.sym + iv.label;
                        subEl.textContent = '从 ' + notes[0].full + ' 到 ' + notes[1].full + ' · 相距 ' + iv.st + ' 个半音';
                        currentPlay = { midis: [notes[0].midi, notes[1].midi], step: 0.48, dur: 0.95, gain: 0.16 };
                    }
                    paintKeys(notes);
                    renderChips(chipLabel, chipItems);
                    playBtn.textContent = mode === 'chord' ? '播放和弦' : (mode === 'interval' ? '播放音程' : '播放这些音');
                    if (tipEl) tipEl.textContent = DEFAULT_TIP;
                }

                tabBtns.forEach(function (btn) {
                    btn.addEventListener('click', function () {
                        var m = btn.dataset.mode;
                        if (m !== 'note' && m !== 'chord' && m !== 'interval') return;
                        if (m === mode) return;
                        mode = m;
                        Array.prototype.forEach.call(tabBtns, function (b) {
                            var on = b.dataset.mode === mode;
                            b.classList.toggle('is-active', on);
                            b.setAttribute('aria-selected', on ? 'true' : 'false');
                        });
                        fillTypeOptions();
                        saveKbState();
                        render();
                    });
                });

                rootSel.addEventListener('change', function () {
                    rootLi = parseInt(rootSel.value, 10) || 0;
                    saveKbState();
                    render();
                });
                accSel.addEventListener('change', function () {
                    acc = parseInt(accSel.value, 10) || 0;
                    saveKbState();
                    render();
                });
                typeSel.addEventListener('change', function () {
                    if (mode === 'chord') chordId = typeSel.value;
                    else if (mode === 'interval') intervalId = typeSel.value;
                    saveKbState();
                    render();
                });
                instSel.addEventListener('change', function () {
                    inst = instSel.value;
                    saveKbState();
                });
                playBtn.addEventListener('click', function () {
                    if (!currentPlay) return;
                    kbPlaySequence(currentPlay.midis, currentPlay.step, currentPlay.dur, currentPlay.gain);
                    practiceTouch('keyboard');
                    playBtn.blur();
                });

                function flashKey(midi, source) {
                    var el = board.querySelector('.kb-key[data-midi="' + midi + '"]');
                    kbPlaySequence([midi], 0, 0.75, 0.16);
                    practiceTouch('keyboard');
                    if (el) {
                        el.classList.add('is-hit');
                        setTimeout(function () { el.classList.remove('is-hit'); }, 260);
                    }
                    if (tipEl) {
                        tipEl.textContent = '已试听 ' + fullNameFromMidi(midi) +
                            (source === 'midi' ? '（MIDI）' : (source === 'key' ? '（电脑键盘）' : ''));
                    }
                }

                board.addEventListener('click', function (e) {
                    var el = e.target;
                    while (el && el !== board && !(el.classList && el.classList.contains('kb-key'))) el = el.parentNode;
                    if (!el || el === board) return;
                    var midi = parseInt(el.dataset.midi, 10);
                    if (isNaN(midi)) return;
                    flashKey(midi, 'click');
                });

                // 电脑键盘映射：A W S E D F T G Y H U J K O L P ; 对应 C4–E5
                var KEY_TO_MIDI = {
                    a: 60, w: 61, s: 62, e: 63, d: 64, f: 65, t: 66, g: 67,
                    y: 68, h: 69, u: 70, j: 71, k: 72, o: 73, l: 74, p: 75, ';': 76
                };
                document.addEventListener('keydown', function (e) {
                    if (!card || card.hidden) return;
                    if (e.ctrlKey || e.metaKey || e.altKey) return;
                    var t = e.target;
                    if (t && t.closest && t.closest('input,textarea,select,[contenteditable="true"]')) return;
                    var k = String(e.key || '').toLowerCase();
                    if (!Object.prototype.hasOwnProperty.call(KEY_TO_MIDI, k)) return;
                    e.preventDefault();
                    if (e.repeat) return;
                    flashKey(KEY_TO_MIDI[k], 'key');
                });

                // Web MIDI 键盘输入
                function onMidiMessage(ev) {
                    var d = ev && ev.data;
                    if (!d || d.length < 3) return;
                    var cmd = d[0] & 0xf0;
                    var note = d[1];
                    var vel = d[2];
                    if (cmd === 0x90 && vel > 0 && note >= KB_LO && note <= KB_HI) {
                        flashKey(note, 'midi');
                    }
                }
                if (midiBtn) {
                    if (!navigator.requestMIDIAccess) {
                        midiBtn.disabled = true;
                        midiBtn.textContent = '不支持 MIDI';
                        if (midiStatus) midiStatus.textContent = '此浏览器不支持 Web MIDI；仍可用电脑键盘弹奏';
                    } else {
                        midiBtn.addEventListener('click', function () {
                            midiBtn.disabled = true;
                            if (midiStatus) midiStatus.textContent = '正在请求 MIDI 权限…';
                            navigator.requestMIDIAccess().then(function (access) {
                                midiBtn.disabled = false;
                                midiBtn.textContent = 'MIDI 已连接';
                                var bindInputs = function () {
                                    var n = 0;
                                    if (access.inputs && access.inputs.forEach) {
                                        access.inputs.forEach(function (input) {
                                            input.onmidimessage = onMidiMessage;
                                            n++;
                                        });
                                    }
                                    if (midiStatus) {
                                        midiStatus.textContent = n
                                            ? ('MIDI 已连接：' + n + ' 个输入设备，弹奏时琴键会同步高亮')
                                            : '已获得 MIDI 权限，请接入或打开 MIDI 键盘';
                                    }
                                };
                                bindInputs();
                                access.onstatechange = bindInputs;
                            }, function (err) {
                                midiBtn.disabled = false;
                                if (midiStatus) {
                                    midiStatus.textContent = 'MIDI 连接失败：' + ((err && err.message) || '权限被拒绝');
                                }
                            });
                        });
                    }
                }

                fillRootOptions();
                rootSel.value = String(rootLi);
                accSel.value = String(acc);
                instSel.value = inst;
                Array.prototype.forEach.call(tabBtns, function (b) {
                    var on = b.dataset.mode === mode;
                    b.classList.toggle('is-active', on);
                    b.setAttribute('aria-selected', on ? 'true' : 'false');
                });
                fillTypeOptions();
                buildBoard();
                render();

                return { stop: function () {} };
            })();
            return keyboardApi;
        }

        // ===================================================================
        // CAGED 把位
        // ===================================================================
        var cagedApi = null;
        function ensureCaged() {
            if (cagedApi) return cagedApi;
            cagedApi = (function initCaged() {
                var OPEN_MIDI = [64, 59, 55, 50, 45, 40];
                var FLAT_ROOTS = { 1: true, 3: true, 5: true, 6: true, 8: true, 10: true };
                var TYPES = {
                    major: { label: '大调音阶', ivs: [0, 2, 4, 5, 7, 9, 11], degs: ['1', '2', '3', '4', '5', '6', '7'], chord: [0, 4, 7] },
                    minor: { label: '自然小调', ivs: [0, 2, 3, 5, 7, 8, 10], degs: ['1', '2', '♭3', '4', '5', '♭6', '♭7'], chord: [0, 3, 7] },
                    majorPenta: { label: '大调五声', ivs: [0, 2, 4, 7, 9], degs: ['1', '2', '3', '5', '6'], chord: [0, 4, 7] },
                    minorPenta: { label: '小调五声', ivs: [0, 3, 5, 7, 10], degs: ['1', '♭3', '4', '5', '♭7'], chord: [0, 3, 7] }
                };
                // s = 0 是一弦（高音 E），s = 5 是六弦（低音 E）；offs 表示相对锚弦根音品位的偏移
                var SHAPES = [
                    { id: 'C', label: 'C 型', anchor: 4, lo: -3, hi: 0 },
                    { id: 'A', label: 'A 型', anchor: 4, lo: 0, hi: 2 },
                    { id: 'G', label: 'G 型', anchor: 5, lo: -3, hi: 0 },
                    { id: 'E', label: 'E 型', anchor: 5, lo: 0, hi: 2 },
                    { id: 'D', label: 'D 型', anchor: 3, lo: 0, hi: 3 }
                ];

                var rootSel = document.getElementById('cgRoot');
                var typeSel = document.getElementById('cgType');
                var labelSel = document.getElementById('cgLabel');
                var shapesBox = document.getElementById('cgShapes');
                var bpmIn = document.getElementById('cgBpm');
                var playBtn = document.getElementById('cgPlay');
                var loopChk = document.getElementById('cgLoop');
                var readoutEl = document.getElementById('cgReadout');
                var nowEl = document.getElementById('cgNow');
                var svg = document.getElementById('cgSvg');
                if (!rootSel || !typeSel || !labelSel || !shapesBox || !bpmIn || !playBtn || !loopChk || !readoutEl || !nowEl || !svg) {
                    return { stop: function () {} };
                }

                var saved = WState.get('caged') || {};
                var rootPc = parseInt(saved.root, 10);
                if (isNaN(rootPc) || rootPc < 0 || rootPc > 11) rootPc = 0;
                var typeId = TYPES[saved.type] ? saved.type : 'major';
                var shapeId = 'C';
                if (!SHAPES.some(function (s) { return s.id === saved.shape; })) shapeId = 'C';
                else shapeId = saved.shape;
                var labelVal = saved.label === 'note' ? 'note' : 'deg';
                var loopVal = saved.loop !== false;

                var dotEls = [];
                var labEls = [];
                var seq = [];
                var playing = false;
                var timer = null;
                var rafId = 0;
                var audioAt = 0;
                var nextStep = 0;
                var pending = [];

                function currentShape() {
                    for (var i = 0; i < SHAPES.length; i++) if (SHAPES[i].id === shapeId) return SHAPES[i];
                    return SHAPES[0];
                }
                function currentType() { return TYPES[typeId] || TYPES.major; }
                function noteNamePc(pc) {
                    return FLAT_ROOTS[rootPc] ? CHORD.FLAT_NAMES[pc] : CHORD.ROOT_NAMES[pc];
                }
                function shapeWindow(shape, rp) {
                    var r = (rp - CHORD.STR_PC[shape.anchor] + 12) % 12;
                    var lo = r + shape.lo;
                    var hi = r + shape.hi;
                    while (lo < 0) { r += 12; lo += 12; hi += 12; }
                    return { anchor: r, lo: lo, hi: hi };
                }
                function levelInfo(pc) {
                    var type = currentType();
                    var iv = (pc - rootPc + 12) % 12;
                    var idx = type.ivs.indexOf(iv);
                    if (idx < 0) return { inScale: false, deg: '', root: false, chord: false };
                    return {
                        inScale: true,
                        deg: type.degs[idx],
                        root: iv === 0,
                        chord: type.chord.indexOf(iv) >= 0
                    };
                }
                function bpm() {
                    var v = parseInt(bpmIn.value, 10);
                    if (isNaN(v)) v = 70;
                    return Math.max(30, Math.min(200, v));
                }
                function saveCaged() {
                    WState.set('caged', {
                        root: rootPc,
                        type: typeId,
                        shape: shapeId,
                        label: labelSel.value,
                        bpm: bpm(),
                        loop: loopChk.checked
                    });
                }

                function buildShapeButtons() {
                    shapesBox.innerHTML = '';
                    SHAPES.forEach(function (sh) {
                        var b = document.createElement('button');
                        b.type = 'button';
                        b.className = 'caged-shape';
                        b.dataset.shape = sh.id;
                        b.setAttribute('role', 'tab');
                        b.addEventListener('click', function () {
                            if (shapeId === sh.id) return;
                            shapeId = sh.id;
                            rebuild(true);
                        });
                        shapesBox.appendChild(b);
                    });
                }
                function syncShapeButtons() {
                    Array.prototype.forEach.call(shapesBox.querySelectorAll('.caged-shape'), function (b) {
                        var sh = SHAPES.filter(function (x) { return x.id === b.dataset.shape; })[0];
                        var w = shapeWindow(sh, rootPc);
                        var on = sh.id === shapeId;
                        b.innerHTML = '<b>' + sh.label + '</b><span>' + w.lo + '–' + w.hi + ' 品</span>';
                        b.classList.toggle('is-active', on);
                        b.setAttribute('aria-selected', on ? 'true' : 'false');
                    });
                }

                function buildBoard() {
                    var sh = currentShape();
                    var w = shapeWindow(sh, rootPc);
                    var lo = w.lo, hi = w.hi;
                    var hasOpen = lo === 0;
                    var SX = 13;
                    var OPEN_X = 25;
                    var X0 = 45;
                    var firstFret = hasOpen ? 1 : lo;
                    var nfret = hi - firstFret + 1;
                    var DX = nfret <= 3 ? 46 : 40;
                    var Y0 = 26;
                    var DY = 28;
                    var rightEdge = X0 + nfret * DX;
                    var bottom = Y0 + 5 * DY;
                    var parts = [];
                    var i, s, f;
                    for (i = 0; i <= nfret; i++) {
                        var x = X0 + i * DX;
                        parts.push('<line class="' + (i === 0 && hasOpen ? 'fb-nut' : 'fb-line') +
                            '" x1="' + x + '" y1="' + Y0 + '" x2="' + x + '" y2="' + bottom + '" />');
                    }
                    for (s = 0; s < 6; s++) {
                        var cy = Y0 + s * DY;
                        parts.push('<line class="fb-line" x1="' + ((hasOpen ? OPEN_X : X0) - 11) + '" y1="' + cy +
                            '" x2="' + rightEdge + '" y2="' + cy + '" />');
                        parts.push('<text class="fb-str" x="' + (SX / 2 + 1) + '" y="' + cy + '">' + (s + 1) + '</text>');
                    }
                    if (hasOpen) {
                        parts.push('<text class="fb-num" x="' + OPEN_X + '" y="' + (bottom + 14) + '">0</text>');
                    }
                    for (f = firstFret; f <= hi; f++) {
                        var fx = X0 + (f - firstFret + 0.5) * DX;
                        parts.push('<text class="fb-num" x="' + fx + '" y="' + (bottom + 14) + '">' + f + '</text>');
                    }
                    var boxLeft = hasOpen ? OPEN_X - 12 : X0 - 5;
                    parts.push('<rect class="caged-box" x="' + boxLeft + '" y="' + (Y0 - 13) +
                        '" width="' + (rightEdge - boxLeft + 5) + '" height="' + (5 * DY + 20) + '"></rect>');
                    dotEls = [];
                    labEls = [];
                    function addDot(s, f, cx, cy2) {
                        var key = s + '-' + f;
                        var midi = OPEN_MIDI[s] + f;
                        var pc = midi % 12;
                        var info = levelInfo(pc);
                        var rad = info.root ? 10 : (info.chord ? 8.6 : (info.inScale ? 7.2 : 5.2));
                        parts.push('<circle class="sc-dot caged-dot" data-s="' + s + '" data-f="' + f +
                            '" data-midi="' + midi + '" data-k="' + key + '" tabindex="0" role="button"' +
                            ' cx="' + cx + '" cy="' + cy2 + '" r="' + rad + '" />');
                        parts.push('<text class="sc-lab caged-lab" data-lab="' + key + '" x="' + cx +
                            '" y="' + cy2 + '"></text>');
                    }
                    for (s = 0; s < 6; s++) {
                        var rowY = Y0 + s * DY;
                        if (hasOpen) addDot(s, 0, OPEN_X, rowY);
                        for (f = firstFret; f <= hi; f++) {
                            addDot(s, f, X0 + (f - firstFret + 0.5) * DX, rowY);
                        }
                    }
                    svg.innerHTML = parts.join('');
                    svg.setAttribute('viewBox', '0 0 ' + (rightEdge + 20) + ' ' + (bottom + 24));
                    dotEls = Array.prototype.slice.call(svg.querySelectorAll('.caged-dot'));
                    labEls = Array.prototype.slice.call(svg.querySelectorAll('.caged-lab'));
                    paintBoard();
                }

                function paintBoard() {
                    var useNote = labelSel.value === 'note';
                    dotEls.forEach(function (d, i) {
                        var s = parseInt(d.getAttribute('data-s'), 10);
                        var f = parseInt(d.getAttribute('data-f'), 10);
                        var midi = OPEN_MIDI[s] + f;
                        var pc = midi % 12;
                        var info = levelInfo(pc);
                        d.classList.toggle('is-in', info.inScale);
                        d.classList.toggle('is-chord', info.inScale && info.chord && !info.root);
                        d.classList.toggle('is-root', info.inScale && info.root);
                        d.classList.toggle('is-out', !info.inScale);
                        d.setAttribute('r', String(info.root ? 10 : (info.chord ? 8.6 : (info.inScale ? 7.2 : 5.2))));
                        labEls[i].textContent = info.inScale ? (useNote ? noteNamePc(pc) : info.deg) : '';
                        var where = (s + 1) + ' 弦 ' + (f === 0 ? '空弦' : f + ' 品');
                        d.setAttribute('aria-label', where + '，' + noteNamePc(pc) +
                            (info.inScale ? '，' + info.deg + ' 级' : '，不在当前音阶'));
                    });
                }

                function renderReadout() {
                    var sh = currentShape();
                    var w = shapeWindow(sh, rootPc);
                    var type = currentType();
                    var chordNames = type.chord.map(function (iv) { return noteNamePc((rootPc + iv) % 12); }).join(' ');
                    readoutEl.innerHTML = '<b>' + noteNamePc(rootPc) + ' ' + type.label + ' · ' + sh.label + '</b>' +
                        '<span>把位框：' + w.lo + '–' + w.hi + ' 品</span>' +
                        '<span>根音：' + noteNamePc(rootPc) + '</span>' +
                        '<span>和弦音：' + chordNames + '</span>';
                }

                function buildSeq() {
                    var w = shapeWindow(currentShape(), rootPc);
                    var byMidi = {};
                    for (var s = 0; s < 6; s++) {
                        for (var f = w.lo; f <= w.hi; f++) {
                            var midi = OPEN_MIDI[s] + f;
                            if (!levelInfo(midi % 12).inScale) continue;
                            if (!byMidi[midi]) byMidi[midi] = [];
                            byMidi[midi].push({ s: s, f: f });
                        }
                    }
                    return Object.keys(byMidi).map(Number).sort(function (a, b) { return a - b; }).map(function (m) {
                        return { midi: m, pc: m % 12, deg: levelInfo(m % 12).deg, pos: byMidi[m] };
                    });
                }

                function clearNow() {
                    dotEls.forEach(function (d) { d.classList.remove('is-now'); });
                }

                function scheduler() {
                    if (!playing) return;
                    var c = audioCtx();
                    var horizon = c.currentTime + 0.12;
                    while (audioAt < horizon) {
                        if (!loopChk.checked && nextStep >= seq.length) return;
                        var item = seq[nextStep % seq.length];
                        pluck(c, item.midi, audioAt, 0.13);
                        pending.push({ t: audioAt, n: nextStep, item: item });
                        audioAt += 60 / bpm();
                        nextStep++;
                    }
                }
                function uiLoop() {
                    if (!playing) return;
                    var now = audioCtx().currentTime;
                    while (pending.length && pending[0].t <= now) {
                        var ev = pending.shift();
                        clearNow();
                        dotEls.forEach(function (d) {
                            if (parseInt(d.getAttribute('data-midi'), 10) === ev.item.midi) d.classList.add('is-now');
                        });
                        var oct = Math.floor(ev.item.midi / 12) - 1;
                        var pos = ev.item.pos.map(function (p) {
                            return (p.s + 1) + ' 弦 ' + (p.f === 0 ? '空弦' : p.f + ' 品');
                        }).join(' / ');
                        nowEl.textContent = '第 ' + ((ev.n % seq.length) + 1) + '/' + seq.length + ' 音 · ' +
                            noteNamePc(ev.item.pc) + oct + ' · ' + ev.item.deg + ' 级 · ' + pos;
                    }
                    if (!loopChk.checked && nextStep >= seq.length && !pending.length) {
                        stop(true);
                        nowEl.textContent = '完成一遍 · 共 ' + seq.length + ' 个音';
                        return;
                    }
                    rafId = requestAnimationFrame(uiLoop);
                }
                function start() {
                    if (!seq.length) seq = buildSeq();
                    if (!seq.length) return;
                    wakeOn('caged');
                    practiceTouch('caged');
                    playing = true;
                    playBtn.textContent = '■ 停止';
                    playBtn.classList.add('is-playing');
                    audioAt = audioCtx().currentTime + 0.08;
                    nextStep = 0;
                    pending = [];
                    timer = setInterval(scheduler, 25);
                    scheduler();
                    rafId = requestAnimationFrame(uiLoop);
                }
                function stop(silent) {
                    wakeOff('caged');
                    playing = false;
                    if (timer) { clearInterval(timer); timer = null; }
                    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
                    pending = [];
                    clearNow();
                    playBtn.textContent = '▶ 跟弹本把位';
                    playBtn.classList.remove('is-playing');
                    if (!silent && seq.length) nowEl.textContent = '已停止 · 本把位共 ' + seq.length + ' 个音';
                }
                function rebuild(save) {
                    if (playing) stop(true);
                    buildBoard();
                    syncShapeButtons();
                    renderReadout();
                    seq = buildSeq();
                    if (save) saveCaged();
                    var w = shapeWindow(currentShape(), rootPc);
                    nowEl.textContent = '把位框 ' + w.lo + '–' + w.hi + ' 品 · 共 ' + seq.length +
                        ' 个音 · 点位置试听或按「跟弹本把位」';
                }
                function dotTap(s, f) {
                    var midi = OPEN_MIDI[s] + f;
                    var pc = midi % 12;
                    var info = levelInfo(pc);
                    var c = audioCtx();
                    pluck(c, midi, c.currentTime + 0.02, 0.16);
                    var oct = Math.floor(midi / 12) - 1;
                    nowEl.textContent = (s + 1) + ' 弦 · ' + (f === 0 ? '空弦' : f + ' 品') + ' · ' +
                        noteNamePc(pc) + oct +
                        (info.inScale ? ' · ' + info.deg + ' 级' + (info.root ? '（根音）' : (info.chord ? '（和弦音）' : '')) : ' · 不在当前音阶');
                }

                svg.addEventListener('click', function (e) {
                    if (playing) return;
                    var t = e.target;
                    if (!t || !t.classList || !t.classList.contains('caged-dot')) return;
                    dotTap(parseInt(t.getAttribute('data-s'), 10), parseInt(t.getAttribute('data-f'), 10));
                });
                svg.addEventListener('keydown', function (e) {
                    if (playing) return;
                    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
                    var t = e.target;
                    if (!t || !t.classList || !t.classList.contains('caged-dot')) return;
                    e.preventDefault();
                    dotTap(parseInt(t.getAttribute('data-s'), 10), parseInt(t.getAttribute('data-f'), 10));
                });

                rootSel.value = String(rootPc);
                typeSel.value = typeId;
                labelSel.value = labelVal;
                var savedBpm = parseInt(saved.bpm, 10);
                if (!isNaN(savedBpm)) bpmIn.value = String(Math.max(30, Math.min(200, savedBpm)));
                bpmIn.value = String(bpm());
                loopChk.checked = loopVal;

                rootSel.addEventListener('change', function () {
                    rootSel.blur();
                    rootPc = parseInt(rootSel.value, 10) || 0;
                    rebuild(true);
                });
                typeSel.addEventListener('change', function () {
                    typeSel.blur();
                    typeId = TYPES[typeSel.value] ? typeSel.value : 'major';
                    rebuild(true);
                });
                labelSel.addEventListener('change', function () {
                    labelSel.blur();
                    paintBoard();
                    saveCaged();
                });
                bpmIn.addEventListener('input', function () {
                    if (bpmIn.value === '') return;
                    saveCaged();
                });
                bpmIn.addEventListener('change', function () {
                    bpmIn.value = String(bpm());
                    saveCaged();
                });
                bindTapBpm(document.getElementById('cgTap'), bpmIn, 30, 200, function () {
                    saveCaged();
                });
                loopChk.addEventListener('change', saveCaged);
                playBtn.addEventListener('click', function () {
                    if (playing) stop(false); else start();
                    playBtn.blur();
                });

                buildShapeButtons();
                syncShapeButtons();
                renderReadout();
                buildBoard();
                seq = buildSeq();
                var w0 = shapeWindow(currentShape(), rootPc);
                nowEl.textContent = '把位框 ' + w0.lo + '–' + w0.hi + ' 品 · 共 ' + seq.length +
                    ' 个音 · 点位置试听或按「跟弹本把位」';

                return {
                    stop: function () { stop(true); }
                };
            })();
            return cagedApi;
        }

        // ===================================================================
        // 录音回放
        // ===================================================================
        var recApi = null;
        function ensureRec() {
            if (recApi) return recApi;
            recApi = (function initRec() {
                var toggleBtn = document.getElementById('recToggle');
                var timeEl = document.getElementById('recTime');
                var maxSel = document.getElementById('recMax');
                var statusEl = document.getElementById('recStatus');
                var slotAEl = document.getElementById('recSlotA');
                var slotBEl = document.getElementById('recSlotB');
                var playABtn = document.getElementById('recPlayA');
                var playBBtn = document.getElementById('recPlayB');
                var playABBtn = document.getElementById('recPlayAB');
                var stopBtn = document.getElementById('recStop');
                var loopChk = document.getElementById('recLoop');
                var listEl = document.getElementById('recList');
                var emptyEl = document.getElementById('recEmpty');
                var clearAllBtn = document.getElementById('recClearAll');
                if (!toggleBtn || !timeEl || !maxSel || !statusEl || !slotAEl || !slotBEl || !playABtn || !playBBtn || !playABBtn || !stopBtn || !loopChk || !listEl || !emptyEl) {
                    return { stop: function () {} };
                }

                var MAX_TAKES = 8;
                var supported = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
                var takes = [];
                var seqNo = 0;
                var slotA = null;
                var slotB = null;
                var recorder = null;
                var stream = null;
                var chunks = [];
                var isRecording = false;
                var finishing = false;
                var recStart = 0;
                var recTimer = null;
                var recAutoTimer = null;
                var audio = null;
                var playQueue = [];
                var playLabels = [];
                var playIdx = 0;
                var playMode = '';
                var playingId = null;
                var switching = false;

                function fmtTime(sec) {
                    sec = Math.max(0, Math.round(sec));
                    var m = Math.floor(sec / 60);
                    var s = sec % 60;
                    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
                }
                function fmtClock(d) {
                    function pad(n) { return n < 10 ? '0' + n : '' + n; }
                    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
                }
                function maxSeconds() {
                    var v = parseInt(maxSel.value, 10);
                    return isNaN(v) ? 30 : v;
                }
                function getTake(id) {
                    for (var i = 0; i < takes.length; i++) if (takes[i].id === id) return takes[i];
                    return null;
                }
                function setStatus(msg) {
                    statusEl.textContent = msg;
                }
                function pickMime() {
                    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
                    var list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
                    for (var i = 0; i < list.length; i++) {
                        try { if (MediaRecorder.isTypeSupported(list[i])) return list[i]; } catch (e) {}
                    }
                    return '';
                }
                function ensureAudio() {
                    if (audio) return audio;
                    audio = new Audio();
                    audio.preload = 'auto';
                    audio.volume = Math.max(0, Math.min(1, masterLevel()));
                    audio.addEventListener('ended', onAudioEnded);
                    onMasterChange(function (level) {
                        if (audio) audio.volume = Math.max(0, Math.min(1, level));
                    });
                    return audio;
                }
                function updateRecTime() {
                    if (!isRecording) return;
                    var elapsed = (Date.now() - recStart) / 1000;
                    timeEl.textContent = fmtTime(elapsed);
                    if (elapsed >= maxSeconds()) stopRecording();
                }
                function updateButtons() {
                    playABtn.disabled = !getTake(slotA) || isRecording;
                    playBBtn.disabled = !getTake(slotB) || isRecording;
                    playABBtn.disabled = !getTake(slotA) || !getTake(slotB) || isRecording;
                    stopBtn.disabled = !playingId;
                    if (clearAllBtn) clearAllBtn.disabled = isRecording || !takes.length;
                    if (playingId === slotA && slotA) {
                        playABtn.classList.add('is-playing');
                    } else playABtn.classList.remove('is-playing');
                    if (playingId === slotB && slotB) {
                        playBBtn.classList.add('is-playing');
                    } else playBBtn.classList.remove('is-playing');
                    playABBtn.classList.toggle('is-playing', playMode === 'ab' && !!playingId);
                }
                function renderSlots() {
                    var ta = getTake(slotA);
                    var tb = getTake(slotB);
                    slotAEl.classList.toggle('is-set', !!ta);
                    slotBEl.classList.toggle('is-set', !!tb);
                    slotAEl.innerHTML = '<b>A</b><span>' + (ta ? '第 ' + ta.n + ' 条 · ' + fmtTime(ta.dur) : '未选择') + '</span>';
                    slotBEl.innerHTML = '<b>B</b><span>' + (tb ? '第 ' + tb.n + ' 条 · ' + fmtTime(tb.dur) : '未选择') + '</span>';
                }
                function renderList() {
                    if (!takes.length) {
                        listEl.innerHTML = '';
                        emptyEl.hidden = false;
                        updateButtons();
                        return;
                    }
                    emptyEl.hidden = true;
                    listEl.innerHTML = takes.map(function (t) {
                        var isA = t.id === slotA;
                        var isB = t.id === slotB;
                        var on = t.id === playingId;
                        return '<li class="rec-item' + (isA ? ' is-a' : '') + (isB ? ' is-b' : '') + (on ? ' is-playing' : '') + '" data-id="' + t.id + '">' +
                            '<div class="rec-item-main"><b>第 ' + t.n + ' 条</b>' +
                            '<span class="rec-item-meta">' + fmtTime(t.dur) + ' · ' + fmtClock(t.time) + '</span>' +
                            (isA ? '<span class="rec-badge">A</span>' : '') + (isB ? '<span class="rec-badge">B</span>' : '') +
                            '</div>' +
                            '<div class="rec-item-actions">' +
                            '<button type="button" class="w-btn rec-act" data-act="play">' + (on ? '■ 停止' : '▶ 播放') + '</button>' +
                            '<button type="button" class="w-btn rec-act" data-act="a">设为 A</button>' +
                            '<button type="button" class="w-btn rec-act" data-act="b">设为 B</button>' +
                            '<button type="button" class="w-clear rec-act" data-act="del">删除</button>' +
                            '</div></li>';
                    }).join('');
                    updateButtons();
                }
                function refreshAll() {
                    renderSlots();
                    renderList();
                }

                function stopPlayback(silent) {
                    if (audio) {
                        switching = true;
                        try { audio.pause(); } catch (e) {}
                        try { audio.currentTime = 0; } catch (e) {}
                        switching = false;
                    }
                    playQueue = [];
                    playLabels = [];
                    playIdx = 0;
                    playMode = '';
                    playingId = null;
                    renderList();
                    updateButtons();
                    if (!silent) setStatus(isRecording ? '录音中…' : '已停止播放');
                }
                function playCurrentQueue() {
                    var a = ensureAudio();
                    var id = playQueue[playIdx];
                    var t = getTake(id);
                    if (!t) { stopPlayback(); return; }
                    playingId = id;
                    a.src = t.url;
                    try { a.currentTime = 0; } catch (e) {}
                    var label = playLabels[playIdx] ? playLabels[playIdx] + ' · ' : '';
                    setStatus('正在播放 ' + label + '第 ' + t.n + ' 条 · ' + fmtTime(t.dur));
                    renderList();
                    var p = a.play();
                    if (p && p.catch) p.catch(function (err) {
                        setStatus('播放失败：' + ((err && err.message) || '浏览器阻止了播放'));
                        stopPlayback(true);
                    });
                }
                function playTake(id, label) {
                    if (isRecording) return;
                    stopPlayback(true);
                    playQueue = [id];
                    playLabels = [label || ''];
                    playIdx = 0;
                    playMode = 'single';
                    playCurrentQueue();
                }
                function playAB() {
                    if (isRecording) return;
                    if (!getTake(slotA) || !getTake(slotB)) return;
                    stopPlayback(true);
                    playQueue = [slotA, slotB];
                    playLabels = ['A', 'B'];
                    playIdx = 0;
                    playMode = 'ab';
                    playCurrentQueue();
                }
                function onAudioEnded() {
                    if (switching) return;
                    if (playMode === 'ab') {
                        if (playIdx + 1 < playQueue.length) {
                            playIdx++;
                            playCurrentQueue();
                        } else if (loopChk.checked) {
                            playIdx = 0;
                            playCurrentQueue();
                        } else {
                            stopPlayback();
                        }
                    } else if (playMode === 'single') {
                        if (loopChk.checked) {
                            try { audio.currentTime = 0; } catch (e) {}
                            var p = audio.play();
                            if (p && p.catch) p.catch(function () { stopPlayback(); });
                        } else {
                            stopPlayback();
                        }
                    }
                }

                function releaseStream() {
                    if (stream) {
                        try { stream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (e) {}
                    }
                    stream = null;
                    recorder = null;
                }
                function finishRecording() {
                    if (finishing) return;
                    finishing = true;
                    isRecording = false;
                    if (recTimer) { clearInterval(recTimer); recTimer = null; }
                    if (recAutoTimer) { clearTimeout(recAutoTimer); recAutoTimer = null; }
                    maxSel.disabled = false;
                    timeEl.classList.remove('is-rec');
                    toggleBtn.textContent = '● 开始录音';
                    toggleBtn.classList.remove('is-recording');
                    toggleBtn.disabled = false;
                    var dur = Math.max(0.1, (Date.now() - recStart) / 1000);
                    var type = (recorder && recorder.mimeType) || (chunks[0] && chunks[0].type) || 'audio/webm';
                    var blob = null;
                    try { blob = new Blob(chunks, { type: type }); } catch (e) {}
                    chunks = [];
                    releaseStream();
                    timeEl.textContent = '00:00';
                    if (!blob || !blob.size) {
                        setStatus('这一条没有录到声音，检查麦克风后再试');
                        updateButtons();
                        return;
                    }
                    if (takes.length >= MAX_TAKES) {
                        var old = takes.pop();
                        if (slotA === old.id) slotA = null;
                        if (slotB === old.id) slotB = null;
                        try { URL.revokeObjectURL(old.url); } catch (e) {}
                    }
                    var take = {
                        id: 't' + (++seqNo),
                        n: seqNo,
                        url: URL.createObjectURL(blob),
                        dur: dur,
                        time: new Date()
                    };
                    takes.unshift(take);
                    if (!slotA) slotA = take.id;
                    else slotB = take.id;
                    refreshAll();
                    setStatus('已保存第 ' + take.n + ' 条（' + fmtTime(dur) + '）· 点条目回放，或设为 A / B 对比');
                }
                function startRecording() {
                    if (isRecording) return;
                    if (!supported) {
                        setStatus('当前浏览器不支持网页录音（需要麦克风和 MediaRecorder）');
                        return;
                    }
                    stopPlayback(true);
                    toggleBtn.disabled = true;
                    setStatus('正在请求麦克风权限…');
                    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (st) {
                        stream = st;
                        chunks = [];
                        var mime = pickMime();
                        try {
                            recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
                        } catch (e) {
                            try { recorder = new MediaRecorder(stream); } catch (e2) {
                                releaseStream();
                                toggleBtn.disabled = false;
                                setStatus('无法初始化录音：' + ((e2 && e2.message) || '浏览器不支持'));
                                return;
                            }
                        }
                        recorder.ondataavailable = function (e) {
                            if (e.data && e.data.size) chunks.push(e.data);
                        };
                        recorder.onerror = function () {
                            chunks = [];
                            finishRecording();
                            setStatus('录音出错，已停止');
                        };
                        recorder.onstop = function () { finishRecording(); };
                        recStart = Date.now();
                        finishing = false;
                        try { recorder.start(); } catch (e3) {
                            releaseStream();
                            toggleBtn.disabled = false;
                            setStatus('无法开始录音：' + ((e3 && e3.message) || '未知错误'));
                            return;
                        }
                        isRecording = true;
                        toggleBtn.disabled = false;
                        toggleBtn.textContent = '■ 停止录音';
                        toggleBtn.classList.add('is-recording');
                        maxSel.disabled = true;
                        timeEl.classList.add('is-rec');
                        timeEl.textContent = '00:00';
                        setStatus('录音中… 最长 ' + maxSeconds() + ' 秒，点「停止录音」结束');
                        recTimer = setInterval(updateRecTime, 200);
                        recAutoTimer = setTimeout(function () {
                            if (isRecording) stopRecording();
                        }, maxSeconds() * 1000);
                        updateButtons();
                    }).catch(function (err) {
                        toggleBtn.disabled = false;
                        var name = err && err.name;
                        if (name === 'NotAllowedError' || name === 'SecurityError') {
                            setStatus('麦克风权限被拒绝：请在地址栏允许麦克风后重试');
                        } else if (name === 'NotFoundError') {
                            setStatus('没有找到可用的麦克风');
                        } else {
                            setStatus('无法打开麦克风：' + ((err && err.message) || '请检查权限和连接'));
                        }
                    });
                }
                function stopRecording() {
                    if (!recorder || !isRecording) return;
                    isRecording = false;
                    toggleBtn.disabled = true;
                    try { recorder.stop(); } catch (e) { finishRecording(); }
                }
                function deleteTake(id) {
                    if (isRecording) return;
                    if (playingId === id) stopPlayback(true);
                    var keep = [];
                    takes.forEach(function (t) {
                        if (t.id === id) {
                            try { URL.revokeObjectURL(t.url); } catch (e) {}
                        } else keep.push(t);
                    });
                    takes = keep;
                    if (slotA === id) slotA = null;
                    if (slotB === id) slotB = null;
                    refreshAll();
                    setStatus('已删除这一条');
                }
                function clearAll() {
                    if (isRecording) return;
                    stopPlayback(true);
                    takes.forEach(function (t) {
                        try { URL.revokeObjectURL(t.url); } catch (e) {}
                    });
                    takes = [];
                    slotA = null;
                    slotB = null;
                    refreshAll();
                    setStatus('已清空全部录音');
                }

                toggleBtn.addEventListener('click', function () {
                    if (isRecording) stopRecording();
                    else startRecording();
                });
                playABtn.addEventListener('click', function () {
                    if (!getTake(slotA)) return;
                    if (playingId === slotA && playMode === 'single') stopPlayback();
                    else playTake(slotA, 'A');
                });
                playBBtn.addEventListener('click', function () {
                    if (!getTake(slotB)) return;
                    if (playingId === slotB && playMode === 'single') stopPlayback();
                    else playTake(slotB, 'B');
                });
                playABBtn.addEventListener('click', function () {
                    if (playMode === 'ab' && playingId) stopPlayback();
                    else playAB();
                });
                stopBtn.addEventListener('click', function () { stopPlayback(); });
                if (clearAllBtn) clearAllBtn.addEventListener('click', clearAll);
                listEl.addEventListener('click', function (e) {
                    var btn = e.target && e.target.closest ? e.target.closest('button') : null;
                    if (!btn) return;
                    var li = btn.closest('.rec-item');
                    var id = li && li.dataset.id;
                    if (!id) return;
                    var act = btn.dataset.act;
                    if (act === 'play') {
                        if (playingId === id && playMode === 'single') stopPlayback();
                        else playTake(id);
                    } else if (act === 'a') {
                        if (isRecording) return;
                        slotA = id;
                        refreshAll();
                        setStatus('第 ' + getTake(id).n + ' 条已设为 A');
                    } else if (act === 'b') {
                        if (isRecording) return;
                        slotB = id;
                        refreshAll();
                        setStatus('第 ' + getTake(id).n + ' 条已设为 B');
                    } else if (act === 'del') {
                        deleteTake(id);
                    }
                });
                maxSel.addEventListener('change', function () {
                    setStatus(isRecording ? '' : '最长录音时长设为 ' + maxSeconds() + ' 秒');
                });
                window.addEventListener('beforeunload', function () {
                    takes.forEach(function (t) { try { URL.revokeObjectURL(t.url); } catch (e) {} });
                });

                if (!supported) {
                    toggleBtn.disabled = true;
                    setStatus('当前浏览器不支持网页录音，请用新版 Chrome / Edge / Safari');
                } else if (!window.isSecureContext) {
                    setStatus('当前页面不是 HTTPS / localhost，浏览器可能不允许使用麦克风');
                }
                refreshAll();
                return {
                    stop: function () {
                        if (isRecording) stopRecording();
                        stopPlayback(true);
                    }
                };
            })();
            return recApi;
        }

        // ===================================================================
        // A-B 播放器（本地音频）：MP3/M4A 上传/拖入、列表播放、A-B 循环
        // ===================================================================
        var playerApi = null;

        function ensurePlayer() {
            if (playerApi) return playerApi;
            playerApi = (function initPlayer() {
                var card = document.getElementById('playerCard');
                var fileInput = document.getElementById('plFile');
                var clearListBtn = document.getElementById('plClearList');
                var msgEl = document.getElementById('plMsg');
                var titleEl = document.getElementById('plTitle');
                var subEl = document.getElementById('plSub');
                var curEl = document.getElementById('plCur');
                var durEl = document.getElementById('plDur');
                var fillEl = document.getElementById('plFill');
                var abBand = document.getElementById('plAbBand');
                var seek = document.getElementById('plSeek');
                var prevBtn = document.getElementById('plPrev');
                var playBtn = document.getElementById('plPlay');
                var nextBtn = document.getElementById('plNext');
                var rateSel = document.getElementById('plRate');
                var listLoopChk = document.getElementById('plListLoop');
                var setABtn = document.getElementById('plSetA');
                var setBBtn = document.getElementById('plSetB');
                var abLoopChk = document.getElementById('plABLoop');
                var abInfo = document.getElementById('plAbInfo');
                var clearABBtn = document.getElementById('plClearAB');
                var aMinus = document.getElementById('plAminus');
                var aPlus = document.getElementById('plAplus');
                var bMinus = document.getElementById('plBminus');
                var bPlus = document.getElementById('plBplus');
                var listEl = document.getElementById('plList');
                var emptyEl = document.getElementById('plEmpty');
                if (!card || !fileInput || !playBtn || !seek || !listEl) {
                    return { stop: function () {} };
                }

                var AB_KEY = 'bxd.player.ab.v1';
                var tracks = [];
                var currentId = null;
                var seqNo = 0;
                var audio = null;
                var rafId = 0;
                var abA = null;
                var abB = null;
                var abLoop = false;
                var seekHeld = false;
                var abStore = {};

                try {
                    var storedAb = JSON.parse(localStorage.getItem(AB_KEY) || '{}');
                    if (storedAb && typeof storedAb === 'object' && !Array.isArray(storedAb)) abStore = storedAb;
                } catch (e) { abStore = {}; }

                function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

                function validPoint(v) {
                    return typeof v === 'number' && isFinite(v) && v >= 0 ? v : null;
                }

                function saveAbStore() {
                    var keys = Object.keys(abStore);
                    if (keys.length > 120) {
                        keys.slice(0, keys.length - 120).forEach(function (k) { delete abStore[k]; });
                    }
                    try { localStorage.setItem(AB_KEY, JSON.stringify(abStore)); } catch (e) {}
                }

                function fingerprint(file) {
                    return (file.name || '') + '|' + (file.size || 0) + '|' + (file.lastModified || 0);
                }

                function isAudioFile(file) {
                    var name = (file && file.name ? file.name : '').toLowerCase();
                    if (/\.(mp3|m4a|aac|wav|ogg|oga|flac|opus|weba)$/.test(name)) return true;
                    return !!(file && file.type && file.type.indexOf('audio/') === 0);
                }

                function escapeHtml(str) {
                    return String(str).replace(/[&<>"']/g, function (ch) {
                        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
                    });
                }

                function fmtSize(bytes) {
                    var n = Number(bytes) || 0;
                    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
                    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
                    if (n >= 1024) return Math.round(n / 1024) + ' KB';
                    return n + ' B';
                }

                function fmtClock(sec, tenth) {
                    if (typeof sec !== 'number' || !isFinite(sec) || sec < 0) sec = 0;
                    var m = Math.floor(sec / 60);
                    var s = sec - m * 60;
                    var mStr = (m < 10 ? '0' : '') + m;
                    if (tenth) {
                        var tx = (Math.floor(s * 10 + 1e-6) / 10).toFixed(1);
                        if (parseFloat(tx) < 10) tx = '0' + tx;
                        return mStr + ':' + tx;
                    }
                    var si = Math.floor(s + 1e-6);
                    return mStr + ':' + (si < 10 ? '0' : '') + si;
                }

                function setMsg(text, warn) {
                    if (!msgEl) return;
                    msgEl.textContent = text || '';
                    msgEl.classList.toggle('is-warn', !!warn);
                }

                function getTrack(id) {
                    for (var i = 0; i < tracks.length; i++) {
                        if (tracks[i].id === id) return tracks[i];
                    }
                    return null;
                }

                function currentTrack() {
                    return currentId ? getTrack(currentId) : null;
                }

                function currentDuration() {
                    var tr = currentTrack();
                    if (tr && tr.dur > 0) return tr.dur;
                    if (audio && isFinite(audio.duration) && audio.duration > 0) return audio.duration;
                    return 0;
                }

                function saveAbForTrack() {
                    var tr = currentTrack();
                    if (!tr) return;
                    tr.abA = abA;
                    tr.abB = abB;
                    if (abA == null && abB == null) {
                        delete abStore[tr.key];
                    } else {
                        abStore[tr.key] = { a: abA, b: abB };
                    }
                    saveAbStore();
                }

                function updateAbUi() {
                    var tr = currentTrack();
                    var has = !!tr;
                    var hasBoth = has && abA != null && abB != null && abB > abA + 0.1;
                    if (!hasBoth) {
                        abLoop = false;
                        abLoopChk.checked = false;
                    }
                    abLoopChk.disabled = !hasBoth;
                    clearABBtn.disabled = !has || (abA == null && abB == null);
                    aMinus.disabled = aPlus.disabled = !has || abA == null;
                    bMinus.disabled = bPlus.disabled = !has || abB == null;
                    abInfo.textContent = 'A ' + (has && abA != null ? fmtClock(abA, true) : '—') +
                        ' · B ' + (has && abB != null ? fmtClock(abB, true) : '—');
                    var dur = currentDuration();
                    if (hasBoth && dur > 0) {
                        var left = clamp(abA / dur * 100, 0, 100);
                        var right = clamp(abB / dur * 100, 0, 100);
                        abBand.hidden = false;
                        abBand.style.left = left + '%';
                        abBand.style.width = Math.max(0, right - left) + '%';
                    } else {
                        abBand.hidden = true;
                    }
                }

                function updateUi() {
                    var tr = currentTrack();
                    var has = !!tr;
                    var playing = !!(audio && audio.src && !audio.paused && !audio.ended);
                    playBtn.textContent = playing ? '■ 暂停' : '▶ 播放';
                    playBtn.classList.toggle('is-playing', playing);
                    prevBtn.disabled = tracks.length < 2;
                    nextBtn.disabled = tracks.length < 2;
                    setABtn.disabled = !has;
                    setBBtn.disabled = !has;
                    if (clearListBtn) clearListBtn.disabled = !tracks.length;
                    seek.disabled = !has;
                    if (!has) {
                        if (titleEl) titleEl.textContent = '还没有选择音频';
                        if (subEl) subEl.textContent = '本地文件 · 只在本机播放 · 刷新页面后列表清空';
                        curEl.textContent = '00:00';
                        durEl.textContent = '00:00';
                        fillEl.style.width = '0%';
                        seek.value = '0';
                    } else {
                        var idx = tracks.indexOf(tr);
                        if (titleEl) titleEl.textContent = tr.name || '未命名音频';
                        if (subEl) {
                            subEl.textContent = '第 ' + (idx + 1) + ' / ' + tracks.length + ' 首 · ' +
                                fmtSize(tr.size) + (tr.dur > 0 ? ' · ' + fmtClock(tr.dur, false) : ' · 读取时长…');
                        }
                    }
                    updateAbUi();
                }

                function updateTimeUi(t) {
                    var dur = currentDuration();
                    if (typeof t !== 'number' || !isFinite(t) || t < 0) t = 0;
                    curEl.textContent = fmtClock(t, false);
                    durEl.textContent = dur > 0 ? fmtClock(dur, false) : '00:00';
                    var pct = dur > 0 ? clamp(t / dur * 100, 0, 100) : 0;
                    fillEl.style.width = pct.toFixed(2) + '%';
                    if (!seekHeld) seek.value = String(Math.round(pct * 10));
                }

                function renderList() {
                    if (!tracks.length) {
                        listEl.innerHTML = '';
                        if (emptyEl) emptyEl.hidden = false;
                        updateUi();
                        return;
                    }
                    if (emptyEl) emptyEl.hidden = true;
                    var html = '';
                    for (var i = 0; i < tracks.length; i++) {
                        var t = tracks[i];
                        var cur = t.id === currentId;
                        var playing = cur && audio && !audio.paused && !audio.ended;
                        html += '<li class="pl-item' + (cur ? ' is-current' : '') + (playing ? ' is-playing' : '') + '" data-id="' + t.id + '">' +
                            '<button type="button" class="pl-pick" data-act="pick">' +
                            '<span class="pl-pick-title">' + (playing ? '♪ ' : '') + escapeHtml(t.name || '未命名音频') + '</span>' +
                            '<span class="pl-pick-meta">' + (i + 1) + ' · ' +
                            (t.error ? '无法读取' : (t.dur > 0 ? fmtClock(t.dur, false) : '读取中…')) +
                            ' · ' + fmtSize(t.size) + '</span>' +
                            '</button>' +
                            '<button type="button" class="w-clear pl-del" data-act="del">移除</button>' +
                            '</li>';
                    }
                    listEl.innerHTML = html;
                    updateUi();
                }

                function applyRate() {
                    var rate = parseFloat(rateSel.value);
                    if (!isFinite(rate) || rate <= 0) rate = 1;
                    if (!audio) return;
                    try {
                        audio.defaultPlaybackRate = rate;
                        audio.playbackRate = rate;
                        audio.preservesPitch = true;
                        audio.webkitPreservesPitch = true;
                        audio.mozPreservesPitch = true;
                    } catch (e) {}
                }

                function stopRaf() {
                    if (rafId) {
                        cancelAnimationFrame(rafId);
                        rafId = 0;
                    }
                }

                function checkAbLoop() {
                    if (!abLoop || abA == null || abB == null || !audio || audio.paused) return;
                    var t = audio.currentTime || 0;
                    if (t >= abB - 0.02 || t < abA - 0.25) {
                        try { audio.currentTime = abA; } catch (e) {}
                    }
                }

                function rafLoop() {
                    rafId = 0;
                    if (!audio || audio.paused) return;
                    checkAbLoop();
                    updateTimeUi(audio.currentTime || 0);
                    rafId = requestAnimationFrame(rafLoop);
                }

                function startRaf() {
                    if (!rafId && audio && !audio.paused) rafId = requestAnimationFrame(rafLoop);
                }

                function ensureAudio() {
                    if (audio) return audio;
                    audio = new Audio();
                    audio.preload = 'metadata';
                    audio.volume = clamp(masterLevel(), 0, 1);
                    onMasterChange(function (level) {
                        if (audio) audio.volume = clamp(level, 0, 1);
                    });
                    audio.addEventListener('loadedmetadata', function () {
                        var tr = currentTrack();
                        if (tr && isFinite(audio.duration) && audio.duration > 0) {
                            tr.dur = audio.duration;
                            tr.error = false;
                            if (abA != null && abA >= tr.dur) abA = null;
                            if (abB != null && abB > tr.dur) abB = tr.dur;
                            if (abA != null && abB != null && abB <= abA + 0.1) abB = null;
                            saveAbForTrack();
                        }
                        applyRate();
                        updateTimeUi(audio.currentTime || 0);
                        renderList();
                    });
                    audio.addEventListener('timeupdate', function () {
                        checkAbLoop();
                        updateTimeUi(audio.currentTime || 0);
                    });
                    audio.addEventListener('play', function () {
                        updateUi();
                        renderList();
                        startRaf();
                    });
                    audio.addEventListener('pause', function () {
                        stopRaf();
                        updateUi();
                        renderList();
                    });
                    audio.addEventListener('ended', function () {
                        stopRaf();
                        onEnded();
                    });
                    audio.addEventListener('error', function () {
                        var tr = currentTrack();
                        if (tr) tr.error = true;
                        stopRaf();
                        setMsg('无法播放这个文件，可能不是浏览器支持的音频格式', true);
                        renderList();
                    });
                    return audio;
                }

                function selectTrack(id, autoplay) {
                    var tr = getTrack(id);
                    if (!tr) return;
                    if (currentId && currentId !== id) saveAbForTrack();
                    currentId = id;
                    abA = validPoint(tr.abA);
                    abB = validPoint(tr.abB);
                    if (abA != null && abB != null && abB <= abA + 0.1) abB = null;
                    abLoop = false;
                    abLoopChk.checked = false;
                    var a = ensureAudio();
                    a.pause();
                    a.src = tr.url;
                    try { a.load(); } catch (e) {}
                    applyRate();
                    updateTimeUi(0);
                    renderList();
                    setMsg('已载入：' + (tr.name || '音频') + (autoplay ? '' : '；点「播放」开始'));
                    if (autoplay) play();
                }

                function play() {
                    var tr = currentTrack();
                    if (!tr) {
                        if (tracks.length) {
                            selectTrack(tracks[0].id, true);
                        } else {
                            setMsg('请先选择或拖入音频文件', true);
                        }
                        return;
                    }
                    var a = ensureAudio();
                    if (!a.src) {
                        a.src = tr.url;
                        try { a.load(); } catch (e) {}
                    }
                    applyRate();
                    if (abLoop && abA != null && abB != null) {
                        var t = a.currentTime || 0;
                        if (t < abA - 0.25 || t >= abB - 0.02) {
                            try { a.currentTime = abA; } catch (e) {}
                        }
                    }
                    var p = a.play();
                    if (p && p.catch) {
                        p.catch(function (err) {
                            if (err && err.name === 'NotAllowedError') {
                                setMsg('浏览器阻止了播放，请再点一次「播放」', true);
                            } else {
                                setMsg('播放失败：' + ((err && err.message) || '文件可能不受支持'), true);
                            }
                            updateUi();
                            renderList();
                        });
                    }
                }

                function togglePlay() {
                    if (audio && audio.src && !audio.paused) {
                        audio.pause();
                    } else {
                        play();
                    }
                }

                function stepTrack(delta) {
                    if (!tracks.length) return;
                    var tr = currentTrack();
                    var idx = tr ? tracks.indexOf(tr) : -1;
                    var wasPlaying = !!(audio && audio.src && !audio.paused);
                    var nextIdx = (idx + delta + tracks.length) % tracks.length;
                    selectTrack(tracks[nextIdx].id, wasPlaying);
                }

                function onEnded() {
                    var tr = currentTrack();
                    if (!tr) {
                        updateUi();
                        return;
                    }
                    var idx = tracks.indexOf(tr);
                    var nextIdx = -1;
                    if (listLoopChk.checked) {
                        nextIdx = (idx + 1) % tracks.length;
                    } else if (idx + 1 < tracks.length) {
                        nextIdx = idx + 1;
                    }
                    if (nextIdx >= 0 && tracks[nextIdx]) {
                        if (tracks[nextIdx].id === tr.id) {
                            try { audio.currentTime = 0; } catch (e) {}
                            play();
                        } else {
                            selectTrack(tracks[nextIdx].id, true);
                        }
                    } else {
                        updateUi();
                        renderList();
                        setMsg('播放结束');
                    }
                }

                function probeTrack(track) {
                    var probe = new Audio();
                    var done = false;
                    function finish(ok) {
                        if (done) return;
                        done = true;
                        track.loading = false;
                        if (ok && isFinite(probe.duration) && probe.duration > 0) {
                            track.dur = probe.duration;
                        } else if (!ok) {
                            track.error = true;
                        }
                        if (track.dur > 0) {
                            if (track.abA != null && track.abA >= track.dur) track.abA = null;
                            if (track.abB != null && track.abB > track.dur) track.abB = track.dur;
                            if (track.abA != null && track.abB != null && track.abB <= track.abA + 0.1) track.abB = null;
                        }
                        if (track.id === currentId) {
                            if (audio && audio.src === track.url) {
                                updateTimeUi(audio.currentTime || 0);
                            }
                        }
                        renderList();
                        try {
                            probe.removeAttribute('src');
                            probe.load();
                        } catch (e) {}
                    }
                    probe.preload = 'metadata';
                    probe.addEventListener('loadedmetadata', function () { finish(true); });
                    probe.addEventListener('error', function () { finish(false); });
                    probe.src = track.url;
                    try { probe.load(); } catch (e) { finish(false); }
                }

                function addFiles(fileList) {
                    var arr = Array.prototype.slice.call(fileList || []);
                    if (!arr.length) return;
                    var added = [];
                    var rejected = [];
                    arr.forEach(function (file) {
                        if (!isAudioFile(file)) {
                            rejected.push(file.name || '文件');
                            return;
                        }
                        var key = fingerprint(file);
                        var saved = abStore[key] && typeof abStore[key] === 'object' ? abStore[key] : {};
                        var track = {
                            id: 'p' + (++seqNo),
                            name: file.name || ('音频 ' + seqNo),
                            file: file,
                            url: URL.createObjectURL(file),
                            dur: 0,
                            size: file.size || 0,
                            key: key,
                            abA: validPoint(saved.a),
                            abB: validPoint(saved.b),
                            error: false,
                            loading: true
                        };
                        if (track.abA != null && track.abB != null && track.abB <= track.abA + 0.1) track.abB = null;
                        tracks.push(track);
                        added.push(track);
                    });
                    var notice = '';
                    var noticeWarn = false;
                    if (rejected.length) {
                        notice = '已跳过不支持的文件：' + rejected.slice(0, 3).join('、') + (rejected.length > 3 ? '…' : '');
                        noticeWarn = true;
                    } else if (added.length) {
                        notice = '已加入 ' + added.length + ' 首音频' + (tracks.length > added.length ? '，列表共 ' + tracks.length + ' 首' : '');
                    }
                    added.forEach(probeTrack);
                    if (!currentId && tracks.length) {
                        selectTrack(tracks[0].id, false);
                    } else {
                        renderList();
                    }
                    if (notice) setMsg(notice, noticeWarn);
                }

                function removeTrack(id) {
                    var tr = getTrack(id);
                    if (!tr) return;
                    var wasCurrent = id === currentId;
                    var wasPlaying = !!(audio && audio.src && !audio.paused);
                    if (wasCurrent) saveAbForTrack();
                    if (wasCurrent && audio) audio.pause();
                    var idx = tracks.indexOf(tr);
                    tracks.splice(idx, 1);
                    try { URL.revokeObjectURL(tr.url); } catch (e) {}
                    if (wasCurrent) {
                        currentId = null;
                        abA = null;
                        abB = null;
                        abLoop = false;
                        abLoopChk.checked = false;
                        if (audio) {
                            try {
                                audio.removeAttribute('src');
                                audio.load();
                            } catch (e) {}
                        }
                        if (tracks.length) {
                            selectTrack(tracks[Math.min(idx, tracks.length - 1)].id, wasPlaying);
                        } else {
                            renderList();
                            updateTimeUi(0);
                        }
                    } else {
                        renderList();
                    }
                    setMsg(tracks.length ? '已移除：' + (tr.name || '音频') : '列表已清空');
                }

                function clearAll() {
                    if (!tracks.length) return;
                    if (audio) {
                        audio.pause();
                        try {
                            audio.removeAttribute('src');
                            audio.load();
                        } catch (e) {}
                    }
                    tracks.forEach(function (t) {
                        try { URL.revokeObjectURL(t.url); } catch (e) {}
                    });
                    tracks = [];
                    currentId = null;
                    abA = null;
                    abB = null;
                    abLoop = false;
                    abLoopChk.checked = false;
                    renderList();
                    updateTimeUi(0);
                    setMsg('列表已清空');
                }

                function setPointAtCurrent(which) {
                    var tr = currentTrack();
                    if (!tr || !audio) return;
                    var t = audio.currentTime || 0;
                    if (which === 'a') {
                        if (abB != null && t >= abB - 0.25) {
                            setMsg('A 点需要设在 B 点前面；请先调整 B 点或把进度往前拖', true);
                            return;
                        }
                        abA = Math.round(Math.max(0, t) * 100) / 100;
                        if (abB != null && abB - abA < 0.2) abB = null;
                        if (abB == null) abLoop = false;
                        saveAbForTrack();
                        setMsg('已设 A 点：' + fmtClock(abA, true) + (abB != null ? '；再设 B 点后会自动开启 A-B 循环' : ''));
                    } else {
                        var autoA = abA == null;
                        if (autoA) abA = 0;
                        if (t <= abA + 0.2) {
                            setMsg('B 点需要在 A 点之后；把播放位置往后拖一点再设 B 点', true);
                            return;
                        }
                        abB = Math.round(Math.min(t, tr.dur > 0 ? tr.dur : t) * 100) / 100;
                        abLoop = true;
                        abLoopChk.checked = true;
                        saveAbForTrack();
                        setMsg((autoA ? 'A 点自动设为 00:00.0；' : '') + '已设 B 点：' + fmtClock(abB, true) + '，A-B 循环已开启');
                    }
                    updateUi();
                }

                function nudgePoint(which, delta) {
                    var tr = currentTrack();
                    if (!tr) return;
                    var maxDur = currentDuration();
                    if (which === 'a') {
                        if (abA == null) return;
                        var na = Math.max(0, abA + delta);
                        if (abB != null && na >= abB - 0.2) na = Math.max(0, abB - 0.2);
                        abA = Math.round(na * 100) / 100;
                    } else {
                        if (abB == null) return;
                        var nb = abB + delta;
                        if (maxDur > 0) nb = Math.min(maxDur, nb);
                        if (abA != null && nb <= abA + 0.2) nb = maxDur > 0 ? Math.min(maxDur, abA + 0.2) : abA + 0.2;
                        nb = Math.max(0, nb);
                        abB = Math.round(nb * 100) / 100;
                    }
                    saveAbForTrack();
                    updateUi();
                    setMsg((which === 'a' ? 'A' : 'B') + ' 点已微调到 ' + fmtClock(which === 'a' ? abA : abB, true));
                }

                function clearAB() {
                    abA = null;
                    abB = null;
                    abLoop = false;
                    abLoopChk.checked = false;
                    saveAbForTrack();
                    updateUi();
                    setMsg('已清除 A/B 点');
                }

                function toggleAbLoop() {
                    if (abA == null || abB == null || abB <= abA + 0.1) {
                        setMsg('先设好 A 点和 B 点，再开启 A-B 循环', true);
                        return;
                    }
                    abLoop = !abLoop;
                    abLoopChk.checked = abLoop;
                    setMsg(abLoop ? ('A-B 循环已开启：' + fmtClock(abA, true) + ' → ' + fmtClock(abB, true)) : 'A-B 循环已关闭');
                }

                // 初始读取本机偏好
                var savedPrefs = WState.get('player') || {};
                if (savedPrefs && typeof savedPrefs === 'object') {
                    if (typeof savedPrefs.rate === 'string' && rateSel.querySelector('option[value="' + savedPrefs.rate + '"]')) {
                        rateSel.value = savedPrefs.rate;
                    }
                    if (savedPrefs.listLoop === false) listLoopChk.checked = false;
                }
                function savePrefs() {
                    WState.set('player', { rate: rateSel.value, listLoop: !!listLoopChk.checked });
                }

                // ===== 事件绑定 =====
                fileInput.addEventListener('change', function () {
                    addFiles(fileInput.files);
                    fileInput.value = '';
                });
                if (clearListBtn) clearListBtn.addEventListener('click', clearAll);
                playBtn.addEventListener('click', togglePlay);
                prevBtn.addEventListener('click', function () { stepTrack(-1); });
                nextBtn.addEventListener('click', function () { stepTrack(1); });
                rateSel.addEventListener('change', function () {
                    applyRate();
                    savePrefs();
                    setMsg('播放速度：' + rateSel.value + '×');
                });
                listLoopChk.addEventListener('change', savePrefs);

                setABtn.addEventListener('click', function () { setPointAtCurrent('a'); setABtn.blur(); });
                setBBtn.addEventListener('click', function () { setPointAtCurrent('b'); setBBtn.blur(); });
                abLoopChk.addEventListener('change', function () {
                    if (abLoopChk.checked && (abA == null || abB == null || abB <= abA + 0.1)) {
                        abLoopChk.checked = false;
                        abLoop = false;
                        setMsg('先设好 A 点和 B 点，再开启 A-B 循环', true);
                        return;
                    }
                    abLoop = abLoopChk.checked;
                    setMsg(abLoop ? ('A-B 循环已开启：' + fmtClock(abA, true) + ' → ' + fmtClock(abB, true)) : 'A-B 循环已关闭');
                });
                clearABBtn.addEventListener('click', clearAB);
                aMinus.addEventListener('click', function () { nudgePoint('a', -0.5); aMinus.blur(); });
                aPlus.addEventListener('click', function () { nudgePoint('a', 0.5); aPlus.blur(); });
                bMinus.addEventListener('click', function () { nudgePoint('b', -0.5); bMinus.blur(); });
                bPlus.addEventListener('click', function () { nudgePoint('b', 0.5); bPlus.blur(); });

                seek.addEventListener('pointerdown', function () { seekHeld = true; });
                window.addEventListener('pointerup', function () { seekHeld = false; });
                window.addEventListener('pointercancel', function () { seekHeld = false; });
                seek.addEventListener('input', function () {
                    var tr = currentTrack();
                    if (!tr || !audio) return;
                    var dur = currentDuration();
                    if (!dur) return;
                    var t = (parseFloat(seek.value) || 0) / 1000 * dur;
                    if (abLoop && abA != null && abB != null) {
                        if (t < abA) t = abA;
                        else if (t >= abB) t = Math.max(abA, abB - 0.05);
                    }
                    try { audio.currentTime = t; } catch (e) {}
                    updateTimeUi(t);
                });
                seek.addEventListener('change', function () {
                    seekHeld = false;
                    var tr = currentTrack();
                    if (!tr || !audio) return;
                    var dur = currentDuration();
                    if (!dur) return;
                    var t = (parseFloat(seek.value) || 0) / 1000 * dur;
                    if (abLoop && abA != null && abB != null) {
                        if (t < abA) t = abA;
                        else if (t >= abB) t = Math.max(abA, abB - 0.05);
                    }
                    try { audio.currentTime = t; } catch (e) {}
                    updateTimeUi(t);
                });

                listEl.addEventListener('click', function (e) {
                    var target = e.target;
                    var btn = target && target.closest ? target.closest('[data-act]') : null;
                    if (!btn) return;
                    var li = btn.closest('.pl-item');
                    var id = li && li.getAttribute('data-id');
                    if (!id) return;
                    if (btn.getAttribute('data-act') === 'del') {
                        removeTrack(id);
                        return;
                    }
                    if (id === currentId) {
                        togglePlay();
                    } else {
                        selectTrack(id, true);
                    }
                });

                // 拖入文件
                ['dragenter', 'dragover'].forEach(function (evt) {
                    card.addEventListener(evt, function (e) {
                        if (!e.dataTransfer) return;
                        e.preventDefault();
                        try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
                        card.classList.add('is-dragover');
                    });
                });
                card.addEventListener('dragleave', function (e) {
                    if (!e.relatedTarget || !card.contains(e.relatedTarget)) card.classList.remove('is-dragover');
                });
                card.addEventListener('drop', function (e) {
                    e.preventDefault();
                    card.classList.remove('is-dragover');
                    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
                        addFiles(e.dataTransfer.files);
                    }
                });

                // 面板内快捷键：A 设 A，B 设 B，L 开关 A-B（空格由底部全局监听处理）
                document.addEventListener('keydown', function (e) {
                    if (typeof currentPanel === 'undefined' || currentPanel !== 'player') return;
                    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
                    var t = e.target;
                    if (t && t.closest && t.closest('input, textarea, select, button, a, summary, [contenteditable="true"]')) return;
                    var k = (e.key || '').toLowerCase();
                    if (k === 'a') {
                        e.preventDefault();
                        setPointAtCurrent('a');
                    } else if (k === 'b') {
                        e.preventDefault();
                        setPointAtCurrent('b');
                    } else if (k === 'l') {
                        e.preventDefault();
                        toggleAbLoop();
                    }
                });

                window.addEventListener('beforeunload', function () {
                    tracks.forEach(function (t) {
                        try { URL.revokeObjectURL(t.url); } catch (e) {}
                    });
                });

                renderList();
                updateUi();

                return {
                    stop: function () {
                        stopRaf();
                        if (audio && !audio.paused) audio.pause();
                        updateUi();
                        renderList();
                    }
                };
            })();
            return playerApi;
        }

        // 把各工具卡底部的长说明收进「说明」折叠条
        (function initHintCollapse() {
            var hints = document.querySelectorAll('.widget-card > .widget-hint');
            Array.prototype.forEach.call(hints, function (p) {
                var box = document.createElement('details');
                box.className = 'widget-hint-box';
                var sum = document.createElement('summary');
                sum.textContent = '说明';
                p.parentNode.insertBefore(box, p);
                box.appendChild(sum);
                box.appendChild(p);
            });
        })();

        // 左侧工具导航：切换右侧面板（默认鼓机）
        // ===================================================================
        var railItems = document.querySelectorAll('.widget-rail .rail-item');
        var railGroupBlocks = document.querySelectorAll('.widget-rail .rail-group-block');
        var groupChips = document.querySelectorAll('.rail-mobile-groups .rail-group-chip');
        var PANELS = {
            drums: 'drumCard',
            metro: 'metroCard',
            scaleTrain: 'scaleTrainCard',
            caged: 'cagedCard',
            staff: 'staffCard',
            fret: 'fretCard',
            ear: 'earCard',
            interval: 'intervalCard',
            circle: 'circleCard',
            chord: 'chordCard',
            keyboard: 'keyboardCard',
            scale: 'scaleCard',
            prog: 'progCard',
            tab: 'tabCard',
            tuner: 'tunerCard',
            rec: 'recCard',
            player: 'playerCard'
        };
        var PANEL_GROUP = {
            drums: 'practice',
            metro: 'practice',
            scaleTrain: 'practice',
            caged: 'practice',
            staff: 'practice',
            fret: 'practice',
            ear: 'practice',
            interval: 'theory',
            circle: 'theory',
            chord: 'theory',
            keyboard: 'theory',
            scale: 'theory',
            prog: 'theory',
            tab: 'utility',
            tuner: 'utility',
            rec: 'utility',
            player: 'utility'
        };
        var currentPanel = 'drums';
        var activeGroup = 'practice';

        // 重型工具按需初始化：没点开的模块不建 DOM、不绑事件、不加载引擎
        var ENSURE_PANEL = {
            metro: ensureMetro,
            interval: ensureInterval,
            tuner: ensureTuner,
            circle: ensureCircle,
            chord: ensureChords,
            keyboard: ensureKeyboard,
            prog: ensureProg,
            fret: ensureFret,
            ear: ensureEar,
            scale: ensureScale,
            scaleTrain: ensureScaleTrain,
            caged: ensureCaged,
            staff: ensureStaff,
            tab: ensureTab,
            rec: ensureRec,
            player: ensurePlayer
        };

        // ===== 常用工具收藏与最近使用 =====
        var favs = WState.get('favs');
        if (!Array.isArray(favs)) favs = [];
        favs = favs.filter(function (p) { return !!PANELS[p]; });
        var recentPanels = WState.get('recent');
        if (!Array.isArray(recentPanels)) recentPanels = [];
        recentPanels = recentPanels.filter(function (p) { return !!PANELS[p]; });

        function applyRailOrder() {
            Array.prototype.forEach.call(railGroupBlocks, function (block) {
                var items = Array.prototype.slice.call(block.querySelectorAll('.rail-item'));
                if (!items.length) return;
                var orig = {};
                items.forEach(function (b, i) { orig[b.dataset.panel] = i; });
                items.sort(function (a, b) {
                    var pa = a.dataset.panel, pb = b.dataset.panel;
                    var fa = favs.indexOf(pa), fb = favs.indexOf(pb);
                    var ra = recentPanels.indexOf(pa), rb = recentPanels.indexOf(pb);
                    var sa = fa >= 0 ? fa : (ra >= 0 ? 100 + ra : 1000 + (orig[pa] || 0));
                    var sb = fb >= 0 ? fb : (rb >= 0 ? 100 + rb : 1000 + (orig[pb] || 0));
                    return sa - sb;
                });
                items.forEach(function (b) {
                    b.classList.toggle('is-fav', favs.indexOf(b.dataset.panel) >= 0);
                    block.appendChild(b);
                });
            });
        }

        var pinButtons = {};
        function syncPinButtons() {
            Object.keys(pinButtons).forEach(function (panel) {
                var btn = pinButtons[panel];
                var on = favs.indexOf(panel) >= 0;
                btn.classList.toggle('is-on', on);
                btn.setAttribute('aria-pressed', on ? 'true' : 'false');
                btn.textContent = on ? '★ 已置顶' : '☆ 常用';
                btn.title = on ? '取消置顶（不再排在导航前面）' : '置顶到导航前面，手机端更好找';
            });
            applyRailOrder();
        }

        function initPinButtons() {
            var cardPanels = {};
            Object.keys(PANELS).forEach(function (p) { cardPanels[PANELS[p]] = p; });
            Array.prototype.forEach.call(document.querySelectorAll('.widget-card'), function (card) {
                var panel = cardPanels[card.id];
                if (!panel || panel === 'drums') return;
                var head = card.querySelector('.widget-head');
                if (!head || head.querySelector('.widget-pin')) return;
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'widget-pin';
                btn.dataset.panel = panel;
                btn.addEventListener('click', function () {
                    var i = favs.indexOf(panel);
                    if (i >= 0) favs.splice(i, 1);
                    else favs.push(panel);
                    WState.set('favs', favs.slice());
                    syncPinButtons();
                });
                pinButtons[panel] = btn;
                head.appendChild(btn);
            });
            // 鼓机也允许置顶（虽然默认在练习组第一位，收藏后仍可保持在前）
            var drumCard = document.getElementById('drumCard');
            var drumHead = drumCard && drumCard.querySelector('.widget-head');
            if (drumHead && !drumHead.querySelector('.widget-pin')) {
                var db = document.createElement('button');
                db.type = 'button';
                db.className = 'widget-pin';
                db.dataset.panel = 'drums';
                db.addEventListener('click', function () {
                    var i = favs.indexOf('drums');
                    if (i >= 0) favs.splice(i, 1);
                    else favs.push('drums');
                    WState.set('favs', favs.slice());
                    syncPinButtons();
                });
                pinButtons.drums = db;
                drumHead.appendChild(db);
            }
            syncPinButtons();
        }
        initPinButtons();

        function setActiveGroup(group) {
            activeGroup = group;
            Array.prototype.forEach.call(groupChips, function (chip) {
                var on = chip.dataset.group === group;
                chip.classList.toggle('active', on);
                chip.setAttribute('aria-selected', on ? 'true' : 'false');
            });
            Array.prototype.forEach.call(railGroupBlocks, function (block) {
                block.classList.toggle('is-mobile-active', block.dataset.group === group);
            });
        }

        function scrollActiveRailItem(silent) {
            if (!window.matchMedia || !window.matchMedia('(max-width: 640px)').matches) return;
            var activeRailBtn = null;
            Array.prototype.forEach.call(railItems, function (b) {
                if (b.dataset.panel === currentPanel) activeRailBtn = b;
            });
            if (!activeRailBtn) return;
            var scroller = activeRailBtn.closest ? activeRailBtn.closest('.rail-group-block') : null;
            if (!scroller || !scroller.scrollTo) return;
            var rb = activeRailBtn.getBoundingClientRect();
            var rl = scroller.getBoundingClientRect();
            if (!rb.width && !rb.height) return;
            var targetLeft = scroller.scrollLeft + (rb.left - rl.left) - (scroller.clientWidth - rb.width) / 2;
            try {
                scroller.scrollTo({ left: Math.max(0, targetLeft), behavior: silent ? 'auto' : 'smooth' });
            } catch (e2) {
                scroller.scrollLeft = Math.max(0, targetLeft);
            }
        }

        function showPanel(name, silent) {
            if (!PANELS[name]) name = 'drums';
            currentPanel = name;

            Object.keys(PANELS).forEach(function (k) {
                var panel = document.getElementById(PANELS[k]);
                if (panel) panel.hidden = (k !== name);
            });

            Array.prototype.forEach.call(railItems, function (b) {
                var on = b.dataset.panel === name;
                b.classList.toggle('active', on);
                b.setAttribute('aria-pressed', on ? 'true' : 'false');
            });

            setActiveGroup(PANEL_GROUP[name] || 'practice');
            scrollActiveRailItem(silent);

            // 切走的组件不该继续响（没初始化过的模块不用管）
            if (name !== 'drums' && drumsApi) drumsApi.stop();
            if (name !== 'metro' && metroApi) metroApi.stop();
            if (name !== 'prog' && progApi) progApi.stop();
            if (name !== 'tuner' && tunerApi) tunerApi.stop();
            if (name !== 'scaleTrain' && scaleTrainApi) scaleTrainApi.stop();
            if (name !== 'scale' && scaleApi) scaleApi.stop();
            if (name !== 'caged' && cagedApi) cagedApi.stop();
            if (name !== 'fret' && fretApi) fretApi.stop();
            if (name !== 'staff' && staffApi) staffApi.stop();
            if (name !== 'tab' && tabApi) tabApi.stop();
            if (name !== 'rec' && recApi) recApi.stop();
            if (name !== 'player' && playerApi) playerApi.stop();

            // 第一次点开哪个工具，才初始化哪个模块
            if (ENSURE_PANEL[name]) ENSURE_PANEL[name]();

            if (name === 'fret' && !silent && fretApi) fretApi.enter();
            if (name === 'tab' && tabApi) tabApi.enter();

            if (!silent) {
                history.replaceState(null, '', '#' + name);
                WState.set('panel', name);
                recentPanels = [name].concat(recentPanels.filter(function (p) { return p !== name; })).slice(0, 6);
                WState.set('recent', recentPanels.slice());
                window.scrollTo({ top: 0, behavior: 'smooth' });
            }
        }

        Array.prototype.forEach.call(railItems, function (b) {
            b.addEventListener('click', function () {
                if (b.dataset.panel === currentPanel) return;
                showPanel(b.dataset.panel);
            });
        });

        Array.prototype.forEach.call(groupChips, function (chip) {
            chip.addEventListener('click', function () {
                if (chip.dataset.group === activeGroup) return;
                setActiveGroup(chip.dataset.group);
                scrollActiveRailItem(false);
            });
        });

        window.addEventListener('hashchange', function () {
            var h = (location.hash || '').replace('#', '');
            if (PANELS[h] && h !== currentPanel) showPanel(h, true);
        });

        // 空格键：播放/停止当前面板
        document.addEventListener('keydown', function (e) {
            if (e.code !== 'Space' && e.key !== ' ') return;
            if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
            var t = e.target;
            if (t && t.closest && t.closest('input, textarea, select, button, a, summary, [contenteditable="true"], [role="button"]')) return;
            var btn = null;
            if (currentPanel === 'drums') btn = document.getElementById('drumPlay');
            else if (currentPanel === 'metro') btn = document.getElementById('metroPlay');
            else if (currentPanel === 'scaleTrain') btn = document.getElementById('sgPlay');
            else if (currentPanel === 'prog') btn = document.getElementById('progPlay');
            else if (currentPanel === 'player') btn = document.getElementById('plPlay');
            if (!btn) return;
            e.preventDefault();
            btn.click();
        });

        var initialPanel = (location.hash || '').replace('#', '');
        if (!PANELS[initialPanel]) {
            var savedPanel = WState.get('panel');
            initialPanel = PANELS[savedPanel] ? savedPanel : 'drums';
        }
        showPanel(initialPanel, true);

    })();
