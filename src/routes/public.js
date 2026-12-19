const express = require('express');
const crypto = require('node:crypto');
const {
  FIXED_SLOT_STARTS,
  TIER_PRIORITY,
  getKyivNow,
  addDays,
  minutesToTime,
  timeToMinutes,
  getGroomerShiftForDate,
  getAvailableSlots,
  getDaysAvailability,
  getEligibleGroomers,
  checkGroomerEligibility,
  getCustomSlotsForDate,
  getEffectiveTierForService,
  isGroomerIntervalFree,
  isGroomerFree,
  computePriceQuote,
  normalizeInstagram,
  autoCompleteExpiredBookings,
} = require('../slots');
const { notifyNewBooking, notifyBookingCancelled } = require('../telegram');
const { signBookingToken, verifyBookingToken } = require('../auth');
const { createRateLimiter } = require('../rate-limit');

const UA_PHONE_RE = /^\+380[3-9]\d{8}$/;
const MAX_BOOKING_HORIZON_DAYS = 90;
const MAX_ACTIVE_BOOKINGS_PER_PHONE = 4;

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10 && digits.startsWith('0')) return `+38${digits}`;
  if (digits.length === 11 && digits.startsWith('80')) return `+3${digits}`;
  if (digits.length === 12 && digits.startsWith('380')) return `+${digits}`;
  return '';
}

function isValidUaPhone(normalized) {
  return UA_PHONE_RE.test(String(normalized || ''));
}

function phonesMatch(rawA, rawB) {
  const a = normalizePhone(rawA);
  const b = normalizePhone(rawB);
  if (a && b) return a === b;
  const dA = String(rawA || '').replace(/\D/g, '');
  const dB = String(rawB || '').replace(/\D/g, '');
  return dA.length >= 10 && dA === dB;
}

function isStaffUser(req) {
  return Boolean(req.user && ['admin', 'groomer'].includes(req.user.role));
}

function serializePublicBooking(row, addonsOverride = null) {
  const addons = addonsOverride ?? JSON.parse(row.addons_json || '[]');
  const { groomer_notes, ...safeRow } = row;
  return {
    ...safeRow,
    start_time: minutesToTime(row.start_min),
    end_time: minutesToTime(row.end_min),
    addons,
    manage_token: signBookingToken(row.booking_code, row.client_phone),
  };
}

function generateBookingCode(db) {
  for (let i = 0; i < 20; i++) {
    const num = crypto.randomInt(1000, 9999);
    const code = `BM-${num}`;
    const exists = db.prepare('SELECT 1 FROM bookings WHERE booking_code = ?').get(code);
    if (!exists) return code;
  }
  return `BM-${Date.now().toString().slice(-5)}`;
}

function createPublicRouter(db) {
  const router = express.Router();

  const bookingBurstLimiter = createRateLimiter({
    name: 'booking-burst',
    windowMs: 60 * 1000,
    max: 2,
    message: 'Занадто часті спроби запису. Зачекайте хвилину та спробуйте ще раз.',
  });

  const bookingWindowLimiter = createRateLimiter({
    name: 'booking-window',
    windowMs: 30 * 60 * 1000,
    max: 5,
    message: 'Досягнуто ліміт онлайн-записів. Якщо потрібно записати кількох улюбленців — зателефонуйте нам.',
  });

  const lookupLimiter = createRateLimiter({
    name: 'booking-lookup',
    windowMs: 10 * 60 * 1000,
    max: 15,
    message: 'Забагато запитів пошуку. Зачекайте кілька хвилин.',
  });

  const cancelLimiter = createRateLimiter({
    name: 'booking-cancel',
    windowMs: 15 * 60 * 1000,
    max: 8,
    message: 'Забагато спроб скасування. Зачекайте кілька хвилин або зателефонуйте нам.',
  });

  const icsLimiter = createRateLimiter({
    name: 'booking-ics',
    windowMs: 10 * 60 * 1000,
    max: 20,
    message: 'Забагато запитів. Спробуйте трохи пізніше.',
  });

  router.get('/bootstrap', (req, res) => {
    const kyivNow = getKyivNow();
    const salons = db.prepare('SELECT * FROM salons WHERE active = 1 ORDER BY id ASC').all();
    const groomers = db
      .prepare(
        `SELECT g.*
         FROM groomers g
         WHERE g.active = 1
         ORDER BY g.sort_order ASC, g.id ASC`
      )
      .all();

    const schedules = db
      .prepare(
        `SELECT gs.groomer_id, gs.day_of_week, gs.salon_id, gs.is_working, gs.start_min, gs.end_min, s.short_name AS salon_name
         FROM groomer_schedules gs
         JOIN salons s ON s.id = gs.salon_id
         ORDER BY gs.day_of_week ASC`
      )
      .all();

    const schedByGroomer = new Map();
    for (const sc of schedules) {
      if (!schedByGroomer.has(sc.groomer_id)) schedByGroomer.set(sc.groomer_id, []);
      schedByGroomer.get(sc.groomer_id).push(sc);
    }

    // Derive which salons each groomer works at from the compiled schedule
    // (date-specific overrides + weekly shifts) plus any upcoming manual open slots ("віконця").
    const upcomingCustomRows = db
      .prepare(
        `SELECT DISTINCT groomer_id, salon_id
         FROM custom_slots
         WHERE date >= ?`
      )
      .all(kyivNow.date);
    const customSalonsByGroomer = new Map();
    for (const row of upcomingCustomRows) {
      if (!customSalonsByGroomer.has(row.groomer_id)) {
        customSalonsByGroomer.set(row.groomer_id, new Set());
      }
      customSalonsByGroomer.get(row.groomer_id).add(Number(row.salon_id));
    }

    const horizonDays = 21;
    const enrichedGroomers = groomers.map((g) => {
      const gSched = schedByGroomer.get(g.id) || [];
      const upcomingSalonIds = new Set(customSalonsByGroomer.get(g.id) || []);
      for (let i = 0; i < horizonDays; i++) {
        const dateStr = addDays(kyivNow.date, i);
        const shift = getGroomerShiftForDate(db, g.id, dateStr);
        if (shift && shift.salon_id) {
          upcomingSalonIds.add(Number(shift.salon_id));
        }
      }
      return {
        ...g,
        workingSalonIds: [...upcomingSalonIds],
        schedule: gSched,
      };
    });

    const services = db
      .prepare('SELECT * FROM services WHERE active = 1 ORDER BY sort_order ASC, id ASC')
      .all();

    const addons = services.filter((s) => s.is_addon === 1);

    res.json({
      kyivNow,
      salons,
      groomers: enrichedGroomers,
      services,
      addons,
    });
  });

  router.get('/availability/days', (req, res) => {
    const salonId = Number(req.query.salonId);
    const durationMin = Math.max(30, Math.min(240, Number(req.query.durationMin) || 120));
    const petType = req.query.petType === 'cat' ? 'cat' : 'dog';
    const groomerId = req.query.groomerId && req.query.groomerId !== 'any' ? Number(req.query.groomerId) : null;
    const serviceId = req.query.serviceId ? Number(req.query.serviceId) : null;
    const serviceMode = String(req.query.serviceMode || 'complex');
    const breedName = String(req.query.breedName || '').trim();
    const daysCount = Math.max(7, Math.min(31, Number(req.query.days) || 21));

    if (!salonId) {
      return res.status(400).json({ error: 'Оберіть салон' });
    }

    const service = serviceId
      ? db.prepare('SELECT * FROM services WHERE id = ? AND active = 1').get(serviceId)
      : null;

    const { date: startDate } = getKyivNow();
    const days = getDaysAvailability(db, {
      salonId,
      startDate,
      days: daysCount,
      durationMin,
      petType,
      groomerId,
      service,
      serviceMode,
      breedName,
    });

    res.json({ startDate, days });
  });

  router.get('/availability/slots', (req, res) => {
    const salonId = Number(req.query.salonId);
    const dateStr = String(req.query.date || '');
    const durationMin = Math.max(30, Math.min(240, Number(req.query.durationMin) || 120));
    const petType = req.query.petType === 'cat' ? 'cat' : 'dog';
    const groomerId = req.query.groomerId && req.query.groomerId !== 'any' ? Number(req.query.groomerId) : null;
    const serviceId = req.query.serviceId ? Number(req.query.serviceId) : null;
    const serviceMode = String(req.query.serviceMode || 'complex');
    const breedName = String(req.query.breedName || '').trim();

    if (!salonId || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: 'Невірний салон або дата' });
    }

    const service = serviceId
      ? db.prepare('SELECT * FROM services WHERE id = ? AND active = 1').get(serviceId)
      : null;

    const data = getAvailableSlots(db, {
      salonId,
      dateStr,
      durationMin,
      petType,
      groomerId,
      service,
      serviceMode,
      breedName,
    });
    res.json(data);
  });

  router.post('/bookings', bookingBurstLimiter, bookingWindowLimiter, (req, res) => {
    const body = req.body || {};
    if (String(body.website || body.company || body.hp_field || '').trim()) {
      return res.status(400).json({ error: 'Некоректний запит' });
    }

    const salonId = Number(body.salonId);
    const dateStr = String(body.date || '');
    const startMin = typeof body.startMin === 'number' ? body.startMin : timeToMinutes(body.startTime);
    const petType = body.petType === 'cat' ? 'cat' : 'dog';
    const petName = String(body.petName || '').trim().slice(0, 60);
    const breedName = String(body.breedName || '').trim().slice(0, 100);
    const petWeight = String(body.petWeight || '').trim().slice(0, 40);
    const serviceId = body.serviceId ? Number(body.serviceId) : null;
    const serviceMode = String(body.serviceMode || 'complex');
    const addonIds = Array.isArray(body.addonIds) ? body.addonIds.map(Number).filter(Boolean) : [];
    const isKitten = body.isKitten ? 1 : 0;
    const hasMats = body.hasMats ? 1 : 0;
    const clientName = String(body.clientName || '').trim().slice(0, 80);
    const clientPhone = normalizePhone(body.clientPhone);
    const clientInstagram = normalizeInstagram(body.clientInstagram);
    const clientNotes = String(body.clientNotes || '').trim().slice(0, 500);
    const requestedGroomerId =
      body.groomerId && body.groomerId !== 'any' ? Number(body.groomerId) : null;

    if (!salonId || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: 'Оберіть салон та дату візиту' });
    }
    if (!Number.isFinite(startMin) || startMin < 420 || startMin > 1320) {
      return res.status(400).json({ error: 'Оберіть один із доступних слотів: 10:00, 12:30, 15:00 або відкрите віконце' });
    }
    if (!clientName || clientName.length < 2) {
      return res.status(400).json({ error: "Введіть ваше ім'я" });
    }
    if (!isValidUaPhone(clientPhone)) {
      return res.status(400).json({
        error: 'Введіть коректний український номер телефону (наприклад, +380 97 123 45 67)',
      });
    }

    const service = serviceId
      ? db.prepare('SELECT * FROM services WHERE id = ? AND active = 1').get(serviceId)
      : null;

    if (requestedGroomerId) {
      const requestedGroomer = db
        .prepare('SELECT * FROM groomers WHERE id = ? AND active = 1')
        .get(requestedGroomerId);
      const elig = checkGroomerEligibility(requestedGroomer, {
        petType,
        service,
        serviceMode,
        breedName,
      });
      if (!elig.ok) {
        return res.status(400).json({ error: elig.reason });
      }
    }

    const addons = addonIds.length
      ? db
          .prepare(
            `SELECT * FROM services WHERE id IN (${addonIds.map(() => '?').join(',')}) AND active = 1`
          )
          .all(...addonIds)
      : [];

    const kyivNow = getKyivNow();
    if (dateStr < kyivNow.date || (dateStr === kyivNow.date && startMin < kyivNow.minutes + 15)) {
      return res.status(400).json({ error: 'Цей час уже минув. Оберіть інший вільний слот.' });
    }
    if (dateStr > addDays(kyivNow.date, MAX_BOOKING_HORIZON_DAYS)) {
      return res.status(400).json({
        error: `Онлайн-запис доступний не більше ніж на ${MAX_BOOKING_HORIZON_DAYS} днів наперед.`,
      });
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const activeForPhone = db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM bookings
           WHERE client_phone = ?
             AND date >= ?
             AND status IN ('pending', 'confirmed')`
        )
        .get(clientPhone, kyivNow.date);
      if (Number(activeForPhone?.cnt || 0) >= MAX_ACTIVE_BOOKINGS_PER_PHONE) {
        db.exec('ROLLBACK');
        return res.status(429).json({
          error: `У вас уже є ${MAX_ACTIVE_BOOKINGS_PER_PHONE} активні майбутні записи. Для додаткових записів, будь ласка, зателефонуйте нам.`,
        });
      }

      const isFixedStart = FIXED_SLOT_STARTS.includes(startMin);
      const eligible = isFixedStart
        ? getEligibleGroomers(db, {
            salonId,
            dateStr,
            petType,
            groomerId: requestedGroomerId,
            service,
            serviceMode,
            breedName,
          })
        : [];

      const matchingCustomSlots = getCustomSlotsForDate(db, {
        salonId,
        dateStr,
        petType,
        groomerId: requestedGroomerId,
        service,
        serviceMode,
        breedName,
      }).filter((cs) => Number(cs.start_min) === startMin);

      if (!isFixedStart && !matchingCustomSlots.length) {
        db.exec('ROLLBACK');
        return res.status(400).json({
          error: 'Оберіть один із доступних слотів: 10:00, 12:30, 15:00 або відкрите віконце',
        });
      }

      const preliminaryDur = service
        ? computePriceQuote(service, { mode: serviceMode, tier: 'master', addons, isKitten: Boolean(isKitten) }).durationMin
        : Math.max(30, Number(body.durationMin) || 120);

      const endMin = startMin + preliminaryDur;

      const fittingCustomSlots = matchingCustomSlots.filter((cs) => Number(cs.duration_min) >= preliminaryDur);
      if (!isFixedStart && !fittingCustomSlots.length) {
        db.exec('ROLLBACK');
        return res.status(400).json({
          error: 'Тривалість обраної послуги перевищує тривалість цього віконця.',
        });
      }

      // Build unified candidate groomer list (scheduled shift + fitting manual windows)
      const candidatesById = new Map();
      for (const g of eligible) {
        candidatesById.set(g.id, { ...g, fromScheduled: true, fromCustomSlot: false });
      }
      for (const cs of fittingCustomSlots) {
        if (candidatesById.has(cs.groomer_id)) {
          candidatesById.get(cs.groomer_id).fromCustomSlot = true;
        } else {
          candidatesById.set(cs.groomer_id, {
            id: cs.groomer_id,
            name: cs.name,
            slug: cs.slug,
            tier: cs.tier,
            cat_tier: cs.cat_tier,
            bio: cs.bio,
            specialties: cs.specialties,
            handles_cats: cs.handles_cats,
            handles_large_dogs: cs.handles_large_dogs,
            avatar_color: cs.avatar_color,
            fromScheduled: false,
            fromCustomSlot: true,
          });
        }
      }

      // Pick requested groomer or highest-priority available groomer (top -> senior -> master)
      let chosenGroomer = null;
      const sortedCandidates = [...candidatesById.values()].sort(
        (a, b) =>
          (TIER_PRIORITY[getEffectiveTierForService(a, service)] || 9) -
          (TIER_PRIORITY[getEffectiveTierForService(b, service)] || 9)
      );

      for (const g of sortedCandidates) {
        if (g.fromScheduled && isGroomerFree(db, g.id, salonId, dateStr, startMin, endMin)) {
          chosenGroomer = g;
          break;
        }
        if (g.fromCustomSlot && isGroomerIntervalFree(db, g.id, dateStr, startMin, endMin)) {
          chosenGroomer = g;
          break;
        }
      }

      if (!chosenGroomer) {
        db.exec('ROLLBACK');
        return res.status(409).json({
          error: 'На жаль, цей слот щойно зайняли. Оберіть інший вільний час.',
        });
      }

      const effectiveTier = getEffectiveTierForService(chosenGroomer, service);
      const quote = service
        ? computePriceQuote(service, {
            mode: serviceMode,
            tier: effectiveTier,
            addons,
            isKitten: Boolean(isKitten),
          })
        : {
            totalPrice: Number(body.totalPrice) || 1100,
            display: `${Number(body.totalPrice) || 1100} грн`,
            durationMin: preliminaryDur,
          };

      const modeLabel =
        service?.category === 'dog_complex'
          ? serviceMode === 'hygiene'
            ? 'Гігієнічний комплекс'
            : 'Повний комплекс'
          : service?.category === 'dog_wire'
          ? serviceMode === 'trimming'
            ? 'Тримінг'
            : 'Стрижка'
          : service?.category === 'cat'
          ? serviceMode === 'comb'
            ? 'Вичес котика'
            : 'Повний комплекс (кіт)'
          : service?.subcategory || 'Грумінг';

      const finalBreed = breedName || service?.breed_name || (petType === 'cat' ? 'Котик' : 'Собака');
      const finalWeight = petWeight || service?.weight_label || '';
      const serviceTitle = service
        ? `${modeLabel} · ${service.breed_name}${service.weight_label ? ` (${service.weight_label})` : ''}`
        : String(body.serviceTitle || 'Повний комплекс грумінгу');

      const addonsPayload = addons.map((a) => ({
        id: a.id,
        title: a.breed_name,
        price: a.price_master || a.price_min || 0,
      }));

      const bookingCode = generateBookingCode(db);

      const result = db
        .prepare(
          `INSERT INTO bookings (
            booking_code, salon_id, groomer_id, date, start_min, end_min,
            pet_type, pet_name, breed_name, pet_weight, service_id, service_mode,
            service_title, addons_json, is_kitten, has_mats, total_price, price_display,
            duration_min, client_name, client_phone, client_instagram, client_notes, status, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'client')`
        )
        .run(
          bookingCode,
          salonId,
          chosenGroomer.id,
          dateStr,
          startMin,
          startMin + quote.durationMin,
          petType,
          petName,
          finalBreed,
          finalWeight,
          service ? service.id : null,
          serviceMode,
          serviceTitle,
          JSON.stringify(addonsPayload),
          isKitten,
          hasMats,
          quote.totalPrice,
          quote.display,
          quote.durationMin,
          clientName,
          clientPhone,
          clientInstagram,
          clientNotes
        );

      const created = db
        .prepare(
          `SELECT b.*, s.name AS salon_name, s.short_name AS salon_short_name, s.address AS salon_address,
                  s.phone AS salon_phone, g.name AS groomer_name, g.tier AS groomer_tier, g.avatar_color AS groomer_color
           FROM bookings b
           JOIN salons s ON s.id = b.salon_id
           JOIN groomers g ON g.id = b.groomer_id
           WHERE b.id = ?`
        )
        .get(result.lastInsertRowid);

      db.exec('COMMIT');
      const telegramPayload = {
        ...created,
        start_time: minutesToTime(created.start_min),
        end_time: minutesToTime(created.end_min),
        addons: addonsPayload,
      };
      notifyNewBooking(db, telegramPayload).catch(() => {});
      res.status(201).json({ booking: serializePublicBooking(created, addonsPayload) });
    } catch (err) {
      db.exec('ROLLBACK');
      console.error('Create booking error:', err);
      res.status(500).json({ error: 'Не вдалося створити запис. Спробуйте ще раз.' });
    }
  });

  router.get('/bookings/lookup', lookupLimiter, (req, res) => {
    autoCompleteExpiredBookings(db);
    const staff = isStaffUser(req);
    const rawQ = String(req.query.q || '').trim();
    const rawPhone = String(req.query.phone || '').trim();
    const rawCode = String(req.query.code || '').trim();
    const rawToken = String(req.query.token || '').trim();

    let codeQuery = rawCode ? rawCode.toUpperCase() : '';
    let phoneQuery = rawPhone;

    if (rawQ) {
      if (rawQ.toUpperCase().startsWith('BM-')) {
        if (!codeQuery) codeQuery = rawQ.toUpperCase();
      } else if (!phoneQuery) {
        phoneQuery = rawQ;
      }
    }

    if (!codeQuery && !phoneQuery) {
      return res.status(400).json({
        error: 'Введіть номер телефону (наприклад, +380 97 123 45 67)',
      });
    }

    let rows = [];

    if (codeQuery) {
      if (!/^BM-[A-Z0-9]{3,12}$/.test(codeQuery)) {
        return res.status(400).json({ error: 'Невірний формат коду бронювання (наприклад, BM-2601)' });
      }
      if (!staff && !phoneQuery && !rawToken) {
        return res.status(400).json({
          error: 'Для пошуку за кодом бронювання вкажіть також номер телефону, на який оформлено запис.',
        });
      }
      if (phoneQuery && !staff && !isValidUaPhone(normalizePhone(phoneQuery))) {
        return res.status(400).json({
          error: 'Введіть коректний український номер телефону (наприклад, +380 97 123 45 67)',
        });
      }

      const found = db
        .prepare(
          `SELECT b.*, s.short_name AS salon_short_name, s.address AS salon_address, s.phone AS salon_phone,
                  g.name AS groomer_name, g.tier AS groomer_tier
           FROM bookings b
           JOIN salons s ON s.id = b.salon_id
           JOIN groomers g ON g.id = b.groomer_id
           WHERE upper(b.booking_code) = ?
           ORDER BY b.date DESC, b.start_min DESC`
        )
        .all(codeQuery);

      rows = found.filter(
        (r) =>
          staff ||
          (rawToken && verifyBookingToken(rawToken, r.booking_code, r.client_phone)) ||
          (phoneQuery && phonesMatch(r.client_phone, phoneQuery))
      );
    } else {
      const normPhone = normalizePhone(phoneQuery);
      if (!isValidUaPhone(normPhone)) {
        return res.status(400).json({
          error: 'Введіть повний український номер телефону (наприклад, +380 97 123 45 67)',
        });
      }
      const digits12 = normPhone.slice(1); // 380XXXXXXXXX
      const digits10 = normPhone.slice(3); // 0XXXXXXXXX
      const digits11 = `8${digits10}`; // 80XXXXXXXXX
      const found = db
        .prepare(
          `SELECT b.*, s.short_name AS salon_short_name, s.address AS salon_address, s.phone AS salon_phone,
                  g.name AS groomer_name, g.tier AS groomer_tier
           FROM bookings b
           JOIN salons s ON s.id = b.salon_id
           JOIN groomers g ON g.id = b.groomer_id
           WHERE replace(replace(replace(replace(replace(b.client_phone, '+', ''), ' ', ''), '-', ''), '(', ''), ')', '') IN (?, ?, ?)
           ORDER BY b.date DESC, b.start_min DESC
           LIMIT 20`
        )
        .all(digits12, digits10, digits11);

      rows = found.filter((r) => phonesMatch(r.client_phone, normPhone));
    }

    res.json({
      bookings: rows.map((r) => serializePublicBooking(r)),
    });
  });

  router.post('/bookings/:code/cancel', cancelLimiter, (req, res) => {
    autoCompleteExpiredBookings(db);
    const staff = isStaffUser(req);
    const code = String(req.params.code || '').trim().toUpperCase();
    const phone = String(req.body?.phone || '').trim();
    const token = String(req.body?.token || '').trim();

    if (!staff && !phone && !token) {
      return res.status(403).json({
        error: 'Для скасування запису підтвердіть номер телефону, на який його оформлено.',
      });
    }

    const booking = db
      .prepare(
        `SELECT b.*, s.short_name AS salon_short_name, g.name AS groomer_name
         FROM bookings b
         JOIN salons s ON s.id = b.salon_id
         JOIN groomers g ON g.id = b.groomer_id
         WHERE upper(b.booking_code) = ?`
      )
      .get(code);

    if (!booking) {
      return staff
        ? res.status(404).json({ error: 'Запис не знайдено' })
        : res.status(403).json({ error: 'Не вдалося підтвердити запис. Перевірте код та номер телефону.' });
    }

    const authorized =
      staff ||
      (token && verifyBookingToken(token, booking.booking_code, booking.client_phone)) ||
      (phone && phonesMatch(phone, booking.client_phone));
    if (!authorized) {
      return res.status(403).json({
        error: 'Не вдалося підтвердити запис. Перевірте код та номер телефону.',
      });
    }

    if (['completed', 'cancelled', 'no_show'].includes(booking.status)) {
      return res.status(400).json({ error: 'Цей запис уже не можна скасувати' });
    }

    db.prepare(
      `UPDATE bookings SET status = 'cancelled', auto_complete_disabled = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
    ).run(booking.id);
    notifyBookingCancelled(db, { ...booking, status: 'cancelled' }).catch(() => {});
    res.json({ ok: true, booking_code: booking.booking_code });
  });

  router.get('/bookings/:code/calendar.ics', icsLimiter, (req, res) => {
    const staff = isStaffUser(req);
    const code = String(req.params.code || '').trim().toUpperCase();
    const token = String(req.query.token || '').trim();
    const phone = String(req.query.phone || '').trim();

    if (!staff && !token && !phone) {
      return res.status(403).send('Forbidden');
    }

    const b = db
      .prepare(
        `SELECT b.*, s.name AS salon_name, s.address AS salon_address, s.phone AS salon_phone,
                g.name AS groomer_name
         FROM bookings b
         JOIN salons s ON s.id = b.salon_id
         JOIN groomers g ON g.id = b.groomer_id
         WHERE upper(b.booking_code) = ?`
      )
      .get(code);
    if (!b) return staff ? res.status(404).send('Not found') : res.status(403).send('Forbidden');

    const authorized =
      staff ||
      (token && verifyBookingToken(token, b.booking_code, b.client_phone)) ||
      (phone && phonesMatch(phone, b.client_phone));
    if (!authorized) {
      return res.status(403).send('Forbidden');
    }

    const dt = b.date.replace(/-/g, '');
    const fmtTime = (mins) =>
      `${String(Math.floor(mins / 60)).padStart(2, '0')}${String(mins % 60).padStart(2, '0')}00`;

    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//BIMCHIK//Grooming Dnipro//UK',
      'BEGIN:VEVENT',
      `UID:${b.booking_code}@bimchik.ua`,
      `DTSTART;TZID=Europe/Kyiv:${dt}T${fmtTime(b.start_min)}`,
      `DTEND;TZID=Europe/Kyiv:${dt}T${fmtTime(b.end_min)}`,
      `SUMMARY:BIMCHIK Грумінг — ${b.pet_name || b.breed_name}`,
      `LOCATION:${b.salon_address}`,
      `DESCRIPTION:Код запису: ${b.booking_code}\\nПослуга: ${b.service_title}\\nМайстер: ${b.groomer_name}\\nОрієнтовна вартість: ${b.price_display}\\nТел: ${b.salon_phone}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="bimchik-${b.booking_code}.ics"`);
    res.send(ics);
  });

  return router;
}

module.exports = { createPublicRouter, normalizePhone, isValidUaPhone };
