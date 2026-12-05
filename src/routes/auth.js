const express = require('express');
const { verifyPassword, setSessionCookie, clearSessionCookie } = require('../auth');

function createAuthRouter(db) {
  const router = express.Router();

  router.get('/me', (req, res) => {
    if (!req.user) return res.json({ user: null });
    let groomer = null;
    if (req.user.groomer_id) {
      groomer = db
        .prepare(
          `SELECT g.*, s.short_name AS primary_salon_name
           FROM groomers g
           LEFT JOIN salons s ON s.id = g.primary_salon_id
           WHERE g.id = ?`
        )
        .get(req.user.groomer_id);
    }
    res.json({ user: req.user, groomer });
  });

  router.get('/demo-accounts', (req, res) => {
    const accounts = db
      .prepare(
        `SELECT u.username, u.role, u.display_name, g.tier, g.avatar_color, s.short_name AS salon_name
         FROM users u
         LEFT JOIN groomers g ON g.id = u.groomer_id
         LEFT JOIN salons s ON s.id = g.primary_salon_id
         WHERE u.active = 1
         ORDER BY CASE u.role WHEN 'admin' THEN 0 ELSE 1 END, g.sort_order ASC, u.id ASC`
      )
      .all();
    res.json({ accounts });
  });

  router.post('/login', (req, res) => {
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
