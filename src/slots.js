const KYIV_TZ = 'Europe/Kyiv';
const SLOT_STEP_MIN = 30;
const FIXED_SLOT_STARTS = [600, 750, 900]; // 10:00, 12:30, 15:00
const SAME_DAY_LEAD_MIN = 30;
const TIER_PRIORITY = { top: 1, senior: 2, master: 3 };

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

function isGroomerIntervalFree(db, groomerId, dateStr, startMin, endMin, excludeBookingId = null) {
  const busy = getGroomerBusyIntervals(db, groomerId, dateStr, excludeBookingId);
  for (const item of busy) {
    if (intervalsOverlap(startMin, endMin, item.start_min, item.end_min)) {
      return false;
    }
  }
  return true;
}

function isGroomerFree(db, groomerId, salonId, dateStr, startMin, endMin, excludeBookingId = null) {
  const shift = getGroomerShiftForDate(db, groomerId, dateStr);
  if (!shift || Number(shift.salon_id) !== Number(salonId)) return false;
  const isFixedSlot = FIXED_SLOT_STARTS.includes(Number(startMin));
  if (!isFixedSlot && (startMin < shift.start_min || endMin > shift.end_min)) return false;

  return isGroomerIntervalFree(db, groomerId, dateStr, startMin, endMin, excludeBookingId);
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
      basePrice = Math.round(basePrice * 0.8);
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

const COMPLEX_BREED_PATTERNS = [
  /мальт[іи]пу/i,
  /пудел/i,
  /ши[\s-]*тцу/i,
  /б[іи]шон/i,
  /мальтез/i,
];

function isComplexBreedService(service, breedName = '') {
  const haystack = `${service?.breed_name || ''} ${breedName || ''}`.trim();
  if (!haystack) return false;
  return COMPLEX_BREED_PATTERNS.some((re) => re.test(haystack));
}

function isTrimmingRequest(service, serviceMode = 'complex') {
  if (String(serviceMode || '').trim().toLowerCase() === 'trimming') return true;
  if (service && /тримінг|триммінг|тримминг/i.test(String(service.breed_name || ''))) return true;
  return false;
}

function checkGroomerEligibility(
  groomer,
  { petType = 'dog', service = null, serviceMode = 'complex', breedName = '' } = {}
) {
  if (!groomer) return { ok: false, reason: 'Майстра не знайдено' };
  if (petType === 'cat' && Number(groomer.handles_cats) !== 1) {
    return { ok: false, reason: 'Цей майстер не працює з котиками. Оберіть котомайстра.' };
  }
  if (isTrimmingRequest(service, serviceMode) && Number(groomer.handles_trimming) !== 1) {
    return {
      ok: false,
      reason: 'Цей майстер не виконує ручний тримінг. Оберіть майстра з позначкою «Тримінг».',
    };
  }
  const normalizedMode = String(serviceMode || 'complex').trim().toLowerCase();
  if (
    petType !== 'cat' &&
    normalizedMode !== 'hygiene' &&
    isComplexBreedService(service, breedName) &&
    Number(groomer.handles_complex_breeds ?? 1) === 0
  ) {
    return {
      ok: false,
      reason: 'Цей майстер не виконує повний комплекс для обраної породи (доступна гігієна або оберіть іншого майстра).',
    };
  }
  if (service && service.category === 'dog_complex' && service.price_top === 0) {
    // Services explicitly marked "-" for top master (e.g. Японський Шпіц has price_top = 0)
    if ((service.price_master || service.price_senior) && groomer.tier === 'top') {
      return { ok: false, reason: 'Ця послуга недоступна для обраної категорії майстра.' };
    }
  }
  return { ok: true, reason: null };
}

/**
 * Filter active groomers compatible with petType, service, serviceMode & breed restrictions.
 */
function getEligibleGroomers(
  db,
  { salonId, dateStr, petType = 'dog', groomerId = null, service = null, serviceMode = 'complex', breedName = '' }
) {
  let groomers = db
    .prepare(
      `SELECT id, name, slug, tier, cat_tier, bio, specialties,
              handles_cats, handles_large_dogs, handles_trimming, handles_complex_breeds, avatar_color
       FROM groomers
       WHERE active = 1
       ORDER BY sort_order ASC, id ASC`
    )
    .all();

  if (groomerId && groomerId !== 'any') {
    groomers = groomers.filter((g) => Number(g.id) === Number(groomerId));
  }
  groomers = groomers.filter((g) =>
    checkGroomerEligibility(g, { petType, service, serviceMode, breedName }).ok
  );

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
 * Fetch manually added open booking slots ("віконця") for a salon + date, filtered by groomer/pet/service/mode eligibility.
 */
function getCustomSlotsForDate(
  db,
  { salonId, dateStr, petType = 'dog', groomerId = null, service = null, serviceMode = 'complex', breedName = '' }
) {
  let rows = db
    .prepare(
      `SELECT cs.id, cs.salon_id, cs.groomer_id, cs.date, cs.start_min, cs.duration_min, cs.end_min, cs.note,
              g.name, g.slug, g.tier, g.cat_tier, g.bio, g.specialties,
              g.handles_cats, g.handles_large_dogs, g.handles_trimming, g.handles_complex_breeds, g.avatar_color
       FROM custom_slots cs
       JOIN groomers g ON g.id = cs.groomer_id
       WHERE cs.salon_id = ? AND cs.date = ? AND g.active = 1
       ORDER BY cs.start_min ASC, g.sort_order ASC, cs.id ASC`
    )
    .all(Number(salonId), dateStr);

  if (groomerId && groomerId !== 'any') {
    rows = rows.filter((r) => Number(r.groomer_id) === Number(groomerId));
  }
  rows = rows.filter((r) =>
    checkGroomerEligibility(r, { petType, service, serviceMode, breedName }).ok
  );
  return rows;
}

/**
 * Compute all slots for a salon + date + duration + petType (+ optional groomerId, service, serviceMode, breedName).
 * Merges the 3 fixed daily slots (10:00, 12:30, 15:00) for scheduled groomers with any manually
 * added open windows (custom_slots) whose duration can accommodate the requested service.
 */
function getAvailableSlots(
  db,
  {
    salonId,
    dateStr,
    durationMin = 120,
    petType = 'dog',
    groomerId = null,
    service = null,
    serviceMode = 'complex',
    breedName = '',
    excludeBookingId = null,
    includePast = false,
  }
) {
  const kyivNow = getKyivNow();
  if (!includePast && dateStr < kyivNow.date) {
    return { date: dateStr, slots: [], workingGroomers: [] };
  }

  const eligible = getEligibleGroomers(db, {
    salonId,
    dateStr,
    petType,
    groomerId,
    service,
    serviceMode,
    breedName,
  });
  const fittingCustomSlots = getCustomSlotsForDate(db, {
    salonId,
    dateStr,
    petType,
    groomerId,
    service,
    serviceMode,
    breedName,
  }).filter((cs) => Number(cs.duration_min) >= Number(durationMin));

  if (!eligible.length && !fittingCustomSlots.length) {
    return { date: dateStr, slots: [], workingGroomers: [] };
  }

  const busyByGroomer = new Map();
  for (const g of eligible) {
    busyByGroomer.set(g.id, getGroomerBusyIntervals(db, g.id, dateStr, excludeBookingId));
  }
  for (const cs of fittingCustomSlots) {
    if (!busyByGroomer.has(cs.groomer_id)) {
      busyByGroomer.set(cs.groomer_id, getGroomerBusyIntervals(db, cs.groomer_id, dateStr, excludeBookingId));
    }
  }

  const minAllowedStart =
    !includePast && dateStr === kyivNow.date ? kyivNow.minutes + SAME_DAY_LEAD_MIN : -1;

  const candidateStartSet = new Set();
  if (eligible.length > 0) {
    for (const s of FIXED_SLOT_STARTS) candidateStartSet.add(s);
  }
  for (const cs of fittingCustomSlots) {
    candidateStartSet.add(Number(cs.start_min));
  }
  const candidateStarts = [...candidateStartSet].sort((a, b) => a - b);

  const slots = [];
  for (const start of candidateStarts) {
    const end = start + durationMin;
    const isPast = start < minAllowedStart;
    const isFixedStart = FIXED_SLOT_STARTS.includes(start);
    const availableGroomers = [];
    const seenGroomerIds = new Set();

    if (!isPast) {
      if (isFixedStart) {
        for (const g of eligible) {
          const busy = busyByGroomer.get(g.id) || [];
          const conflict = busy.some((b) => intervalsOverlap(start, end, b.start_min, b.end_min));
          if (!conflict) {
            seenGroomerIds.add(g.id);
            availableGroomers.push({
              id: g.id,
              name: g.name,
              tier: g.tier,
              cat_tier: g.cat_tier || '',
              avatar_color: g.avatar_color,
            });
          }
        }
      }

      for (const cs of fittingCustomSlots) {
        if (Number(cs.start_min) !== start || seenGroomerIds.has(cs.groomer_id)) continue;
        const busy = busyByGroomer.get(cs.groomer_id) || [];
        const conflict = busy.some((b) => intervalsOverlap(start, end, b.start_min, b.end_min));
        if (!conflict) {
          seenGroomerIds.add(cs.groomer_id);
          availableGroomers.push({
            id: cs.groomer_id,
            name: cs.name,
            tier: cs.tier,
            cat_tier: cs.cat_tier || '',
            avatar_color: cs.avatar_color,
          });
        }
      }

      availableGroomers.sort(
        (a, b) =>
          (TIER_PRIORITY[getEffectiveTierForService(a, service)] || 9) -
          (TIER_PRIORITY[getEffectiveTierForService(b, service)] || 9)
      );
    }

    slots.push({
      startMin: start,
      endMin: end,
      time: minutesToTime(start),
      endTime: minutesToTime(end),
      available: availableGroomers.length > 0,
      isPast,
      isCustom: !isFixedStart,
      groomerCount: availableGroomers.length,
      availableGroomers,
    });
  }

  const workingGroomers = eligible.map((g) => ({
    id: g.id,
    name: g.name,
    tier: g.tier,
    avatar_color: g.avatar_color,
    shiftStart: minutesToTime(g.shift.start_min),
    shiftEnd: minutesToTime(g.shift.end_min),
  }));
  const seenWorkingIds = new Set(workingGroomers.map((g) => g.id));
  for (const cs of fittingCustomSlots) {
    if (seenWorkingIds.has(cs.groomer_id)) continue;
    seenWorkingIds.add(cs.groomer_id);
    workingGroomers.push({
      id: cs.groomer_id,
      name: cs.name,
      tier: cs.tier,
      avatar_color: cs.avatar_color,
      shiftStart: minutesToTime(cs.start_min),
      shiftEnd: minutesToTime(cs.end_min),
    });
  }

  return {
    date: dateStr,
    slots,
    workingGroomers,
  };
}

/**
 * Build a multi-day summary (e.g. 21 days) so the mobile date strip shows badges/availability.
 */
function getDaysAvailability(
  db,
  { salonId, startDate, days = 21, durationMin = 120, petType = 'dog', groomerId = null, service = null, serviceMode = 'complex', breedName = '' }
) {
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
      serviceMode,
      breedName,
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
  TIER_PRIORITY,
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
  isGroomerIntervalFree,
  isGroomerFree,
  computePriceQuote,
  isComplexBreedService,
  isTrimmingRequest,
  checkGroomerEligibility,
  getEligibleGroomers,
  getCustomSlotsForDate,
  getEffectiveTierForService,
  getAvailableSlots,
  getDaysAvailability,
};
