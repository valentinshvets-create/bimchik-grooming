const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');
const { getKyivNow, addDays, getDayOfWeek } = require('./slots');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'bimchik.db');

function initDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS salons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      short_name TEXT NOT NULL,
      district TEXT NOT NULL,
      address TEXT NOT NULL,
      phone TEXT NOT NULL,
      hours_text TEXT NOT NULL,
      badge TEXT DEFAULT '',
      description TEXT DEFAULT '',
      rating REAL DEFAULT 4.9,
      reviews_count INTEGER DEFAULT 0,
      map_query TEXT NOT NULL,
      lat REAL,
      lng REAL,
      active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS groomers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      tier TEXT NOT NULL CHECK(tier IN ('master', 'senior', 'top')),
      cat_tier TEXT DEFAULT '',
      role_title TEXT NOT NULL,
      bio TEXT DEFAULT '',
      specialties TEXT DEFAULT '',
      handles_cats INTEGER DEFAULT 0,
      handles_large_dogs INTEGER DEFAULT 1,
      handles_trimming INTEGER DEFAULT 0,
      handles_complex_breeds INTEGER DEFAULT 1,
      primary_salon_id INTEGER REFERENCES salons(id),
      avatar_color TEXT DEFAULT '#28A9E0',
      photo_url TEXT DEFAULT '',
      instagram TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'groomer')),
      display_name TEXT NOT NULL,
      groomer_id INTEGER REFERENCES groomers(id),
      active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS groomer_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      groomer_id INTEGER NOT NULL REFERENCES groomers(id) ON DELETE CASCADE,
      day_of_week INTEGER NOT NULL CHECK(day_of_week BETWEEN 0 AND 6),
      salon_id INTEGER NOT NULL REFERENCES salons(id),
      is_working INTEGER DEFAULT 1,
      start_min INTEGER NOT NULL DEFAULT 600,
      end_min INTEGER NOT NULL DEFAULT 1080,
      UNIQUE(groomer_id, day_of_week)
    );

    CREATE TABLE IF NOT EXISTS schedule_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      groomer_id INTEGER NOT NULL REFERENCES groomers(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      salon_id INTEGER NOT NULL REFERENCES salons(id),
      is_working INTEGER NOT NULL DEFAULT 0,
      start_min INTEGER NOT NULL DEFAULT 600,
      end_min INTEGER NOT NULL DEFAULT 1080,
      reason TEXT DEFAULT '',
      UNIQUE(groomer_id, date)
    );

    CREATE TABLE IF NOT EXISTS time_blocks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      groomer_id INTEGER NOT NULL REFERENCES groomers(id) ON DELETE CASCADE,
      salon_id INTEGER NOT NULL REFERENCES salons(id),
      date TEXT NOT NULL,
      start_min INTEGER NOT NULL,
      end_min INTEGER NOT NULL,
      reason TEXT DEFAULT 'Перерва',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS services (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL CHECK(category IN ('dog_complex', 'dog_deshed', 'dog_wire', 'cat', 'extra')),
      subcategory TEXT DEFAULT '',
      pet_type TEXT NOT NULL CHECK(pet_type IN ('dog', 'cat', 'any')),
      breed_name TEXT NOT NULL,
      weight_label TEXT DEFAULT '',
      description TEXT DEFAULT '',
      price_hygiene INTEGER,
      price_master INTEGER,
      price_senior INTEGER,
      price_top INTEGER,
      price_trimming INTEGER,
      price_min INTEGER,
      price_max INTEGER,
      is_from_price INTEGER DEFAULT 0,
      is_addon INTEGER DEFAULT 0,
      duration_min INTEGER NOT NULL DEFAULT 120,
      sort_order INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      booking_code TEXT UNIQUE NOT NULL,
      salon_id INTEGER NOT NULL REFERENCES salons(id),
      groomer_id INTEGER NOT NULL REFERENCES groomers(id),
      date TEXT NOT NULL,
      start_min INTEGER NOT NULL,
      end_min INTEGER NOT NULL,
      pet_type TEXT NOT NULL CHECK(pet_type IN ('dog', 'cat')),
      pet_name TEXT DEFAULT '',
      breed_name TEXT NOT NULL,
      pet_weight TEXT DEFAULT '',
      service_id INTEGER REFERENCES services(id),
      service_mode TEXT DEFAULT 'complex',
      service_title TEXT NOT NULL,
      addons_json TEXT DEFAULT '[]',
      is_kitten INTEGER DEFAULT 0,
      has_mats INTEGER DEFAULT 0,
      total_price INTEGER NOT NULL DEFAULT 0,
      price_display TEXT NOT NULL DEFAULT '',
      duration_min INTEGER NOT NULL DEFAULT 120,
      client_name TEXT NOT NULL,
      client_phone TEXT NOT NULL,
      client_instagram TEXT DEFAULT '',
      client_notes TEXT DEFAULT '',
      groomer_notes TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'confirmed', 'completed', 'cancelled', 'no_show')),
      auto_complete_disabled INTEGER NOT NULL DEFAULT 0,
      created_by TEXT DEFAULT 'client',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS monthly_sheet_cells (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      groomer_id INTEGER NOT NULL REFERENCES groomers(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      slot_index INTEGER NOT NULL CHECK(slot_index BETWEEN 0 AND 3),
      breed_text TEXT,
      salary REAL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(groomer_id, date, slot_index)
    );

    CREATE TABLE IF NOT EXISTS calendar_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      start_min INTEGER NOT NULL,
      end_min INTEGER NOT NULL,
      note_text TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS custom_slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      salon_id INTEGER NOT NULL REFERENCES salons(id),
      groomer_id INTEGER NOT NULL REFERENCES groomers(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      start_min INTEGER NOT NULL,
      duration_min INTEGER NOT NULL DEFAULT 120,
      end_min INTEGER NOT NULL,
      note TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_bookings_date_salon ON bookings(date, salon_id);
    CREATE INDEX IF NOT EXISTS idx_bookings_groomer_date ON bookings(groomer_id, date);
    CREATE INDEX IF NOT EXISTS idx_bookings_phone ON bookings(client_phone);
    CREATE INDEX IF NOT EXISTS idx_time_blocks_groomer_date ON time_blocks(groomer_id, date);
    CREATE INDEX IF NOT EXISTS idx_monthly_sheet_date ON monthly_sheet_cells(date);
    CREATE INDEX IF NOT EXISTS idx_calendar_notes_date ON calendar_notes(date);
    CREATE INDEX IF NOT EXISTS idx_custom_slots_date_salon ON custom_slots(date, salon_id);
    CREATE INDEX IF NOT EXISTS idx_custom_slots_groomer_date ON custom_slots(groomer_id, date);
  `);

  migrateBookingsSchema(db);
  migrateGroomersSchema(db);
  seedIfEmpty(db);
  migrateServicesCatalog(db);
  migrateGroomerSalonDecoupling(db);
  migrateDistinctGroomerColors(db);
  return db;
}

function migrateGroomersSchema(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(groomers)').all().map((c) => c.name));
  if (!cols.has('photo_url')) {
    db.exec("ALTER TABLE groomers ADD COLUMN photo_url TEXT DEFAULT ''");
  }
  if (!cols.has('handles_trimming')) {
    db.exec('ALTER TABLE groomers ADD COLUMN handles_trimming INTEGER DEFAULT 0');
    db.exec(
      "UPDATE groomers SET handles_trimming = 1 WHERE specialties LIKE '%Тримінг%' OR specialties LIKE '%тримінг%' OR bio LIKE '%тримінг%'"
    );
  }
  if (!cols.has('cat_tier')) {
    db.exec("ALTER TABLE groomers ADD COLUMN cat_tier TEXT DEFAULT ''");
    // Configure Viktoria specifically: Майстер for dogs + Топ майстер по котах
    db.prepare(
      `UPDATE groomers
       SET tier = 'master',
           cat_tier = 'top',
           handles_cats = 1
       WHERE slug = 'viktoria'`
    ).run();
  }
  if (!cols.has('handles_complex_breeds')) {
    db.exec('ALTER TABLE groomers ADD COLUMN handles_complex_breeds INTEGER DEFAULT 1');
    const restrictedNames = new Set([
      'валерія',
      'валерия',
      'ніка',
      'ника',
      'олександра',
      'александра',
      'вікторія',
      'виктория',
      'альона',
      'алена',
      'алёна',
    ]);
    const rows = db.prepare('SELECT id, name FROM groomers').all();
    const upd = db.prepare('UPDATE groomers SET handles_complex_breeds = 0 WHERE id = ?');
    for (const row of rows) {
      const firstWord = String(row.name || '').trim().toLowerCase().split(/\s+/)[0] || '';
      if (restrictedNames.has(firstWord)) {
        upd.run(row.id);
      }
    }
  }
}

function migrateBookingsSchema(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name));
  if (!cols.has('client_instagram')) {
    db.exec("ALTER TABLE bookings ADD COLUMN client_instagram TEXT DEFAULT ''");
  }
  if (!cols.has('auto_complete_disabled')) {
    db.exec('ALTER TABLE bookings ADD COLUMN auto_complete_disabled INTEGER NOT NULL DEFAULT 0');
  }
  // Remove legacy 'in_progress' status by migrating existing rows to 'confirmed'
  db.prepare("UPDATE bookings SET status = 'confirmed' WHERE status = 'in_progress'").run();
}

function migrateDistinctGroomerColors(db) {
  // Ensure distinct non-green default colors so working days never blend with green days-off
  const migrations = [
    ['marina', ['#1C9AD6', '#0F9D58'], '#D81B60'],
    ['viktoria', ['#2BB3C0'], '#F4511E'],
    ['kateryna', ['#4B8DF8'], '#3F51B5'],
    ['alina', ['#3DB4E5'], '#E09F00'],
    ['sofia', ['#0E8BC9'], '#8E24AA'],
    ['daryna', ['#5BA4CF', '#546E7A'], '#0288D1'],
  ];
  const stmt = db.prepare(
    'UPDATE groomers SET avatar_color = ? WHERE slug = ? AND upper(avatar_color) = upper(?)'
  );
  for (const [slug, oldColors, newColor] of migrations) {
    for (const oldColor of oldColors) {
      stmt.run(newColor, slug, oldColor);
    }
  }
}

function migrateServicesCatalog(db) {
  // Remove retired extra services ("Чистка вушок", "Чистка + тримінг вушок") safely on existing DBs
  const removedNames = new Set(['чистка вушок', 'чистка + тримінг вушок', 'чистка+тримінг вушок']);
  const extraServices = db
    .prepare("SELECT id, breed_name FROM services WHERE category = 'extra'")
    .all();

  const idsToRemove = extraServices
    .filter((s) => removedNames.has(String(s.breed_name || '').trim().toLowerCase().replace(/\s+/g, ' ')))
    .map((s) => s.id);

  if (idsToRemove.length) {
    const detachBooking = db.prepare('UPDATE bookings SET service_id = NULL WHERE service_id = ?');
    const deleteService = db.prepare('DELETE FROM services WHERE id = ?');
    for (const id of idsToRemove) {
      detachBooking.run(id);
      deleteService.run(id);
    }
  }

  // Keep cat service descriptions synced to 20% discount for babies under 4 months
  const catServices = db
    .prepare("SELECT id, description FROM services WHERE category = 'cat'")
    .all();
  const updateDesc = db.prepare('UPDATE services SET description = ? WHERE id = ?');
  for (const s of catServices) {
    if (
      s.description &&
      (s.description.includes('Для кошенят знижка від -20%') ||
        s.description.includes('Для малюків до 4 місяців діє знижка 25%'))
    ) {
      const nextDesc = s.description
        .replace(
          /Для кошенят знижка від -20%\.?/g,
          'Для малюків до 4 місяців діє знижка 20% (узгоджується з майстром).'
        )
        .replace(
          /Для малюків до 4 місяців діє знижка 25% \(узгоджується з майстром\)\.?/g,
          'Для малюків до 4 місяців діє знижка 20% (узгоджується з майстром).'
        );
      updateDesc.run(nextDesc, s.id);
    }
  }
}

function migrateGroomerSalonDecoupling(db) {
  // Groomers rotate across salons according to the compiled schedule, never pinned to 1 salon
  db.prepare('UPDATE groomers SET primary_salon_id = NULL WHERE primary_salon_id IS NOT NULL').run();
}

function seedIfEmpty(db) {
  const existing = db.prepare('SELECT COUNT(*) AS cnt FROM salons').get();
  if (existing.cnt > 0) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    // 1. Two real Bimchik salons in Dnipro
    const insertSalon = db.prepare(`
      INSERT INTO salons (slug, name, short_name, district, address, phone, hours_text, badge, description, rating, reviews_count, map_query, lat, lng)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const s1 = insertSalon.run(
      'vernadskoho',
      'BIMCHIK · Вернадського, 10',
      'Вернадського, 10',
      'Соборний район · Центр',
      'вул. Володимира Вернадського, 10, Дніпро',
      '+38 (097) 093-26-97',
      'Пн–Пт 10:00–18:00 · Сб 11:00–17:00 · Нд вихідний',
      'Грумінг + Зоокрамничка',
      'Просторий салон у Соборному районі з власною зоокрамничкою доглядової косметики та натуральних смаколиків.',
      4.8,
      46,
      'вул. Володимира Вернадського, 10, Дніпро',
      48.4648,
      35.0605
    ).lastInsertRowid;

    const s2 = insertSalon.run(
      'voskresenska',
      'BIMCHIK · Воскресенська, 46',
      'Воскресенська, 46',
      'Центральний район · Центр',
      'вул. Воскресенська, 46, Дніпро',
      '+38 (096) 868-22-18',
      'Пн–Пт 10:00–18:00 · Сб 11:00–17:00 · Нд вихідний',
      'Салон у центрі міста',
      'Затишна студія турботливого грумінгу у серці Дніпра: модельні стрижки, озонотерапія та делікатний догляд без стресу.',
      5.0,
      11,
      'вул. Воскресенська, 46, Дніпро',
      48.4614,
      35.0419
    ).lastInsertRowid;

    // 2. Real Bimchik team (groomers rotate across salons based on the schedule)
    const insertGroomer = db.prepare(`
      INSERT INTO groomers (slug, name, tier, role_title, bio, specialties, handles_cats, handles_large_dogs, avatar_color, instagram, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const gMarina = insertGroomer.run(
      'marina',
      'Марина Семенова',
      'top',
      'Топ майстер · Owner & Навчання',
      'Засновниця мережі BIMCHIK та викладачка Школи грумінгу. Спеціалізується на складних модельних стрижках, азійському стилі та підготовці майстрів.',
      'Мальтіпу, Пуделі, Бішон Фрізе, Азійський стиль, Навчання',
      0,
      1,
      '#D81B60',
      '@semenovaa.m',
      1
    ).lastInsertRowid;

    const gViktoria = insertGroomer.run(
      'viktoria',
      'Вікторія',
      'master',
      'Майстер · Топ майстер по котах',
      'Найніжніші руки салону — котики під час вичісування у Вікторії часто просто засинають. Делікатний грумінг собак і котів без стресу.',
      'Грумінг котів, Мейнкун, Шпіц, Йорк, Мальтезе',
      1,
      1,
      '#F4511E',
      '@bimchik.ua',
      2
    ).lastInsertRowid;
    db.prepare("UPDATE groomers SET cat_tier = 'top', handles_complex_breeds = 0 WHERE id = ?").run(gViktoria);

    const gKateryna = insertGroomer.run(
      'kateryna',
      'Катерина',
      'senior',
      'Старший майстер',
      'Уважно підбирає форму під анатомію та тип шерсті кожного песика. Експертка з тримінгу жорсткошерстих порід та SPA-озонотерапії.',
      'Йорк, Ши-тцу, Тримінг, Озонотерапія, Бівер Йорк',
      0,
      1,
      '#3F51B5',
      '@bimchik.ua',
      3
    ).lastInsertRowid;
    db.prepare('UPDATE groomers SET handles_trimming = 1 WHERE id = ?').run(gKateryna);

    const gAlina = insertGroomer.run(
      'alina',
      'Аліна',
      'master',
      'Майстер грумінгу',
      'Улюблениця власників шпіців та коргі! Акуратна експрес-линька, дбайливе знайомство цуценят із першим грумінгом.',
      'Шпіц, Коргі, Експрес-линька, Перший грумінг цуценят',
      0,
      1,
      '#E09F00',
      '@bimchik.ua',
      4
    ).lastInsertRowid;

    const gSofia = insertGroomer.run(
      'sofia',
      'Софія',
      'senior',
      'Старший майстер',
      'Пухнасті пуделі, мальтіпу, креативне фарбування та лікувальні озонові ванни для відновлення шерсті.',
      'Мальтіпу, Той Пудель, Креативне фарбування, Озонотерапія',
      1,
      1,
      '#8E24AA',
      '@bimchik.ua',
      5
    ).lastInsertRowid;

    const gDaryna = insertGroomer.run(
      'daryna',
      'Дарина',
      'master',
      'Майстер грумінгу · Коти та великі породи',
      'Спокійна та впевнена робота з великими породами (хаскі, самоїд, голден ретривер) та акуратний вичес котиків.',
      'Самоїд, Коргі, Котики, Лабрадор, Вичісування',
      1,
      1,
      '#0288D1',
      '@bimchik.ua',
      6
    ).lastInsertRowid;

    // 3. Users (Admin + Groomers)
    const insertUser = db.prepare(`
      INSERT INTO users (username, password_hash, role, display_name, groomer_id)
      VALUES (?, ?, ?, ?, ?)
    `);

    insertUser.run('admin', hashPassword('bimchik2026'), 'admin', 'Адміністратор BIMCHIK', null);
    insertUser.run('marina', hashPassword('1234'), 'groomer', 'Марина Семенова', gMarina);
    insertUser.run('viktoria', hashPassword('1234'), 'groomer', 'Вікторія', gViktoria);
    insertUser.run('kateryna', hashPassword('1234'), 'groomer', 'Катерина', gKateryna);
    insertUser.run('alina', hashPassword('1234'), 'groomer', 'Аліна', gAlina);
    insertUser.run('sofia', hashPassword('1234'), 'groomer', 'Софія', gSofia);
    insertUser.run('daryna', hashPassword('1234'), 'groomer', 'Дарина', gDaryna);

    // 4. Weekly schedules across 2 salons (0=Sun, 1=Mon..5=Fri 10:00-18:00 [600..1080], 6=Sat 11:00-17:00 [660..1020])
    const insertSched = db.prepare(`
      INSERT INTO groomer_schedules (groomer_id, day_of_week, salon_id, is_working, start_min, end_min)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const scheduleMatrix = [
      // Марина: Пн/Ср/Пт Вернадського, Вт/Чт Воскресенська, Сб/Нд вихідні
      [gMarina, [
        [0, s1, 0, 600, 1080],
        [1, s1, 1, 600, 1080],
        [2, s2, 1, 600, 1080],
        [3, s1, 1, 600, 1080],
        [4, s2, 1, 600, 1080],
        [5, s1, 1, 600, 1080],
        [6, s1, 0, 660, 1020],
      ]],
      // Вікторія: Пн-Пт + Сб Вернадського (котики + собаки)
      [gViktoria, [
        [0, s1, 0, 600, 1080],
        [1, s1, 1, 600, 1080],
        [2, s1, 1, 600, 1080],
        [3, s1, 1, 600, 1080],
        [4, s1, 1, 600, 1080],
        [5, s1, 1, 600, 1080],
        [6, s1, 1, 660, 1020],
      ]],
      // Катерина: Пн/Вт/Чт/Пт Вернадського, Сб Воскресенська
      [gKateryna, [
        [0, s1, 0, 600, 1080],
        [1, s1, 1, 600, 1080],
        [2, s1, 1, 600, 1080],
        [3, s1, 0, 600, 1080],
        [4, s1, 1, 600, 1080],
        [5, s1, 1, 600, 1080],
        [6, s2, 1, 660, 1020],
      ]],
      // Аліна: Вт-Сб Вернадського
      [gAlina, [
        [0, s1, 0, 600, 1080],
        [1, s1, 0, 600, 1080],
        [2, s1, 1, 600, 1080],
        [3, s1, 1, 600, 1080],
        [4, s1, 1, 600, 1080],
        [5, s1, 1, 600, 1080],
        [6, s1, 1, 660, 1020],
      ]],
      // Софія: Пн-Сб Воскресенська
      [gSofia, [
        [0, s2, 0, 600, 1080],
        [1, s2, 1, 600, 1080],
        [2, s2, 1, 600, 1080],
        [3, s2, 1, 600, 1080],
        [4, s2, 1, 600, 1080],
        [5, s2, 1, 600, 1080],
        [6, s2, 1, 660, 1020],
      ]],
      // Дарина: Пн/Ср/Чт/Пт/Сб Воскресенська
      [gDaryna, [
        [0, s2, 0, 600, 1080],
        [1, s2, 1, 600, 1080],
        [2, s2, 0, 600, 1080],
        [3, s2, 1, 600, 1080],
        [4, s2, 1, 600, 1080],
        [5, s2, 1, 600, 1080],
        [6, s2, 1, 660, 1020],
      ]],
    ];

    for (const [gid, days] of scheduleMatrix) {
      for (const [dow, salonId, isWorking, startMin, endMin] of days) {
        insertSched.run(gid, dow, salonId, isWorking, startMin, endMin);
      }
    }

    // 5. Full authentic Instagram PRICE LIST (all 5 highlight pages!)
    const insertService = db.prepare(`
      INSERT INTO services (
        category, subcategory, pet_type, breed_name, weight_label, description,
        price_hygiene, price_master, price_senior, price_top, price_trimming,
        price_min, price_max, is_from_price, is_addon, duration_min, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let ord = 1;

    // 5A. Повний комплекс + Гігієна (Screenshot 213118 + top of 213120)
    const dogComplexDesc = 'Купання, сушка, гігієнічна стрижка, підрізання і підпилювання кігтів, тримінг і чистка вушок, модельна стрижка';
    const dogComplexRows = [
      ['Йорк', 'до 4 кг', 850, 1050, 1150, 1200, null, 0, 120],
      ['Йорк', '4 кг +', 900, 1100, 1200, 1250, null, 0, 120],
      ['Бівер Йорк', 'до 4 кг', 850, 1100, 1200, 1300, null, 0, 120],
      ['Бівер Йорк', '4 кг +', 950, 1200, 1300, 1400, null, 0, 120],
      ['Мальтезе', 'до 4 кг', 900, 1200, 1250, 1300, null, 0, 120],
      ['Мальтезе', '4 кг +', 950, 1300, 1350, 1400, null, 0, 120],
      ['Ши-тцу', 'до 4 кг', 1000, 1200, 1300, 1400, null, 0, 120],
      ['Ши-тцу', '4 кг +', 1100, 1250, 1350, 1450, null, 0, 120],
      ['Лхаса-Апсо', '', 1100, 1200, 1300, 1400, null, 0, 120],
      ['Той Пудель', '', 1000, 1200, 1350, 1400, null, 0, 120],
      ['Пудель', '4–8 кг', 1100, 1300, 1400, 1500, null, 0, 120],
      ['Пудель', '8 кг +', 1200, 1450, 1500, 1650, null, 1, 150],
      ['Мальтіпу', 'до 4 кг', 1000, 1200, 1300, 1400, null, 0, 120],
      ['Мальтіпу', '4–8 кг', 1100, 1300, 1350, 1450, null, 0, 120],
      ['Бішон Фрізе', '', 1100, 1250, 1350, 1400, null, 1, 120],
      ['Шпіц', 'до 4 кг', 1000, 1100, 1200, 1300, null, 0, 120],
      ['Шпіц', '4 кг +', 1100, 1200, 1300, 1400, null, 0, 120],
      ['Японський Шпіц', '', 1200, 1300, 1400, 0, null, 0, 120],
      ['Перший грумінг (гігієнічний)', 'цуценята до 5 міс.', null, 800, 850, 900, null, 0, 90],
      ['Кавалер Кінг Чарльз', '', 950, 1200, null, null, 1600, 0, 120],
      ['Кокер Спаніель', '', 1000, 1300, null, null, 1800, 0, 120],
    ];

    for (const [breed, weight, hyg, m, s, t, pmax, isFrom, dur] of dogComplexRows) {
      insertService.run(
        'dog_complex',
        'Повний комплекс',
        'dog',
        breed,
        weight,
        dogComplexDesc,
        hyg,
        m,
        s,
        t,
        null,
        m,
        pmax,
        isFrom,
        0,
        dur,
        ord++
      );
    }

    // 5B. Повний комплекс (вичісування / експрес-линька) — Screenshot 213113
    const deshedDesc = 'Купання, сушка, гігієнічний догляд, підрізання і підпилювання кігтів, чистка вушок, експрес-линька, стрижка';
    const dogDeshedRows = [
      ["Той тер'єр / Чіхуахуа", '', 800, 900, 90],
      ['Чіхуахуа (стрижка машинкою)', '', 950, null, 90],
      ['Такса / Такса Флаффі', '', 900, 1100, 90],
      ['Пікінес / Папільйон', '', 1000, 1200, 120],
      ['Пікінес (стрижка машинкою)', '', 1200, null, 120],
      ["Джек Рассел / Фокстер'єр (гладкі)", '', 1000, null, 90],
      ['Мопс', '', 1000, 1100, 90],
      ['Французький бульдог', '', 1000, 1200, 90],
      ['Бігль', '', 1200, 1400, 120],
      ['Коргі / Коргі Флаффі', '', 1300, 1400, 120],
      ['Доберман', '', 1500, 2000, 120],
      ['Німецький боксер', '', 1500, 1700, 120],
      ["Бультер'єр (міні / стандарт)", '', 1200, 1500, 120],
      ['Англійський бульдог', '', 1300, 1400, 120],
      ['Стафф', '', 1300, 1800, 120],
      ['Коллі / Бордер-Коллі', '', 1700, 2000, 150],
      ['Самоїд / Маламут', '', 2000, 3500, 180],
      ['Шиба Іну', '', 1100, 1200, 120],
      ['Акіта Іну / Хаскі', '', 1800, 2500, 150],
      ['Акіта Американська', '', 1800, 2500, 150],
      ['Лабрадор', '', 1600, null, 120],
      ['Голден Ретривер', '', 1800, 2300, 150],
      ['Вівчарка', '', 1800, 2300, 150],
    ];

    for (const [breed, weight, pmin, pmax, dur] of dogDeshedRows) {
      insertService.run(
        'dog_deshed',
        'Вичісування',
        'dog',
        breed,
        weight,
        deshedDesc,
        null,
        pmin,
        null,
        null,
        null,
        pmin,
        pmax,
        0,
        0,
        dur,
        ord++
      );
    }

    // 5C. Жорсткошерсті породи (Стрижка / Тримінг) — Screenshot 213120
    const wireDesc = 'Професійна стрижка або ручний тримінг жорсткошерстих порід із купанням, сушкою та гігієною';
    const dogWireRows = [
      ["Джек-Рассел-тер'єр", 1000, 1400, 0, 120],
      ["Вест-Хайленд-тер'єр", 1300, 1700, 0, 120],
      ['Цвергшнауцер', 1200, 1600, 0, 120],
      ["Скотч-тер'єр", 1300, 1600, 0, 120],
      ["Фокстер'єр", 1350, 2000, 0, 120],
      ['Міттельшнауцер', 1450, 2100, 0, 150],
      ["Ердель-тер'єр", 1500, 3000, 0, 150],
      ['Різеншнауцер', 1400, 3100, 1, 150],
    ];

    for (const [breed, cut, trim, isFrom, dur] of dogWireRows) {
      insertService.run(
        'dog_wire',
        'Жорсткошерсті породи',
        'dog',
        breed,
        '',
        wireDesc,
        null,
        cut,
        null,
        null,
        trim,
        cut,
        null,
        isFrom,
        0,
        dur,
        ord++
      );
    }

    // 5D. Грумінг для котів — Screenshot 213125
    const catDesc = 'Вичісування, знежирення шерсті, купання, сушка, гігієнічний догляд, підрізання кігтів, чистка вушок, повторне вичісування. Для малюків до 4 місяців діє знижка 20% (узгоджується з майстром).';
    const catRows = [
      ['Короткошерсті котики', 'до 5 кг', 750, 1100, 1200, 120],
      ['Короткошерсті котики', 'від 5 кг', 800, 1200, 1300, 120],
      ['Середньошерсті котики', 'до 5 кг', 800, 1150, 1250, 120],
      ['Середньошерсті котики', 'від 5 кг', 850, 1250, 1350, 120],
      ['Довгошерсті котики', 'до 5 кг', 900, 1200, 1300, 120],
      ['Довгошерсті котики', 'від 5 кг', 950, 1300, 1400, 150],
      ['Мейнкун', '', 1000, 1350, 1450, 150],
      ['Девон рекс', '', null, 900, 950, 90],
    ];

    for (const [breed, weight, comb, m, top, dur] of catRows) {
      insertService.run(
        'cat',
        'Грумінг для котів',
        'cat',
        breed,
        weight,
        catDesc,
        comb,
        m,
        null,
        top,
        null,
        comb || m,
        null,
        0,
        0,
        dur,
        ord++
      );
    }

    // 5E. Додаткові послуги, Фарбування та Озонотерапія — Screenshot 213128
    const extraRows = [
      ['Додаткові послуги', 'any', 'Підрізання кігтів', 'мала порода', 'Акуратне підрізання та підпилювання кігтів без стресу', 200, null, 0, 0, 30],
      ['Додаткові послуги', 'any', 'Підрізання кігтів', 'велика порода', 'Акуратне підрізання та підпилювання кігтів', 250, null, 0, 0, 30],
      ['Додаткові послуги', 'dog', 'Гігієнічна чистка зубів', 'окремо або до комплексу', 'Освіження дихання та видалення мʼякого нальоту', 150, null, 0, 1, 15],
      ['Додаткові послуги', 'dog', 'Купання без додаткових процедур', 'до 4 кг / 4–8 кг / 8+', 'Професійний шампунь, маска за типом шерсті та сушка феном', 800, 1100, 1, 0, 60],
      ['Фарбування', 'dog', 'Фарбування хвостика', '', 'Безпечна професійна фарба для тварин', 200, null, 0, 1, 15],
      ['Фарбування', 'dog', 'Фарбування вушок', '', 'Безпечна професійна фарба для тварин', 200, null, 0, 1, 15],
      ['Фарбування', 'dog', 'Фарбування хвостика + вушка', '', 'Стильний яскравий образ безпечними барвниками', 300, null, 0, 1, 30],
      ['Фарбування', 'dog', 'Креативне фарбування', '', 'Індивідуальний креативний образ від майстра', 700, null, 1, 0, 60],
      ['Озонотерапія', 'dog', 'Озонова ванна (SPA)', '+ до будь-якого комплексу', 'Допомагає при сухій шкірі, лупі, алергічному випадінні шерсті, дерматиті та ослабленому імунітеті', 350, null, 0, 1, 30],
      ['Озонотерапія', 'dog', 'Комплекс лікування / профілактики алопеції у шпіца', '', 'Спеціалізована SPA-програма з озонотерапією та відновлювальними масками для шпіців', 1350, null, 0, 0, 120],
    ];

    for (const [sub, petType, name, weight, desc, pmin, pmax, isFrom, isAddon, dur] of extraRows) {
      insertService.run(
        'extra',
        sub,
        petType,
        name,
        weight,
        desc,
        null,
        pmin,
        null,
        null,
        null,
        pmin,
        pmax,
        isFrom,
        isAddon,
        dur,
        ord++
      );
    }

    // 6. Seed realistic upcoming bookings across today and next 3 working days (respecting schedules)
    const { date: today } = getKyivNow();
    const workingDates = [];
    for (let i = 0; i < 10 && workingDates.length < 4; i++) {
      const d = addDays(today, i);
      if (getDayOfWeek(d) !== 0) workingDates.push(d);
    }

    const findServiceId = (breed, weight = '') => {
      const r = db
        .prepare('SELECT id FROM services WHERE breed_name = ? AND weight_label = ? LIMIT 1')
        .get(breed, weight);
      return r ? r.id : null;
    };

    const insertBooking = db.prepare(`
      INSERT INTO bookings (
        booking_code, salon_id, groomer_id, date, start_min, end_min,
        pet_type, pet_name, breed_name, pet_weight, service_id, service_mode,
        service_title, addons_json, is_kitten, has_mats, total_price, price_display,
        duration_min, client_name, client_phone, client_instagram, client_notes, groomer_notes, status, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const d0 = workingDates[0];
    const d1 = workingDates[1];
    const d2 = workingDates[2];

    const seedBookings = [
      // Day 0 — Вернадського, 10
      ['BM-2601', s1, gViktoria, d0, 600, 720, 'dog', 'Барні', 'Йорк', 'до 4 кг', findServiceId('Йорк', 'до 4 кг'), 'complex', 'Повний комплекс · Йорк (до 4 кг)', '[]', 0, 0, 1200, '1200 грн', 120, 'Альона Кучугурна', '+380971122334', '@alena.barney', 'Як завжди, акуратна кругла мордочка', 'Спокійний хлопчик, любить смаколики після сушки', 'confirmed', 'client'],
      ['BM-2602', s1, gViktoria, d0, 780, 900, 'cat', 'Луна', 'Короткошерсті котики', 'до 5 кг', findServiceId('Короткошерсті котики', 'до 5 кг'), 'complex', 'Повний комплекс · Короткошерсті котики (до 5 кг)', '[]', 0, 0, 1200, '1200 грн', 120, 'Олена Даниленко', '+380672233445', '@olena.luna.cat', 'Наша киця до Вікторії, як завжди без стресу', 'Під час вичісування майже засинає, любить погладжування за вушком', 'confirmed', 'client'],
      ['BM-2603', s1, gKateryna, d0, 660, 810, 'dog', 'Арчі', 'Ши-тцу', '4 кг +', findServiceId('Ши-тцу', '4 кг +'), 'complex', 'Повний комплекс · Ши-тцу (4 кг +)', JSON.stringify([{ title: 'Озонова ванна (SPA)', price: 350 }]), 0, 1, 1700, '1700 грн', 150, 'Єва Єлізарова', '+380503344556', '@eva.archi', 'Трохи є ковтунчики за вушками, хочемо озонову ванну', 'Обережно розбирати за вушками, додати кондиціонер', 'confirmed', 'client'],
      ['BM-2604', s1, gAlina, d0, 630, 750, 'dog', 'Укроп', 'Шпіц', 'до 4 кг', findServiceId('Шпіц', 'до 4 кг'), 'complex', 'Повний комплекс · Шпіц (до 4 кг)', '[]', 0, 0, 1100, '1100 грн', 120, 'Дмитро К.', '+380634455667', '', 'Округла форма, без короткої стрижки машинкою', 'Чудово переносить компресор, постійний гість з 2023 року', 'confirmed', 'client'],
      // Day 0 — Воскресенська, 46
      ['BM-2605', s2, gSofia, d0, 600, 720, 'dog', 'Коко', 'Мальтіпу', 'до 4 кг', findServiceId('Мальтіпу', 'до 4 кг'), 'complex', 'Повний комплекс · Мальтіпу (до 4 кг)', JSON.stringify([{ title: 'Гігієнічна чистка зубів', price: 150 }]), 0, 0, 1450, '1450 грн', 120, 'Віталія Максименко', '+380965566778', '@vitalia.koko', 'Плюшева мордочка teddy bear + чистка зубів', 'Дуже активна перші 5 хв, потім стоїть ідеально', 'confirmed', 'client'],
      ['BM-2606', s2, gSofia, d0, 780, 900, 'dog', 'Тедді', 'Той Пудель', '', findServiceId('Той Пудель', ''), 'complex', 'Повний комплекс · Той Пудель', '[]', 0, 0, 1350, '1350 грн', 120, 'Ірина Савченко', '+380986677889', '@iryna.teddy', 'Азійський стиль, лапки-стовпчики', '', 'pending', 'client'],
      ['BM-2607', s2, gDaryna, d0, 660, 780, 'dog', 'Марсель', 'Коргі / Коргі Флаффі', '', findServiceId('Коргі / Коргі Флаффі', ''), 'complex', 'Вичісування · Коргі / Коргі Флаффі', '[]', 0, 0, 1300, '1300–1400 грн', 120, 'Максим Бондар', '+380667788990', '', 'Сильна сезонна линька, прошу гарно вичесати штанці', '', 'confirmed', 'admin'],
      // Day 1
      ['BM-2608', s1, gMarina, d1, 660, 780, 'dog', 'Бонні', 'Мальтіпу', 'до 4 кг', findServiceId('Мальтіпу', 'до 4 кг'), 'complex', 'Повний комплекс · Мальтіпу (до 4 кг)', '[]', 0, 0, 1400, '1400 грн', 120, 'Анна Кравченко', '+380978899001', '@anna.bonnie', 'Запис до Марини на модельну стрижку', '', 'confirmed', 'client'],
      ['BM-2609', s1, gViktoria, d1, 600, 750, 'cat', 'Сімба', 'Мейнкун', '', findServiceId('Мейнкун', ''), 'complex', 'Повний комплекс · Мейнкун', '[]', 0, 1, 1450, '1450 грн', 150, 'Олександр Мельник', '+380679900112', '@alex.simba', 'Великий лагідний мейнкун 7.5 кг', '', 'pending', 'client'],
      ['BM-2610', s2, gSofia, d1, 720, 840, 'dog', 'Луї', 'Бішон Фрізе', '', findServiceId('Бішон Фрізе', ''), 'complex', 'Повний комплекс · Бішон Фрізе', JSON.stringify([{ title: 'Озонова ванна (SPA)', price: 350 }]), 0, 0, 1700, 'від 1700 грн', 150, 'Наталія Поліщук', '+380951020304', '', 'Хочемо зберегти обʼємну круглу голову', '', 'confirmed', 'client'],
      // Day 2
      ['BM-2611', s1, gKateryna, d2, 660, 810, 'dog', 'Чарлі', 'Цвергшнауцер', '', findServiceId('Цвергшнауцер', ''), 'trimming', 'Тримінг · Цвергшнауцер', '[]', 0, 0, 1600, '1600 грн', 150, 'Сергій Коваленко', '+380502030405', '@sergii.charlie', 'Плановий тримінг спинки та боків', '', 'confirmed', 'client'],
    ];

    for (const row of seedBookings) {
      // Only seed booking if groomer actually works on that date & salon; adjust salon to match shift if needed
      const [code, salonId, gid, dateStr, startMin, endMin] = row;
      const dow = getDayOfWeek(dateStr);
      const shift = db
        .prepare('SELECT salon_id, is_working, start_min, end_min FROM groomer_schedules WHERE groomer_id = ? AND day_of_week = ?')
        .get(gid, dow);
      if (shift && shift.is_working && startMin >= shift.start_min && endMin <= shift.end_min) {
        const adjusted = [...row];
        adjusted[1] = shift.salon_id;
        insertBooking.run(...adjusted);
      }
    }

    // 7. Seed one realistic lunch/training time block so timeline visualizes blocks too
    const insertBlock = db.prepare(`
      INSERT INTO time_blocks (groomer_id, salon_id, date, start_min, end_min, reason)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertBlock.run(gViktoria, s1, d0, 720, 780, 'Обідня перерва');
    insertBlock.run(gSofia, s2, d0, 720, 780, 'Обідня перерва');

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { initDb, DB_PATH, migrateServicesCatalog };
