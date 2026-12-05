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

  const state = {
    user: null,
    tab: 'bookings', // bookings | groomers | services | salons
    viewMode: 'timeline', // timeline | list
    salonId: 'all',
    selectedDate: '',
    today: '',
    overview: null,
    groomers: [],
    services: [],
    serviceCat: 'dog_complex',
    serviceSearch: '',
    analytics: null,
  };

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
      await loadOverview();
      if (!state.groomers.length) {
        const gRes = await api('/api/admin/groomers');
        state.groomers = gRes.groomers;
      }
    } else if (state.tab === 'groomers') {
      if (!state.overview) await loadOverview();
      const gRes = await api('/api/admin/groomers');
      state.groomers = gRes.groomers;
    } else if (state.tab === 'services') {
      const sRes = await api('/api/admin/services');
      state.services = sRes.services;
    } else if (state.tab === 'salons') {
      await loadOverview();
      state.analytics = await api('/api/admin/analytics');
    }
    renderTab();
  }

  async function loadOverview(dateStr = state.selectedDate) {
    const params = new URLSearchParams();
    if (dateStr) params.set('date', dateStr);
    if (state.salonId && state.salonId !== 'all') params.set('salonId', String(state.salonId));
    const data = await api(`/api/admin/overview?${params}`);
    state.overview = data;
    state.today = data.today;
    state.selectedDate = data.date;
  }

  function renderTab() {
    const root = document.getElementById('workspace');
    if (state.tab === 'bookings') renderBookingsTab(root);
    else if (state.tab === 'groomers') renderGroomersTab(root);
    else if (state.tab === 'services') renderServicesTab(root);
    else if (state.tab === 'salons') renderSalonsTab(root);
  }

  // --- TAB 1: BOOKINGS & LIVE SLOT TIMELINE ---
  function renderBookingsTab(root) {
    const ov = state.overview;
    if (!ov) return;
    const stripDates = Array.from({ length: 7 }, (_, i) => addDays(ov.today, i));

    const salonSegment = `
      <div class="segment-group" id="admin-salon-seg">
        <button type="button" class="segment-btn ${state.salonId === 'all' ? 'active' : ''}" data-salon-filter="all">Усі 2 салони</button>
        ${ov.salons
          .map(
            (s) =>
              `<button type="button" class="segment-btn ${String(state.salonId) === String(s.id) ? 'active' : ''}" data-salon-filter="${s.id}">${escapeHtml(s.short_name)}</button>`
          )
          .join('')}
      </div>`;

    const viewSegment = `
      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
        <div class="segment-group">
          <button type="button" class="segment-btn ${state.viewMode === 'timeline' ? 'active' : ''}" data-view-mode="timeline">Сітка слотів</button>
          <button type="button" class="segment-btn ${state.viewMode === 'list' ? 'active' : ''}" data-view-mode="list">Список</button>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-new-booking">+ Новий запис</button>
      </div>`;

    const perSalonText = ov.kpi.perSalon.map((p) => `${p.short_name.split(',')[0]}: ${p.count}`).join(' · ');

    const bodyHtml = state.viewMode === 'timeline' ? buildTimelineHtml(ov) : buildBookingListHtml(ov);

    root.innerHTML = `
      <div class="segment-bar">
        ${salonSegment}
        ${viewSegment}
      </div>

      <div class="kpi-grid">
        <div class="kpi-card">
          <small>Активних записів</small>
          <strong class="tabular">${ov.kpi.totalActive}</strong>
          <div class="kpi-sub">${escapeHtml(perSalonText)}</div>
        </div>
        <div class="kpi-card">
          <small>Очікують підтвердження</small>
          <strong class="tabular" style="color:${ov.kpi.pending ? 'var(--amber-600)' : 'var(--ink-900)'};">${ov.kpi.pending}</strong>
          <div class="kpi-sub">Нові онлайн-заявки</div>
        </div>
        <div class="kpi-card">
          <small>Очікувана виручка</small>
          <strong class="tabular">${formatMoney(ov.kpi.expectedRevenue)}</strong>
          <div class="kpi-sub">Завершено: ${ov.kpi.completed}</div>
        </div>
        <div class="kpi-card">
          <small>На зміні майстрів</small>
          <strong class="tabular">${ov.kpi.workingGroomers}</strong>
          <div class="kpi-sub">${escapeHtml(formatDateHuman(ov.date, ov.today))}</div>
        </div>
      </div>

      <div class="date-strip no-scrollbar">
        ${stripDates
          .map((dt) => {
            const sd = formatShortDate(dt);
            return `
            <button type="button" class="date-chip ${dt === ov.date ? 'selected' : ''}" data-admin-date="${dt}">
              <span class="dow">${dt === ov.today ? 'Сьог.' : sd.dow}</span>
              <span class="daynum tabular">${sd.day}.${sd.month}</span>
            </button>`;
          })
          .join('')}
        <input type="date" id="admin-date-picker" class="input" style="width:auto; min-height:44px;" value="${ov.date}" />
      </div>

      ${bodyHtml}
    `;

    root.querySelectorAll('[data-salon-filter]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.salonId = btn.dataset.salonFilter;
        await loadOverview();
        renderTab();
      });
    });

    root.querySelectorAll('[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.viewMode = btn.dataset.viewMode;
        renderTab();
      });
    });

    root.querySelectorAll('[data-admin-date]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await loadOverview(btn.dataset.adminDate);
        renderTab();
      });
    });

    document.getElementById('admin-date-picker').addEventListener('change', async (e) => {
      if (e.target.value) {
        await loadOverview(e.target.value);
        renderTab();
      }
    });

    document.getElementById('btn-new-booking').addEventListener('click', () => openBookingModal(null));

    root.querySelectorAll('[data-edit-booking]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = Number(el.dataset.editBooking);
        const bk = ov.bookings.find((b) => b.id === id);
        if (bk) openBookingModal(bk);
      });
    });

    root.querySelectorAll('[data-quick-confirm]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await api(`/api/admin/bookings/${btn.dataset.quickConfirm}`, {
          method: 'PATCH',
          body: { status: 'confirmed' },
        });
        toast('Запис підтверджено', 'success');
        await loadOverview();
        renderTab();
      });
    });

    root.querySelectorAll('[data-remove-block]').forEach((el) => {
      el.addEventListener('click', async () => {
        if (!confirm('Видалити цю перерву з графіка?')) return;
        await api(`/api/admin/blocks/${el.dataset.removeBlock}`, { method: 'DELETE' });
        toast('Перерву видалено', 'success');
        await loadOverview();
        renderTab();
      });
    });
  }

  function buildTimelineHtml(ov) {
    const groomers = ov.timelineGroomers || [];
    if (!groomers.length) {
      return `<div class="empty-state"><h4>На цю дату немає активних змін</h4><p>Неділя — вихідний у салонах, або всі майстри мають вихідний.</p></div>`;
    }

    const START_HOUR = 10;
    const END_HOUR = 18;
    const PX_PER_HOUR = 54;
    const totalHeight = (END_HOUR - START_HOUR) * PX_PER_HOUR;
    const colTemplate = `66px repeat(${groomers.length}, minmax(165px, 1fr))`;

    const hoursCells = [];
    for (let h = START_HOUR; h < END_HOUR; h++) {
      hoursCells.push(`<div class="tl-hour-cell tabular">${String(h).padStart(2, '0')}:00</div>`);
    }

    const lanesHtml = groomers
      .map((g) => {
        const evHtml = [];

        for (const bl of g.blocks) {
          const top = ((bl.start_min - START_HOUR * 60) / 60) * PX_PER_HOUR;
          const height = Math.max(26, ((bl.end_min - bl.start_min) / 60) * PX_PER_HOUR);
          evHtml.push(`
            <div class="tl-event block-item" style="top:${top}px; height:${height}px;" data-remove-block="${bl.id}" title="Натисніть, щоб видалити перерву">
              <strong>⏸ ${escapeHtml(bl.reason)}</strong>
              <span class="tabular">${bl.start_time}–${bl.end_time}</span>
            </div>`);
        }

        for (const bk of g.bookings) {
          const top = ((bk.start_min - START_HOUR * 60) / 60) * PX_PER_HOUR;
          const height = Math.max(40, ((bk.end_min - bk.start_min) / 60) * PX_PER_HOUR);
          evHtml.push(`
            <div class="tl-event booking-${bk.status}" style="top:${top}px; height:${height}px;" data-edit-booking="${bk.id}">
              <strong>${bk.start_time} · ${escapeHtml(bk.pet_name || bk.breed_name)}</strong>
              <span>${escapeHtml(bk.breed_name)} · ${escapeHtml(bk.client_name)}</span>
              <span class="tabular">${escapeHtml(bk.price_display)}</span>
            </div>`);
        }

        return `<div class="tl-lane" style="height:${totalHeight}px;">${evHtml.join('')}</div>`;
      })
      .join('');

    return `
      <div class="timeline-scroll">
        <div class="timeline-grid">
          <div class="tl-header" style="grid-template-columns:${colTemplate};">
            <div class="tl-corner">Час</div>
            ${groomers
              .map(
                (g) => `
              <div class="tl-groomer-col-head">
                <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHtml(g.avatar_color)};margin-right:5px;"></span>
                ${escapeHtml(g.name)}
                <small>📍 ${escapeHtml(g.shift.salon_short_name)} · ${g.shift.start_time}–${g.shift.end_time}</small>
              </div>`
              )
              .join('')}
          </div>
          <div class="tl-body" style="grid-template-columns:${colTemplate};">
            <div class="tl-hours-col">${hoursCells.join('')}</div>
            ${lanesHtml}
          </div>
        </div>
      </div>`;
  }

  function buildBookingListHtml(ov) {
    if (!ov.bookings.length) {
      return `<div class="empty-state"><h4>На цю дату записів немає</h4><p>Натисніть «+ Новий запис», щоб додати візит вручну.</p></div>`;
    }
    return `
      <div class="booking-cards two-col">
        ${ov.bookings
          .map(
            (bk) => `
          <article class="b-card is-${bk.status}" data-edit-booking="${bk.id}" style="cursor:pointer;">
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
              <span>✂️ ${escapeHtml(bk.groomer_name)}</span>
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
  function openBookingModal(bk) {
    const modal = document.getElementById('admin-modal');
    const title = document.getElementById('admin-modal-title');
    const body = document.getElementById('admin-modal-body');
    const salons = state.overview?.salons || [];
    const groomers = state.groomers || [];

    const isEdit = Boolean(bk);
    title.textContent = isEdit ? `Запис ${bk.booking_code}` : 'Новий запис (телефон / рецепція)';

    body.innerHTML = `
      <form id="admin-bk-form" style="display:grid; gap:12px;">
        <div class="choice-grid">
          <div class="field">
            <label>Салон</label>
            <select id="ab-salon" class="select">
              ${salons.map((s) => `<option value="${s.id}" ${(bk?.salon_id || salons[0]?.id) === s.id ? 'selected' : ''}>${escapeHtml(s.short_name)}</option>`).join('')}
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
            <input type="date" id="ab-date" class="input" value="${bk?.date || state.selectedDate}" required />
          </div>
          <div class="field">
            <label>Початок</label>
            <input type="time" id="ab-start" class="input" value="${bk?.start_time || '10:00'}" step="1800" required />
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
        await loadOverview();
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
        await loadOverview();
        renderTab();
      });
    }
  }

  function closeModal() {
    document.getElementById('admin-modal').classList.remove('open');
  }

  // --- TAB 2: GROOMERS & MULTI-SALON SCHEDULES ---
  function renderGroomersTab(root) {
    const salons = state.overview?.salons || [];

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
                <div class="avatar-circle" style="background:${escapeHtml(g.avatar_color)}; width:42px; height:42px; font-size:0.88rem;">${escapeHtml(initials(g.name))}</div>
                <div>
                  <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <h3>${escapeHtml(g.name)}</h3>
                    ${tierBadge(g.tier)}
                    ${g.handles_cats ? '<span class="tag-pill cat">Котомайстер</span>' : ''}
                  </div>
                  <small style="color:var(--ink-500);">Логін у кабінет грумера: <strong>${escapeHtml(g.username || '—')}</strong></small>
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
            handlesCats: document.getElementById('ng-cats').checked,
          },
        });
        toast('Нового майстра додано!', 'success');
        await loadAllForTab();
      } catch (err) {
        toast(err.message, 'error');
      }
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
          await loadOverview();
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
  }

  document.addEventListener('DOMContentLoaded', init);
})();
