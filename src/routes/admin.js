const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { requireRole, hashPassword, verifyPassword } = require('../auth');
const {
  VALID_BOOKING_STATUSES,
  getKyivNow,
  addDays,
  getDayOfWeek,
  minutesToTime,
  timeToMinutes,
  normalizeInstagram,
  isBookingEnded,
  autoCompleteExpiredBookings,
  getGroomerShiftForDate,
  getGroomerBusyIntervals,
  isGroomerFree,
  intervalsOverlap,
} = require('../slots');
const { buildMonthlySheet, upsertMonthlySheetCell } = require('../monthly-sheet');
const {
  getPublicTelegramConfig,
  saveAndVerifyTelegramSettings,
  detectTelegramChats,
  sendTestNotification,
  notifyNewBooking,
} = require('../telegram');

function getGroomerUploadsDir() {
  const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
  const dir = path.join(dataDir, 'uploads', 'groomers');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function removeUploadedPhotoFile(photoUrl) {
  if (!photoUrl || !String(photoUrl).startsWith('/uploads/groomers/')) return;
  const filename = path.basename(String(photoUrl));
  if (!filename || filename.includes('..')) return;
  const fullPath = path.join(getGroomerUploadsDir(), filename);
  try {
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  } catch {}
}

function saveGroomerPhotoDataUrl(groomerId, dataUrl, previousUrl = '') {
  const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!match) {
    throw new Error('Невірний формат фото (підтримуються JPG, PNG, WebP)');
  }
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buf = Buffer.from(match[2], 'base64');
  if (!buf.length || buf.length > 2.5 * 1024 * 1024) {
    throw new Error('Фото завелике (максимум 2.5 МБ)');
  }
  const dir = getGroomerUploadsDir();
  const filename = `groomer-${groomerId}-${Date.now()}.${ext}`;
  fs.writeFileSync(path.join(dir, filename), buf);
  if (previousUrl) removeUploadedPhotoFile(previousUrl);
  return `/uploads/groomers/${filename}`;
}

function createAdminRouter(db) {
  const router = express.Router();
  router.use(requireRole('admin'));

  router.get('/overview', (req, res) => {
    autoCompleteExpiredBookings(db);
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
    autoCompleteExpiredBookings(db);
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

    const allNotes = db
      .prepare(
        `SELECT * FROM calendar_notes
         WHERE date >= ? AND date <= ?
         ORDER BY date ASC, start_min ASC, id ASC`
      )
      .all(startDate, endDate)
      .map((n) => ({
        ...n,
        start_time: minutesToTime(n.start_min),
        end_time: minutesToTime(n.end_min),
      }));

    const customSlotParams = [startDate, endDate];
    let customSlotSql = `
      SELECT cs.*, g.name AS groomer_name, g.avatar_color AS groomer_color, s.short_name AS salon_short_name
      FROM custom_slots cs
      JOIN groomers g ON g.id = cs.groomer_id
      JOIN salons s ON s.id = cs.salon_id
      WHERE cs.date >= ? AND cs.date <= ? AND g.active = 1
    `;
    if (salonFilter) {
      customSlotSql += ' AND cs.salon_id = ?';
      customSlotParams.push(salonFilter);
    }
    customSlotSql += ' ORDER BY cs.date ASC, cs.start_min ASC, cs.id ASC';

    const allCustomSlots = db
      .prepare(customSlotSql)
      .all(...customSlotParams)
      .map((cs) => {
        const overlappingBooking = allBookings.find(
          (bk) =>
            bk.date === cs.date &&
            Number(bk.groomer_id) === Number(cs.groomer_id) &&
            ['pending', 'confirmed'].includes(bk.status) &&
            intervalsOverlap(cs.start_min, cs.end_min, bk.start_min, bk.end_min)
        );
        return {
          ...cs,
          start_time: minutesToTime(cs.start_min),
          end_time: minutesToTime(cs.end_min),
          isBooked: Boolean(overlappingBooking),
          bookedByCode: overlappingBooking?.booking_code || null,
        };
      });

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
        notes: allNotes.filter((n) => n.date === dateStr),
        customSlots: allCustomSlots.filter((cs) => cs.date === dateStr),
      });
    }

    const activeBookings = allBookings.filter((b) => !['cancelled', 'no_show'].includes(b.status));
    const pendingCount = allBookings.filter((b) => b.status === 'pending').length;
    const completedCount = allBookings.filter((b) => b.status === 'completed').length;
    const expectedRevenue = activeBookings.reduce((sum, b) => sum + (b.total_price || 0), 0);

    const statusCounts = {
      all: allBookings.filter((b) => b.status !== 'cancelled').length,
      pending: pendingCount,
      confirmed: allBookings.filter((b) => b.status === 'confirmed').length,
      completed: completedCount,
      no_show: allBookings.filter((b) => b.status === 'no_show').length,
      cancelled: allBookings.filter((b) => b.status === 'cancelled').length,
    };

    const upParams = [];
    let upSql = `
      SELECT b.id, b.booking_code, b.date, b.start_min, b.end_min, b.breed_name, b.pet_name,
             b.client_name, b.salon_id, b.groomer_id, g.name AS groomer_name, g.avatar_color AS groomer_color,
             s.short_name AS salon_short_name
      FROM bookings b
      JOIN groomers g ON g.id = b.groomer_id
      JOIN salons s ON s.id = b.salon_id
      WHERE b.status = 'pending'
    `;
    if (salonFilter) {
      upSql += ' AND b.salon_id = ?';
      upParams.push(salonFilter);
    }
    upSql += ' ORDER BY b.date ASC, b.start_min ASC LIMIT 30';
    const upcomingPending = db
      .prepare(upSql)
      .all(...upParams)
      .map((p) => ({
        ...p,
        start_time: minutesToTime(p.start_min),
        end_time: minutesToTime(p.end_min),
      }));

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
      notes: allNotes,
      customSlots: allCustomSlots,
      statusCounts,
      upcomingPending,
      kpi: {
        totalActive: activeBookings.length,
        pending: pendingCount,
        totalPendingAllDates: upcomingPending.length,
        completed: completedCount,
        expectedRevenue,
        workingGroomers: workingGroomerSet.size,
        perSalon,
      },
    });
  });

  // Monthly Schedule & Payroll Sheet (4 rows/day per groomer, auto-pulls past & today breeds, manual editable cells, 1-15 / 16-end / total sums)
  router.get('/monthly-sheet', (req, res) => {
    const sheet = buildMonthlySheet(db, { monthQuery: req.query.month });
    res.json(sheet);
  });

  router.put('/monthly-sheet/cell', (req, res) => {
    const b = req.body || {};
    const result = upsertMonthlySheetCell(db, {
      groomerId: b.groomerId,
      date: b.date,
      slotIndex: b.slotIndex,
      breedText: b.breedText,
      salary: b.salary,
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ ok: true, cell: result.cell });
  });

  router.get('/bookings', (req, res) => {
    autoCompleteExpiredBookings(db);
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
      where.push('(b.client_name LIKE ? OR b.client_phone LIKE ? OR b.client_instagram LIKE ? OR b.pet_name LIKE ? OR b.breed_name LIKE ? OR b.booking_code LIKE ?)');
      params.push(q, q, q, q, q, q);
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
    const fallbackSalon = db
      .prepare('SELECT id FROM salons WHERE active = 1 ORDER BY id ASC LIMIT 1')
      .get();
    const fallbackGroomer = db
      .prepare('SELECT id FROM groomers WHERE active = 1 ORDER BY sort_order ASC, id ASC LIMIT 1')
      .get();

    const salonId = Number(b.salonId) || Number(fallbackSalon?.id || 1);
    const groomerId = Number(b.groomerId) || Number(fallbackGroomer?.id || 1);
    const rawDate = String(b.date || '').trim();
    const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : getKyivNow().date;
    const parsedStart =
      typeof b.startMin === 'number' && Number.isFinite(b.startMin)
        ? b.startMin
        : timeToMinutes(b.startTime);
    const startMin = Number.isFinite(parsedStart) && parsedStart >= 0 && parsedStart < 1440 ? parsedStart : 600;
    const durationMin = Math.max(30, Math.min(240, Number(b.durationMin) || 120));
    const endMin = startMin + durationMin;
    const petType = b.petType === 'cat' ? 'cat' : 'dog';
    const petName = String(b.petName || '').trim();
    const breedName = String(b.breedName ?? '').trim();
    const serviceTitle =
      b.serviceTitle !== undefined ? String(b.serviceTitle || '').trim() : breedName;
    const rawPrice = b.totalPrice;
    const hasPrice = rawPrice !== undefined && rawPrice !== null && String(rawPrice).trim() !== '';
    const totalPrice = hasPrice ? Math.max(0, Number(rawPrice) || 0) : 0;
    const priceDisplay = totalPrice > 0 ? `${totalPrice} грн` : '';
    const clientName = String(b.clientName || '').trim();
    const clientPhone = String(b.clientPhone || '').trim();
    const clientInstagram = normalizeInstagram(b.clientInstagram ?? b.client_instagram);
    const clientNotes = String(b.clientNotes || '').trim();
    const status = VALID_BOOKING_STATUSES.includes(b.status) ? b.status : 'confirmed';
    const autoDisabled =
      ['no_show', 'cancelled'].includes(status) ||
      (status !== 'completed' && isBookingEnded(dateStr, endMin))
        ? 1
        : 0;

    db.exec('BEGIN IMMEDIATE');
    try {
      const existingOverlaps = db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM bookings
           WHERE groomer_id = ? AND date = ?
             AND status NOT IN ('cancelled', 'no_show')
             AND start_min < ? AND end_min > ?`
        )
        .get(groomerId, dateStr, endMin, startMin);
      const overlapCount = Number(existingOverlaps?.cnt || 0);

      if (b.strictOverlap && !b.force && !['cancelled', 'no_show'].includes(status) && !isGroomerFree(db, groomerId, salonId, dateStr, startMin, endMin)) {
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
            client_name, client_phone, client_instagram, client_notes, status, auto_complete_disabled, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin')`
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
          priceDisplay,
          durationMin,
          clientName,
          clientPhone,
          clientInstagram,
          clientNotes,
          status,
          autoDisabled
        );

      const created = db
        .prepare(
          `SELECT b.*, s.short_name AS salon_short_name, s.name AS salon_name, g.name AS groomer_name
           FROM bookings b
           JOIN salons s ON s.id = b.salon_id
           JOIN groomers g ON g.id = b.groomer_id
           WHERE b.id = ?`
        )
        .get(info.lastInsertRowid);
      db.exec('COMMIT');
      notifyNewBooking(db, {
        ...created,
        start_time: minutesToTime(created.start_min),
        end_time: minutesToTime(created.end_min),
        addons: [],
      }).catch(() => {});
      res.status(201).json({ booking: created, overlapCount });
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
    if (b.status !== undefined && !VALID_BOOKING_STATUSES.includes(b.status)) {
      return res.status(400).json({ error: 'Недопустимий статус запису' });
    }
    const salonId = Number(b.salonId) || existing.salon_id;
    const groomerId = Number(b.groomerId) || existing.groomer_id;
    const rawDate = b.date ? String(b.date).trim() : '';
    const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : existing.date;
    const parsedStart = b.startTime ? timeToMinutes(b.startTime) : null;
    const startMin =
      parsedStart !== null && Number.isFinite(parsedStart) ? parsedStart : existing.start_min;
    const durationMin = Number(b.durationMin)
      ? Math.max(30, Math.min(240, Number(b.durationMin)))
      : existing.duration_min;
    const endMin = startMin + durationMin;
    const status = b.status || existing.status;

    let totalPrice = existing.total_price;
    let priceDisplay = existing.price_display;
    if (b.totalPrice !== undefined) {
      const hasPrice = b.totalPrice !== null && String(b.totalPrice).trim() !== '';
      totalPrice = hasPrice ? Math.max(0, Number(b.totalPrice) || 0) : 0;
      priceDisplay = totalPrice > 0 ? `${totalPrice} грн` : '';
    }

    const petType = b.petType === 'cat' || b.petType === 'dog' ? b.petType : existing.pet_type;
    const petName =
      b.petName !== undefined || b.pet_name !== undefined
        ? String(b.petName ?? b.pet_name ?? '').trim()
        : existing.pet_name || '';
    const breedName =
      b.breedName !== undefined || b.breed_name !== undefined
        ? String(b.breedName ?? b.breed_name ?? '').trim()
        : existing.breed_name || '';
    const serviceTitle =
      b.serviceTitle !== undefined || b.service_title !== undefined
        ? String(b.serviceTitle ?? b.service_title ?? '').trim()
        : existing.service_title || '';
    const clientName =
      b.clientName !== undefined || b.client_name !== undefined
        ? String(b.clientName ?? b.client_name ?? '').trim()
        : existing.client_name || '';
    const clientPhone =
      b.clientPhone !== undefined || b.client_phone !== undefined
        ? String(b.clientPhone ?? b.client_phone ?? '').trim()
        : existing.client_phone || '';
    const clientInstagram =
      b.client_instagram !== undefined || b.clientInstagram !== undefined
        ? normalizeInstagram(b.client_instagram ?? b.clientInstagram)
        : existing.client_instagram || '';
    const clientNotes = b.client_notes !== undefined ? String(b.client_notes) : existing.client_notes;
    const groomerNotes = b.groomer_notes !== undefined ? String(b.groomer_notes) : existing.groomer_notes;

    const slotChanged =
      salonId !== existing.salon_id ||
      groomerId !== existing.groomer_id ||
      dateStr !== existing.date ||
      startMin !== existing.start_min ||
      durationMin !== existing.duration_min;

    let autoDisabled = existing.auto_complete_disabled ? 1 : 0;
    if (b.status !== undefined && status !== existing.status) {
      if (['no_show', 'cancelled'].includes(status)) {
        autoDisabled = 1;
      } else if (['pending', 'confirmed'].includes(status)) {
        // Confirming an upcoming booking still allows auto-complete when its time passes;
        // manually reverting an already-ended booking disables auto-complete so admin's choice sticks.
        autoDisabled = isBookingEnded(dateStr, endMin) ? 1 : 0;
      }
    } else if (slotChanged && ['pending', 'confirmed'].includes(status) && !isBookingEnded(dateStr, endMin)) {
      autoDisabled = 0;
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const existingOverlaps = db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM bookings
           WHERE groomer_id = ? AND date = ? AND id != ?
             AND status NOT IN ('cancelled', 'no_show')
             AND start_min < ? AND end_min > ?`
        )
        .get(groomerId, dateStr, id, endMin, startMin);
      const overlapCount = Number(existingOverlaps?.cnt || 0);

      if (b.strictOverlap && slotChanged && !['cancelled', 'no_show'].includes(status) && !b.force) {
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
             duration_min = ?, status = ?, auto_complete_disabled = ?, total_price = ?, price_display = ?,
             pet_type = ?, pet_name = ?, breed_name = ?, service_title = ?,
             client_name = ?, client_phone = ?, client_instagram = ?, client_notes = ?, groomer_notes = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      ).run(
        salonId,
        groomerId,
        dateStr,
        startMin,
        endMin,
        durationMin,
        status,
        autoDisabled,
        totalPrice,
        priceDisplay,
        petType,
        petName,
        breedName,
        serviceTitle,
        clientName,
        clientPhone,
        clientInstagram,
        clientNotes,
        groomerNotes,
        id
      );

      const updated = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
      db.exec('COMMIT');
      res.json({ booking: updated, overlapCount });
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

  // Background Calendar Notes (never occupy/block client booking slots)
  router.post('/notes', (req, res) => {
    const b = req.body || {};
    const dateStr = String(b.date || '').trim();
    const startMin = timeToMinutes(b.startTime ?? b.start_time ?? '10:00');
    const endMin = timeToMinutes(b.endTime ?? b.end_time ?? '11:00');
    const noteText = String(b.text ?? b.note_text ?? '').trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: 'Вкажіть коректну дату нотатки' });
    }
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) {
      return res.status(400).json({ error: 'Час закінчення має бути пізніше часу початку' });
    }
    if (!noteText) {
      return res.status(400).json({ error: 'Введіть текст нотатки' });
    }
    if (noteText.length > 1000) {
      return res.status(400).json({ error: 'Текст нотатки занадто довгий (максимум 1000 символів)' });
    }

    const info = db
      .prepare(
        `INSERT INTO calendar_notes (date, start_min, end_min, note_text)
         VALUES (?, ?, ?, ?)`
      )
      .run(dateStr, startMin, endMin, noteText);
    const created = db.prepare('SELECT * FROM calendar_notes WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({
      note: {
        ...created,
        start_time: minutesToTime(created.start_min),
        end_time: minutesToTime(created.end_min),
      },
    });
  });

  router.patch('/notes/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM calendar_notes WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Нотатку не знайдено' });

    const b = req.body || {};
    const dateStr = b.date !== undefined ? String(b.date).trim() : existing.date;
    const startMin =
      b.startTime !== undefined || b.start_time !== undefined
        ? timeToMinutes(b.startTime ?? b.start_time)
        : existing.start_min;
    const endMin =
      b.endTime !== undefined || b.end_time !== undefined
        ? timeToMinutes(b.endTime ?? b.end_time)
        : existing.end_min;
    const noteText =
      b.text !== undefined || b.note_text !== undefined
        ? String(b.text ?? b.note_text ?? '').trim()
        : existing.note_text;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: 'Вкажіть коректну дату нотатки' });
    }
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) {
      return res.status(400).json({ error: 'Час закінчення має бути пізніше часу початку' });
    }
    if (!noteText) {
      return res.status(400).json({ error: 'Введіть текст нотатки' });
    }
    if (noteText.length > 1000) {
      return res.status(400).json({ error: 'Текст нотатки занадто довгий (максимум 1000 символів)' });
    }

    db.prepare(
      `UPDATE calendar_notes
       SET date = ?, start_min = ?, end_min = ?, note_text = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    ).run(dateStr, startMin, endMin, noteText, id);

    const updated = db.prepare('SELECT * FROM calendar_notes WHERE id = ?').get(id);
    res.json({
      note: {
        ...updated,
        start_time: minutesToTime(updated.start_min),
        end_time: minutesToTime(updated.end_min),
      },
    });
  });

  router.delete('/notes/:id', (req, res) => {
    const id = Number(req.params.id);
    db.prepare('DELETE FROM calendar_notes WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  // Manual Open Booking Slots ("Віконця")
  function loadCustomSlotById(id) {
    const row = db
      .prepare(
        `SELECT cs.*, g.name AS groomer_name, g.avatar_color AS groomer_color, s.short_name AS salon_short_name
         FROM custom_slots cs
         JOIN groomers g ON g.id = cs.groomer_id
         JOIN salons s ON s.id = cs.salon_id
         WHERE cs.id = ?`
      )
      .get(id);
    if (!row) return null;
    return {
      ...row,
      start_time: minutesToTime(row.start_min),
      end_time: minutesToTime(row.end_min),
    };
  }

  router.get('/custom-slots', (req, res) => {
    const { date: today } = getKyivNow();
    const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.startDate || req.query.date || ''))
      ? String(req.query.startDate || req.query.date)
      : today;
    const endDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.endDate || ''))
      ? String(req.query.endDate)
      : startDate;
    const salonFilter = req.query.salonId && req.query.salonId !== 'all' ? Number(req.query.salonId) : null;

    const params = [startDate, endDate];
    let sql = `
      SELECT cs.*, g.name AS groomer_name, g.avatar_color AS groomer_color, s.short_name AS salon_short_name
      FROM custom_slots cs
      JOIN groomers g ON g.id = cs.groomer_id
      JOIN salons s ON s.id = cs.salon_id
      WHERE cs.date >= ? AND cs.date <= ? AND g.active = 1
    `;
    if (salonFilter) {
      sql += ' AND cs.salon_id = ?';
      params.push(salonFilter);
    }
    sql += ' ORDER BY cs.date ASC, cs.start_min ASC, cs.id ASC';

    const slots = db
      .prepare(sql)
      .all(...params)
      .map((cs) => ({
        ...cs,
        start_time: minutesToTime(cs.start_min),
        end_time: minutesToTime(cs.end_min),
      }));
    res.json({ slots });
  });

  router.post('/custom-slots', (req, res) => {
    const b = req.body || {};
    const salonId = Number(b.salonId ?? b.salon_id);
    const groomerId = Number(b.groomerId ?? b.groomer_id);
    const dateStr = String(b.date || '').trim();
    const startMin =
      typeof b.startMin === 'number'
        ? b.startMin
        : typeof b.start_min === 'number'
        ? b.start_min
        : timeToMinutes(b.startTime ?? b.start_time);
    const durationMin = Math.round(Number(b.durationMin ?? b.duration_min ?? 120));
    const note = String(b.note || '').trim().slice(0, 200);

    if (!salonId || !db.prepare('SELECT 1 FROM salons WHERE id = ?').get(salonId)) {
      return res.status(400).json({ error: 'Оберіть коректний салон' });
    }
    if (!groomerId || !db.prepare('SELECT 1 FROM groomers WHERE id = ? AND active = 1').get(groomerId)) {
      return res.status(400).json({ error: 'Оберіть активного майстра' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: 'Вкажіть коректну дату віконця' });
    }
    if (!Number.isFinite(startMin) || startMin < 420 || startMin > 1290) {
      return res.status(400).json({ error: 'Оберіть час початку між 07:00 та 21:30' });
    }
    if (!Number.isFinite(durationMin) || durationMin < 30 || durationMin > 240) {
      return res.status(400).json({ error: 'Тривалість віконця має бути від 30 до 240 хвилин' });
    }
    const endMin = startMin + durationMin;
    if (endMin > 1380) {
      return res.status(400).json({ error: 'Віконце не може закінчуватися пізніше 23:00' });
    }

    const dup = db
      .prepare(
        `SELECT id FROM custom_slots
         WHERE salon_id = ? AND groomer_id = ? AND date = ? AND start_min = ?`
      )
      .get(salonId, groomerId, dateStr, startMin);
    if (dup) {
      return res.status(409).json({ error: 'Віконце на цей час для цього майстра вже додано' });
    }

    if (!b.force) {
      const busy = getGroomerBusyIntervals(db, groomerId, dateStr);
      const conflict = busy.some((item) => intervalsOverlap(startMin, endMin, item.start_min, item.end_min));
      if (conflict) {
        return res.status(409).json({
          error: 'У цього майстра вже є активний запис або перерва у цей час',
        });
      }
    }

    const info = db
      .prepare(
        `INSERT INTO custom_slots (salon_id, groomer_id, date, start_min, duration_min, end_min, note)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(salonId, groomerId, dateStr, startMin, durationMin, endMin, note);

    const created = loadCustomSlotById(Number(info.lastInsertRowid));
    res.status(201).json({ slot: created });
  });

  router.patch('/custom-slots/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM custom_slots WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Віконце не знайдено' });

    const b = req.body || {};
    const salonId =
      b.salonId !== undefined || b.salon_id !== undefined
        ? Number(b.salonId ?? b.salon_id)
        : existing.salon_id;
    const groomerId =
      b.groomerId !== undefined || b.groomer_id !== undefined
        ? Number(b.groomerId ?? b.groomer_id)
        : existing.groomer_id;
    const dateStr = b.date !== undefined ? String(b.date).trim() : existing.date;
    const startMin =
      b.startMin !== undefined || b.start_min !== undefined
        ? Number(b.startMin ?? b.start_min)
        : b.startTime !== undefined || b.start_time !== undefined
        ? timeToMinutes(b.startTime ?? b.start_time)
        : existing.start_min;
    const durationMin =
      b.durationMin !== undefined || b.duration_min !== undefined
        ? Math.round(Number(b.durationMin ?? b.duration_min))
        : existing.duration_min;
    const note = b.note !== undefined ? String(b.note || '').trim().slice(0, 200) : existing.note || '';

    if (!salonId || !db.prepare('SELECT 1 FROM salons WHERE id = ?').get(salonId)) {
      return res.status(400).json({ error: 'Оберіть коректний салон' });
    }
    if (!groomerId || !db.prepare('SELECT 1 FROM groomers WHERE id = ? AND active = 1').get(groomerId)) {
      return res.status(400).json({ error: 'Оберіть активного майстра' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: 'Вкажіть коректну дату віконця' });
    }
    if (!Number.isFinite(startMin) || startMin < 420 || startMin > 1290) {
      return res.status(400).json({ error: 'Оберіть час початку між 07:00 та 21:30' });
    }
    if (!Number.isFinite(durationMin) || durationMin < 30 || durationMin > 240) {
      return res.status(400).json({ error: 'Тривалість віконця має бути від 30 до 240 хвилин' });
    }
    const endMin = startMin + durationMin;
    if (endMin > 1380) {
      return res.status(400).json({ error: 'Віконце не може закінчуватися пізніше 23:00' });
    }

    const dup = db
      .prepare(
        `SELECT id FROM custom_slots
         WHERE salon_id = ? AND groomer_id = ? AND date = ? AND start_min = ? AND id != ?`
      )
      .get(salonId, groomerId, dateStr, startMin, id);
    if (dup) {
      return res.status(409).json({ error: 'Віконце на цей час для цього майстра вже існує' });
    }

    if (!b.force) {
      const busy = getGroomerBusyIntervals(db, groomerId, dateStr);
      const conflict = busy.some((item) => intervalsOverlap(startMin, endMin, item.start_min, item.end_min));
      if (conflict) {
        return res.status(409).json({
          error: 'У цього майстра вже є активний запис або перерва у цей час',
        });
      }
    }

    db.prepare(
      `UPDATE custom_slots
       SET salon_id = ?, groomer_id = ?, date = ?, start_min = ?, duration_min = ?, end_min = ?, note = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    ).run(salonId, groomerId, dateStr, startMin, durationMin, endMin, note, id);

    const updated = loadCustomSlotById(id);
    res.json({ slot: updated });
  });

  router.delete('/custom-slots/:id', (req, res) => {
    const id = Number(req.params.id);
    db.prepare('DELETE FROM custom_slots WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  // Groomers Directory & Accounts
  router.get('/groomers', (req, res) => {
    const { date: today } = getKyivNow();
    const groomers = db
      .prepare(
        `SELECT g.*, u.username
         FROM groomers g
         LEFT JOIN users u ON u.groomer_id = g.id AND u.active = 1
         WHERE g.active = 1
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
    const username = String(b.username || '').trim().toLowerCase();
    const password = String(b.password || '1234');
    if (!name || !username) {
      return res.status(400).json({ error: "Вкажіть ім'я та логін майстра" });
    }
    if (!/^[a-z0-9._-]{2,40}$/.test(username)) {
      return res.status(400).json({ error: 'Логін має містити 2–40 латинських символів, цифр, крапку, _ або -' });
    }

    const slugBase = username.replace(/[^a-z0-9_-]/g, '') || 'groomer';
    const slug = `${slugBase}-${Date.now().toString().slice(-4)}`;
    const roleTitle =
      String(b.roleTitle ?? b.role_title ?? '').trim() ||
      (tier === 'top' ? 'Топ майстер' : tier === 'senior' ? 'Старший майстер' : 'Майстер грумінгу');
    const instagram = normalizeInstagram(b.instagram);
    const handlesCats = (b.handlesCats ?? b.handles_cats) ? 1 : 0;
    const handlesLargeDogs =
      (b.handlesLargeDogs ?? b.handles_large_dogs) === undefined
        ? 1
        : (b.handlesLargeDogs ?? b.handles_large_dogs)
        ? 1
        : 0;
    const handlesTrimming = (b.handlesTrimming ?? b.handles_trimming) ? 1 : 0;
    const handlesComplexBreeds =
      (b.handlesComplexBreeds ?? b.handles_complex_breeds) === undefined
        ? 1
        : (b.handlesComplexBreeds ?? b.handles_complex_breeds)
        ? 1
        : 0;
    const rawCatTier = String(b.cat_tier ?? b.catTier ?? '').trim();
    const catTier = handlesCats && rawCatTier === 'top' ? 'top' : '';
    const photoDataUrl = b.photoDataUrl ?? b.photo_data_url ?? '';
    let savedPhotoUrl = '';

    db.exec('BEGIN IMMEDIATE');
    try {
      const existingUser = db
        .prepare('SELECT id FROM users WHERE lower(username) = ?')
        .get(username);
      if (existingUser) {
        db.exec('ROLLBACK');
        return res.status(400).json({ error: 'Цей логін уже зайнятий' });
      }

      const validColor = /^#[0-9a-fA-F]{6}$/.test(String(b.avatarColor ?? b.avatar_color ?? ''))
        ? String(b.avatarColor ?? b.avatar_color)
        : '#039BE5';

      const gInfo = db
        .prepare(
          `INSERT INTO groomers (
             slug, name, tier, cat_tier, role_title, bio, specialties,
             handles_cats, handles_large_dogs, handles_trimming, handles_complex_breeds, primary_salon_id,
             avatar_color, photo_url, instagram, sort_order
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, '', ?, 99)`
        )
        .run(
          slug,
          name,
          tier,
          catTier,
          roleTitle,
          String(b.bio || '').trim(),
          String(b.specialties || '').trim(),
          handlesCats,
          handlesLargeDogs,
          handlesTrimming,
          handlesComplexBreeds,
          validColor,
          instagram
        );
      const gid = Number(gInfo.lastInsertRowid);

      if (photoDataUrl) {
        savedPhotoUrl = saveGroomerPhotoDataUrl(gid, photoDataUrl);
        db.prepare('UPDATE groomers SET photo_url = ? WHERE id = ?').run(savedPhotoUrl, gid);
      }

      db.prepare(
        `INSERT INTO users (username, password_hash, role, display_name, groomer_id)
         VALUES (?, ?, 'groomer', ?, ?)`
      ).run(username, hashPassword(password), name, gid);

      // Start with all days off — admin assigns shifts to either salon via the schedule
      const fallbackSalonId =
        db.prepare('SELECT id FROM salons WHERE active = 1 ORDER BY id ASC LIMIT 1').get()?.id || 1;
      const ins = db.prepare(
        `INSERT INTO groomer_schedules (groomer_id, day_of_week, salon_id, is_working, start_min, end_min)
         VALUES (?, ?, ?, 0, 600, 1080)`
      );
      for (let d = 0; d <= 6; d++) {
        ins.run(gid, d, fallbackSalonId);
      }

      db.exec('COMMIT');
      res.status(201).json({ id: gid, photo_url: savedPhotoUrl });
    } catch (err) {
      db.exec('ROLLBACK');
      if (savedPhotoUrl) removeUploadedPhotoFile(savedPhotoUrl);
      res.status(400).json({ error: err.message || 'Логін уже зайнятий або невірні дані' });
    }
  });

  router.patch('/groomers/:id', (req, res) => {
    const id = Number(req.params.id);
    const g = db.prepare('SELECT * FROM groomers WHERE id = ? AND active = 1').get(id);
    if (!g) return res.status(404).json({ error: 'Майстра не знайдено' });

    const b = req.body || {};
    const nextName = b.name !== undefined ? String(b.name).trim() : g.name;
    if (!nextName) return res.status(400).json({ error: "Ім'я майстра не може бути порожнім" });

    const nextTier = ['master', 'senior', 'top'].includes(b.tier) ? b.tier : g.tier;
    const nextRoleTitle =
      b.role_title !== undefined || b.roleTitle !== undefined
        ? String(b.role_title ?? b.roleTitle ?? '').trim()
        : g.role_title;
    const nextBio = b.bio !== undefined ? String(b.bio).trim() : g.bio;
    const nextSpecialties = b.specialties !== undefined ? String(b.specialties).trim() : g.specialties;
    const nextInstagram =
      b.instagram !== undefined ? normalizeInstagram(b.instagram) : g.instagram || '';
    const nextHandlesCats =
      b.handles_cats !== undefined || b.handlesCats !== undefined
        ? (b.handles_cats ?? b.handlesCats)
          ? 1
          : 0
        : g.handles_cats;
    const nextHandlesLarge =
      b.handles_large_dogs !== undefined || b.handlesLargeDogs !== undefined
        ? (b.handles_large_dogs ?? b.handlesLargeDogs)
          ? 1
          : 0
        : g.handles_large_dogs;
    const nextHandlesTrimming =
      b.handles_trimming !== undefined || b.handlesTrimming !== undefined
        ? (b.handles_trimming ?? b.handlesTrimming)
          ? 1
          : 0
        : g.handles_trimming
        ? 1
        : 0;
    const nextHandlesComplexBreeds =
      b.handles_complex_breeds !== undefined || b.handlesComplexBreeds !== undefined
        ? (b.handles_complex_breeds ?? b.handlesComplexBreeds)
          ? 1
          : 0
        : g.handles_complex_breeds !== 0
        ? 1
        : 0;
    const nextCatTierRaw =
      b.cat_tier !== undefined || b.catTier !== undefined
        ? String(b.cat_tier ?? b.catTier ?? '').trim()
        : g.cat_tier || '';
    const nextCatTier = nextHandlesCats && nextCatTierRaw === 'top' ? 'top' : '';
    const nextColorRaw = b.avatar_color ?? b.avatarColor;
    const nextColor =
      nextColorRaw !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(nextColorRaw))
        ? String(nextColorRaw)
        : g.avatar_color;
    const nextActive = b.active !== undefined ? (b.active ? 1 : 0) : g.active;

    const nextUsernameRaw = b.username !== undefined ? String(b.username).trim().toLowerCase() : null;
    if (nextUsernameRaw !== null && nextUsernameRaw !== '' && !/^[a-z0-9._-]{2,40}$/.test(nextUsernameRaw)) {
      return res.status(400).json({ error: 'Логін має містити 2–40 латинських символів, цифр, крапку, _ або -' });
    }
    const nextPassword = b.password !== undefined ? String(b.password) : '';

    let nextPhotoUrl = g.photo_url || '';
    let newlySavedPhoto = '';
    let oldPhotoToDelete = '';
    const photoDataUrl = b.photo_data_url ?? b.photoDataUrl;
    const clearPhoto = Boolean(b.clear_photo ?? b.clearPhoto);

    try {
      if (photoDataUrl) {
        newlySavedPhoto = saveGroomerPhotoDataUrl(id, photoDataUrl);
        oldPhotoToDelete = g.photo_url || '';
        nextPhotoUrl = newlySavedPhoto;
      } else if (clearPhoto) {
        oldPhotoToDelete = g.photo_url || '';
        nextPhotoUrl = '';
      }
    } catch (photoErr) {
      return res.status(400).json({ error: photoErr.message || 'Помилка завантаження фото' });
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const linkedUser = db
        .prepare('SELECT * FROM users WHERE groomer_id = ? ORDER BY id ASC LIMIT 1')
        .get(id);

      if (nextUsernameRaw !== null) {
        if (!nextUsernameRaw) {
          throw new Error('Логін для входу не може бути порожнім');
        }
        const dup = db
          .prepare('SELECT id FROM users WHERE lower(username) = ? AND id != ?')
          .get(nextUsernameRaw, linkedUser ? linkedUser.id : -1);
        if (dup) {
          throw new Error('Цей логін уже зайнятий іншим користувачем');
        }
      }

      db.prepare(
        `UPDATE groomers
         SET name = ?, tier = ?, cat_tier = ?, role_title = ?, bio = ?, specialties = ?,
             instagram = ?, handles_cats = ?, handles_large_dogs = ?, handles_trimming = ?, handles_complex_breeds = ?,
             primary_salon_id = NULL, avatar_color = ?, photo_url = ?, active = ?
         WHERE id = ?`
      ).run(
        nextName,
        nextTier,
        nextCatTier,
        nextRoleTitle || (nextTier === 'top' ? 'Топ майстер' : nextTier === 'senior' ? 'Старший майстер' : 'Майстер грумінгу'),
        nextBio,
        nextSpecialties,
        nextInstagram,
        nextHandlesCats,
        nextHandlesLarge,
        nextHandlesTrimming,
        nextHandlesComplexBreeds,
        nextColor,
        nextPhotoUrl,
        nextActive,
        id
      );

      if (linkedUser) {
        const finalUser = nextUsernameRaw || linkedUser.username;
        if (nextPassword.trim()) {
          db.prepare(
            'UPDATE users SET username = ?, display_name = ?, password_hash = ? WHERE id = ?'
          ).run(finalUser, nextName, hashPassword(nextPassword.trim()), linkedUser.id);
        } else {
          db.prepare('UPDATE users SET username = ?, display_name = ? WHERE id = ?').run(
            finalUser,
            nextName,
            linkedUser.id
          );
        }
      } else if (nextUsernameRaw) {
        db.prepare(
          `INSERT INTO users (username, password_hash, role, display_name, groomer_id)
           VALUES (?, ?, 'groomer', ?, ?)`
        ).run(nextUsernameRaw, hashPassword(nextPassword.trim() || '1234'), nextName, id);
      }

      const updated = db
        .prepare(
          `SELECT g.*, u.username
           FROM groomers g
           LEFT JOIN users u ON u.groomer_id = g.id AND u.active = 1
           WHERE g.id = ?`
        )
        .get(id);

      db.exec('COMMIT');
      if (oldPhotoToDelete && oldPhotoToDelete !== nextPhotoUrl) {
        removeUploadedPhotoFile(oldPhotoToDelete);
      }
      res.json({ ok: true, avatar_color: nextColor, photo_url: nextPhotoUrl, groomer: updated });
    } catch (err) {
      db.exec('ROLLBACK');
      if (newlySavedPhoto) removeUploadedPhotoFile(newlySavedPhoto);
      res.status(400).json({ error: err.message || 'Помилка збереження даних майстра' });
    }
  });

  router.delete('/groomers/:id', (req, res) => {
    const id = Number(req.params.id);
    const g = db.prepare('SELECT * FROM groomers WHERE id = ?').get(id);
    if (!g) return res.status(404).json({ error: 'Майстра не знайдено' });

    const photoToRemove = g.photo_url || '';
    let mode = 'hard';

    db.exec('BEGIN IMMEDIATE');
    try {
      // Permanently delete the groomer's login account(s)
      db.prepare('DELETE FROM users WHERE groomer_id = ?').run(id);
      // Clean up schedule template, overrides, time blocks & manual open slots
      db.prepare('DELETE FROM groomer_schedules WHERE groomer_id = ?').run(id);
      db.prepare('DELETE FROM schedule_overrides WHERE groomer_id = ?').run(id);
      db.prepare('DELETE FROM time_blocks WHERE groomer_id = ?').run(id);
      db.prepare('DELETE FROM custom_slots WHERE groomer_id = ?').run(id);

      const bookingCount = db
        .prepare('SELECT COUNT(*) AS cnt FROM bookings WHERE groomer_id = ?')
        .get(id).cnt;

      if (bookingCount === 0) {
        db.prepare('DELETE FROM monthly_sheet_cells WHERE groomer_id = ?').run(id);
        db.prepare('DELETE FROM groomers WHERE id = ?').run(id);
        mode = 'hard';
      } else {
        // Preserve FK integrity for historical bookings while removing groomer from all active views
        db.prepare(
          `UPDATE groomers
           SET active = 0, photo_url = '', slug = ?
           WHERE id = ?`
        ).run(`deleted-${id}-${Date.now()}`, id);
        mode = 'archived';
      }

      db.exec('COMMIT');
      if (photoToRemove) removeUploadedPhotoFile(photoToRemove);
      res.json({ ok: true, deletedAccount: true, mode });
    } catch (err) {
      db.exec('ROLLBACK');
      console.error(err);
      res.status(500).json({ error: 'Не вдалося видалити майстра' });
    }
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
         WHERE groomer_id = ? AND date = ? AND status IN ('pending', 'confirmed')`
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
    autoCompleteExpiredBookings(db);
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
         WHERE g.active = 1
         GROUP BY g.id
         ORDER BY revenue DESC`
      )
      .all();

    const byStatus = db
      .prepare(`SELECT status, COUNT(*) AS count FROM bookings GROUP BY status`)
      .all();

    res.json({ bySalon, byGroomer, byStatus });
  });

  // Telegram Bot Notifications Management
  router.get('/telegram', (req, res) => {
    res.json({ config: getPublicTelegramConfig(db) });
  });

  router.put('/telegram', async (req, res) => {
    try {
      const result = await saveAndVerifyTelegramSettings(db, req.body || {});
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message || 'Не вдалося зберегти налаштування Telegram-бота' });
    }
  });

  router.post('/telegram/detect-chats', async (req, res) => {
    try {
      const result = await detectTelegramChats(db);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message || 'Не вдалося знайти чати Telegram' });
    }
  });

  router.post('/telegram/test', async (req, res) => {
    try {
      const result = await sendTestNotification(db);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message || 'Не вдалося надіслати тестове повідомлення' });
    }
  });

  // Admin Account Password Change
  router.put('/account/password', (req, res) => {
    const b = req.body || {};
    const currentPassword = String(b.currentPassword || '');
    const newPassword = String(b.newPassword || '');

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Введіть поточний та новий пароль' });
    }
    if (newPassword.length < 4 || newPassword.length > 128) {
      return res.status(400).json({ error: 'Новий пароль має містити від 4 до 128 символів' });
    }

    const user = db
      .prepare('SELECT id, password_hash FROM users WHERE id = ? AND role = ? AND active = 1')
      .get(req.user.id, 'admin');
    if (!user || !verifyPassword(currentPassword, user.password_hash)) {
      return res.status(400).json({ error: 'Невірний поточний пароль' });
    }

    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), user.id);
    res.json({ ok: true });
  });

  return router;
}

module.exports = { createAdminRouter };
