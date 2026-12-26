const {
  getKyivNow,
  addDays,
  getDayOfWeek,
  minutesToTime,
  getGroomerShiftForDate,
  intervalsOverlap,
  autoCompleteExpiredBookings,
} = require('./slots');

/**
 * Builds the shared Google-Calendar-style day/week payload used by both
 * Admin (`/api/admin/calendar`) and read-only Groomer (`/api/groomer/calendar`) views.
 */
function buildCalendarRange(
  db,
  { startDate: rawStartDate, daysCount: rawDaysCount = 1, salonFilter = null, includeRevenue = true } = {}
) {
  autoCompleteExpiredBookings(db);
  const kyivNow = getKyivNow();
  const today = kyivNow.date;
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(rawStartDate || ''))
    ? String(rawStartDate)
    : today;
  const daysCount = Math.max(1, Math.min(14, Number(rawDaysCount) || 1));
  const endDate = addDays(startDate, daysCount - 1);
  const normalizedSalonFilter =
    salonFilter && salonFilter !== 'all' && Number.isFinite(Number(salonFilter))
      ? Number(salonFilter)
      : null;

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
  if (normalizedSalonFilter) {
    bookingSql += ' AND b.salon_id = ?';
    bookingParams.push(normalizedSalonFilter);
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
  if (normalizedSalonFilter) {
    blockSql += ' AND tb.salon_id = ?';
    blockParams.push(normalizedSalonFilter);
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
  if (normalizedSalonFilter) {
    customSlotSql += ' AND cs.salon_id = ?';
    customSlotParams.push(normalizedSalonFilter);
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
        if (!normalizedSalonFilter || Number(shift.salon_id) === normalizedSalonFilter) {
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
           b.client_name, b.client_instagram, b.client_phone, b.salon_id, b.groomer_id,
           g.name AS groomer_name, g.avatar_color AS groomer_color, s.short_name AS salon_short_name
    FROM bookings b
    JOIN groomers g ON g.id = b.groomer_id
    JOIN salons s ON s.id = b.salon_id
    WHERE b.status = 'pending'
  `;
  if (normalizedSalonFilter) {
    upSql += ' AND b.salon_id = ?';
    upParams.push(normalizedSalonFilter);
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
    return includeRevenue
      ? { id: s.id, short_name: s.short_name, count: row.cnt, revenue: row.rev }
      : { id: s.id, short_name: s.short_name, count: row.cnt };
  });

  const kpi = {
    totalActive: activeBookings.length,
    pending: pendingCount,
    totalPendingAllDates: upcomingPending.length,
    completed: completedCount,
    workingGroomers: workingGroomerSet.size,
    perSalon,
  };
  if (includeRevenue) {
    kpi.expectedRevenue = expectedRevenue;
  }

  return {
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
    kpi,
  };
}

module.exports = { buildCalendarRange };
