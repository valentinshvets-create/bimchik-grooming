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
    '#0F9D58', // Смарагдовий
    '#F4511E', // Коралово-помаранчевий
    '#3F51B5', // Індиго
    '#E09F00', // Золотий
    '#8E24AA', // Фіолетовий
    '#546E7A', // Графітовий
    '#039BE5', // Блакитний
    '#D81B60', // Малиновий
    '#00897B', // Бірюзовий
    '#795548', // Шоколадний
  ];

  const state = {
    user: null,
    tab: 'bookings', // bookings | groomers | services | salons
    viewMode: 'day', // day | week | list
    salonId: 'all',
    highlightGroomerId: null,
    selectedDate: '',
    today: '',
    calendar: null,
    overview: null,
    groomers: [],
    services: [],
    serviceCat: 'dog_complex',
    serviceSearch: '',
    analytics: null,
    slideDir: null, // 'from-right' | 'from-left' | null
    navigating: false,
  };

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
      if (!state.calendar) await loadCalendar();
      const gRes = await api('/api/admin/groomers');
      state.groomers = gRes.groomers;
    } else if (state.tab === 'services') {
      const sRes = await api('/api/admin/services');
      state.services = sRes.services;
    } else if (state.tab === 'salons') {
      await loadCalendar();
      state.analytics = await api('/api/admin/analytics');
    }
    renderTab();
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
      </div>`;

    const perSalonText = cal.kpi.perSalon.map((p) => `${p.short_name.split(',')[0]}: ${p.count}`).join(' · ');
    const periodLabel = isWeek
      ? `${formatShortDate(cal.startDate).day}.${formatShortDate(cal.startDate).month}–${formatShortDate(cal.endDate).day}.${formatShortDate(cal.endDate).month}`
      : formatDateHuman(state.selectedDate, cal.today);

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
        <div class="kpi-card">
          <small>Очікують підтвердження</small>
          <strong class="tabular" style="color:${cal.kpi.pending ? 'var(--amber-600)' : 'var(--ink-900)'};">${cal.kpi.pending}</strong>
          <div class="kpi-sub">Нові онлайн-заявки</div>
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

    document.getElementById('btn-new-booking').addEventListener('click', () => openBookingModal(null));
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

    // Determine vertical hour range (default 09:00..19:00, auto-expands if bookings exist earlier/later)
    let startHour = 9;
    let endHour = 19;
    for (const d of days) {
      for (const b of d.bookings) {
        startHour = Math.min(startHour, Math.floor(b.start_min / 60));
        endHour = Math.max(endHour, Math.ceil(b.end_min / 60));
      }
    }
    const pxPerHour = isWeek ? 54 : 66;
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
                <span style="font-size:0.74rem; color:var(--ink-500);">${d.bookings.length} записів · ${d.blocks.length} перерв</span>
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
        const combined = [
          ...d.bookings.map((bk) => ({ kind: 'booking', ...bk })),
          ...d.blocks.map((bl) => ({ kind: 'block', ...bl })),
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
            const petLine = ev.pet_name ? `${ev.breed_name} · ${ev.pet_name}` : ev.breed_name;
            const statusFlag =
              ev.status === 'pending'
                ? '<span class="gcal-ev-badge">Очікує</span>'
                : ev.status === 'completed'
                ? '<span class="gcal-ev-badge">✓</span>'
                : ev.status === 'in_progress'
                ? '<span class="gcal-ev-badge">▶</span>'
                : '';

            const tooltip = `${ev.start_time}–${ev.end_time} · ${petLine} · ${ev.client_name} (${ev.client_phone}) · ${ev.price_display}${addonsShort} · ${ev.groomer_name} (Салон ${salonNum})`;

            if (isWeek) {
              return `
                <div class="gcal-event is-${ev.status} ${muted ? 'is-muted' : ''}"
                     style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 1px); width:calc(${colWidthPct}% - 2px); background:${escapeHtml(bg)};"
                     data-edit-booking="${ev.id}" title="${escapeHtml(tooltip)}">
                  <div class="gcal-ev-title">${escapeHtml(ev.pet_name || ev.breed_name)}</div>
                  <div class="gcal-ev-meta">${escapeHtml(ev.breed_name)}</div>
                  ${height >= 58 ? `<div class="gcal-ev-meta tabular">${escapeHtml(ev.price_display)}</div>` : ''}
                </div>`;
            }

            return `
              <div class="gcal-event is-${ev.status} ${muted ? 'is-muted' : ''}"
                   style="top:${top}px; height:${height}px; left:calc(${leftPct}% + 2px); width:calc(${colWidthPct}% - 4px); background:${escapeHtml(bg)};"
                   data-edit-booking="${ev.id}" title="${escapeHtml(tooltip)}">
                <div class="gcal-ev-title">${escapeHtml(petLine)}</div>
                <div class="gcal-ev-meta">${escapeHtml(ev.client_name)} · ${escapeHtml(ev.client_phone)}</div>
                <div class="gcal-ev-meta tabular">${escapeHtml(ev.price_display)}${escapeHtml(addonsShort)}</div>
                ${
                  height >= 72
                    ? `<div class="gcal-ev-sub">
                        <span>С${salonNum} · ${escapeHtml(ev.groomer_name.split(' ')[0])}</span>
                        ${statusFlag}
                      </div>`
                    : ''
                }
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
      if (e.target.closest('button, input, select, a, .gcal-event')) return;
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
        if (e.target.closest('.gcal-event')) return;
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

    if (!cal.bookings.length) {
      return `${listHeader}<div class="empty-state"><h4>На цю дату записів немає</h4><p>Натисніть «+ Новий запис», щоб додати візит вручну.</p></div>`;
    }
    return `
      ${listHeader}
      <div class="booking-cards two-col">
        ${cal.bookings
          .map(
            (bk) => `
          <article class="b-card is-${bk.status}" data-edit-booking="${bk.id}" style="cursor:pointer; border-left: 5px solid ${escapeHtml(bk.groomer_color || '#1fa2df')};">
            <div class="b-card-top">
              <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                <span class="b-time-badge tabular">${bk.start_time}–${bk.end_time}</span>
                <span style="font-size:0.75rem; font-weight:800; color:var(--ink-400);">${escapeHtml(bk.booking_code)}</span>
              </div>
              ${statusBadge(bk.status)}
            </div>
            <h3 class="b-pet-title">${bk.pet_type === 'cat' ? '🐱' : '🐶'} ${escapeHtml(bk.pet_name ? `${bk.pet_name} · ${bk.breed_name}` : bk.breed_name)}</h3>
            <div class="b-service-line">${escapeHtml(bk.service_title)}</div>
            <div class="b-meta-row">
              <span>📍 ${escapeHtml(bk.salon_short_name)}</span>
              <span><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${escapeHtml(bk.groomer_color || '#1fa2df')};margin-right:4px;"></span>${escapeHtml(bk.groomer_name)}</span>
              <span>👤 ${escapeHtml(bk.client_name)} (${escapeHtml(bk.client_phone)})</span>
              <strong class="tabular">${escapeHtml(bk.price_display)}</strong>
            </div>
            <div class="b-actions">
              ${bk.status === 'pending' ? `<button type="button" class="btn btn-primary btn-xs" data-quick-confirm="${bk.id}">✓ Підтвердити</button>` : ''}
              <button type="button" class="btn btn-secondary btn-xs" data-edit-booking="${bk.id}">Редагувати / Перенести</button>
            </div>
          </article>`
          )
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
    const defaultDate = bk?.date || preset.date || state.selectedDate || state.today;
    const defaultStart = bk?.start_time || preset.startTime || '10:00';
    title.textContent = isEdit ? `Запис ${bk.booking_code}` : 'Новий запис (телефон / рецепція)';

    body.innerHTML = `
      <form id="admin-bk-form" style="display:grid; gap:12px;">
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
              ${groomers.map((g) => `<option value="${g.id}" ${(bk?.groomer_id || groomers[0]?.id) === g.id ? 'selected' : ''}>${escapeHtml(g.name)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px;">
          <div class="field">
            <label>Дата</label>
            <input type="date" id="ab-date" class="input" value="${defaultDate}" required />
          </div>
          <div class="field">
            <label>Початок</label>
            <input type="time" id="ab-start" class="input" value="${defaultStart}" step="1800" required />
          </div>
          <div class="field">
            <label>Тривалість (хв)</label>
            <select id="ab-dur" class="select">
              ${[30, 60, 90, 120, 150, 180].map((m) => `<option value="${m}" ${(bk?.duration_min || 120) === m ? 'selected' : ''}>${m} хв</option>`).join('')}
            </select>
          </div>
        </div>

        ${
          !isEdit
            ? `
          <div class="choice-grid">
            <div class="field">
              <label>Тип улюбленця</label>
              <select id="ab-pet-type" class="select">
                <option value="dog">Собака</option>
                <option value="cat">Кіт</option>
              </select>
            </div>
            <div class="field">
              <label>Кличка</label>
              <input type="text" id="ab-pet-name" class="input" placeholder="Барні" />
            </div>
          </div>
          <div class="choice-grid">
            <div class="field">
              <label>Порода</label>
              <input type="text" id="ab-breed" class="input" placeholder="Йорк / Шпіц / Мальтіпу" required />
            </div>
            <div class="field">
              <label>Послуга</label>
              <input type="text" id="ab-service" class="input" value="Повний комплекс" required />
            </div>
          </div>
          <div class="choice-grid">
            <div class="field">
              <label>Ім'я клієнта *</label>
              <input type="text" id="ab-client" class="input" placeholder="Олена" required />
            </div>
            <div class="field">
              <label>Телефон *</label>
              <input type="tel" id="ab-phone" class="input" placeholder="+380..." required />
            </div>
          </div>`
            : `
          <div class="summary-box">
            <div class="summary-row"><span>Улюбленець</span><strong>${escapeHtml(bk.pet_name || '—')} · ${escapeHtml(bk.breed_name)}</strong></div>
            <div class="summary-row"><span>Послуга</span><strong>${escapeHtml(bk.service_title)}</strong></div>
            <div class="summary-row"><span>Клієнт</span><strong>${escapeHtml(bk.client_name)} · <a href="tel:${escapeHtml(bk.client_phone)}">${escapeHtml(bk.client_phone)}</a></strong></div>
          </div>`
        }

        <div class="choice-grid">
          <div class="field">
            <label>Вартість (грн)</label>
            <input type="number" id="ab-price" class="input" value="${bk?.total_price || 1200}" min="0" step="50" required />
          </div>
          <div class="field">
            <label>Статус</label>
            <select id="ab-status" class="select">
              ${[
                ['pending', 'Очікує'],
                ['confirmed', 'Підтверджено'],
                ['in_progress', 'У роботі'],
                ['completed', 'Завершено'],
                ['cancelled', 'Скасовано'],
                ['no_show', 'Не прийшов'],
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
          ${isEdit ? `<button type="button" class="btn btn-danger btn-sm" id="btn-del-bk">Видалити запис</button>` : '<span></span>'}
          <button type="submit" class="btn btn-primary btn-sm">${isEdit ? 'Зберегти зміни' : 'Створити запис'}</button>
        </div>
      </form>
    `;

    modal.classList.add('open');

    document.getElementById('admin-bk-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        if (isEdit) {
          await api(`/api/admin/bookings/${bk.id}`, {
            method: 'PATCH',
            body: {
              salonId: Number(document.getElementById('ab-salon').value),
              groomerId: Number(document.getElementById('ab-groomer').value),
              date: document.getElementById('ab-date').value,
              startTime: document.getElementById('ab-start').value,
              durationMin: Number(document.getElementById('ab-dur').value),
              totalPrice: Number(document.getElementById('ab-price').value),
              status: document.getElementById('ab-status').value,
              client_notes: document.getElementById('ab-notes').value,
            },
          });
          toast('Запис оновлено', 'success');
        } else {
          await api('/api/admin/bookings', {
            method: 'POST',
            body: {
              salonId: Number(document.getElementById('ab-salon').value),
              groomerId: Number(document.getElementById('ab-groomer').value),
              date: document.getElementById('ab-date').value,
              startTime: document.getElementById('ab-start').value,
              durationMin: Number(document.getElementById('ab-dur').value),
              petType: document.getElementById('ab-pet-type').value,
              petName: document.getElementById('ab-pet-name').value,
              breedName: document.getElementById('ab-breed').value,
              serviceTitle: `${document.getElementById('ab-service').value} · ${document.getElementById('ab-breed').value}`,
              clientName: document.getElementById('ab-client').value,
              clientPhone: document.getElementById('ab-phone').value,
              totalPrice: Number(document.getElementById('ab-price').value),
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

  function closeModal() {
    document.getElementById('admin-modal').classList.remove('open');
  }

  // --- TAB 2: GROOMERS & MULTI-SALON SCHEDULES ---
  function renderGroomersTab(root) {
    const salons = state.calendar?.salons || state.overview?.salons || [];
    const defaultNewColor = GROOMER_PALETTE[state.groomers.length % GROOMER_PALETTE.length];

    root.innerHTML = `
      <div class="card">
        <div class="card-title-row">
          <h2>Додати нового майстра</h2>
        </div>
        <form id="add-groomer-form" style="display:grid; gap:10px; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); align-items:end;">
          <div class="field"><label>Ім'я майстра</label><input id="ng-name" class="input" placeholder="Ольга" required /></div>
          <div class="field">
            <label>Грейд</label>
            <select id="ng-tier" class="select">
              <option value="master">Майстер</option>
              <option value="senior">Старший майстер</option>
              <option value="top">Топ майстер</option>
            </select>
          </div>
          <div class="field">
            <label>Основна філія</label>
            <select id="ng-salon" class="select">
              ${salons.map((s) => `<option value="${s.id}">${escapeHtml(s.short_name)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label>Логін для входу</label><input id="ng-user" class="input" placeholder="olga" required /></div>
          <div class="field"><label>Пароль</label><input id="ng-pass" class="input" value="1234" required /></div>
          <div class="field">
            <label>Колір слотів</label>
            <input type="color" id="ng-color" class="input" value="${defaultNewColor}" style="padding:4px 8px; cursor:pointer;" />
          </div>
          <label class="toggle-label" style="min-height:46px;"><input type="checkbox" id="ng-cats" /> Працює з котами</label>
          <button type="submit" class="btn btn-primary">+ Додати</button>
        </form>
      </div>

      ${state.groomers
        .map((g) => {
          const daysOrder = [1, 2, 3, 4, 5, 6, 0];
          const schedMap = new Map(g.schedule.map((s) => [s.day_of_week, s]));
          return `
          <div class="card" data-groomer-card="${g.id}">
            <div class="card-title-row" style="flex-wrap:wrap;">
              <div style="display:flex; align-items:center; gap:10px;">
                <div class="avatar-circle" data-groomer-avatar="${g.id}" style="background:${escapeHtml(g.avatar_color)}; width:42px; height:42px; font-size:0.88rem;">${escapeHtml(initials(g.name))}</div>
                <div>
                  <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <h3>${escapeHtml(g.name)}</h3>
                    ${tierBadge(g.tier)}
                    ${g.handles_cats ? '<span class="tag-pill cat">Котомайстер</span>' : ''}
                  </div>
                  <small style="color:var(--ink-500);">Логін у кабінет грумера: <strong>${escapeHtml(g.username || '—')}</strong></small>
                  <div class="color-swatches" style="margin-top:6px;" title="Колір слотів майстра у календарі">
                    ${GROOMER_PALETTE.map(
                      (hex) => `
                      <button type="button" class="color-swatch ${String(g.avatar_color).toUpperCase() === hex.toUpperCase() ? 'active' : ''}"
                              style="background:${hex};" data-set-gcolor="${g.id}" data-hex="${hex}" aria-label="Колір ${hex}"></button>`
                    ).join('')}
                  </div>
                </div>
              </div>
              <button type="button" class="btn btn-primary btn-sm" data-save-sched="${g.id}">Зберегти графік</button>
            </div>

            <div class="sched-days-list">
              ${daysOrder
                .map((dow) => {
                  const row = schedMap.get(dow) || { salon_id: g.primary_salon_id || 1, is_working: 0, start_time: '10:00', end_time: '18:00' };
                  return `
                  <div class="sched-day-row" data-dow="${dow}">
                    <strong>${DOW_SHORT[dow]}</strong>
                    <label class="toggle-label">
                      <input type="checkbox" class="sc-work" ${row.is_working ? 'checked' : ''} />
                      <span>Працює</span>
                    </label>
                    <select class="select sc-salon">
                      ${salons.map((s) => `<option value="${s.id}" ${row.salon_id === s.id ? 'selected' : ''}>📍 ${escapeHtml(s.short_name)}</option>`).join('')}
                    </select>
                    <input type="time" class="input sc-start" value="${row.start_time}" step="1800" />
                    <input type="time" class="input sc-end" value="${row.end_time}" step="1800" />
                  </div>`;
                })
                .join('')}
            </div>
          </div>`;
        })
        .join('')}
    `;

    document.getElementById('add-groomer-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/groomers', {
          method: 'POST',
          body: {
            name: document.getElementById('ng-name').value,
            tier: document.getElementById('ng-tier').value,
            primarySalonId: Number(document.getElementById('ng-salon').value),
            username: document.getElementById('ng-user').value,
            password: document.getElementById('ng-pass').value,
            avatarColor: document.getElementById('ng-color').value,
            handlesCats: document.getElementById('ng-cats').checked,
          },
        });
        toast('Нового майстра додано!', 'success');
        await loadAllForTab();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    root.querySelectorAll('[data-set-gcolor]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const gid = Number(btn.dataset.setGcolor);
        const hex = btn.dataset.hex;
        try {
          await api(`/api/admin/groomers/${gid}`, {
            method: 'PATCH',
            body: { avatar_color: hex },
          });
          const target = state.groomers.find((x) => x.id === gid);
          if (target) target.avatar_color = hex;
          toast('Колір слотів майстра оновлено!', 'success');
          renderTab();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    root.querySelectorAll('[data-save-sched]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const gid = Number(btn.dataset.saveSched);
        const card = root.querySelector(`[data-groomer-card="${gid}"]`);
        const days = [...card.querySelectorAll('.sched-day-row')].map((row) => ({
          day_of_week: Number(row.dataset.dow),
          is_working: row.querySelector('.sc-work').checked,
          salon_id: Number(row.querySelector('.sc-salon').value),
          start_time: row.querySelector('.sc-start').value,
          end_time: row.querySelector('.sc-end').value,
        }));
        try {
          await api(`/api/admin/groomers/${gid}/schedule`, { method: 'PUT', body: { days } });
          toast('Тижневий графік оновлено! Слоти на сайті синхронізовано.', 'success');
        } catch (err) {
          toast(err.message, 'error');
        }
      });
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

  // --- TAB 4: 2 SALONS & ANALYTICS ---
  function renderSalonsTab(root) {
    const salons = state.overview?.salons || [];
    const an = state.analytics;

    root.innerHTML = `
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
    `;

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
  }

  function bindEvents() {
    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      await performLogin(
        document.getElementById('login-user').value,
        document.getElementById('login-pass').value
      );
    });

    document.getElementById('btn-demo-admin').addEventListener('click', () => {
      performLogin('admin', 'bimchik2026');
    });

    document.getElementById('btn-logout').addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' });
      state.user = null;
      showAuth();
    });

    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.tab = btn.dataset.tab;
        syncTabButtons();
        await loadAllForTab();
      });
    });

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
