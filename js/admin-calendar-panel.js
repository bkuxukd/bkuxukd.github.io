(function () {
    var supabase = null;
    var active = false;
    var lunarPromise = null;
    var notesChangedEventName = 'bxd:calendar-changed';
    var exportAllBtn = document.getElementById('adminExportAll');
    var remindBtn = document.getElementById('adminRemindBtn');
    var testBtn = document.getElementById('adminTestBtn');
    var remindStatus = document.getElementById('adminRemindStatus');

    var form = document.getElementById('eventForm');
    var eventDialog = document.getElementById('eventDialog');
    var newEventBtn = document.getElementById('newEventBtn');
    var syncNotesBtn = document.getElementById('syncNotesBtn');
    var evCloseBtn = document.getElementById('evCloseBtn');
    var evTimeRow = document.getElementById('evTimeRow');
    var calFormTitle = document.getElementById('calFormTitle');
    var evId = document.getElementById('evId');
    var evTitle = document.getElementById('evTitle');
    var evDate = document.getElementById('evDate');
    var evType = document.getElementById('evType');
    var evAllDay = document.getElementById('evAllDay');
    var evStart = document.getElementById('evStart');
    var evEnd = document.getElementById('evEnd');
    var evRemind = document.getElementById('evRemind');
    var evDetail = document.getElementById('evDetail');
    var evSaveBtn = document.getElementById('evSaveBtn');
    var evCancelBtn = document.getElementById('evCancelBtn');
    var evFormMsg = document.getElementById('evFormMsg');
    var filterMonth = document.getElementById('filterMonth');
    var filterSearch = document.getElementById('filterSearch');
    var sortSelect = document.getElementById('sortSelect');
    var filterAll = document.getElementById('filterAll');
    var adminList = document.getElementById('adminList');
    var adminEmpty = document.getElementById('adminEmpty');

    var state = {
      user: null,
      events: [],
      editingId: '',
      idParamApplied: false,
      newParamApplied: false,
      reminderCtl: null,
      loaded: false,
      loading: false,
      loadPromise: null,
      loadSeq: 0,
      pendingNew: false,
      loadError: '',
      weather: {},
      weatherLoaded: false,
      syncingNotes: false,
      sortMode: 'deadline'
    };

    var NOTE_WEATHER_CACHE_KEY = 'bxd.calendar.weather.v1';
    var NOTE_WEATHER_TTL = 2 * 60 * 60 * 1000;

    function pad2(n) { return BxdCalendar.pad2(n); }

    function escapeHtml(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    }

    function showToast(msg, isErr) {
      var old = document.querySelector('.cal-toast');
      if (old) old.remove();
      var t = document.createElement('div');
      t.className = 'cal-toast is-show' + (isErr ? ' is-err' : '');
      t.textContent = msg;
      document.body.appendChild(t);
      setTimeout(function () { t.classList.remove('is-show'); }, 2600);
      setTimeout(function () { if (t.parentNode) t.remove(); }, 3000);
    }

    function friendlyError(err) {
      var msg = String((err && err.message) || err || '未知错误');
      if (/calendar_events.*does not exist|relation.*calendar_events.*does not exist|42P01/i.test(msg)) {
        return '日程表还没建：请在 Supabase SQL Editor 执行 supabase/calendar-events.sql';
      }
      if (/notes.*(summary|source|calendar_date)|Could not find the '(summary|source|calendar_date)' column|notes_calendar_date_uidx|calendar_date.*schema cache/i.test(msg)) {
        return '笔记表缺少日程笔记字段：请在 Supabase SQL Editor 执行 supabase/calendar-notes.sql';
      }
      if (/Invalid login credentials/i.test(msg)) return '邮箱或密码不正确';
      return msg;
    }

    function noteEventSort(a, b) {
      var av = a.all_day || !BxdCalendar.normTime(a.start_time) ? '00:00' : BxdCalendar.normTime(a.start_time);
      var bv = b.all_day || !BxdCalendar.normTime(b.start_time) ? '00:00' : BxdCalendar.normTime(b.start_time);
      return av < bv ? -1 : (av > bv ? 1 : 0);
    }

    function readNoteWeatherCache() {
      try {
        var raw = localStorage.getItem(NOTE_WEATHER_CACHE_KEY);
        if (!raw) return null;
        var obj = JSON.parse(raw);
        if (!obj || !obj.days || typeof obj.fetchedAt !== 'number') return null;
        return obj;
      } catch (e) { return null; }
    }

    async function loadNoteWeather() {
      if (state.weatherLoaded) return state.weather;
      var cached = readNoteWeatherCache();
      if (cached && Date.now() - cached.fetchedAt < NOTE_WEATHER_TTL) {
        state.weather = cached.days;
        state.weatherLoaded = true;
        return state.weather;
      }
      try {
        var days = await BxdCalendar.fetchHarbinWeather();
        state.weather = days;
        state.weatherLoaded = true;
        try {
          localStorage.setItem(NOTE_WEATHER_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), days: days }));
        } catch (e) {}
        return state.weather;
      } catch (e) {
        if (cached) {
          state.weather = cached.days;
          state.weatherLoaded = true;
          return state.weather;
        }
        state.weather = {};
        state.weatherLoaded = true;
        return state.weather;
      }
    }

    function buildNoteSummary(date) {
      var parts = [];
      var wx = state.weather[date];
      if (wx) {
        parts.push(BxdCalendar.WEATHER_LABELS[wx.kind] + ' ' +
          Math.round(wx.max) + '°/' + Math.round(wx.min) + '°');
      }
      var info = BxdCalendar.lunarInfo(date);
      var lunarParts = [];
      if (info.lunarText) lunarParts.push('农历' + info.lunarText);
      if (info.jieQi) lunarParts.push(info.jieQi);
      var fest = [];
      (info.festivals || []).forEach(function (f) {
        f = String(f || '');
        if (f && f !== info.jieQi && fest.indexOf(f) < 0) fest.push(f);
      });
      if (fest.length) lunarParts.push(fest.join('、'));
      if (info.holidayName && fest.indexOf(info.holidayName) < 0) {
        lunarParts.push(info.holidayName + (info.isWork ? '（调休上班）' : '（放假）'));
      }
      if (lunarParts.length) parts.push(lunarParts.join(' · '));
      return parts.join(' · ');
    }

    function buildNoteContent(events) {
      return events.map(function (ev) {
        var time = BxdCalendar.fmtEventTime(ev) || '全天';
        var title = escapeHtml(ev.title || '未命名日程');
        var detail = String(ev.detail || '').trim();
        var line = '<strong>' + escapeHtml(time) + '</strong>　' + title;
        if (detail) line += '<br>' + escapeHtml(detail).replace(/\r?\n/g, '<br>');
        return '<p>' + line + '</p>';
      }).join('');
    }

    function buildAutoNotePayload(date, events) {
      return {
        title: date,
        summary: buildNoteSummary(date),
        content: buildNoteContent(events),
        category: 'schedule',
        tags: [],
        is_public: false,
        source: 'calendar',
        calendar_date: date
      };
    }

    async function upsertAutoNote(date, events) {
      var payload = buildAutoNotePayload(date, events);
      var res = await supabase
        .from('notes')
        .upsert([payload], { onConflict: 'calendar_date' });
      if (res.error) throw new Error(res.error.message || '写入日程笔记失败');
    }

    async function deleteAutoNote(date) {
      var res = await supabase
        .from('notes')
        .delete()
        .eq('calendar_date', date)
        .eq('source', 'calendar');
      if (res.error) throw new Error(res.error.message || '删除日程笔记失败');
    }

    async function syncDateNote(date) {
      if (!state.user) throw new Error('登录状态已失效，请重新登录');
      await ensureLunar();
      await loadNoteWeather();
      var res = await supabase
        .from('calendar_events')
        .select('*')
        .eq('event_date', date);
      if (res.error) throw new Error(res.error.message || '读取日程失败');
      var evs = (res.data || []).slice().sort(noteEventSort);
      if (!evs.length) {
        await deleteAutoNote(date);
        return false;
      }
      await upsertAutoNote(date, evs);
      return true;
    }

    async function syncDateNoteSafe(date) {
      if (!date) return false;
      try {
        var ok = await syncDateNote(date);
        notifyCalendarChanged();
        return ok;
      } catch (e) {
        showToast('日程笔记同步失败：' + friendlyError(e), true);
        return false;
      }
    }

    async function syncAllNotes() {
      if (state.syncingNotes) return;
      if (!state.user) { showToast('登录状态已失效，请重新登录', true); return; }
      if (!state.loaded || state.loadError) { showToast('日程还没读取完成，暂不同步', true); return; }
      state.syncingNotes = true;
      if (syncNotesBtn) {
        syncNotesBtn.disabled = true;
        syncNotesBtn.textContent = '同步中…';
      }
      try {
        await ensureLunar();
        await loadNoteWeather();
        var groups = {};
        state.events.forEach(function (ev) {
          if (!ev.event_date) return;
          if (!groups[ev.event_date]) groups[ev.event_date] = [];
          groups[ev.event_date].push(ev);
        });
        var dates = Object.keys(groups).sort();
        var dateSet = {};
        dates.forEach(function (d) { dateSet[d] = true; });

        var res = await supabase
          .from('notes')
          .select('id, calendar_date')
          .eq('source', 'calendar');
        if (res.error) throw new Error(res.error.message || '读取日程笔记失败');
        var existing = res.data || [];
        var removed = 0;
        for (var i = 0; i < existing.length; i++) {
          var n = existing[i];
          if (!n.calendar_date || !dateSet[n.calendar_date]) {
            var del = await supabase.from('notes').delete().eq('id', n.id).eq('source', 'calendar');
            if (del.error) throw new Error(del.error.message || '清理旧日程笔记失败');
            removed++;
          }
        }

        var synced = 0;
        for (var j = 0; j < dates.length; j++) {
          var d = dates[j];
          var evs = groups[d].slice().sort(noteEventSort);
          await upsertAutoNote(d, evs);
          synced++;
        }
        notifyCalendarChanged();
        showToast('已同步 ' + synced + ' 天日程笔记' + (removed ? '，清理 ' + removed + ' 条' : ''));
      } catch (e) {
        showToast('同步失败：' + friendlyError(e), true);
      } finally {
        state.syncingNotes = false;
        if (syncNotesBtn) {
          syncNotesBtn.disabled = false;
          syncNotesBtn.textContent = '同步日程笔记';
        }
      }
    }

    function buildSelects() {
      evType.innerHTML = '';
      BxdCalendar.TYPES.forEach(function (t) {
        var o = document.createElement('option');
        o.value = t.v;
        o.textContent = t.label;
        evType.appendChild(o);
      });
      evRemind.innerHTML = '';
      BxdCalendar.REMIND_OPTIONS.forEach(function (r) {
        var o = document.createElement('option');
        o.value = String(r.v);
        o.textContent = r.label;
        evRemind.appendChild(o);
      });
      evRemind.value = '15';
    }

    function setFormMsg(msg) {
      evFormMsg.textContent = msg || '';
      if (msg) showToast(msg, true);
    }

    function syncAllDay() {
      var all = evAllDay.checked;
      evStart.disabled = all;
      evEnd.disabled = all;
      if (evTimeRow) evTimeRow.classList.toggle('is-disabled', all);
      if (all) {
        evStart.value = '';
        evEnd.value = '';
      }
    }

    function openEventDialog() {
      if (!eventDialog.open) {
        if (typeof eventDialog.showModal === 'function') eventDialog.showModal();
        else eventDialog.setAttribute('open', '');
      }
      document.body.classList.add('dialog-open');
      setTimeout(function () { try { evTitle.focus(); } catch (e) {} }, 30);
    }

    function closeEventDialog() {
      if (eventDialog.open && typeof eventDialog.close === 'function') eventDialog.close();
      else eventDialog.removeAttribute('open');
      document.body.classList.remove('dialog-open');
    }

    function resetForm(defaultDate) {
      state.editingId = '';
      form.reset();
      evId.value = '';
      evType.value = BxdCalendar.TYPES[0].v;
      evRemind.value = '15';
      evAllDay.checked = false;
      evDate.value = defaultDate || BxdCalendar.todayKey();
      calFormTitle.textContent = '新增日程';
      evSaveBtn.textContent = '保存日程';
      setFormMsg('');
      syncAllDay();
    }

    function startEdit(ev) {
      state.editingId = ev.id;
      evId.value = ev.id;
      evTitle.value = ev.title || '';
      evDate.value = ev.event_date || BxdCalendar.todayKey();
      evType.value = BxdCalendar.typeDef(ev.type).v;
      evAllDay.checked = !!ev.all_day;
      evStart.value = BxdCalendar.normTime(ev.start_time);
      evEnd.value = BxdCalendar.normTime(ev.end_time);
      evRemind.value = String(ev.remind_minutes == null ? -1 : Number(ev.remind_minutes));
      evDetail.value = ev.detail || '';
      calFormTitle.textContent = '编辑日程';
      evSaveBtn.textContent = '保存修改';
      setFormMsg('');
      syncAllDay();
      openEventDialog();
    }

    function initReminderUi() {
      if (state.reminderCtl) {
        state.reminderCtl.updateButton();
        try {
          if (!state.reminderCtl.active &&
              localStorage.getItem('bxd.calendar.reminder') === 'on' &&
              window.Notification && window.Notification.permission === 'granted') {
            state.reminderCtl.start();
          }
        } catch (e) {}
        return;
      }
      state.reminderCtl = BxdCalendar.initReminder(supabase, {
        button: remindBtn,
        onStatus: function (msg) { remindStatus.textContent = msg; },
        onRemind: function (ev) { showToast('日程提醒：' + (ev.title || '未命名日程')); }
      });
    }

    async function loadEvents() {
      if (state.loading) return;
      state.loading = true;
      state.loaded = false;
      var seq = ++state.loadSeq;
      try {
        var res = await supabase
          .from('calendar_events')
          .select('*')
          .order('event_date', { ascending: true })
          .order('start_time', { ascending: true, nullsFirst: true });
        if (seq !== state.loadSeq) return;
        if (res.error) {
          state.loadError = friendlyError(res.error);
          showToast('读取日程失败：' + state.loadError, true);
          state.events = [];
        } else {
          state.loadError = '';
          state.events = res.data || [];
        }
      } catch (e) {
        if (seq !== state.loadSeq) return;
        state.loadError = friendlyError(e);
        showToast('读取日程失败：' + state.loadError, true);
        state.events = [];
      } finally {
        if (seq === state.loadSeq) {
          state.loading = false;
          state.loaded = true;
          renderList();
          applyIdParam();
        }
      }
    }

    function matchesFilter(ev) {
      var m = filterMonth.value;
      if (m && String(ev.event_date || '').indexOf(m) !== 0) return false;
      var q = filterSearch.value.trim().toLowerCase();
      if (q) {
        var hay = ((ev.title || '') + ' ' + (ev.detail || '') + ' ' + BxdCalendar.typeLabel(ev.type)).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }

    /* ===== 日程列表排序：按发布时间 / 开始时间 / 截止时间 ===== */
    // 开始时间：全天或未填开始时间按当天 00:00；否则按 event_date + start_time
    function eventStartTs(ev) {
      if (!ev || !BxdCalendar.validDateKey(ev.event_date)) return 0;
      var d = BxdCalendar.parseDateKey(ev.event_date);
      var t = ev.all_day ? '' : BxdCalendar.normTime(ev.start_time);
      if (!t) { d.setHours(0, 0, 0, 0); return d.getTime(); }
      var p = t.split(':');
      d.setHours(Number(p[0]), Number(p[1]), 0, 0);
      return d.getTime();
    }

    // 截止时间：有结束时间取结束时间；没填结束时间时按开始时间；全天或没填时间按当天结束
    function eventDeadlineTs(ev) {
      if (!ev || !BxdCalendar.validDateKey(ev.event_date)) return 0;
      var d = BxdCalendar.parseDateKey(ev.event_date);
      if (ev.all_day) { d.setHours(23, 59, 59, 999); return d.getTime(); }
      var end = BxdCalendar.normTime(ev.end_time);
      var start = BxdCalendar.normTime(ev.start_time);
      var t = end || start;
      if (!t) { d.setHours(23, 59, 59, 999); return d.getTime(); }
      var p = t.split(':');
      d.setHours(Number(p[0]), Number(p[1]), 0, 0);
      return d.getTime();
    }

    function eventCreatedTs(ev) {
      var ts = Date.parse((ev && ev.created_at) || '');
      return isNaN(ts) ? 0 : ts;
    }

    // 当前没有手动“完成”字段：以截止时间已过作为已完成/已结束
    function isEventDone(ev, now) {
      return eventDeadlineTs(ev) < (now || Date.now());
    }

    function fmtCreatedAt(ev) {
      var ts = eventCreatedTs(ev);
      if (!ts) return '';
      var d = new Date(ts);
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
        pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }

    function sortEventsForList(events, mode, now) {
      var list = events.slice();
      var nowMs = now || Date.now();
      // 按发布时间：最新发布在最上，不再按完成状态分组
      if (mode === 'created') {
        list.sort(function (a, b) {
          var d = eventCreatedTs(b) - eventCreatedTs(a);
          if (d) return d;
          return eventDeadlineTs(a) - eventDeadlineTs(b);
        });
        return list;
      }
      // 按开始 / 截止时间：未完成在上（越接近越靠上），已完成在下（刚过去的在上）
      list.sort(function (a, b) {
        var ad = isEventDone(a, nowMs);
        var bd = isEventDone(b, nowMs);
        if (ad !== bd) return ad ? 1 : -1;
        if (mode === 'start') {
          var as = eventStartTs(a), bs = eventStartTs(b);
          if (as !== bs) return ad ? bs - as : as - bs;
          var adl = eventDeadlineTs(a), bdl = eventDeadlineTs(b);
          if (adl !== bdl) return ad ? bdl - adl : adl - bdl;
        } else {
          var at = eventDeadlineTs(a), bt = eventDeadlineTs(b);
          if (at !== bt) return ad ? bt - at : at - bt;
          var ast = eventStartTs(a), bst = eventStartTs(b);
          if (ast !== bst) return ad ? bst - ast : ast - bst;
        }
        return eventCreatedTs(b) - eventCreatedTs(a);
      });
      return list;
    }

    // 按相邻日期切段：同一天可能有“已完成”和“未完成”两组，不能按日期全局合并
    function groupByDateRuns(events) {
      var groups = [];
      events.forEach(function (ev) {
        var last = groups[groups.length - 1];
        if (!last || last.date !== ev.event_date) {
          last = { date: ev.event_date, items: [] };
          groups.push(last);
        }
        last.items.push(ev);
      });
      return groups;
    }

    function buildAdminItem(ev, opts) {
      opts = opts || {};
      var type = BxdCalendar.typeDef(ev.type);
      var done = opts.done != null ? opts.done : isEventDone(ev);
      var item = document.createElement('div');
      item.className = 'cal-admin-item type-' + type.v + (done ? ' is-past' : '');

      var main = document.createElement('div');
      main.className = 'cal-admin-item-main';
      var title = document.createElement('p');
      title.className = 'cal-admin-item-title';
      title.textContent = ev.title || '未命名日程';
      main.appendChild(title);

      var metaParts = [];
      if (opts.showDate) metaParts.push(BxdCalendar.fmtFullDate(ev.event_date));
      metaParts.push(type.label);
      metaParts.push(BxdCalendar.fmtEventTime(ev));
      metaParts.push('提醒：' + BxdCalendar.remindLabel(ev.remind_minutes));
      if (opts.showCreated) {
        var createdText = fmtCreatedAt(ev);
        if (createdText) metaParts.push('发布：' + createdText);
      }
      if (opts.showDoneTag && done) metaParts.push('已完成');
      var meta = document.createElement('p');
      meta.className = 'cal-admin-item-meta';
      meta.textContent = metaParts.join(' · ');
      main.appendChild(meta);

      if (ev.detail) {
        var detail = document.createElement('p');
        detail.className = 'cal-admin-item-meta';
        detail.textContent = ev.detail;
        detail.style.whiteSpace = 'pre-wrap';
        main.appendChild(detail);
      }
      item.appendChild(main);

      var actions = document.createElement('div');
      actions.className = 'cal-admin-item-actions';

      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'outline';
      editBtn.textContent = '编辑';
      editBtn.addEventListener('click', function () { startEdit(ev); });
      actions.appendChild(editBtn);

      var expBtn = document.createElement('button');
      expBtn.type = 'button';
      expBtn.className = 'outline';
      expBtn.textContent = '导出';
      expBtn.addEventListener('click', function () { BxdCalendar.downloadICS([ev], 'bxd-event'); });
      actions.appendChild(expBtn);

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'outline';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', function () { deleteEvent(ev); });
      actions.appendChild(delBtn);

      item.appendChild(actions);
      return item;
    }

    function renderList() {
      adminList.innerHTML = '';
      var filtered = state.events.filter(matchesFilter);
      if (!filtered.length) {
        adminEmpty.hidden = false;
        adminEmpty.textContent = state.loadError
          ? ('读取日程失败：' + state.loadError)
          : (state.events.length ? '没有符合筛选条件的日程。' : '还没有日程，点右上角“新增日程”添加一条。');
        return;
      }
      adminEmpty.hidden = true;
      var now = Date.now();
      var mode = state.sortMode === 'created' || state.sortMode === 'start' ? state.sortMode : 'deadline';
      var sorted = sortEventsForList(filtered, mode, now);

      // 按发布时间排序时顺序会跨日期跳转，直接平铺并在每条里显示日期和发布时间
      if (mode === 'created') {
        sorted.forEach(function (ev) {
          adminList.appendChild(buildAdminItem(ev, {
            done: isEventDone(ev, now),
            showDate: true,
            showCreated: true,
            showDoneTag: true
          }));
        });
        return;
      }

      var doneTitleShown = false;
      groupByDateRuns(sorted).forEach(function (g) {
        var groupDone = isEventDone(g.items[0], now);
        if (groupDone && !doneTitleShown) {
          var sep = document.createElement('p');
          sep.className = 'cal-admin-section-title';
          sep.textContent = '已完成';
          adminList.appendChild(sep);
          doneTitleShown = true;
        }
        var info = BxdCalendar.lunarInfo(g.date);
        var heading = document.createElement('p');
        heading.className = 'cal-admin-group-title';
        var h = BxdCalendar.fmtFullDate(g.date) + ' · 农历' + info.lunarText;
        if (info.jieQi) h += ' · ' + info.jieQi;
        if (info.holidayName) h += ' · ' + info.holidayName;
        heading.textContent = h;
        adminList.appendChild(heading);

        g.items.forEach(function (ev) {
          adminList.appendChild(buildAdminItem(ev, { done: isEventDone(ev, now) }));
        });
      });
    }

    async function deleteEvent(ev) {
      if (!window.confirm('确定删除“' + (ev.title || '未命名日程') + '”吗？')) return;
      try {
        var res = await supabase.from('calendar_events').delete().eq('id', ev.id);
        if (res.error) {
          showToast('删除失败：' + friendlyError(res.error), true);
          return;
        }
        if (state.editingId === ev.id) {
          resetForm();
          closeEventDialog();
        }
        await loadEvents();
        showToast('已删除');
        await syncDateNoteSafe(ev.event_date);
      } catch (e) {
        showToast('删除失败：' + friendlyError(e), true);
      }
    }

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      setFormMsg('');
      var title = evTitle.value.trim();
      var date = evDate.value;
      if (!title) { setFormMsg('请输入日程标题'); evTitle.focus(); return; }
      if (!BxdCalendar.validDateKey(date)) { setFormMsg('请选择日期'); evDate.focus(); return; }
      if (!state.user) { setFormMsg('登录状态已失效，请重新登录'); return; }

      var allDay = evAllDay.checked;
      var start = allDay ? null : (evStart.value || null);
      var end = allDay ? null : (evEnd.value || null);
      if (!allDay && !start) { setFormMsg('请填写开始时间，或勾选“全天”'); evStart.focus(); return; }
      if (start && end && end < start) { setFormMsg('结束时间不能早于开始时间'); evEnd.focus(); return; }

      var payload = {
        title: title,
        event_date: date,
        start_time: start,
        end_time: end,
        all_day: allDay,
        type: BxdCalendar.typeDef(evType.value).v,
        detail: evDetail.value.trim(),
        remind_minutes: Number(evRemind.value)
      };

      var prevDate = '';
      if (state.editingId) {
        var oldEv = state.events.filter(function (x) { return x.id === state.editingId; })[0];
        if (oldEv) prevDate = oldEv.event_date;
      }

      evSaveBtn.disabled = true;
      evSaveBtn.textContent = '保存中…';
      try {
        var res;
        if (state.editingId) {
          res = await supabase.from('calendar_events').update(payload).eq('id', state.editingId);
        } else {
          payload.user_id = state.user.id;
          res = await supabase.from('calendar_events').insert(payload);
        }
        if (res.error) {
          setFormMsg('保存失败：' + friendlyError(res.error));
          return;
        }
        try {
          var u = new URL(location.href);
          if (u.searchParams.has('id')) {
            u.searchParams.delete('id');
            history.replaceState(null, '', u.pathname + u.search);
          }
        } catch (e) {}
        var keepDate = date;
        resetForm(keepDate);
        closeEventDialog();
        showToast('日程已保存');
        await loadEvents();
        await syncDateNoteSafe(date);
        if (prevDate && prevDate !== date) await syncDateNoteSafe(prevDate);
      } catch (err) {
        setFormMsg('保存失败：' + friendlyError(err));
      } finally {
        evSaveBtn.disabled = false;
        evSaveBtn.textContent = state.editingId ? '保存修改' : '保存日程';
      }
    });

    evAllDay.addEventListener('change', syncAllDay);

    newEventBtn.addEventListener('click', function () {
      resetForm();
      openEventDialog();
    });

    syncNotesBtn.addEventListener('click', syncAllNotes);

    function cancelEdit() {
      resetForm();
      closeEventDialog();
    }

    evCancelBtn.addEventListener('click', cancelEdit);
    evCloseBtn.addEventListener('click', cancelEdit);

    // 浮窗只认「取消」和右上角 ×：点遮罩不关，Esc 也不关，避免误触丢失已填内容
    eventDialog.addEventListener('cancel', function (e) { e.preventDefault(); });

    // Ctrl / ⌘ + Enter 或 Ctrl / ⌘ + S 保存
    form.addEventListener('keydown', function (e) {
      var mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      var key = (e.key || '').toLowerCase();
      if (key === 'enter' || key === 's') {
        e.preventDefault();
        if (typeof form.requestSubmit === 'function') form.requestSubmit();
        else form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
    });

    filterMonth.addEventListener('change', renderList);
    filterSearch.addEventListener('input', renderList);
    sortSelect.addEventListener('change', function () {
      state.sortMode = sortSelect.value;
      renderList();
    });
    filterAll.addEventListener('click', function () {
      filterMonth.value = '';
      filterSearch.value = '';
      renderList();
    });

    exportAllBtn.addEventListener('click', function () {
      if (!state.events.length) { showToast('还没有可导出的日程', true); return; }
      BxdCalendar.downloadICS(state.events, 'bxd-calendar-all');
      showToast('已导出全部 ' + state.events.length + ' 条日程');
    });

    testBtn.addEventListener('click', function () {
      if (!state.reminderCtl) initReminderUi();
      if (state.reminderCtl) state.reminderCtl.sendTest();
    });

    function applyIdParam() {
      if (state.idParamApplied) return;
      var params = new URLSearchParams(location.search);
      var id = params.get('id');
      if (!id || !state.loaded) return;
      state.idParamApplied = true;
      var ev = state.events.filter(function (x) { return x.id === id; })[0];
      if (ev) startEdit(ev);
    }

    function notifyCalendarChanged() {
      try { window.dispatchEvent(new CustomEvent(notesChangedEventName)); } catch (e) {}
    }

    function ensureLunar() {
      if (typeof window.Solar !== 'undefined' && typeof window.HolidayUtil !== 'undefined') {
        return Promise.resolve();
      }
      if (lunarPromise) return lunarPromise;
      lunarPromise = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = 'assets/vendor/lunar.js';
        s.async = true;
        s.onload = function () { resolve(); };
        s.onerror = function () {
          lunarPromise = null;
          reject(new Error('农历库加载失败'));
        };
        document.head.appendChild(s);
      });
      return lunarPromise;
    }

    function parseDateParam() {
      var params = new URLSearchParams(location.search);
      var d = params.get('date');
      return d && BxdCalendar.validDateKey(d) ? d : BxdCalendar.todayKey();
    }

    function show(user, client) {
      if (!user || !client) return;
      if (state.user && state.user.id === user.id && supabase === client) return;
      supabase = client;
      state.user = user;
      active = false;
      state.loadSeq++;
      if (eventDialog.open) closeEventDialog();
      state.idParamApplied = false;
      state.newParamApplied = false;
      state.pendingNew = false;
      state.events = [];
      state.loaded = false;
      state.loading = false;
      state.loadError = '';
      state.weather = {};
      state.weatherLoaded = false;
      state.syncingNotes = false;
      state.sortMode = 'deadline';
      if (sortSelect) sortSelect.value = 'deadline';
      if (filterMonth) filterMonth.value = '';
      if (filterSearch) filterSearch.value = '';
      buildSelects();
      var dateParam = parseDateParam();
      resetForm(dateParam);
      var params = new URLSearchParams(location.search);
      if (params.get('tab') !== 'notes' && params.get('new') === '1') {
        state.newParamApplied = true;
        state.pendingNew = true;
        try {
          var u = new URL(location.href);
          u.searchParams.delete('new');
          history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
        } catch (e) {}
        resetForm(dateParam);
      }
      if (syncNotesBtn) {
        syncNotesBtn.disabled = false;
        syncNotesBtn.textContent = '同步日程笔记';
      }
      initReminderUi();
      ensureLunar().catch(function () {});
    }

    function hide() {
      active = false;
      state.loadSeq++;
      if (eventDialog.open) closeEventDialog();
      state.user = null;
      state.idParamApplied = false;
      state.newParamApplied = false;
      state.pendingNew = false;
      state.events = [];
      state.loaded = false;
      state.loading = false;
      state.loadError = '';
      state.weather = {};
      state.weatherLoaded = false;
      if (state.reminderCtl) state.reminderCtl.stop();
      if (adminList) adminList.innerHTML = '';
      if (adminEmpty) {
        adminEmpty.hidden = false;
        adminEmpty.textContent = '还没有日程，点右上角“新增日程”添加一条。';
      }
    }

    async function activate() {
      if (!state.user) return;
      active = true;
      try {
        await ensureLunar();
      } catch (e) {
        showToast('农历数据加载失败，农历信息暂时不显示', true);
      }
      if (!active || !state.user) return;
      buildSelects();
      if (state.pendingNew) {
        state.pendingNew = false;
        resetForm(parseDateParam());
        openEventDialog();
      }
      if (!state.loaded) await loadEvents();
      else {
        renderList();
        applyIdParam();
      }
    }

    function deactivate() {
      active = false;
      if (eventDialog.open) closeEventDialog();
    }

    buildSelects();
    resetForm();

    window.BxdAdminCalendar = {
      show: show,
      hide: hide,
      activate: activate,
      deactivate: deactivate
    };
})();
