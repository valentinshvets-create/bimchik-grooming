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
  } = window.Bimchik;

  const MONTHS_NOM = [
    'Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень',
    'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень',
  ];

  const state = {
    user: null,
    groomer: null,
    tab: 'day', // day | week | schedule
    selectedDate: '',
    today: '',
    dayData: null,
    weekData: null,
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

  async function init() {
    document.getElementById('panel-brand').innerHTML = brandLogoHtml('Кабінет грумера');
    bindEvents();
    await loadDemoPills();
    await checkSession();
  }

  async function loadDemoPills() {
    try {
      const { accounts } = await api('/api/auth/demo-accounts');
      const groomers = accounts.filter((a) => a.role === 'groomer');
      const wrap = document.getElementById('demo-groomer-pills');
      wrap.innerHTML = groomers
        .map(
          (a) =>
            `<button type="button" class="demo-pill" data-demo-login="${escapeHtml(a.username)}">${escapeHtml(a.display_name)} · ${escapeHtml(a.salon_name || '')}</button>`
        )
        .join('');
      wrap.querySelectorAll('[data-demo-login]').forEach((btn) => {
        btn.addEventListener('click', () => performLogin(btn.dataset.demoLogin, '1234'));
      });
    } catch {}
  }

  async function checkSession() {
    try {
      const { user, groomer } = await api('/api/auth/me');
      if (user && user.role === 'groomer') {
        state.user = user;
        state.groomer = groomer;
        showWorkspace();
        await loadDay();
        return;
      }
      if (user && user.role === 'admin') {
        // Admin logged in — prompt them to choose a groomer demo login or go to /admin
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

  async function loadDay(dateStr = state.selectedDate) {
    const q = dateStr ? `?date=${encodeURIComponent(dateStr)}` : '';
    const data = await api(`/api/groomer/day${q}`);
    state.dayData = data;
    state.today = data.today;
    state.selectedDate = data.date;
    renderCurrentTab();
  }

  async function loadWeek() {
    const start = state.today || '';
    const q = start ? `?startDate=${encodeURIComponent(start)}` : '';
    state.weekData = await api(`/api/groomer/week${q}`);
    renderCurrentTab();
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
    if (state.tab === 'day') renderDayView(root);
    else if (state.tab === 'week') renderWeekView(root);
    else if (state.tab === 'schedule') renderScheduleView(root);
  }

  function renderDayView(root) {
    const d = state.dayData;
    if (!d) return;

    const stripDates = Array.from({ length: 7 }, (_, i) => addDays(d.today, i));
    const shift = d.shift;

    const eventsHtml = !d.bookings.length && !d.blocks.length
      ? `<div class="empty-state">
           <h4>На цей день записів ще немає</h4>
           <p>${shift ? 'Усі слоти вашої зміни зараз вільні для клієнтів.' : 'У вас вихідний день.'}</p>
         </div>`
      : `
        <div class="booking-cards">
          ${d.blocks
            .map(
              (bl) => `
            <div class="b-card" style="background: var(--sky-50); border-style: dashed;">
              <div class="b-card-top">
                <span class="b-time-badge tabular">⏸ ${bl.start_time} – ${bl.end_time}</span>
                <button type="button" class="btn btn-danger btn-xs" data-del-block="${bl.id}">Зняти перерву</button>
              </div>
              <div class="b-service-line">${escapeHtml(bl.reason)} · ${escapeHtml(bl.salon_short_name)}</div>
            </div>`
            )
            .join('')}

          ${d.bookings
            .map((bk) => {
              const addonsText = bk.addons?.length ? bk.addons.map((a) => a.title).join(', ') : '';
              return `
              <article class="b-card is-${bk.status}">
                <div class="b-card-top">
                  <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <span class="b-time-badge tabular">${bk.start_time} – ${bk.end_time}</span>
                    <span style="font-size:0.75rem; font-weight:800; color:var(--ink-400);">${escapeHtml(bk.booking_code)}</span>
                  </div>
                  ${statusBadge(bk.status)}
                </div>

                <div>
                  <h3 class="b-pet-title">
                    ${bk.pet_type === 'cat' ? '🐱' : '🐶'}
                    ${escapeHtml(bk.pet_name ? `${bk.pet_name} · ${bk.breed_name}` : bk.breed_name)}
                    ${bk.has_mats ? '<span class="status-pill status-pending" style="margin-left:6px;">Ковтуни</span>' : ''}
                  </h3>
                  <div class="b-service-line">${escapeHtml(bk.service_title)}</div>
                  ${addonsText ? `<div style="font-size:0.8rem; color:var(--sky-700); font-weight:700; margin-top:2px;">+ ${escapeHtml(addonsText)}</div>` : ''}
                </div>

                <div class="b-meta-row">
                  <span>👤 ${escapeHtml(bk.client_name)}</span>
                  <a href="tel:${escapeHtml(bk.client_phone)}" style="color:var(--sky-700); font-weight:700;">📞 ${escapeHtml(bk.client_phone)}</a>
                  <strong class="tabular" style="color:var(--ink-900);">${escapeHtml(bk.price_display)}</strong>
                </div>

                ${bk.client_notes ? `<div class="b-note-box"><strong>Коментар клієнта:</strong> ${escapeHtml(bk.client_notes)}</div>` : ''}

                <div class="field" style="gap:4px;">
                  <label style="font-size:0.74rem;">Нотатка майстра (поведінка, насадки, косметика)</label>
                  <div style="display:flex; gap:6px;">
                    <input type="text" class="input" style="min-height:38px; font-size:0.84rem;" data-note-input="${bk.id}" value="${escapeHtml(bk.groomer_notes || '')}" placeholder="Наприклад: боїться фену біля вух, насадка 6 мм..." />
                    <button type="button" class="btn btn-soft btn-xs" data-save-note="${bk.id}">Зберегти</button>
                  </div>
                </div>

                <div class="b-actions">
                  ${bk.status === 'pending' ? `<button type="button" class="btn btn-primary btn-xs" data-set-status="${bk.id}" data-status="confirmed">Підтвердити</button>` : ''}
                  ${['pending', 'confirmed'].includes(bk.status) ? `<button type="button" class="btn btn-primary btn-xs" data-set-status="${bk.id}" data-status="in_progress">▶ Почати роботу</button>` : ''}
                  ${['confirmed', 'in_progress'].includes(bk.status) ? `<button type="button" class="btn btn-success btn-xs" data-set-status="${bk.id}" data-status="completed">✓ Завершити</button>` : ''}
                  ${['pending', 'confirmed'].includes(bk.status) ? `<button type="button" class="btn btn-secondary btn-xs" data-set-status="${bk.id}" data-status="no_show">Не прийшов</button>` : ''}
                </div>
              </article>`;
            })
            .join('')}
        </div>`;

    root.innerHTML = `
      <div class="shift-banner ${shift ? '' : 'off'}">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          <span>${escapeHtml(d.groomer.name)} · ${escapeHtml(d.groomer.role_title)}</span>
          ${tierBadge(d.groomer.tier)}
        </div>
        <strong>${shift ? `📍 ${escapeHtml(shift.salon?.short_name || '')} · ${shift.start_time}–${shift.end_time}` : 'Сьогодні вихідний день'}</strong>
        <span>${escapeHtml(formatDateHuman(d.date, d.today))} ${shift?.salon?.address ? `· ${escapeHtml(shift.salon.address)}` : ''}</span>
      </div>

      <div class="date-strip no-scrollbar">
        ${stripDates
          .map((dt) => {
            const sd = formatShortDate(dt);
            return `
            <button type="button" class="date-chip ${dt === d.date ? 'selected' : ''}" data-pick-day="${dt}">
              <span class="dow">${dt === d.today ? 'Сьог.' : sd.dow}</span>
              <span class="daynum tabular">${sd.day}.${sd.month}</span>
            </button>`;
          })
          .join('')}
        <input type="date" id="groomer-date-input" class="input" style="width:auto; min-height:44px;" value="${d.date}" />
      </div>

      <div class="kpi-grid" style="grid-template-columns: repeat(2, 1fr);">
        <div class="kpi-card">
          <small>Активних записів</small>
          <strong class="tabular">${d.summary.total}</strong>
        </div>
        <div class="kpi-card">
          <small>Завершено</small>
          <strong class="tabular">${d.summary.completed}</strong>
        </div>
      </div>

      ${eventsHtml}
    `;

    root.querySelectorAll('[data-pick-day]').forEach((btn) => {
      btn.addEventListener('click', () => loadDay(btn.dataset.pickDay));
    });
    document.getElementById('groomer-date-input').addEventListener('change', (e) => {
      if (e.target.value) loadDay(e.target.value);
    });

    root.querySelectorAll('[data-set-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.setStatus;
        const status = btn.dataset.status;
        try {
          await api(`/api/groomer/bookings/${id}`, { method: 'PATCH', body: { status } });
          toast('Статус запису оновлено', 'success');
          await loadDay();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    root.querySelectorAll('[data-save-note]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.saveNote;
        const input = root.querySelector(`[data-note-input="${id}"]`);
        try {
          await api(`/api/groomer/bookings/${id}`, {
            method: 'PATCH',
            body: { groomer_notes: input.value },
          });
          toast('Нотатку збережено', 'success');
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    root.querySelectorAll('[data-del-block]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/groomer/blocks/${btn.dataset.delBlock}`, { method: 'DELETE' });
          toast('Перерву видалено', 'success');
          await loadDay();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  }

  function renderWeekView(root) {
    const w = state.weekData;
    if (!w) {
      root.innerHTML = '<div class="empty-state"><p>Завантаження тижня...</p></div>';
      return;
    }

    root.innerHTML = `
      <div class="kpi-grid" style="grid-template-columns: 1fr;">
        <div class="kpi-card">
          <small>Записів за 7 днів</small>
          <strong class="tabular">${w.weekBookings}</strong>
        </div>
      </div>

      <div class="card">
        <div class="card-title-row">
          <h2>Мій графік на 7 днів</h2>
          <span style="font-size:0.8rem; color:var(--ink-500);">Натисніть на день для деталей</span>
        </div>
        <div class="week-grid">
          ${w.days
            .map(
              (day) => `
            <button type="button" class="week-day-card ${day.isWorking ? '' : 'off'} ${day.date === state.selectedDate ? 'active' : ''}" data-open-day="${day.date}" style="text-align:left;">
              <strong style="font-size:0.86rem;">${escapeHtml(formatDateHuman(day.date, state.today))}</strong>
              <span style="font-size:0.78rem; color:var(--sky-700); font-weight:700;">${day.isWorking ? `📍 ${escapeHtml(day.salonName)}` : 'Вихідний'}</span>
              <span class="tabular" style="font-size:0.76rem; color:var(--ink-500);">${escapeHtml(day.shiftText)}</span>
              <div style="margin-top:6px; font-size:0.82rem; font-weight:800;">
                ${day.bookingsCount} зап. · <span class="tabular">${formatMoney(day.revenue)}</span>
              </div>
            </button>`
            )
            .join('')}
        </div>
      </div>
    `;

    root.querySelectorAll('[data-open-day]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.tab = 'day';
        syncTabButtons();
        await loadDay(btn.dataset.openDay);
      });
    });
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
      state.monthlySheet = null;
      showAuth();
    });

    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await flushPendingCellSaves();
        state.tab = btn.dataset.tab;
        syncTabButtons();
        if (state.tab === 'day') await loadDay();
        else if (state.tab === 'week') await loadWeek();
        else if (state.tab === 'schedule') await loadSchedule();
      });
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
