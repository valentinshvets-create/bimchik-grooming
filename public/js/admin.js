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
    formatMoney,
    instagramLinkHtml,
    statusBadge,
    tierBadge,
    initials,
  } = window.Bimchik;

  const MONTHS_NOM = [
    'Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень',
    'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень',
  ];

  const MONTHS_SHORT = [
    'січ.', 'лют.', 'бер.', 'квіт.', 'трав.', 'черв.',
    'лип.', 'серп.', 'вер.', 'жовт.', 'лист.', 'груд.',
  ];

  const GROOMER_PALETTE = [
    '#D81B60', // Малиновий
    '#F4511E', // Коралово-помаранчевий
    '#3F51B5', // Індиго
    '#E09F00', // Золотий
    '#8E24AA', // Фіолетовий
    '#0288D1', // Блакитний
    '#795548', // Шоколадний
    '#546E7A', // Графітовий
    '#FF7043', // Теракотовий
    '#5E35B1', // Аметистовий
  ];

  const state = {
    user: null,
    tab: 'bookings', // bookings | groomers | services | salons
    viewMode: 'day', // day | week | list
    groomersSubTab: 'monthly', // monthly | settings
    salonId: 'all',
    statusFilter: 'all', // all | pending | confirmed | completed | no_show | cancelled
    highlightGroomerId: null,
    selectedDate: '',
    today: '',
    calendar: null,
    overview: null,
    groomers: [],
    sheetMonth: '',
    monthlySheet: null,
    mobileMasterOffset: 0,
    msheetSlideDir: null,
    services: [],
    serviceCat: 'dog_complex',
    serviceSearch: '',
    analytics: null,
    telegram: null,
    slideDir: null, // 'from-right' | 'from-left' | null
    navigating: false,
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

  function computeMonthlyTotals(sheet) {
    const totals = {};
    let grandTotal = 0;
    for (const g of sheet.groomers) {
      totals[g.id] = { firstHalf: 0, secondHalf: 0, monthTotal: 0 };
    }
    for (const d of sheet.days) {
      for (const g of sheet.groomers) {
        const gDay = d.groomers[g.id];
        if (!gDay) continue;
        for (const r of gDay.rows) {
          if (r.salary !== null && r.salary !== undefined && Number.isFinite(Number(r.salary))) {
            const val = Number(r.salary);
            if (d.day <= 15) totals[g.id].firstHalf += val;
            else totals[g.id].secondHalf += val;
            totals[g.id].monthTotal += val;
            grandTotal += val;
          }
        }
      }
    }
    return { totals, grandTotal };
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

  function minutesToHHMM(mins) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  /**
   * True Google Calendar interval-packing layout:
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
    document.getElementById('panel-brand').innerHTML = brandLogoHtml('Адмін-панель');
    bindEvents();
    await checkSession();
  }

  async function checkSession() {
    try {
      const { user } = await api('/api/auth/me');
      if (user && user.role === 'admin') {
        state.user = user;
        showWorkspace();
        await loadAllForTab();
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
      if (res.user.role !== 'admin') {
        toast('Цей акаунт не має прав адміністратора', 'error');
        return;
      }
      toast('Вхід виконано!', 'success');
      await checkSession();
    } catch (err) {
      toast(err.message || 'Невірний логін або пароль', 'error');
    }
  }

  async function loadAllForTab() {
    if (state.tab === 'bookings') {
      await loadCalendar();
      if (!state.groomers.length) {
        const gRes = await api('/api/admin/groomers');
        state.groomers = gRes.groomers;
      }
    } else if (state.tab === 'groomers') {
      const promises = [loadMonthlySheet(state.sheetMonth), api('/api/admin/groomers')];
      if (!state.calendar) promises.push(loadCalendar());
      const [, gRes] = await Promise.all(promises);
      state.groomers = gRes.groomers;
    } else if (state.tab === 'services') {
      const sRes = await api('/api/admin/services');
      state.services = sRes.services;
    } else if (state.tab === 'salons') {
      const [, anRes, tgRes] = await Promise.all([
        loadCalendar(),
        api('/api/admin/analytics'),
        api('/api/admin/telegram'),
      ]);
      state.analytics = anRes;
      state.telegram = tgRes.config;
    }
    renderTab();
  }

  async function loadMonthlySheet(monthStr = state.sheetMonth) {
    const params = new URLSearchParams();
    if (monthStr) params.set('month', monthStr);
    const qs = params.toString();
    const data = await api(`/api/admin/monthly-sheet${qs ? `?${qs}` : ''}`);
    state.monthlySheet = data;
    state.sheetMonth = data.month;
    const maxOffset = Math.max(0, (data.groomers?.length || 0) - 2);
    if (state.mobileMasterOffset > maxOffset) state.mobileMasterOffset = maxOffset;
    return data;
  }

  async function loadCalendar(dateStr = state.selectedDate) {
    const baseDate = dateStr || state.selectedDate || state.today || '';
    const isWeek = state.viewMode === 'week';
    const startDate = isWeek && baseDate ? getMondayOfWeek(baseDate) : baseDate;
    const params = new URLSearchParams();
    if (startDate) params.set('startDate', startDate);
    params.set('days', isWeek ? '7' : '1');
    if (state.salonId && state.salonId !== 'all') params.set('salonId', String(state.salonId));

    const data = await api(`/api/admin/calendar?${params}`);
    state.calendar = data;
    state.today = data.today;
    state.selectedDate = baseDate || data.today;
    // Keep compatibility for tabs & modals reading state.overview.salons
    state.overview = {
      date: state.selectedDate,
      today: data.today,
      salons: data.salons,
      bookings: data.bookings,
      kpi: data.kpi,
    };
  }

  async function stepCalendar(delta) {
    if (state.navigating || !state.calendar) return;
    state.navigating = true;
    try {
      const stepDays = state.viewMode === 'week' ? delta * 7 : delta;
      const anchor = state.selectedDate || state.today;
      state.selectedDate = addDays(anchor, stepDays);
      state.slideDir = delta > 0 ? 'from-right' : 'from-left';
      await loadCalendar(state.selectedDate);
      renderTab();
    } finally {
      state.navigating = false;
    }
  }

  function renderTab() {
    const root = document.getElementById('workspace');
    if (state.tab === 'bookings') renderBookingsTab(root);
    else if (state.tab === 'groomers') renderGroomersTab(root);
    else if (state.tab === 'services') renderServicesTab(root);
    else if (state.tab === 'salons') renderSalonsTab(root);
  }

  // --- TAB 1: GOOGLE-CALENDAR-STYLE DAY & WEEK BOARD ---
  function renderBookingsTab(root) {
    const cal = state.calendar;
    if (!cal) return;
    const isWeek = state.viewMode === 'week';

    const salonSegment = `
      <div class="segment-group" id="admin-salon-seg">
        <button type="button" class="segment-btn ${state.salonId === 'all' ? 'active' : ''}" data-salon-filter="all">Усі 2 салони</button>
        ${cal.salons
          .map(
            (s, idx) =>
              `<button type="button" class="segment-btn ${String(state.salonId) === String(s.id) ? 'active' : ''}" data-salon-filter="${s.id}">${idx + 1} · ${escapeHtml(s.short_name)}</button>`
          )
          .join('')}
      </div>`;

    const viewSegment = `
      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
        <div class="segment-group" id="admin-view-seg">
          <button type="button" class="segment-btn ${state.viewMode === 'day' ? 'active' : ''}" data-view-mode="day">День</button>
          <button type="button" class="segment-btn ${state.viewMode === 'week' ? 'active' : ''}" data-view-mode="week">Тиждень</button>
          <button type="button" class="segment-btn ${state.viewMode === 'list' ? 'active' : ''}" data-view-mode="list">Список</button>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-new-booking">+ Новий запис</button>
        <button type="button" class="btn btn-slot btn-sm" id="btn-new-slot">+ Додати віконце</button>
        <button type="button" class="btn btn-note btn-sm" id="btn-new-note">+ Додати нотатку</button>
      </div>`;

    const perSalonText = cal.kpi.perSalon.map((p) => `${p.short_name.split(',')[0]}: ${p.count}`).join(' · ');
    const periodLabel = isWeek
      ? `${formatShortDate(cal.startDate).day}.${formatShortDate(cal.startDate).month}–${formatShortDate(cal.endDate).day}.${formatShortDate(cal.endDate).month}`
      : formatDateHuman(state.selectedDate, cal.today);

    const sc = cal.statusCounts || {
      all: cal.bookings.filter((b) => b.status !== 'cancelled').length,
      pending: cal.kpi.pending || 0,
      confirmed: cal.bookings.filter((b) => b.status === 'confirmed').length,
      completed: cal.kpi.completed || 0,
      no_show: cal.bookings.filter((b) => b.status === 'no_show').length,
      cancelled: cal.bookings.filter((b) => b.status === 'cancelled').length,
    };
    const upcomingPending = cal.upcomingPending || [];
    const totalPendingAll = upcomingPending.length;

    const statusBarHtml = `
      <div class="gcal-status-bar" id="admin-status-filter" aria-label="Фільтр за статусом">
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
      state.viewMode === 'list' ? buildBookingListHtml(cal) : buildGoogleCalendarHtml(cal, isWeek);

    root.innerHTML = `
      <div class="segment-bar">
        ${salonSegment}
        ${viewSegment}
      </div>

      <div class="kpi-grid">
        <div class="kpi-card">
          <small>Активних записів</small>
          <strong class="tabular">${cal.kpi.totalActive}</strong>
          <div class="kpi-sub">${escapeHtml(perSalonText)}</div>
        </div>
        <div class="kpi-card" id="kpi-pending-card" style="cursor:pointer;" title="Натисніть, щоб показати заявки «Очікує»">
          <small>Очікують підтвердження</small>
          <strong class="tabular" style="color:${totalPendingAll ? 'var(--amber-600)' : 'var(--ink-900)'};">${totalPendingAll}</strong>
          <div class="kpi-sub">${sc.pending === totalPendingAll ? 'Нові онлайн-заявки' : `На екрані: ${sc.pending} · усього: ${totalPendingAll}`}</div>
        </div>
        <div class="kpi-card">
          <small>Очікувана виручка</small>
          <strong class="tabular">${formatMoney(cal.kpi.expectedRevenue)}</strong>
          <div class="kpi-sub">Завершено: ${cal.kpi.completed}</div>
        </div>
        <div class="kpi-card">
          <small>${isWeek ? 'Майстрів за тиждень' : 'На зміні майстрів'}</small>
          <strong class="tabular">${cal.kpi.workingGroomers}</strong>
          <div class="kpi-sub">${escapeHtml(periodLabel)}</div>
        </div>
      </div>

      ${statusBarHtml}
      ${pendingBannerHtml}
      ${bodyHtml}

      <button type="button" class="gcal-fab" id="btn-fab-new" aria-label="Новий запис" title="Новий запис">+</button>
    `;

    state.slideDir = null;

    // Top controls
    root.querySelectorAll('[data-salon-filter]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.salonId = btn.dataset.salonFilter;
        await loadCalendar();
        renderTab();
      });
    });

    root.querySelectorAll('[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextMode = btn.dataset.viewMode;
        if (nextMode === state.viewMode) return;
        state.viewMode = nextMode;
        await loadCalendar(state.selectedDate);
        renderTab();
      });
    });

    root.querySelectorAll('[data-status-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextStatus = btn.dataset.statusFilter;
        if (nextStatus === state.statusFilter) return;
        state.statusFilter = nextStatus;
        renderTab();
      });
    });

    document.getElementById('kpi-pending-card')?.addEventListener('click', () => {
      state.statusFilter = state.statusFilter === 'pending' ? 'all' : 'pending';
      renderTab();
    });

    root.querySelectorAll('[data-jump-pending-date]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const targetDate = btn.dataset.jumpPendingDate;
        const targetId = Number(btn.dataset.jumpPendingId);
        state.selectedDate = targetDate;
        await loadCalendar(targetDate);
        renderTab();
        const found = state.calendar?.bookings?.find((x) => x.id === targetId);
        if (found) openBookingModal(found);
      });
    });

    document.getElementById('btn-new-booking').addEventListener('click', () => openBookingModal(null));
    document.getElementById('btn-new-slot')?.addEventListener('click', () => openCustomSlotModal(null));
    document.getElementById('btn-new-note')?.addEventListener('click', () => openNoteModal(null));
    const fabBtn = document.getElementById('btn-fab-new');
    if (fabBtn) fabBtn.addEventListener('click', () => openBookingModal(null));

    // Calendar toolbar controls
    const prevBtn = document.getElementById('gcal-prev');
    const nextBtn = document.getElementById('gcal-next');
    const todayBtn = document.getElementById('gcal-today');
    const dateInput = document.getElementById('admin-date-picker');

    if (prevBtn) prevBtn.addEventListener('click', () => stepCalendar(-1));
    if (nextBtn) nextBtn.addEventListener('click', () => stepCalendar(1));
    if (todayBtn) {
      todayBtn.addEventListener('click', async () => {
        state.selectedDate = cal.today;
        await loadCalendar(cal.today);
        renderTab();
      });
    }
    if (dateInput) {
      dateInput.addEventListener('change', async (e) => {
        if (e.target.value) {
          state.selectedDate = e.target.value;
          await loadCalendar(e.target.value);
          renderTab();
        }
      });
    }

    // Groomer legend / salon strip highlight filter
    root.querySelectorAll('[data-toggle-groomer]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const gid = Number(el.dataset.toggleGroomer);
        state.highlightGroomerId = state.highlightGroomerId === gid ? null : gid;
        renderTab();
      });
    });

    // Clicking a day header in Week view switches straight to Day view for that date
    root.querySelectorAll('[data-jump-day]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.selectedDate = btn.dataset.jumpDay;
        state.viewMode = 'day';
        await loadCalendar(state.selectedDate);
        renderTab();
      });
    });

    // Click booking card/slot -> edit modal
    root.querySelectorAll('[data-edit-booking]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = Number(el.dataset.editBooking);
        const bk = cal.bookings.find((b) => b.id === id);
        if (bk) openBookingModal(bk);
      });
    });

    // Click manual open slot ("віконце") -> edit/delete modal
    root.querySelectorAll('[data-edit-custom-slot]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = Number(el.dataset.editCustomSlot);
        const slot = (cal.customSlots || []).find((cs) => cs.id === id);
        if (slot) openCustomSlotModal(slot);
      });
    });

    // Click background calendar note -> edit/delete note modal
    root.querySelectorAll('[data-edit-note]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = Number(el.dataset.editNote);
        const note = (cal.notes || []).find((n) => n.id === id);
        if (note) openNoteModal(note);
      });
    });

    // Quick confirm in List view
    root.querySelectorAll('[data-quick-confirm]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await api(`/api/admin/bookings/${btn.dataset.quickConfirm}`, {
          method: 'PATCH',
          body: { status: 'confirmed' },
        });
        toast('Запис підтверджено', 'success');
        await loadCalendar();
        renderTab();
      });
    });

    // Click break block -> remove
    root.querySelectorAll('[data-remove-block]').forEach((el) => {
      el.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm('Видалити цю перерву з графіка?')) return;
        await api(`/api/admin/blocks/${el.dataset.removeBlock}`, { method: 'DELETE' });
        toast('Перерву видалено', 'success');
        await loadCalendar();
        renderTab();
      });
    });

    // Swipe & empty-slot tap binding on calendar viewport
    const swipeViewport = document.getElementById('gcal-swipe-viewport');
    const swipeContent = document.getElementById('gcal-swipe-content');
    if (swipeViewport && swipeContent) {
      bindCalendarSwipe(swipeViewport, swipeContent);
    }
  }

  function buildGoogleCalendarHtml(cal, isWeek) {
    const days = cal.days || [];
    const salons = cal.salons || [];
    const todayNum = parseUtcDate(cal.today).getUTCDate();
    const hlGid = state.highlightGroomerId;

    // Determine vertical hour range (default 09:00..19:00, auto-expands if bookings, custom slots, or notes exist earlier/later)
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

    // Legend chips (each master with their distinct slot color)
    const legendHtml = (cal.groomers || [])
      .map((g) => {
        const active = hlGid === g.id;
        const firstName = g.name.split(' ')[0];
        return `
          <button type="button" class="gcal-legend-chip ${active ? 'active' : ''}" data-toggle-groomer="${g.id}"
                  style="${active ? `background:${escapeHtml(g.avatar_color)};` : ''}" title="Фільтр по майстру: ${escapeHtml(g.name)}">
            <span class="gcal-legend-dot" style="background:${escapeHtml(g.avatar_color)};"></span>
            <span>${escapeHtml(firstName)}</span>
          </button>`;
      })
      .join('');

    // Day / Week header row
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

    // Two Colored Salon Schedule Strips at the top of the calendar (Salon 1 & Salon 2)
    const salonStripsHtml = salons
      .slice(0, 2)
      .map((salon, idx) => {
        const salonNum = idx + 1;
        const shortWord = salon.short_name.split(',')[0].slice(0, 5);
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

            // Day view: full horizontal colored bar per working groomer in this salon
            return `
              <div class="gcal-strip-cell" style="gap:4px; padding:4px 6px;">
                ${shifts
                  .map((sh) => {
                    const muted = hlGid && hlGid !== sh.groomer_id;
                    const fname = sh.name.split(' ')[0];
                    return `
                      <button type="button" class="gcal-strip-seg ${muted ? 'is-muted' : ''}" data-toggle-groomer="${sh.groomer_id}"
                              style="background:${escapeHtml(sh.avatar_color)};"
                              title="Салон ${salonNum} (${escapeHtml(salon.short_name)}) · ${escapeHtml(sh.name)} (${sh.start_time}–${sh.end_time})">
                        <span>${escapeHtml(fname)}</span>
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

    // Optional Day-Off Override strip (only if any visible day has explicit day-offs, like "Оля выход")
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

    // Left time labels column
    const hoursLabels = [];
    for (let h = startHour; h < endHour; h++) {
      hoursLabels.push(
        `<div class="gcal-hour-label tabular" style="height:${pxPerHour}px;">${String(h).padStart(2, '0')}:00</div>`
      );
    }

    // Horizontal hour + half-hour guide lines inside each day column
    let gridLinesHtml = '';
    for (let h = startHour; h < endHour; h++) {
      const y = (h - startHour) * pxPerHour;
      gridLinesHtml += `<div class="gcal-hour-line" style="top:${y}px;"></div>`;
      gridLinesHtml += `<div class="gcal-half-line" style="top:${y + pxPerHour / 2}px;"></div>`;
    }

    // Salon index map (1 or 2)
    const salonIdxMap = new Map(salons.map((s, idx) => [s.id, idx + 1]));

    // Day columns with packed overlapping events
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
            const height = Math.max(isWeek ? 24 : 36, rawHeight - 2);
            const colWidthPct = 100 / ev.totalCols;
            const leftPct = ev.col * colWidthPct;
            const muted = hlGid && hlGid !== ev.groomer_id;

            if (ev.kind === 'custom_slot') {
              const salonNum = salonIdxMap.get(ev.salon_id) || 1;
              const groomerColor = ev.groomer_color || '#10b981';
              const firstName = (ev.groomer_name || '').split(' ')[0];
              const statusLabel = ev.isBooked ? `Зайнято${ev.bookedByCode ? ` · ${ev.bookedByCode}` : ''}` : 'Доступне';
              const tip = `${ev.isBooked ? 'Віконце (зайнято)' : 'Вільне віконце'} · ${ev.start_time}–${ev.end_time} (${ev.duration_min} хв) · Салон ${salonNum} · ${ev.groomer_name}${ev.note ? ` · ${ev.note}` : ''}`;

              if (isWeek) {
                return `
                  <div class="gcal-event is-custom-slot ${ev.isBooked ? 'is-slot-booked' : ''} ${muted ? 'is-muted' : ''}"
                       style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 1px); width:calc(${colWidthPct}% - 2px); --ev-bg:${escapeHtml(groomerColor)};"
                       data-edit-custom-slot="${ev.id}" title="${escapeHtml(tip)}">
                    <div class="gcal-ev-title"><span class="gcal-slot-dot" style="background:${escapeHtml(groomerColor)};"></span>Віконце</div>
                    <div class="gcal-ev-meta">${escapeHtml(firstName)} · ${ev.duration_min}хв</div>
                    ${ev.isBooked && height >= 46 ? '<div style="margin-top:auto;"><span class="gcal-slot-pill is-booked">Зайнято</span></div>' : ''}
                  </div>`;
              }

              return `
                <div class="gcal-event is-custom-slot ${ev.isBooked ? 'is-slot-booked' : ''} ${muted ? 'is-muted' : ''}"
                     style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 2px); width:calc(${colWidthPct}% - 4px); --ev-bg:${escapeHtml(groomerColor)};"
                     data-edit-custom-slot="${ev.id}" title="${escapeHtml(tip)}">
                  <div class="gcal-ev-title">
                    <span class="gcal-slot-dot" style="background:${escapeHtml(groomerColor)};"></span>
                    <span>${ev.isBooked ? 'Віконце (зайнято)' : 'Відкрите віконце'} · ${escapeHtml(ev.start_time)}–${escapeHtml(ev.end_time)}</span>
                  </div>
                  <div class="gcal-ev-meta">С${salonNum} · ${escapeHtml(ev.groomer_name)} · ${ev.duration_min} хв</div>
                  ${ev.note && height >= 76 ? `<div class="gcal-ev-meta">${escapeHtml(ev.note)}</div>` : ''}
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
                     style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 1px); width:calc(${colWidthPct}% - 2px);"
                     data-remove-block="${ev.id}"
                     title="${escapeHtml(ev.reason)} · ${escapeHtml(ev.groomer_name)} (${ev.start_time}–${ev.end_time}) — натисніть, щоб видалити">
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

            const commentText = [ev.client_notes, ev.groomer_notes]
              .map((s) => String(s || '').trim())
              .filter(Boolean)
              .join(' · ');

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
                <div class="gcal-event is-${ev.status} ${muted ? 'is-muted' : ''}"
                     style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 1px); width:calc(${colWidthPct}% - 2px); --ev-bg:${escapeHtml(bg)};"
                     data-edit-booking="${ev.id}" title="${escapeHtml(tooltip)}">
                  <div class="gcal-ev-title">${escapeHtml(weekTitle)}</div>
                  ${weekSub ? `<div class="gcal-ev-meta">${escapeHtml(weekSub)}</div>` : ''}
                  ${commentText && height >= 42 ? `<div class="gcal-ev-comment">💬 ${escapeHtml(commentText)}</div>` : ''}
                  ${height >= 72 && ev.price_display ? `<div class="gcal-ev-meta tabular">${escapeHtml(ev.price_display)}</div>` : ''}
                  ${statusFlagWeek ? `<div style="margin-top:auto;">${statusFlagWeek}</div>` : ''}
                </div>`;
            }

            return `
              <div class="gcal-event is-${ev.status} ${muted ? 'is-muted' : ''}"
                   style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 2px); width:calc(${colWidthPct}% - 4px); --ev-bg:${escapeHtml(bg)};"
                   data-edit-booking="${ev.id}" title="${escapeHtml(tooltip)}">
                <div class="gcal-ev-title">${escapeHtml(petLine)}</div>
                ${commentText ? `<div class="gcal-ev-comment">💬 ${escapeHtml(commentText)}</div>` : ''}
                ${contactLine ? `<div class="gcal-ev-meta gcal-ev-contact">${escapeHtml(contactLine)}</div>` : ''}
                ${igBadgeHtml && height >= 96 ? `<div class="gcal-ev-meta">${igBadgeHtml}</div>` : ''}
                ${ev.price_display || addonsShort ? `<div class="gcal-ev-meta tabular">${escapeHtml(ev.price_display)}${escapeHtml(addonsShort)}</div>` : ''}
                ${
                  height >= 64
                    ? `<div class="gcal-ev-sub">
                        <span>С${salonNum} · ${escapeHtml(ev.groomer_name.split(' ')[0])}</span>
                        ${statusFlagDay}
                      </div>`
                    : ''
                }
              </div>`;
          })
          .join('');

        // Background pale-black notes (full column width, z-index 1 behind bookings, never block slots)
        const notesHtml = (d.notes || [])
          .map((n) => {
            const top = Math.max(0, ((n.start_min - startHour * 60) / 60) * pxPerHour);
            const rawHeight = ((n.end_min - n.start_min) / 60) * pxPerHour;
            const height = Math.max(isWeek ? 22 : 30, rawHeight - 2);
            const tip = `Нотатка (${n.start_time}–${n.end_time}): ${n.note_text}`;
            return `
              <div class="gcal-note" style="top:${top}px; height:${height}px;" data-edit-note="${n.id}" title="${escapeHtml(tip)}">
                <div class="gcal-note-head">
                  <span class="tabular">${escapeHtml(n.start_time)}–${escapeHtml(n.end_time)}</span>
                  ${!isWeek ? '<span>Нотатка</span>' : ''}
                </div>
                <div class="gcal-note-text">${escapeHtml(n.note_text)}</div>
              </div>`;
          })
          .join('');

        // Live current time red indicator line on today's column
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
            <input type="date" id="admin-date-picker" class="input gcal-date-input" value="${state.selectedDate}" aria-label="Обрати дату" />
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

  function bindCalendarSwipe(viewport, content) {
    let startX = 0;
    let startY = 0;
    let dx = 0;
    let dy = 0;
    let lock = null; // 'h' | 'v' | null
    let pointerDown = false;
    let didSwipe = false;

    // Touch swipe (mobile primary)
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
        didSwipe = false;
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
        didSwipe = true;
        stepCalendar(dx < 0 ? 1 : -1);
      }
      lock = null;
    };

    viewport.addEventListener('touchend', finishTouch, { passive: true });
    viewport.addEventListener('touchcancel', finishTouch, { passive: true });

    // Mouse horizontal drag swipe (desktop convenience)
    viewport.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      if (e.target.closest('button, input, select, a, .gcal-event, .gcal-note')) return;
      pointerDown = true;
      startX = e.clientX;
      startY = e.clientY;
      dx = 0;
      dy = 0;
      lock = null;
      didSwipe = false;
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
        didSwipe = true;
        stepCalendar(dx < 0 ? 1 : -1);
      }
      lock = null;
    };

    viewport.addEventListener('pointerup', finishMouse);
    viewport.addEventListener('pointercancel', finishMouse);

    // Click empty calendar area -> quick new booking prefilled with clicked date & 30-min time
    viewport.querySelectorAll('[data-day-col]').forEach((col) => {
      col.addEventListener('click', (e) => {
        if (didSwipe) {
          didSwipe = false;
          return;
        }
        if (e.target.closest('.gcal-event, .gcal-note')) return;
        const rect = col.getBoundingClientRect();
        const relY = Math.max(0, e.clientY - rect.top);
        const startHour = Number(col.dataset.startHour || 9);
        const pxHour = Number(col.dataset.pxHour || 60);
        const rawMin = startHour * 60 + (relY / pxHour) * 60;
        const snappedMin = Math.max(540, Math.min(1110, Math.floor(rawMin / 30) * 30));
        openBookingModal(null, {
          date: col.dataset.dayCol,
          startTime: minutesToHHMM(snappedMin),
          salonId: state.salonId !== 'all' ? Number(state.salonId) : undefined,
        });
      });
    });
  }

  function buildBookingListHtml(cal) {
    const todayNum = parseUtcDate(cal.today).getUTCDate();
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
            <input type="date" id="admin-date-picker" class="input gcal-date-input" value="${state.selectedDate}" />
          </div>
        </div>
      </div>`;

    const dayCustomSlots = (cal.customSlots || []).filter((cs) => cs.date === state.selectedDate);
    const customSlotsStripHtml = dayCustomSlots.length
      ? `
      <div class="gcal-notes-list-strip">
        ${dayCustomSlots
          .map(
            (cs) => `
          <button type="button" class="gcal-slot-list-item ${cs.isBooked ? 'is-booked' : ''}" data-edit-custom-slot="${cs.id}" style="--ev-bg:${escapeHtml(cs.groomer_color || '#10b981')};">
            <div>
              <div style="font-size:0.74rem; font-weight:800; display:flex; align-items:center; gap:6px; flex-wrap:wrap;" class="tabular">
                <span class="gcal-slot-dot" style="background:${escapeHtml(cs.groomer_color || '#10b981')};"></span>
                <span>${cs.isBooked ? 'Віконце (зайнято)' : 'Відкрите віконце'} · ${escapeHtml(cs.start_time)}–${escapeHtml(cs.end_time)} (${cs.duration_min} хв)</span>
              </div>
              <div style="font-size:0.84rem; font-weight:700; margin-top:2px;">📍 ${escapeHtml(cs.salon_short_name)} · ${escapeHtml(cs.groomer_name)}${cs.note ? ` · ${escapeHtml(cs.note)}` : ''}</div>
            </div>
            <span style="font-size:0.74rem; font-weight:700; opacity:0.8; white-space:nowrap;">Редагувати</span>
          </button>`
          )
          .join('')}
      </div>`
      : '';

    const dayNotes = (cal.notes || []).filter((n) => n.date === state.selectedDate);
    const notesStripHtml = dayNotes.length
      ? `
      <div class="gcal-notes-list-strip">
        ${dayNotes
          .map(
            (n) => `
          <button type="button" class="gcal-note-list-item" data-edit-note="${n.id}">
            <div>
              <div style="font-size:0.74rem; font-weight:800; opacity:0.75;" class="tabular">Нотатка · ${escapeHtml(n.start_time)}–${escapeHtml(n.end_time)}</div>
              <div style="font-size:0.86rem; font-weight:700; margin-top:2px; white-space:pre-wrap;">${escapeHtml(n.note_text)}</div>
            </div>
            <span style="font-size:0.74rem; font-weight:700; opacity:0.7; white-space:nowrap;">Редагувати</span>
          </button>`
          )
          .join('')}
      </div>`
      : '';

    const filteredBookings =
      state.statusFilter === 'all'
        ? cal.bookings.filter((bk) => bk.status !== 'cancelled')
        : cal.bookings.filter((bk) => bk.status === state.statusFilter);

    if (!filteredBookings.length) {
      return `${listHeader}${customSlotsStripHtml}${notesStripHtml}<div class="empty-state"><h4>Записів за обраним фільтром немає</h4><p>Змініть фільтр статусу або натисніть «+ Новий запис», щоб додати візит вручну.</p></div>`;
    }
    return `
      ${listHeader}
      ${customSlotsStripHtml}
      ${notesStripHtml}
      <div class="booking-cards two-col">
        ${filteredBookings
          .map((bk) => {
            const igHtml = instagramLinkHtml(bk.client_instagram, { stopPropagation: true });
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
            return `
          <article class="b-card is-${bk.status}" data-edit-booking="${bk.id}" style="cursor:pointer; border-left: 5px solid ${bk.status === 'no_show' ? '#78909c' : escapeHtml(bk.groomer_color || '#1fa2df')};">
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
              <span><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${escapeHtml(bk.groomer_color || '#1fa2df')};margin-right:4px;"></span>${escapeHtml(bk.groomer_name)}</span>
              ${clientLabel ? `<span>👤 ${escapeHtml(clientLabel)}</span>` : ''}
              ${igHtml}
              ${bk.price_display ? `<strong class="tabular">${escapeHtml(bk.price_display)}</strong>` : ''}
            </div>
            ${
              bk.client_notes || bk.groomer_notes
                ? `<div class="b-note-box">💬 <strong>Коментар:</strong> ${escapeHtml([bk.client_notes, bk.groomer_notes].filter(Boolean).join(' · '))}</div>`
                : ''
            }
            <div class="b-actions">
              ${bk.status === 'pending' ? `<button type="button" class="btn btn-primary btn-xs" data-quick-confirm="${bk.id}">✓ Підтвердити</button>` : ''}
              <button type="button" class="btn btn-secondary btn-xs" data-edit-booking="${bk.id}">Редагувати / Перенести</button>
            </div>
          </article>`;
          })
          .join('')}
      </div>`;
  }

  // --- Booking Create / Edit Modal ---
  function openBookingModal(bk, preset = {}) {
    const modal = document.getElementById('admin-modal');
    const title = document.getElementById('admin-modal-title');
    const body = document.getElementById('admin-modal-body');
    const salons = state.calendar?.salons || state.overview?.salons || [];
    const groomers = state.groomers || [];

    const isEdit = Boolean(bk);
    const defaultSalonId = bk?.salon_id || preset.salonId || salons[0]?.id;
    const defaultGroomerId = bk?.groomer_id || preset.groomerId || groomers[0]?.id;
    const defaultDate = bk?.date || preset.date || state.selectedDate || state.today;
    const defaultStart = bk?.start_time || preset.startTime || '10:00';
    title.textContent = isEdit ? `Запис ${bk.booking_code}` : 'Новий запис (телефон / рецепція)';

    const igLinkInSummary = isEdit ? instagramLinkHtml(bk.client_instagram) : '';
    const quickConfirmBar =
      isEdit && bk.status === 'pending'
        ? `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:10px 12px; border-radius:var(--radius-sm); background:#fffbeb; border:1.5px dashed #f59e0b;">
        <div style="display:flex; align-items:center; gap:8px;">
          ${statusBadge('pending')}
          <span style="font-size:0.82rem; font-weight:700; color:#92400e;">Нова заявка з сайту</span>
        </div>
        <button type="button" class="btn btn-success btn-xs" id="btn-modal-confirm">✓ Підтвердити запис</button>
      </div>`
        : '';

    const editQuickSummary = isEdit
      ? `
      <div class="summary-box">
        <div class="summary-row"><span>Поточний статус</span><strong>${statusBadge(bk.status)}</strong></div>
        ${bk.client_phone ? `<div class="summary-row"><span>Телефон</span><strong><a href="tel:${escapeHtml(bk.client_phone)}">${escapeHtml(bk.client_phone)}</a></strong></div>` : ''}
        ${igLinkInSummary ? `<div class="summary-row"><span>Instagram</span><strong>${igLinkInSummary}</strong></div>` : ''}
      </div>`
      : '';

    const defaultPriceValue = isEdit
      ? Number(bk.total_price) > 0
        ? String(bk.total_price)
        : ''
      : '';

    body.innerHTML = `
      <form id="admin-bk-form" novalidate style="display:grid; gap:12px;">
        ${quickConfirmBar}
        ${editQuickSummary}

        <div class="choice-grid">
          <div class="field">
            <label>Салон</label>
            <select id="ab-salon" class="select">
              ${salons.map((s) => `<option value="${s.id}" ${defaultSalonId === s.id ? 'selected' : ''}>${escapeHtml(s.short_name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Майстер</label>
            <select id="ab-groomer" class="select">
              ${groomers.map((g) => `<option value="${g.id}" ${defaultGroomerId === g.id ? 'selected' : ''}>${escapeHtml(g.name)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px;">
          <div class="field">
            <label>Дата</label>
            <input type="date" id="ab-date" class="input" value="${defaultDate}" />
          </div>
          <div class="field">
            <label>Початок</label>
            <input type="time" id="ab-start" class="input" value="${defaultStart}" step="300" />
          </div>
          <div class="field">
            <label>Тривалість (хв)</label>
            <select id="ab-dur" class="select">
              ${[30, 60, 90, 120, 150, 180].map((m) => `<option value="${m}" ${(bk?.duration_min || 120) === m ? 'selected' : ''}>${m} хв</option>`).join('')}
            </select>
          </div>
        </div>

        <div id="ab-overlap-notice" style="display:none; padding:9px 12px; border-radius:var(--radius-sm); background:#fffbeb; border:1px solid #fcd34d; color:#92400e; font-size:0.8rem; line-height:1.4;"></div>

        <div class="choice-grid">
          <div class="field">
            <label>Тип улюбленця</label>
            <select id="ab-pet-type" class="select">
              <option value="dog" ${(bk?.pet_type || 'dog') === 'dog' ? 'selected' : ''}>Собака</option>
              <option value="cat" ${bk?.pet_type === 'cat' ? 'selected' : ''}>Кіт</option>
            </select>
          </div>
          <div class="field">
            <label>Кличка</label>
            <input type="text" id="ab-pet-name" class="input" placeholder="Барні" value="${escapeHtml(bk?.pet_name || '')}" />
          </div>
        </div>
        <div class="choice-grid">
          <div class="field">
            <label>Порода</label>
            <input type="text" id="ab-breed" class="input" placeholder="Йорк / Шпіц / Мальтіпу" value="${escapeHtml(bk?.breed_name || '')}" />
          </div>
          <div class="field">
            <label>Послуга</label>
            <input type="text" id="ab-service" class="input" placeholder="Повний комплекс" value="${escapeHtml(isEdit ? bk?.service_title || '' : '')}" />
          </div>
        </div>
        <div class="choice-grid">
          <div class="field">
            <label>Ім'я клієнта</label>
            <input type="text" id="ab-client" class="input" placeholder="Олена" value="${escapeHtml(bk?.client_name || '')}" />
          </div>
          <div class="field">
            <label>Телефон</label>
            <input type="tel" id="ab-phone" class="input" placeholder="+380..." value="${escapeHtml(bk?.client_phone || '')}" />
          </div>
        </div>

        <div class="field">
          <label for="ab-instagram">Instagram клієнта</label>
          <input type="text" id="ab-instagram" class="input" placeholder="@nickname або посилання на профіль" value="${escapeHtml(bk?.client_instagram || '')}" />
        </div>

        <div class="choice-grid">
          <div class="field">
            <label>Вартість (грн)</label>
            <input type="number" id="ab-price" class="input" placeholder="1200" value="${escapeHtml(defaultPriceValue)}" min="0" step="50" />
          </div>
          <div class="field">
            <label>Статус</label>
            <select id="ab-status" class="select">
              ${[
                ['pending', 'Очікує'],
                ['confirmed', 'Підтверджено'],
                ['completed', 'Завершено'],
                ['no_show', 'Не прийшов'],
                ['cancelled', 'Скасовано'],
              ]
                .map(([val, lbl]) => `<option value="${val}" ${(bk?.status || 'confirmed') === val ? 'selected' : ''}>${lbl}</option>`)
                .join('')}
            </select>
          </div>
        </div>

        <div class="field">
          <label>Коментар клієнта / адміна</label>
          <textarea id="ab-notes" class="textarea" style="min-height:64px;">${escapeHtml(bk?.client_notes || '')}</textarea>
        </div>

        <div style="display:flex; gap:8px; justify-content:space-between; flex-wrap:wrap; margin-top:4px;">
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            ${isEdit ? `<button type="button" class="btn btn-danger btn-sm" id="btn-del-bk">Видалити запис</button>` : ''}
            ${isEdit ? `<button type="button" class="btn btn-soft btn-sm" id="btn-stack-bk">+ Накласти запис</button>` : ''}
          </div>
          <button type="submit" class="btn btn-primary btn-sm">${isEdit ? 'Зберегти зміни' : 'Створити запис'}</button>
        </div>
      </form>
    `;

    modal.classList.add('open');

    const parseHHMM = (val) => {
      const m = /^(\d{1,2}):(\d{2})/.exec(String(val || '').trim());
      return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    };

    const updateOverlapNotice = () => {
      const noticeEl = document.getElementById('ab-overlap-notice');
      if (!noticeEl) return;
      const gId = Number(document.getElementById('ab-groomer')?.value);
      const dStr = document.getElementById('ab-date')?.value || '';
      const sMin = parseHHMM(document.getElementById('ab-start')?.value);
      const dur = Number(document.getElementById('ab-dur')?.value) || 120;
      const st = document.getElementById('ab-status')?.value || 'confirmed';
      if (!gId || !dStr || sMin === null || ['cancelled', 'no_show'].includes(st)) {
        noticeEl.style.display = 'none';
        return;
      }
      const eMin = sMin + dur;
      const dayObj = (state.calendar?.days || []).find((d) => d.date === dStr);
      const pool = dayObj ? dayObj.allBookings || dayObj.bookings || [] : [];
      const overlaps = pool.filter(
        (item) =>
          item.groomer_id === gId &&
          item.id !== bk?.id &&
          !['cancelled', 'no_show'].includes(item.status) &&
          item.start_min < eMin &&
          item.end_min > sMin
      );
      if (!overlaps.length) {
        noticeEl.style.display = 'none';
        return;
      }
      const labels = overlaps
        .slice(0, 2)
        .map((o) => `${o.start_time}–${o.end_time}${o.breed_name || o.pet_name ? ` (${o.pet_name || o.breed_name})` : ''}`)
        .join(', ');
      noticeEl.innerHTML = `<strong>Накладання слотів:</strong> у майстра в цей час вже є запис ${escapeHtml(labels)}${overlaps.length > 2 ? ` та ще ${overlaps.length - 2}` : ''}. В адмін-панелі слоти накладаються поруч у календарі.`;
      noticeEl.style.display = 'block';
    };

    ['ab-groomer', 'ab-date', 'ab-start', 'ab-dur', 'ab-status'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', updateOverlapNotice);
      if (el && id === 'ab-start') el.addEventListener('input', updateOverlapNotice);
    });
    updateOverlapNotice();

    const stackBtn = document.getElementById('btn-stack-bk');
    if (stackBtn && isEdit) {
      stackBtn.addEventListener('click', () => {
        openBookingModal(null, {
          salonId: Number(document.getElementById('ab-salon')?.value) || bk.salon_id,
          groomerId: Number(document.getElementById('ab-groomer')?.value) || bk.groomer_id,
          date: document.getElementById('ab-date')?.value || bk.date,
          startTime: document.getElementById('ab-start')?.value || bk.start_time,
        });
      });
    }

    const modalConfirmBtn = document.getElementById('btn-modal-confirm');
    if (modalConfirmBtn && isEdit) {
      modalConfirmBtn.addEventListener('click', async () => {
        try {
          await api(`/api/admin/bookings/${bk.id}`, {
            method: 'PATCH',
            body: { status: 'confirmed' },
          });
          toast('Запис підтверджено!', 'success');
          closeModal();
          await loadCalendar();
          renderTab();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }

    document.getElementById('admin-bk-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const rawBreed = document.getElementById('ab-breed').value.trim();
        const rawService = document.getElementById('ab-service').value.trim();
        const rawPrice = document.getElementById('ab-price').value.trim();
        const priceVal = rawPrice === '' ? '' : Math.max(0, Number(rawPrice) || 0);

        if (isEdit) {
          await api(`/api/admin/bookings/${bk.id}`, {
            method: 'PATCH',
            body: {
              salonId: Number(document.getElementById('ab-salon').value),
              groomerId: Number(document.getElementById('ab-groomer').value),
              date: document.getElementById('ab-date').value,
              startTime: document.getElementById('ab-start').value,
              durationMin: Number(document.getElementById('ab-dur').value),
              petType: document.getElementById('ab-pet-type').value,
              petName: document.getElementById('ab-pet-name').value.trim(),
              breedName: rawBreed,
              serviceTitle: rawService,
              clientName: document.getElementById('ab-client').value.trim(),
              clientPhone: document.getElementById('ab-phone').value.trim(),
              totalPrice: priceVal,
              status: document.getElementById('ab-status').value,
              client_instagram: document.getElementById('ab-instagram').value,
              client_notes: document.getElementById('ab-notes').value,
            },
          });
          toast('Запис оновлено', 'success');
        } else {
          const serviceTitle =
            rawService && rawBreed && !rawService.toLowerCase().includes(rawBreed.toLowerCase())
              ? `${rawService} · ${rawBreed}`
              : rawService || rawBreed;
          await api('/api/admin/bookings', {
            method: 'POST',
            body: {
              salonId: Number(document.getElementById('ab-salon').value),
              groomerId: Number(document.getElementById('ab-groomer').value),
              date: document.getElementById('ab-date').value,
              startTime: document.getElementById('ab-start').value,
              durationMin: Number(document.getElementById('ab-dur').value),
              petType: document.getElementById('ab-pet-type').value,
              petName: document.getElementById('ab-pet-name').value.trim(),
              breedName: rawBreed,
              serviceTitle,
              clientName: document.getElementById('ab-client').value.trim(),
              clientPhone: document.getElementById('ab-phone').value.trim(),
              clientInstagram: document.getElementById('ab-instagram').value,
              totalPrice: priceVal,
              status: document.getElementById('ab-status').value,
              clientNotes: document.getElementById('ab-notes').value,
            },
          });
          toast('Новий запис створено!', 'success');
        }
        closeModal();
        await loadCalendar();
        renderTab();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    if (isEdit) {
      document.getElementById('btn-del-bk').addEventListener('click', async () => {
        if (!confirm(`Видалити запис ${bk.booking_code} назавжди?`)) return;
        await api(`/api/admin/bookings/${bk.id}`, { method: 'DELETE' });
        toast('Запис видалено', 'success');
        closeModal();
        await loadCalendar();
        renderTab();
      });
    }
  }

  function openNoteModal(note = null) {
    const modal = document.getElementById('admin-modal');
    const title = document.getElementById('admin-modal-title');
    const body = document.getElementById('admin-modal-body');

    const isEdit = Boolean(note);
    const defaultDate = note?.date || state.selectedDate || state.today;
    const defaultStart = note?.start_time || '10:00';
    const defaultEnd = note?.end_time || '12:00';
    const defaultText = note?.note_text || '';

    title.textContent = isEdit ? 'Редагувати нотатку' : 'Додати нотатку у календар';

    body.innerHTML = `
      <form id="admin-note-form" style="display:grid; gap:12px;">
        <div style="padding:10px 12px; border-radius:var(--radius-sm); background:rgba(18, 22, 28, 0.08); border:1px solid rgba(18, 22, 28, 0.22); border-left:4px solid rgba(18, 22, 28, 0.56); font-size:0.8rem; color:#1b222c; font-weight:600;">
          Фонова нотатка (блідо-чорна): відображається в календарі на задньому плані та не займає вільні слоти для запису клієнтів.
        </div>

        <div class="field">
          <label for="an-date">Дата *</label>
          <input type="date" id="an-date" class="input" value="${escapeHtml(defaultDate)}" required />
        </div>

        <div class="choice-grid">
          <div class="field">
            <label for="an-start">Час початку *</label>
            <input type="time" id="an-start" class="input" value="${escapeHtml(defaultStart)}" step="900" required />
          </div>
          <div class="field">
            <label for="an-end">Час кінця *</label>
            <input type="time" id="an-end" class="input" value="${escapeHtml(defaultEnd)}" step="900" required />
          </div>
        </div>

        <div class="field">
          <label for="an-text">Текст нотатки *</label>
          <textarea id="an-text" class="textarea" style="min-height:96px;" placeholder="Наприклад: Приїде кур'єр з косметикою / Санітарна обробка / Зателефонувати клієнту..." required>${escapeHtml(defaultText)}</textarea>
        </div>

        <div style="display:flex; gap:8px; justify-content:space-between; flex-wrap:wrap; margin-top:4px;">
          <button type="button" class="btn btn-danger btn-sm" id="btn-del-note">Видалити</button>
          <button type="submit" class="btn btn-primary btn-sm">${isEdit ? 'Зберегти нотатку' : 'Додати нотатку'}</button>
        </div>
      </form>
    `;

    modal.classList.add('open');

    document.getElementById('admin-note-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        date: document.getElementById('an-date').value,
        startTime: document.getElementById('an-start').value,
        endTime: document.getElementById('an-end').value,
        text: document.getElementById('an-text').value,
      };
      try {
        if (isEdit) {
          await api(`/api/admin/notes/${note.id}`, { method: 'PATCH', body: payload });
          toast('Нотатку оновлено', 'success');
        } else {
          await api('/api/admin/notes', { method: 'POST', body: payload });
          toast('Нотатку додано в календар', 'success');
        }
        closeModal();
        await loadCalendar();
        renderTab();
      } catch (err) {
        toast(err.message || 'Помилка збереження нотатки', 'error');
      }
    });

    document.getElementById('btn-del-note').addEventListener('click', async () => {
      if (!isEdit) {
        closeModal();
        return;
      }
      if (!confirm('Видалити цю нотатку з календаря?')) return;
      try {
        await api(`/api/admin/notes/${note.id}`, { method: 'DELETE' });
        toast('Нотатку видалено', 'success');
        closeModal();
        await loadCalendar();
        renderTab();
      } catch (err) {
        toast(err.message || 'Не вдалося видалити нотатку', 'error');
      }
    });
  }

  function openCustomSlotModal(slot = null, preset = {}) {
    const modal = document.getElementById('admin-modal');
    const title = document.getElementById('admin-modal-title');
    const body = document.getElementById('admin-modal-body');

    const salons = state.calendar?.salons || state.overview?.salons || [];
    const groomers = state.groomers?.length ? state.groomers : state.calendar?.groomers || [];

    const isEdit = Boolean(slot);
    const defaultSalonId =
      slot?.salon_id ||
      preset.salonId ||
      (state.salonId !== 'all' ? Number(state.salonId) : salons[0]?.id);
    const defaultGroomerId = slot?.groomer_id || preset.groomerId || groomers[0]?.id;
    const defaultDate = slot?.date || preset.date || state.selectedDate || state.today;
    const defaultStart = slot?.start_time || preset.startTime || '17:30';
    const defaultDur = Number(slot?.duration_min || preset.durationMin || 120);
    const defaultNote = slot?.note || '';

    title.textContent = isEdit ? 'Редагувати віконце для запису' : 'Додати віконце для запису';

    const durOptions = [
      [30, '30 хв'],
      [60, '60 хв (1 год)'],
      [90, '90 хв (1.5 год)'],
      [120, '120 хв (2 год)'],
      [150, '150 хв (2.5 год)'],
      [180, '180 хв (3 год)'],
      [210, '210 хв (3.5 год)'],
      [240, '240 хв (4 год)'],
    ];
    if (!durOptions.some(([m]) => m === defaultDur)) {
      durOptions.push([defaultDur, `${defaultDur} хв`]);
      durOptions.sort((a, b) => a[0] - b[0]);
    }

    body.innerHTML = `
      <form id="admin-slot-form" style="display:grid; gap:12px;">
        <div class="slot-modal-info">
          Додане віконце одразу стане доступним для онлайн-запису клієнтів на сайті у вибраному салоні та у вибраного майстра (підійде для послуг тривалістю до вказаного часу).
        </div>

        <div class="choice-grid">
          <div class="field">
            <label for="acs-salon">Салон *</label>
            <select id="acs-salon" class="select" required>
              ${salons
                .map(
                  (s, idx) =>
                    `<option value="${s.id}" ${Number(defaultSalonId) === Number(s.id) ? 'selected' : ''}>${idx + 1} · ${escapeHtml(s.short_name)}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="acs-groomer">Майстер *</label>
            <select id="acs-groomer" class="select" required>
              ${groomers
                .map(
                  (g) =>
                    `<option value="${g.id}" ${Number(defaultGroomerId) === Number(g.id) ? 'selected' : ''}>${escapeHtml(g.name)}</option>`
                )
                .join('')}
            </select>
          </div>
        </div>

        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px;">
          <div class="field">
            <label for="acs-date">Дата *</label>
            <input type="date" id="acs-date" class="input" value="${escapeHtml(defaultDate)}" required />
          </div>
          <div class="field">
            <label for="acs-start">Час початку *</label>
            <input type="time" id="acs-start" class="input" value="${escapeHtml(defaultStart)}" step="900" required />
          </div>
          <div class="field">
            <label for="acs-dur">Тривалість *</label>
            <select id="acs-dur" class="select" required>
              ${durOptions
                .map(([m, label]) => `<option value="${m}" ${defaultDur === m ? 'selected' : ''}>${label}</option>`)
                .join('')}
            </select>
          </div>
        </div>

        <div class="slot-modal-preview tabular" id="acs-preview"></div>

        <div class="field">
          <label for="acs-note">Примітка (необов'язково)</label>
          <input type="text" id="acs-note" class="input" maxlength="200" placeholder="Наприклад: Додаткове вечірнє віконце або експрес-гігієна" value="${escapeHtml(defaultNote)}" />
        </div>

        <div style="display:flex; gap:8px; justify-content:space-between; flex-wrap:wrap; margin-top:4px;">
          <button type="button" class="btn ${isEdit ? 'btn-danger' : 'btn-secondary'} btn-sm" id="btn-del-slot">${isEdit ? 'Видалити віконце' : 'Скасувати'}</button>
          <button type="submit" class="btn btn-slot-solid btn-sm">${isEdit ? 'Зберегти віконце' : 'Додати віконце'}</button>
        </div>
      </form>
    `;

    modal.classList.add('open');

    const startInput = document.getElementById('acs-start');
    const durSelect = document.getElementById('acs-dur');
    const previewEl = document.getElementById('acs-preview');

    function updatePreview() {
      const [h, m] = String(startInput.value || '17:30').split(':').map(Number);
      const startMin = (h || 0) * 60 + (m || 0);
      const dur = Number(durSelect.value || 120);
      const endMin = startMin + dur;
      const endStr = minutesToHHMM(Math.min(1439, endMin));
      previewEl.textContent = `Відкрите віконце: ${startInput.value || '17:30'} – ${endStr} (${dur} хв)`;
    }
    updatePreview();
    startInput.addEventListener('input', updatePreview);
    durSelect.addEventListener('change', updatePreview);

    document.getElementById('admin-slot-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        salonId: Number(document.getElementById('acs-salon').value),
        groomerId: Number(document.getElementById('acs-groomer').value),
        date: document.getElementById('acs-date').value,
        startTime: startInput.value,
        durationMin: Number(durSelect.value),
        note: document.getElementById('acs-note').value,
      };
      try {
        if (isEdit) {
          await api(`/api/admin/custom-slots/${slot.id}`, { method: 'PATCH', body: payload });
          toast('Віконце оновлено', 'success');
        } else {
          await api('/api/admin/custom-slots', { method: 'POST', body: payload });
          toast('Віконце додано і відкрито для запису!', 'success');
        }
        closeModal();
        state.selectedDate = payload.date;
        await loadCalendar(payload.date);
        renderTab();
      } catch (err) {
        toast(err.message || 'Не вдалося зберегти віконце', 'error');
      }
    });

    document.getElementById('btn-del-slot').addEventListener('click', async () => {
      if (!isEdit) {
        closeModal();
        return;
      }
      if (!confirm('Видалити це відкрите віконце?')) return;
      try {
        await api(`/api/admin/custom-slots/${slot.id}`, { method: 'DELETE' });
        toast('Віконце видалено', 'success');
        closeModal();
        await loadCalendar();
        renderTab();
      } catch (err) {
        toast(err.message || 'Не вдалося видалити віконце', 'error');
      }
    });
  }

  function closeModal() {
    document.getElementById('admin-modal').classList.remove('open');
  }

  // --- TAB 2: MONTHLY SCHEDULE & PAYROLL SPREADSHEET + GROOMER SETTINGS ---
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

  async function persistCellNow(key, payload) {
    setSaveIndicator('saving', 'Збереження…');
    try {
      await api('/api/admin/monthly-sheet/cell', {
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
      return persistCellNow(key, merged);
    }

    setSaveIndicator('saving', 'Збереження…');
    const timer = setTimeout(() => {
      pendingCellSaves.delete(key);
      persistCellNow(key, merged);
    }, 550);
    pendingCellSaves.set(key, { timer, payload: merged });
  }

  async function flushPendingCellSaves() {
    if (!pendingCellSaves.size) return;
    const entries = [...pendingCellSaves.entries()];
    pendingCellSaves.clear();
    await Promise.all(
      entries.map(([key, item]) => {
        if (item.timer) clearTimeout(item.timer);
        return persistCellNow(key, item.payload);
      })
    );
  }

  function updateLiveMonthlyTotalsDom() {
    const sheet = state.monthlySheet;
    if (!sheet) return;
    const { totals, grandTotal } = computeMonthlyTotals(sheet);
    sheet.totals = totals;

    for (const g of sheet.groomers) {
      const t = totals[g.id] || { firstHalf: 0, secondHalf: 0, monthTotal: 0 };
      const elH1 = document.querySelector(`[data-sum-half1="${g.id}"]`);
      const elH2 = document.querySelector(`[data-sum-half2="${g.id}"]`);
      const elTot = document.querySelector(`[data-sum-total="${g.id}"]`);
      if (elH1) elH1.textContent = formatSumVal(t.firstHalf);
      if (elH2) elH2.textContent = formatSumVal(t.secondHalf);
      if (elTot) elTot.textContent = formatSumVal(t.monthTotal);
    }

    const grandEl = document.getElementById('msheet-grand-total');
    if (grandEl) {
      grandEl.textContent = `Разом за місяць: ${formatSumVal(grandTotal)} грн`;
    }
  }

  function renderGroomersTab(root) {
    root.innerHTML = `
      <div class="segment-bar">
        <div class="segment-group" id="groomers-subtab-seg">
          <button type="button" class="segment-btn ${state.groomersSubTab === 'monthly' ? 'active' : ''}" data-gsubtab="monthly">Таблиця на місяць</button>
          <button type="button" class="segment-btn ${state.groomersSubTab === 'settings' ? 'active' : ''}" data-gsubtab="settings">Майстри</button>
        </div>
      </div>
      <div id="groomers-subtab-body" style="display:flex; flex-direction:column; gap:16px;"></div>
    `;

    root.querySelectorAll('[data-gsubtab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const next = btn.dataset.gsubtab;
        if (next === state.groomersSubTab) return;
        await flushPendingCellSaves();
        state.groomersSubTab = next;
        if (next === 'monthly') {
          await loadMonthlySheet(state.sheetMonth);
        }
        renderTab();
      });
    });

    const body = document.getElementById('groomers-subtab-body');
    if (state.groomersSubTab === 'monthly') {
      renderMonthlySheetView(body);
    } else {
      renderGroomersSettingsView(body);
    }
  }

  function buildMobileMasterPages(total) {
    if (total <= 2) return [0];
    const pages = [];
    for (let i = 0; i < total; i += 2) {
      const start = Math.min(i, total - 2);
      if (!pages.includes(start)) pages.push(start);
    }
    return pages;
  }

  function stepMobileMasters(delta) {
    const sheet = state.monthlySheet;
    if (!sheet) return;
    const pages = buildMobileMasterPages(sheet.groomers.length);
    let idx = pages.indexOf(state.mobileMasterOffset);
    if (idx === -1) {
      idx = pages.findIndex((p) => p >= state.mobileMasterOffset);
      if (idx === -1) idx = pages.length - 1;
    }
    const nextIdx = Math.max(0, Math.min(pages.length - 1, idx + delta));
    if (nextIdx === idx) return;

    if (document.activeElement && document.activeElement.classList?.contains('msheet-input')) {
      document.activeElement.blur();
    }
    flushPendingCellSaves();
    state.mobileMasterOffset = pages[nextIdx];
    state.msheetSlideDir = delta > 0 ? 'from-right' : 'from-left';
    const body = document.getElementById('groomers-subtab-body');
    if (body && state.tab === 'groomers' && state.groomersSubTab === 'monthly') {
      renderMonthlySheetView(body);
    }
  }

  function renderMonthlySheetView(container) {
    const sheet = state.monthlySheet;
    if (!sheet) {
      container.innerHTML = '<div class="card"><div class="empty-state">Завантаження графіка на місяць…</div></div>';
      return;
    }

    const isMobile = window.innerWidth < 900;
    const allGroomers = sheet.groomers || [];
    const pages = buildMobileMasterPages(allGroomers.length);
    const maxOffset = pages[pages.length - 1] || 0;
    if (state.mobileMasterOffset > maxOffset) state.mobileMasterOffset = maxOffset;
    if (state.mobileMasterOffset < 0) state.mobileMasterOffset = 0;

    const visibleGroomers = isMobile
      ? allGroomers.slice(state.mobileMasterOffset, state.mobileMasterOffset + 2)
      : allGroomers;

    const { totals, grandTotal } = computeMonthlyTotals(sheet);
    sheet.totals = totals;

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
    const activePageIdx = Math.max(0, pages.indexOf(state.mobileMasterOffset));
    const pairStart = state.mobileMasterOffset + 1;
    const pairEnd = Math.min(allGroomers.length, state.mobileMasterOffset + visibleGroomers.length);
    const pairNames = visibleGroomers.map((g) => g.name.split(' ')[0]).join(', ');

    const colgroupHtml = isMobile
      ? `<colgroup>
          <col style="width:44px;" />
          ${visibleGroomers
            .map(() =>
              visibleGroomers.length === 1
                ? '<col style="width:calc((100% - 44px) * 0.65);" /><col style="width:calc((100% - 44px) * 0.35);" />'
                : '<col style="width:calc((100% - 44px) * 0.31);" /><col style="width:calc((100% - 44px) * 0.19);" />'
            )
            .join('')}
        </colgroup>`
      : `<colgroup>
          <col style="width:52px;" />
          ${visibleGroomers.map(() => '<col style="width:124px;" /><col style="width:66px;" />').join('')}
        </colgroup>`;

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

      for (let slot = 0; slot < 4; slot++) {
        const isLastSlot = slot === 3;
        const cellsHtml = visibleGroomers
          .map((g) => {
            const gDay = d.groomers[g.id];
            const row = gDay?.rows?.[slot] || { breed: '', isAutoBreed: false, salary: null };
            const isWork = Boolean(gDay?.isWorking);
            const stateCls = isWork ? 'is-work' : 'is-off';
            const styleAttr = isWork
              ? `style="--m-color:${escapeHtml(g.avatar_color)}; --m-tint:${hexToPastelTint(g.avatar_color, 0.22)};"`
              : '';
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

            return `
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
              </td>`;
          })
          .join('');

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
            ${cellsHtml}
          </tr>`);
      }

      // Automatic subtotal row between day 15 and day 16 (sums days 1..15)
      if (d.day === 15) {
        bodyRowsHtml.push(`
          <tr class="msheet-summary-row is-half" data-summary="half1">
            <td class="msheet-sum-date tabular">1–15</td>
            ${visibleGroomers
              .map(
                (g) => `
              <td class="msheet-sum-label">Сума 1–15</td>
              <td class="msheet-sum-val m-col-end tabular" data-sum-half1="${g.id}">${formatSumVal(totals[g.id]?.firstHalf || 0)}</td>`
              )
              .join('')}
          </tr>`);
      }
    }

    // End-of-month subtotal (days 16..end) + Full month total right below it
    bodyRowsHtml.push(`
      <tr class="msheet-summary-row is-half" data-summary="half2">
        <td class="msheet-sum-date tabular">16–${sheet.daysInMonth}</td>
        ${visibleGroomers
          .map(
            (g) => `
          <td class="msheet-sum-label">Сума 16–${sheet.daysInMonth}</td>
          <td class="msheet-sum-val m-col-end tabular" data-sum-half2="${g.id}">${formatSumVal(totals[g.id]?.secondHalf || 0)}</td>`
          )
          .join('')}
      </tr>
      <tr class="msheet-summary-row is-month-total" data-summary="total">
        <td class="msheet-sum-date">Місяць</td>
        ${visibleGroomers
          .map(
            (g) => `
          <td class="msheet-sum-label">За місяць</td>
          <td class="msheet-sum-val m-col-end tabular" data-sum-total="${g.id}">${formatSumVal(totals[g.id]?.monthTotal || 0)}</td>`
          )
          .join('')}
      </tr>`);

    const slideCls = state.msheetSlideDir ? `slide-${state.msheetSlideDir}` : '';

    container.innerHTML = `
      <div class="msheet-shell">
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
            <span class="msheet-grand-badge tabular" id="msheet-grand-total">Разом за місяць: ${formatSumVal(grandTotal)} грн</span>
          </div>
        </div>

        <div class="msheet-mobile-pager">
          <button type="button" class="msheet-nav-btn" id="msheet-mprev" aria-label="Попередні майстри" ${activePageIdx <= 0 ? 'disabled' : ''}>‹</button>
          <div class="msheet-pager-center">
            <span class="msheet-pager-label">${pairStart}–${pairEnd} з ${allGroomers.length} · ${escapeHtml(pairNames)}</span>
            <div class="msheet-pager-dots">
              ${pages
                .map(
                  (off, i) =>
                    `<button type="button" class="msheet-pager-dot ${i === activePageIdx ? 'active' : ''}" data-mpage="${off}" aria-label="Майстри ${off + 1}–${Math.min(allGroomers.length, off + 2)}"></button>`
                )
                .join('')}
            </div>
          </div>
          <button type="button" class="msheet-nav-btn" id="msheet-mnext" aria-label="Наступні майстри" ${activePageIdx >= pages.length - 1 ? 'disabled' : ''}>›</button>
        </div>

        <div class="msheet-hint-bar">
          <div class="msheet-legend-items">
            <span class="msheet-swatch-key"><span class="msheet-swatch-box" style="background:linear-gradient(135deg,#f7c7d8,#c8d2f4);"></span> Колір майстра — робочий</span>
            <span class="msheet-swatch-key"><span class="msheet-swatch-box off"></span> Зелений — вихідний</span>
            <span class="msheet-swatch-key"><strong>1 / 2 / В</strong> — змінити філію або вихідний</span>
          </div>
          <span>${isMobile ? '← Свайпайте вліво/вправо для інших майстрів →' : 'Порода підтягується з записів до сьогодні · всі клітинки редагуються'}</span>
        </div>

        <div class="msheet-viewport" id="msheet-viewport">
          <div class="msheet-swipe-inner ${slideCls}" id="msheet-swipe-inner">
            <table class="msheet-table">
              ${colgroupHtml}
              <thead>
                <tr class="msheet-head-masters">
                  <th class="msheet-corner">Дата</th>
                  ${visibleGroomers
                    .map(
                      (g) =>
                        `<th colspan="2" class="m-col-end" style="background:${escapeHtml(g.avatar_color)};">${escapeHtml(g.name)}</th>`
                    )
                    .join('')}
                </tr>
                <tr class="msheet-head-sub">
                  <th class="msheet-sub-date"></th>
                  ${visibleGroomers
                    .map(() => '<th>Порода</th><th class="m-col-end">ЗП</th>')
                    .join('')}
                </tr>
              </thead>
              <tbody>
                ${bodyRowsHtml.join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    state.msheetSlideDir = null;

    // Month switcher buttons
    const switchMonth = async (targetYm) => {
      if (!targetYm || targetYm === sheet.month) return;
      if (targetYm > sheet.maxMonth) return;
      await flushPendingCellSaves();
      try {
        await loadMonthlySheet(targetYm);
        renderMonthlySheetView(container);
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
    container.querySelectorAll('[data-select-month]').forEach((btn) => {
      btn.addEventListener('click', () => switchMonth(btn.dataset.selectMonth));
    });

    // Mobile 2-master pager buttons & dots
    document.getElementById('msheet-mprev')?.addEventListener('click', () => stepMobileMasters(-1));
    document.getElementById('msheet-mnext')?.addEventListener('click', () => stepMobileMasters(1));
    container.querySelectorAll('[data-mpage]').forEach((dot) => {
      dot.addEventListener('click', () => {
        const nextOff = Number(dot.dataset.mpage);
        if (nextOff === state.mobileMasterOffset) return;
        flushPendingCellSaves();
        state.msheetSlideDir = nextOff > state.mobileMasterOffset ? 'from-right' : 'from-left';
        state.mobileMasterOffset = nextOff;
        renderMonthlySheetView(container);
      });
    });

    // Mobile horizontal swipe on table to switch masters
    const viewport = document.getElementById('msheet-viewport');
    const swipeInner = document.getElementById('msheet-swipe-inner');
    if (viewport && swipeInner && isMobile && allGroomers.length > 2) {
      bindMonthlySheetSwipe(viewport, swipeInner);
    }

    // Cycle shift badge (Salon 1 -> Salon 2 -> Day Off -> Salon 1)
    container.querySelectorAll('[data-cycle-shift]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await flushPendingCellSaves();
        const gid = Number(btn.dataset.cycleShift);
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
        const vpLeft = viewport ? viewport.scrollLeft : 0;
        try {
          await api('/api/admin/overrides', {
            method: 'POST',
            body: {
              groomerId: gid,
              date: dateStr,
              salonId: nextSalonId,
              isWorking: nextWorking,
              startTime: '10:00',
              endTime: '18:00',
              reason: nextWorking ? 'Спецзміна' : 'Вихідний',
            },
          });
          await loadMonthlySheet(sheet.month);
          renderMonthlySheetView(container);
          window.scrollTo(0, scrollY);
          const newVp = document.getElementById('msheet-viewport');
          if (newVp) {
            newVp.scrollTop = vpTop;
            newVp.scrollLeft = vpLeft;
          }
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

    // Helper to update in-memory row cleanly
    const getModelRow = (gid, dayNum, slot) => {
      const dayObj = sheet.days.find((x) => x.day === dayNum);
      return dayObj?.groomers?.[gid]?.rows?.[slot] || null;
    };

    // Breed inputs (manual override, autosaved)
    container.querySelectorAll('.msheet-input-breed').forEach((inp) => {
      const gid = Number(inp.dataset.gid);
      const dateStr = inp.dataset.date;
      const dayNum = Number(inp.dataset.day);
      const slot = Number(inp.dataset.slot);
      const key = `${gid}|${dateStr}|${slot}|breed`;

      const handleBreedSave = (immediate) => {
        const val = inp.value;
        inp.classList.remove('is-auto');
        inp.title = val;
        const mRow = getModelRow(gid, dayNum, slot);
        if (mRow) {
          mRow.breed = val;
          mRow.isAutoBreed = false;
        }
        queueCellSave(key, { groomerId: gid, date: dateStr, slotIndex: slot, breedText: val }, immediate);
      };

      inp.addEventListener('input', () => handleBreedSave(false));
      inp.addEventListener('blur', () => {
        if (pendingCellSaves.has(key)) handleBreedSave(true);
      });
    });

    // Salary inputs (numeric, live subtotal & monthly total updates, autosaved)
    container.querySelectorAll('.msheet-input-salary').forEach((inp) => {
      const gid = Number(inp.dataset.gid);
      const dateStr = inp.dataset.date;
      const dayNum = Number(inp.dataset.day);
      const slot = Number(inp.dataset.slot);
      const key = `${gid}|${dateStr}|${slot}|salary`;

      const handleSalaryChange = (immediate) => {
        const parsed = parseSalaryInput(inp.value);
        if (!parsed.valid) {
          inp.style.color = '#c62828';
          return;
        }
        inp.style.color = '';
        const mRow = getModelRow(gid, dayNum, slot);
        if (mRow) {
          mRow.salary = parsed.value;
        }
        updateLiveMonthlyTotalsDom();
        queueCellSave(
          key,
          { groomerId: gid, date: dateStr, slotIndex: slot, salary: parsed.empty ? null : parsed.value },
          immediate
        );
      };

      inp.addEventListener('input', () => handleSalaryChange(false));
      inp.addEventListener('blur', () => {
        const parsed = parseSalaryInput(inp.value);
        if (!parsed.valid) {
          toast('Введіть коректне число у колонку зарплати', 'error');
          const mRow = getModelRow(gid, dayNum, slot);
          inp.value = mRow && mRow.salary !== null ? String(mRow.salary) : '';
          inp.style.color = '';
          return;
        }
        if (pendingCellSaves.has(key)) {
          handleSalaryChange(true);
        }
      });
    });

    // Keyboard Excel-like Enter -> move focus directly to the row below in same column
    container.querySelectorAll('.msheet-input').forEach((inp) => {
      inp.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const isSalary = inp.classList.contains('msheet-input-salary');
        const gid = inp.dataset.gid;
        const selector = `.${isSalary ? 'msheet-input-salary' : 'msheet-input-breed'}[data-gid="${gid}"]`;
        const colInputs = [...container.querySelectorAll(selector)];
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

  function bindMonthlySheetSwipe(viewport, inner) {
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
        if (!lock && (Math.abs(dx) > 12 || Math.abs(dy) > 12)) {
          lock = Math.abs(dx) > Math.abs(dy) * 1.25 ? 'h' : 'v';
        }
        if (lock === 'h') {
          e.preventDefault();
          inner.classList.add('is-dragging');
          const damped = Math.max(-72, Math.min(72, dx * 0.5));
          inner.style.transform = `translateX(${damped}px)`;
        }
      },
      { passive: false }
    );

    const finishTouch = () => {
      inner.classList.remove('is-dragging');
      inner.style.transform = '';
      if (lock === 'h' && Math.abs(dx) >= 44) {
        stepMobileMasters(dx < 0 ? 1 : -1);
      }
      lock = null;
    };

    viewport.addEventListener('touchend', finishTouch, { passive: true });
    viewport.addEventListener('touchcancel', finishTouch, { passive: true });

    // Mouse horizontal drag support (useful in responsive preview / trackpads)
    viewport.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      if (e.target.closest('button')) return;
      pointerDown = true;
      startX = e.clientX;
      startY = e.clientY;
      dx = 0;
      dy = 0;
      lock = null;
    });

    viewport.addEventListener('pointermove', (e) => {
      if (!pointerDown || e.pointerType !== 'mouse') return;
      dx = e.clientX - startX;
      dy = e.clientY - startY;
      if (!lock && (Math.abs(dx) > 14 || Math.abs(dy) > 14)) {
        lock = Math.abs(dx) > Math.abs(dy) * 1.25 ? 'h' : 'v';
      }
      if (lock === 'h') {
        inner.classList.add('is-dragging');
        const damped = Math.max(-72, Math.min(72, dx * 0.45));
        inner.style.transform = `translateX(${damped}px)`;
      }
    });

    const finishMouse = () => {
      if (!pointerDown) return;
      pointerDown = false;
      inner.classList.remove('is-dragging');
      inner.style.transform = '';
      if (lock === 'h' && Math.abs(dx) >= 48) {
        stepMobileMasters(dx < 0 ? 1 : -1);
      }
      lock = null;
    };

    viewport.addEventListener('pointerup', finishMouse);
    viewport.addEventListener('pointercancel', finishMouse);
  }

  function fileToSquareDataUrl(file, maxSize = 420) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type || !file.type.startsWith('image/')) {
        reject(new Error('Оберіть файл зображення (JPG, PNG або WebP)'));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Не вдалося прочитати файл'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Не вдалося обробити зображення'));
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const side = Math.min(img.width, img.height);
          const outSize = Math.min(maxSize, Math.max(120, side));
          canvas.width = outSize;
          canvas.height = outSize;
          const sx = Math.floor((img.width - side) / 2);
          const sy = Math.floor((img.height - side) / 2);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, sx, sy, side, side, 0, 0, outSize, outSize);
          resolve(canvas.toDataURL('image/jpeg', 0.86));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function renderGroomerAvatarInner(photoUrl, name) {
    if (photoUrl) {
      return `<img src="${escapeHtml(photoUrl)}" alt="${escapeHtml(name)}" />`;
    }
    return escapeHtml(initials(name));
  }

  function renderGroomersSettingsView(container) {
    const salons = state.calendar?.salons || state.monthlySheet?.salons || state.overview?.salons || [];
    const defaultNewColor = GROOMER_PALETTE[state.groomers.length % GROOMER_PALETTE.length];

    const groomersListHtml = state.groomers.length
      ? state.groomers
          .map((g) => {
            const colorHex = String(g.avatar_color || '#0288D1');
            return `
          <form class="card groomer-admin-card" data-groomer-card="${g.id}">
            <div class="groomer-admin-top">
              <div class="groomer-photo-section">
                <div class="groomer-photo-preview" data-photo-preview="${g.id}" style="background:${escapeHtml(colorHex)};">
                  ${renderGroomerAvatarInner(g.photo_url, g.name)}
                </div>
                <div class="groomer-photo-controls">
                  <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <h3 style="margin:0; font-size:1.05rem;">${escapeHtml(g.name)}</h3>
                    ${tierBadge(g.tier)}
                    ${g.cat_tier === 'top' ? '<span class="tier-badge tier-cat-top">Топ майстер по котах</span>' : g.handles_cats ? '<span class="tag-pill cat">Котомайстер</span>' : ''}
                    ${g.handles_trimming ? '<span class="tag-pill trimming">Тримінг</span>' : ''}
                  </div>
                  <div class="groomer-photo-btns">
                    <label class="btn btn-secondary btn-xs" style="cursor:pointer;">
                      📷 ${g.photo_url ? 'Змінити фото' : 'Завантажити фото'}
                      <input type="file" accept="image/*" class="groomer-photo-input ge-photo-file" />
                    </label>
                    <button type="button" class="btn btn-danger btn-xs ge-photo-clear" style="${g.photo_url ? '' : 'display:none;'}">
                      Прибрати фото
                    </button>
                  </div>
                </div>
              </div>
              <small style="color:var(--ink-500); font-weight:700;">Акаунт: <span style="color:var(--ink-900);">${escapeHtml(g.username || '—')}</span></small>
            </div>

            <div class="groomer-edit-grid">
              <div class="field">
                <label>Ім'я майстра *</label>
                <input type="text" class="input ge-name" value="${escapeHtml(g.name)}" required />
              </div>
              <div class="field">
                <label>Грейд</label>
                <select class="select ge-tier">
                  <option value="master" ${g.tier === 'master' ? 'selected' : ''}>Майстер</option>
                  <option value="senior" ${g.tier === 'senior' ? 'selected' : ''}>Старший майстер</option>
                  <option value="top" ${g.tier === 'top' ? 'selected' : ''}>Топ майстер</option>
                </select>
              </div>
              <div class="field">
                <label>Посада / роль на сайті</label>
                <input type="text" class="input ge-role" value="${escapeHtml(g.role_title || '')}" placeholder="Майстер грумінгу" />
              </div>
              <div class="field">
                <label>Логін у кабінет *</label>
                <input type="text" class="input ge-user" value="${escapeHtml(g.username || '')}" placeholder="viktoria" required />
              </div>
              <div class="field">
                <label>Новий пароль (якщо змінюєте)</label>
                <input type="password" class="input ge-pass" placeholder="Залиште порожнім" autocomplete="new-password" />
              </div>
              <div class="field">
                <label>Instagram</label>
                <input type="text" class="input ge-ig" value="${escapeHtml(g.instagram || '')}" placeholder="@nickname" />
              </div>
              <div class="field field-wide">
                <label>Спеціалізація</label>
                <input type="text" class="input ge-spec" value="${escapeHtml(g.specialties || '')}" placeholder="Йорки, шпіци, мальтіпу..." />
              </div>
              <div class="field field-wide">
                <label>Про майстра (опис на сайті)</label>
                <textarea class="textarea ge-bio" placeholder="Коротко про досвід та підхід до тварин...">${escapeHtml(g.bio || '')}</textarea>
              </div>
            </div>

            <div class="groomer-toggles-row">
              <label class="toggle-label">
                <input type="checkbox" class="ge-cats" ${g.handles_cats ? 'checked' : ''} />
                <span>Працює з котами</span>
              </label>
              <label class="toggle-label">
                <input type="checkbox" class="ge-cat-top" ${g.cat_tier === 'top' ? 'checked' : ''} />
                <span>Топ майстер по котах</span>
              </label>
              <label class="toggle-label">
                <input type="checkbox" class="ge-large" ${g.handles_large_dogs !== 0 ? 'checked' : ''} />
                <span>Працює з великими собаками</span>
              </label>
              <label class="toggle-label">
                <input type="checkbox" class="ge-trimming" ${g.handles_trimming ? 'checked' : ''} />
                <span>Тримінг</span>
              </label>
              <label class="toggle-label" title="Дозволити повний комплекс для порід: Мальтіпу, Пудель, Той Пудель, Ши-тцу, Бішон Фрізе, Мальтезе (гігієна доступна завжди)">
                <input type="checkbox" class="ge-complex-breeds" ${g.handles_complex_breeds !== 0 ? 'checked' : ''} />
                <span>Мальтіпу, пудель, ши-тцу, бішон, мальтезе (комплекс)</span>
              </label>
              <div class="groomer-color-row" style="margin-left:auto;">
                <span style="font-size:0.78rem; font-weight:700; color:var(--ink-500);">Колір у календарі:</span>
                <div class="color-swatches">
                  ${GROOMER_PALETTE.map(
                    (hex) => `
                    <button type="button" class="color-swatch ${colorHex.toUpperCase() === hex.toUpperCase() ? 'active' : ''}"
                            style="background:${hex};" data-pick-card-color="${hex}" aria-label="Колір ${hex}"></button>`
                  ).join('')}
                </div>
                <input type="color" class="input groomer-color-picker ge-color" value="${escapeHtml(colorHex)}" aria-label="Власний колір" />
              </div>
            </div>

            <div class="groomer-card-actions">
              <button type="button" class="btn btn-danger btn-sm" data-delete-groomer="${g.id}" data-gname="${escapeHtml(g.name)}" data-guser="${escapeHtml(g.username || '')}">
                Видалити майстра
              </button>
              <button type="submit" class="btn btn-primary btn-sm">Зберегти зміни</button>
            </div>
          </form>`;
          })
          .join('')
      : `<div class="empty-state"><h4>Активних майстрів ще немає</h4><p>Додайте першого майстра за допомогою форми нижче.</p></div>`;

    container.innerHTML = `
      <div class="groomers-directory-list">
        ${groomersListHtml}
      </div>

      <div class="card groomer-add-card" id="add-groomer-section">
        <div class="card-title-row">
          <h2>Додати нового майстра</h2>
        </div>
        <form id="add-groomer-form" style="display:flex; flex-direction:column; gap:14px;">
          <div class="groomer-photo-section">
            <div class="groomer-photo-preview" id="ng-photo-preview" style="background:${defaultNewColor};">+</div>
            <div class="groomer-photo-controls">
              <strong style="font-size:0.88rem; color:var(--ink-700);">Фото майстра (необов'язково)</strong>
              <div class="groomer-photo-btns">
                <label class="btn btn-secondary btn-xs" style="cursor:pointer;">
                  📷 Обрати фото
                  <input type="file" accept="image/*" id="ng-photo-file" class="groomer-photo-input" />
                </label>
                <button type="button" class="btn btn-danger btn-xs" id="ng-photo-clear" style="display:none;">Прибрати</button>
              </div>
            </div>
          </div>

          <div class="groomer-edit-grid">
            <div class="field"><label>Ім'я майстра *</label><input id="ng-name" class="input" placeholder="Ольга" required /></div>
            <div class="field">
              <label>Грейд</label>
              <select id="ng-tier" class="select">
                <option value="master">Майстер</option>
                <option value="senior">Старший майстер</option>
                <option value="top">Топ майстер</option>
              </select>
            </div>
            <div class="field"><label>Посада / роль</label><input id="ng-role" class="input" placeholder="Майстер грумінгу" /></div>
            <div class="field"><label>Логін для входу *</label><input id="ng-user" class="input" placeholder="olga" required /></div>
            <div class="field"><label>Пароль *</label><input id="ng-pass" class="input" value="1234" required /></div>
            <div class="field"><label>Instagram</label><input id="ng-ig" class="input" placeholder="@nickname" /></div>
            <div class="field field-wide"><label>Спеціалізація</label><input id="ng-spec" class="input" placeholder="Йорки, шпіци, мальтіпу..." /></div>
            <div class="field field-wide"><label>Про майстра (біо)</label><textarea id="ng-bio" class="textarea" placeholder="Досвід, підхід та сильні сторони майстра..."></textarea></div>
          </div>

          <div class="groomer-toggles-row">
            <label class="toggle-label"><input type="checkbox" id="ng-cats" /> <span>Працює з котами</span></label>
            <label class="toggle-label"><input type="checkbox" id="ng-large" checked /> <span>Працює з великими собаками</span></label>
            <label class="toggle-label"><input type="checkbox" id="ng-trimming" /> <span>Тримінг</span></label>
            <label class="toggle-label" title="Дозволити повний комплекс для порід: Мальтіпу, Пудель, Той Пудель, Ши-тцу, Бішон Фрізе, Мальтезе (гігієна доступна завжди)">
              <input type="checkbox" id="ng-complex-breeds" checked /> <span>Мальтіпу, пудель, ши-тцу, бішон, мальтезе (комплекс)</span>
            </label>
            <div class="groomer-color-row" style="margin-left:auto;">
              <span style="font-size:0.78rem; font-weight:700; color:var(--ink-500);">Колір:</span>
              <input type="color" id="ng-color" class="input groomer-color-picker" value="${defaultNewColor}" />
            </div>
          </div>

          <div style="display:flex; justify-content:flex-end;">
            <button type="submit" class="btn btn-primary">+ Додати нового майстра</button>
          </div>
        </form>
      </div>
    `;

    // Bind existing groomer edit cards
    container.querySelectorAll('[data-groomer-card]').forEach((form) => {
      const gid = Number(form.dataset.groomerCard);
      const groomer = state.groomers.find((x) => x.id === gid);
      if (!groomer) return;

      let stagedPhotoDataUrl = null;
      let clearPhotoFlag = false;

      const previewEl = form.querySelector(`[data-photo-preview="${gid}"]`);
      const photoInput = form.querySelector('.ge-photo-file');
      const clearBtn = form.querySelector('.ge-photo-clear');
      const colorInput = form.querySelector('.ge-color');
      const nameInput = form.querySelector('.ge-name');

      const refreshPreview = () => {
        const curColor = colorInput.value || groomer.avatar_color || '#0288D1';
        previewEl.style.background = curColor;
        const activePhoto = stagedPhotoDataUrl || (clearPhotoFlag ? '' : groomer.photo_url || '');
        previewEl.innerHTML = renderGroomerAvatarInner(activePhoto, nameInput.value || groomer.name);
        clearBtn.style.display = activePhoto ? '' : 'none';
      };

      photoInput.addEventListener('change', async () => {
        const file = photoInput.files?.[0];
        if (!file) return;
        try {
          stagedPhotoDataUrl = await fileToSquareDataUrl(file);
          clearPhotoFlag = false;
          refreshPreview();
        } catch (err) {
          toast(err.message || 'Не вдалося завантажити фото', 'error');
        }
      });

      clearBtn.addEventListener('click', () => {
        stagedPhotoDataUrl = null;
        clearPhotoFlag = true;
        photoInput.value = '';
        refreshPreview();
      });

      form.querySelectorAll('[data-pick-card-color]').forEach((sw) => {
        sw.addEventListener('click', () => {
          const hex = sw.dataset.pickCardColor;
          colorInput.value = hex;
          form.querySelectorAll('[data-pick-card-color]').forEach((b) => {
            b.classList.toggle('active', b === sw);
          });
          refreshPreview();
        });
      });

      colorInput.addEventListener('input', () => {
        const hex = colorInput.value.toUpperCase();
        form.querySelectorAll('[data-pick-card-color]').forEach((b) => {
          b.classList.toggle('active', b.dataset.pickCardColor.toUpperCase() === hex);
        });
        refreshPreview();
      });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const isCatTop = form.querySelector('.ge-cat-top')?.checked;
        const handlesCats = form.querySelector('.ge-cats').checked || Boolean(isCatTop);
        const body = {
          name: nameInput.value.trim(),
          tier: form.querySelector('.ge-tier').value,
          cat_tier: isCatTop ? 'top' : '',
          role_title: form.querySelector('.ge-role').value.trim(),
          username: form.querySelector('.ge-user').value.trim(),
          password: form.querySelector('.ge-pass').value,
          instagram: form.querySelector('.ge-ig').value.trim(),
          specialties: form.querySelector('.ge-spec').value.trim(),
          bio: form.querySelector('.ge-bio').value.trim(),
          handles_cats: handlesCats,
          handles_large_dogs: form.querySelector('.ge-large').checked,
          handles_trimming: form.querySelector('.ge-trimming').checked,
          handles_complex_breeds: form.querySelector('.ge-complex-breeds').checked,
          avatar_color: colorInput.value,
        };
        if (stagedPhotoDataUrl) body.photo_data_url = stagedPhotoDataUrl;
        else if (clearPhotoFlag) body.clear_photo = true;

        try {
          await api(`/api/admin/groomers/${gid}`, { method: 'PATCH', body });
          toast(`Дані майстра ${body.name} збережено!`, 'success');
          await loadAllForTab();
        } catch (err) {
          toast(err.message || 'Помилка збереження майстра', 'error');
        }
      });
    });

    // Bind delete groomer (and their account)
    container.querySelectorAll('[data-delete-groomer]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const gid = Number(btn.dataset.deleteGroomer);
        const gname = btn.dataset.gname || 'цього майстра';
        const guser = btn.dataset.guser ? ` (акаунт «${btn.dataset.guser}»)` : '';
        if (!confirm(`Видалити майстра ${gname} разом з обліковим записом${guser}? Цю дію неможливо скасувати.`)) {
          return;
        }
        try {
          await api(`/api/admin/groomers/${gid}`, { method: 'DELETE' });
          toast(`Майстра ${gname} та його обліковий запис видалено`, 'success');
          state.calendar = null;
          await loadAllForTab();
        } catch (err) {
          toast(err.message || 'Не вдалося видалити майстра', 'error');
        }
      });
    });

    // Bind Add New Groomer form (at bottom)
    let newPhotoDataUrl = '';
    const ngPreview = document.getElementById('ng-photo-preview');
    const ngPhotoFile = document.getElementById('ng-photo-file');
    const ngPhotoClear = document.getElementById('ng-photo-clear');
    const ngColor = document.getElementById('ng-color');
    const ngName = document.getElementById('ng-name');

    const refreshNewPreview = () => {
      ngPreview.style.background = ngColor.value || defaultNewColor;
      if (newPhotoDataUrl) {
        ngPreview.innerHTML = `<img src="${newPhotoDataUrl}" alt="Фото нового майстра" />`;
        ngPhotoClear.style.display = '';
      } else {
        ngPreview.textContent = ngName.value.trim() ? initials(ngName.value) : '+';
        ngPhotoClear.style.display = 'none';
      }
    };

    ngPhotoFile.addEventListener('change', async () => {
      const file = ngPhotoFile.files?.[0];
      if (!file) return;
      try {
        newPhotoDataUrl = await fileToSquareDataUrl(file);
        refreshNewPreview();
      } catch (err) {
        toast(err.message || 'Не вдалося обробити фото', 'error');
      }
    });

    ngPhotoClear.addEventListener('click', () => {
      newPhotoDataUrl = '';
      ngPhotoFile.value = '';
      refreshNewPreview();
    });

    ngColor.addEventListener('input', refreshNewPreview);
    ngName.addEventListener('input', refreshNewPreview);

    document.getElementById('add-groomer-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/groomers', {
          method: 'POST',
          body: {
            name: ngName.value.trim(),
            tier: document.getElementById('ng-tier').value,
            roleTitle: document.getElementById('ng-role').value.trim(),
            username: document.getElementById('ng-user').value.trim(),
            password: document.getElementById('ng-pass').value,
            instagram: document.getElementById('ng-ig').value.trim(),
            specialties: document.getElementById('ng-spec').value.trim(),
            bio: document.getElementById('ng-bio').value.trim(),
            avatarColor: ngColor.value,
            handlesCats: document.getElementById('ng-cats').checked,
            handlesLargeDogs: document.getElementById('ng-large').checked,
            handlesTrimming: document.getElementById('ng-trimming').checked,
            handlesComplexBreeds: document.getElementById('ng-complex-breeds').checked,
            photoDataUrl: newPhotoDataUrl || undefined,
          },
        });
        toast('Нового майстра додано! Призначте його зміни у вкладці «Графік роботи».', 'success');
        state.calendar = null;
        await loadAllForTab();
      } catch (err) {
        toast(err.message || 'Не вдалося додати майстра', 'error');
      }
    });
  }

  // --- TAB 3: PRICE LIST EDITOR ---
  function renderServicesTab(root) {
    const q = state.serviceSearch.trim().toLowerCase();
    const list = q
      ? state.services.filter((s) => s.breed_name.toLowerCase().includes(q) || s.weight_label.toLowerCase().includes(q))
      : state.services.filter((s) => s.category === state.serviceCat);

    root.innerHTML = `
      <div class="card">
        <div class="card-title-row" style="flex-wrap:wrap;">
          <h2>Керування прайсом BIMCHIK</h2>
          <div class="segment-group">
            ${[
              ['dog_complex', 'Комплекс'],
              ['dog_deshed', 'Вичісування'],
              ['dog_wire', 'Жорсткошерсті'],
              ['cat', 'Котики'],
              ['extra', 'Доп / Озон'],
            ]
              .map(([c, lbl]) => `<button type="button" class="segment-btn ${state.serviceCat === c ? 'active' : ''}" data-svc-cat="${c}">${lbl}</button>`)
              .join('')}
          </div>
        </div>

        <div style="margin-bottom:12px;">
          <input type="search" id="admin-svc-search" class="input" placeholder="Фільтр по породі або послузі..." value="${escapeHtml(state.serviceSearch)}" />
        </div>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Порода / Послуга</th>
                <th>Гігієна / Вичес</th>
                <th>Майстер / Стрижка</th>
                <th>Старший</th>
                <th>Топ / Тримінг</th>
                <th>Хв</th>
                <th>Дія</th>
              </tr>
            </thead>
            <tbody>
              ${list
                .map(
                  (s) => `
                <tr data-svc-row="${s.id}">
                  <td>
                    <strong>${escapeHtml(s.breed_name)}</strong>
                    ${s.weight_label ? `<div style="font-size:0.75rem;color:var(--ink-500);">${escapeHtml(s.weight_label)}</div>` : ''}
                  </td>
                  <td><input class="mini-num f-hyg" type="number" value="${s.price_hygiene ?? ''}" placeholder="—" /></td>
                  <td><input class="mini-num f-mas" type="number" value="${s.price_master ?? ''}" placeholder="—" /></td>
                  <td><input class="mini-num f-sen" type="number" value="${s.price_senior ?? ''}" placeholder="—" /></td>
                  <td><input class="mini-num f-top" type="number" value="${s.category === 'dog_wire' ? (s.price_trimming ?? '') : (s.price_top ?? '')}" placeholder="—" /></td>
                  <td><input class="mini-num f-dur" style="width:58px;" type="number" value="${s.duration_min}" step="15" /></td>
                  <td><button type="button" class="btn btn-soft btn-xs" data-save-svc="${s.id}" data-cat="${s.category}">Зберегти</button></td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    root.querySelectorAll('[data-svc-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.serviceCat = btn.dataset.svcCat;
        state.serviceSearch = '';
        renderTab();
      });
    });

    const sInput = document.getElementById('admin-svc-search');
    sInput.addEventListener('input', (e) => {
      state.serviceSearch = e.target.value;
      const pos = e.target.selectionStart;
      renderTab();
      const el = document.getElementById('admin-svc-search');
      if (el) {
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    });

    root.querySelectorAll('[data-save-svc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.saveSvc);
        const cat = btn.dataset.cat;
        const row = root.querySelector(`[data-svc-row="${id}"]`);
        const body = {
          price_hygiene: row.querySelector('.f-hyg').value,
          price_master: row.querySelector('.f-mas').value,
          price_senior: row.querySelector('.f-sen').value,
          duration_min: Number(row.querySelector('.f-dur').value),
        };
        if (cat === 'dog_wire') body.price_trimming = row.querySelector('.f-top').value;
        else body.price_top = row.querySelector('.f-top').value;

        try {
          await api(`/api/admin/services/${id}`, { method: 'PATCH', body });
          toast('Ціну оновлено на сайті!', 'success');
          const sRes = await api('/api/admin/services');
          state.services = sRes.services;
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  }

  // --- TAB 4: 2 SALONS, TELEGRAM BOT & ANALYTICS ---
  function renderSalonsTab(root) {
    const salons = state.overview?.salons || [];
    const an = state.analytics;
    const tg = state.telegram || {
      enabled: false,
      hasToken: false,
      maskedToken: '',
      botUsername: '',
      chatIds: [],
      chatIdsText: '',
      notifyCancelled: true,
      notifyAdminCreated: false,
      publicBaseUrl: 'https://bimchik.com.ua',
      webhookActive: false,
      lastError: '',
      lastSentAt: '',
      seenChats: [],
    };

    const tgStatusPill =
      tg.enabled && tg.hasToken && tg.chatIds.length
        ? `<span class="status-pill status-completed">✅ Активний${tg.botUsername ? ` · @${escapeHtml(tg.botUsername)}` : ''}</span>`
        : tg.hasToken
        ? `<span class="status-pill status-pending">⚙️ ${tg.chatIds.length ? 'Вимкнено' : 'Додайте Chat ID'}</span>`
        : `<span class="status-pill status-no_show">Не підключено</span>`;

    const detectedChatsHtml = tg.seenChats?.length
      ? `
      <div class="field">
        <label>Знайдені чати (натисніть «+ Додати», щоб підключити):</label>
        <div class="tg-detected-list" id="tg-detected-list">
          ${tg.seenChats
            .map((c) => {
              const already = tg.chatIds.includes(String(c.id));
              const typeIcon = c.type === 'private' ? '👤' : '👥';
              return `
                <span class="tg-chat-chip">
                  <span>${typeIcon} ${escapeHtml(c.title)}${c.username ? ` (${escapeHtml(c.username)})` : ''} · <code class="tabular">${escapeHtml(c.id)}</code></span>
                  ${
                    already
                      ? '<span style="color:var(--mint-600); font-size:0.72rem;">✓ додано</span>'
                      : `<button type="button" data-add-tg-chat="${escapeHtml(c.id)}">+ Додати</button>`
                  }
                </span>`;
            })
            .join('')}
        </div>
      </div>`
      : '';

    const telegramCardHtml = `
      <div class="card tg-card" id="telegram-bot-card">
        <div class="card-title-row" style="flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
            <h2>✈️ Telegram-бот (нові записи)</h2>
            ${tgStatusPill}
          </div>
          ${
            tg.botUsername
              ? `<a href="https://t.me/${encodeURIComponent(tg.botUsername)}" target="_blank" rel="noopener" class="btn btn-soft btn-xs">Відкрити @${escapeHtml(tg.botUsername)} ↗</a>`
              : ''
          }
        </div>

        <ol class="tg-steps">
          <li>Відкрийте <strong>@BotFather</strong> у Telegram → надішліть <code>/newbot</code> → скопіюйте токен та вставте нижче.</li>
          <li>Увімкніть перемикач і натисніть <strong>«Зберегти налаштування»</strong> — сервер автоматично перевірить бота та підключить кнопки <strong>✅ Підтвердити / ❌ Скасувати</strong> прямо в Telegram.</li>
          <li>Напишіть своєму боту <code>/start</code> (або додайте його в групу салону й напишіть <code>/start</code>), потім натисніть <strong>«Знайти чати»</strong> і додайте потрібні чати.</li>
        </ol>

        <form id="tg-settings-form" style="display:flex; flex-direction:column; gap:12px;">
          <label class="toggle-label">
            <input type="checkbox" id="tg-enabled" ${tg.enabled ? 'checked' : ''} />
            <span>Увімкнути миттєві сповіщення про нові записи у Telegram</span>
          </label>

          <div class="tg-form-grid">
            <div class="field">
              <label for="tg-token">Токен бота (з @BotFather)</label>
              <input type="password" id="tg-token" class="input" autocomplete="off"
                     placeholder="${tg.hasToken ? `Збережено (${escapeHtml(tg.maskedToken)}) — залиште порожнім, щоб не змінювати` : '1234567890:AAH...'}" />
            </div>

            <div class="field">
              <label for="tg-chats">Chat ID отримувачів (через кому — особисті або групи)</label>
              <input type="text" id="tg-chats" class="input tabular" value="${escapeHtml(tg.chatIdsText || '')}"
                     placeholder="Наприклад: 123456789 або -1001234567890" />
            </div>
          </div>

          ${detectedChatsHtml}

          <div class="groomer-toggles-row">
            <label class="toggle-label">
              <input type="checkbox" id="tg-notify-cancel" ${tg.notifyCancelled ? 'checked' : ''} />
              <span>Сповіщати про скасування клієнтом</span>
            </label>
            <label class="toggle-label">
              <input type="checkbox" id="tg-notify-admin" ${tg.notifyAdminCreated ? 'checked' : ''} />
              <span>Також сповіщати про записи, створені адміном вручну</span>
            </label>
          </div>

          ${tg.lastError ? `<div class="tg-error-box">Остання помилка доставки: ${escapeHtml(tg.lastError)}</div>` : ''}

          <div style="display:flex; flex-wrap:wrap; gap:8px; justify-content:space-between; align-items:center;">
            <div style="display:flex; flex-wrap:wrap; gap:8px;">
              <button type="button" class="btn btn-secondary btn-sm" id="btn-tg-detect">🔍 Знайти чати (після /start)</button>
              <button type="button" class="btn btn-soft btn-sm" id="btn-tg-test">📨 Надіслати тест</button>
            </div>
            <button type="submit" class="btn btn-primary btn-sm" id="btn-tg-save">Зберегти налаштування</button>
          </div>

          <div class="tg-status-line">
            <span>Webhook (кнопки підтвердження): <strong>${tg.webhookActive ? '✅ Активний' : 'Очікує підключення HTTPS'}</strong></span>
            ${tg.lastSentAt ? `<span>Останнє сповіщення: <strong class="tabular">${escapeHtml(new Date(tg.lastSentAt).toLocaleString('uk-UA'))}</strong></span>` : ''}
          </div>
        </form>
      </div>`;

    root.innerHTML = `
      ${telegramCardHtml}

      ${
        an
          ? `
        <div class="kpi-grid" style="grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));">
          ${an.bySalon
            .map(
              (s) => `
            <div class="kpi-card">
              <small>📍 ${escapeHtml(s.short_name)}</small>
              <strong class="tabular">${formatMoney(s.revenue)}</strong>
              <div class="kpi-sub">Усього записів: ${s.total_bookings}</div>
            </div>`
            )
            .join('')}
        </div>

        <div class="card">
          <div class="card-title-row"><h2>Завантаженість майстрів (усього)</h2></div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Майстер</th><th>Грейд</th><th>Активних записів</th><th>Сума</th></tr></thead>
              <tbody>
                ${an.byGroomer
                  .map(
                    (g) => `
                  <tr>
                    <td><strong>${escapeHtml(g.name)}</strong></td>
                    <td>${tierBadge(g.tier)}</td>
                    <td class="tabular">${g.active_bookings}</td>
                    <td class="tabular"><strong>${formatMoney(g.revenue)}</strong></td>
                  </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>`
          : ''
      }

      <div class="booking-cards two-col">
        ${salons
          .map(
            (s) => `
          <div class="card" data-salon-edit="${s.id}">
            <div class="card-title-row">
              <h2>📍 ${escapeHtml(s.short_name)}</h2>
              <span class="salon-rating">★ ${Number(s.rating).toFixed(1)} (${s.reviews_count})</span>
            </div>
            <form class="salon-edit-form" data-sid="${s.id}" style="display:grid; gap:10px;">
              <div class="field"><label>Адреса</label><input class="input se-addr" value="${escapeHtml(s.address)}" /></div>
              <div class="field"><label>Телефон</label><input class="input se-phone" value="${escapeHtml(s.phone)}" /></div>
              <div class="field"><label>Графік роботи (відображення)</label><input class="input se-hours" value="${escapeHtml(s.hours_text)}" /></div>
              <div class="field"><label>Бейдж</label><input class="input se-badge" value="${escapeHtml(s.badge)}" /></div>
              <div class="field"><label>Опис</label><textarea class="textarea se-desc" style="min-height:66px;">${escapeHtml(s.description)}</textarea></div>
              <button type="submit" class="btn btn-primary btn-sm">Зберегти налаштування філії</button>
            </form>
          </div>`
          )
          .join('')}
      </div>

      <div class="card" style="margin-top:16px;">
        <div class="card-title-row">
          <h2>🔐 Безпека · Пароль адміністратора</h2>
          <span class="tier-badge tier-master">Логін: ${escapeHtml(state.user?.username || 'admin')}</span>
        </div>
        <p style="margin:0 0 12px; font-size:0.84rem; color:var(--ink-500);">
          Змініть пароль входу в адмін-панель на власний. Паролі майстрів можна змінювати у вкладці «Майстри та графіки» → «Налаштування майстрів».
        </p>
        <form id="admin-password-form" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:10px; align-items:end;">
          <div class="field">
            <label for="ap-current">Поточний пароль *</label>
            <input type="password" id="ap-current" class="input" autocomplete="current-password" required />
          </div>
          <div class="field">
            <label for="ap-new">Новий пароль *</label>
            <input type="password" id="ap-new" class="input" minlength="4" autocomplete="new-password" placeholder="Мінімум 4 символи" required />
          </div>
          <div class="field">
            <label for="ap-confirm">Підтвердження *</label>
            <input type="password" id="ap-confirm" class="input" minlength="4" autocomplete="new-password" placeholder="Повторіть новий пароль" required />
          </div>
          <div>
            <button type="submit" class="btn btn-primary btn-sm" style="width:100%;">Оновити пароль</button>
          </div>
        </form>
      </div>
    `;

    // Telegram Bot Form Handlers
    const tgForm = document.getElementById('tg-settings-form');
    const saveTgSettings = async (extraChatId = null) => {
      const chatsInput = document.getElementById('tg-chats');
      let chatsText = chatsInput.value.trim();
      if (extraChatId) {
        const parts = chatsText
          .split(/[\s,;]+/)
          .map((x) => x.trim())
          .filter(Boolean);
        if (!parts.includes(extraChatId)) parts.push(extraChatId);
        chatsText = parts.join(', ');
        chatsInput.value = chatsText;
      }

      const tokenVal = document.getElementById('tg-token').value.trim();
      const body = {
        enabled: document.getElementById('tg-enabled').checked,
        chatIds: chatsText,
        notifyCancelled: document.getElementById('tg-notify-cancel').checked,
        notifyAdminCreated: document.getElementById('tg-notify-admin').checked,
      };
      if (tokenVal) body.botToken = tokenVal;

      const res = await api('/api/admin/telegram', { method: 'PUT', body });
      state.telegram = res.config;
      renderTab();
      return res;
    };

    tgForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await saveTgSettings();
        const botName = res.config.botUsername ? ` (@${res.config.botUsername})` : '';
        toast(`Налаштування Telegram-бота збережено${botName}!`, 'success');
      } catch (err) {
        toast(err.message || 'Помилка збереження Telegram-бота', 'error');
      }
    });

    root.querySelectorAll('[data-add-tg-chat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await saveTgSettings(btn.dataset.addTgChat);
          toast('Чат додано до списку отримувачів!', 'success');
        } catch (err) {
          toast(err.message || 'Не вдалося додати чат', 'error');
        }
      });
    });

    document.getElementById('btn-tg-detect')?.addEventListener('click', async () => {
      try {
        const res = await api('/api/admin/telegram/detect-chats', { method: 'POST' });
        if (state.telegram) state.telegram.seenChats = res.chats || [];
        renderTab();
        if (res.chats?.length) {
          toast(`Знайдено чатів: ${res.chats.length}. Натисніть «+ Додати» поруч із потрібним.`, 'success');
        } else {
          toast('Чатів поки не знайдено. Надішліть /start своєму боту в Telegram і спробуйте ще раз.', 'info');
        }
      } catch (err) {
        toast(err.message || 'Не вдалося знайти чати', 'error');
      }
    });

    document.getElementById('btn-tg-test')?.addEventListener('click', async () => {
      try {
        const res = await api('/api/admin/telegram/test', { method: 'POST' });
        const fresh = await api('/api/admin/telegram');
        state.telegram = fresh.config;
        renderTab();
        toast(`Тестове повідомлення надіслано (чатів: ${res.sentCount})!`, 'success');
      } catch (err) {
        toast(err.message || 'Не вдалося надіслати тест', 'error');
      }
    });

    root.querySelectorAll('.salon-edit-form').forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const sid = Number(form.dataset.sid);
        try {
          await api(`/api/admin/salons/${sid}`, {
            method: 'PATCH',
            body: {
              address: form.querySelector('.se-addr').value,
              phone: form.querySelector('.se-phone').value,
              hours_text: form.querySelector('.se-hours').value,
              badge: form.querySelector('.se-badge').value,
              description: form.querySelector('.se-desc').value,
            },
          });
          toast('Налаштування салону збережено!', 'success');
          await loadCalendar();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    document.getElementById('admin-password-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const currentPassword = document.getElementById('ap-current').value;
      const newPassword = document.getElementById('ap-new').value;
      const confirmPassword = document.getElementById('ap-confirm').value;
      if (newPassword !== confirmPassword) {
        toast('Новий пароль і підтвердження не збігаються', 'error');
        return;
      }
      try {
        await api('/api/admin/account/password', {
          method: 'PUT',
          body: { currentPassword, newPassword },
        });
        document.getElementById('admin-password-form').reset();
        toast('Пароль адміністратора успішно оновлено!', 'success');
      } catch (err) {
        toast(err.message || 'Не вдалося змінити пароль', 'error');
      }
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
      const passInput = document.getElementById('login-pass');
      if (passInput) passInput.value = '';
      showAuth();
    });

    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await flushPendingCellSaves();
        state.tab = btn.dataset.tab;
        syncTabButtons();
        await loadAllForTab();
      });
    });

    const mqlMobile = window.matchMedia('(max-width: 899px)');
    const handleViewportBreak = () => {
      if (state.user && state.tab === 'groomers' && state.groomersSubTab === 'monthly' && state.monthlySheet) {
        const body = document.getElementById('groomers-subtab-body');
        if (body) renderMonthlySheetView(body);
      }
    };
    if (mqlMobile.addEventListener) mqlMobile.addEventListener('change', handleViewportBreak);
    else if (mqlMobile.addListener) mqlMobile.addListener(handleViewportBreak);

    document.getElementById('btn-close-admin-modal').addEventListener('click', closeModal);
    document.getElementById('admin-modal').addEventListener('click', (e) => {
      if (e.target.id === 'admin-modal') closeModal();
    });

    document.addEventListener('keydown', (e) => {
      if (!state.user || state.tab !== 'bookings') return;
      if (document.getElementById('admin-modal').classList.contains('open')) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepCalendar(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepCalendar(-1);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
