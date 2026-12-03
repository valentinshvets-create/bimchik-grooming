(() => {
  const {
    DOW_FULL,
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

  const state = {
    user: null,
    groomer: null,
    tab: 'day', // day | week | schedule
    selectedDate: '',
    today: '',
    dayData: null,
    weekData: null,
    schedData: null,
  };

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

  async function loadSchedule() {
    state.schedData = await api('/api/groomer/schedule');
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

      <div class="kpi-grid">
        <div class="kpi-card">
          <small>Активних записів</small>
          <strong class="tabular">${d.summary.total}</strong>
        </div>
        <div class="kpi-card">
          <small>Завершено</small>
          <strong class="tabular">${d.summary.completed}</strong>
        </div>
        <div class="kpi-card">
          <small>Очікувана каса</small>
          <strong class="tabular">${formatMoney(d.summary.expectedRevenue)}</strong>
        </div>
        <div class="kpi-card">
          <small>Виконано на суму</small>
          <strong class="tabular" style="color:var(--mint-600);">${formatMoney(d.summary.completedRevenue)}</strong>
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
      <div class="kpi-grid" style="grid-template-columns: repeat(2, 1fr);">
        <div class="kpi-card">
          <small>Записів за 7 днів</small>
          <strong class="tabular">${w.weekBookings}</strong>
        </div>
        <div class="kpi-card">
          <small>Прогноз виручки</small>
          <strong class="tabular">${formatMoney(w.weekRevenue)}</strong>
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

  function renderScheduleView(root) {
    const sc = state.schedData;
    if (!sc) {
      root.innerHTML = '<div class="empty-state"><p>Завантаження графіка...</p></div>';
      return;
    }

    const defaultDate = state.selectedDate || state.today;

    root.innerHTML = `
      <div class="card">
        <div class="card-title-row">
          <h2>Заблокувати час (перерва / обід)</h2>
        </div>
        <form id="block-form" style="display:grid; gap:10px; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); align-items:end;">
          <div class="field">
            <label>Дата</label>
            <input type="date" id="bl-date" class="input" value="${defaultDate}" required />
          </div>
          <div class="field">
            <label>З</label>
            <input type="time" id="bl-start" class="input" value="13:00" step="1800" required />
          </div>
          <div class="field">
            <label>До</label>
            <input type="time" id="bl-end" class="input" value="14:00" step="1800" required />
          </div>
          <div class="field">
            <label>Причина</label>
            <input type="text" id="bl-reason" class="input" value="Обідня перерва" required />
          </div>
          <button type="submit" class="btn btn-primary">Закрити слоти</button>
        </form>
      </div>

      <div class="card">
        <div class="card-title-row">
          <h2>Виняток на дату (вихідний або спецзміна)</h2>
        </div>
        <form id="override-form" style="display:grid; gap:10px; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); align-items:end;">
          <div class="field">
            <label>Дата</label>
            <input type="date" id="ov-date" class="input" value="${addDays(state.today, 1)}" required />
          </div>
          <div class="field">
            <label>Тип дня</label>
            <select id="ov-type" class="select">
              <option value="0">Вихідний день</option>
              <option value="1">Робоча спецзміна</option>
            </select>
          </div>
          <div class="field">
            <label>Салон (якщо робочий)</label>
            <select id="ov-salon" class="select">
              ${sc.salons.map((s) => `<option value="${s.id}">${escapeHtml(s.short_name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Коментар</label>
            <input type="text" id="ov-reason" class="input" placeholder="Вихідний / навчання..." />
          </div>
          <button type="submit" class="btn btn-soft">Застосувати</button>
        </form>

        ${
          sc.overrides.length
            ? `<div style="margin-top:14px; display:flex; flex-direction:column; gap:6px;">
                <strong style="font-size:0.82rem; color:var(--ink-500);">Активні винятки:</strong>
                ${sc.overrides
                  .map(
                    (o) => `
                  <div style="display:flex; justify-content:space-between; align-items:center; padding:8px 12px; background:var(--sky-50); border-radius:10px; font-size:0.84rem;">
                    <span><strong>${o.date}</strong> · ${o.is_working ? `Зміна ${o.start_time}–${o.end_time} (${escapeHtml(o.salon_name)})` : 'Вихідний'} ${o.reason ? `· ${escapeHtml(o.reason)}` : ''}</span>
                    <button type="button" class="btn btn-danger btn-xs" data-del-ov="${o.id}">✕</button>
                  </div>`
                  )
                  .join('')}
              </div>`
            : ''
        }
      </div>

      <div class="card">
        <div class="card-title-row">
          <h2>Мій постійний тижневий графік</h2>
        </div>
        <div class="sched-days-list">
          ${sc.weekly
            .map(
              (d) => `
            <div style="display:flex; justify-content:space-between; align-items:center; padding:10px 12px; border-radius:12px; background:${d.is_working ? 'var(--sky-50)' : '#f8fafc'}; border:1px solid var(--line); font-size:0.86rem;">
              <strong>${DOW_FULL[d.day_of_week]}</strong>
              <span>${d.is_working ? `📍 ${escapeHtml(d.salon_name)} · <strong class="tabular">${d.start_time}–${d.end_time}</strong>` : '<span style="color:var(--ink-400);">Вихідний</span>'}</span>
            </div>`
            )
            .join('')}
        </div>
      </div>

      ${
        sc.blocks.length
          ? `<div class="card">
              <div class="card-title-row"><h2>Заплановані перерви</h2></div>
              <div style="display:flex; flex-direction:column; gap:8px;">
                ${sc.blocks
                  .map(
                    (b) => `
                  <div style="display:flex; justify-content:space-between; align-items:center; padding:9px 12px; background:var(--sky-50); border-radius:12px; font-size:0.85rem;">
                    <span><strong>${b.date}</strong> · <span class="tabular">${b.start_time}–${b.end_time}</span> · ${escapeHtml(b.reason)}</span>
                    <button type="button" class="btn btn-danger btn-xs" data-del-block-sc="${b.id}">Видалити</button>
                  </div>`
                  )
                  .join('')}
              </div>
            </div>`
          : ''
      }
    `;

    document.getElementById('block-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/groomer/blocks', {
          method: 'POST',
          body: {
            date: document.getElementById('bl-date').value,
            startTime: document.getElementById('bl-start').value,
            endTime: document.getElementById('bl-end').value,
            reason: document.getElementById('bl-reason').value,
          },
        });
        toast('Слоти заблоковано! Клієнти не зможуть записатися на цей час.', 'success');
        await loadSchedule();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('override-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/groomer/overrides', {
          method: 'POST',
          body: {
            date: document.getElementById('ov-date').value,
            isWorking: document.getElementById('ov-type').value === '1',
            salonId: Number(document.getElementById('ov-salon').value),
            reason: document.getElementById('ov-reason').value,
          },
        });
        toast('Зміну на дату збережено', 'success');
        await loadSchedule();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    root.querySelectorAll('[data-del-ov]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/groomer/overrides/${btn.dataset.delOv}`, { method: 'DELETE' });
        toast('Виняток видалено', 'success');
        await loadSchedule();
      });
    });

    root.querySelectorAll('[data-del-block-sc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/groomer/blocks/${btn.dataset.delBlockSc}`, { method: 'DELETE' });
        toast('Перерву видалено', 'success');
        await loadSchedule();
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
      await api('/api/auth/logout', { method: 'POST' });
      state.user = null;
      showAuth();
    });

    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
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
