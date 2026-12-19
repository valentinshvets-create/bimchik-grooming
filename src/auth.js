const crypto = require('node:crypto');

const SESSION_COOKIE = 'bimchik_session';
const SESSION_SECRET = process.env.SESSION_SECRET || 'bimchik-dnipro-grooming-secret-2026-v1';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const stored = Buffer.from(keyHex, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function signPayload(payloadObj) {
  const json = JSON.stringify(payloadObj);
  const data = Buffer.from(json, 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(data)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function setSessionCookie(res, user, req = null) {
  const token = signPayload({
    uid: user.id,
    role: user.role,
    groomerId: user.groomer_id || null,
    exp: Date.now() + SESSION_TTL_MS,
  });
  const isHttps = Boolean(
    req && (req.secure || String(req.headers?.['x-forwarded-proto'] || '').includes('https'))
  );
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps,
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

function attachUser(db) {
  return (req, res, next) => {
    const token = req.cookies?.[SESSION_COOKIE];
    const payload = verifyToken(token);
    if (!payload) {
      req.user = null;
      return next();
    }
    const row = db
      .prepare(
        `SELECT u.id, u.username, u.role, u.display_name, u.groomer_id,
                g.tier AS groomer_tier, g.avatar_color
         FROM users u
         LEFT JOIN groomers g ON g.id = u.groomer_id
         WHERE u.id = ? AND u.active = 1`
      )
      .get(payload.uid);
    req.user = row || null;
    next();
  };
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Потрібна авторизація' });
    }
    if (roles.length && !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Недостатньо прав доступу' });
    }
    next();
  };
}

function signBookingToken(bookingCode, clientPhone) {
  const normalizedCode = String(bookingCode || '').trim().toUpperCase();
  const normalizedDigits = String(clientPhone || '').replace(/\D/g, '');
  if (!normalizedCode || !normalizedDigits) return '';
  return crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`booking:${normalizedCode}:${normalizedDigits}`)
    .digest('hex')
    .slice(0, 24);
}

function verifyBookingToken(token, bookingCode, clientPhone) {
  const provided = String(token || '').trim().toLowerCase();
  const expected = signBookingToken(bookingCode, clientPhone);
  if (!provided || !expected || provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'));
}

module.exports = {
  hashPassword,
  verifyPassword,
  setSessionCookie,
  clearSessionCookie,
  attachUser,
  requireRole,
  signBookingToken,
  verifyBookingToken,
};
