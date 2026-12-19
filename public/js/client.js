(() => {
  const {
    escapeHtml,
    brandLogoHtml,
    toast,
    api,
    formatDateHuman,
    formatShortDate,
    instagramLinkHtml,
    statusBadge,
    tierBadge,
    catRoleBadge,
    initials,
  } = window.Bimchik;

  const CAT_NOTES = {
    dog_complex:
      'У повний комплекс входить: купання, сушка, гігієнічна стрижка, підрізання і підпилювання кігтів, тримінг і чистка вушок, стрижка модельна. У гігієну: купання, сушка, кігті, вушка, гігієна та корекція морди за бажанням.',
    dog_deshed:
      'У повний комплекс входить: купання, сушка, гігієнічний догляд, підрізання і підпилювання кігтів, чистка вушок, експрес-линька, стрижка за потребою.',
    dog_wire:
      'Професійна стрижка або ручний тримінг для жорсткошерстих порід із повним гігієнічним доглядом.',
    cat:
      'У повний комплекс для кота входить: вичісування, знежирення шерсті, купання, сушка, гігієна, кігті, чистка вушок, повторне вичісування (від 2-х годин). Для малюків до 4 місяців діє знижка 20% (узгоджується з майстром).',
    extra:
      'Окремі процедури, безпечне креативне фарбування та лікувально-профілактична озонотерапія (SPA).',
  };

  const state = {
    kyivNow: null,
    salons: [],
    groomers: [],
    services: [],
    addons: [],
    activePriceCat: 'dog_complex',
    priceQuery: '',
    // Booking wizard state
    booking: {
      step: 1,
      salonId: null,
      petType: 'dog',
      serviceId: null,
      serviceMode: 'complex', // complex | hygiene | trimming | comb
      breedSearch: '',
      customBreed: '',
      addonIds: [],
      isKitten: false,
      hasMats: false,
      groomerId: 'any',
      daysSummary: [],
      date: '',
      slots: [],
      slotsLoading: false,
      startMin: null,
      startTime: '',
      clientName: '',
      clientPhone: '',
      clientInstagram: '',
      petName: '',
      clientNotes: '',
      submitting: false,
      createdBooking: null,
    },
  };

  function getSelectedService() {
    return state.services.find((s) => s.id === state.booking.serviceId) || null;
  }

  function getSelectedAddons() {
    return state.addons.filter((a) => state.booking.addonIds.includes(a.id));
  }

  function calcQuoteForTier(service, tier = 'master') {
    if (!service) return { totalPrice: 1100, display: '1100 грн', durationMin: 120 };
    const mode = state.booking.serviceMode;
    const addons = getSelectedAddons();
    const isKitten = state.booking.isKitten;

    let base = null;
    let minP = null;
    let maxP = null;

    if (service.category === 'dog_complex') {
      if (mode === 'hygiene' && service.price_hygiene) base = service.price_hygiene;
      else if (tier === 'top' && service.price_top) base = service.price_top;
      else if (tier === 'senior' && service.price_senior) base = service.price_senior;
      else base = service.price_master || service.price_hygiene || 1000;
      if (service.price_max && service.price_max > base && !service.price_senior && !service.price_top) {
        minP = base;
        maxP = service.price_max;
      }
    } else if (service.category === 'dog_wire') {
      base = mode === 'trimming' ? service.price_trimming : service.price_master;
    } else if (service.category === 'cat') {
      if (mode === 'comb' && service.price_hygiene) base = service.price_hygiene;
      else if (tier === 'top' && service.price_top) base = service.price_top;
      else base = service.price_master || service.price_hygiene || 900;
      if (isKitten && base) base = Math.round(base * 0.8);
    } else {
      base = service.price_master || service.price_min || 0;
      if (service.price_max && service.price_max > base) {
        minP = base;
        maxP = service.price_max;
      }
    }

    const addonsSum = addons.reduce((s, a) => s + Number(a.price_master || 0), 0);
    const addonsDur = addons.reduce((s, a) => s + Number(a.duration_min || 0), 0);
    const durBase =
      mode === 'hygiene' || mode === 'comb'
        ? Math.max(60, (service.duration_min || 120) - 30)
        : mode === 'trimming'
        ? (service.duration_min || 120) + 30
        : service.duration_min || 120;
    const durationMin = Math.min(240, durBase + addonsDur);
    const totalPrice = (base || 0) + addonsSum;

    let display;
    if (minP && maxP) display = `${minP + addonsSum}–${maxP + addonsSum} грн`;
    else if (service.is_from_price) display = `від ${totalPrice} грн`;
    else display = `${totalPrice} грн`;

    return { totalPrice, display, durationMin };
  }

  const COMPLEX_BREED_PATTERNS = [
    /мальт[іи]пу/i,
    /пудел/i,
    /ши[\s-]*тцу/i,
    /б[іи]шон/i,
    /мальтез/i,
  ];

  function isComplexBreedService(service) {
    const haystack = String(service?.breed_name || '').trim();
    if (!haystack) return false;
    return COMPLEX_BREED_PATTERNS.some((re) => re.test(haystack));
  }

  function isTrimmingSelection(service, serviceMode = state.booking.serviceMode) {
    if (String(serviceMode || '').trim().toLowerCase() === 'trimming') return true;
    if (service && /тримінг|триммінг|тримминг/i.test(String(service.breed_name || ''))) return true;
    return false;
  }

  function getEffectiveTierForService(groomer, service) {
    if (!groomer) return 'master';
    if (service?.category === 'cat' && groomer.cat_tier === 'top') return 'top';
    return groomer.tier || 'master';
  }

  function isGroomerEligibleForSelection(
    groomer,
    {
      salonId = null,
      petType = state.booking.petType,
      service = getSelectedService(),
      serviceMode = state.booking.serviceMode,
    } = {}
  ) {
    if (!groomer) return false;
    if (salonId && !groomer.workingSalonIds.includes(salonId)) return false;
    if (petType === 'cat' && !groomer.handles_cats) return false;
    if (isTrimmingSelection(service, serviceMode) && !groomer.handles_trimming) return false;
    const normalizedMode = String(serviceMode || 'complex').trim().toLowerCase();
    if (
      petType !== 'cat' &&
      normalizedMode !== 'hygiene' &&
      isComplexBreedService(service) &&
      Number(groomer.handles_complex_breeds ?? 1) === 0
    ) {
      return false;
    }
    if (service?.category === 'dog_complex' && service.price_top === 0) {
      if ((service.price_master || service.price_senior) && groomer.tier === 'top') return false;
    }
    return true;
  }

  function getEligibleGroomersForSelection(salonId = state.booking.salonId) {
    const svc = getSelectedService();
    return state.groomers.filter((g) =>
      isGroomerEligibleForSelection(g, {
        salonId,
        petType: state.booking.petType,
        service: svc,
        serviceMode: state.booking.serviceMode,
      })
    );
  }

  function ensureSalonHasEligibleGroomers() {
    const b = state.booking;
    if (getEligibleGroomersForSelection(b.salonId).length > 0) return false;
    const alt = state.salons.find((s) => getEligibleGroomersForSelection(s.id).length > 0);
    if (alt) {
      b.salonId = alt.id;
      return true;
    }
    return false;
  }

  function getCurrentQuote() {
    const svc = getSelectedService();
    if (!svc) return { totalPrice: 0, display: 'Оберіть послугу', durationMin: 120 };
    if (state.booking.groomerId && state.booking.groomerId !== 'any') {
      const g = state.groomers.find((x) => x.id === state.booking.groomerId);
      if (g && isGroomerEligibleForSelection(g, { salonId: state.booking.salonId })) {
        return calcQuoteForTier(svc, getEffectiveTierForService(g, svc));
      }
    }
    const eligible = getEligibleGroomersForSelection(state.booking.salonId);
    if (eligible.length > 0) {
      const quotes = eligible.map((g) => calcQuoteForTier(svc, getEffectiveTierForService(g, svc)));
      let minQ = quotes[0];
      let maxQ = quotes[0];
      for (const q of quotes) {
        if (q.totalPrice < minQ.totalPrice) minQ = q;
        if (q.totalPrice > maxQ.totalPrice) maxQ = q;
      }
      if (minQ.totalPrice !== maxQ.totalPrice && !minQ.display.includes('–')) {
        return {
          totalPrice: minQ.totalPrice,
          display: `${minQ.totalPrice}–${maxQ.totalPrice} грн`,
          durationMin: minQ.durationMin,
        };
      }
      return minQ;
    }
    const qM = calcQuoteForTier(svc, 'master');
    const qT = calcQuoteForTier(svc, 'top');
    if (qM.totalPrice !== qT.totalPrice && !qM.display.includes('–')) {
      return {
        totalPrice: qM.totalPrice,
        display: `${qM.totalPrice}–${qT.totalPrice} грн`,
        durationMin: qM.durationMin,
      };
    }
    return qM;
  }

  // --- Initial Render ---
  async function init() {
    document.getElementById('header-brand').innerHTML = brandLogoHtml('');
    document.getElementById('footer-brand').innerHTML = brandLogoHtml('');

    bindGlobalEvents();

    try {
      const data = await api('/api/bootstrap');
      state.kyivNow = data.kyivNow;
      state.salons = data.salons;
      state.groomers = data.groomers;
      state.services = data.services;
      state.addons = data.addons;
      state.booking.salonId = data.salons[0]?.id || 1;
      state.booking.serviceId = data.services[0]?.id || null;

      renderSalons();
      renderFooterLocations();
      renderPriceList();
      renderTeam();
      renderMaps();
    } catch (err) {
      toast(err.message || 'Не вдалося завантажити дані салонів', 'error');
    }
  }

  function renderFooterLocations() {
    const el = document.getElementById('footer-locations');
    if (!el || !state.salons.length) return;
    el.innerHTML = state.salons
      .map(
        (s) => `
      <div class="footer-location-item">
        <a class="footer-phone" href="tel:${escapeHtml(s.phone.replace(/[^\d+]/g, ''))}">${escapeHtml(s.phone)}</a>
        <span class="footer-address">${escapeHtml(s.address)}</span>
      </div>`
      )
      .join('');
  }

  function renderSalons() {
    const grid = document.getElementById('salons-grid');
    grid.innerHTML = state.salons
      .map(
        (s) => `
      <article class="salon-card ${state.booking.salonId === s.id ? 'active' : ''}">
        <div class="salon-card-top">
          <span class="salon-badge">${escapeHtml(s.badge)}</span>
          <span class="salon-rating"><span class="star-gold">★</span> ${Number(s.rating).toFixed(1)} (${s.reviews_count})</span>
        </div>
        <h3>${escapeHtml(s.short_name)}</h3>
        <div class="salon-meta">
          <div class="salon-meta-line">📍 ${escapeHtml(s.address)}</div>
          <div class="salon-meta-line">🕒 ${escapeHtml(s.hours_text)}</div>
          <div class="salon-meta-line">📞 <a href="tel:${escapeHtml(s.phone.replace(/[^\d+]/g, ''))}" style="font-weight:700;color:var(--ink-900);">${escapeHtml(s.phone)}</a></div>
        </div>
        <p style="margin:0; font-size:0.84rem; color: var(--ink-500);">${escapeHtml(s.description)}</p>
        <div class="salon-card-actions">
          <button type="button" class="btn btn-primary btn-sm" data-book-salon="${s.id}">
            Записатись сюди
          </button>
          <a class="btn btn-secondary btn-sm" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.map_query)}" target="_blank" rel="noopener">
            Маршрут
          </a>
        </div>
      </article>`
      )
      .join('');

    grid.querySelectorAll('[data-book-salon]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openBooking({ salonId: Number(btn.dataset.bookSalon) });
      });
    });
  }

  function renderPriceList() {
    const cat = state.activePriceCat;
    const q = state.priceQuery.trim().toLowerCase();
    document.getElementById('price-category-note').textContent = CAT_NOTES[cat] || '';

    let items = q
      ? state.services.filter(
          (s) =>
            s.breed_name.toLowerCase().includes(q) ||
            s.weight_label.toLowerCase().includes(q) ||
            s.subcategory.toLowerCase().includes(q)
        )
      : state.services.filter((s) => s.category === cat);

    const rowsEl = document.getElementById('price-rows');
    if (!items.length) {
      rowsEl.innerHTML = `<div class="empty-state"><h4>Нічого не знайдено</h4><p>Спробуйте іншу назву породи або перемкніть вкладку прайсу.</p></div>`;
      return;
    }

    rowsEl.innerHTML = items
      .map((s) => {
        const chips = [];
        if (s.category === 'dog_complex') {
          if (s.price_hygiene) {
            chips.push(
              `<button type="button" class="price-chip" data-pick-svc="${s.id}" data-mode="hygiene"><small>Гігієна</small><strong class="tabular">${s.price_hygiene}</strong></button>`
            );
          }
          if (s.price_master && s.price_max && !s.price_senior) {
            chips.push(
              `<button type="button" class="price-chip" data-pick-svc="${s.id}" data-mode="complex"><small>Комплекс</small><strong class="tabular">${s.price_master}–${s.price_max}</strong></button>`
            );
          } else {
            if (s.price_master) {
              chips.push(
                `<button type="button" class="price-chip" data-pick-svc="${s.id}" data-mode="complex" data-tier="master"><small>Майстер</small><strong class="tabular">${s.price_master}</strong></button>`
              );
            }
            if (s.price_senior) {
              chips.push(
                `<button type="button" class="price-chip" data-pick-svc="${s.id}" data-mode="complex" data-tier="senior"><small>Старший</small><strong class="tabular">${s.price_senior}</strong></button>`
              );
            }
            if (s.price_top) {
              chips.push(
                `<button type="button" class="price-chip" data-pick-svc="${s.id}" data-mode="complex" data-tier="top"><small>Топ</small><strong class="tabular">${s.price_top}${s.is_from_price ? '+' : ''}</strong></button>`
              );
            }
          }
        } else if (s.category === 'dog_wire') {
          chips.push(
            `<button type="button" class="price-chip" data-pick-svc="${s.id}" data-mode="complex"><small>Стрижка</small><strong class="tabular">${s.is_from_price ? 'від ' : ''}${s.price_master}</strong></button>`
          );
          if (s.price_trimming) {
            chips.push(
              `<button type="button" class="price-chip" data-pick-svc="${s.id}" data-mode="trimming"><small>Тримінг</small><strong class="tabular">${s.is_from_price ? 'від ' : ''}${s.price_trimming}</strong></button>`
            );
          }
        } else if (s.category === 'cat') {
          if (s.price_hygiene) {
            chips.push(
              `<button type="button" class="price-chip" data-pick-svc="${s.id}" data-mode="comb"><small>Вичес</small><strong class="tabular">${s.price_hygiene}</strong></button>`
            );
          }
          if (s.price_master) {
            chips.push(
              `<button type="button" class="price-chip" data-pick-svc="${s.id}" data-mode="complex" data-tier="master"><small>Майстер</small><strong class="tabular">${s.price_master}</strong></button>`
            );
          }
          if (s.price_top) {
            chips.push(
              `<button type="button" class="price-chip" data-pick-svc="${s.id}" data-mode="complex" data-tier="top"><small>Топ</small><strong class="tabular">${s.price_top}</strong></button>`
            );
          }
        } else {
          const label = s.price_max
            ? `${s.price_master}–${s.price_max} грн`
            : `${s.is_from_price ? 'від ' : ''}${s.price_master} грн`;
          chips.push(
            `<button type="button" class="price-chip" data-pick-svc="${s.id}" data-mode="complex"><small>${escapeHtml(s.subcategory || 'Комплекс')}</small><strong class="tabular">${label}</strong></button>`
          );
        }

        return `
        <div class="price-row">
          <div class="price-row-main">
            <span class="price-breed">${escapeHtml(s.breed_name)}</span>
            ${s.weight_label ? `<span class="price-weight">${escapeHtml(s.weight_label)}</span>` : ''}
          </div>
          <div class="price-tiers-wrap">
            ${chips.join('')}
          </div>
        </div>`;
      })
      .join('');

    rowsEl.querySelectorAll('[data-pick-svc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const svcId = Number(btn.dataset.pickSvc);
        const mode = btn.dataset.mode || 'complex';
        const svc = state.services.find((x) => x.id === svcId);
        if (!svc) return;
        if (svc.is_addon) {
          openBooking({ addonIds: [svc.id] });
        } else {
          openBooking({
            petType: svc.pet_type === 'cat' ? 'cat' : 'dog',
            serviceId: svc.id,
            serviceMode: mode,
          });
        }
      });
    });
  }

  function genitiveFirstName(fullName) {
    const first = String(fullName || '').trim().split(/\s+/)[0] || '';
    const map = {
      Марина: 'Марини',
      Вікторія: 'Вікторії',
      Катерина: 'Катерини',
      Аліна: 'Аліни',
      Софія: 'Софії',
      Дарина: 'Дарини',
      Ольга: 'Ольги',
      Анна: 'Анни',
      Олена: 'Олени',
      Ірина: 'Ірини',
      Юлія: 'Юлії',
      Наталія: 'Наталії',
      Анастасія: 'Анастасії',
      Дарʼя: 'Дарʼї',
      Тетяна: 'Тетяни',
    };
    if (map[first]) return map[first];
    if (first.endsWith('ія')) return `${first.slice(0, -1)}ї`;
    if (first.endsWith('а')) return `${first.slice(0, -1)}и`;
    if (first.endsWith('я')) return `${first.slice(0, -1)}і`;
    return first;
  }

  function avatarInnerHtml(g) {
    if (g.photo_url) {
      return `<img src="${escapeHtml(g.photo_url)}" alt="${escapeHtml(g.name)}" />`;
    }
    return escapeHtml(initials(g.name));
  }

  function renderTeam() {
    const grid = document.getElementById('groomers-grid');
    grid.innerHTML = state.groomers
      .map((g) => {
        const specTags = String(g.specialties || '')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, 4);
        return `
        <article class="groomer-card">
          <div class="groomer-head">
            <div class="avatar-circle" style="background:${escapeHtml(g.avatar_color)}">${avatarInnerHtml(g)}</div>
            <div>
              <h3>${escapeHtml(g.name)}</h3>
              <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                ${tierBadge(g.tier)}
                ${catRoleBadge(g)}
                ${g.handles_trimming ? '<span class="tag-pill trimming">Тримінг</span>' : ''}
              </div>
            </div>
          </div>
          <p class="groomer-bio">${escapeHtml(g.bio)}</p>
          ${
            specTags.length
              ? `<div class="groomer-tags">${specTags.map((t) => `<span class="tag-pill">${escapeHtml(t)}</span>`).join('')}</div>`
              : ''
          }
          <div style="margin-top:auto; padding-top:6px;">
            <button type="button" class="btn btn-soft btn-sm btn-block" data-book-groomer="${g.id}">
              Записатись до ${escapeHtml(genitiveFirstName(g.name))}
            </button>
          </div>
        </article>`;
      })
      .join('');

    grid.querySelectorAll('[data-book-groomer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openBooking({
          groomerId: Number(btn.dataset.bookGroomer),
        });
      });
    });
  }

  function renderMaps() {
    const grid = document.getElementById('maps-grid');
    grid.innerHTML = state.salons
      .map(
        (s) => `
      <div class="map-card">
        <iframe
          loading="lazy"
          referrerpolicy="no-referrer-when-downgrade"
          title="Карта ${escapeHtml(s.short_name)}"
          src="https://maps.google.com/maps?q=${encodeURIComponent(s.map_query)}&t=&z=16&ie=UTF8&iwloc=&output=embed"
        ></iframe>
        <div class="map-card-body">
          <strong style="font-size:1.05rem;">${escapeHtml(s.name)}</strong>
          <span style="font-size:0.86rem; color:var(--ink-500);">📍 ${escapeHtml(s.address)}</span>
          <span style="font-size:0.86rem; color:var(--ink-500);">🕒 ${escapeHtml(s.hours_text)}</span>
          <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:6px;">
            <a href="tel:${escapeHtml(s.phone.replace(/[^\d+]/g, ''))}" class="btn btn-secondary btn-sm">📞 ${escapeHtml(s.phone)}</a>
            <button type="button" class="btn btn-primary btn-sm" data-map-book="${s.id}">Записатись</button>
          </div>
        </div>
      </div>`
      )
      .join('');

    grid.querySelectorAll('[data-map-book]').forEach((btn) => {
      btn.addEventListener('click', () => openBooking({ salonId: Number(btn.dataset.mapBook) }));
    });
  }

  // --- Booking Wizard ---
  function openBooking(preset = {}) {
    const b = state.booking;
    b.step = 1;
    b.createdBooking = null;
    b.submitting = false;
    b.startMin = null;
    b.startTime = '';
    b.date = '';
    b.slots = [];
    b.daysSummary = [];

    b.groomerId = preset.groomerId || 'any';

    if (preset.salonId) {
      b.salonId = preset.salonId;
    } else if (b.groomerId !== 'any') {
      const picked = state.groomers.find((g) => g.id === b.groomerId);
      if (picked && Array.isArray(picked.workingSalonIds) && picked.workingSalonIds.length) {
        if (!picked.workingSalonIds.includes(b.salonId)) {
          b.salonId = picked.workingSalonIds[0];
        }
      } else if (!b.salonId && state.salons[0]) {
        b.salonId = state.salons[0].id;
      }
    } else if (!b.salonId && state.salons[0]) {
      b.salonId = state.salons[0].id;
    }

    if (preset.petType) b.petType = preset.petType;
    if (preset.serviceId) {
      b.serviceId = preset.serviceId;
      b.serviceMode = preset.serviceMode || 'complex';
    } else {
      const firstForPet = state.services.find(
        (s) => !s.is_addon && (b.petType === 'cat' ? s.category === 'cat' : s.category === 'dog_complex')
      );
      if (firstForPet) {
        b.serviceId = firstForPet.id;
        b.serviceMode = 'complex';
      }
    }

    b.addonIds = Array.isArray(preset.addonIds) ? [...preset.addonIds] : [];

    if (!preset.salonId) {
      ensureSalonHasEligibleGroomers();
    }

    document.getElementById('booking-sheet').classList.add('open');
    document.body.style.overflow = 'hidden';
    renderBookingStep();
  }

  function closeBooking() {
    document.getElementById('booking-sheet').classList.remove('open');
    document.body.style.overflow = '';
  }

  function updateBookingChrome() {
    const b = state.booking;
    const stepLabels = [
      'Крок 1 з 4 · Салон та послуга',
      'Крок 2 з 4 · Оберіть майстра',
      'Крок 3 з 4 · Дата та вільний час',
      'Крок 4 з 4 · Контакти та підтвердження',
    ];
    document.getElementById('booking-step-sub').textContent = b.createdBooking
      ? 'Запис успішно оформлено!'
      : stepLabels[b.step - 1] || '';

    const bars = document.querySelectorAll('#booking-progress .sheet-progress-bar');
    bars.forEach((el, idx) => {
      el.classList.toggle('done', idx + 1 < b.step || Boolean(b.createdBooking));
      el.classList.toggle('current', idx + 1 === b.step && !b.createdBooking);
    });

    const footer = document.getElementById('booking-footer');
    if (b.createdBooking) {
      footer.style.display = 'none';
      return;
    }
    footer.style.display = 'flex';

    const quote = getCurrentQuote();
    document.getElementById('booking-price-label').textContent = quote.display;
    document.getElementById('booking-dur-label').textContent = `Тривалість ~${quote.durationMin} хв`;

    const backBtn = document.getElementById('btn-book-back');
    const nextBtn = document.getElementById('btn-book-next');
    backBtn.style.display = b.step > 1 ? 'inline-flex' : 'none';
    const noEligibleOnStep2 = b.step === 2 && getEligibleGroomersForSelection(b.salonId).length === 0;
    nextBtn.disabled = b.submitting || noEligibleOnStep2;
    nextBtn.textContent =
      b.step === 4 ? (b.submitting ? 'Записуємо...' : 'Підтвердити запис ✓') : 'Далі →';
  }

  function renderBookingStep() {
    const b = state.booking;
    const body = document.getElementById('booking-body');

    if (b.step === 2 && !b.createdBooking) {
      const eligible = getEligibleGroomersForSelection(b.salonId);
      if (eligible.length === 0) {
        b.groomerId = 'any';
      } else if (eligible.length === 1) {
        b.groomerId = eligible[0].id;
      } else if (b.groomerId !== 'any' && !eligible.some((g) => g.id === b.groomerId)) {
        b.groomerId = 'any';
      }
    }

    updateBookingChrome();

    if (b.createdBooking) {
      renderBookingSuccess(body, b.createdBooking);
      return;
    }
    if (b.step === 1) renderStep1(body);
    else if (b.step === 2) renderStep2(body);
    else if (b.step === 3) renderStep3(body);
    else if (b.step === 4) renderStep4(body);
  }

  function renderStep1(body) {
    const b = state.booking;
    const svc = getSelectedService();
    const q = b.breedSearch.trim().toLowerCase();

    const availableServices = state.services.filter((s) => {
      if (s.is_addon) return false;
      const petMatch =
        b.petType === 'cat'
          ? s.category === 'cat' || (s.category === 'extra' && s.pet_type === 'any')
          : s.category !== 'cat';
      if (!petMatch) return false;
      if (!q) return true;
      return (
        s.breed_name.toLowerCase().includes(q) ||
        s.weight_label.toLowerCase().includes(q) ||
        s.subcategory.toLowerCase().includes(q)
      );
    });

    // Mode buttons depending on selected service category
    let modeHtml = '';
    if (svc?.category === 'dog_complex' && svc.price_hygiene) {
      modeHtml = `
        <div class="field">
          <label>Формат комплексу</label>
          <div class="choice-grid">
            <button type="button" class="choice-card ${b.serviceMode === 'complex' ? 'selected' : ''}" data-set-mode="complex">
              <strong>Повний комплекс</strong>
              <span>Купання + модельна стрижка</span>
            </button>
            <button type="button" class="choice-card ${b.serviceMode === 'hygiene' ? 'selected' : ''}" data-set-mode="hygiene">
              <strong>Гігієнічний комплекс</strong>
              <span>${svc.price_hygiene} грн · без повної стрижки</span>
            </button>
          </div>
        </div>`;
    } else if (svc?.category === 'dog_wire') {
      modeHtml = `
        <div class="field">
          <label>Тип процедури для жорсткошерстих</label>
          <div class="choice-grid">
            <button type="button" class="choice-card ${b.serviceMode === 'complex' ? 'selected' : ''}" data-set-mode="complex">
              <strong>Стрижка</strong>
              <span>${svc.is_from_price ? 'від ' : ''}${svc.price_master} грн</span>
            </button>
            <button type="button" class="choice-card ${b.serviceMode === 'trimming' ? 'selected' : ''}" data-set-mode="trimming">
              <strong>Ручний тримінг</strong>
              <span>${svc.is_from_price ? 'від ' : ''}${svc.price_trimming} грн</span>
            </button>
          </div>
        </div>`;
    } else if (svc?.category === 'cat') {
      modeHtml = `
        <div class="field">
          <label>Процедура для котика</label>
          <div class="choice-grid">
            <button type="button" class="choice-card ${b.serviceMode === 'complex' ? 'selected' : ''}" data-set-mode="complex">
              <strong>Повний комплекс</strong>
              <span>Вичес + купання + сушка · від 2 год</span>
            </button>
            ${
              svc.price_hygiene
                ? `<button type="button" class="choice-card ${b.serviceMode === 'comb' ? 'selected' : ''}" data-set-mode="comb">
                    <strong>Лише вичес</strong>
                    <span>${svc.price_hygiene} грн</span>
                  </button>`
                : ''
            }
          </div>
          <label class="addon-row ${b.isKitten ? 'checked' : ''}" style="margin-top:6px;">
            <span class="addon-left">
              <input type="checkbox" id="chk-kitten" ${b.isKitten ? 'checked' : ''} />
              <span><strong>Малюк до 4 місяців</strong> · знижка 20% (узгоджується з майстром)</span>
            </span>
            <strong style="color:var(--mint-600);">-20%</strong>
          </label>
        </div>`;
    }

    let salonNoticeHtml = '';
    if (svc && getEligibleGroomersForSelection(b.salonId).length === 0) {
      const altSalon = state.salons.find((s) => s.id !== b.salonId && getEligibleGroomersForSelection(s.id).length > 0);
      if (altSalon) {
        const altNames = getEligibleGroomersForSelection(altSalon.id)
          .map((g) => g.name.split(' ')[0])
          .join(', ');
        salonNoticeHtml = `
          <div style="padding:10px 12px; border-radius:var(--radius-sm); background:#fffbeb; border:1px solid #fcd34d; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; font-size:0.82rem; color:#92400e;">
            <span><strong>Увага:</strong> цю послугу виконує майстер <strong>${escapeHtml(altNames)}</strong> у салоні <strong>${escapeHtml(altSalon.short_name)}</strong>.</span>
            <button type="button" class="btn btn-soft btn-xs" data-switch-salon="${altSalon.id}">Обрати ${escapeHtml(altSalon.short_name)}</button>
          </div>`;
      }
    }

    const relevantAddons = state.addons.filter((a) => b.petType === 'dog' || a.pet_type === 'any');

    body.innerHTML = `
      <div class="field">
        <label>1. Оберіть салон BIMCHIK</label>
        <div class="choice-grid">
          ${state.salons
            .map(
              (s) => `
            <button type="button" class="choice-card ${b.salonId === s.id ? 'selected' : ''}" data-pick-salon="${s.id}">
              <strong>${escapeHtml(s.short_name)}</strong>
              <span>${escapeHtml(s.district)}</span>
            </button>`
            )
            .join('')}
        </div>
      </div>

      <div class="field">
        <label>2. Хто прийде на грумінг?</label>
        <div class="choice-grid">
          <button type="button" class="choice-card ${b.petType === 'dog' ? 'selected' : ''}" data-pick-pet="dog">
            <strong>🐶 Песик</strong>
            <span>Стрижка, вичісування, тримінг</span>
          </button>
          <button type="button" class="choice-card ${b.petType === 'cat' ? 'selected' : ''}" data-pick-pet="cat">
            <strong>🐱 Котик</strong>
            <span>Делікатний вичес та комплекс</span>
          </button>
        </div>
      </div>

      <div class="field">
        <label>3. Порода / послуга з прайсу</label>
        <input type="search" id="bk-breed-search" class="input" placeholder="Пошук породи (йорк, шпіц, коргі...)" value="${escapeHtml(b.breedSearch)}" />
        <div class="breed-list-scroll" id="bk-breed-list">
          ${availableServices
            .map((s) => {
              const priceHint = s.price_max
                ? `${s.price_master}–${s.price_max} грн`
                : `${s.is_from_price ? 'від ' : ''}${s.price_master || s.price_hygiene} грн`;
              return `
              <button type="button" class="breed-option ${b.serviceId === s.id ? 'selected' : ''}" data-pick-service="${s.id}">
                <span>${escapeHtml(s.breed_name)} ${s.weight_label ? `<small>· ${escapeHtml(s.weight_label)}</small>` : ''}</span>
                <small class="tabular">${priceHint}</small>
              </button>`;
            })
            .join('')}
        </div>
      </div>

      ${modeHtml}
      ${salonNoticeHtml}

      <div class="field">
        <label>4. Додаткові опції (за бажанням)</label>
        <div class="addons-list">
          ${relevantAddons
            .map((a) => {
              const checked = b.addonIds.includes(a.id);
              return `
              <label class="addon-row ${checked ? 'checked' : ''}">
                <span class="addon-left">
                  <input type="checkbox" data-addon-id="${a.id}" ${checked ? 'checked' : ''} />
                  <span><strong>${escapeHtml(a.breed_name)}</strong></span>
                </span>
                <strong class="tabular">+${a.price_master} грн</strong>
              </label>`;
            })
            .join('')}
          <label class="addon-row ${b.hasMats ? 'checked' : ''}">
            <span class="addon-left">
              <input type="checkbox" id="chk-mats" ${b.hasMats ? 'checked' : ''} />
              <span><strong>Є ковтуни</strong> (майстер розбере обережно, 500 грн/год)</span>
            </span>
          </label>
        </div>
      </div>
    `;

    body.querySelectorAll('[data-pick-salon]').forEach((btn) => {
      btn.addEventListener('click', () => {
        b.salonId = Number(btn.dataset.pickSalon);
        if (b.groomerId !== 'any') {
          const picked = state.groomers.find((g) => g.id === b.groomerId);
          if (!picked || !picked.workingSalonIds.includes(b.salonId)) {
            b.groomerId = 'any';
          }
        }
        renderBookingStep();
      });
    });

    body.querySelectorAll('[data-switch-salon]').forEach((btn) => {
      btn.addEventListener('click', () => {
        b.salonId = Number(btn.dataset.switchSalon);
        b.groomerId = 'any';
        b.date = '';
        b.startMin = null;
        b.startTime = '';
        renderBookingStep();
      });
    });

    body.querySelectorAll('[data-pick-pet]').forEach((btn) => {
      btn.addEventListener('click', () => {
        b.petType = btn.dataset.pickPet;
        b.breedSearch = '';
        b.isKitten = false;
        b.addonIds = [];
        b.groomerId = 'any';
        const first = state.services.find(
          (s) => !s.is_addon && (b.petType === 'cat' ? s.category === 'cat' : s.category === 'dog_complex')
        );
        b.serviceId = first ? first.id : null;
        b.serviceMode = 'complex';
        ensureSalonHasEligibleGroomers();
        renderBookingStep();
      });
    });

    const searchInput = document.getElementById('bk-breed-search');
    searchInput.addEventListener('input', (e) => {
      b.breedSearch = e.target.value;
      const caret = e.target.selectionStart;
      renderBookingStep();
      const el = document.getElementById('bk-breed-search');
      if (el) {
        el.focus();
        el.setSelectionRange(caret, caret);
      }
    });

    body.querySelectorAll('[data-pick-service]').forEach((btn) => {
      btn.addEventListener('click', () => {
        b.serviceId = Number(btn.dataset.pickService);
        b.serviceMode = 'complex';
        ensureSalonHasEligibleGroomers();
        renderBookingStep();
      });
    });

    body.querySelectorAll('[data-set-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        b.serviceMode = btn.dataset.setMode;
        ensureSalonHasEligibleGroomers();
        renderBookingStep();
      });
    });

    const chkKitten = document.getElementById('chk-kitten');
    if (chkKitten) {
      chkKitten.addEventListener('change', (e) => {
        b.isKitten = e.target.checked;
        renderBookingStep();
      });
    }

    body.querySelectorAll('[data-addon-id]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const id = Number(chk.dataset.addonId);
        if (chk.checked) {
          if (!b.addonIds.includes(id)) b.addonIds.push(id);
        } else {
          b.addonIds = b.addonIds.filter((x) => x !== id);
        }
        renderBookingStep();
      });
    });

    document.getElementById('chk-mats').addEventListener('change', (e) => {
      b.hasMats = e.target.checked;
      renderBookingStep();
    });
  }

  function renderStep2(body) {
    const b = state.booking;
    const svc = getSelectedService();
    const salon = state.salons.find((s) => s.id === b.salonId);

    const eligibleGroomers = getEligibleGroomersForSelection(b.salonId);

    const anyQuote = getCurrentQuote();
    const svcSummary = svc
      ? `${svc.breed_name}${svc.weight_label ? ` (${svc.weight_label})` : ''}`
      : '';

    let contentHtml = '';
    if (eligibleGroomers.length === 0) {
      const otherSalons = state.salons.filter(
        (s) => s.id !== b.salonId && getEligibleGroomersForSelection(s.id).length > 0
      );
      const switchButtonsHtml = otherSalons
        .map((s) => {
          const names = getEligibleGroomersForSelection(s.id)
            .map((g) => g.name.split(' ')[0])
            .join(', ');
          return `<button type="button" class="btn btn-primary btn-sm" data-switch-salon="${s.id}">Обрати ${escapeHtml(s.short_name)} (${escapeHtml(names)})</button>`;
        })
        .join('');

      contentHtml = `
        <div class="empty-state" style="display:flex; flex-direction:column; align-items:center; gap:10px; text-align:center;">
          <h4>У салоні ${escapeHtml(salon?.short_name || '')} немає майстрів для обраної послуги</h4>
          <p style="margin:0;">Оберіть інший салон або змініть послугу на попередньому кроці.</p>
          ${switchButtonsHtml ? `<div style="display:flex; gap:8px; flex-wrap:wrap; justify-content:center; margin-top:4px;">${switchButtonsHtml}</div>` : ''}
        </div>`;
    } else {
      const anyCardHtml =
        eligibleGroomers.length >= 2
          ? `
        <button type="button" class="groomer-pick-card ${b.groomerId === 'any' ? 'selected' : ''}" data-choose-groomer="any">
          <div class="groomer-pick-left">
            <div class="avatar-circle" style="background: linear-gradient(135deg, #1fa2df, #0f85be);">★</div>
            <div>
              <strong>Будь-який вільний майстер</strong>
              <div style="font-size:0.78rem; color:var(--ink-500);">Максимум вільних віконець у графіку</div>
            </div>
          </div>
          <div class="groomer-pick-price">
            <strong class="tabular">${escapeHtml(anyQuote.display)}</strong>
            <small>~${anyQuote.durationMin} хв</small>
          </div>
        </button>`
          : '';

      contentHtml = `
      <div class="groomer-pick-list">
        ${anyCardHtml}

        ${eligibleGroomers
          .map((g) => {
            const q = calcQuoteForTier(svc, getEffectiveTierForService(g, svc));
            return `
            <button type="button" class="groomer-pick-card ${b.groomerId === g.id ? 'selected' : ''}" data-choose-groomer="${g.id}">
              <div class="groomer-pick-left">
                <div class="avatar-circle" style="background:${escapeHtml(g.avatar_color)}; width:44px; height:44px; font-size:0.9rem;">${avatarInnerHtml(g)}</div>
                <div>
                  <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                    <strong>${escapeHtml(g.name)}</strong>
                    ${tierBadge(g.tier)}
                    ${catRoleBadge(g)}
                    ${g.handles_trimming ? '<span class="tag-pill trimming">Тримінг</span>' : ''}
                  </div>
                  <div style="font-size:0.76rem; color:var(--ink-500); margin-top:2px;">${escapeHtml(g.specialties)}</div>
                </div>
              </div>
              <div class="groomer-pick-price">
                <strong class="tabular">${escapeHtml(q.display)}</strong>
                <small>~${q.durationMin} хв</small>
              </div>
            </button>`;
          })
          .join('')}
      </div>`;
    }

    body.innerHTML = `
      <div style="font-size:0.86rem; color: var(--ink-500);">
        Салон: <strong style="color:var(--ink-900);">${escapeHtml(salon?.short_name || '')}</strong> ·
        Послуга: <strong style="color:var(--ink-900);">${escapeHtml(svcSummary)}${isTrimmingSelection(svc, b.serviceMode) ? ' · Тримінг' : b.serviceMode === 'hygiene' ? ' · Гігієна' : ''}</strong>
      </div>

      ${contentHtml}
    `;

    body.querySelectorAll('[data-switch-salon]').forEach((btn) => {
      btn.addEventListener('click', () => {
        b.salonId = Number(btn.dataset.switchSalon);
        b.groomerId = 'any';
        b.date = '';
        b.startMin = null;
        b.startTime = '';
        renderBookingStep();
      });
    });

    body.querySelectorAll('[data-choose-groomer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        b.groomerId = btn.dataset.chooseGroomer === 'any' ? 'any' : Number(btn.dataset.chooseGroomer);
        b.date = '';
        b.startMin = null;
        b.startTime = '';
        renderBookingStep();
      });
    });
  }

  async function loadAvailabilityAndSlots() {
    const b = state.booking;
    const quote = getCurrentQuote();
    b.slotsLoading = true;
    renderBookingStep();

    try {
      const daysParams = new URLSearchParams({
        salonId: String(b.salonId),
        durationMin: String(quote.durationMin),
        petType: b.petType,
        groomerId: String(b.groomerId),
        serviceMode: b.serviceMode || 'complex',
        days: '21',
      });
      if (b.serviceId) daysParams.set('serviceId', String(b.serviceId));
      const daysRes = await api(`/api/availability/days?${daysParams}`);
      b.daysSummary = daysRes.days || [];

      if (!b.date || !b.daysSummary.some((d) => d.date === b.date)) {
        const firstFree = b.daysSummary.find((d) => d.freeSlots > 0) || b.daysSummary[0];
        b.date = firstFree ? firstFree.date : state.kyivNow?.date || '';
      }

      await fetchSlotsForDate(b.date);
    } catch (err) {
      b.slotsLoading = false;
      toast(err.message || 'Не вдалося завантажити слоти', 'error');
      renderBookingStep();
    }
  }

  async function fetchSlotsForDate(dateStr) {
    const b = state.booking;
    const quote = getCurrentQuote();
    b.date = dateStr;
    b.startMin = null;
    b.startTime = '';
    b.slotsLoading = true;
    renderBookingStep();

    try {
      const params = new URLSearchParams({
        salonId: String(b.salonId),
        date: dateStr,
        durationMin: String(quote.durationMin),
        petType: b.petType,
        groomerId: String(b.groomerId),
        serviceMode: b.serviceMode || 'complex',
      });
      if (b.serviceId) params.set('serviceId', String(b.serviceId));
      const res = await api(`/api/availability/slots?${params}`);
      b.slots = res.slots || [];
    } catch (err) {
      toast(err.message || 'Помилка завантаження часу', 'error');
      b.slots = [];
    } finally {
      b.slotsLoading = false;
      renderBookingStep();
    }
  }

  function renderStep3(body) {
    const b = state.booking;
    const todayStr = state.kyivNow?.date;
    const salon = state.salons.find((s) => s.id === b.salonId) || state.salons[0];
    const salonPhone = salon?.phone || '+38 (097) 093-26-97';
    const salonTelHref = `tel:${salonPhone.replace(/[^\d+]/g, '')}`;

    const dateStripHtml = b.daysSummary
      .map((d) => {
        const sd = formatShortDate(d.date);
        const cls = [
          'date-chip',
          b.date === d.date ? 'selected' : '',
          d.isClosed ? 'closed' : d.freeSlots === 0 ? 'full' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return `
        <button type="button" class="${cls}" data-pick-date="${d.date}">
          <span class="dow">${d.date === todayStr ? 'Сьог.' : sd.dow}</span>
          <span class="daynum tabular">${sd.day}.${sd.month}</span>
          ${d.freeSlots > 0 ? '<span class="dot-free" title="Є вільні слоти"></span>' : '<span style="font-size:0.62rem;">—</span>'}
        </button>`;
      })
      .join('');

    let slotsHtml = '';
    if (b.slotsLoading) {
      slotsHtml = `<div class="empty-state"><p>Перевіряємо вільні слоти у графіку майстрів...</p></div>`;
    } else if (!b.slots.length) {
      slotsHtml = `<div class="empty-state"><h4>Немає робочих змін на цей день</h4><p>Неділя — вихідний, або обраний майстер відпочиває. Оберіть іншу дату вище.</p></div>`;
    } else {
      const anyFree = b.slots.some((s) => s.available);
      slotsHtml = `
        <div class="slots-grid">
          ${b.slots
            .map(
              (s) => `
            <button type="button" class="slot-btn ${b.startMin === s.startMin ? 'selected' : ''}" data-pick-slot="${s.startMin}" data-slot-time="${s.time}" ${s.available ? '' : 'disabled'}>
              <span class="tabular">${s.time}</span>
              ${s.available && b.groomerId === 'any' ? `<small>${s.groomerCount} майстр.</small>` : !s.available ? '<small>зайнято</small>' : ''}
            </button>`
            )
            .join('')}
        </div>
        ${
          !anyFree
            ? `<p style="font-size:0.82rem; color:var(--ink-500); margin:8px 0 0;">Усі слоти на цей день зайняті або час вже минув — оберіть іншу дату.</p>`
            : b.startMin === null
            ? `<p style="font-size:0.82rem; color:var(--sky-700); font-weight:600; margin:8px 0 0;">Оберіть зручний час візиту, щоб перейти до підтвердження.</p>`
            : ''
        }
      `;
    }

    const helpNoteHtml = `
      <div class="slot-help-note" id="slot-help-note">
        <p>Якщо не знайшли для себе зручного віконця — подзвоніть нам або напишіть у інстаграм. Спробуємо допомогти</p>
        <div class="slot-help-actions">
          <a href="${escapeHtml(salonTelHref)}" class="slot-help-chip">📞 ${escapeHtml(salonPhone)}</a>
          <a href="https://www.instagram.com/bimchik.ua" target="_blank" rel="noopener" class="slot-help-chip is-ig">Instagram @bimchik.ua</a>
        </div>
      </div>`;

    body.innerHTML = `
      <div class="field">
        <label>Оберіть дату візиту</label>
        <div class="date-strip no-scrollbar">${dateStripHtml}</div>
      </div>

      <div class="field">
        <label>Вільний час · ${escapeHtml(formatDateHuman(b.date, todayStr))}</label>
        ${slotsHtml}
        ${helpNoteHtml}
      </div>
    `;

    body.querySelectorAll('[data-pick-date]').forEach((btn) => {
      btn.addEventListener('click', () => fetchSlotsForDate(btn.dataset.pickDate));
    });

    body.querySelectorAll('[data-pick-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        b.startMin = Number(btn.dataset.pickSlot);
        b.startTime = btn.dataset.slotTime;
        renderBookingStep();
      });
    });
  }

  function renderStep4(body) {
    const b = state.booking;
    const salon = state.salons.find((s) => s.id === b.salonId);
    const svc = getSelectedService();
    const groomer = b.groomerId === 'any' ? null : state.groomers.find((g) => g.id === b.groomerId);
    const quote = getCurrentQuote();
    const addons = getSelectedAddons();

    body.innerHTML = `
      <div class="summary-box">
        <div class="summary-row"><span>Салон</span><strong>${escapeHtml(salon?.short_name || '')}</strong></div>
        <div class="summary-row"><span>Дата і час</span><strong class="tabular">${escapeHtml(formatDateHuman(b.date, state.kyivNow?.date))} · ${escapeHtml(b.startTime)}</strong></div>
        <div class="summary-row"><span>Майстер</span><strong>${escapeHtml(groomer ? groomer.name : 'Будь-який вільний майстер')}</strong></div>
        <div class="summary-row"><span>Послуга</span><strong>${escapeHtml(svc?.breed_name || '')}${svc?.weight_label ? ` (${escapeHtml(svc.weight_label)})` : ''}</strong></div>
        ${addons.length ? `<div class="summary-row"><span>Додатково</span><strong>${escapeHtml(addons.map((a) => a.breed_name).join(', '))}</strong></div>` : ''}
        <div class="summary-row"><span>Орієнтовно</span><strong class="tabular" style="color:var(--sky-700);">${escapeHtml(quote.display)} (~${quote.durationMin} хв)</strong></div>
      </div>

      <div class="field">
        <label for="bk-client-name">Ваше ім'я *</label>
        <input type="text" id="bk-client-name" class="input" placeholder="Наприклад, Олена" value="${escapeHtml(b.clientName)}" required />
      </div>

      <div class="field">
        <label for="bk-client-phone">Телефон (Viber / Telegram) *</label>
        <input type="tel" id="bk-client-phone" class="input" placeholder="+380 97 000 00 00" value="${escapeHtml(b.clientPhone)}" required />
      </div>

      <div class="field">
        <label for="bk-client-ig">Instagram</label>
        <input type="text" id="bk-client-ig" class="input" placeholder="@nickname або посилання на профіль" value="${escapeHtml(b.clientInstagram)}" />
      </div>

      <div class="field">
        <label for="bk-pet-name">Кличка улюбленця</label>
        <input type="text" id="bk-pet-name" class="input" placeholder="Наприклад, Барні або Луна" value="${escapeHtml(b.petName)}" />
      </div>

      <div class="field">
        <label for="bk-notes">Коментар для грумера</label>
        <textarea id="bk-notes" class="textarea" placeholder="Побажання до стрижки, особливості характеру, алергії...">${escapeHtml(b.clientNotes)}</textarea>
      </div>
      <input type="text" id="bk-website" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;" />
    `;

    document.getElementById('bk-client-name').addEventListener('input', (e) => (b.clientName = e.target.value));
    document.getElementById('bk-client-phone').addEventListener('input', (e) => (b.clientPhone = e.target.value));
    document.getElementById('bk-client-ig').addEventListener('input', (e) => (b.clientInstagram = e.target.value));
    document.getElementById('bk-pet-name').addEventListener('input', (e) => (b.petName = e.target.value));
    document.getElementById('bk-notes').addEventListener('input', (e) => (b.clientNotes = e.target.value));
  }

  function normalizeUaPhone(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.length === 10 && digits.startsWith('0')) return `+38${digits}`;
    if (digits.length === 11 && digits.startsWith('80')) return `+3${digits}`;
    if (digits.length === 12 && digits.startsWith('380')) return `+${digits}`;
    return '';
  }

  function isValidUaPhone(raw) {
    return /^\+380[3-9]\d{8}$/.test(normalizeUaPhone(raw));
  }

  function bookingCalendarUrl(bk) {
    const qs = bk.manage_token ? `?token=${encodeURIComponent(bk.manage_token)}` : '';
    return `/api/bookings/${encodeURIComponent(bk.booking_code)}/calendar.ics${qs}`;
  }

  function renderBookingSuccess(body, bk) {
    const addonsList = Array.isArray(bk.addons) ? bk.addons : [];
    const igHtml = instagramLinkHtml(bk.client_instagram);
    body.innerHTML = `
      <div class="success-card">
        <div class="success-icon">✓</div>
        <h3 style="margin:0; font-size:1.28rem;">Заявку надіслано!</h3>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:center;">
          <div class="booking-code-pill">${escapeHtml(bk.booking_code)}</div>
          ${statusBadge(bk.status || 'pending')}
        </div>
        <p style="margin:0; font-size:0.87rem; color:var(--ink-500); max-width:38ch;">
          Заявка потрапила у графік салону зі статусом «Очікує» — адміністратор скоро її підтвердить. Збережіть код запису для перевірки статусу в розділі «Мої записи».
        </p>

        <div class="summary-box" style="width:100%; text-align:left; margin-top:4px;">
          <div class="summary-row"><span>Локація</span><strong>${escapeHtml(bk.salon_address)}</strong></div>
          <div class="summary-row"><span>Коли</span><strong class="tabular">${escapeHtml(formatDateHuman(bk.date, state.kyivNow?.date))} · ${bk.start_time}–${bk.end_time}</strong></div>
          <div class="summary-row"><span>Майстер</span><strong>${escapeHtml(bk.groomer_name)}</strong></div>
          <div class="summary-row"><span>Послуга</span><strong>${escapeHtml(bk.service_title)}</strong></div>
          ${addonsList.length ? `<div class="summary-row"><span>Додатково</span><strong>${escapeHtml(addonsList.map((a) => a.title).join(', '))}</strong></div>` : ''}
          ${igHtml ? `<div class="summary-row"><span>Instagram</span><strong>${igHtml}</strong></div>` : ''}
          <div class="summary-row"><span>Вартість</span><strong class="tabular">${escapeHtml(bk.price_display)}</strong></div>
        </div>

        <div style="display:flex; flex-wrap:wrap; gap:8px; justify-content:center; width:100%; margin-top:6px;">
          <a href="${bookingCalendarUrl(bk)}" class="btn btn-soft btn-sm">
            📅 Додати в календар
          </a>
          <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(bk.salon_address)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">
            📍 Маршрут
          </a>
          <button type="button" class="btn btn-primary btn-sm" id="btn-success-done">
            Готово
          </button>
        </div>
      </div>
    `;

    document.getElementById('btn-success-done').addEventListener('click', closeBooking);
  }

  async function handleNextStep() {
    const b = state.booking;
    if (b.step === 1) {
      if (!b.serviceId) {
        toast('Оберіть породу або послугу', 'error');
        return;
      }
      b.step = 2;
      renderBookingStep();
    } else if (b.step === 2) {
      if (getEligibleGroomersForSelection(b.salonId).length === 0) {
        toast('У цьому салоні немає майстрів для обраної послуги. Оберіть інший салон.', 'error');
        return;
      }
      b.step = 3;
      await loadAvailabilityAndSlots();
    } else if (b.step === 3) {
      if (b.startMin === null) {
        toast('Оберіть вільний час візиту', 'error');
        return;
      }
      b.step = 4;
      renderBookingStep();
    } else if (b.step === 4) {
      await submitBooking();
    }
  }

  async function submitBooking() {
    const b = state.booking;
    if (!b.clientName.trim() || b.clientName.trim().length < 2) {
      toast("Введіть ваше ім'я", 'error');
      return;
    }
    const normalizedPhone = normalizeUaPhone(b.clientPhone);
    if (!isValidUaPhone(normalizedPhone)) {
      toast('Введіть коректний український номер телефону (наприклад, +380 97 123 45 67)', 'error');
      return;
    }

    b.submitting = true;
    updateBookingChrome();

    try {
      const svc = getSelectedService();
      const websiteHp = document.getElementById('bk-website')?.value || '';
      const res = await api('/api/bookings', {
        method: 'POST',
        body: {
          salonId: b.salonId,
          groomerId: b.groomerId,
          date: b.date,
          startMin: b.startMin,
          petType: b.petType,
          petName: b.petName,
          breedName: svc?.breed_name || '',
          petWeight: svc?.weight_label || '',
          serviceId: b.serviceId,
          serviceMode: b.serviceMode,
          addonIds: b.addonIds,
          isKitten: b.isKitten,
          hasMats: b.hasMats,
          clientName: b.clientName,
          clientPhone: normalizedPhone,
          clientInstagram: b.clientInstagram,
          clientNotes: b.clientNotes,
          website: websiteHp,
        },
      });
      b.createdBooking = res.booking;
      try {
        localStorage.setItem('bimchik_last_phone', normalizedPhone);
      } catch {}
      toast('Запис успішно створено!', 'success');
      renderBookingStep();
    } catch (err) {
      toast(err.message || 'Не вдалося завершити запис', 'error');
      if (err.status === 409) {
        b.step = 3;
        await fetchSlotsForDate(b.date);
      }
    } finally {
      b.submitting = false;
      updateBookingChrome();
    }
  }

  // --- My Bookings Lookup ---
  function openLookup() {
    document.getElementById('lookup-sheet').classList.add('open');
    document.body.style.overflow = 'hidden';
    const inp = document.getElementById('lookup-phone');
    try {
      const saved = localStorage.getItem('bimchik_last_phone');
      if (saved && !inp.value) inp.value = saved;
    } catch {}
  }

  function closeLookup() {
    document.getElementById('lookup-sheet').classList.remove('open');
    document.body.style.overflow = '';
  }

  async function runLookup(phoneRaw, codeRaw = '') {
    const box = document.getElementById('lookup-results');
    const normalizedPhone = normalizeUaPhone(phoneRaw);
    if (!isValidUaPhone(normalizedPhone)) {
      box.innerHTML =
        '<p style="color:var(--rose-600);font-size:0.86rem;">Введіть повний український номер телефону (наприклад, +380 97 123 45 67).</p>';
      return;
    }
    try {
      localStorage.setItem('bimchik_last_phone', normalizedPhone);
    } catch {}

    box.innerHTML = '<p style="font-size:0.86rem;color:var(--ink-500);">Шукаємо записи...</p>';
    try {
      const qs = new URLSearchParams({ phone: normalizedPhone });
      const trimmedCode = String(codeRaw || '').trim().toUpperCase();
      if (trimmedCode) qs.set('code', trimmedCode);
      const res = await api(`/api/bookings/lookup?${qs.toString()}`);
      if (!res.bookings.length) {
        box.innerHTML = '<div class="empty-state"><h4>Записів не знайдено</h4><p>Перевірте номер телефону або код бронювання.</p></div>';
        return;
      }
      box.innerHTML = res.bookings
        .map((bk) => {
          const igHtml = instagramLinkHtml(bk.client_instagram);
          return `
        <div class="summary-box" style="background: var(--surface);">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <strong class="tabular">${escapeHtml(bk.booking_code)} · ${escapeHtml(formatDateHuman(bk.date, state.kyivNow?.date))} о ${bk.start_time}</strong>
            ${statusBadge(bk.status)}
          </div>
          <div style="font-size:0.85rem; color:var(--ink-700);">${escapeHtml(bk.service_title)}</div>
          <div style="font-size:0.8rem; color:var(--ink-500);">📍 ${escapeHtml(bk.salon_short_name)} · Майстер: ${escapeHtml(bk.groomer_name)} · ${escapeHtml(bk.price_display)}</div>
          ${igHtml ? `<div style="font-size:0.8rem;">${igHtml}</div>` : ''}
          <div style="display:flex; gap:8px; margin-top:4px; flex-wrap:wrap;">
            <a href="${bookingCalendarUrl(bk)}" class="btn btn-soft btn-xs">📅 У календар</a>
            ${
              ['pending', 'confirmed'].includes(bk.status)
                ? `<button type="button" class="btn btn-danger btn-xs" data-cancel-code="${escapeHtml(bk.booking_code)}" data-cancel-token="${escapeHtml(bk.manage_token || '')}">Скасувати запис</button>`
                : ''
            }
          </div>
        </div>`;
        })
        .join('');

      box.querySelectorAll('[data-cancel-code]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const code = btn.dataset.cancelCode;
          const token = btn.dataset.cancelToken || '';
          if (!confirm(`Скасувати запис ${code}?`)) return;
          try {
            await api(`/api/bookings/${encodeURIComponent(code)}/cancel`, {
              method: 'POST',
              body: { phone: normalizedPhone, token },
            });
            toast('Запис скасовано', 'success');
            runLookup(normalizedPhone, trimmedCode);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });
    } catch (err) {
      box.innerHTML = `<p style="color:var(--rose-600);font-size:0.86rem;">${escapeHtml(err.message)}</p>`;
    }
  }

  function bindGlobalEvents() {
    document.getElementById('btn-header-book').addEventListener('click', () => openBooking());
    document.getElementById('btn-hero-book').addEventListener('click', () => openBooking());
    document.getElementById('btn-tabbar-book').addEventListener('click', () => openBooking());
    document.getElementById('btn-book-ozone').addEventListener('click', () => {
      const ozone = state.addons.find((a) => a.breed_name.toLowerCase().includes('озонова'));
      openBooking({ addonIds: ozone ? [ozone.id] : [] });
    });

    document.getElementById('btn-close-booking').addEventListener('click', closeBooking);
    document.getElementById('booking-sheet').addEventListener('click', (e) => {
      if (e.target.id === 'booking-sheet') closeBooking();
    });
    document.getElementById('btn-book-back').addEventListener('click', () => {
      if (state.booking.step > 1) {
        state.booking.step -= 1;
        renderBookingStep();
      }
    });
    document.getElementById('btn-book-next').addEventListener('click', handleNextStep);

    // Price list tabs & search
    document.querySelectorAll('#price-tabs .price-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('#price-tabs .price-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        state.activePriceCat = tab.dataset.cat;
        state.priceQuery = '';
        document.getElementById('price-search').value = '';
        renderPriceList();
      });
    });

    document.getElementById('price-search').addEventListener('input', (e) => {
      state.priceQuery = e.target.value;
      renderPriceList();
    });

    // Lookup modal
    document.getElementById('btn-open-my-bookings').addEventListener('click', openLookup);
    document.getElementById('btn-tabbar-my').addEventListener('click', openLookup);
    document.getElementById('btn-close-lookup').addEventListener('click', closeLookup);
    document.getElementById('lookup-sheet').addEventListener('click', (e) => {
      if (e.target.id === 'lookup-sheet') closeLookup();
    });
    document.getElementById('lookup-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const phone = document.getElementById('lookup-phone').value.trim();
      const code = document.getElementById('lookup-code').value.trim();
      if (phone) runLookup(phone, code);
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
