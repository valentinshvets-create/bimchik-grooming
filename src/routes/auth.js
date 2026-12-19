const express = require('express');
const { verifyPassword, setSessionCookie, clearSessionCookie } = require('../auth');
const { createRateLimiter } = require('../rate-limit');

function createAuthRouter(db) {
  const router = express.Router();

  const loginLimiter = createRateLimiter({
    name: 'auth-login',
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: 'Забагато спроб входу. Зачекайте 15 хвилин і спробуйте ще раз.',
  });

  router.get('/me', (req, res) => {
    if (!req.user) return res.json({ user: null });
    let groomer = null;
    if (req.user.groomer_id) {
      groomer = db
        .prepare('SELECT * FROM groomers WHERE id = ?')
        .get(req.user.groomer_id);
    }
    res.json({ user: req.user, groomer });
  });

  router.post('/login', loginLimiter, (req, res) => {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!username || !password) {
      return res.status(400).json({ error: 'Введіть логін та пароль' });
    }

    const user = db
      .prepare('SELECT * FROM users WHERE lower(username) = ? AND active = 1')
      .get(username);

    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Невірний логін або пароль' });
    }

    setSessionCookie(res, user, req);
    res.json({
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        display_name: user.display_name,
        groomer_id: user.groomer_id,
      },
    });
  });

  router.post('/logout', (req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  return router;
}

module.exports = { createAuthRouter };
