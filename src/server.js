const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const cookieParser = require('cookie-parser');
const { initDb } = require('./db');
const { attachUser } = require('./auth');
const { createAuthRouter } = require('./routes/auth');
const { createPublicRouter } = require('./routes/public');
const { createGroomerRouter } = require('./routes/groomer');
const { createAdminRouter } = require('./routes/admin');
const { handleTelegramWebhook } = require('./telegram');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(path.join(UPLOADS_DIR, 'groomers'), { recursive: true });

const db = initDb();
const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(express.json({ limit: '5mb' }));
app.use(cookieParser());
app.use(attachUser(db));

app.get('/api/health', (req, res) => {
  try {
    const row = db.prepare('SELECT COUNT(*) AS salons FROM salons').get();
    res.json({ ok: true, service: 'bimchik', salons: row.salons });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'db_error' });
  }
});

// Telegram Bot webhook (verified via X-Telegram-Bot-Api-Secret-Token)
app.post('/api/telegram/webhook', (req, res) => handleTelegramWebhook(db, req, res));

// API routes
app.use('/api/auth', createAuthRouter(db));
app.use('/api', createPublicRouter(db));
app.use('/api/groomer', createGroomerRouter(db));
app.use('/api/admin', createAdminRouter(db));

// Persistent user-uploaded assets (groomer photos) + static assets
app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '7d' }));
app.use('/images', express.static(path.join(PUBLIC_DIR, 'images'), { maxAge: '1d' }));
app.use(express.static(PUBLIC_DIR, { maxAge: 0, etag: true, lastModified: true }));

// Clean page routes
app.get('/school', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'school.html'));
});

app.get('/groomer', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'groomer.html'));
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});

app.get('/', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Fallback for unknown API routes
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint не знайдено' });
});

app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Внутрішня помилка сервера' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`BIMCHIK server running on http://localhost:${PORT}`);
});
