const KYIV_TZ = 'Europe/Kyiv';
const SLOT_STEP_MIN = 30;
const FIXED_SLOT_STARTS = [600, 750, 900]; // 10:00, 12:30, 15:00
const SAME_DAY_LEAD_MIN = 30;

function getKyivNow() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: KYIV_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = Number(map.hour) === 24 ? 0 : Number(map.hour);
  const minute = Number(map.minute);
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    minutes: hour * 60 + minute,
  };
}

function addDays(dateStr, offset) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

function getDayOfWeek(dateStr) {
  return new Date(`${dateStr}T12:00:00Z`).getUTCDay(); // 0=Sun..6=Sat
}

function timeToMinutes(hhmm) {
  if (typeof hhmm === 'number') return hhmm;
  const [h, m] = String(hhmm).split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function minutesToTime(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function intervalsOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Determine a groomer's effective working shift on a given date.
 * Schedule overrides take precedence over recurring weekly schedules.
 */
function getGroomerShiftForDate(db, groomerId, dateStr) {
  const override = db
    .prepare(
      `SELECT salon_id, is_working, start_min, end_min, reason
       FROM schedule_overrides
       WHERE groomer_id = ? AND date = ?`
    )
    .get(groomerId, dateStr);

  if (override) {
    if (!override.is_working) return null;
    return {
      salon_id: override.salon_id,
      start_min: override.start_min,
      end_min: override.end_min,
      source: 'override',
      reason: override.reason || null,
    };
  }

  const dow = getDayOfWeek(dateStr);
  const weekly = db
    .prepare(
      `SELECT salon_id, is_working, start_min, end_min
       FROM groomer_schedules
       WHERE groomer_id = ? AND day_of_week = ?`
    )
    .get(groomerId, dow);

  if (!weekly || !weekly.is_working) return null;
  return {
    salon_id: weekly.salon_id,
    start_min: weekly.start_min,
    end_min: weekly.end_min,
    source: 'weekly',
    reason: null,
  };
}

const VALID_BOOKING_STATUSES = ['pending', 'confirmed', 'completed', 'cancelled', 'no_show'];

function normalizeInstagram(raw) {
  let str = String(raw || '').trim();
  if (!str) return '';
  // Strip protocol + instagram.com/ prefix if a full URL was pasted
  str = str.replace(/^https?:\/\/(www\.)?(instagram\.com|instagr\.am)\//i, '');
  str = str.replace(/^(www\.)?(instagram\.com|instagr\.am)\//i, '');
  str = str.split(/[?#]/)[0].split('/')[0].replace(/^@+/, '').trim();
  const handle = str.replace(/[^a-zA-Z0-9._]/g, '').slice(0, 30);
  return handle ? `@${handle}` : '';
}

function isBookingEnded(dateStr, endMin, kyivNow = getKyivNow()) {
  if (!dateStr) return false;
  return dateStr < kyivNow.date || (dateStr === kyivNow.date && Number(endMin) <= kyivNow.minutes);
}

/**
 * Automatically marks past/ended pending & confirmed bookings as 'completed'
 * unless an admin or groomer manually overrode the status (auto_complete_disabled = 1).
 */
function autoCompleteExpiredBookings(db) {
  const { date: today, minutes: nowMin } = getKyivNow();
  try {
    db.prepare(
      `UPDATE bookings
       SET status = 'completed', updated_at = CURRENT_TIMESTAMP
       WHERE status IN ('pending', 'confirmed')
         AND COALESCE(auto_complete_disabled, 0) = 0
         AND (date < ? OR (date = ? AND end_min <= ?))`
    ).run(today, today, nowMin);
  } catch (err) {
    console.error('autoCompleteExpiredBookings error:', err);
  }
}

/**
 * Fetch busy intervals (active bookings + manual time blocks) for a groomer on a date.
 */
function getGroomerBusyIntervals(db, groomerId, dateStr, excludeBookingId = null) {
  const bookingSql = excludeBookingId
    ? `SELECT start_min, end_min, 'booking' AS kind
       FROM bookings
       WHERE groomer_id = ? AND date = ? AND id != ?
         AND status IN ('pending', 'confirmed')`
    : `SELECT start_min, end_min, 'booking' AS kind
       FROM bookings
       WHERE groomer_id = ? AND date = ?
         AND status IN ('pending', 'confirmed')`;

  const bookings = excludeBookingId
    ? db.prepare(bookingSql).all(groomerId, dateStr, excludeBookingId)
    : db.prepare(bookingSql).all(groomerId, dateStr);

  const blocks = db
    .prepare(
      `SELECT start_min, end_min, 'block' AS kind
       FROM time_blocks
       WHERE groomer_id = ? AND date = ?`
    )
    .all(groomerId, dateStr);

  return [...bookings, ...blocks];
}

function isGroomerFree(db, groomerId, salonId, dateStr, startMin, endMin, excludeBookingId = null) {
  const shift = getGroomerShiftForDate(db, groomerId, dateStr);
  if (!shift || Number(shift.salon_id) !== Number(salonId)) return false;
  const isFixedSlot = FIXED_SLOT_STARTS.includes(Number(startMin));
  if (!isFixedSlot && (startMin < shift.start_min || endMin > shift.end_min)) return false;

  const busy = getGroomerBusyIntervals(db, groomerId, dateStr, excludeBookingId);
  for (const item of busy) {
    if (intervalsOverlap(startMin, endMin, item.start_min, item.end_min)) {
      return false;
    }
  }
  return true;
}

/**
 * Calculate pricing for a service + mode + groomer tier + addons + kitten discount.
 */
function computePriceQuote(service, { mode = 'complex', tier = 'master', addons = [], isKitten = false } = {}) {
  let basePrice = null;
  let minPrice = null;
  let maxPrice = null;
  let isFrom = Boolean(service.is_from_price);

  if (service.category === 'dog_complex') {
    if (mode === 'hygiene' && service.price_hygiene) {
      basePrice = service.price_hygiene;
    } else if (tier === 'top' && service.price_top) {
      basePrice = service.price_top;
    } else if (tier === 'senior' && service.price_senior) {
      basePrice = service.price_senior;
    } else if (service.price_master) {
      basePrice = service.price_master;
    } else {
      basePrice = service.price_hygiene || service.price_min || 1000;
    }
    if (service.price_max && service.price_max > basePrice && !service.price_senior && !service.price_top) {
      minPrice = basePrice;
      maxPrice = service.price_max;
    }
  } else if (service.category === 'dog_wire') {
    basePrice = mode === 'trimming' ? service.price_trimming : service.price_master;
  } else if (service.category === 'cat') {
    if (mode === 'comb' && service.price_hygiene) {
      basePrice = service.price_hygiene;
    } else if (tier === 'top' && service.price_top) {
      basePrice = service.price_top;
    } else {
      basePrice = service.price_master || service.price_hygiene || 900;
    }
    if (isKitten && basePrice) {
      basePrice = Math.round(basePrice * 0.75);
    }
  } else {
    // dog_deshed or extra
    basePrice = service.price_master || service.price_min || 0;
    if (service.price_max && service.price_max > basePrice) {
      minPrice = basePrice;
      maxPrice = service.price_max;
    }
  }

  let addonsSum = 0;
  let addonsDuration = 0;
  for (const a of addons) {
    addonsSum += Number(a.price_master || a.price_min || 0);
    addonsDuration += Number(a.duration_min || 0);
  }

  const durationBase =
    mode === 'hygiene' || mode === 'comb'
      ? Math.max(60, (service.duration_min || 120) - 30)
      : mode === 'trimming'
      ? (service.duration_min || 120) + 30
      : service.duration_min || 120;

  const totalDuration = Math.min(240, durationBase + addonsDuration);
  const totalBase = (basePrice || 0) + addonsSum;

  let display;
  if (minPrice && maxPrice) {
    display = `${minPrice + addonsSum}–${maxPrice + addonsSum} грн`;
  } else if (isFrom) {
    display = `від ${totalBase} грн`;
  } else {
    display = `${totalBase} грн`;
  }

  return {
    totalPrice: totalBase,
    minPrice: minPrice ? minPrice + addonsSum : totalBase,
    maxPrice: maxPrice ? maxPrice + addonsSum : totalBase,
    display,
    durationMin: totalDuration,
    addonsSum,
  };
}

/**
 * Resolve effective pricing tier for a groomer and service.
 * Supports dual-tier groomers (e.g. Майстер for dogs + Топ майстер по котах via cat_tier = 'top').
 */
function getEffectiveTierForService(groomer, service) {
  if (!groomer) return 'master';
  if (service && service.category === 'cat' && groomer.cat_tier === 'top') {
    return 'top';
  }
  return groomer.tier || 'master';
}

/**
 * Filter active groomers compatible with petType & optionally service tier availability.
 */
function getEligibleGroomers(db, { salonId, dateStr, petType = 'dog', groomerId = null, service = null }) {
  let groomers = db
    .prepare(
      `SELECT id, name, slug, tier, cat_tier, bio, specialties, handles_cats, handles_large_dogs, avatar_color
       FROM groomers
       WHERE active = 1
       ORDER BY sort_order ASC, id ASC`
    )
    .all();

  if (groomerId && groomerId !== 'any') {
    groomers = groomers.filter((g) => Number(g.id) === Number(groomerId));
  }
  if (petType === 'cat') {
    groomers = groomers.filter((g) => g.handles_cats === 1);
  }
  if (service && service.category === 'dog_complex' && service.price_top === 0) {
    // Services explicitly marked "-" for top master (e.g. Японський Шпіц has price_top = 0)
    if (service.price_master || service.price_senior) {
      groomers = groomers.filter((g) => g.tier !== 'top');
    }
  }

  const eligible = [];
  for (const g of groomers) {
    const shift = getGroomerShiftForDate(db, g.id, dateStr);
    if (shift && Number(shift.salon_id) === Number(salonId)) {
      eligible.push({ ...g, shift });
    }
  }
  return eligible;
}

/**
 * Compute all slots for a salon + date + duration + petType (+ optional groomerId, service).
 */
function getAvailableSlots(
  db,
  { salonId, dateStr, durationMin = 120, petType = 'dog', groomerId = null, service = null, excludeBookingId = null, includePast = false }
) {
  const kyivNow = getKyivNow();
  if (!includePast && dateStr < kyivNow.date) {
    return { date: dateStr, slots: [], workingGroomers: [] };
  }

  const eligible = getEligibleGroomers(db, { salonId, dateStr, petType, groomerId, service });
  if (!eligible.length) {
    return { date: dateStr, slots: [], workingGroomers: [] };
  }

  const busyByGroomer = new Map();
  for (const g of eligible) {
    busyByGroomer.set(g.id, getGroomerBusyIntervals(db, g.id, dateStr, excludeBookingId));
  }

  const minAllowedStart =
    !includePast && dateStr === kyivNow.date ? kyivNow.minutes + SAME_DAY_LEAD_MIN : -1;

  const slots = [];
  for (const start of FIXED_SLOT_STARTS) {
    const end = start + durationMin;
    const isPast = start < minAllowedStart;
    const availableGroomers = [];

    if (!isPast) {
      for (const g of eligible) {
        const busy = busyByGroomer.get(g.id);
        const conflict = busy.some((b) => intervalsOverlap(start, end, b.start_min, b.end_min));
        if (!conflict) {
          availableGroomers.push({
            id: g.id,
            name: g.name,
            tier: g.tier,
            avatar_color: g.avatar_color,
          });
        }
      }
    }

    slots.push({
      startMin: start,
      endMin: end,
      time: minutesToTime(start),
      endTime: minutesToTime(end),
      available: availableGroomers.length > 0,
      isPast,
      groomerCount: availableGroomers.length,
      availableGroomers,
    });
  }

  return {
    date: dateStr,
    slots,
    workingGroomers: eligible.map((g) => ({
      id: g.id,
      name: g.name,
      tier: g.tier,
      avatar_color: g.avatar_color,
      shiftStart: minutesToTime(g.shift.start_min),
      shiftEnd: minutesToTime(g.shift.end_min),
    })),
  };
}

/**
 * Build a multi-day summary (e.g. 21 days) so the mobile date strip shows badges/availability.
 */
function getDaysAvailability(db, { salonId, startDate, days = 21, durationMin = 120, petType = 'dog', groomerId = null, service = null }) {
  const result = [];
  for (let i = 0; i < days; i++) {
    const dateStr = addDays(startDate, i);
    const { slots, workingGroomers } = getAvailableSlots(db, {
      salonId,
      dateStr,
      durationMin,
      petType,
      groomerId,
      service,
    });
    const freeCount = slots.filter((s) => s.available).length;
    result.push({
      date: dateStr,
      dayOfWeek: getDayOfWeek(dateStr),
      freeSlots: freeCount,
      workingGroomers: workingGroomers.length,
      isClosed: workingGroomers.length === 0,
    });
  }
  return result;
}

module.exports = {
  KYIV_TZ,
  SLOT_STEP_MIN,
  FIXED_SLOT_STARTS,
  VALID_BOOKING_STATUSES,
  getKyivNow,
  addDays,
  getDayOfWeek,
  timeToMinutes,
  minutesToTime,
  intervalsOverlap,
  normalizeInstagram,
  isBookingEnded,
  autoCompleteExpiredBookings,
  getGroomerShiftForDate,
  getGroomerBusyIntervals,
  isGroomerFree,
  computePriceQuote,
  getEligibleGroomers,
  getEffectiveTierForService,
  getAvailableSlots,
  getDaysAvailability,
};
