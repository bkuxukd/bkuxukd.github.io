/* bxd.info 日历公共逻辑：日期、农历/节气、日程格式化、ICS 导出、页面提醒 */
(function (global) {
  'use strict';

  var TYPES = [
    { v: 'work', label: '工作' },
    { v: 'life', label: '生活' }
  ];

  // 兼容历史数据：早期的“家庭 / 练琴”统一归入“生活”
  var LEGACY_TYPE_MAP = { family: 'life', music: 'life' };

  var REMIND_OPTIONS = [
    { v: -1,   label: '不提醒' },
    { v: 0,    label: '准时提醒' },
    { v: 5,    label: '提前 5 分钟' },
    { v: 15,   label: '提前 15 分钟' },
    { v: 30,   label: '提前 30 分钟' },
    { v: 60,   label: '提前 1 小时' },
    { v: 1440, label: '提前 1 天' }
  ];

  var WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
  var WEEKDAY_FULL = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  var TZ_SUFFIX = '+08:00';
  var HARBIN_WEATHER_URL = 'https://api.open-meteo.com/v1/forecast?latitude=45.8038&longitude=126.535&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=Asia%2FShanghai&forecast_days=16';
  var WEATHER_LABELS = { sun: '晴', cloud: '云', rain: '雨', snow: '雪' };
  var lunarCache = {};

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function dateKey(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function parseDateKey(key) {
    var p = String(key || '').split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }

  function validDateKey(key) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
    if (!m) return false;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.getFullYear() === Number(m[1]) &&
      d.getMonth() + 1 === Number(m[2]) &&
      d.getDate() === Number(m[3]);
  }

  function addDays(key, n) {
    var d = parseDateKey(key);
    d.setDate(d.getDate() + n);
    return dateKey(d);
  }

  /* 固定哈尔滨天气：开放气象预报（免注册、无需 key） */
  function weatherKind(code) {
    if (code === 0) return 'sun';
    if (code === 71 || code === 73 || code === 75 || code === 77 || code === 85 || code === 86) return 'snow';
    if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code === 95 || code === 96 || code === 99) return 'rain';
    return 'cloud';
  }

  async function fetchHarbinWeather() {
    var res = await fetch(HARBIN_WEATHER_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var data = await res.json();
    var daily = data && data.daily;
    if (!daily || !Array.isArray(daily.time)) throw new Error('无效天气数据');
    var days = {};
    for (var i = 0; i < daily.time.length; i++) {
      var code = Number(daily.weather_code[i]);
      var max = Number(daily.temperature_2m_max[i]);
      var min = Number(daily.temperature_2m_min[i]);
      if (!isFinite(code) || !isFinite(max) || !isFinite(min)) continue;
      days[daily.time[i]] = {
        code: code,
        kind: weatherKind(code),
        max: Math.round(max),
        min: Math.round(min)
      };
    }
    if (!Object.keys(days).length) throw new Error('无天气数据');
    return days;
  }

  function todayKey() { return dateKey(new Date()); }

  function monthKeyOf(key) { return String(key).slice(0, 7); }

  function normTime(t) {
    var m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return '';
    return pad2(Number(m[1])) + ':' + m[2];
  }

  /* 周一为一周第一天，固定 42 格 */
  function getMonthMatrix(year, month) {
    var first = new Date(year, month - 1, 1);
    var offset = (first.getDay() + 6) % 7;
    var out = [];
    for (var i = 0; i < 42; i++) {
      var d = new Date(year, month - 1, 1 - offset + i);
      out.push({
        key: dateKey(d),
        day: d.getDate(),
        inMonth: d.getMonth() === month - 1
      });
    }
    return out;
  }

  function weekdayCN(key) {
    return WEEKDAY_FULL[parseDateKey(key).getDay()];
  }

  function fmtFullDate(key) {
    var d = parseDateKey(key);
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + weekdayCN(key);
  }

  function lunarInfo(key) {
    if (lunarCache[key]) return lunarCache[key];
    var fallback = {
      lunarText: '', jieQi: '', festivals: [], holidayName: '',
      isRest: false, isWork: false, label: '', kind: 'lunar'
    };
    if (typeof global.Solar === 'undefined' || typeof global.HolidayUtil === 'undefined') {
      return fallback;
    }
    try {
      var d = parseDateKey(key);
      var y = d.getFullYear(), m = d.getMonth() + 1, day = d.getDate();
      var solar = global.Solar.fromYmd(y, m, day);
      var lunar = solar.getLunar();
      var jieQi = lunar.getJieQi() || '';
      var lunarFestivals = lunar.getFestivals() || [];
      var solarFestivals = solar.getFestivals() || [];
      var holiday = global.HolidayUtil.getHoliday(y, m, day);
      var monthCN = lunar.getMonthInChinese();
      var dayCN = lunar.getDayInChinese();
      var lunarDay = Number(lunar.getDay());
      var holidayName = holiday ? (holiday.getName() || '') : '';
      var isRest = !!(holiday && !holiday.isWork());
      var isWork = !!(holiday && holiday.isWork());

      var label = '';
      var kind = 'lunar';
      if (jieQi) {
        label = jieQi;
        kind = 'jieqi';
      } else if (lunarFestivals.length) {
        label = lunarFestivals[0];
        kind = 'fest';
      } else if (isRest && holidayName) {
        label = holidayName;
        kind = 'fest';
      } else if (solarFestivals.length) {
        label = solarFestivals[0];
        kind = 'fest';
      } else if (lunarDay === 1) {
        label = monthCN + '月';
        kind = 'month';
      } else {
        label = dayCN;
      }

      var info = {
        lunarText: monthCN + '月' + dayCN,
        jieQi: jieQi,
        festivals: lunarFestivals.concat(solarFestivals),
        holidayName: holidayName,
        isRest: isRest,
        isWork: isWork,
        label: label,
        kind: kind
      };
      lunarCache[key] = info;
      return info;
    } catch (e) {
      return fallback;
    }
  }

  function typeDef(v) {
    if (LEGACY_TYPE_MAP[v]) v = LEGACY_TYPE_MAP[v];
    for (var i = 0; i < TYPES.length; i++) if (TYPES[i].v === v) return TYPES[i];
    return TYPES[0];
  }

  function typeLabel(v) { return typeDef(v).label; }

  function remindLabel(v) {
    var n = Number(v);
    for (var i = 0; i < REMIND_OPTIONS.length; i++) {
      if (REMIND_OPTIONS[i].v === n) return REMIND_OPTIONS[i].label;
    }
    return '不提醒';
  }

  /* 全天日程默认以当天 09:00 作为提醒基准 */
  function eventBaseMs(ev) {
    if (!ev || !validDateKey(ev.event_date)) return 0;
    var t = (!ev.all_day && normTime(ev.start_time)) ? normTime(ev.start_time) : '09:00';
    return new Date(ev.event_date + 'T' + t + ':00' + TZ_SUFFIX).getTime();
  }

  function reminderAtMs(ev) {
    var m = Number(ev && ev.remind_minutes);
    if (isNaN(m) || m < 0) return null;
    return eventBaseMs(ev) - m * 60000;
  }

  function fmtEventTime(ev) {
    if (!ev) return '';
    if (ev.all_day || !normTime(ev.start_time)) return '全天';
    var s = normTime(ev.start_time);
    var e = normTime(ev.end_time);
    return e ? (s + '–' + e) : s;
  }

  function utcStamp(ms) {
    return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  function icsEscape(s) {
    return String(s == null ? '' : s)
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');
  }

  /* RFC 5545：每行不超过 75 个 UTF-8 字节，续行以空格开头；按字符边界切分 */
  function foldLine(line) {
    line = String(line);
    function byteLen(str) {
      var n = 0;
      for (var i = 0; i < str.length; i++) {
        var c = str.charCodeAt(i);
        if (c < 0x80) n += 1;
        else if (c < 0x800) n += 2;
        else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
        else n += 3;
      }
      return n;
    }
    var first = true;
    var out = [];
    var rest = line;
    var limit = 75;
    while (byteLen(rest) > limit) {
      var bytes = 0, cut = 0;
      while (cut < rest.length) {
        var ch = rest.charAt(cut);
        var code = rest.charCodeAt(cut);
        var size = code < 0x80 ? 1 : (code < 0x800 ? 2 : (code >= 0xd800 && code <= 0xdbff ? 4 : 3));
        var step = (code >= 0xd800 && code <= 0xdbff) ? 2 : 1;
        if (bytes + size > limit) break;
        bytes += size;
        cut += step;
      }
      if (cut <= 0) break;
      out.push((first ? '' : ' ') + rest.slice(0, cut));
      rest = rest.slice(cut);
      first = false;
      limit = 74;
    }
    out.push((first ? '' : ' ') + rest);
    return out.join('\r\n');
  }

  function buildICS(events, calendarName) {
    var now = utcStamp(Date.now());
    var lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//bxd.info//Calendar//ZH',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'X-WR-CALNAME:' + icsEscape(calendarName || 'bxd.info 日程'),
      'X-WR-TIMEZONE:Asia/Shanghai'
    ];

    (events || []).forEach(function (ev) {
      if (!ev || !validDateKey(ev.event_date)) return;
      var title = ev.title || '日程';
      var uid = String(ev.id || ('evt-' + ev.event_date + '-' + title)) + '@bxd.info';
      lines.push('BEGIN:VEVENT');
      lines.push('UID:' + icsEscape(uid));
      lines.push('DTSTAMP:' + now);
      lines.push('LAST-MODIFIED:' + now);
      lines.push('SUMMARY:' + icsEscape(title));

      var allDay = !!ev.all_day || !normTime(ev.start_time);
      if (allDay) {
        lines.push('DTSTART;VALUE=DATE:' + ev.event_date.replace(/-/g, ''));
        lines.push('DTEND;VALUE=DATE:' + addDays(ev.event_date, 1).replace(/-/g, ''));
      } else {
        var s = new Date(ev.event_date + 'T' + normTime(ev.start_time) + ':00' + TZ_SUFFIX).getTime();
        var e = normTime(ev.end_time)
          ? new Date(ev.event_date + 'T' + normTime(ev.end_time) + ':00' + TZ_SUFFIX).getTime()
          : s + 3600000;
        if (e <= s) e = s + 3600000;
        lines.push('DTSTART:' + utcStamp(s));
        lines.push('DTEND:' + utcStamp(e));
      }

      if (ev.detail) lines.push('DESCRIPTION:' + icsEscape(ev.detail));

      var m = Number(ev.remind_minutes);
      if (!isNaN(m) && m >= 0) {
        var trigger;
        if (allDay) {
          var remMs = new Date(ev.event_date + 'T09:00:00' + TZ_SUFFIX).getTime() - m * 60000;
          trigger = 'TRIGGER;VALUE=DATE-TIME:' + utcStamp(remMs);
        } else {
          trigger = 'TRIGGER:-PT' + m + 'M';
        }
        lines.push('BEGIN:VALARM');
        lines.push('ACTION:DISPLAY');
        lines.push('DESCRIPTION:' + icsEscape(title + ' 提醒'));
        lines.push(trigger);
        lines.push('END:VALARM');
      }

      lines.push('END:VEVENT');
    });

    lines.push('END:VCALENDAR');
    return lines.map(foldLine).join('\r\n') + '\r\n';
  }

  function downloadFile(filename, content, mime) {
    var blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function downloadICS(events, prefix) {
    var name = (prefix || 'bxd-calendar') + '-' + todayKey().replace(/-/g, '') + '.ics';
    downloadFile(name, buildICS(events, 'bxd.info 日程'), 'text/calendar;charset=utf-8');
  }

  /* ===== 页面提醒：页面打开时检查近期日程，弹系统通知 + 页内提示 ===== */
  function initReminder(supabase, opts) {
    opts = opts || {};
    var button = opts.button || null;
    var onRemind = opts.onRemind || null;
    var onStatus = opts.onStatus || null;
    var prefKey = 'bxd.calendar.reminder';
    var seenKey = 'bxd.calendar.reminded.v1';
    var active = false;
    var timer = 0;
    var checking = false;
    var stopped = false;

    function notifyStatus(msg) {
      if (onStatus) onStatus(msg);
    }

    function loadSeen() {
      try {
        var raw = localStorage.getItem(seenKey);
        var obj = raw ? JSON.parse(raw) : {};
        return (obj && typeof obj === 'object') ? obj : {};
      } catch (e) { return {}; }
    }

    function saveSeen(obj) {
      try { localStorage.setItem(seenKey, JSON.stringify(obj)); } catch (e) {}
    }

    function pruneSeen(obj) {
      var cutoff = Date.now() - 7 * 24 * 3600000;
      Object.keys(obj).forEach(function (k) {
        if (!obj[k] || obj[k] < cutoff) delete obj[k];
      });
    }

    function supported() {
      return typeof global.Notification !== 'undefined';
    }

    function permission() {
      return supported() ? global.Notification.permission : 'unsupported';
    }

    function updateButton() {
      if (!button) return;
      if (!supported()) {
        button.disabled = true;
        button.textContent = '浏览器不支持通知';
        return;
      }
      button.disabled = false;
      if (active) {
        button.textContent = '页面提醒已开启';
        button.classList.add('is-on');
      } else if (permission() === 'denied') {
        button.textContent = '通知已被浏览器禁止';
        button.classList.remove('is-on');
      } else {
        button.textContent = '开启页面提醒';
        button.classList.remove('is-on');
      }
    }

    function showNotification(ev) {
      var title = '日程提醒：' + (ev.title || '未命名日程');
      var body = fmtFullDate(ev.event_date) + ' · ' + fmtEventTime(ev);
      var n = null;
      if (permission() === 'granted') {
        try {
          n = new global.Notification(title, {
            body: body,
            tag: 'bxd-cal-' + (ev.id || ev.event_date),
            icon: '/assets/icon-192.png',
            badge: '/assets/favicon-32.png'
          });
          n.onclick = function () {
            try { global.focus(); } catch (e) {}
            global.location.href = 'calendar.html?date=' + encodeURIComponent(ev.event_date);
            if (n) n.close();
          };
        } catch (e) {}
      }
      if (onRemind) onRemind(ev);
    }

    async function checkNow() {
      if (stopped || !active || checking || !supabase) return;
      if (permission() !== 'granted') return;
      checking = true;
      try {
        var from = addDays(todayKey(), -1);
        var to = addDays(todayKey(), 1);
        var res = await supabase
          .from('calendar_events')
          .select('*')
          .gte('event_date', from)
          .lte('event_date', to);
        if (res.error) {
          notifyStatus('读取提醒失败：' + res.error.message);
          return;
        }
        var now = Date.now();
        var seen = loadSeen();
        var changed = false;
        (res.data || []).forEach(function (ev) {
          var remindAt = reminderAtMs(ev);
          if (remindAt == null) return;
          var graceEnd = eventBaseMs(ev) + 2 * 3600000;
          if (now < remindAt || now > graceEnd) return;
          var k = String(ev.id || ev.event_date) + ':' + remindAt;
          if (seen[k]) return;
          seen[k] = now;
          changed = true;
          showNotification(ev);
        });
        if (changed) {
          pruneSeen(seen);
          saveSeen(seen);
        }
      } catch (e) {
        notifyStatus('读取提醒失败：' + ((e && e.message) || '网络异常'));
      } finally {
        checking = false;
      }
    }

    async function start() {
      if (stopped || !supported() || permission() !== 'granted') {
        active = false;
        updateButton();
        return;
      }
      active = true;
      try { localStorage.setItem(prefKey, 'on'); } catch (e) {}
      updateButton();
      await checkNow();
      if (!timer) timer = global.setInterval(checkNow, 30000);
    }

    function stop() {
      active = false;
      if (timer) { global.clearInterval(timer); timer = 0; }
      updateButton();
    }

    if (button) {
      button.addEventListener('click', async function () {
        if (active) {
          stop();
          try { localStorage.setItem(prefKey, 'off'); } catch (e) {}
          notifyStatus('页面提醒已关闭');
          return;
        }
        if (!supported()) {
          notifyStatus('当前浏览器不支持系统通知，可以先导出 .ics 到系统日历');
          return;
        }
        var perm = permission();
        if (perm === 'default') {
          try { perm = await global.Notification.requestPermission(); } catch (e) {}
        }
        if (perm === 'granted') {
          await start();
          notifyStatus('页面提醒已开启：页面开着时会弹系统通知；关闭页面后请用 .ics 导入系统日历');
        } else if (perm === 'denied') {
          notifyStatus('通知权限被浏览器禁止，请在站点设置里允许通知');
          updateButton();
        } else {
          notifyStatus('未开启通知权限');
        }
      });
    }

    function sendTest() {
      if (!supported()) {
        notifyStatus('当前浏览器不支持系统通知');
        return false;
      }
      if (permission() !== 'granted') {
        notifyStatus('请先开启页面提醒并允许通知');
        return false;
      }
      try {
        new global.Notification('bxd.info 日程提醒', {
          body: '测试通知：页面提醒功能正常',
          tag: 'bxd-cal-test',
          icon: '/assets/icon-192.png'
        });
      } catch (e) {}
      notifyStatus('已发送测试通知');
      return true;
    }

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && active) checkNow();
    });

    updateButton();
    try {
      if (global.localStorage.getItem(prefKey) === 'on' && supported() && permission() === 'granted') {
        start();
      }
    } catch (e) {}
    return {
      start: start,
      stop: stop,
      checkNow: checkNow,
      updateButton: updateButton,
      sendTest: sendTest,
      get active() { return active; }
    };
  }

  global.BxdCalendar = {
    TYPES: TYPES,
    REMIND_OPTIONS: REMIND_OPTIONS,
    WEEKDAYS: WEEKDAYS,
    pad2: pad2,
    dateKey: dateKey,
    parseDateKey: parseDateKey,
    validDateKey: validDateKey,
    addDays: addDays,
    todayKey: todayKey,
    monthKeyOf: monthKeyOf,
    normTime: normTime,
    getMonthMatrix: getMonthMatrix,
    weekdayCN: weekdayCN,
    fmtFullDate: fmtFullDate,
    lunarInfo: lunarInfo,
    typeDef: typeDef,
    typeLabel: typeLabel,
    remindLabel: remindLabel,
    eventBaseMs: eventBaseMs,
    reminderAtMs: reminderAtMs,
    fmtEventTime: fmtEventTime,
    buildICS: buildICS,
    downloadFile: downloadFile,
    downloadICS: downloadICS,
    weatherKind: weatherKind,
    WEATHER_LABELS: WEATHER_LABELS,
    fetchHarbinWeather: fetchHarbinWeather,
    initReminder: initReminder
  };
})(window);