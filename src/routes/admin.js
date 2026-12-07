const express = require('express');
const crypto = require('node:crypto');
const { requireRole, hashPassword } = require('../auth');
const {
  getKyivNow,
  addDays,
  getDayOfWeek,
  minutesToTime,
  timeToMinutes,
  getGroomerShiftForDate,
  isGroomerFree,
  intervalsOverlap,
} = require('../slots');

function createAdminRouter(db) {
  const router = express.Router();
  router.use(requireRole('admin'));

  router.get('/overview', (req, res) => {
    const { date: today } = getKyivNow();
    const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || ''))
      ? String(req.query.date)
      : today;
    const salonFilter = req.query.salonId && req.query.salonId !== 'all' ? Number(req.query.salonId) : null;

    const salons = db.prepare('SELECT * FROM salons ORDER BY id ASC').all();
    const groomers = db.prepare('SELECT * FROM groomers WHERE active = 1 ORDER BY sort_order ASC, id ASC').all();

    const bookingParams = [dateStr];
    let bookingSql = `
      SELECT b.*, s.short_name AS salon_short_name, s.address AS salon_address,
             g.name AS groomer_name, g.tier AS groomer_tier, g.avatar_color AS groomer_color
      FROM bookings b
      JOIN salons s ON s.id = b.salon_id
      JOIN groomers g ON g.id = b.groomer_id
      WHERE b.date = ?
    `;
    if (salonFilter) {
      bookingSql += ' AND b.salon_id = ?';
      bookingParams.push(salonFilter);
    }
    bookingSql += ' ORDER BY b.start_min ASC, b.id ASC';

    const bookings = db
      .prepare(bookingSql)
      .all(...bookingParams)
      .map((b) => ({
        ...b,
        start_time: minutesToTime(b.start_min),
        end_time: minutesToTime(b.end_min),
        addons: JSON.parse(b.addons_json || '[]'),
      }));

    const blockParams = [dateStr];
    let blockSql = `
      SELECT tb.*, g.name AS groomer_name, g.avatar_color AS groomer_color, s.short_name AS salon_short_name
      FROM time_blocks tb
      JOIN groomers g ON g.id = tb.groomer_id
      JOIN salons s ON s.id = tb.salon_id
      WHERE tb.date = ?
    `;
    if (salonFilter) {
      blockSql += ' AND tb.salon_id = ?';
      blockParams.push(salonFilter);
    }
    blockSql += ' ORDER BY tb.start_min ASC';

    const blocks = db
      .prepare(blockSql)
      .all(...blockParams)
      .map((bl) => ({
        ...bl,
        start_time: minutesToTime(bl.start_min),
        end_time: minutesToTime(bl.end_min),
      }));

    // Build groomer timeline columns for the selected date & salon filter
    const salonsMap = new Map(salons.map((s) => [s.id, s]));
    const timelineGroomers = [];
    for (const g of groomers) {
      const shift = getGroomerShiftForDate(db, g.id, dateStr);
      if (shift && (!salonFilter || Number(shift.salon_id) === salonFilter)) {
        timelineGroomers.push({
          ...g,
          shift: {
            ...shift,
            start_time: minutesToTime(shift.start_min),
            end_time: minutesToTime(shift.end_min),
            salon_short_name: salonsMap.get(shift.salon_id)?.short_name || '',
          },
          bookings: bookings.filter((b) => b.groomer_id === g.id && b.status !== 'cancelled'),
          blocks: blocks.filter((bl) => bl.groomer_id === g.id),
        });
      }
    }

    const activeBookings = bookings.filter((b) => !['cancelled', 'no_show'].includes(b.status));
    const pendingCount = bookings.filter((b) => b.status === 'pending').length;
    const completedCount = bookings.filter((b) => b.status === 'completed').length;
    const expectedRevenue = activeBookings.reduce((s, b) => s + (b.total_price || 0), 0);

    // Per-salon counts for today
    const perSalon = salons.map((s) => {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS cnt, COALESCE(SUM(total_price), 0) AS rev
           FROM bookings
           WHERE date = ? AND salon_id = ? AND status NOT IN ('cancelled', 'no_show')`
        )
        .get(dateStr, s.id);
      return { id: s.id, short_name: s.short_name, count: row.cnt, revenue: row.rev };
    });

    res.json({
      date: dateStr,
      today,
      salons,
      bookings,
      blocks,
      timelineGroomers,
      kpi: {
        totalActive: activeBookings.length,
        pending: pendingCount,
        completed: completedCount,
        expectedRevenue,
        workingGroomers: timelineGroomers.length,
        perSalon,
      },
    });
  });

  // Google-Calendar-style range endpoint (Day = 1 day, Week = 7 days)
  router.get('/calendar', (req, res) => {
    const kyivNow = getKyivNow();
    const today = kyivNow.date;
    const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.startDate || ''))
      ? String(req.query.startDate)
      : today;
    const daysCount = Math.max(1, Math.min(14, Number(req.query.days) || 1));
    const endDate = addDays(startDate, daysCount - 1);
    const salonFilter = req.query.salonId && req.query.salonId !== 'all' ? Number(req.query.salonId) : null;

    const salons = db.prepare('SELECT * FROM salons ORDER BY id ASC').all();
    const groomers = db
      .prepare('SELECT * FROM groomers WHERE active = 1 ORDER BY sort_order ASC, id ASC')
      .all();

    const bookingParams = [startDate, endDate];
    let bookingSql = `
      SELECT b.*, s.short_name AS salon_short_name, s.address AS salon_address,
             g.name AS groomer_name, g.tier AS groomer_tier, g.avatar_color AS groomer_color
      FROM bookings b
      JOIN salons s ON s.id = b.salon_id
      JOIN groomers g ON g.id = b.groomer_id
      WHERE b.date >= ? AND b.date <= ?
    `;
    if (salonFilter) {
      bookingSql += ' AND b.salon_id = ?';
      bookingParams.push(salonFilter);
    }
    bookingSql += ' ORDER BY b.date ASC, b.start_min ASC, b.id ASC';

    const allBookings = db
      .prepare(bookingSql)
      .all(...bookingParams)
      .map((b) => ({
        ...b,
        start_time: minutesToTime(b.start_min),
        end_time: minutesToTime(b.end_min),
        addons: JSON.parse(b.addons_json || '[]'),
      }));

    const blockParams = [startDate, endDate];
    let blockSql = `
      SELECT tb.*, g.name AS groomer_name, g.avatar_color AS groomer_color, s.short_name AS salon_short_name
      FROM time_blocks tb
      JOIN groomers g ON g.id = tb.groomer_id
      JOIN salons s ON s.id = tb.salon_id
      WHERE tb.date >= ? AND tb.date <= ?
    `;
    if (salonFilter) {
      blockSql += ' AND tb.salon_id = ?';
      blockParams.push(salonFilter);
    }
    blockSql += ' ORDER BY tb.date ASC, tb.start_min ASC';

    const allBlocks = db
      .prepare(blockSql)
      .all(...blockParams)
      .map((bl) => ({
        ...bl,
        start_time: minutesToTime(bl.start_min),
        end_time: minutesToTime(bl.end_min),
      }));

    const offOverridesRows = db
      .prepare(
        `SELECT so.groomer_id, so.date, so.reason, g.name, g.avatar_color
         FROM schedule_overrides so
         JOIN groomers g ON g.id = so.groomer_id
         WHERE so.date >= ? AND so.date <= ? AND so.is_working = 0 AND g.active = 1
         ORDER BY g.sort_order ASC`
      )
      .all(startDate, endDate);

    const days = [];
    const workingGroomerSet = new Set();

    for (let i = 0; i < daysCount; i++) {
      const dateStr = addDays(startDate, i);
      const salonShifts = {};
      for (const s of salons) salonShifts[s.id] = [];

      for (const g of groomers) {
        const shift = getGroomerShiftForDate(db, g.id, dateStr);
        if (shift) {
          if (!salonShifts[shift.salon_id]) salonShifts[shift.salon_id] = [];
          salonShifts[shift.salon_id].push({
            groomer_id: g.id,
            name: g.name,
            avatar_color: g.avatar_color,
            tier: g.tier,
            start_min: shift.start_min,
            end_min: shift.end_min,
            start_time: minutesToTime(shift.start_min),
            end_time: minutesToTime(shift.end_min),
            source: shift.source,
          });
          if (!salonFilter || Number(shift.salon_id) === salonFilter) {
            workingGroomerSet.add(g.id);
          }
        }
      }

      days.push({
        date: dateStr,
        dayOfWeek: getDayOfWeek(dateStr),
        isToday: dateStr === today,
        salonShifts,
        offOverrides: offOverridesRows.filter((o) => o.date === dateStr),
        bookings: allBookings.filter((b) => b.date === dateStr && b.status !== 'cancelled'),
        allBookings: allBookings.filter((b) => b.date === dateStr),
        blocks: allBlocks.filter((bl) => bl.date === dateStr),
      });
    }

    const activeBookings = allBookings.filter((b) => !['cancelled', 'no_show'].includes(b.status));
    const pendingCount = allBookings.filter((b) => b.status === 'pending').length;
    const completedCount = allBookings.filter((b) => b.status === 'completed').length;
    const expectedRevenue = activeBookings.reduce((sum, b) => sum + (b.total_price || 0), 0);

    const perSalon = salons.map((s) => {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS cnt, COALESCE(SUM(total_price), 0) AS rev
           FROM bookings
           WHERE date >= ? AND date <= ? AND salon_id = ? AND status NOT IN ('cancelled', 'no_show')`
        )
        .get(startDate, endDate, s.id);
      return { id: s.id, short_name: s.short_name, count: row.cnt, revenue: row.rev };
    });

    res.json({
      startDate,
      endDate,
      daysCount,
      today,
      kyivMinutes: kyivNow.minutes,
      salons,
      groomers,
      days,
      bookings: allBookings,
      kpi: {
        totalActive: activeBookings.length,
        pending: pendingCount,
        completed: completedCount,
        expectedRevenue,
        workingGroomers: workingGroomerSet.size,
        perSalon,
      },
    });
  });

  // Monthly Schedule & Payroll Sheet (4 rows/day per groomer, auto-pulls past & today breeds, manual editable cells, 1-15 / 16-end / total sums)
  router.get('/monthly-sheet', (req, res) => {
    const { date: today } = getKyivNow();
    const [todayYear, todayMonth] = today.split('-').map(Number);

    const addMonths = (y, m, offset) => {
      const dt = new Date(Date.UTC(y, m - 1 + offset, 1, 12, 0, 0));
      return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
    };

    const currentMonth = `${todayYear}-${String(todayMonth).padStart(2, '0')}`;
    const maxMonth = addMonths(todayYear, todayMonth, 2);

    let monthStr = /^\d{4}-\d{2}$/.test(String(req.query.month || ''))
      ? String(req.query.month)
      : currentMonth;
    if (monthStr > maxMonth) monthStr = maxMonth;

    const [year, month] = monthStr.split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const startDate = `${monthStr}-01`;
    const endDate = `${monthStr}-${String(daysInMonth).padStart(2, '0')}`;

    const salons = db.prepare('SELECT * FROM salons ORDER BY id ASC').all();
    const salonNumById = new Map(salons.map((s, idx) => [s.id, idx + 1]));
    const groomers = db
      .prepare('SELECT * FROM groomers WHERE active = 1 ORDER BY sort_order ASC, id ASC')
      .all();

    // Auto-pull breeds ONLY from past & current-day active bookings (date <= today)
    const bookingCutoff = endDate < today ? endDate : today;
    const monthBookings =
      startDate <= today
        ? db
            .prepare(
              `SELECT id, groomer_id, date, start_min, breed_name, pet_name, status
               FROM bookings
               WHERE date >= ? AND date <= ? AND status NOT IN ('cancelled', 'no_show')
               ORDER BY date ASC, start_min ASC, id ASC`
            )
            .all(startDate, bookingCutoff)
        : [];

    const bookingsByGroomerDate = new Map();
    for (const bk of monthBookings) {
      const key = `${bk.groomer_id}|${bk.date}`;
      if (!bookingsByGroomerDate.has(key)) bookingsByGroomerDate.set(key, []);
      bookingsByGroomerDate.get(key).push(bk);
    }

    // Fetch all manually saved overrides/salaries for this month
    const savedCells = db
      .prepare(
        `SELECT groomer_id, date, slot_index, breed_text, salary
         FROM monthly_sheet_cells
         WHERE date >= ? AND date <= ?`
      )
      .all(startDate, endDate);

    const cellMap = new Map();
    for (const c of savedCells) {
      cellMap.set(`${c.groomer_id}|${c.date}|${c.slot_index}`, c);
    }

    const totals = {};
    for (const g of groomers) {
      totals[g.id] = { firstHalf: 0, secondHalf: 0, monthTotal: 0 };
    }

    const days = [];
    for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
      const dateStr = `${monthStr}-${String(dayNum).padStart(2, '0')}`;
      const isPastOrToday = dateStr <= today;
      const groomerDays = {};

      for (const g of groomers) {
        const shift = getGroomerShiftForDate(db, g.id, dateStr);
        const dayBookings = isPastOrToday
          ? bookingsByGroomerDate.get(`${g.id}|${dateStr}`) || []
          : [];

        const rows = [];
        for (let slot = 0; slot < 4; slot++) {
          const saved = cellMap.get(`${g.id}|${dateStr}|${slot}`);
          const autoBk = dayBookings[slot] || null;
          const autoBreed = autoBk
            ? autoBk.pet_name
              ? `${autoBk.breed_name} (${autoBk.pet_name})`
              : autoBk.breed_name
            : '';

          const hasManualBreed = saved && saved.breed_text !== null && saved.breed_text !== undefined;
          const breed = hasManualBreed ? saved.breed_text : autoBreed;
          const isAutoBreed = !hasManualBreed && Boolean(autoBreed);

          const salaryVal =
            saved && saved.salary !== null && saved.salary !== undefined && Number.isFinite(Number(saved.salary))
              ? Number(saved.salary)
              : null;

          if (salaryVal !== null) {
            if (dayNum <= 15) totals[g.id].firstHalf += salaryVal;
            else totals[g.id].secondHalf += salaryVal;
            totals[g.id].monthTotal += salaryVal;
          }

          rows.push({
            slotIndex: slot,
            breed,
            isAutoBreed,
            salary: salaryVal,
          });
        }

        groomerDays[g.id] = {
          isWorking: Boolean(shift),
          salonId: shift ? shift.salon_id : null,
          salonNum: shift ? salonNumById.get(shift.salon_id) || null : null,
          shiftText: shift ? `${minutesToTime(shift.start_min)}–${minutesToTime(shift.end_min)}` : '',
          rows,
        };
      }

      days.push({
        day: dayNum,
        date: dateStr,
        dayOfWeek: getDayOfWeek(dateStr),
        isToday: dateStr === today,
        isPastOrToday,
        groomers: groomerDays,
      });
    }

    res.json({
      month: monthStr,
      currentMonth,
      maxMonth,
      quickMonths: [
        currentMonth,
        addMonths(todayYear, todayMonth, 1),
        maxMonth,
      ],
      today,
      daysInMonth,
      salons,
      groomers,
      days,
      totals,
    });
  });

  router.put('/monthly-sheet/cell', (req, res) => {
    const b = req.body || {};
    const groomerId = Number(b.groomerId);
    const dateStr = String(b.date || '');
    const slotIndex = Number(b.slotIndex);

    if (!groomerId || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 3) {
      return res.status(400).json({ error: 'Невірні параметри комірки' });
    }

    const existing = db
      .prepare('SELECT breed_text, salary FROM monthly_sheet_cells WHERE groomer_id = ? AND date = ? AND slot_index = ?')
      .get(groomerId, dateStr, slotIndex);

    let nextBreed = existing ? existing.breed_text : null;
    if (b.breedText !== undefined) {
      nextBreed = b.breedText === null ? null : String(b.breedText).slice(0, 120);
    }

    let nextSalary = existing ? existing.salary : null;
    if (b.salary !== undefined) {
      if (b.salary === '' || b.salary === null) {
        nextSalary = null;
      } else {
        const parsed = Number(String(b.salary).replace(',', '.').replace(/\s+/g, ''));
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000000) {
          return res.status(400).json({ error: 'Введіть коректну числову суму зарплати' });
        }
        nextSalary = Math.round(parsed * 100) / 100;
      }
    }

    db.prepare(
      `INSERT INTO monthly_sheet_cells (groomer_id, date, slot_index, breed_text, salary, updated_at)
       VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(groomer_id, date, slot_index) DO UPDATE SET
         breed_text = excluded.breed_text,
         salary = excluded.salary,
         updated_at = CURRENT_TIMESTAMP`
    ).run(groomerId, dateStr, slotIndex, nextBreed, nextSalary);

    res.json({
      ok: true,
      cell: {
        groomerId,
        date: dateStr,
        slotIndex,
        breedText: nextBreed,
        salary: nextSalary,
      },
    });
  });

  router.get('/bookings', (req, res) => {
    const params = [];
    const where = [];
    if (req.query.salonId && req.query.salonId !== 'all') {
      where.push('b.salon_id = ?');
      params.push(Number(req.query.salonId));
    }
    if (req.query.groomerId && req.query.groomerId !== 'all') {
      where.push('b.groomer_id = ?');
      params.push(Number(req.query.groomerId));
    }
    if (req.query.status && req.query.status !== 'all') {
      where.push('b.status = ?');
      params.push(String(req.query.status));
    }
    if (req.query.date) {
      where.push('b.date = ?');
      params.push(String(req.query.date));
    }
    if (req.query.q) {
      const q = `%${String(req.query.q).trim()}%`;
      where.push('(b.client_name LIKE ? OR b.client_phone LIKE ? OR b.pet_name LIKE ? OR b.breed_name LIKE ? OR b.booking_code LIKE ?)');
      params.push(q, q, q, q, q);
    }

    const sql = `
      SELECT b.*, s.short_name AS salon_short_name, g.name AS groomer_name, g.tier AS groomer_tier, g.avatar_color AS groomer_color
      FROM bookings b
      JOIN salons s ON s.id = b.salon_id
      JOIN groomers g ON g.id = b.groomer_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY b.date DESC, b.start_min ASC
      LIMIT 150
    `;

    const rows = db
      .prepare(sql)
      .all(...params)
      .map((b) => ({
        ...b,
        start_time: minutesToTime(b.start_min),
        end_time: minutesToTime(b.end_min),
        addons: JSON.parse(b.addons_json || '[]'),
      }));

    res.json({ bookings: rows });
  });

  router.post('/bookings', (req, res) => {
    const b = req.body || {};
    const salonId = Number(b.salonId);
    const groomerId = Number(b.groomerId);
    const dateStr = String(b.date || '');
    const startMin = timeToMinutes(b.startTime);
    const durationMin = Math.max(30, Math.min(240, Number(b.durationMin) || 120));
    const endMin = startMin + durationMin;
    const petType = b.petType === 'cat' ? 'cat' : 'dog';
    const petName = String(b.petName || '').trim();
    const breedName = String(b.breedName || 'Грумінг').trim();
    const serviceTitle = String(b.serviceTitle || `Повний комплекс · ${breedName}`).trim();
    const totalPrice = Number(b.totalPrice) || 1100;
    const clientName = String(b.clientName || '').trim();
    const clientPhone = String(b.clientPhone || '').trim();
    const clientNotes = String(b.clientNotes || '').trim();
    const status = ['pending', 'confirmed', 'in_progress'].includes(b.status) ? b.status : 'confirmed';

    if (!salonId || !groomerId || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !clientName || !clientPhone) {
      return res.status(400).json({ error: "Заповніть обов'язкові поля (салон, майстер, дата, клієнт, телефон)" });
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      if (!b.force && !isGroomerFree(db, groomerId, salonId, dateStr, startMin, endMin)) {
        db.exec('ROLLBACK');
        return res.status(409).json({
          error: 'Майстер зайнятий або не працює у цій філії в обраний час',
        });
      }

      const code = `BM-${crypto.randomInt(1000, 9999)}`;
      const info = db
        .prepare(
          `INSERT INTO bookings (
            booking_code, salon_id, groomer_id, date, start_min, end_min,
            pet_type, pet_name, breed_name, pet_weight, service_title, addons_json,
            has_mats, total_price, price_display, duration_min,
            client_name, client_phone, client_notes, status, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, 'admin')`
        )
        .run(
          code,
          salonId,
          groomerId,
          dateStr,
          startMin,
          endMin,
          petType,
          petName,
          breedName,
          String(b.petWeight || ''),
          serviceTitle,
          b.hasMats ? 1 : 0,
          totalPrice,
          `${totalPrice} грн`,
          durationMin,
          clientName,
          clientPhone,
          clientNotes,
          status
        );

      const created = db.prepare('SELECT * FROM bookings WHERE id = ?').get(info.lastInsertRowid);
      db.exec('COMMIT');
      res.status(201).json({ booking: created });
    } catch (err) {
      db.exec('ROLLBACK');
      console.error(err);
      res.status(500).json({ error: 'Помилка створення запису' });
    }
  });

  router.patch('/bookings/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Запис не знайдено' });

    const b = req.body || {};
    const salonId = b.salonId ? Number(b.salonId) : existing.salon_id;
    const groomerId = b.groomerId ? Number(b.groomerId) : existing.groomer_id;
    const dateStr = b.date ? String(b.date) : existing.date;
    const startMin = b.startTime ? timeToMinutes(b.startTime) : existing.start_min;
    const durationMin = b.durationMin ? Number(b.durationMin) : existing.duration_min;
    const endMin = startMin + durationMin;
    const status = b.status || existing.status;
    const totalPrice = b.totalPrice !== undefined ? Number(b.totalPrice) : existing.total_price;
    const priceDisplay = b.totalPrice !== undefined ? `${totalPrice} грн` : existing.price_display;
    const clientNotes = b.client_notes !== undefined ? String(b.client_notes) : existing.client_notes;
    const groomerNotes = b.groomer_notes !== undefined ? String(b.groomer_notes) : existing.groomer_notes;

    const slotChanged =
      salonId !== existing.salon_id ||
      groomerId !== existing.groomer_id ||
      dateStr !== existing.date ||
      startMin !== existing.start_min ||
      durationMin !== existing.duration_min;

    db.exec('BEGIN IMMEDIATE');
    try {
      if (slotChanged && !['cancelled', 'no_show'].includes(status) && !b.force) {
        if (!isGroomerFree(db, groomerId, salonId, dateStr, startMin, endMin, id)) {
          db.exec('ROLLBACK');
          return res.status(409).json({
            error: 'Конфлікт часу: майстер зайнятий або має іншу зміну на цей час',
          });
        }
      }

      db.prepare(
        `UPDATE bookings
         SET salon_id = ?, groomer_id = ?, date = ?, start_min = ?, end_min = ?,
             duration_min = ?, status = ?, total_price = ?, price_display = ?,
             client_notes = ?, groomer_notes = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      ).run(
        salonId,
        groomerId,
        dateStr,
        startMin,
        endMin,
        durationMin,
        status,
        totalPrice,
        priceDisplay,
        clientNotes,
        groomerNotes,
        id
      );

      const updated = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
      db.exec('COMMIT');
      res.json({ booking: updated });
    } catch (err) {
      db.exec('ROLLBACK');
      console.error(err);
      res.status(500).json({ error: 'Помилка оновлення запису' });
    }
  });

  router.delete('/bookings/:id', (req, res) => {
    const id = Number(req.params.id);
    db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  // Groomers & Weekly Schedules
  router.get('/groomers', (req, res) => {
    const { date: today } = getKyivNow();
    const groomers = db
      .prepare(
        `SELECT g.*, u.username, s.short_name AS primary_salon_name
         FROM groomers g
         LEFT JOIN users u ON u.groomer_id = g.id
         LEFT JOIN salons s ON s.id = g.primary_salon_id
         ORDER BY g.sort_order ASC, g.id ASC`
      )
      .all();

    const schedules = db
      .prepare(
        `SELECT gs.*, s.short_name AS salon_name
         FROM groomer_schedules gs
         JOIN salons s ON s.id = gs.salon_id
         ORDER BY gs.day_of_week ASC`
      )
      .all();

    const overrides = db
      .prepare(
        `SELECT so.*, s.short_name AS salon_name
         FROM schedule_overrides so
         JOIN salons s ON s.id = so.salon_id
         WHERE so.date >= ?
         ORDER BY so.date ASC`
      )
      .all(today);

    const enriched = groomers.map((g) => ({
      ...g,
      schedule: schedules
        .filter((s) => s.groomer_id === g.id)
        .map((s) => ({
          ...s,
          start_time: minutesToTime(s.start_min),
          end_time: minutesToTime(s.end_min),
        })),
      overrides: overrides
        .filter((o) => o.groomer_id === g.id)
        .map((o) => ({
          ...o,
          start_time: minutesToTime(o.start_min),
          end_time: minutesToTime(o.end_min),
        })),
    }));

    res.json({ groomers: enriched });
  });

  router.post('/groomers', (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const tier = ['master', 'senior', 'top'].includes(b.tier) ? b.tier : 'master';
    const primarySalonId = Number(b.primarySalonId) || 1;
    const username = String(b.username || '').trim().toLowerCase();
    const password = String(b.password || '1234');
    if (!name || !username) {
      return res.status(400).json({ error: "Вкажіть ім'я та логін майстра" });
    }

    const slug = `${username.replace(/[^a-z0-9_-]/g, '')}-${Date.now().toString().slice(-3)}`;
    const roleTitle =
      b.roleTitle || (tier === 'top' ? 'Топ майстер' : tier === 'senior' ? 'Старший майстер' : 'Майстер грумінгу');

    db.exec('BEGIN IMMEDIATE');
    try {
      const validColor = /^#[0-9a-fA-F]{6}$/.test(String(b.avatarColor || ''))
        ? String(b.avatarColor)
        : '#039BE5';

      const gInfo = db
        .prepare(
          `INSERT INTO groomers (slug, name, tier, role_title, bio, specialties, handles_cats, primary_salon_id, avatar_color, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 99)`
        )
        .run(
          slug,
          name,
          tier,
          roleTitle,
          String(b.bio || ''),
          String(b.specialties || ''),
          b.handlesCats ? 1 : 0,
          primarySalonId,
          validColor
        );
      const gid = gInfo.lastInsertRowid;

      db.prepare(
        `INSERT INTO users (username, password_hash, role, display_name, groomer_id)
         VALUES (?, ?, 'groomer', ?, ?)`
      ).run(username, hashPassword(password), name, gid);

      const ins = db.prepare(
        `INSERT INTO groomer_schedules (groomer_id, day_of_week, salon_id, is_working, start_min, end_min)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (let d = 0; d <= 6; d++) {
        const isWorking = d === 0 ? 0 : 1;
        const startMin = d === 6 ? 660 : 600;
        const endMin = d === 6 ? 1020 : 1080;
        ins.run(gid, d, primarySalonId, isWorking, startMin, endMin);
      }

      db.exec('COMMIT');
      res.status(201).json({ id: gid });
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(400).json({ error: 'Логін уже зайнятий або невірні дані' });
    }
  });

  router.patch('/groomers/:id', (req, res) => {
    const id = Number(req.params.id);
    const g = db.prepare('SELECT * FROM groomers WHERE id = ?').get(id);
    if (!g) return res.status(404).json({ error: 'Майстра не знайдено' });
    const b = req.body || {};
    const nextColor =
      b.avatar_color !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(b.avatar_color))
        ? String(b.avatar_color)
        : g.avatar_color;

    db.prepare(
      `UPDATE groomers
       SET name = ?, tier = ?, role_title = ?, bio = ?, specialties = ?,
           handles_cats = ?, primary_salon_id = ?, avatar_color = ?, active = ?
       WHERE id = ?`
    ).run(
      b.name !== undefined ? String(b.name).trim() : g.name,
      ['master', 'senior', 'top'].includes(b.tier) ? b.tier : g.tier,
      b.role_title !== undefined ? String(b.role_title) : g.role_title,
      b.bio !== undefined ? String(b.bio) : g.bio,
      b.specialties !== undefined ? String(b.specialties) : g.specialties,
      b.handles_cats !== undefined ? (b.handles_cats ? 1 : 0) : g.handles_cats,
      b.primary_salon_id ? Number(b.primary_salon_id) : g.primary_salon_id,
      nextColor,
      b.active !== undefined ? (b.active ? 1 : 0) : g.active,
      id
    );
    res.json({ ok: true, avatar_color: nextColor });
  });

  router.put('/groomers/:id/schedule', (req, res) => {
    const groomerId = Number(req.params.id);
    const days = Array.isArray(req.body?.days) ? req.body.days : [];
    if (!days.length) return res.status(400).json({ error: 'Передайте графік по днях тижня' });

    db.exec('BEGIN IMMEDIATE');
    try {
      const stmt = db.prepare(`
        INSERT INTO groomer_schedules (groomer_id, day_of_week, salon_id, is_working, start_min, end_min)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(groomer_id, day_of_week) DO UPDATE SET
          salon_id = excluded.salon_id,
          is_working = excluded.is_working,
          start_min = excluded.start_min,
          end_min = excluded.end_min
      `);
      for (const d of days) {
        const dow = Number(d.day_of_week);
        if (dow < 0 || dow > 6) continue;
        const salonId = Number(d.salon_id) || 1;
        const isWorking = d.is_working ? 1 : 0;
        const startMin = timeToMinutes(d.start_time || '10:00');
        const endMin = timeToMinutes(d.end_time || '18:00');
        stmt.run(groomerId, dow, salonId, isWorking, startMin, Math.max(startMin + 60, endMin));
      }
      db.exec('COMMIT');
      res.json({ ok: true });
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: 'Помилка збереження графіка' });
    }
  });

  router.post('/blocks', (req, res) => {
    const b = req.body || {};
    const groomerId = Number(b.groomerId);
    const salonId = Number(b.salonId) || 1;
    const dateStr = String(b.date || '');
    const startMin = timeToMinutes(b.startTime);
    const endMin = timeToMinutes(b.endTime);
    const reason = String(b.reason || 'Перерва').trim();
    if (!groomerId || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || endMin <= startMin) {
      return res.status(400).json({ error: 'Невірні дані блокування' });
    }

    const conflict = db
      .prepare(
        `SELECT start_min, end_min, booking_code FROM bookings
         WHERE groomer_id = ? AND date = ? AND status IN ('pending', 'confirmed', 'in_progress')`
      )
      .all(groomerId, dateStr)
      .find((x) => intervalsOverlap(startMin, endMin, x.start_min, x.end_min));

    if (conflict) {
      return res.status(409).json({
        error: `Перетинається із записом ${conflict.booking_code} (${minutesToTime(conflict.start_min)})`,
      });
    }

    const info = db
      .prepare(
        `INSERT INTO time_blocks (groomer_id, salon_id, date, start_min, end_min, reason)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(groomerId, salonId, dateStr, startMin, endMin, reason);
    res.status(201).json({ id: info.lastInsertRowid });
  });

  router.delete('/blocks/:id', (req, res) => {
    db.prepare('DELETE FROM time_blocks WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  router.post('/overrides', (req, res) => {
    const b = req.body || {};
    const groomerId = Number(b.groomerId);
    const dateStr = String(b.date || '');
    const salonId = Number(b.salonId) || 1;
    const isWorking = b.isWorking ? 1 : 0;
    const startMin = timeToMinutes(b.startTime || '10:00');
    const endMin = timeToMinutes(b.endTime || '18:00');
    const reason = String(b.reason || (isWorking ? 'Спецзміна' : 'Вихідний')).trim();
    if (!groomerId || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: 'Вкажіть майстра і дату' });
    }

    db.prepare(
      `INSERT INTO schedule_overrides (groomer_id, date, salon_id, is_working, start_min, end_min, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(groomer_id, date) DO UPDATE SET
         salon_id = excluded.salon_id,
         is_working = excluded.is_working,
         start_min = excluded.start_min,
         end_min = excluded.end_min,
         reason = excluded.reason`
    ).run(groomerId, dateStr, salonId, isWorking, startMin, endMin, reason);
    res.json({ ok: true });
  });

  router.delete('/overrides/:id', (req, res) => {
    db.prepare('DELETE FROM schedule_overrides WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  // Services / Price List Management
  router.get('/services', (req, res) => {
    const services = db.prepare('SELECT * FROM services ORDER BY sort_order ASC, id ASC').all();
    res.json({ services });
  });

  router.post('/services', (req, res) => {
    const s = req.body || {};
    const category = ['dog_complex', 'dog_deshed', 'dog_wire', 'cat', 'extra'].includes(s.category)
      ? s.category
      : 'dog_complex';
    const petType = category === 'cat' ? 'cat' : s.pet_type || 'dog';
    const breedName = String(s.breed_name || '').trim();
    if (!breedName) return res.status(400).json({ error: 'Вкажіть назву породи або послуги' });

    const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

    const info = db
      .prepare(
        `INSERT INTO services (
          category, subcategory, pet_type, breed_name, weight_label, description,
          price_hygiene, price_master, price_senior, price_top, price_trimming,
          price_min, price_max, is_from_price, is_addon, duration_min, sort_order, active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 999, 1)`
      )
      .run(
        category,
        String(s.subcategory || ''),
        petType,
        breedName,
        String(s.weight_label || ''),
        String(s.description || ''),
        numOrNull(s.price_hygiene),
        numOrNull(s.price_master),
        numOrNull(s.price_senior),
        numOrNull(s.price_top),
        numOrNull(s.price_trimming),
        numOrNull(s.price_master),
        numOrNull(s.price_max),
        s.is_from_price ? 1 : 0,
        s.is_addon ? 1 : 0,
        Math.max(15, Number(s.duration_min) || 120)
      );
    res.status(201).json({ id: info.lastInsertRowid });
  });

  router.patch('/services/:id', (req, res) => {
    const id = Number(req.params.id);
    const ex = db.prepare('SELECT * FROM services WHERE id = ?').get(id);
    if (!ex) return res.status(404).json({ error: 'Послугу не знайдено' });
    const s = req.body || {};
    const pickNum = (k) => (s[k] === undefined ? ex[k] : s[k] === '' || s[k] === null ? null : Number(s[k]));

    db.prepare(
      `UPDATE services
       SET breed_name = ?, weight_label = ?, price_hygiene = ?, price_master = ?,
           price_senior = ?, price_top = ?, price_trimming = ?, price_max = ?,
           duration_min = ?, active = ?
       WHERE id = ?`
    ).run(
      s.breed_name !== undefined ? String(s.breed_name).trim() : ex.breed_name,
      s.weight_label !== undefined ? String(s.weight_label).trim() : ex.weight_label,
      pickNum('price_hygiene'),
      pickNum('price_master'),
      pickNum('price_senior'),
      pickNum('price_top'),
      pickNum('price_trimming'),
      pickNum('price_max'),
      s.duration_min !== undefined ? Math.max(15, Number(s.duration_min)) : ex.duration_min,
      s.active !== undefined ? (s.active ? 1 : 0) : ex.active,
      id
    );
    res.json({ ok: true });
  });

  // Salon settings
  router.patch('/salons/:id', (req, res) => {
    const id = Number(req.params.id);
    const ex = db.prepare('SELECT * FROM salons WHERE id = ?').get(id);
    if (!ex) return res.status(404).json({ error: 'Салон не знайдено' });
    const b = req.body || {};
    db.prepare(
      `UPDATE salons
       SET name = ?, short_name = ?, address = ?, phone = ?, hours_text = ?, badge = ?, description = ?
       WHERE id = ?`
    ).run(
      b.name ?? ex.name,
      b.short_name ?? ex.short_name,
      b.address ?? ex.address,
      b.phone ?? ex.phone,
      b.hours_text ?? ex.hours_text,
      b.badge ?? ex.badge,
      b.description ?? ex.description,
      id
    );
    res.json({ ok: true });
  });

  // Analytics
  router.get('/analytics', (req, res) => {
    const bySalon = db
      .prepare(
        `SELECT s.id, s.short_name,
                COUNT(b.id) AS total_bookings,
                COALESCE(SUM(CASE WHEN b.status NOT IN ('cancelled','no_show') THEN b.total_price ELSE 0 END), 0) AS revenue
         FROM salons s
         LEFT JOIN bookings b ON b.salon_id = s.id
         GROUP BY s.id
         ORDER BY s.id ASC`
      )
      .all();

    const byGroomer = db
      .prepare(
        `SELECT g.id, g.name, g.tier, g.avatar_color,
                COUNT(CASE WHEN b.status NOT IN ('cancelled','no_show') THEN b.id END) AS active_bookings,
                COALESCE(SUM(CASE WHEN b.status NOT IN ('cancelled','no_show') THEN b.total_price ELSE 0 END), 0) AS revenue
         FROM groomers g
         LEFT JOIN bookings b ON b.groomer_id = g.id
         GROUP BY g.id
         ORDER BY revenue DESC`
      )
      .all();

    const byStatus = db
      .prepare(`SELECT status, COUNT(*) AS count FROM bookings GROUP BY status`)
      .all();

    res.json({ bySalon, byGroomer, byStatus });
  });

  return router;
}

module.exports = { createAdminRouter };
