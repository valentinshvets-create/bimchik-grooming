const {
  getKyivNow,
  getDayOfWeek,
  minutesToTime,
  getGroomerShiftForDate,
  autoCompleteExpiredBookings,
} = require('./slots');

function addMonthsYm(year, month, offset) {
  const dt = new Date(Date.UTC(year, month - 1 + offset, 1, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Builds monthly schedule & payroll sheet data (4 rows/day per groomer).
 * When groomerId is provided, returns a strictly scoped personal sheet for that groomer only.
 */
function buildMonthlySheet(db, { monthQuery = '', groomerId = null } = {}) {
  autoCompleteExpiredBookings(db);
  const { date: today } = getKyivNow();
  const [todayYear, todayMonth] = today.split('-').map(Number);

  const currentMonth = `${todayYear}-${String(todayMonth).padStart(2, '0')}`;
  const maxMonth = addMonthsYm(todayYear, todayMonth, 2);

  let monthStr = /^\d{4}-\d{2}$/.test(String(monthQuery || ''))
    ? String(monthQuery)
    : currentMonth;
  if (monthStr > maxMonth) monthStr = maxMonth;

  const [year, month] = monthStr.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startDate = `${monthStr}-01`;
  const endDate = `${monthStr}-${String(daysInMonth).padStart(2, '0')}`;

  const salons = db.prepare('SELECT * FROM salons ORDER BY id ASC').all();
  const salonNumById = new Map(salons.map((s, idx) => [s.id, idx + 1]));

  const groomers = groomerId
    ? db.prepare('SELECT * FROM groomers WHERE id = ?').all(Number(groomerId))
    : db.prepare('SELECT * FROM groomers WHERE active = 1 ORDER BY sort_order ASC, id ASC').all();

  // Auto-pull breeds ONLY from past & current-day active bookings (date <= today)
  const bookingCutoff = endDate < today ? endDate : today;
  let monthBookings = [];
  if (startDate <= today && groomers.length) {
    if (groomerId) {
      monthBookings = db
        .prepare(
          `SELECT id, groomer_id, date, start_min, breed_name, pet_name, status
           FROM bookings
           WHERE groomer_id = ? AND date >= ? AND date <= ? AND status NOT IN ('cancelled', 'no_show')
           ORDER BY date ASC, start_min ASC, id ASC`
        )
        .all(Number(groomerId), startDate, bookingCutoff);
    } else {
      monthBookings = db
        .prepare(
          `SELECT id, groomer_id, date, start_min, breed_name, pet_name, status
           FROM bookings
           WHERE date >= ? AND date <= ? AND status NOT IN ('cancelled', 'no_show')
           ORDER BY date ASC, start_min ASC, id ASC`
        )
        .all(startDate, bookingCutoff);
    }
  }

  const bookingsByGroomerDate = new Map();
  for (const bk of monthBookings) {
    const key = `${bk.groomer_id}|${bk.date}`;
    if (!bookingsByGroomerDate.has(key)) bookingsByGroomerDate.set(key, []);
    bookingsByGroomerDate.get(key).push(bk);
  }

  // Fetch manually saved cell edits/salaries for this month
  const savedCells = groomerId
    ? db
        .prepare(
          `SELECT groomer_id, date, slot_index, breed_text, salary
           FROM monthly_sheet_cells
           WHERE groomer_id = ? AND date >= ? AND date <= ?`
        )
        .all(Number(groomerId), startDate, endDate)
    : db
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
          ? autoBk.breed_name && autoBk.pet_name
            ? `${autoBk.breed_name} (${autoBk.pet_name})`
            : autoBk.breed_name || autoBk.pet_name || ''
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

  return {
    month: monthStr,
    currentMonth,
    maxMonth,
    quickMonths: [
      currentMonth,
      addMonthsYm(todayYear, todayMonth, 1),
      maxMonth,
    ],
    today,
    daysInMonth,
    salons,
    groomers,
    days,
    totals,
  };
}

/**
 * Upserts a single cell (breed text and/or numeric salary) into monthly_sheet_cells.
 */
function upsertMonthlySheetCell(db, { groomerId, date, slotIndex, breedText, salary }) {
  const gid = Number(groomerId);
  const dateStr = String(date || '');
  const slot = Number(slotIndex);

  if (!gid || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !Number.isInteger(slot) || slot < 0 || slot > 3) {
    return { status: 400, error: 'Невірні параметри комірки' };
  }

  const existing = db
    .prepare('SELECT breed_text, salary FROM monthly_sheet_cells WHERE groomer_id = ? AND date = ? AND slot_index = ?')
    .get(gid, dateStr, slot);

  let nextBreed = existing ? existing.breed_text : null;
  if (breedText !== undefined) {
    nextBreed = breedText === null ? null : String(breedText).slice(0, 120);
  }

  let nextSalary = existing ? existing.salary : null;
  if (salary !== undefined) {
    if (salary === '' || salary === null) {
      nextSalary = null;
    } else {
      const parsed = Number(String(salary).replace(',', '.').replace(/\s+/g, ''));
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000000) {
        return { status: 400, error: 'Введіть коректну числову суму зарплати' };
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
  ).run(gid, dateStr, slot, nextBreed, nextSalary);

  return {
    status: 200,
    ok: true,
    cell: {
      groomerId: gid,
      date: dateStr,
      slotIndex: slot,
      breedText: nextBreed,
      salary: nextSalary,
    },
  };
}

module.exports = {
  buildMonthlySheet,
  upsertMonthlySheetCell,
};
