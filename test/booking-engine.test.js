const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { computePriceQuote, addDays, getDayOfWeek, getKyivNow } = require('../src/slots');

let serverProc;
let mockTgServer;
let tgCalls = [];
let tmpDir;
let baseUrl;

async function req(urlPath, { method = 'GET', body, cookie, headers: extraHeaders } = {}) {
  const headers = { ...(extraHeaders || {}) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    text,
    json,
    setCookie: res.headers.getSetCookie ? res.headers.getSetCookie() : [],
  };
}

function nextWeekday(targetDow) {
  const { date: today } = getKyivNow();
  for (let i = 1; i <= 14; i++) {
    const d = addDays(today, i);
    if (getDayOfWeek(d) === targetDow) return d;
  }
  throw new Error('Could not find target weekday');
}

describe('BIMCHIK Booking Engine & API Regression Suite', () => {
  before(async () => {
    // Local mock Telegram Bot API server
    mockTgServer = http.createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => (raw += chunk));
      request.on('end', () => {
        let payload = {};
        try {
          payload = raw ? JSON.parse(raw) : {};
        } catch {}
        const match = /^\/bot([^/]+)\/([^/?]+)/.exec(request.url || '');
        const token = match ? match[1] : '';
        const method = match ? match[2] : '';
        tgCalls.push({ token, method, payload });

        response.setHeader('Content-Type', 'application/json');
        if (token === 'invalid-token') {
          response.statusCode = 401;
          return response.end(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }));
        }
        if (method === 'getMe') {
          return response.end(
            JSON.stringify({ ok: true, result: { id: 1001, is_bot: true, first_name: 'BIMCHIK Bot', username: 'bimchik_test_bot' } })
          );
        }
        if (method === 'sendMessage') {
          return response.end(
            JSON.stringify({ ok: true, result: { message_id: 500 + tgCalls.length, chat: { id: Number(payload.chat_id) } } })
          );
        }
        return response.end(JSON.stringify({ ok: true, result: true }));
      });
    });

    await new Promise((resolve) => mockTgServer.listen(0, '127.0.0.1', resolve));
    const tgPort = mockTgServer.address().port;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimchik-test-'));
    const port = 3460 + Math.floor(Math.random() * 200);
    baseUrl = `http://127.0.0.1:${port}`;
    serverProc = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: {
        ...process.env,
        PORT: String(port),
        DATA_DIR: tmpDir,
        SESSION_SECRET: 'test-secret-123',
        TELEGRAM_API_BASE: `http://127.0.0.1:${tgPort}`,
        BIMCHIK_DISABLE_RATE_LIMIT: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) return;
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error('Server failed to start within timeout');
  });

  after(() => {
    if (serverProc) serverProc.kill('SIGTERM');
    if (mockTgServer) mockTgServer.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves health, bootstrap, pages, favicon, robots.txt, and sitemap.xml', async () => {
    const health = await req('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.salons, 2);

    const boot = await req('/api/bootstrap');
    assert.equal(boot.status, 200);
    assert.equal(boot.json.salons.length, 2);
    assert.equal(boot.json.groomers.length, 6);
    assert.ok(boot.json.services.length >= 70);

    // Retired extra services must not appear in bootstrap services or addons, while ear coloring stays
    const serviceNames = boot.json.services.map((s) => s.breed_name);
    assert.ok(!serviceNames.includes('Чистка вушок'));
    assert.ok(!serviceNames.includes('Чистка + тримінг вушок'));
    assert.ok(serviceNames.includes('Фарбування вушок'));

    for (const p of [
      '/',
      '/school',
      '/groomer',
      '/admin',
      '/favicon.svg',
      '/robots.txt',
      '/sitemap.xml',
      '/images/logo-head.png',
      '/images/logo-wordmark.png',
    ]) {
      const r = await req(p);
      assert.equal(r.status, 200, `Expected 200 for ${p}`);
    }

    const homeRes = await req('/');
    assert.ok(homeRes.text.includes('Марини Швець'));
    assert.ok(!homeRes.text.includes('Марини Семенової'));
    assert.ok(!homeRes.text.includes('А у філії на'));
    assert.ok(!homeRes.text.includes('hero-trust-strip'));
    assert.ok(!homeRes.text.includes('btn-hero-quick-slot'));
    assert.ok(homeRes.text.includes('Детальніше про курс'));
    assert.ok(homeRes.text.includes('href="/school"'));
    assert.ok(homeRes.text.includes('Для малюків до 4 місяців'));
    assert.ok(homeRes.text.includes('20%'));

    const schoolRes = await req('/school');
    assert.ok(schoolRes.text.includes('Експрес курс'));
    assert.ok(schoolRes.text.includes('Розширений курс'));
    assert.ok(schoolRes.text.includes('Молодший майстер'));
    assert.ok(schoolRes.text.includes('80 годин'));
    assert.ok(schoolRes.text.includes('https://www.instagram.com/semenovaa.m'));
    assert.ok(schoolRes.text.includes('tel:+380660504822'));
  });

  it('marks Sunday closed and filters cat-only groomers properly', async () => {
    const sunday = nextWeekday(0);
    const sunSlots = await req(`/api/availability/slots?salonId=1&date=${sunday}&durationMin=120&petType=dog`);
    assert.equal(sunSlots.status, 200);
    assert.equal(sunSlots.json.workingGroomers.length, 0);
    assert.equal(sunSlots.json.slots.length, 0);

    const tuesday = nextWeekday(2);
    const catSlots = await req(`/api/availability/slots?salonId=1&date=${tuesday}&durationMin=120&petType=cat`);
    assert.equal(catSlots.status, 200);
    assert.ok(catSlots.json.workingGroomers.length >= 1);
    const boot = await req('/api/bootstrap');
    const groomersById = new Map(boot.json.groomers.map((g) => [g.id, g]));
    for (const wg of catSlots.json.workingGroomers) {
      assert.equal(groomersById.get(wg.id).handles_cats, 1, `Groomer ${wg.name} must handle cats`);
    }
  });

  it('excludes top-tier groomers when service.price_top === 0 (Японський Шпіц)', async () => {
    const boot = await req('/api/bootstrap');
    const jpSpitz = boot.json.services.find((s) => s.breed_name === 'Японський Шпіц');
    assert.ok(jpSpitz, 'Японський Шпіц service should exist');
    assert.equal(jpSpitz.price_top, 0);

    const wednesday = nextWeekday(3);
    const res = await req(
      `/api/availability/slots?salonId=1&date=${wednesday}&durationMin=120&petType=dog&serviceId=${jpSpitz.id}`
    );
    assert.equal(res.status, 200);
    assert.ok(res.json.workingGroomers.length >= 1);
    for (const g of res.json.workingGroomers) {
      assert.notEqual(g.tier, 'top', 'Top-tier groomer should be excluded for Японський Шпіц');
    }
  });

  it('creates booking, blocks double-booking (409), supports lookup + .ics + cancel freeing slot', async () => {
    const boot = await req('/api/bootstrap');
    const york = boot.json.services.find((s) => s.breed_name === 'Йорк' && s.weight_label === 'до 4 кг');
    const ozone = boot.json.addons.find((a) => a.breed_name.includes('Озонова'));
    const alina = boot.json.groomers.find((g) => g.slug === 'alina');
    const wednesday = nextWeekday(3);

    const createRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: wednesday,
        startMin: 600,
        petType: 'dog',
        petName: 'Тотошка',
        breedName: york.breed_name,
        serviceId: york.id,
        serviceMode: 'complex',
        addonIds: [ozone.id],
        clientName: 'Тестова Клієнтка',
        clientPhone: '0971234567',
      },
    });
    assert.equal(createRes.status, 201);
    const bk = createRes.json.booking;
    assert.match(bk.booking_code, /^BM-\d+$/);
    assert.equal(bk.client_phone, '+380971234567');
    assert.equal(bk.total_price, 1050 + 350);
    assert.equal(bk.duration_min, 150);

    // Non-fixed slot time (e.g. 11:00 = 660) must be rejected with 400
    const badTimeRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: wednesday,
        startMin: 660,
        petType: 'dog',
        serviceId: york.id,
        clientName: 'Невалідний Час',
        clientPhone: '+380979998800',
      },
    });
    assert.equal(badTimeRes.status, 400);

    // Availability for Alina on Wednesday must expose ONLY 10:00 (busy), 12:30 (free), 15:00 (free)
    const alinaSlots = await req(
      `/api/availability/slots?salonId=1&date=${wednesday}&durationMin=120&petType=dog&groomerId=${alina.id}`
    );
    assert.equal(alinaSlots.status, 200);
    assert.deepEqual(
      alinaSlots.json.slots.map((s) => s.time),
      ['10:00', '12:30', '15:00']
    );
    assert.equal(alinaSlots.json.slots[0].available, false, '10:00 should be busy after booking');
    assert.equal(alinaSlots.json.slots[1].available, true, '12:30 should stay free');
    assert.equal(alinaSlots.json.slots[2].available, true, '15:00 should stay free');

    // Saturday working master also exposes all 3 fixed slots: 10:00, 12:30, 15:00
    const saturday = nextWeekday(6);
    const satSlots = await req(`/api/availability/slots?salonId=1&date=${saturday}&durationMin=120&petType=dog`);
    assert.equal(satSlots.status, 200);
    assert.deepEqual(
      satSlots.json.slots.map((s) => s.time),
      ['10:00', '12:30', '15:00']
    );

    // Same fixed slot for the same groomer must return 409 Conflict
    const conflictRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: wednesday,
        startMin: 600,
        petType: 'dog',
        serviceId: york.id,
        clientName: 'Другий Клієнт',
        clientPhone: '+380979998877',
      },
    });
    assert.equal(conflictRes.status, 409);

    // Lookup by code alone (without phone/token) must be rejected (400)
    const byCodeNoPhone = await req(`/api/bookings/lookup?q=${bk.booking_code}`);
    assert.equal(byCodeNoPhone.status, 400);

    // Lookup by code + phone & by phone alone
    const byCode = await req(`/api/bookings/lookup?q=${bk.booking_code}&phone=0971234567`);
    assert.equal(byCode.status, 200);
    assert.equal(byCode.json.bookings.length, 1);
    assert.equal(byCode.json.bookings[0].booking_code, bk.booking_code);
    assert.equal(byCode.json.bookings[0].groomer_notes, undefined, 'groomer_notes must never leak publicly');
    assert.ok(byCode.json.bookings[0].manage_token, 'manage_token must be returned to verified owner');

    const byPhone = await req('/api/bookings/lookup?q=0971234567');
    assert.equal(byPhone.status, 200);
    assert.ok(byPhone.json.bookings.some((x) => x.booking_code === bk.booking_code));

    // Calendar .ics export requires token or phone
    const icsDenied = await req(`/api/bookings/${bk.booking_code}/calendar.ics`);
    assert.equal(icsDenied.status, 403);
    const ics = await req(`/api/bookings/${bk.booking_code}/calendar.ics?token=${encodeURIComponent(bk.manage_token)}`);
    assert.equal(ics.status, 200);
    assert.match(ics.text, /BEGIN:VCALENDAR/);
    assert.match(ics.text, /TZID=Europe\/Kyiv/);
    assert.match(ics.text, new RegExp(bk.booking_code));

    // Cancel without phone/token must be rejected (403); with matching phone frees the slot
    const cancelDenied = await req(`/api/bookings/${bk.booking_code}/cancel`, { method: 'POST' });
    assert.equal(cancelDenied.status, 403);
    const cancelRes = await req(`/api/bookings/${bk.booking_code}/cancel`, {
      method: 'POST',
      body: { phone: '0971234567' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.ok, true);

    const rebookRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: wednesday,
        startMin: 600,
        petType: 'dog',
        serviceId: york.id,
        clientName: 'Повторний Клієнт',
        clientPhone: '+380971112233',
      },
    });
    assert.equal(rebookRes.status, 201);
  });

  it('enforces RBAC isolation across public, groomer, and admin routes', async () => {
    // Unauthenticated
    assert.equal((await req('/api/admin/overview')).status, 401);
    assert.equal((await req('/api/groomer/day')).status, 401);

    // Groomer login
    const gLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'viktoria', password: '1234' },
    });
    assert.equal(gLogin.status, 200);
    const gCookie = gLogin.setCookie[0].split(';')[0];

    assert.equal((await req('/api/groomer/day', { cookie: gCookie })).status, 200);
    assert.equal((await req('/api/admin/overview', { cookie: gCookie })).status, 403);

    // Admin login
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    const ov = await req('/api/admin/overview', { cookie: aCookie });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.salons.length, 2);
  });

  it('computes accurate price quotes including baby -20% discount and trimming mode', () => {
    const catQuote = computePriceQuote(
      { category: 'cat', price_hygiene: 750, price_master: 1100, price_top: 1200, duration_min: 120 },
      { mode: 'complex', tier: 'top', isKitten: true }
    );
    assert.equal(catQuote.totalPrice, 960);
    assert.equal(catQuote.display, '960 грн');

    const wireQuote = computePriceQuote(
      { category: 'dog_wire', price_master: 1200, price_trimming: 1600, duration_min: 120 },
      { mode: 'trimming', tier: 'master' }
    );
    assert.equal(wireQuote.totalPrice, 1600);
    assert.equal(wireQuote.durationMin, 150);
  });

  it('serves Google-Calendar Day & Week ranges with 2-salon strips and distinct groomer colors', async () => {
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    const monday = nextWeekday(1);
    const weekRes = await req(`/api/admin/calendar?startDate=${monday}&days=7`, { cookie: aCookie });
    assert.equal(weekRes.status, 200);
    assert.equal(weekRes.json.days.length, 7);
    assert.equal(weekRes.json.salons.length, 2);

    // Every seeded groomer has a distinct color
    const colors = new Set(weekRes.json.groomers.map((g) => g.avatar_color.toUpperCase()));
    assert.equal(colors.size, weekRes.json.groomers.length);

    // Both salon 1 and salon 2 have shift arrays on Monday
    const monData = weekRes.json.days[0];
    const [s1, s2] = weekRes.json.salons;
    assert.ok(monData.salonShifts[s1.id].length >= 1, 'Salon 1 should have shifts on Monday');
    assert.ok(monData.salonShifts[s2.id].length >= 1, 'Salon 2 should have shifts on Monday');

    // Admin can customize a groomer's slot color
    const gid = weekRes.json.groomers[0].id;
    const patchRes = await req(`/api/admin/groomers/${gid}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: { avatar_color: '#D81B60' },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.json.avatar_color, '#D81B60');
  });

  it('serves monthly schedule & payroll sheet with 4 rows/day, auto-pulled past/today breeds, +2 month cap, and 1-15 / 16-end / total sums', async () => {
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    const sheetRes = await req('/api/admin/monthly-sheet', { cookie: aCookie });
    assert.equal(sheetRes.status, 200);
    const sheet = sheetRes.json;
    assert.equal(sheet.days.length, sheet.daysInMonth);
    assert.equal(sheet.quickMonths.length, 3);
    assert.equal(sheet.quickMonths[0], sheet.currentMonth);
    assert.equal(sheet.quickMonths[2], sheet.maxMonth);

    // Every day has 4 rows per groomer, and salaries start empty (null)
    const g0 = sheet.groomers[0];
    for (const d of sheet.days) {
      const gDay = d.groomers[g0.id];
      assert.equal(gDay.rows.length, 4);
      for (const r of gDay.rows) {
        assert.equal(r.salary, null);
      }
    }

    // Requesting far-future month (> +2 months) is clamped to maxMonth
    const farFuture = await req('/api/admin/monthly-sheet?month=2035-12', { cookie: aCookie });
    assert.equal(farFuture.status, 200);
    assert.equal(farFuture.json.month, sheet.maxMonth);

    // Create a booking for today and verify its breed auto-pulls while salary stays empty
    const today = sheet.today;
    const bkToday = await req('/api/admin/bookings', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: g0.id,
        date: today,
        startTime: '10:00',
        durationMin: 90,
        breedName: 'Коргі',
        petName: 'Рекс',
        totalPrice: 1350,
        clientName: 'Тест Таблиці',
        clientPhone: '+380970001122',
        force: true,
      },
    });
    assert.equal(bkToday.status, 201);

    // Create a future booking (+1 month day 10) and verify it does NOT auto-pull into future month
    const nextMonth = sheet.quickMonths[1];
    const futureDate = `${nextMonth}-10`;
    const bkFuture = await req('/api/admin/bookings', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: g0.id,
        date: futureDate,
        startTime: '11:00',
        durationMin: 90,
        breedName: 'Мальтіпу',
        petName: 'Луна',
        totalPrice: 1400,
        clientName: 'Майбутній Клієнт',
        clientPhone: '+380970003344',
        force: true,
      },
    });
    assert.equal(bkFuture.status, 201);

    const curAfter = await req(`/api/admin/monthly-sheet?month=${sheet.currentMonth}`, { cookie: aCookie });
    const todayObj = curAfter.json.days.find((d) => d.date === today);
    const todayRows = todayObj.groomers[g0.id].rows;
    assert.ok(
      todayRows.some((r) => r.breed.includes('Коргі') && r.isAutoBreed === true && r.salary === null),
      'Today booking breed should auto-pull while salary stays null'
    );

    const nextAfter = await req(`/api/admin/monthly-sheet?month=${nextMonth}`, { cookie: aCookie });
    const futureDayObj = nextAfter.json.days.find((d) => d.date === futureDate);
    assert.ok(
      futureDayObj.groomers[g0.id].rows.every((r) => r.breed === '' && r.salary === null),
      'Future booking should not auto-pull into future month'
    );

    // Enter manual salaries in days 1..15 and 16..end + manual breed edit on future month
    const m = nextMonth;
    assert.equal(
      (await req('/api/admin/monthly-sheet/cell', {
        method: 'PUT',
        cookie: aCookie,
        body: { groomerId: g0.id, date: `${m}-05`, slotIndex: 0, breedText: 'Йорк ручний', salary: 1200 },
      })).status,
      200
    );
    assert.equal(
      (await req('/api/admin/monthly-sheet/cell', {
        method: 'PUT',
        cookie: aCookie,
        body: { groomerId: g0.id, date: `${m}-15`, slotIndex: 2, salary: 850.5 },
      })).status,
      200
    );
    assert.equal(
      (await req('/api/admin/monthly-sheet/cell', {
        method: 'PUT',
        cookie: aCookie,
        body: { groomerId: g0.id, date: `${m}-16`, slotIndex: 1, salary: 1500 },
      })).status,
      200
    );
    assert.equal(
      (await req('/api/admin/monthly-sheet/cell', {
        method: 'PUT',
        cookie: aCookie,
        body: { groomerId: g0.id, date: `${m}-25`, slotIndex: 3, salary: 450 },
      })).status,
      200
    );

    // Invalid salary rejected with 400
    assert.equal(
      (await req('/api/admin/monthly-sheet/cell', {
        method: 'PUT',
        cookie: aCookie,
        body: { groomerId: g0.id, date: `${m}-05`, slotIndex: 1, salary: -100 },
      })).status,
      400
    );

    // Verify exact automatic totals (1-15, 16-end, full month) and manual breed persistence
    const verifyNext = await req(`/api/admin/monthly-sheet?month=${m}`, { cookie: aCookie });
    assert.equal(verifyNext.status, 200);
    const t = verifyNext.json.totals[g0.id];
    assert.equal(t.firstHalf, 2050.5);
    assert.equal(t.secondHalf, 1950);
    assert.equal(t.monthTotal, 4000.5);

    const day5Row0 = verifyNext.json.days.find((d) => d.day === 5).groomers[g0.id].rows[0];
    assert.equal(day5Row0.breed, 'Йорк ручний');
    assert.equal(day5Row0.isAutoBreed, false);
    assert.equal(day5Row0.salary, 1200);
  });

  it('serves personal groomer monthly sheet strictly scoped to logged-in groomer and synced 1-to-1 with admin', async () => {
    const gLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'viktoria', password: '1234' },
    });
    assert.equal(gLogin.status, 200);
    const gCookie = gLogin.setCookie[0].split(';')[0];
    const viktoriaId = gLogin.json.user.groomer_id;
    assert.ok(viktoriaId && viktoriaId !== 1, 'Viktoria should have her own groomer_id != 1');

    // Even if client passes ?groomerId=1, groomer only gets their own sheet
    const gSheetRes = await req('/api/groomer/monthly-sheet?groomerId=1', { cookie: gCookie });
    assert.equal(gSheetRes.status, 200);
    assert.equal(gSheetRes.json.groomers.length, 1);
    assert.equal(gSheetRes.json.groomers[0].id, viktoriaId);
    assert.equal(gSheetRes.json.quickMonths.length, 3);

    // Groomer edits a cell in +2 month (even if body tries to pass another groomerId, it writes strictly to viktoriaId)
    const m2 = gSheetRes.json.quickMonths[2];
    const putRes = await req('/api/groomer/monthly-sheet/cell', {
      method: 'PUT',
      cookie: gCookie,
      body: { groomerId: 1, date: `${m2}-10`, slotIndex: 0, breedText: 'Шпіц власний', salary: 950 },
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.json.cell.groomerId, viktoriaId);

    const putRes2 = await req('/api/groomer/monthly-sheet/cell', {
      method: 'PUT',
      cookie: gCookie,
      body: { date: `${m2}-20`, slotIndex: 1, salary: 1050 },
    });
    assert.equal(putRes2.status, 200);

    // Groomer sees exact totals (1-15 = 950, 16-end = 1050, month = 2000)
    const gVerify = await req(`/api/groomer/monthly-sheet?month=${m2}`, { cookie: gCookie });
    assert.equal(gVerify.status, 200);
    assert.equal(gVerify.json.totals[viktoriaId].firstHalf, 950);
    assert.equal(gVerify.json.totals[viktoriaId].secondHalf, 1050);
    assert.equal(gVerify.json.totals[viktoriaId].monthTotal, 2000);

    // Admin sees the exact same synced cell & totals for Viktoria
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    const aCookie = aLogin.setCookie[0].split(';')[0];
    const aSheet = await req(`/api/admin/monthly-sheet?month=${m2}`, { cookie: aCookie });
    assert.equal(aSheet.status, 200);
    assert.equal(aSheet.json.totals[viktoriaId].monthTotal, 2000);
    const adminDay10 = aSheet.json.days.find((d) => d.day === 10).groomers[viktoriaId].rows[0];
    assert.equal(adminDay10.breed, 'Шпіц власний');
    assert.equal(adminDay10.salary, 950);
  });

  it('enforces booking status lifecycle: pending on client submit, rejects in_progress, auto-completes past slots unless manually overridden, and normalizes Instagram', async () => {
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    const boot = await req('/api/bootstrap');
    const york = boot.json.services.find((s) => s.breed_name === 'Йорк' && s.weight_label === 'до 4 кг');
    const alina = boot.json.groomers.find((g) => g.slug === 'alina');
    const thursday = nextWeekday(4);

    // 1. Client books via website with Instagram URL -> pending + normalized @handle
    const createRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: thursday,
        startMin: 750,
        petType: 'dog',
        petName: 'Оскар',
        serviceId: york.id,
        clientName: 'Катя Тест',
        clientPhone: '+380975554433',
        clientInstagram: 'https://www.instagram.com/katya.oskar/?igsh=abc',
      },
    });
    assert.equal(createRes.status, 201);
    const bk = createRes.json.booking;
    assert.equal(bk.status, 'pending');
    assert.equal(bk.client_instagram, '@katya.oskar');

    // 2. Calendar returns it in upcomingPending and statusCounts.pending
    const cal1 = await req(`/api/admin/calendar?startDate=${thursday}&days=1`, { cookie: aCookie });
    assert.equal(cal1.status, 200);
    assert.ok(cal1.json.upcomingPending.some((p) => p.id === bk.id));
    assert.ok(cal1.json.statusCounts.pending >= 1);

    // 3. Legacy status 'in_progress' is rejected with 400
    const badStatus = await req(`/api/admin/bookings/${bk.id}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: { status: 'in_progress' },
    });
    assert.equal(badStatus.status, 400);

    // 4. Admin confirms pending booking -> confirmed, and can change manually to no_show (stays visible in calendar)
    const confirmRes = await req(`/api/admin/bookings/${bk.id}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: { status: 'confirmed' },
    });
    assert.equal(confirmRes.status, 200);
    assert.equal(confirmRes.json.booking.status, 'confirmed');
    assert.equal(confirmRes.json.booking.auto_complete_disabled, 0);

    const noShowRes = await req(`/api/admin/bookings/${bk.id}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: { status: 'no_show', client_instagram: '@katya_new' },
    });
    assert.equal(noShowRes.status, 200);
    assert.equal(noShowRes.json.booking.status, 'no_show');
    assert.equal(noShowRes.json.booking.client_instagram, '@katya_new');
    assert.equal(noShowRes.json.booking.auto_complete_disabled, 1);

    const calAfterNoShow = await req(`/api/admin/calendar?startDate=${thursday}&days=1`, { cookie: aCookie });
    const dayBk = calAfterNoShow.json.days[0].bookings.find((x) => x.id === bk.id);
    assert.ok(dayBk, 'no_show booking must stay visible on calendar');
    assert.equal(dayBk.status, 'no_show');
    assert.equal(dayBk.client_instagram, '@katya_new');

    // 5. Auto-complete: past booking with auto_complete_disabled = 0 automatically becomes 'completed'
    const yesterday = addDays(boot.json.kyivNow.date, -1);
    const pastCreate = await req('/api/admin/bookings', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: yesterday,
        startTime: '10:00',
        durationMin: 60,
        breedName: 'Шпіц',
        petName: 'Річі',
        clientName: 'Минулий Клієнт',
        clientPhone: '+380971230000',
        clientInstagram: 'richi_spitz',
        status: 'confirmed',
        force: true,
      },
    });
    assert.equal(pastCreate.status, 201);
    const pastId = pastCreate.json.booking.id;
    assert.equal(pastCreate.json.booking.client_instagram, '@richi_spitz');

    // Simulate untouched booking that was created BEFORE its end time (auto_complete_disabled = 0)
    const { DatabaseSync } = require('node:sqlite');
    const directDb = new DatabaseSync(path.join(tmpDir, 'bimchik.db'));
    directDb.prepare('UPDATE bookings SET auto_complete_disabled = 0, status = ? WHERE id = ?').run('confirmed', pastId);
    directDb.close();

    // Reading calendar automatically completes it
    const calPast = await req(`/api/admin/calendar?startDate=${yesterday}&days=1`, { cookie: aCookie });
    const autoCompleted = calPast.json.days[0].bookings.find((x) => x.id === pastId);
    assert.equal(autoCompleted.status, 'completed');

    // Manually changing that past booking to no_show sticks and is NOT overwritten on next calendar load
    const manualNoShow = await req(`/api/admin/bookings/${pastId}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: { status: 'no_show' },
    });
    assert.equal(manualNoShow.status, 200);
    assert.equal(manualNoShow.json.booking.status, 'no_show');

    const calPast2 = await req(`/api/admin/calendar?startDate=${yesterday}&days=1`, { cookie: aCookie });
    const stayedNoShow = calPast2.json.days[0].bookings.find((x) => x.id === pastId);
    assert.equal(stayedNoShow.status, 'no_show');
  });

  it('supports background calendar notes CRUD without blocking client booking slots', async () => {
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    const tuesday = nextWeekday(2);
    const slotsBefore = await req(`/api/availability/slots?salonId=1&date=${tuesday}&durationMin=120&petType=dog`);
    assert.equal(slotsBefore.status, 200);
    const timesBefore = slotsBefore.json.slots.map((s) => s.startTime);
    assert.ok(timesBefore.length > 0, 'Expected open slots on Tuesday');

    // Create a full-day background note covering 10:00..18:00
    const createNote = await req('/api/admin/notes', {
      method: 'POST',
      cookie: aCookie,
      body: {
        date: tuesday,
        startTime: '10:00',
        endTime: '18:00',
        text: 'Кур’єр привозить шампуні та косметику',
      },
    });
    assert.equal(createNote.status, 201);
    const noteId = createNote.json.note.id;
    assert.equal(createNote.json.note.start_time, '10:00');
    assert.equal(createNote.json.note.end_time, '18:00');

    // Verify note appears in admin calendar
    const calRes = await req(`/api/admin/calendar?startDate=${tuesday}&days=1`, { cookie: aCookie });
    assert.equal(calRes.status, 200);
    assert.ok(calRes.json.days[0].notes.some((n) => n.id === noteId));
    assert.ok(calRes.json.notes.some((n) => n.id === noteId));

    // Verify client availability slots are 100% UNCHANGED by background note
    const slotsAfter = await req(`/api/availability/slots?salonId=1&date=${tuesday}&durationMin=120&petType=dog`);
    assert.equal(slotsAfter.status, 200);
    assert.deepEqual(
      slotsAfter.json.slots.map((s) => s.startTime),
      timesBefore,
      'Background note must NEVER block client booking slots'
    );

    // Edit note
    const patchNote = await req(`/api/admin/notes/${noteId}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: { startTime: '11:00', endTime: '13:30', text: 'Оновлена фонова нотатка' },
    });
    assert.equal(patchNote.status, 200);
    assert.equal(patchNote.json.note.note_text, 'Оновлена фонова нотатка');
    assert.equal(patchNote.json.note.start_time, '11:00');
    assert.equal(patchNote.json.note.end_time, '13:30');

    // Delete note
    const delNote = await req(`/api/admin/notes/${noteId}`, { method: 'DELETE', cookie: aCookie });
    assert.equal(delNote.status, 200);
    const calAfterDel = await req(`/api/admin/calendar?startDate=${tuesday}&days=1`, { cookie: aCookie });
    assert.ok(!calAfterDel.json.notes.some((n) => n.id === noteId));
  });

  it('edits full groomer profile with photo upload and deletes groomer together with login account', async () => {
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    // Tiny valid 1x1 PNG base64
    const tinyPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII=';

    // 1. Add a new groomer with full profile + photo (no fixed salon binding)
    const createG = await req('/api/admin/groomers', {
      method: 'POST',
      cookie: aCookie,
      body: {
        name: 'Ольга Тест',
        tier: 'senior',
        roleTitle: 'Старший грумер',
        username: 'olga_qa',
        password: 'secret1',
        instagram: 'olga.groom',
        specialties: 'Мальтіпу, пудель',
        bio: 'Делікатний грумінг',
        avatarColor: '#8E24AA',
        handlesCats: true,
        handlesLargeDogs: false,
        handlesTrimming: true,
        photoDataUrl: tinyPngDataUrl,
      },
    });
    assert.equal(createG.status, 201);
    const gid = createG.json.id;
    assert.ok(createG.json.photo_url.startsWith('/uploads/groomers/'));

    // Verify no groomer is pinned to 1 salon, new groomer starts with empty workingSalonIds until scheduled
    const bootWithOlga = await req('/api/bootstrap');
    for (const gr of bootWithOlga.json.groomers) {
      assert.equal(gr.primary_salon_id, null);
      assert.equal(gr.primary_salon_name, undefined);
    }
    const olgaBoot = bootWithOlga.json.groomers.find((g) => g.id === gid);
    const katBoot = bootWithOlga.json.groomers.find((g) => g.slug === 'kateryna');
    assert.equal(olgaBoot.handles_trimming, 1);
    assert.equal(katBoot.handles_trimming, 1);
    assert.deepEqual(olgaBoot.workingSalonIds, []);

    // Assign Olga to Salon 1 on one date and Salon 2 on another date via schedule overrides
    const dateS1 = nextWeekday(2);
    const dateS2 = addDays(dateS1, 1);
    const ov1 = await req('/api/admin/overrides', {
      method: 'POST',
      cookie: aCookie,
      body: { groomerId: gid, date: dateS1, salonId: 1, isWorking: true, startTime: '10:00', endTime: '18:00' },
    });
    assert.equal(ov1.status, 200);
    const ov2 = await req('/api/admin/overrides', {
      method: 'POST',
      cookie: aCookie,
      body: { groomerId: gid, date: dateS2, salonId: 2, isWorking: true, startTime: '10:00', endTime: '18:00' },
    });
    assert.equal(ov2.status, 200);

    // Bootstrap immediately reflects both salons from compiled schedule, and slots appear only in the scheduled salon per day
    const bootScheduled = await req('/api/bootstrap');
    const olgaScheduled = bootScheduled.json.groomers.find((g) => g.id === gid);
    assert.deepEqual([...olgaScheduled.workingSalonIds].sort((a, b) => a - b), [1, 2]);

    const slotsS1 = await req(`/api/availability/slots?salonId=1&date=${dateS1}&durationMin=120&groomerId=${gid}`);
    assert.equal(slotsS1.status, 200);
    assert.equal(slotsS1.json.workingGroomers.length, 1);
    const slotsS2OnS1Day = await req(`/api/availability/slots?salonId=2&date=${dateS1}&durationMin=120&groomerId=${gid}`);
    assert.equal(slotsS2OnS1Day.json.workingGroomers.length, 0);

    const slotsS2 = await req(`/api/availability/slots?salonId=2&date=${dateS2}&durationMin=120&groomerId=${gid}`);
    assert.equal(slotsS2.status, 200);
    assert.equal(slotsS2.json.workingGroomers.length, 1);

    // Verify uploaded photo is served via HTTP 200
    const imgRes = await fetch(`${baseUrl}${createG.json.photo_url}`);
    assert.equal(imgRes.status, 200);
    assert.ok(String(imgRes.headers.get('content-type')).includes('image/png'));

    // Verify new groomer can log in with initial credentials
    const gLogin1 = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'olga_qa', password: 'secret1' },
    });
    assert.equal(gLogin1.status, 200);

    // 2. Edit groomer profile, username, password, trimming flag, and clear photo
    const patchG = await req(`/api/admin/groomers/${gid}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: {
        name: 'Ольга Оновлена',
        tier: 'top',
        role_title: 'Топ грумер',
        username: 'olga_renamed',
        password: 'secret2',
        instagram: '@olga_top',
        bio: 'Оновлене біо',
        handles_trimming: false,
        clear_photo: true,
      },
    });
    assert.equal(patchG.status, 200);
    assert.equal(patchG.json.photo_url, '');
    assert.equal(patchG.json.groomer.name, 'Ольга Оновлена');
    assert.equal(patchG.json.groomer.username, 'olga_renamed');
    assert.equal(patchG.json.groomer.instagram, '@olga_top');
    assert.equal(patchG.json.groomer.handles_trimming, 0);

    // Old login fails, new login succeeds
    const gLoginOld = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'olga_qa', password: 'secret1' },
    });
    assert.equal(gLoginOld.status, 401);
    const gLoginNew = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'olga_renamed', password: 'secret2' },
    });
    assert.equal(gLoginNew.status, 200);

    // 3. Delete groomer along with their account
    const delG = await req(`/api/admin/groomers/${gid}`, { method: 'DELETE', cookie: aCookie });
    assert.equal(delG.status, 200);
    assert.equal(delG.json.deletedAccount, true);

    // Verify groomer is gone from admin list, public bootstrap, and login is rejected (401)
    const adminList = await req('/api/admin/groomers', { cookie: aCookie });
    assert.ok(!adminList.json.groomers.some((g) => g.id === gid));
    const bootAfter = await req('/api/bootstrap');
    assert.ok(!bootAfter.json.groomers.some((g) => g.id === gid));
    const gLoginAfterDel = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'olga_renamed', password: 'secret2' },
    });
    assert.equal(gLoginAfterDel.status, 401);
  });

  it('migrates legacy DB by removing retired ear-cleaning extras safely even when referenced by bookings', () => {
    const { DatabaseSync } = require('node:sqlite');
    const { migrateServicesCatalog } = require('../src/db');

    const memDb = new DatabaseSync(':memory:');
    memDb.exec('PRAGMA foreign_keys = ON;');
    memDb.exec(`
      CREATE TABLE services (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL,
        breed_name TEXT NOT NULL,
        description TEXT DEFAULT ''
      );
      CREATE TABLE bookings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        service_id INTEGER REFERENCES services(id),
        service_title TEXT NOT NULL
      );
    `);

    const s1 = memDb
      .prepare("INSERT INTO services (category, breed_name, description) VALUES ('extra', 'Чистка вушок', 'desc')")
      .run().lastInsertRowid;
    memDb
      .prepare("INSERT INTO services (category, breed_name, description) VALUES ('extra', 'Чистка + тримінг вушок', 'desc')")
      .run();
    memDb
      .prepare("INSERT INTO services (category, breed_name, description) VALUES ('extra', 'Фарбування вушок', 'desc')")
      .run();
    memDb
      .prepare(
        "INSERT INTO services (category, breed_name, description) VALUES ('cat', 'Мейнкун', 'Комплекс. Для кошенят знижка від -20%.')"
      )
      .run();

    memDb
      .prepare("INSERT INTO bookings (service_id, service_title) VALUES (?, 'Чистка вушок')")
      .run(s1);

    migrateServicesCatalog(memDb);

    const remainingExtras = memDb
      .prepare("SELECT breed_name FROM services WHERE category = 'extra'")
      .all()
      .map((r) => r.breed_name);
    assert.deepEqual(remainingExtras, ['Фарбування вушок']);

    const booking = memDb.prepare('SELECT service_id, service_title FROM bookings').get();
    assert.equal(booking.service_id, null);
    assert.equal(booking.service_title, 'Чистка вушок');

    const catRow = memDb.prepare("SELECT description FROM services WHERE category = 'cat'").get();
    assert.ok(catRow.description.includes('Для малюків до 4 місяців діє знижка 20% (узгоджується з майстром).'));
    memDb.close();
  });

  it('applies dual tier (Майстер for dogs, Топ майстер price for cats) strictly to Viktoria', async () => {
    const boot = await req('/api/bootstrap');
    assert.equal(boot.status, 200);

    const viktoria = boot.json.groomers.find((g) => g.slug === 'viktoria');
    const daryna = boot.json.groomers.find((g) => g.slug === 'daryna');
    assert.ok(viktoria, 'Viktoria should exist');
    assert.equal(viktoria.tier, 'master');
    assert.equal(viktoria.cat_tier, 'top');

    // Only Viktoria has cat_tier === 'top'
    for (const g of boot.json.groomers) {
      if (g.slug !== 'viktoria') {
        assert.equal(g.cat_tier || '', '', `Expected ${g.slug} not to have cat_tier=top`);
      }
    }

    const catSvc = boot.json.services.find(
      (s) => s.category === 'cat' && s.breed_name === 'Короткошерсті котики' && s.weight_label === 'до 5 кг'
    );
    const dogSvc = boot.json.services.find(
      (s) => s.category === 'dog_complex' && s.breed_name === 'Йорк' && s.weight_label === 'до 4 кг'
    );
    assert.ok(catSvc && dogSvc);

    const testDay = addDays(nextWeekday(3), 7); // next week's Wednesday (clear of seed bookings)

    // 1. Cat booking with Viktoria uses Top Master price (1200 грн)
    const catVikRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: viktoria.id,
        date: testDay,
        startTime: '10:00',
        petType: 'cat',
        serviceId: catSvc.id,
        serviceMode: 'complex',
        clientName: 'Клієнт Котів',
        clientPhone: '+380971010101',
      },
    });
    assert.equal(catVikRes.status, 201);
    assert.equal(catVikRes.json.booking.total_price, catSvc.price_top);
    assert.equal(catVikRes.json.booking.price_display, `${catSvc.price_top} грн`);

    // 2. Dog booking with Viktoria uses regular Master price (1050 грн)
    const dogVikRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: viktoria.id,
        date: testDay,
        startTime: '12:30',
        petType: 'dog',
        serviceId: dogSvc.id,
        serviceMode: 'complex',
        clientName: 'Клієнт Песиків',
        clientPhone: '+380972020202',
      },
    });
    assert.equal(dogVikRes.status, 201);
    assert.equal(dogVikRes.json.booking.total_price, dogSvc.price_master);
    assert.equal(dogVikRes.json.booking.price_display, `${dogSvc.price_master} грн`);

    // 3. Cat booking with regular master Daryna still uses regular Master price (1100 грн)
    const catDarRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 2,
        groomerId: daryna.id,
        date: testDay,
        startTime: '10:00',
        petType: 'cat',
        serviceId: catSvc.id,
        serviceMode: 'complex',
        clientName: 'Клієнт Котів 2',
        clientPhone: '+380973030303',
      },
    });
    assert.equal(catDarRes.status, 201);
    assert.equal(catDarRes.json.booking.total_price, catSvc.price_master);
    assert.equal(catDarRes.json.booking.price_display, `${catSvc.price_master} грн`);
  });

  it('configures Telegram bot, discovers chats via /start, sends new booking & cancel alerts, and handles inline confirm button', async () => {
    tgCalls = [];
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    // 1. Invalid token is rejected
    const badSave = await req('/api/admin/telegram', {
      method: 'PUT',
      cookie: aCookie,
      body: { enabled: true, botToken: 'invalid-token', chatIds: '' },
    });
    assert.equal(badSave.status, 400);

    // 2. Valid token verifies via getMe and registers webhook with secret_token
    const saveRes = await req('/api/admin/telegram', {
      method: 'PUT',
      cookie: aCookie,
      body: {
        enabled: true,
        botToken: '123456789:AAH_VALID_TEST_TOKEN',
        chatIds: '',
        publicBaseUrl: 'https://bimchik.com.ua',
      },
    });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.json.config.botUsername, 'bimchik_test_bot');
    assert.equal(saveRes.json.config.webhookActive, true);
    assert.equal(saveRes.json.config.hasToken, true);
    assert.ok(!JSON.stringify(saveRes.json).includes('AAH_VALID_TEST_TOKEN'), 'Full token must never be returned');

    const whCall = tgCalls.find((c) => c.method === 'setWebhook');
    assert.ok(whCall, 'setWebhook must be called');
    assert.equal(whCall.payload.url, 'https://bimchik.com.ua/api/telegram/webhook');
    const secretToken = whCall.payload.secret_token;
    assert.ok(secretToken && secretToken.length >= 16);

    // 3. Webhook rejects requests with missing/wrong secret token (403)
    const badWh = await req('/api/telegram/webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'wrong-secret' },
      body: { message: { chat: { id: 987654321, type: 'private', first_name: 'Валентин' }, text: '/start' } },
    });
    assert.equal(badWh.status, 403);

    // 4. Valid /start via webhook replies with Chat ID & saves chat for auto-detect
    const startWh = await req('/api/telegram/webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': secretToken },
      body: {
        message: {
          chat: { id: 987654321, type: 'private', first_name: 'Валентин', username: 'valentin_owner' },
          text: '/start',
        },
      },
    });
    assert.equal(startWh.status, 200);
    const startReply = tgCalls.find((c) => c.method === 'sendMessage' && String(c.payload.chat_id) === '987654321');
    assert.ok(startReply && startReply.payload.text.includes('987654321'));

    const detectRes = await req('/api/admin/telegram/detect-chats', { method: 'POST', cookie: aCookie });
    assert.equal(detectRes.status, 200);
    assert.ok(detectRes.json.chats.some((c) => c.id === '987654321' && c.title === 'Валентин'));

    // 5. Admin saves discovered chat ID & sends test message
    const saveChat = await req('/api/admin/telegram', {
      method: 'PUT',
      cookie: aCookie,
      body: { enabled: true, chatIds: '987654321', notifyCancelled: true },
    });
    assert.equal(saveChat.status, 200);
    assert.deepEqual(saveChat.json.config.chatIds, ['987654321']);

    tgCalls = [];
    const testRes = await req('/api/admin/telegram/test', { method: 'POST', cookie: aCookie });
    assert.equal(testRes.status, 200);
    assert.equal(testRes.json.sentCount, 1);
    assert.ok(tgCalls.some((c) => c.method === 'sendMessage' && c.payload.text.includes('Тестове сповіщення')));

    // 6. Client books online -> Telegram receives formatted booking alert with inline Confirm/Cancel buttons
    tgCalls = [];
    const boot = await req('/api/bootstrap');
    const york = boot.json.services.find((s) => s.breed_name === 'Йорк' && s.weight_label === 'до 4 кг');
    const alina = boot.json.groomers.find((g) => g.slug === 'alina');
    const friday = nextWeekday(5);

    const bkRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: friday,
        startMin: 900, // 15:00
        petType: 'dog',
        petName: 'Луна',
        serviceId: york.id,
        clientName: 'Марія ТГ',
        clientPhone: '+380971110099',
        clientInstagram: '@maria.luna',
        clientNotes: 'Любить смаколики',
      },
    });
    assert.equal(bkRes.status, 201);
    const bk = bkRes.json.booking;

    // Wait briefly for fire-and-forget notification
    for (let i = 0; i < 20 && !tgCalls.some((c) => c.method === 'sendMessage'); i++) {
      await new Promise((r) => setTimeout(r, 40));
    }
    const notifCall = tgCalls.find((c) => c.method === 'sendMessage');
    assert.ok(notifCall, 'New booking must trigger Telegram sendMessage');
    assert.equal(String(notifCall.payload.chat_id), '987654321');
    assert.ok(notifCall.payload.text.includes(bk.booking_code));
    assert.ok(notifCall.payload.text.includes('15:00'));
    assert.ok(notifCall.payload.text.includes('Марія ТГ'));
    assert.ok(notifCall.payload.text.includes('https://www.instagram.com/maria.luna/'));
    assert.equal(notifCall.payload.reply_markup.inline_keyboard[0][0].callback_data, `confirm:${bk.id}`);
    assert.equal(notifCall.payload.reply_markup.inline_keyboard[0][1].callback_data, `cancel:${bk.id}`);

    // 7. Unauthorized chat cannot confirm via callback_query
    tgCalls = [];
    const unauthCb = await req('/api/telegram/webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': secretToken },
      body: {
        callback_query: {
          id: 'cb-unauth',
          data: `confirm:${bk.id}`,
          message: { message_id: 777, chat: { id: 111222333 } },
        },
      },
    });
    assert.equal(unauthCb.status, 200);
    assert.ok(tgCalls.some((c) => c.method === 'answerCallbackQuery' && c.payload.show_alert === true));
    const checkStillPending = await req(
      `/api/bookings/lookup?q=${bk.booking_code}&phone=${encodeURIComponent(bk.client_phone)}`
    );
    assert.equal(checkStillPending.json.bookings[0].status, 'pending');

    // 8. Authorized chat confirms booking directly from Telegram inline button
    tgCalls = [];
    const authCb = await req('/api/telegram/webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': secretToken },
      body: {
        callback_query: {
          id: 'cb-ok',
          data: `confirm:${bk.id}`,
          message: { message_id: 777, chat: { id: 987654321 } },
        },
      },
    });
    assert.equal(authCb.status, 200);
    assert.ok(tgCalls.some((c) => c.method === 'answerCallbackQuery' && c.payload.text.includes('підтверджено')));
    assert.ok(tgCalls.some((c) => c.method === 'editMessageText' && c.payload.text.includes('Запис підтверджено')));
    const checkConfirmed = await req(
      `/api/bookings/lookup?q=${bk.booking_code}&phone=${encodeURIComponent(bk.client_phone)}`
    );
    assert.equal(checkConfirmed.json.bookings[0].status, 'confirmed');

    // 9. Client cancellation triggers Telegram cancellation alert
    tgCalls = [];
    const cancelRes = await req(`/api/bookings/${bk.booking_code}/cancel`, {
      method: 'POST',
      body: { phone: bk.client_phone },
    });
    assert.equal(cancelRes.status, 200);
    for (let i = 0; i < 20 && !tgCalls.some((c) => c.method === 'sendMessage'); i++) {
      await new Promise((r) => setTimeout(r, 40));
    }
    const cancelMsg = tgCalls.find((c) => c.method === 'sendMessage');
    assert.ok(cancelMsg && cancelMsg.payload.text.includes('Клієнт скасував запис'));
    assert.ok(cancelMsg.payload.text.includes(bk.booking_code));
  });

  it('supports manual open booking slots ("додати віконце") CRUD, duration guard, Sunday opening, and client online booking', async () => {
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    const boot = await req('/api/bootstrap');
    const york = boot.json.services.find((s) => s.breed_name === 'Йорк' && s.weight_label === 'до 4 кг');
    assert.ok(york, 'Expected York service');
    const alina = boot.json.groomers.find((g) => g.slug === 'alina');
    assert.ok(alina, 'Expected Alina groomer');

    // Pick a future Wednesday (working day) and Sunday (normally closed)
    const wednesday = addDays(nextWeekday(3), 7);
    const sunday = addDays(nextWeekday(0), 7);

    // 1. Admin creates a 90-min manual open window at 17:30 on Wednesday at Salon 1 for Alina
    const createWed = await req('/api/admin/custom-slots', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: wednesday,
        startTime: '17:30',
        durationMin: 90,
        note: 'Вечірнє віконце на гігієну',
      },
    });
    assert.equal(createWed.status, 201);
    const wedSlot = createWed.json.slot;
    assert.equal(wedSlot.start_time, '17:30');
    assert.equal(wedSlot.end_time, '19:00');
    assert.equal(wedSlot.duration_min, 90);

    // Duplicate exact window is rejected with 409
    const dupWed = await req('/api/admin/custom-slots', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: wednesday,
        startTime: '17:30',
        durationMin: 90,
      },
    });
    assert.equal(dupWed.status, 409);

    // 2. Admin creates a 120-min manual window on Sunday (normally day off!) at Salon 2 for Alina
    const createSun = await req('/api/admin/custom-slots', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 2,
        groomerId: alina.id,
        date: sunday,
        startTime: '11:00',
        durationMin: 120,
        note: 'Недільне спецвіконце',
      },
    });
    assert.equal(createSun.status, 201);
    const sunSlot = createSun.json.slot;
    assert.equal(sunSlot.start_time, '11:00');
    assert.equal(sunSlot.end_time, '13:00');

    // 3. Bootstrap includes Salon 2 in Alina's workingSalonIds because of the upcoming manual slot
    const bootAfter = await req('/api/bootstrap');
    const alinaAfter = bootAfter.json.groomers.find((g) => g.id === alina.id);
    assert.ok(alinaAfter.workingSalonIds.includes(2), 'Alina should include Salon 2 in workingSalonIds');

    // 4. Admin calendar shows the manual window with isBooked = false
    const calWed = await req(`/api/admin/calendar?startDate=${wednesday}&days=1`, { cookie: aCookie });
    assert.equal(calWed.status, 200);
    const calSlot = calWed.json.days[0].customSlots.find((cs) => cs.id === wedSlot.id);
    assert.ok(calSlot, 'Calendar must include manually added slot');
    assert.equal(calSlot.isBooked, false);

    // 5. Public slots on Wednesday:
    //    - 90-min service sees 17:30 as available (in addition to 10:00, 12:30, 15:00)
    //    - 120-min service does NOT see 17:30 because duration (120) > window duration (90)
    const slots90 = await req(
      `/api/availability/slots?salonId=1&date=${wednesday}&durationMin=90&petType=dog&groomerId=${alina.id}`
    );
    assert.equal(slots90.status, 200);
    const slot1730 = slots90.json.slots.find((s) => s.time === '17:30');
    assert.ok(slot1730, '17:30 manual slot must appear for 90-min service');
    assert.equal(slot1730.available, true);
    assert.equal(slot1730.isCustom, true);

    const slots120 = await req(
      `/api/availability/slots?salonId=1&date=${wednesday}&durationMin=120&petType=dog&groomerId=${alina.id}`
    );
    assert.equal(slots120.status, 200);
    assert.ok(
      !slots120.json.slots.some((s) => s.time === '17:30'),
      '17:30 (90-min) window must NOT appear for 120-min service'
    );

    // 6. Public days availability opens Sunday for Salon 2 (120-min)
    const daysSun = await req(
      `/api/availability/days?salonId=2&durationMin=120&petType=dog&groomerId=${alina.id}&days=21`
    );
    assert.equal(daysSun.status, 200);
    const sunSummary = daysSun.json.days.find((d) => d.date === sunday);
    assert.ok(sunSummary, 'Sunday must be within 21-day summary');
    assert.equal(sunSummary.isClosed, false);
    assert.equal(sunSummary.freeSlots, 1);

    // 7. Client trying to book 17:30 with 120-min full complex is rejected (400 duration overflow)
    const tooLongRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: wednesday,
        startTime: '17:30',
        petType: 'dog',
        petName: 'Рекс',
        serviceId: york.id,
        serviceMode: 'complex',
        clientName: 'Ірина Тест',
        clientPhone: '+380971112233',
      },
    });
    assert.equal(tooLongRes.status, 400);

    // 8. Client books 17:30 with 90-min hygiene mode -> 201 Created!
    const bookCustom = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: wednesday,
        startTime: '17:30',
        petType: 'dog',
        petName: 'Бонні',
        serviceId: york.id,
        serviceMode: 'hygiene',
        clientName: 'Ірина Тест',
        clientPhone: '+380971112233',
      },
    });
    assert.equal(bookCustom.status, 201);
    assert.equal(bookCustom.json.booking.start_time, '17:30');
    assert.equal(bookCustom.json.booking.groomer_id, alina.id);

    // Slot becomes unavailable and second booking returns 409
    const slots90After = await req(
      `/api/availability/slots?salonId=1&date=${wednesday}&durationMin=90&petType=dog&groomerId=${alina.id}`
    );
    const slot1730After = slots90After.json.slots.find((s) => s.time === '17:30');
    assert.equal(slot1730After.available, false);

    const doubleBook = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: wednesday,
        startTime: '17:30',
        petType: 'dog',
        petName: 'Макс',
        serviceId: york.id,
        serviceMode: 'hygiene',
        clientName: 'Олег Тест',
        clientPhone: '+380971112244',
      },
    });
    assert.equal(doubleBook.status, 409);

    // Calendar marks the manual window as booked
    const calWedAfter = await req(`/api/admin/calendar?startDate=${wednesday}&days=1`, { cookie: aCookie });
    const bookedSlotView = calWedAfter.json.days[0].customSlots.find((cs) => cs.id === wedSlot.id);
    assert.equal(bookedSlotView.isBooked, true);
    assert.equal(bookedSlotView.bookedByCode, bookCustom.json.booking.booking_code);

    // 9. Admin edits Sunday window (11:00 -> 11:30, 150 min) and then deletes it
    const patchSun = await req(`/api/admin/custom-slots/${sunSlot.id}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: { startTime: '11:30', durationMin: 150, note: 'Оновлене віконце' },
    });
    assert.equal(patchSun.status, 200);
    assert.equal(patchSun.json.slot.start_time, '11:30');
    assert.equal(patchSun.json.slot.end_time, '14:00');
    assert.equal(patchSun.json.slot.duration_min, 150);

    const delSun = await req(`/api/admin/custom-slots/${sunSlot.id}`, {
      method: 'DELETE',
      cookie: aCookie,
    });
    assert.equal(delSun.status, 200);

    const slotsSunAfterDel = await req(
      `/api/availability/slots?salonId=2&date=${sunday}&durationMin=120&petType=dog&groomerId=${alina.id}`
    );
    assert.equal(slotsSunAfterDel.status, 200);
    assert.equal(slotsSunAfterDel.json.slots.length, 0);
  });

  it('hides demo logins on /admin & /groomer, disables /api/auth/demo-accounts, and supports admin password change', async () => {
    // 1. Public demo-accounts endpoint must not expose usernames anymore
    const demoRes = await req('/api/auth/demo-accounts');
    assert.equal(demoRes.status, 404);

    // 2. HTML pages must not contain demo login boxes or password hints
    const adminHtml = await req('/admin');
    assert.equal(adminHtml.status, 200);
    assert.ok(!adminHtml.text.includes('btn-demo-admin'));
    assert.ok(!adminHtml.text.includes('demo-accounts-box'));
    assert.ok(!adminHtml.text.includes('bimchik2026'));

    const groomerHtml = await req('/groomer');
    assert.equal(groomerHtml.status, 200);
    assert.ok(!groomerHtml.text.includes('demo-groomer-pills'));
    assert.ok(!groomerHtml.text.includes('demo-accounts-box'));
    assert.ok(!groomerHtml.text.includes('пароль: 1234'));

    // 3. Admin password change flow
    const loginRes = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(loginRes.status, 200);
    const aCookie = loginRes.setCookie[0].split(';')[0];

    const wrongCur = await req('/api/admin/account/password', {
      method: 'PUT',
      cookie: aCookie,
      body: { currentPassword: 'wrong', newPassword: 'newStrongPass99' },
    });
    assert.equal(wrongCur.status, 400);

    const tooShort = await req('/api/admin/account/password', {
      method: 'PUT',
      cookie: aCookie,
      body: { currentPassword: 'bimchik2026', newPassword: '123' },
    });
    assert.equal(tooShort.status, 400);

    const okChange = await req('/api/admin/account/password', {
      method: 'PUT',
      cookie: aCookie,
      body: { currentPassword: 'bimchik2026', newPassword: 'newStrongPass99' },
    });
    assert.equal(okChange.status, 200);

    const oldLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'newStrongPass99' },
    });
    assert.equal(newLogin.status, 200);

    // Restore original password for clean test isolation
    const restore = await req('/api/admin/account/password', {
      method: 'PUT',
      cookie: newLogin.setCookie[0].split(';')[0],
      body: { currentPassword: 'newStrongPass99', newPassword: 'bimchik2026' },
    });
    assert.equal(restore.status, 200);
  });

  it('assigns "any groomer" bookings strictly by tier priority: top -> senior -> master', async () => {
    const boot = await req('/api/bootstrap');
    const york = boot.json.services.find((s) => s.breed_name === 'Йорк' && s.weight_label === 'до 4 кг');
    const catSvc = boot.json.services.find((s) => s.category === 'cat');
    assert.ok(york && catSvc);

    // Pick a clean future Friday (+14 days) at Salon 1 where Marina (top), Kateryna (senior), Viktoria (master), Alina (master) all work
    const friday = addDays(nextWeekday(5), 14);

    // 1. Verify availability/slots lists availableGroomers in top -> senior -> master order
    const slotsRes = await req(
      `/api/availability/slots?salonId=1&date=${friday}&durationMin=120&petType=dog&groomerId=any&serviceId=${york.id}`
    );
    assert.equal(slotsRes.status, 200);
    const slot10 = slotsRes.json.slots.find((s) => s.time === '10:00');
    assert.ok(slot10 && slot10.availableGroomers.length >= 3);
    assert.equal(slot10.availableGroomers[0].tier, 'top');
    assert.equal(slot10.availableGroomers[1].tier, 'senior');
    assert.equal(slot10.availableGroomers[2].tier, 'master');

    // 2. First "any groomer" booking at 10:00 -> assigns TOP master (Marina)
    const b1 = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: 'any',
        date: friday,
        startTime: '10:00',
        petType: 'dog',
        petName: 'Річчі 1',
        serviceId: york.id,
        clientName: 'Клієнт Пріоритет 1',
        clientPhone: '+380971110001',
      },
    });
    assert.equal(b1.status, 201);
    assert.equal(b1.json.booking.groomer_tier, 'top');
    assert.equal(b1.json.booking.total_price, york.price_top);

    // 3. Second "any groomer" booking at 10:00 -> TOP is busy, assigns SENIOR master (Kateryna)
    const b2 = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: 'any',
        date: friday,
        startTime: '10:00',
        petType: 'dog',
        petName: 'Річчі 2',
        serviceId: york.id,
        clientName: 'Клієнт Пріоритет 2',
        clientPhone: '+380971110002',
      },
    });
    assert.equal(b2.status, 201);
    assert.equal(b2.json.booking.groomer_tier, 'senior');
    assert.equal(b2.json.booking.total_price, york.price_senior);

    // 4. Third "any groomer" booking at 10:00 -> TOP & SENIOR are busy, assigns MASTER (Viktoria or Alina)
    const b3 = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: 'any',
        date: friday,
        startTime: '10:00',
        petType: 'dog',
        petName: 'Річчі 3',
        serviceId: york.id,
        clientName: 'Клієнт Пріоритет 3',
        clientPhone: '+380971110003',
      },
    });
    assert.equal(b3.status, 201);
    assert.equal(b3.json.booking.groomer_tier, 'master');
    assert.equal(b3.json.booking.total_price, york.price_master);

    // 5. Salon 2 Friday cats: Sofia (senior) is assigned before Daryna (master)
    const catB1 = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 2,
        groomerId: 'any',
        date: friday,
        startTime: '12:30',
        petType: 'cat',
        petName: 'Мурчик 1',
        serviceId: catSvc.id,
        clientName: 'Клієнт Кіт 1',
        clientPhone: '+380971110004',
      },
    });
    assert.equal(catB1.status, 201);
    assert.equal(catB1.json.booking.groomer_tier, 'senior');

    const catB2 = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 2,
        groomerId: 'any',
        date: friday,
        startTime: '12:30',
        petType: 'cat',
        petName: 'Мурчик 2',
        serviceId: catSvc.id,
        clientName: 'Клієнт Кіт 2',
        clientPhone: '+380971110005',
      },
    });
    assert.equal(catB2.status, 201);
    assert.equal(catB2.json.booking.groomer_tier, 'master');
  });

  it('restricts complex breeds (Мальтіпу, Пудель, Той Пудель, Ши-тцу, Бішон Фрізе, Мальтезе) and trimming-only booking strictly to eligible groomers', async () => {
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    // 1. Verify Unicode Cyrillic migration on a legacy DB lacking handles_complex_breeds column
    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimchik-mig-complex-'));
    try {
      const { DatabaseSync } = require('node:sqlite');
      const legacyDb = new DatabaseSync(path.join(migDir, 'bimchik.db'));
      legacyDb.exec(`
        CREATE TABLE salons (
          id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
          short_name TEXT NOT NULL, district TEXT NOT NULL, address TEXT NOT NULL, phone TEXT NOT NULL,
          hours_text TEXT NOT NULL, badge TEXT DEFAULT '', description TEXT DEFAULT '',
          rating REAL DEFAULT 4.9, reviews_count INTEGER DEFAULT 0, map_query TEXT NOT NULL,
          lat REAL, lng REAL, active INTEGER DEFAULT 1
        );
        CREATE TABLE groomers (
          id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
          tier TEXT NOT NULL, cat_tier TEXT DEFAULT '', role_title TEXT NOT NULL,
          bio TEXT DEFAULT '', specialties TEXT DEFAULT '', handles_cats INTEGER DEFAULT 0,
          handles_large_dogs INTEGER DEFAULT 1, handles_trimming INTEGER DEFAULT 0,
          primary_salon_id INTEGER, avatar_color TEXT DEFAULT '#28A9E0', photo_url TEXT DEFAULT '',
          instagram TEXT DEFAULT '', sort_order INTEGER DEFAULT 0, active INTEGER DEFAULT 1
        );
      `);
      legacyDb
        .prepare(
          `INSERT INTO salons (slug, name, short_name, district, address, phone, hours_text, map_query)
           VALUES ('s1', 'S1', 'S1', 'D', 'A', 'P', 'H', 'M')`
        )
        .run();
      const insG = legacyDb.prepare(
        `INSERT INTO groomers (slug, name, tier, role_title, handles_trimming, sort_order)
         VALUES (?, ?, ?, 'Майстер', ?, ?)`
      );
      const prodSample = [
        ['marina', 'Вероніка', 'top', 0, 1],
        ['viktoria', 'Вікторія', 'master', 0, 2],
        ['kateryna', 'Катерина', 'senior', 0, 3],
        ['alina', 'Аліна', 'top', 0, 4],
        ['sofia', 'Віта', 'senior', 1, 5],
        ['daryna', 'Олександра', 'master', 0, 6],
        ['aliona-4886', 'Альона', 'master', 0, 7],
        ['nika-8793', 'Ніка', 'master', 0, 8],
        ['valeria-3758', 'Валерія', 'master', 0, 9],
      ];
      for (const [slug, name, tier, trim, ord] of prodSample) {
        insG.run(slug, name, tier, trim, ord);
      }
      legacyDb.close();

      const prevDir = process.env.DATA_DIR;
      process.env.DATA_DIR = migDir;
      delete require.cache[require.resolve('../src/db')];
      try {
        const { initDb } = require('../src/db');
        const migratedDb = initDb();
        const rows = migratedDb.prepare('SELECT name, handles_complex_breeds FROM groomers ORDER BY sort_order ASC').all();
        const byName = Object.fromEntries(rows.map((r) => [r.name, r.handles_complex_breeds]));
        migratedDb.close();

        assert.equal(byName['Валерія'], 0);
        assert.equal(byName['Ніка'], 0);
        assert.equal(byName['Олександра'], 0);
        assert.equal(byName['Вікторія'], 0);
        assert.equal(byName['Альона'], 0);
        assert.equal(byName['Вероніка'], 1);
        assert.equal(byName['Катерина'], 1);
        assert.equal(byName['Аліна'], 1);
        assert.equal(byName['Віта'], 1);
      } finally {
        process.env.DATA_DIR = prevDir;
        delete require.cache[require.resolve('../src/db')];
      }
    } finally {
      fs.rmSync(migDir, { recursive: true, force: true });
    }

    // 2. Fetch services & groomers on main test server
    const boot = await req('/api/bootstrap');
    const viktoria = boot.json.groomers.find((g) => g.slug === 'viktoria');
    const alina = boot.json.groomers.find((g) => g.slug === 'alina');
    const kateryna = boot.json.groomers.find((g) => g.slug === 'kateryna');
    assert.equal(viktoria.handles_complex_breeds, 0);
    assert.equal(alina.handles_complex_breeds, 1);

    const restrictedBreedQueries = ['Мальтіпу', 'Пудель', 'Той Пудель', 'Ши-тцу', 'Бішон Фрізе', 'Мальтезе'];
    const tuesday = addDays(nextWeekday(2), 21); // clear Tuesday at Salon 1 (Viktoria, Kateryna, Alina work; Marina works Salon 2)

    // 3. All 6 restricted breeds exclude Viktoria for FULL complex (400), while HYGIENE remains available!
    for (const breedLabel of restrictedBreedQueries) {
      const svc = boot.json.services.find((s) => s.breed_name.includes(breedLabel));
      assert.ok(svc, `Service should exist for ${breedLabel}`);

      const slotsComplexRes = await req(
        `/api/availability/slots?salonId=1&date=${tuesday}&durationMin=120&petType=dog&serviceId=${svc.id}&serviceMode=complex`
      );
      assert.equal(slotsComplexRes.status, 200);
      assert.ok(
        !slotsComplexRes.json.workingGroomers.some((g) => g.id === viktoria.id),
        `Viktoria must not be listed for ${breedLabel} full complex`
      );

      const slotsHygieneRes = await req(
        `/api/availability/slots?salonId=1&date=${tuesday}&durationMin=90&petType=dog&serviceId=${svc.id}&serviceMode=hygiene`
      );
      assert.equal(slotsHygieneRes.status, 200);
      assert.ok(
        slotsHygieneRes.json.workingGroomers.some((g) => g.id === viktoria.id),
        `Viktoria MUST remain listed for ${breedLabel} hygiene`
      );

      const rejectComplex = await req('/api/bookings', {
        method: 'POST',
        body: {
          salonId: 1,
          groomerId: viktoria.id,
          date: tuesday,
          startTime: '10:00',
          petType: 'dog',
          serviceId: svc.id,
          serviceMode: 'complex',
          clientName: 'Тест Порода',
          clientPhone: '+380971119900',
        },
      });
      assert.equal(rejectComplex.status, 400, `Direct full-complex booking to Viktoria for ${breedLabel} must return 400`);
    }

    // Hygiene booking on a restricted breed (Мальтіпу) IS allowed with Viktoria!
    const maltipoo = boot.json.services.find((s) => s.breed_name === 'Мальтіпу');
    const hygieneVikRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: viktoria.id,
        date: tuesday,
        startTime: '12:30',
        petType: 'dog',
        serviceId: maltipoo.id,
        serviceMode: 'hygiene',
        clientName: 'Тест Гігієна ОК',
        clientPhone: '+380971119901',
      },
    });
    assert.equal(hygieneVikRes.status, 201, 'Hygiene booking to Viktoria for Мальтіпу must succeed (201)');
    assert.equal(hygieneVikRes.json.booking.groomer_id, viktoria.id);

    // Manual custom_slot for Viktoria cannot be booked for Бішон Фрізе full complex, but CAN be booked for hygiene
    const bichon = boot.json.services.find((s) => s.breed_name === 'Бішон Фрізе');
    const customVik = await req('/api/admin/custom-slots', {
      method: 'POST',
      cookie: aCookie,
      body: { salonId: 1, groomerId: viktoria.id, date: tuesday, startTime: '18:00', durationMin: 150 },
    });
    assert.equal(customVik.status, 201);
    const bichonComplexSlots = await req(
      `/api/availability/slots?salonId=1&date=${tuesday}&durationMin=120&petType=dog&serviceId=${bichon.id}&serviceMode=complex`
    );
    assert.ok(
      !bichonComplexSlots.json.slots.some((s) => s.time === '18:00' && s.available),
      'Viktoria custom slot must not open Бішон Фрізе full complex'
    );
    const bichonHygSlots = await req(
      `/api/availability/slots?salonId=1&date=${tuesday}&durationMin=90&petType=dog&serviceId=${bichon.id}&serviceMode=hygiene`
    );
    assert.ok(
      bichonHygSlots.json.slots.some((s) => s.time === '18:00' && s.available),
      'Viktoria custom slot MUST open Бішон Фрізе hygiene'
    );

    // 4. "Any groomer" booking for Мальтіпу never assigns Viktoria even when Alina and Kateryna are occupied
    const york = boot.json.services.find((s) => s.breed_name === 'Йорк' && s.weight_label === 'до 4 кг');

    // Йорк still allows Viktoria directly!
    const yorkVik = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: viktoria.id,
        date: tuesday,
        startTime: '10:00',
        petType: 'dog',
        serviceId: york.id,
        clientName: 'Клієнт Йорк',
        clientPhone: '+380971119902',
      },
    });
    assert.equal(yorkVik.status, 201);

    // Book Alina & Kateryna at 15:00 on Tuesday, leaving ONLY Viktoria free at 15:00 -> Maltipoo "any" must 409
    for (const g of [alina, kateryna]) {
      const fill = await req('/api/bookings', {
        method: 'POST',
        body: {
          salonId: 1,
          groomerId: g.id,
          date: tuesday,
          startTime: '15:00',
          petType: 'dog',
          serviceId: york.id,
          clientName: 'Клієнт 15',
          clientPhone: '+380971119903',
        },
      });
      assert.equal(fill.status, 201);
    }
    const maltipooNoOne = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: 'any',
        date: tuesday,
        startTime: '15:00',
        petType: 'dog',
        serviceId: maltipoo.id,
        clientName: 'Клієнт Мальтіпу',
        clientPhone: '+380971119904',
      },
    });
    assert.equal(maltipooNoOne.status, 409, 'Restricted groomer Viktoria must never be assigned by "any"');

    // 5. Trimming enforcement (handles_trimming = 1 ONLY)
    const jackWire = boot.json.services.find((s) => s.category === 'dog_wire' && s.breed_name.includes('Джек'));
    assert.ok(jackWire, 'Expected dog_wire service');

    // Tuesday at Salon 1: Kateryna (handles_trimming=1), Alina (0), Viktoria (0).
    // Tuesday at Salon 2: Marina (0), Sofia (0), Daryna (0) -> Salon 2 has 0 trimming groomers!
    const trimS1 = await req(
      `/api/availability/slots?salonId=1&date=${tuesday}&durationMin=150&petType=dog&serviceId=${jackWire.id}&serviceMode=trimming`
    );
    assert.equal(trimS1.status, 200);
    assert.ok(trimS1.json.workingGroomers.length >= 1);
    for (const wg of trimS1.json.workingGroomers) {
      const fullG = boot.json.groomers.find((x) => x.id === wg.id);
      assert.equal(fullG.handles_trimming, 1, `Trimming slots must include only handles_trimming=1, got ${wg.name}`);
    }

    const trimS2Days = await req(
      `/api/availability/days?salonId=2&durationMin=150&petType=dog&serviceId=${jackWire.id}&serviceMode=trimming&days=7`
    );
    assert.equal(trimS2Days.status, 200);
    for (const daySummary of trimS2Days.json.days) {
      if (daySummary.dayOfWeek !== 6) {
        // Kateryna (the sole trimming groomer in seed data) works Salon 2 only on Saturdays
        assert.equal(daySummary.freeSlots, 0, `Salon 2 day ${daySummary.date} without trimming groomer should have 0 slots`);
        assert.equal(daySummary.isClosed, true);
      }
    }

    // Booking trimming with non-trimming groomer (Alina) returns 400
    const rejectTrimAlina = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: tuesday,
        startTime: '12:30',
        petType: 'dog',
        serviceId: jackWire.id,
        serviceMode: 'trimming',
        clientName: 'Клієнт Тримінг Помилка',
        clientPhone: '+380971119905',
      },
    });
    assert.equal(rejectTrimAlina.status, 400);

    // Booking trimming with "any" picks trimming groomer Kateryna even when Alina (top) is free
    const trimAny = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: 'any',
        date: tuesday,
        startTime: '12:30',
        petType: 'dog',
        serviceId: jackWire.id,
        serviceMode: 'trimming',
        clientName: 'Клієнт Тримінг ОК',
        clientPhone: '+380971119906',
      },
    });
    assert.equal(trimAny.status, 201);
    assert.equal(trimAny.json.booking.groomer_id, kateryna.id);

    // Non-trimming mode ("complex" = Стрижка) on the same dog_wire service still allows Alina!
    const wireHaircutAlina = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: tuesday,
        startTime: '12:30',
        petType: 'dog',
        serviceId: jackWire.id,
        serviceMode: 'complex',
        clientName: 'Клієнт Стрижка Жорстк.',
        clientPhone: '+380971119907',
      },
    });
    assert.equal(wireHaircutAlina.status, 201);

    // 6. Admin PATCH toggles handles_complex_breeds cleanly
    const patchRes = await req(`/api/admin/groomers/${viktoria.id}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: { handles_complex_breeds: true },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.json.groomer.handles_complex_breeds, 1);

    const slotsAfterEnable = await req(
      `/api/availability/slots?salonId=1&date=${tuesday}&durationMin=120&petType=dog&serviceId=${maltipoo.id}`
    );
    assert.ok(slotsAfterEnable.json.workingGroomers.some((g) => g.id === viktoria.id));

    // Revert toggle back to 0
    await req(`/api/admin/groomers/${viktoria.id}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: { handles_complex_breeds: false },
    });
  });

  it('enforces anti-abuse security: strict UA phone, honeypot, horizon cap, ownership checks, per-phone limit, and live IP rate limiting', async () => {
    const boot = await req('/api/bootstrap');
    const york = boot.json.services.find((s) => s.breed_name === 'Йорк' && s.weight_label === 'до 4 кг');
    const thu = addDays(nextWeekday(4), 21);

    // 1. Strict UA phone validation rejects 13-digit CS-script numbers, invalid prefixes, and short numbers
    for (const badPhone of ['+3809726778500', '+380001234567', '1234567890', '+48123456789', 'abc']) {
      const badPhoneRes = await req('/api/bookings', {
        method: 'POST',
        body: {
          salonId: 1,
          groomerId: 'any',
          date: thu,
          startTime: '10:00',
          petType: 'dog',
          serviceId: york.id,
          clientName: 'Тест Телефон',
          clientPhone: badPhone,
        },
      });
      assert.equal(badPhoneRes.status, 400, `Phone ${badPhone} must be rejected with 400`);
    }

    // 2. Honeypot rejection
    const hpRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: 'any',
        date: thu,
        startTime: '10:00',
        petType: 'dog',
        serviceId: york.id,
        clientName: 'Бот',
        clientPhone: '+380971231234',
        website: 'https://spam.example',
      },
    });
    assert.equal(hpRes.status, 400, 'Filled honeypot field must return 400');

    // 3. Far-future booking date (> 90 days) must be rejected
    const tooFarDate = addDays(boot.json.kyivNow.date, 120);
    const farRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: 'any',
        date: tooFarDate,
        startTime: '10:00',
        petType: 'dog',
        serviceId: york.id,
        clientName: 'Далека Дата',
        clientPhone: '+380971231234',
      },
    });
    assert.equal(farRes.status, 400, 'Bookings > 90 days ahead must return 400');

    // 4. Per-phone active upcoming booking cap (max 4 active bookings per phone)
    const spamPhone = '+380975550099';
    const createdCodes = [];
    const capDays = [addDays(nextWeekday(1), 28), addDays(nextWeekday(2), 28)];
    const capTimes = ['10:00', '12:30'];
    for (const d of capDays) {
      for (const t of capTimes) {
        const okRes = await req('/api/bookings', {
          method: 'POST',
          body: {
            salonId: 1,
            groomerId: 'any',
            date: d,
            startTime: t,
            petType: 'dog',
            serviceId: york.id,
            clientName: 'Багато Записів',
            clientPhone: spamPhone,
          },
        });
        assert.equal(okRes.status, 201, `Booking ${createdCodes.length + 1} for ${spamPhone} should succeed`);
        createdCodes.push(okRes.json.booking);
      }
    }
    const fifthRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: 'any',
        date: addDays(nextWeekday(3), 28),
        startTime: '10:00',
        petType: 'dog',
        serviceId: york.id,
        clientName: 'Пятий Запис',
        clientPhone: spamPhone,
      },
    });
    assert.equal(fifthRes.status, 429, '5th active upcoming booking for the same phone must be blocked with 429');

    // 5. Ownership checks: wrong phone cannot lookup by code, cannot cancel, cannot fetch .ics
    const sampleBk = createdCodes[0];
    const wrongLookup = await req(`/api/bookings/lookup?code=${sampleBk.booking_code}&phone=+380970000001`);
    assert.equal(wrongLookup.status, 200);
    assert.equal(wrongLookup.json.bookings.length, 0, 'Wrong phone must not reveal booking details');

    const wrongCancel = await req(`/api/bookings/${sampleBk.booking_code}/cancel`, {
      method: 'POST',
      body: { phone: '+380970000001' },
    });
    assert.equal(wrongCancel.status, 403, 'Wrong phone must be rejected with 403 on cancel');

    const tokenCancel = await req(`/api/bookings/${sampleBk.booking_code}/cancel`, {
      method: 'POST',
      body: { token: sampleBk.manage_token },
    });
    assert.equal(tokenCancel.status, 200, 'Valid manage_token must allow owner cancellation');

    // 6. Live IP rate limiting on a real production-configured server instance (rate limits ENABLED)
    const rlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimchik-rl-'));
    const rlPort = 3700 + Math.floor(Math.random() * 150);
    const rlBase = `http://127.0.0.1:${rlPort}`;
    const rlEnv = {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(rlPort),
      DATA_DIR: rlDir,
      SESSION_SECRET: 'rl-test-secret-123',
    };
    delete rlEnv.BIMCHIK_DISABLE_RATE_LIMIT;

    const rlProc = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: rlEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      let ready = false;
      for (let i = 0; i < 40; i++) {
        try {
          const r = await fetch(`${rlBase}/api/health`);
          if (r.ok) {
            ready = true;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(ready, 'Rate-limited server failed to start');

      // Security headers check
      const healthRes = await fetch(`${rlBase}/api/health`);
      assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(healthRes.headers.get('x-frame-options'), 'SAMEORIGIN');

      // Rapid booking flood simulation (like CS script): 2 allowed in 60s, 3rd returns 429 with Retry-After!
      const rlBoot = await (await fetch(`${rlBase}/api/bootstrap`)).json();
      const rlYork = rlBoot.services.find((s) => s.breed_name === 'Йорк' && s.weight_label === 'до 4 кг');
      const rlDay = addDays(nextWeekday(3), 14);

      const postBook = (phone) =>
        fetch(`${rlBase}/api/bookings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            salonId: 1,
            groomerId: 'any',
            date: rlDay,
            startTime: '10:00',
            petType: 'dog',
            serviceId: rlYork.id,
            clientName: 'Швидкий Тест',
            clientPhone: phone,
          }),
        });

      const b1 = await postBook('+380971001001');
      const b2 = await postBook('+380971001002');
      const b3 = await postBook('+380971001003');
      assert.equal(b1.status, 201, '1st booking within burst limit should succeed');
      assert.equal(b2.status, 201, '2nd booking within burst limit should succeed');
      assert.equal(b3.status, 429, '3rd rapid booking within 60s must be blocked with 429');
      assert.ok(Number(b3.headers.get('retry-after')) >= 1, '429 response must include Retry-After header');

      // Login brute-force protection: 11th attempt within 15 min returns 429
      let lastLoginStatus = 0;
      for (let i = 0; i < 11; i++) {
        const lr = await fetch(`${rlBase}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'admin', password: `wrong-pass-${i}` }),
        });
        lastLoginStatus = lr.status;
      }
      assert.equal(lastLoginStatus, 429, '11th login attempt within 15 min must be rate-limited (429)');
    } finally {
      rlProc.kill('SIGTERM');
      fs.rmSync(rlDir, { recursive: true, force: true });
    }
  });

  it('allows public booking with phone only (all other fields optional) and admin booking with all fields optional', async () => {
    const boot = await req('/api/bootstrap');
    const york = boot.json.services.find((s) => s.breed_name === 'Йорк' && s.weight_label === 'до 4 кг');
    const alina = boot.json.groomers.find((g) => g.slug === 'alina');
    const futureDay = addDays(nextWeekday(2), 35);

    // 1. Public booking with ONLY phone (empty clientName, petName, clientInstagram, clientNotes) succeeds (201)
    const phoneOnlyPublic = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: futureDay,
        startTime: '10:00',
        petType: 'dog',
        serviceId: york.id,
        clientPhone: '0974445566',
      },
    });
    assert.equal(phoneOnlyPublic.status, 201, 'Public booking with phone only (no name/ig/pet) must succeed');
    assert.equal(phoneOnlyPublic.json.booking.client_name, '');
    assert.equal(phoneOnlyPublic.json.booking.client_phone, '+380974445566');

    // Public booking without phone is STILL rejected (400)
    const noPhonePublic = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: futureDay,
        startTime: '12:30',
        petType: 'dog',
        serviceId: york.id,
        clientName: 'Без Телефону',
        clientPhone: '',
      },
    });
    assert.equal(noPhonePublic.status, 400, 'Public booking without phone must still return 400');

    // 2. Admin booking works with ALL fields optional (no phone, no instagram, no name, no breed, no service, no price)
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    // 2a. Admin booking with ONLY Instagram (no phone, no name, no breed, no price)
    const igOnlyAdmin = await req('/api/admin/bookings', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: futureDay,
        startTime: '12:30',
        clientInstagram: '@only_ig_client',
      },
    });
    assert.equal(igOnlyAdmin.status, 201, 'Admin booking with only Instagram (no phone/name/breed) must succeed');
    assert.equal(igOnlyAdmin.json.booking.client_phone, '');
    assert.equal(igOnlyAdmin.json.booking.client_name, '');
    assert.equal(igOnlyAdmin.json.booking.client_instagram, '@only_ig_client');
    assert.equal(igOnlyAdmin.json.booking.total_price, 0);
    assert.equal(igOnlyAdmin.json.booking.price_display, '');

    // 2b. Admin booking with ALL text/contact/price fields completely empty
    const completelyBlankAdmin = await req('/api/admin/bookings', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: futureDay,
        startTime: '15:00',
        breedName: '',
        serviceTitle: '',
        clientName: '',
        clientPhone: '',
        clientInstagram: '',
        totalPrice: '',
      },
    });
    assert.equal(completelyBlankAdmin.status, 201, 'Admin booking with all optional fields blank must succeed');
    const blankBk = completelyBlankAdmin.json.booking;
    assert.equal(blankBk.client_name, '');
    assert.equal(blankBk.client_phone, '');
    assert.equal(blankBk.client_instagram, '');
    assert.equal(blankBk.breed_name, '');
    assert.equal(blankBk.service_title, '');
    assert.equal(blankBk.total_price, 0);

    // 2c. Admin booking with completely empty JSON body {} (uses safe defaults + force)
    const emptyBodyAdmin = await req('/api/admin/bookings', {
      method: 'POST',
      cookie: aCookie,
      body: { force: true },
    });
    assert.equal(emptyBodyAdmin.status, 201, 'Admin booking with empty fields must fall back to defaults and succeed');

    // 2d. Admin PATCH can fill in and later clear client/pet/breed/phone/price fields
    const patchFill = await req(`/api/admin/bookings/${blankBk.id}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: {
        clientName: 'Марія',
        clientPhone: '+380971112299',
        petName: 'Луна',
        breedName: 'Шпіц',
        serviceTitle: 'Повний комплекс · Шпіц',
        totalPrice: 1300,
      },
    });
    assert.equal(patchFill.status, 200);
    assert.equal(patchFill.json.booking.client_name, 'Марія');
    assert.equal(patchFill.json.booking.client_phone, '+380971112299');
    assert.equal(patchFill.json.booking.breed_name, 'Шпіц');
    assert.equal(patchFill.json.booking.total_price, 1300);

    const patchClear = await req(`/api/admin/bookings/${blankBk.id}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: {
        clientName: '',
        clientPhone: '',
        client_instagram: '',
        totalPrice: '',
      },
    });
    assert.equal(patchClear.status, 200);
    assert.equal(patchClear.json.booking.client_name, '');
    assert.equal(patchClear.json.booking.client_phone, '');
    assert.equal(patchClear.json.booking.total_price, 0);
    assert.equal(patchClear.json.booking.price_display, '');
  });

  it('allows overlapping booking slots in Admin panel (POST & PATCH) while keeping client bookings strictly non-overlapping (409)', async () => {
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    const boot = await req('/api/bootstrap');
    const york = boot.json.services.find((s) => s.breed_name === 'Йорк' && s.weight_label === 'до 4 кг');
    const alina = boot.json.groomers.find((g) => g.slug === 'alina');
    const overlapDay = addDays(nextWeekday(3), 42); // clean Wednesday 6 weeks out

    // 1. Admin creates 1st booking for Alina at 10:00–12:00
    const b1 = await req('/api/admin/bookings', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: overlapDay,
        startTime: '10:00',
        durationMin: 120,
        breedName: 'Йорк',
        petName: 'Перший',
      },
    });
    assert.equal(b1.status, 201);
    assert.equal(b1.json.overlapCount, 0);

    // 2. Admin creates 2nd overlapping booking on the EXACT same time (10:00–12:00) WITHOUT force -> 201!
    const b2 = await req('/api/admin/bookings', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: overlapDay,
        startTime: '10:00',
        durationMin: 120,
        breedName: 'Шпіц',
        petName: 'Другий',
      },
    });
    assert.equal(b2.status, 201, 'Admin must be able to overlap bookings on the exact same slot');
    assert.equal(b2.json.overlapCount, 1);

    // 3. Admin creates 3rd partially overlapping booking (10:30–11:30) -> 201!
    const b3 = await req('/api/admin/bookings', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: overlapDay,
        startTime: '10:30',
        durationMin: 60,
        breedName: 'Чихуахуа',
        petName: 'Третій',
      },
    });
    assert.equal(b3.status, 201, 'Admin must be able to create partially overlapping booking');
    assert.equal(b3.json.overlapCount, 2);

    // 4. Admin creates booking at 15:00 then moves (PATCH) it directly on top of 10:00–12:00 -> 200!
    const b4 = await req('/api/admin/bookings', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: overlapDay,
        startTime: '15:00',
        durationMin: 90,
        breedName: 'Мопс',
        petName: 'Перенесений',
      },
    });
    assert.equal(b4.status, 201);

    const moved = await req(`/api/admin/bookings/${b4.json.booking.id}`, {
      method: 'PATCH',
      cookie: aCookie,
      body: { startTime: '11:00', durationMin: 60 },
    });
    assert.equal(moved.status, 200, 'Admin PATCH must allow moving booking onto an overlapping time');
    assert.equal(moved.json.overlapCount, 3);

    // 5. Admin calendar returns all 4 overlapping bookings for Alina on that date
    const cal = await req(`/api/admin/calendar?startDate=${overlapDay}&days=1`, { cookie: aCookie });
    assert.equal(cal.status, 200);
    const alinaBookings = cal.json.days[0].bookings.filter((x) => x.groomer_id === alina.id);
    assert.equal(alinaBookings.length, 4, 'Calendar must expose all 4 stacked bookings for Alina');

    // 6. Public client booking MUST STILL strictly forbid overlapping on Alina at 10:00 (409), even if force: true is passed!
    const clientAttempt = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: overlapDay,
        startTime: '10:00',
        petType: 'dog',
        serviceId: york.id,
        clientPhone: '+380971239988',
        force: true,
      },
    });
    assert.equal(clientAttempt.status, 409, 'Client booking must NEVER be allowed to overlap even with force:true');

    // Public availability for Alina shows 10:00 unavailable
    const pubSlots = await req(
      `/api/availability/slots?salonId=1&date=${overlapDay}&durationMin=120&petType=dog&groomerId=${alina.id}`
    );
    assert.equal(pubSlots.status, 200);
    assert.equal(pubSlots.json.slots.find((s) => s.time === '10:00').available, false);
  });

  it('serves shared Admin-style read-only calendar in Groomer cabinet with all groomers, both salon strips, comments, and blocks groomer edits (403)', async () => {
    // 1. Unauthenticated rejected
    assert.equal((await req('/api/groomer/calendar')).status, 401);

    // 2. Admin creates a booking for Alina with a client comment on a clean upcoming day
    const aLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'bimchik2026' },
    });
    assert.equal(aLogin.status, 200);
    const aCookie = aLogin.setCookie[0].split(';')[0];

    const boot = await req('/api/bootstrap');
    const alina = boot.json.groomers.find((g) => g.slug === 'alina');
    const viktoria = boot.json.groomers.find((g) => g.slug === 'viktoria');
    const calDay = addDays(nextWeekday(4), 49);

    const bkAlina = await req('/api/admin/bookings', {
      method: 'POST',
      cookie: aCookie,
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: calDay,
        startTime: '10:00',
        durationMin: 120,
        breedName: 'Мальтіпу',
        petName: 'Тедді',
        clientName: 'Ольга',
        clientPhone: '+380971112288',
        clientNotes: 'Боїться фену, не стригти вушка',
      },
    });
    assert.equal(bkAlina.status, 201);

    // 3. Log in as Viktoria (another groomer) and fetch /api/groomer/calendar
    const gLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'viktoria', password: '1234' },
    });
    assert.equal(gLogin.status, 200);
    const gCookie = gLogin.setCookie[0].split(';')[0];

    const gCalDay = await req(`/api/groomer/calendar?startDate=${calDay}&days=1`, { cookie: gCookie });
    assert.equal(gCalDay.status, 200);
    assert.equal(gCalDay.json.readOnly, true);
    assert.equal(gCalDay.json.currentGroomerId, viktoria.id);
    assert.equal(gCalDay.json.salons.length, 2, 'Groomer calendar must show both salons');
    assert.ok(gCalDay.json.groomers.length >= 6, 'Groomer calendar must list all active groomers');
    assert.equal(gCalDay.json.kpi.expectedRevenue, undefined, 'Groomer calendar must not leak salon revenue');
    assert.equal(gCalDay.json.kpi.perSalon[0].revenue, undefined, 'Per-salon revenue must be omitted for groomers');

    const dayObj = gCalDay.json.days[0];
    assert.ok(Array.isArray(dayObj.salonShifts['1']), 'Salon 1 strip must be present');
    assert.ok(Array.isArray(dayObj.salonShifts['2']), 'Salon 2 strip must be present');

    const visibleAlinaBk = dayObj.bookings.find((b) => b.id === bkAlina.json.booking.id);
    assert.ok(visibleAlinaBk, 'Viktoria must see Alina booking on the shared calendar');
    assert.equal(visibleAlinaBk.client_notes, 'Боїться фену, не стригти вушка');

    // Week mode (7 days) also works
    const gCalWeek = await req(`/api/groomer/calendar?startDate=${calDay}&days=7`, { cookie: gCookie });
    assert.equal(gCalWeek.status, 200);
    assert.equal(gCalWeek.json.days.length, 7);

    // 4. Groomer MUST NOT be allowed to edit any booking (403 on both groomer & admin booking edit routes)
    const editGroomerRoute = await req(`/api/groomer/bookings/${bkAlina.json.booking.id}`, {
      method: 'PATCH',
      cookie: gCookie,
      body: { status: 'completed' },
    });
    assert.equal(editGroomerRoute.status, 403, 'Groomer must not be able to edit bookings via PATCH /api/groomer/bookings/:id');

    const editAdminRoute = await req(`/api/admin/bookings/${bkAlina.json.booking.id}`, {
      method: 'PATCH',
      cookie: gCookie,
      body: { status: 'completed' },
    });
    assert.equal(editAdminRoute.status, 403, 'Groomer must not be able to edit bookings via /api/admin/bookings/:id');
  });
});
