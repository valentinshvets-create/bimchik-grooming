const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { computePriceQuote, addDays, getDayOfWeek, getKyivNow } = require('../src/slots');

let serverProc;
let tmpDir;
let baseUrl;

async function req(urlPath, { method = 'GET', body, cookie } = {}) {
  const headers = {};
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
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimchik-test-'));
    const port = 3460 + Math.floor(Math.random() * 200);
    baseUrl = `http://127.0.0.1:${port}`;
    serverProc = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, PORT: String(port), DATA_DIR: tmpDir, SESSION_SECRET: 'test-secret-123' },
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

    for (const p of ['/', '/groomer', '/admin', '/favicon.svg', '/robots.txt', '/sitemap.xml']) {
      const r = await req(p);
      assert.equal(r.status, 200, `Expected 200 for ${p}`);
    }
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

    // Overlapping slot for the same groomer must return 409 Conflict
    const conflictRes = await req('/api/bookings', {
      method: 'POST',
      body: {
        salonId: 1,
        groomerId: alina.id,
        date: wednesday,
        startMin: 660,
        petType: 'dog',
        serviceId: york.id,
        clientName: 'Другий Клієнт',
        clientPhone: '+380979998877',
      },
    });
    assert.equal(conflictRes.status, 409);

    // Lookup by code & phone
    const byCode = await req(`/api/bookings/lookup?q=${bk.booking_code}`);
    assert.equal(byCode.status, 200);
    assert.equal(byCode.json.bookings.length, 1);
    assert.equal(byCode.json.bookings[0].booking_code, bk.booking_code);

    const byPhone = await req('/api/bookings/lookup?q=0971234567');
    assert.equal(byPhone.status, 200);
    assert.ok(byPhone.json.bookings.some((x) => x.booking_code === bk.booking_code));

    // Calendar .ics export
    const ics = await req(`/api/bookings/${bk.booking_code}/calendar.ics`);
    assert.equal(ics.status, 200);
    assert.match(ics.text, /BEGIN:VCALENDAR/);
    assert.match(ics.text, /TZID=Europe\/Kyiv/);
    assert.match(ics.text, new RegExp(bk.booking_code));

    // Cancel frees the slot
    const cancelRes = await req(`/api/bookings/${bk.booking_code}/cancel`, { method: 'POST' });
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

  it('computes accurate price quotes including kitten -20% and trimming mode', () => {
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
});
