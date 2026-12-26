(() => {
  const {
    DOW_SHORT,
    escapeHtml,
    brandLogoHtml,
    toast,
    api,
    addDays,
    formatDateHuman,
    formatShortDate,
    instagramLinkHtml,
    statusBadge,
    tierBadge,
  } = window.Bimchik;

  const MONTHS_NOM = [
    'Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень',
    'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень',
  ];
  const MONTHS_SHORT = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];

  const state = {
    user: null,
    groomer: null,
    tab: 'calendar', // calendar | schedule
    salonId: 'all',
    viewMode: 'day', // day | week | list
    statusFilter: 'all', // all | pending | confirmed | completed | no_show | cancelled
    highlightGroomerId: null,
    selectedDate: '',
    today: '',
    calendar: null,
    slideDir: null,
    navigating: false,
    sheetMonth: '',
    monthlySheet: null,
  };

  function hexToPastelTint(hex, ratio = 0.22) {
    const clean = String(hex || '#1fa2df').replace('#', '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#eaf5fd';
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const mix = (ch) => Math.round(255 * (1 - ratio) + ch * ratio);
    return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`;
  }

  function formatMonthLabel(ym, includeYear = false) {
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || '';
    const [y, m] = ym.split('-').map(Number);
    const name = MONTHS_NOM[m - 1] || ym;
    return includeYear ? `${name} ${y}` : name;
  }

  function shiftMonthStr(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + delta, 1, 12, 0, 0));
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  function parseSalaryInput(raw) {
    const str = String(raw ?? '').trim();
    if (!str) return { empty: true, valid: true, value: null };
    const cleaned = str.replace(',', '.').replace(/\s+/g, '');
    const num = Number(cleaned);
    if (!Number.isFinite(num) || num < 0 || num > 1000000) {
      return { empty: false, valid: false, value: null };
    }
    return { empty: false, valid: true, value: Math.round(num * 100) / 100 };
  }

  function formatSumVal(num) {
    const rounded = Math.round((Number(num) || 0) * 100) / 100;
    return rounded.toLocaleString('uk-UA', { maximumFractionDigits: 2 });
  }

  function computePersonalTotals(sheet, gid) {
    let firstHalf = 0;
    let secondHalf = 0;
    let monthTotal = 0;
    for (const d of sheet.days) {
      const gDay = d.groomers[gid];
      if (!gDay) continue;
      for (const r of gDay.rows) {
        if (r.salary !== null && r.salary !== undefined && Number.isFinite(Number(r.salary))) {
          const val = Number(r.salary);
          if (d.day <= 15) firstHalf += val;
          else secondHalf += val;
          monthTotal += val;
        }
      }
    }
    return { firstHalf, secondHalf, monthTotal };
  }

  function parseUtcDate(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  }

  function getMondayOfWeek(dateStr) {
    const dt = parseUtcDate(dateStr);
    const dow = dt.getUTCDay(); // 0=Sun..6=Sat
    const shift = dow === 0 ? -6 : 1 - dow;
    dt.setUTCDate(dt.getUTCDate() + shift);
    return dt.toISOString().slice(0, 10);
  }

  function formatCalendarTitle(cal) {
    const startDt = parseUtcDate(cal.startDate);
    if (cal.daysCount <= 1) {
      return `${MONTHS_NOM[startDt.getUTCMonth()]} ${startDt.getUTCFullYear()}`;
    }
    const endDt = parseUtcDate(cal.endDate);
    const sDay = startDt.getUTCDate();
    const eDay = endDt.getUTCDate();
    if (startDt.getUTCMonth() === endDt.getUTCMonth()) {
      return `${MONTHS_NOM[startDt.getUTCMonth()]} · ${sDay}–${eDay}`;
    }
    return `${sDay} ${MONTHS_SHORT[startDt.getUTCMonth()]} – ${eDay} ${MONTHS_SHORT[endDt.getUTCMonth()]}`;
  }

  /**
   * Google Calendar interval-packing layout:
   * overlapping events split horizontal width into equal side-by-side columns.
   */
  function layoutDayEvents(items) {
    if (!items.length) return [];
    const sorted = [...items].sort(
      (a, b) => a.start_min - b.start_min || (b.end_min - b.start_min) - (a.end_min - a.start_min)
    );

    const clusters = [];
    let cluster = [];
    let clusterEnd = -1;

    for (const item of sorted) {
      if (!cluster.length || item.start_min < clusterEnd) {
        cluster.push(item);
        clusterEnd = Math.max(clusterEnd, item.end_min);
      } else {
        clusters.push(cluster);
        cluster = [item];
        clusterEnd = item.end_min;
      }
    }
    if (cluster.length) clusters.push(cluster);

    const positioned = [];
    for (const group of clusters) {
      const colEnds = [];
      const assigned = [];
      for (const item of group) {
        let colIdx = colEnds.findIndex((endMin) => endMin <= item.start_min);
        if (colIdx === -1) {
          colIdx = colEnds.length;
          colEnds.push(item.end_min);
        } else {
          colEnds[colIdx] = item.end_min;
        }
        assigned.push({ item, col: colIdx });
      }
      const totalCols = colEnds.length;
      for (const entry of assigned) {
        positioned.push({ ...entry.item, col: entry.col, totalCols });
      }
    }
    return positioned;
  }

  async function init() {
    document.getElementById('panel-brand').innerHTML = brandLogoHtml('Кабінет грумера');
    bindEvents();
    await checkSession();
  }

  async function checkSession() {
    try {
      const { user, groomer } = await api('/api/auth/me');
      if (user && user.role === 'groomer') {
        state.user = user;
        state.groomer = groomer;
        showWorkspace();
        await loadCalendar();
        return;
      }
      if (user && user.role === 'admin') {
        showAuth();
        return;
      }
    } catch {}
    showAuth();
  }

  function showAuth() {
    document.getElementById('auth-view').style.display = 'grid';
    document.getElementById('workspace').style.display = 'none';
    document.getElementById('desktop-tabs').style.display = 'none';
    document.getElementById('mobile-nav').style.display = 'none';
    document.getElementById('btn-logout').style.display = 'none';
  }

  function showWorkspace() {
    document.getElementById('auth-view').style.display = 'none';
    document.getElementById('workspace').style.display = 'flex';
    document.getElementById('desktop-tabs').style.display = '';
    document.getElementById('mobile-nav').style.display = '';
    document.getElementById('btn-logout').style.display = 'inline-flex';
    syncTabButtons();
  }

  function syncTabButtons() {
    document.querySelectorAll('[data-tab]').forEach((el) => {
      el.classList.toggle('active', el.dataset.tab === state.tab);
    });
  }

  async function performLogin(username, password) {
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: { username, password },
      });
      if (res.user.role === 'admin') {
        window.location.href = '/admin';
        return;
      }
      toast(`Вітаємо, ${res.user.display_name}!`, 'success');
      await checkSession();
    } catch (err) {
      toast(err.message || 'Помилка входу', 'error');
    }
  }

  async function loadCalendar(anchorDate = state.selectedDate) {
    const days = state.viewMode === 'week' ? 7 : 1;
    let startDate = anchorDate || '';
    if (state.viewMode === 'week' && startDate) {
      startDate = getMondayOfWeek(startDate);
    }
    const qs = new URLSearchParams({
      days: String(days),
      salonId: state.salonId,
    });
    if (startDate) qs.set('startDate', startDate);
    if (anchorDate) qs.set('focusDate', anchorDate);

    const data = await api(`/api/groomer/calendar?${qs.toString()}`);
    state.calendar = data;
    state.today = data.today;
    if (data.currentGroomer) state.groomer = data.currentGroomer;
    if (!state.selectedDate) {
      state.selectedDate = data.today;
    }

    if (state.viewMode === 'week' && !anchorDate) {
      const monday = getMondayOfWeek(data.today);
      if (monday !== data.startDate) {
        const qs2 = new URLSearchParams({
          days: '7',
          salonId: state.salonId,
          startDate: monday,
          focusDate: state.selectedDate,
        });
        state.calendar = await api(`/api/groomer/calendar?${qs2.toString()}`);
      }
    }
    renderCurrentTab();
  }

  async function stepCalendar(delta) {
    if (state.navigating) return;
    state.navigating = true;
    try {
      const stepDays = state.viewMode === 'week' ? delta * 7 : delta;
      const anchor = state.selectedDate || state.today;
      state.selectedDate = addDays(anchor, stepDays);
      state.slideDir = delta > 0 ? 'from-right' : 'from-left';
      await loadCalendar(state.selectedDate);
    } finally {
      state.navigating = false;
    }
  }

  async function loadSchedule(monthStr = state.sheetMonth) {
    const q = monthStr ? `?month=${encodeURIComponent(monthStr)}` : '';
    const data = await api(`/api/groomer/monthly-sheet${q}`);
    state.monthlySheet = data;
    state.sheetMonth = data.month;
    renderCurrentTab();
  }

  function renderCurrentTab() {
    const root = document.getElementById('workspace');
    if (state.tab === 'calendar') renderCalendarTab(root);
    else if (state.tab === 'schedule') renderScheduleView(root);
  }

  // --- TAB 1: SHARED GOOGLE-CALENDAR VIEW (READ-ONLY, SAME BOARD AS ADMIN + INLINE COMMENTS) ---
  function renderCalendarTab(root) {
    const cal = state.calendar;
    if (!cal) {
      root.innerHTML = '<div class="empty-state"><p>Завантаження календаря...</p></div>';
      return;
    }
    const isWeek = state.viewMode === 'week';
    const myId = Number(cal.currentGroomerId || state.groomer?.id || 0);
    const myShift = cal.myShift;
    const isOnlyMe = state.highlightGroomerId === myId;

    const shiftSummaryText = myShift
      ? `📍 ${myShift.salon?.short_name || ''} · ${myShift.start_time}–${myShift.end_time}`
      : 'Вихідний день';

    const myBookingsInRange = (cal.bookings || []).filter(
      (b) => Number(b.groomer_id) === myId && !['cancelled', 'no_show'].includes(b.status)
    ).length;

    const shiftBannerHtml = `
      <div class="groomer-shift-compact ${myShift ? '' : 'is-off'}">
        <div class="groomer-shift-compact-left">
          <strong>${escapeHtml(state.groomer?.name || state.user?.display_name || 'Майстер')} · ${escapeHtml(shiftSummaryText)}</strong>
          <span>${escapeHtml(formatDateHuman(state.selectedDate || cal.today, cal.today))} · Ваших записів ${isWeek ? 'за тиждень' : 'за день'}: <strong class="tabular">${myBookingsInRange}</strong></span>
        </div>
        <div class="groomer-shift-compact-right">
          <button type="button" class="btn btn-xs ${isOnlyMe ? 'btn-primary' : 'btn-secondary'}" id="btn-toggle-my-only">
            ${isOnlyMe ? 'Показати всіх' : 'Тільки мої'}
          </button>
          <span class="gcal-readonly-pill" title="Редагування записів доступне лише адміністратору">👁 Тільки перегляд</span>
        </div>
      </div>`;

    const salonSegment = `
      <div class="segment-group" id="groomer-salon-seg">
        <button type="button" class="segment-btn ${state.salonId === 'all' ? 'active' : ''}" data-salon-filter="all">Усі 2 салони</button>
        ${cal.salons
          .map(
            (s, idx) =>
              `<button type="button" class="segment-btn ${String(state.salonId) === String(s.id) ? 'active' : ''}" data-salon-filter="${s.id}">${idx + 1} · ${escapeHtml(s.short_name)}</button>`
          )
          .join('')}
      </div>`;

    const viewSegment = `
      <div class="segment-group" id="groomer-view-seg">
        <button type="button" class="segment-btn ${state.viewMode === 'day' ? 'active' : ''}" data-view-mode="day">День</button>
        <button type="button" class="segment-btn ${state.viewMode === 'week' ? 'active' : ''}" data-view-mode="week">Тиждень</button>
        <button type="button" class="segment-btn ${state.viewMode === 'list' ? 'active' : ''}" data-view-mode="list">Список</button>
      </div>`;

    const sc = cal.statusCounts || {
      all: cal.bookings.filter((b) => b.status !== 'cancelled').length,
      pending: cal.kpi?.pending || 0,
      confirmed: cal.bookings.filter((b) => b.status === 'confirmed').length,
      completed: cal.kpi?.completed || 0,
      no_show: cal.bookings.filter((b) => b.status === 'no_show').length,
      cancelled: cal.bookings.filter((b) => b.status === 'cancelled').length,
    };
    const upcomingPending = cal.upcomingPending || [];
    const totalPendingAll = upcomingPending.length;

    const statusBarHtml = `
      <div class="gcal-status-bar" id="groomer-status-filter" aria-label="Фільтр за статусом">
        <button type="button" class="gcal-status-chip ${state.statusFilter === 'all' ? 'active' : ''}" data-status-filter="all">
          <span>Усі</span>
          <span class="gcal-status-count tabular">${sc.all}</span>
        </button>
        <button type="button" class="gcal-status-chip is-pending-chip ${totalPendingAll > 0 ? 'has-items' : ''} ${state.statusFilter === 'pending' ? 'active' : ''}" data-status-filter="pending">
          <span>⏳ Очікує</span>
          <span class="gcal-status-count tabular">${totalPendingAll}</span>
        </button>
        <button type="button" class="gcal-status-chip ${state.statusFilter === 'confirmed' ? 'active' : ''}" data-status-filter="confirmed">
          <span>Підтверджено</span>
          <span class="gcal-status-count tabular">${sc.confirmed}</span>
        </button>
        <button type="button" class="gcal-status-chip ${state.statusFilter === 'completed' ? 'active' : ''}" data-status-filter="completed">
          <span>✓ Завершено</span>
          <span class="gcal-status-count tabular">${sc.completed}</span>
        </button>
        <button type="button" class="gcal-status-chip is-noshow-chip ${state.statusFilter === 'no_show' ? 'active' : ''}" data-status-filter="no_show">
          <span>Не прийшов</span>
          <span class="gcal-status-count tabular">${sc.no_show}</span>
        </button>
        <button type="button" class="gcal-status-chip ${state.statusFilter === 'cancelled' ? 'active' : ''}" data-status-filter="cancelled">
          <span>Скасовано</span>
          <span class="gcal-status-count tabular">${sc.cancelled}</span>
        </button>
      </div>`;

    const pendingBannerHtml =
      state.statusFilter === 'pending' && upcomingPending.length
        ? `
      <div class="gcal-pending-banner" id="gcal-pending-banner">
        <strong>Заявки «Очікує» (${upcomingPending.length}):</strong>
        ${upcomingPending
          .map((p) => {
            const sd = formatShortDate(p.date);
            return `
            <button type="button" class="gcal-pending-jump" data-jump-pending-date="${p.date}" data-jump-pending-id="${p.id}" title="Перейти на ${sd.day}.${sd.month} о ${p.start_time}">
              <span class="gcal-pending-dot" style="background:${escapeHtml(p.groomer_color || '#f59e0b')};"></span>
              <span class="tabular">${sd.day}.${sd.month} · ${p.start_time}</span>
              <span>${escapeHtml(p.pet_name || p.breed_name || p.client_name || p.client_instagram || p.client_phone || p.booking_code)} (${escapeHtml(p.groomer_name.split(' ')[0])})</span>
            </button>`;
          })
          .join('')}
      </div>`
        : state.statusFilter === 'pending'
        ? `<div class="gcal-pending-banner" id="gcal-pending-banner"><strong>Нових заявок зі статусом «Очікує» наразі немає ✓</strong></div>`
        : '';

    const bodyHtml =
      state.viewMode === 'list' ? buildBookingListHtml(cal, myId) : buildGoogleCalendarHtml(cal, isWeek, myId);

    root.innerHTML = `
      ${shiftBannerHtml}

      <div class="segment-bar">
        ${salonSegment}
        ${viewSegment}
      </div>

      ${statusBarHtml}
      ${pendingBannerHtml}
      ${bodyHtml}
    `;

    state.slideDir = null;

    document.getElementById('btn-toggle-my-only')?.addEventListener('click', () => {
      state.highlightGroomerId = state.highlightGroomerId === myId ? null : myId;
      renderCurrentTab();
    });

    root.querySelectorAll('[data-salon-filter]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.salonId = btn.dataset.salonFilter;
        await loadCalendar(state.selectedDate);
      });
    });

    root.querySelectorAll('[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextMode = btn.dataset.viewMode;
        if (nextMode === state.viewMode) return;
        state.viewMode = nextMode;
        await loadCalendar(state.selectedDate);
      });
    });

    root.querySelectorAll('[data-status-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextStatus = btn.dataset.statusFilter;
        if (nextStatus === state.statusFilter) return;
        state.statusFilter = nextStatus;
        renderCurrentTab();
      });
    });

    root.querySelectorAll('[data-jump-pending-date]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const targetDate = btn.dataset.jumpPendingDate;
        const targetId = Number(btn.dataset.jumpPendingId);
        state.selectedDate = targetDate;
        await loadCalendar(targetDate);
        const found = state.calendar?.bookings?.find((x) => x.id === targetId);
        if (found) openReadOnlyBookingModal(found);
      });
    });

    document.getElementById('gcal-prev')?.addEventListener('click', () => stepCalendar(-1));
    document.getElementById('gcal-next')?.addEventListener('click', () => stepCalendar(1));
    document.getElementById('gcal-today')?.addEventListener('click', async () => {
      state.selectedDate = cal.today;
      await loadCalendar(cal.today);
    });
    document.getElementById('groomer-date-picker')?.addEventListener('change', async (e) => {
      if (e.target.value) {
        state.selectedDate = e.target.value;
        await loadCalendar(e.target.value);
      }
    });

    root.querySelectorAll('[data-toggle-groomer]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const gid = Number(el.dataset.toggleGroomer);
        state.highlightGroomerId = state.highlightGroomerId === gid ? null : gid;
        renderCurrentTab();
      });
    });

    root.querySelectorAll('[data-jump-day]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.selectedDate = btn.dataset.jumpDay;
        state.viewMode = 'day';
        await loadCalendar(state.selectedDate);
      });
    });

    // Click any booking slot/card -> READ-ONLY details modal (zero edit controls)
    root.querySelectorAll('[data-view-booking]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = Number(el.dataset.viewBooking);
        const bk = cal.bookings.find((b) => b.id === id);
        if (bk) openReadOnlyBookingModal(bk);
      });
    });

    const swipeViewport = document.getElementById('gcal-swipe-viewport');
    const swipeContent = document.getElementById('gcal-swipe-content');
    if (swipeViewport && swipeContent) {
      bindCalendarSwipe(swipeViewport, swipeContent);
    }
  }

  function buildGoogleCalendarHtml(cal, isWeek, myId) {
    const days = cal.days || [];
    const salons = cal.salons || [];
    const todayNum = parseUtcDate(cal.today).getUTCDate();
    const hlGid = state.highlightGroomerId;

    let startHour = 9;
    let endHour = 19;
    for (const d of days) {
      for (const b of d.bookings) {
        startHour = Math.min(startHour, Math.floor(b.start_min / 60));
        endHour = Math.max(endHour, Math.ceil(b.end_min / 60));
      }
      for (const cs of d.customSlots || []) {
        startHour = Math.min(startHour, Math.floor(cs.start_min / 60));
        endHour = Math.max(endHour, Math.ceil(cs.end_min / 60));
      }
      for (const n of d.notes || []) {
        startHour = Math.min(startHour, Math.floor(n.start_min / 60));
        endHour = Math.max(endHour, Math.ceil(n.end_min / 60));
      }
    }
    const pxPerHour = isWeek ? 58 : 86;
    const totalHeight = (endHour - startHour) * pxPerHour;
    const gutterWidth = isWeek ? '44px' : '54px';
    const colTemplate = `${gutterWidth} repeat(${days.length}, minmax(0, 1fr))`;

    const legendHtml = (cal.groomers || [])
      .map((g) => {
        const active = hlGid === g.id;
        const firstName = g.name.split(' ')[0];
        const isMe = Number(g.id) === myId;
        return `
          <button type="button" class="gcal-legend-chip ${active ? 'active' : ''}" data-toggle-groomer="${g.id}"
                  style="${active ? `background:${escapeHtml(g.avatar_color)};` : ''}" title="Фільтр по майстру: ${escapeHtml(g.name)}">
            <span class="gcal-legend-dot" style="background:${escapeHtml(g.avatar_color)};"></span>
            <span>${escapeHtml(firstName)}${isMe ? ' (Я)' : ''}</span>
          </button>`;
      })
      .join('');

    let daysHeadHtml = '';
    if (isWeek) {
      daysHeadHtml = `
        <div class="gcal-days-head" style="grid-template-columns:${colTemplate};">
          <div class="gcal-gutter-head">Час</div>
          ${days
            .map((d) => {
              const sd = formatShortDate(d.date);
              const cls = [
                'gcal-day-head-btn',
                d.isToday ? 'is-today' : '',
                d.date === state.selectedDate ? 'is-selected' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return `
                <button type="button" class="${cls}" data-jump-day="${d.date}" title="Відкрити день ${escapeHtml(formatDateHuman(d.date, cal.today))}">
                  <span class="gcal-dow">${sd.dow}</span>
                  <span class="gcal-dnum tabular">${sd.day}</span>
                </button>`;
            })
            .join('')}
        </div>`;
    } else {
      const d = days[0];
      const sd = formatShortDate(d.date);
      daysHeadHtml = `
        <div class="gcal-days-head" style="grid-template-columns:${colTemplate};">
          <div class="gcal-gutter-head">Час</div>
          <div class="gcal-day-head-single">
            <div class="gcal-day-head-single-left">
              <div class="gcal-day-pill-badge ${d.isToday ? 'is-today' : ''}">
                <span>${sd.dow}</span>
                <strong class="tabular">${sd.day}</strong>
              </div>
              <div>
                <strong style="display:block; font-size:0.94rem; color:var(--ink-900);">${escapeHtml(formatDateHuman(d.date, cal.today))}</strong>
                <span style="font-size:0.74rem; color:var(--ink-500);">${d.bookings.length} записів · ${d.blocks.length} перерв${d.customSlots?.length ? ` · ${d.customSlots.length} вікон.` : ''}${d.notes?.length ? ` · ${d.notes.length} нотаток` : ''}</span>
              </div>
            </div>
            <span class="gcal-swipe-hint">← свайп →</span>
          </div>
        </div>`;
    }

    // Two colored Salon Schedule Strips at the top (Salon 1 & Salon 2)
    const salonStripsHtml = salons
      .slice(0, 2)
      .map((salon, idx) => {
        const salonNum = idx + 1;
        const isDimmed = state.salonId !== 'all' && String(state.salonId) !== String(salon.id);

        const cellsHtml = days
          .map((d) => {
            const shifts = d.salonShifts?.[salon.id] || [];
            if (!shifts.length) {
              return `<div class="gcal-strip-cell"><span class="gcal-strip-empty">—</span></div>`;
            }

            if (isWeek) {
              return `
                <div class="gcal-strip-cell">
                  ${shifts
                    .map((sh) => {
                      const muted = hlGid && hlGid !== sh.groomer_id;
                      const fname = sh.name.split(' ')[0];
                      return `
                        <button type="button" class="gcal-strip-pill ${muted ? 'is-muted' : ''}" data-toggle-groomer="${sh.groomer_id}"
                                style="background:${escapeHtml(sh.avatar_color)};"
                                title="Салон ${salonNum} (${escapeHtml(salon.short_name)}) · ${escapeHtml(sh.name)} (${sh.start_time}–${sh.end_time})">
                          <span>${salonNum}</span><span class="pill-name">${escapeHtml(fname.slice(0, 3))}</span>
                        </button>`;
                    })
                    .join('')}
                </div>`;
            }

            return `
              <div class="gcal-strip-cell" style="gap:4px; padding:4px 6px;">
                ${shifts
                  .map((sh) => {
                    const muted = hlGid && hlGid !== sh.groomer_id;
                    const fname = sh.name.split(' ')[0];
                    const isMe = Number(sh.groomer_id) === myId;
                    return `
                      <button type="button" class="gcal-strip-seg ${muted ? 'is-muted' : ''}" data-toggle-groomer="${sh.groomer_id}"
                              style="background:${escapeHtml(sh.avatar_color)};"
                              title="Салон ${salonNum} (${escapeHtml(salon.short_name)}) · ${escapeHtml(sh.name)} (${sh.start_time}–${sh.end_time})">
                        <span>${escapeHtml(fname)}${isMe ? ' (Я)' : ''}</span>
                        <span class="seg-hours">${sh.start_time.slice(0, 2)}–${sh.end_time.slice(0, 2)}</span>
                      </button>`;
                  })
                  .join('')}
              </div>`;
          })
          .join('');

        return `
          <div class="gcal-strip-row ${isDimmed ? 'is-dimmed' : ''}" style="grid-template-columns:${colTemplate};"
               title="Графік грумерів · Салон ${salonNum} (${escapeHtml(salon.short_name)})">
            <div class="gcal-strip-label">
              <span class="gcal-salon-num ${salonNum === 2 ? 's2' : ''}">С${salonNum}</span>
            </div>
            ${cellsHtml}
          </div>`;
      })
      .join('');

    const hasOffOverrides = days.some((d) => d.offOverrides && d.offOverrides.length > 0);
    const offStripHtml = hasOffOverrides
      ? `
        <div class="gcal-strip-row" style="grid-template-columns:${colTemplate};">
          <div class="gcal-strip-label" style="color:#d93025;">Вих.</div>
          ${days
            .map((d) => {
              const offs = d.offOverrides || [];
              if (!offs.length) return `<div class="gcal-strip-cell"></div>`;
              return `
                <div class="gcal-strip-cell">
                  ${offs
                    .map(
                      (o) =>
                        `<span class="gcal-off-badge" title="${escapeHtml(o.name)}: ${escapeHtml(o.reason || 'Вихідний')}">${escapeHtml(o.name.split(' ')[0])} вих.</span>`
                    )
                    .join('')}
                </div>`;
            })
            .join('')}
        </div>`
      : '';

    const hoursLabels = [];
    for (let h = startHour; h < endHour; h++) {
      hoursLabels.push(
        `<div class="gcal-hour-label tabular" style="height:${pxPerHour}px;">${String(h).padStart(2, '0')}:00</div>`
      );
    }

    let gridLinesHtml = '';
    for (let h = startHour; h < endHour; h++) {
      const y = (h - startHour) * pxPerHour;
      gridLinesHtml += `<div class="gcal-hour-line" style="top:${y}px;"></div>`;
      gridLinesHtml += `<div class="gcal-half-line" style="top:${y + pxPerHour / 2}px;"></div>`;
    }

    const salonIdxMap = new Map(salons.map((s, idx) => [s.id, idx + 1]));

    const dayColsHtml = days
      .map((d) => {
        const dayBookingsSource =
          state.statusFilter === 'all'
            ? d.bookings
            : (d.allBookings || d.bookings).filter((bk) => bk.status === state.statusFilter);
        const dayBlocksSource = state.statusFilter === 'all' ? d.blocks : [];
        const dayCustomSlotsSource = state.statusFilter === 'all' ? d.customSlots || [] : [];

        const combined = [
          ...dayBookingsSource.map((bk) => ({ kind: 'booking', ...bk })),
          ...dayCustomSlotsSource.map((cs) => ({ kind: 'custom_slot', ...cs })),
          ...dayBlocksSource.map((bl) => ({ kind: 'block', ...bl })),
        ];
        const laidOut = layoutDayEvents(combined);

        const eventsHtml = laidOut
          .map((ev) => {
            const top = Math.max(0, ((ev.start_min - startHour * 60) / 60) * pxPerHour);
            const rawHeight = ((ev.end_min - ev.start_min) / 60) * pxPerHour;
            const height = Math.max(isWeek ? 24 : 38, rawHeight - 2);
            const colWidthPct = 100 / ev.totalCols;
            const leftPct = ev.col * colWidthPct;
            const muted = hlGid && hlGid !== ev.groomer_id;
            const isMine = Number(ev.groomer_id) === myId;

            if (ev.kind === 'custom_slot') {
              const salonNum = salonIdxMap.get(ev.salon_id) || 1;
              const groomerColor = ev.groomer_color || '#10b981';
              const firstName = (ev.groomer_name || '').split(' ')[0];
              const statusLabel = ev.isBooked ? `Зайнято${ev.bookedByCode ? ` · ${ev.bookedByCode}` : ''}` : 'Доступне';
              const tip = `${ev.isBooked ? 'Віконце (зайнято)' : 'Вільне віконце'} · ${ev.start_time}–${ev.end_time} (${ev.duration_min} хв) · Салон ${salonNum} · ${ev.groomer_name}${ev.note ? ` · ${ev.note}` : ''}`;

              if (isWeek) {
                return `
                  <div class="gcal-event is-custom-slot ${ev.isBooked ? 'is-slot-booked' : ''} ${muted ? 'is-muted' : ''}"
                       style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 1px); width:calc(${colWidthPct}% - 2px); --ev-bg:${escapeHtml(groomerColor)}; cursor:default;"
                       title="${escapeHtml(tip)}">
                    <div class="gcal-ev-title"><span class="gcal-slot-dot" style="background:${escapeHtml(groomerColor)};"></span>Віконце</div>
                    <div class="gcal-ev-meta">${escapeHtml(firstName)} · ${ev.duration_min}хв</div>
                    ${ev.isBooked && height >= 46 ? '<div style="margin-top:auto;"><span class="gcal-slot-pill is-booked">Зайнято</span></div>' : ''}
                  </div>`;
              }

              return `
                <div class="gcal-event is-custom-slot ${ev.isBooked ? 'is-slot-booked' : ''} ${muted ? 'is-muted' : ''}"
                     style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 2px); width:calc(${colWidthPct}% - 4px); --ev-bg:${escapeHtml(groomerColor)}; cursor:default;"
                     title="${escapeHtml(tip)}">
                  <div class="gcal-ev-title">
                    <span class="gcal-slot-dot" style="background:${escapeHtml(groomerColor)};"></span>
                    <span>${ev.isBooked ? 'Віконце (зайнято)' : 'Відкрите віконце'} · ${escapeHtml(ev.start_time)}–${escapeHtml(ev.end_time)}</span>
                  </div>
                  <div class="gcal-ev-meta">С${salonNum} · ${escapeHtml(ev.groomer_name)} · ${ev.duration_min} хв</div>
                  ${ev.note ? `<div class="gcal-ev-meta">💬 ${escapeHtml(ev.note)}</div>` : ''}
                  ${
                    height >= 58
                      ? `<div class="gcal-ev-sub">
                          <span>Онлайн-запис</span>
                          <span class="gcal-slot-pill ${ev.isBooked ? 'is-booked' : ''}">${escapeHtml(statusLabel)}</span>
                        </div>`
                      : ''
                  }
                </div>`;
            }

            if (ev.kind === 'block') {
              return `
                <div class="gcal-event is-block ${muted ? 'is-muted' : ''}"
                     style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 1px); width:calc(${colWidthPct}% - 2px); cursor:default;"
                     title="${escapeHtml(ev.reason)} · ${escapeHtml(ev.groomer_name)} (${ev.start_time}–${ev.end_time})">
                  <div class="gcal-ev-title">${escapeHtml(ev.reason)}</div>
                  ${!isWeek ? `<div class="gcal-ev-meta">${escapeHtml(ev.groomer_name.split(' ')[0])} · ${ev.start_time}–${ev.end_time}</div>` : ''}
                </div>`;
            }

            const bg = ev.groomer_color || '#1fa2df';
            const salonNum = salonIdxMap.get(ev.salon_id) || 1;
            const addonsShort = ev.addons?.length ? ` + ${ev.addons.map((a) => a.title.split(' ')[0]).join(', ')}` : '';
            const petLine =
              [ev.breed_name, ev.pet_name].filter(Boolean).join(' · ') ||
              ev.service_title ||
              ev.client_name ||
              ev.client_instagram ||
              ev.client_phone ||
              ev.booking_code;
            const contactLine = [ev.client_name, ev.client_phone].filter(Boolean).join(' · ');
            const igBadgeHtml = instagramLinkHtml(ev.client_instagram, { onSlot: true, stopPropagation: true });
            const commentText = [ev.client_notes, ev.groomer_notes]
              .map((s) => String(s || '').trim())
              .filter(Boolean)
              .join(' · ');

            const statusFlagDay =
              ev.status === 'pending'
                ? '<span class="gcal-ev-badge is-pending-badge">⏳ Очікує</span>'
                : ev.status === 'confirmed'
                ? '<span class="gcal-ev-badge">Підтверджено</span>'
                : ev.status === 'completed'
                ? '<span class="gcal-ev-badge">✓ Завершено</span>'
                : ev.status === 'no_show'
                ? '<span class="gcal-ev-badge is-noshow-badge">Не прийшов</span>'
                : ev.status === 'cancelled'
                ? '<span class="gcal-ev-badge is-noshow-badge">Скасовано</span>'
                : '';

            const statusFlagWeek =
              ev.status === 'pending'
                ? '<span class="gcal-ev-badge is-pending-badge">Очікує</span>'
                : ev.status === 'no_show'
                ? '<span class="gcal-ev-badge is-noshow-badge">Не пр.</span>'
                : ev.status === 'completed'
                ? '<span class="gcal-ev-badge">✓</span>'
                : ev.status === 'cancelled'
                ? '<span class="gcal-ev-badge is-noshow-badge">Скас.</span>'
                : '';

            const tooltipParts = [
              `${ev.start_time}–${ev.end_time}`,
              petLine,
              [ev.client_name, ev.client_phone, ev.client_instagram ? `IG: ${ev.client_instagram}` : '']
                .filter(Boolean)
                .join(' · '),
              commentText ? `Коментар: ${commentText}` : '',
              ev.price_display ? `${ev.price_display}${addonsShort}` : addonsShort.trim(),
              `${ev.groomer_name} (Салон ${salonNum})`,
            ].filter(Boolean);
            const tooltip = tooltipParts.join(' · ');

            if (isWeek) {
              const weekTitle = ev.pet_name || ev.breed_name || ev.client_name || ev.client_instagram || ev.client_phone || ev.booking_code;
              const weekSub = ev.breed_name && ev.breed_name !== weekTitle ? ev.breed_name : ev.client_name && ev.client_name !== weekTitle ? ev.client_name : '';
              return `
                <div class="gcal-event is-${ev.status} ${isMine ? 'is-my-slot' : ''} ${muted ? 'is-muted' : ''}"
                     style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 1px); width:calc(${colWidthPct}% - 2px); --ev-bg:${escapeHtml(bg)};"
                     data-view-booking="${ev.id}" title="${escapeHtml(tooltip)}">
                  <div class="gcal-ev-title">${escapeHtml(weekTitle)}</div>
                  ${weekSub ? `<div class="gcal-ev-meta">${escapeHtml(weekSub)}</div>` : ''}
                  ${commentText && height >= 42 ? `<div class="gcal-ev-comment">💬 ${escapeHtml(commentText)}</div>` : ''}
                  ${height >= 72 && ev.price_display ? `<div class="gcal-ev-meta tabular">${escapeHtml(ev.price_display)}</div>` : ''}
                  ${statusFlagWeek ? `<div style="margin-top:auto;">${statusFlagWeek}</div>` : ''}
                </div>`;
            }

            return `
              <div class="gcal-event is-${ev.status} ${isMine ? 'is-my-slot' : ''} ${muted ? 'is-muted' : ''}"
                   style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 2px); width:calc(${colWidthPct}% - 4px); --ev-bg:${escapeHtml(bg)};"
                   data-view-booking="${ev.id}" title="${escapeHtml(tooltip)}">
                <div class="gcal-ev-title">${escapeHtml(petLine)}</div>
                ${commentText ? `<div class="gcal-ev-comment">💬 ${escapeHtml(commentText)}</div>` : ''}
                ${contactLine ? `<div class="gcal-ev-meta gcal-ev-contact">${escapeHtml(contactLine)}</div>` : ''}
                ${igBadgeHtml && height >= 96 ? `<div class="gcal-ev-meta">${igBadgeHtml}</div>` : ''}
                ${ev.price_display || addonsShort ? `<div class="gcal-ev-meta tabular">${escapeHtml(ev.price_display)}${escapeHtml(addonsShort)}</div>` : ''}
                ${
                  height >= 64
                    ? `<div class="gcal-ev-sub">
                        <span>С${salonNum} · ${escapeHtml(ev.groomer_name.split(' ')[0])}${isMine ? ' ★' : ''}</span>
                        ${statusFlagDay}
                      </div>`
                    : ''
                }
              </div>`;
          })
          .join('');

        // Background pale-black notes (read-only in Groomer cabinet)
        const notesHtml = (d.notes || [])
          .map((n) => {
            const top = Math.max(0, ((n.start_min - startHour * 60) / 60) * pxPerHour);
            const rawHeight = ((n.end_min - n.start_min) / 60) * pxPerHour;
            const height = Math.max(isWeek ? 22 : 30, rawHeight - 2);
            const tip = `Нотатка (${n.start_time}–${n.end_time}): ${n.note_text}`;
            return `
              <div class="gcal-note" style="top:${top}px; height:${height}px; cursor:default;" title="${escapeHtml(tip)}">
                <div class="gcal-note-head">
                  <span class="tabular">${escapeHtml(n.start_time)}–${escapeHtml(n.end_time)}</span>
                  ${!isWeek ? '<span>Нотатка</span>' : ''}
                </div>
                <div class="gcal-note-text">${escapeHtml(n.note_text)}</div>
              </div>`;
          })
          .join('');

        let nowLineHtml = '';
        if (d.isToday && cal.kyivMinutes >= startHour * 60 && cal.kyivMinutes <= endHour * 60) {
          const nowTop = ((cal.kyivMinutes - startHour * 60) / 60) * pxPerHour;
          nowLineHtml = `<div class="gcal-now-line" style="top:${nowTop}px;"></div>`;
        }

        const colCls = [
          'gcal-day-col',
          d.isToday ? 'is-today-col' : '',
          d.dayOfWeek === 0 ? 'is-sunday-col' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return `
          <div class="${colCls}" data-day-col="${d.date}" data-start-hour="${startHour}" data-px-hour="${pxPerHour}" style="height:${totalHeight}px;">
            ${gridLinesHtml}
            ${notesHtml}
            ${nowLineHtml}
            ${eventsHtml}
          </div>`;
      })
      .join('');

    const slideClass = state.slideDir ? `slide-${state.slideDir}` : '';

    return `
      <div class="gcal-shell ${isWeek ? 'is-week' : 'is-day'}">
        <div class="gcal-toolbar">
          <div class="gcal-toolbar-left">
            <div class="gcal-nav-arrows">
              <button type="button" class="gcal-icon-btn" id="gcal-prev" aria-label="Попередній ${isWeek ? 'тиждень' : 'день'}" title="Назад">‹</button>
              <button type="button" class="gcal-icon-btn" id="gcal-next" aria-label="Наступний ${isWeek ? 'тиждень' : 'день'}" title="Вперед">›</button>
            </div>
            <h2 class="gcal-month-title">${escapeHtml(formatCalendarTitle(cal))}</h2>
          </div>

          <div class="gcal-toolbar-right">
            <button type="button" class="gcal-today-btn" id="gcal-today" title="Перейти на сьогодні">
              <span class="gcal-today-cal-box tabular">${todayNum}</span>
              <span>Сьогодні</span>
            </button>
            <input type="date" id="groomer-date-picker" class="input gcal-date-input" value="${state.selectedDate}" aria-label="Обрати дату" />
          </div>
        </div>

        <div class="gcal-legend" aria-label="Кольори майстрів">
          ${legendHtml}
        </div>

        <div class="gcal-swipe-viewport" id="gcal-swipe-viewport">
          <div class="gcal-swipe-content ${slideClass}" id="gcal-swipe-content">
            <div class="gcal-sticky-top">
              ${daysHeadHtml}
              <div class="gcal-salon-strips">
                ${salonStripsHtml}
                ${offStripHtml}
              </div>
            </div>

            <div class="gcal-body" style="grid-template-columns:${colTemplate};">
              <div class="gcal-hours-col" style="height:${totalHeight}px;">
                ${hoursLabels.join('')}
              </div>
              ${dayColsHtml}
            </div>
          </div>
        </div>
      </div>`;
  }

  function buildBookingListHtml(cal, myId) {
    const todayNum = parseUtcDate(cal.today).getUTCDate();
    const hlGid = state.highlightGroomerId;
    const listHeader = `
      <div class="gcal-shell" style="margin-bottom:12px;">
        <div class="gcal-toolbar" style="border-bottom:none;">
          <div class="gcal-toolbar-left">
            <div class="gcal-nav-arrows">
              <button type="button" class="gcal-icon-btn" id="gcal-prev" aria-label="Попередній день">‹</button>
              <button type="button" class="gcal-icon-btn" id="gcal-next" aria-label="Наступний день">›</button>
            </div>
            <h2 class="gcal-month-title">${escapeHtml(formatDateHuman(state.selectedDate, cal.today))}</h2>
          </div>
          <div class="gcal-toolbar-right">
            <button type="button" class="gcal-today-btn" id="gcal-today">
              <span class="gcal-today-cal-box tabular">${todayNum}</span>
              <span>Сьогодні</span>
            </button>
            <input type="date" id="groomer-date-picker" class="input gcal-date-input" value="${state.selectedDate}" />
          </div>
        </div>
      </div>`;

    const dayNotes = cal.notes || [];
    const notesStripHtml = dayNotes.length
      ? `<div style="display:flex; flex-direction:column; gap:6px; margin-bottom:12px;">
          ${dayNotes
            .map(
              (n) => `
            <div class="gcal-note-list-item" style="cursor:default;">
              <strong class="tabular">${escapeHtml(n.start_time)}–${escapeHtml(n.end_time)}</strong>
              <span>${escapeHtml(n.note_text)}</span>
            </div>`
            )
            .join('')}
        </div>`
      : '';

    const filteredBookings = (cal.bookings || []).filter((bk) => {
      if (hlGid && Number(bk.groomer_id) !== hlGid) return false;
      if (state.statusFilter === 'all') return bk.status !== 'cancelled';
      return bk.status === state.statusFilter;
    });

    if (!filteredBookings.length) {
      return `${listHeader}${notesStripHtml}<div class="empty-state"><h4>Записів за обраним фільтром немає</h4><p>Змініть дату або фільтр, щоб переглянути інші записи.</p></div>`;
    }

    return `
      ${listHeader}
      ${notesStripHtml}
      <div class="booking-cards two-col">
        ${filteredBookings
          .map((bk) => {
            const igHtml = instagramLinkHtml(bk.client_instagram, { stopPropagation: true });
            const isMine = Number(bk.groomer_id) === myId;
            const titleText =
              [bk.pet_name, bk.breed_name].filter(Boolean).join(' · ') ||
              bk.service_title ||
              bk.client_name ||
              bk.client_instagram ||
              bk.client_phone ||
              bk.booking_code;
            const clientLabel =
              bk.client_name && bk.client_phone
                ? `${bk.client_name} (${bk.client_phone})`
                : bk.client_name || bk.client_phone || '';
            const commentText = [bk.client_notes, bk.groomer_notes]
              .map((s) => String(s || '').trim())
              .filter(Boolean)
              .join(' · ');
            return `
          <article class="b-card is-${bk.status}" data-view-booking="${bk.id}" style="cursor:pointer; border-left: 5px solid ${bk.status === 'no_show' ? '#78909c' : escapeHtml(bk.groomer_color || '#1fa2df')};">
            <div class="b-card-top">
              <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                <span class="b-time-badge tabular">${bk.start_time}–${bk.end_time}</span>
                <span style="font-size:0.75rem; font-weight:800; color:var(--ink-400);">${escapeHtml(bk.booking_code)}</span>
              </div>
              ${statusBadge(bk.status)}
            </div>
            <h3 class="b-pet-title">${bk.pet_type === 'cat' ? '🐱' : '🐶'} ${escapeHtml(titleText)}</h3>
            ${bk.service_title ? `<div class="b-service-line">${escapeHtml(bk.service_title)}</div>` : ''}
            <div class="b-meta-row">
              <span>📍 ${escapeHtml(bk.salon_short_name)}</span>
              <span><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${escapeHtml(bk.groomer_color || '#1fa2df')};margin-right:4px;"></span>${escapeHtml(bk.groomer_name)}${isMine ? ' (Я)' : ''}</span>
              ${clientLabel ? `<span>👤 ${escapeHtml(clientLabel)}</span>` : ''}
              ${igHtml}
              ${bk.price_display ? `<strong class="tabular">${escapeHtml(bk.price_display)}</strong>` : ''}
            </div>
            ${commentText ? `<div class="b-note-box">💬 <strong>Коментар:</strong> ${escapeHtml(commentText)}</div>` : ''}
          </article>`;
          })
          .join('')}
      </div>`;
  }

  function bindCalendarSwipe(viewport, content) {
    let startX = 0;
    let startY = 0;
    let dx = 0;
    let dy = 0;
    let lock = null;
    let pointerDown = false;

    viewport.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length !== 1) return;
        const t = e.touches[0];
        startX = t.clientX;
        startY = t.clientY;
        dx = 0;
        dy = 0;
        lock = null;
      },
      { passive: true }
    );

    viewport.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length !== 1) return;
        const t = e.touches[0];
        dx = t.clientX - startX;
        dy = t.clientY - startY;

        if (!lock && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
          lock = Math.abs(dx) > Math.abs(dy) * 1.1 ? 'h' : 'v';
        }
        if (lock === 'h') {
          e.preventDefault();
          content.classList.add('is-dragging');
          const damped = Math.max(-72, Math.min(72, dx * 0.55));
          content.style.transform = `translateX(${damped}px)`;
        }
      },
      { passive: false }
    );

    const finishTouch = () => {
      content.classList.remove('is-dragging');
      content.style.transform = '';
      if (lock === 'h' && Math.abs(dx) >= 40) {
        stepCalendar(dx < 0 ? 1 : -1);
      }
      lock = null;
    };

    viewport.addEventListener('touchend', finishTouch, { passive: true });
    viewport.addEventListener('touchcancel', finishTouch, { passive: true });

    viewport.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      if (e.target.closest('button, input, select, a, .gcal-event, .gcal-note')) return;
      pointerDown = true;
      startX = e.clientX;
      startY = e.clientY;
      dx = 0;
      dy = 0;
      lock = null;
      try {
        viewport.setPointerCapture(e.pointerId);
      } catch {}
    });

    viewport.addEventListener('pointermove', (e) => {
      if (!pointerDown || e.pointerType !== 'mouse') return;
      dx = e.clientX - startX;
      dy = e.clientY - startY;
      if (!lock && (Math.abs(dx) > 12 || Math.abs(dy) > 12)) {
        lock = Math.abs(dx) > Math.abs(dy) * 1.1 ? 'h' : 'v';
      }
      if (lock === 'h') {
        content.classList.add('is-dragging');
        const damped = Math.max(-72, Math.min(72, dx * 0.5));
        content.style.transform = `translateX(${damped}px)`;
      }
    });

    const finishMouse = (e) => {
      if (!pointerDown) return;
      pointerDown = false;
      try {
        if (e && viewport.hasPointerCapture?.(e.pointerId)) {
          viewport.releasePointerCapture(e.pointerId);
        }
      } catch {}
      content.classList.remove('is-dragging');
      content.style.transform = '';
      if (lock === 'h' && Math.abs(dx) >= 48) {
        stepCalendar(dx < 0 ? 1 : -1);
      }
      lock = null;
    };

    viewport.addEventListener('pointerup', finishMouse);
    viewport.addEventListener('pointercancel', finishMouse);
  }

  function closeGroomerModal() {
    document.getElementById('groomer-modal')?.classList.remove('open');
  }

  function openReadOnlyBookingModal(bk) {
    const modal = document.getElementById('groomer-modal');
    const title = document.getElementById('groomer-modal-title');
    const body = document.getElementById('groomer-modal-body');
    if (!modal || !title || !body) return;

    title.textContent = `Запис ${bk.booking_code || ''}`;
    const igLink = instagramLinkHtml(bk.client_instagram);
    const petLine = [bk.pet_name, bk.breed_name].filter(Boolean).join(' · ') || '—';
    const addonsText = bk.addons?.length ? bk.addons.map((a) => a.title).join(', ') : '';
    const commentText = [bk.client_notes, bk.groomer_notes]
      .map((s) => String(s || '').trim())
      .filter(Boolean)
      .join('\n');

    body.innerHTML = `
      <div style="display:grid; gap:12px;">
        <div class="summary-box">
          <div class="summary-row"><span>Статус</span><strong>${statusBadge(bk.status)}</strong></div>
          <div class="summary-row"><span>Салон</span><strong>${escapeHtml(bk.salon_short_name || '')}</strong></div>
          <div class="summary-row"><span>Майстер</span><strong><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${escapeHtml(bk.groomer_color || '#1fa2df')};margin-right:5px;"></span>${escapeHtml(bk.groomer_name || '')}</strong></div>
          <div class="summary-row"><span>Дата і час</span><strong class="tabular">${escapeHtml(formatDateHuman(bk.date, state.today))} · ${escapeHtml(bk.start_time)}–${escapeHtml(bk.end_time)} (${bk.duration_min} хв)</strong></div>
          <div class="summary-row"><span>Улюбленець</span><strong>${bk.pet_type === 'cat' ? '🐱' : '🐶'} ${escapeHtml(petLine)}</strong></div>
          ${bk.service_title ? `<div class="summary-row"><span>Послуга</span><strong>${escapeHtml(bk.service_title)}</strong></div>` : ''}
          ${addonsText ? `<div class="summary-row"><span>Додатково</span><strong>${escapeHtml(addonsText)}</strong></div>` : ''}
          ${bk.price_display ? `<div class="summary-row"><span>Вартість</span><strong class="tabular">${escapeHtml(bk.price_display)}</strong></div>` : ''}
          ${bk.client_name ? `<div class="summary-row"><span>Клієнт</span><strong>${escapeHtml(bk.client_name)}</strong></div>` : ''}
          ${bk.client_phone ? `<div class="summary-row"><span>Телефон</span><strong><a href="tel:${escapeHtml(bk.client_phone)}">${escapeHtml(bk.client_phone)}</a></strong></div>` : ''}
          ${igLink ? `<div class="summary-row"><span>Instagram</span><strong>${igLink}</strong></div>` : ''}
        </div>

        ${
          commentText
            ? `<div class="b-note-box" style="white-space:pre-wrap;">💬 <strong>Коментар:</strong><br/>${escapeHtml(commentText)}</div>`
            : ''
        }

        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          <span style="font-size:0.78rem; color:var(--ink-500);">Перегляд без редагування · зміни вносить адміністратор</span>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-groomer-modal-ok">Закрити</button>
        </div>
      </div>
    `;

    modal.classList.add('open');
    document.getElementById('btn-groomer-modal-ok')?.addEventListener('click', closeGroomerModal);
  }

  // --- PERSONAL MONTHLY SCHEDULE & PAYROLL TABLE (1-to-1 with Admin Table) ---
  const pendingCellSaves = new Map();
  let saveIndicatorHideTimer = null;

  function setSaveIndicator(mode, label) {
    const pill = document.getElementById('msheet-save-pill');
    if (!pill) return;
    if (saveIndicatorHideTimer) {
      clearTimeout(saveIndicatorHideTimer);
      saveIndicatorHideTimer = null;
    }
    pill.textContent = label;
    pill.classList.remove('saving', 'visible');
    if (mode === 'saving') {
      pill.classList.add('saving', 'visible');
    } else if (mode === 'saved') {
      pill.classList.add('visible');
      saveIndicatorHideTimer = setTimeout(() => {
        pill.classList.remove('visible');
      }, 2200);
    }
  }

  async function persistCellNow(payload) {
    setSaveIndicator('saving', 'Збереження…');
    try {
      await api('/api/groomer/monthly-sheet/cell', {
        method: 'PUT',
        body: payload,
      });
      if (!pendingCellSaves.size) {
        setSaveIndicator('saved', '✓ Збережено');
      }
    } catch (err) {
      setSaveIndicator('idle', '');
      toast(err.message || 'Помилка збереження комірки', 'error');
    }
  }

  function queueCellSave(key, payload, immediate = false) {
    const prev = pendingCellSaves.get(key);
    if (prev && prev.timer) clearTimeout(prev.timer);
    const merged = prev ? { ...prev.payload, ...payload } : { ...payload };

    if (immediate) {
      pendingCellSaves.delete(key);
      return persistCellNow(merged);
    }

    setSaveIndicator('saving', 'Збереження…');
    const timer = setTimeout(() => {
      pendingCellSaves.delete(key);
      persistCellNow(merged);
    }, 550);
    pendingCellSaves.set(key, { timer, payload: merged });
  }

  async function flushPendingCellSaves() {
    if (!pendingCellSaves.size) return;
    const entries = [...pendingCellSaves.entries()];
    pendingCellSaves.clear();
    await Promise.all(
      entries.map(([, item]) => {
        if (item.timer) clearTimeout(item.timer);
        return persistCellNow(item.payload);
      })
    );
  }

  function updateLiveTotalsDom(gid) {
    const sheet = state.monthlySheet;
    if (!sheet) return;
    const t = computePersonalTotals(sheet, gid);
    sheet.totals[gid] = t;

    const elH1 = document.querySelector(`[data-sum-half1="${gid}"]`);
    const elH2 = document.querySelector(`[data-sum-half2="${gid}"]`);
    const elTot = document.querySelector(`[data-sum-total="${gid}"]`);
    if (elH1) elH1.textContent = formatSumVal(t.firstHalf);
    if (elH2) elH2.textContent = formatSumVal(t.secondHalf);
    if (elTot) elTot.textContent = formatSumVal(t.monthTotal);

    const grandEl = document.getElementById('msheet-grand-total');
    if (grandEl) {
      grandEl.textContent = `Разом за місяць: ${formatSumVal(t.monthTotal)} грн`;
    }
  }

  function renderScheduleView(root) {
    const sheet = state.monthlySheet;
    if (!sheet || !sheet.groomers?.length) {
      root.innerHTML = '<div class="card"><div class="empty-state">Завантаження графіка на місяць…</div></div>';
      return;
    }

    const g = sheet.groomers[0];
    const totals = computePersonalTotals(sheet, g.id);
    sheet.totals[g.id] = totals;

    const curYear = sheet.currentMonth.split('-')[0];
    const quickMonths = sheet.quickMonths || [sheet.month];
    const isPastMonth = !quickMonths.includes(sheet.month);
    const monthPillsList = isPastMonth ? [sheet.month, ...quickMonths] : quickMonths;

    const formatPillLabel = (ym) => {
      const [y] = ym.split('-');
      const base = formatMonthLabel(ym, false);
      return y !== curYear ? `${base} '${y.slice(2)}` : base;
    };

    const canGoNext = sheet.month < sheet.maxMonth;
    const mmStr = sheet.month.split('-')[1];
    const bodyRowsHtml = [];

    for (const d of sheet.days) {
      const ddStr = String(d.day).padStart(2, '0');
      const dowStr = DOW_SHORT[d.dayOfWeek] || '';
      const dateCls = [
        'msheet-date-cell',
        d.dayOfWeek === 0 ? 'is-sunday' : '',
        d.isToday ? 'is-today' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const gDay = d.groomers[g.id];
      const isWork = Boolean(gDay?.isWorking);
      const stateCls = isWork ? 'is-work' : 'is-off';
      const styleAttr = isWork
        ? `style="--m-color:${escapeHtml(g.avatar_color)}; --m-tint:${hexToPastelTint(g.avatar_color, 0.22)};"`
        : '';

      for (let slot = 0; slot < 4; slot++) {
        const isLastSlot = slot === 3;
        const row = gDay?.rows?.[slot] || { breed: '', isAutoBreed: false, salary: null };
        const shiftBtnHtml =
          slot === 0
            ? `<button type="button" class="msheet-shift-btn ${isWork ? '' : 'is-off'}"
                       data-cycle-shift="${g.id}" data-date="${d.date}"
                       data-working="${isWork ? '1' : '0'}" data-salon-id="${gDay?.salonId || ''}"
                       title="${
                         isWork
                           ? `Салон ${gDay?.salonNum || 1} (${gDay?.shiftText || '10:00–18:00'}) · натисніть, щоб змінити салон або поставити вихідний`
                           : 'Вихідний · натисніть, щоб поставити робочу зміну'
                       }">${isWork ? gDay?.salonNum || '1' : 'В'}</button>`
            : '';

        const salaryVal =
          row.salary !== null && row.salary !== undefined ? String(row.salary) : '';

        bodyRowsHtml.push(`
          <tr class="msheet-day-row ${isLastSlot ? 'msheet-row-last' : ''}" data-day="${d.day}" data-slot="${slot}">
            ${
              slot === 0
                ? `<td rowspan="4" class="${dateCls}">
                    <span class="msheet-date-dow">${escapeHtml(dowStr)}</span>
                    <span class="msheet-date-num tabular">${ddStr}.${mmStr}</span>
                  </td>`
                : ''
            }
            <td class="msheet-cell ${stateCls} m-col-start" ${styleAttr}>
              <div class="msheet-cell-inner">
                ${shiftBtnHtml}
                <input type="text"
                       class="msheet-input msheet-input-breed ${row.isAutoBreed ? 'is-auto' : ''}"
                       data-gid="${g.id}" data-date="${d.date}" data-day="${d.day}" data-slot="${slot}"
                       value="${escapeHtml(row.breed || '')}"
                       title="${escapeHtml(row.breed || (row.isAutoBreed ? 'Підтягнуто із запису' : ''))}"
                       autocomplete="off" />
              </div>
            </td>
            <td class="msheet-cell ${stateCls} m-col-end" ${styleAttr}>
              <input type="text" inputmode="decimal"
                     class="msheet-input msheet-input-salary"
                     data-gid="${g.id}" data-date="${d.date}" data-day="${d.day}" data-slot="${slot}"
                     value="${escapeHtml(salaryVal)}"
                     autocomplete="off" />
            </td>
          </tr>`);
      }

      // Automatic subtotal row between day 15 and day 16 (sums days 1..15)
      if (d.day === 15) {
        bodyRowsHtml.push(`
          <tr class="msheet-summary-row is-half" data-summary="half1">
            <td class="msheet-sum-date tabular">1–15</td>
            <td class="msheet-sum-label">Сума 1–15</td>
            <td class="msheet-sum-val m-col-end tabular" data-sum-half1="${g.id}">${formatSumVal(totals.firstHalf)}</td>
          </tr>`);
      }
    }

    // End-of-month subtotal (days 16..end) + Full month total right below it
    bodyRowsHtml.push(`
      <tr class="msheet-summary-row is-half" data-summary="half2">
        <td class="msheet-sum-date tabular">16–${sheet.daysInMonth}</td>
        <td class="msheet-sum-label">Сума 16–${sheet.daysInMonth}</td>
        <td class="msheet-sum-val m-col-end tabular" data-sum-half2="${g.id}">${formatSumVal(totals.secondHalf)}</td>
      </tr>
      <tr class="msheet-summary-row is-month-total" data-summary="total">
        <td class="msheet-sum-date">Місяць</td>
        <td class="msheet-sum-label">За місяць</td>
        <td class="msheet-sum-val m-col-end tabular" data-sum-total="${g.id}">${formatSumVal(totals.monthTotal)}</td>
      </tr>`);

    root.innerHTML = `
      <div class="msheet-shell is-personal">
        <div class="msheet-toolbar">
          <div class="msheet-month-nav">
            <button type="button" class="msheet-nav-btn" id="msheet-prev-month" aria-label="Попередній місяць" title="Попередній місяць">‹</button>
            <div class="msheet-month-pills" role="tablist" aria-label="Вибір місяця">
              ${monthPillsList
                .map(
                  (ym) => `
                <button type="button" class="msheet-month-btn ${ym === sheet.month ? 'active' : ''}" data-select-month="${ym}">
                  ${escapeHtml(formatPillLabel(ym))}
                </button>`
                )
                .join('')}
            </div>
            <button type="button" class="msheet-nav-btn" id="msheet-next-month" aria-label="Наступний місяць" title="${canGoNext ? 'Наступний місяць' : 'Доступно до +2 місяців наперед'}" ${canGoNext ? '' : 'disabled'}>›</button>
          </div>

          <div class="msheet-status-meta">
            <span class="msheet-save-pill" id="msheet-save-pill">✓ Збережено</span>
            <span class="msheet-grand-badge tabular" id="msheet-grand-total">Разом за місяць: ${formatSumVal(totals.monthTotal)} грн</span>
          </div>
        </div>

        <div class="msheet-hint-bar">
          <div class="msheet-legend-items">
            <span class="msheet-swatch-key"><span class="msheet-swatch-box" style="background:${hexToPastelTint(g.avatar_color, 0.3)}; border-color:${escapeHtml(g.avatar_color)};"></span> Колір майстра — робочий</span>
            <span class="msheet-swatch-key"><span class="msheet-swatch-box off"></span> Зелений — вихідний</span>
            <span class="msheet-swatch-key"><strong>1 / 2 / В</strong> — змінити філію або вихідний</span>
          </div>
          <span>Порода підтягується з записів до сьогодні · всі клітинки редагуються</span>
        </div>

        <div class="msheet-viewport" id="msheet-viewport">
          <table class="msheet-table">
            <colgroup>
              <col style="width:54px;" />
              <col style="width:calc((100% - 54px) * 0.67);" />
              <col style="width:calc((100% - 54px) * 0.33);" />
            </colgroup>
            <thead>
              <tr class="msheet-head-masters">
                <th class="msheet-corner">Дата</th>
                <th colspan="2" class="m-col-end" style="background:${escapeHtml(g.avatar_color)};">${escapeHtml(g.name)}</th>
              </tr>
              <tr class="msheet-head-sub">
                <th class="msheet-sub-date"></th>
                <th>Порода</th>
                <th class="m-col-end">ЗП</th>
              </tr>
            </thead>
            <tbody>
              ${bodyRowsHtml.join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    // Month switcher buttons
    const switchMonth = async (targetYm) => {
      if (!targetYm || targetYm === sheet.month) return;
      if (targetYm > sheet.maxMonth) return;
      await flushPendingCellSaves();
      try {
        await loadSchedule(targetYm);
      } catch (err) {
        toast(err.message || 'Не вдалося завантажити місяць', 'error');
      }
    };

    document.getElementById('msheet-prev-month')?.addEventListener('click', () => {
      switchMonth(shiftMonthStr(sheet.month, -1));
    });
    document.getElementById('msheet-next-month')?.addEventListener('click', () => {
      if (canGoNext) switchMonth(shiftMonthStr(sheet.month, 1));
    });
    root.querySelectorAll('[data-select-month]').forEach((btn) => {
      btn.addEventListener('click', () => switchMonth(btn.dataset.selectMonth));
    });

    // Cycle shift badge (Salon 1 -> Salon 2 -> Day Off -> Salon 1)
    const viewport = document.getElementById('msheet-viewport');
    root.querySelectorAll('[data-cycle-shift]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await flushPendingCellSaves();
        const dateStr = btn.dataset.date;
        const wasWorking = btn.dataset.working === '1';
        const prevSalonId = Number(btn.dataset.salonId) || 0;
        const salons = sheet.salons || [];
        const s1 = salons[0]?.id || 1;
        const s2 = salons[1]?.id || s1;

        let nextWorking = true;
        let nextSalonId = s1;
        if (!wasWorking) {
          nextWorking = true;
          nextSalonId = s1;
        } else if (prevSalonId === s1 && s2 !== s1) {
          nextWorking = true;
          nextSalonId = s2;
        } else {
          nextWorking = false;
          nextSalonId = prevSalonId || s1;
        }

        const scrollY = window.scrollY;
        const vpTop = viewport ? viewport.scrollTop : 0;
        try {
          await api('/api/groomer/overrides', {
            method: 'POST',
            body: {
              date: dateStr,
              salonId: nextSalonId,
              isWorking: nextWorking,
              startTime: '10:00',
              endTime: '18:00',
              reason: nextWorking ? 'Спецзміна' : 'Вихідний',
            },
          });
          await loadSchedule(sheet.month);
          window.scrollTo(0, scrollY);
          const newVp = document.getElementById('msheet-viewport');
          if (newVp) newVp.scrollTop = vpTop;
          toast(
            nextWorking
              ? `Зміна встановлена: Салон ${nextSalonId === s1 ? 1 : 2}`
              : 'Поставлено вихідний',
            'success'
          );
        } catch (err) {
          toast(err.message || 'Помилка зміни графіка', 'error');
        }
      });
    });

    const getModelRow = (dayNum, slot) => {
      const dayObj = sheet.days.find((x) => x.day === dayNum);
      return dayObj?.groomers?.[g.id]?.rows?.[slot] || null;
    };

    // Breed inputs (manual override, autosaved)
    root.querySelectorAll('.msheet-input-breed').forEach((inp) => {
      const dateStr = inp.dataset.date;
      const dayNum = Number(inp.dataset.day);
      const slot = Number(inp.dataset.slot);
      const key = `${dateStr}|${slot}|breed`;

      const handleBreedSave = (immediate) => {
        const val = inp.value;
        inp.classList.remove('is-auto');
        inp.title = val;
        const mRow = getModelRow(dayNum, slot);
        if (mRow) {
          mRow.breed = val;
          mRow.isAutoBreed = false;
        }
        queueCellSave(key, { date: dateStr, slotIndex: slot, breedText: val }, immediate);
      };

      inp.addEventListener('input', () => handleBreedSave(false));
      inp.addEventListener('blur', () => {
        if (pendingCellSaves.has(key)) handleBreedSave(true);
      });
    });

    // Salary inputs (numeric, live subtotal & monthly total updates, autosaved)
    root.querySelectorAll('.msheet-input-salary').forEach((inp) => {
      const dateStr = inp.dataset.date;
      const dayNum = Number(inp.dataset.day);
      const slot = Number(inp.dataset.slot);
      const key = `${dateStr}|${slot}|salary`;

      const handleSalaryChange = (immediate) => {
        const parsed = parseSalaryInput(inp.value);
        if (!parsed.valid) {
          inp.style.color = '#c62828';
          return;
        }
        inp.style.color = '';
        const mRow = getModelRow(dayNum, slot);
        if (mRow) {
          mRow.salary = parsed.value;
        }
        updateLiveTotalsDom(g.id);
        queueCellSave(
          key,
          { date: dateStr, slotIndex: slot, salary: parsed.empty ? null : parsed.value },
          immediate
        );
      };

      inp.addEventListener('input', () => handleSalaryChange(false));
      inp.addEventListener('blur', () => {
        const parsed = parseSalaryInput(inp.value);
        if (!parsed.valid) {
          toast('Введіть коректне число у колонку зарплати', 'error');
          const mRow = getModelRow(dayNum, slot);
          inp.value = mRow && mRow.salary !== null ? String(mRow.salary) : '';
          inp.style.color = '';
          return;
        }
        if (pendingCellSaves.has(key)) {
          handleSalaryChange(true);
        }
      });
    });

    // Enter -> move focus directly to the row below in same column
    root.querySelectorAll('.msheet-input').forEach((inp) => {
      inp.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const isSalary = inp.classList.contains('msheet-input-salary');
        const colInputs = [...root.querySelectorAll(isSalary ? '.msheet-input-salary' : '.msheet-input-breed')];
        const idx = colInputs.indexOf(inp);
        if (idx >= 0 && idx + 1 < colInputs.length) {
          colInputs[idx + 1].focus();
          colInputs[idx + 1].select?.();
        } else {
          inp.blur();
        }
      });
    });
  }

  function bindEvents() {
    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      await performLogin(
        document.getElementById('login-user').value,
        document.getElementById('login-pass').value
      );
    });

    document.getElementById('btn-logout').addEventListener('click', async () => {
      await flushPendingCellSaves();
      await api('/api/auth/logout', { method: 'POST' });
      state.user = null;
      state.calendar = null;
      state.monthlySheet = null;
      showAuth();
    });

    document.getElementById('btn-close-groomer-modal')?.addEventListener('click', closeGroomerModal);
    document.getElementById('groomer-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'groomer-modal') closeGroomerModal();
    });

    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await flushPendingCellSaves();
        state.tab = btn.dataset.tab;
        syncTabButtons();
        if (state.tab === 'calendar') await loadCalendar(state.selectedDate);
        else if (state.tab === 'schedule') await loadSchedule();
      });
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
