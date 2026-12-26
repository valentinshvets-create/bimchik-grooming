const express = require('express');
const { requireRole } = require('../auth');
const {
  VALID_BOOKING_STATUSES,
  getKyivNow,
  addDays,
  minutesToTime,
  timeToMinutes,
  isBookingEnded,
  autoCompleteExpiredBookings,
  getGroomerShiftForDate,
  intervalsOverlap,
} = require('../slots');
const { buildMonthlySheet, upsertMonthlySheetCell } = require('../monthly-sheet');
const { buildCalendarRange } = require('../calendar');

function createGroomerRouter(db) {
  const router = express.Router();
  router.use(requireRole('groomer', 'admin'));

  function resolveGroomerId(req) {
    if (req.user.role === 'admin' && req.query.groomerId) {
      return Number(req.query.groomerId);
    }
    return req.user.groomer_id;
  }

  // Shared read-only Google-Calendar view (same board as Admin: all groomers, both salon strips, slots & comments)
  router.get('/calendar', (req, res) => {
    const groomerId = resolveGroomerId(req);
    if (!groomerId) return res.status(400).json({ error: 'Грумера не знайдено' });

    const payload = buildCalendarRange(db, {
      startDate: req.query.startDate,
      daysCount: req.query.days,
      salonFilter: req.query.salonId,
      includeRevenue: false,
    });

    const currentGroomer = db.prepare('SELECT * FROM groomers WHERE id = ?').get(groomerId);
    const focusDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.focusDate || ''))
      ? String(req.query.focusDate)
      : payload.startDate;
    const rawShift = getGroomerShiftForDate(db, groomerId, focusDate);
    let myShift = null;
    if (rawShift) {
      const salon = payload.salons.find((s) => Number(s.id) === Number(rawShift.salon_id)) || null;
      myShift = {
        ...rawShift,
        start_time: minutesToTime(rawShift.start_min),
        end_time: minutesToTime(rawShift.end_min),
        salon,
      };
    }

    res.json({
      ...payload,
      readOnly: true,
      currentGroomerId: groomerId,
      currentGroomer,
      myShift,
    });
  });

  router.get('/day', (req, res) => {
    autoCompleteExpiredBookings(db);
    const groomerId = resolveGroomerId(req);
    if (!groomerId) return res.status(400).json({ error: 'Грумера не знайдено' });

    const { date: today } = getKyivNow();
    const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || ''))
      ? String(req.query.date)
      : today;

    const groomer = db.prepare('SELECT * FROM groomers WHERE id = ?').get(groomerId);
    const shift = getGroomerShiftForDate(db, groomerId, dateStr);
    let salon = null;
    if (shift) {
      salon = db.prepare('SELECT * FROM salons WHERE id = ?').get(shift.salon_id);
    }

    const bookings = db
      .prepare(
        `SELECT b.*, s.short_name AS salon_short_name, s.address AS salon_address
         FROM bookings b
         JOIN salons s ON s.id = b.salon_id
         WHERE b.groomer_id = ? AND b.date = ?
         ORDER BY b.start_min ASC`
      )
      .all(groomerId, dateStr)
      .map((b) => ({
        ...b,
        start_time: minutesToTime(b.start_min),
        end_time: minutesToTime(b.end_min),
        addons: JSON.parse(b.addons_json || '[]'),
      }));

    const blocks = db
      .prepare(
        `SELECT tb.*, s.short_name AS salon_short_name
         FROM time_blocks tb
         JOIN salons s ON s.id = tb.salon_id
         WHERE tb.groomer_id = ? AND tb.date = ?
         ORDER BY tb.start_min ASC`
      )
      .all(groomerId, dateStr)
      .map((bl) => ({
        ...bl,
        start_time: minutesToTime(bl.start_min),
        end_time: minutesToTime(bl.end_min),
      }));

    const activeBookings = bookings.filter((b) => !['cancelled', 'no_show'].includes(b.status));
    const completedBookings = bookings.filter((b) => b.status === 'completed');

    res.json({
      date: dateStr,
      today,
      groomer,
      shift: shift
        ? {
            ...shift,
            start_time: minutesToTime(shift.start_min),
            end_time: minutesToTime(shift.end_min),
            salon,
          }
        : null,
      bookings,
      blocks,
      summary: {
        total: activeBookings.length,
        completed: completedBookings.length,
        expectedRevenue: activeBookings.reduce((sum, b) => sum + (b.total_price || 0), 0),
        completedRevenue: completedBookings.reduce((sum, b) => sum + (b.total_price || 0), 0),
      },
    });
  });

  router.get('/week', (req, res) => {
    autoCompleteExpiredBookings(db);
    const groomerId = resolveGroomerId(req);
    if (!groomerId) return res.status(400).json({ error: 'Грумера не знайдено' });

    const { date: today } = getKyivNow();
    const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.startDate || ''))
      ? String(req.query.startDate)
      : today;

    const salonsById = new Map(
      db.prepare('SELECT id, short_name FROM salons').all().map((s) => [s.id, s.short_name])
    );

    const days = [];
    let weekBookings = 0;
    let weekRevenue = 0;

    for (let i = 0; i < 7; i++) {
      const dateStr = addDays(startDate, i);
      const shift = getGroomerShiftForDate(db, groomerId, dateStr);
      const stats = db
        .prepare(
          `SELECT COUNT(*) AS cnt, COALESCE(SUM(total_price), 0) AS rev
           FROM bookings
           WHERE groomer_id = ? AND date = ? AND status NOT IN ('cancelled', 'no_show')`
        )
        .get(groomerId, dateStr);

      weekBookings += stats.cnt;
      weekRevenue += stats.rev;

      days.push({
        date: dateStr,
        isWorking: Boolean(shift),
        salonId: shift ? shift.salon_id : null,
        salonName: shift ? salonsById.get(shift.salon_id) : null,
        shiftText: shift ? `${minutesToTime(shift.start_min)}–${minutesToTime(shift.end_min)}` : 'Вихідний',
        bookingsCount: stats.cnt,
        revenue: stats.rev,
      });
    }

    res.json({ startDate, days, weekBookings, weekRevenue });
  });

  router.get('/schedule', (req, res) => {
    const groomerId = resolveGroomerId(req);
    if (!groomerId) return res.status(400).json({ error: 'Грумера не знайдено' });

    const { date: today } = getKyivNow();
    const salons = db.prepare('SELECT id, short_name, address FROM salons WHERE active = 1').all();
    const weekly = db
      .prepare(
        `SELECT gs.*, s.short_name AS salon_name
         FROM groomer_schedules gs
         JOIN salons s ON s.id = gs.salon_id
         WHERE gs.groomer_id = ?
         ORDER BY gs.day_of_week ASC`
      )
      .all(groomerId)
      .map((r) => ({
        ...r,
        start_time: minutesToTime(r.start_min),
        end_time: minutesToTime(r.end_min),
      }));

    const overrides = db
      .prepare(
        `SELECT so.*, s.short_name AS salon_name
         FROM schedule_overrides so
         JOIN salons s ON s.id = so.salon_id
         WHERE so.groomer_id = ? AND so.date >= ?
         ORDER BY so.date ASC`
      )
      .all(groomerId, today)
      .map((r) => ({
        ...r,
        start_time: minutesToTime(r.start_min),
        end_time: minutesToTime(r.end_min),
      }));

    const blocks = db
      .prepare(
        `SELECT tb.*, s.short_name AS salon_name
         FROM time_blocks tb
         JOIN salons s ON s.id = tb.salon_id
         WHERE tb.groomer_id = ? AND tb.date >= ?
         ORDER BY tb.date ASC, tb.start_min ASC`
      )
      .all(groomerId, today)
      .map((r) => ({
        ...r,
        start_time: minutesToTime(r.start_min),
        end_time: minutesToTime(r.end_min),
      }));

    res.json({ salons, weekly, overrides, blocks });
  });

  // Personal Monthly Schedule & Payroll Sheet (1-in-1 parity with admin sheet, strictly scoped to this groomer)
  router.get('/monthly-sheet', (req, res) => {
    const groomerId = resolveGroomerId(req);
    if (!groomerId) return res.status(400).json({ error: 'Грумера не знайдено' });
    const sheet = buildMonthlySheet(db, { monthQuery: req.query.month, groomerId });
    res.json(sheet);
  });

  router.put('/monthly-sheet/cell', (req, res) => {
    const groomerId = resolveGroomerId(req);
    if (!groomerId) return res.status(400).json({ error: 'Грумера не знайдено' });
    const b = req.body || {};
    // Always enforce authenticated groomerId (ignore any groomerId sent by client for groomer role)
    const result = upsertMonthlySheetCell(db, {
      groomerId,
      date: b.date,
      slotIndex: b.slotIndex,
      breedText: b.breedText,
      salary: b.salary,
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ ok: true, cell: result.cell });
  });

  router.patch('/bookings/:id', (req, res) => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Редагування записів доступне лише адміністратору' });
    }
    const groomerId = resolveGroomerId(req);
    const bookingId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
    if (!existing) return res.status(404).json({ error: 'Запис не знайдено' });
    if (req.user.role !== 'admin' && existing.groomer_id !== groomerId) {
      return res.status(403).json({ error: 'Це запис іншого майстра' });
    }

    const reqStatus = req.body?.status;
    if (reqStatus !== undefined && !VALID_BOOKING_STATUSES.includes(reqStatus)) {
      return res.status(400).json({ error: 'Недопустимий статус запису' });
    }
    const nextStatus = reqStatus || existing.status;
    const nextNotes =
      typeof req.body?.groomer_notes === 'string'
        ? req.body.groomer_notes.trim().slice(0, 500)
        : existing.groomer_notes;

    let autoDisabled = existing.auto_complete_disabled ? 1 : 0;
    if (reqStatus !== undefined && nextStatus !== existing.status) {
      if (['no_show', 'cancelled'].includes(nextStatus)) {
        autoDisabled = 1;
      } else if (['pending', 'confirmed'].includes(nextStatus)) {
        autoDisabled = isBookingEnded(existing.date, existing.end_min) ? 1 : 0;
      }
    }

    db.prepare(
      `UPDATE bookings
       SET status = ?, auto_complete_disabled = ?, groomer_notes = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    ).run(nextStatus, autoDisabled, nextNotes, bookingId);

    const updated = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
    res.json({
      booking: {
        ...updated,
        start_time: minutesToTime(updated.start_min),
        end_time: minutesToTime(updated.end_min),
        addons: JSON.parse(updated.addons_json || '[]'),
      },
    });
  });

  router.post('/blocks', (req, res) => {
    const groomerId = resolveGroomerId(req);
    const dateStr = String(req.body?.date || '');
    const startMin = timeToMinutes(req.body?.startTime);
    const endMin = timeToMinutes(req.body?.endTime);
    const reason = String(req.body?.reason || 'Перерва').trim().slice(0, 100);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) {
      return res.status(400).json({ error: 'Вкажіть коректну дату та інтервал часу' });
    }

    const firstSalonId = db.prepare('SELECT id FROM salons WHERE active = 1 ORDER BY id ASC LIMIT 1').get()?.id || 1;
    const shift = getGroomerShiftForDate(db, groomerId, dateStr);
    const salonId = Number(req.body?.salonId) || (shift ? shift.salon_id : firstSalonId);

    const bookings = db
      .prepare(
        `SELECT start_min, end_min, booking_code
         FROM bookings
         WHERE groomer_id = ? AND date = ? AND status IN ('pending', 'confirmed')`
      )
      .all(groomerId, dateStr);

    const conflict = bookings.find((b) => intervalsOverlap(startMin, endMin, b.start_min, b.end_min));
    if (conflict) {
      return res.status(409).json({
        error: `На цей час уже є запис (${conflict.booking_code} о ${minutesToTime(conflict.start_min)})`,
      });
    }

    const info = db
      .prepare(
        `INSERT INTO time_blocks (groomer_id, salon_id, date, start_min, end_min, reason)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(groomerId, salonId, dateStr, startMin, endMin, reason);

    res.status(201).json({
      block: {
        id: info.lastInsertRowid,
        groomer_id: groomerId,
        salon_id: salonId,
        date: dateStr,
        start_min: startMin,
        end_min: endMin,
        start_time: minutesToTime(startMin),
        end_time: minutesToTime(endMin),
        reason,
      },
    });
  });

  router.delete('/blocks/:id', (req, res) => {
    const groomerId = resolveGroomerId(req);
    const id = Number(req.params.id);
    const block = db.prepare('SELECT * FROM time_blocks WHERE id = ?').get(id);
    if (!block) return res.status(404).json({ error: 'Блокування не знайдено' });
    if (req.user.role !== 'admin' && block.groomer_id !== groomerId) {
      return res.status(403).json({ error: 'Недостатньо прав' });
    }
    db.prepare('DELETE FROM time_blocks WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  router.post('/overrides', (req, res) => {
    const groomerId = resolveGroomerId(req);
    const dateStr = String(req.body?.date || '');
    const isWorking = req.body?.isWorking ? 1 : 0;
    const existingShift = /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
      ? getGroomerShiftForDate(db, groomerId, dateStr)
      : null;
    const firstSalonId = db.prepare('SELECT id FROM salons WHERE active = 1 ORDER BY id ASC LIMIT 1').get()?.id || 1;
    const salonId = Number(req.body?.salonId) || (existingShift ? existingShift.salon_id : firstSalonId);
    const startMin = timeToMinutes(req.body?.startTime || '10:00');
    const endMin = timeToMinutes(req.body?.endTime || '18:00');
    const reason = String(req.body?.reason || (isWorking ? 'Зміна графіка' : 'Вихідний')).trim().slice(0, 120);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: 'Невірна дата' });
    }
    if (!isWorking) {
      const hasActive = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM bookings
           WHERE groomer_id = ? AND date = ? AND status IN ('pending', 'confirmed')`
        )
        .get(groomerId, dateStr);
      if (hasActive.cnt > 0) {
        return res.status(409).json({
          error: `На ${dateStr} є ${hasActive.cnt} активних записів — спочатку перенесіть їх через адміністратора`,
        });
      }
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
    const groomerId = resolveGroomerId(req);
    const id = Number(req.params.id);
    const ov = db.prepare('SELECT * FROM schedule_overrides WHERE id = ?').get(id);
    if (!ov) return res.status(404).json({ error: 'Запис не знайдено' });
    if (req.user.role !== 'admin' && ov.groomer_id !== groomerId) {
      return res.status(403).json({ error: 'Недостатньо прав' });
    }
    db.prepare('DELETE FROM schedule_overrides WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  return router;
}

module.exports = { createGroomerRouter };
