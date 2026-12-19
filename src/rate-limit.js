/**
 * Zero-dependency in-memory sliding-window rate limiter for Express routes.
 * Respects Express `req.ip` (works accurately behind Caddy/Nginx with `trust proxy = 1`).
 */

const MAX_TRACKED_KEYS = 20000;

function extractClientIp(req) {
  const raw = String(req.ip || req.socket?.remoteAddress || 'unknown').trim();
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function isRateLimitingDisabled() {
  return process.env.NODE_ENV !== 'production' && process.env.BIMCHIK_DISABLE_RATE_LIMIT === '1';
}

function createRateLimiter({
  name = 'default',
  windowMs = 60 * 1000,
  max = 10,
  message = 'Забагато запитів. Спробуйте трохи пізніше.',
  keyGenerator = extractClientIp,
  skip = null,
} = {}) {
  /** @type {Map<string, number[]>} */
  const hitsByKey = new Map();

  const cleanupIntervalMs = Math.max(30_000, Math.min(windowMs, 5 * 60_000));
  const timer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of hitsByKey.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        hitsByKey.delete(key);
      } else {
        hitsByKey.set(key, fresh);
      }
    }
  }, cleanupIntervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  return function rateLimitMiddleware(req, res, next) {
    if (isRateLimitingDisabled()) return next();
    if (typeof skip === 'function' && skip(req)) return next();

    const now = Date.now();
    const cutoff = now - windowMs;
    const rawKey = keyGenerator(req);
    const key = `${name}:${rawKey}`;

    const prev = hitsByKey.get(key);
    const recent = prev ? prev.filter((ts) => ts > cutoff) : [];

    if (recent.length >= max) {
      const oldestInWindow = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('X-RateLimit-Reset', String(Math.ceil((oldestInWindow + windowMs) / 1000)));
      return res.status(429).json({
        error: message,
        retryAfterSec,
      });
    }

    recent.push(now);
    if (!hitsByKey.has(key) && hitsByKey.size >= MAX_TRACKED_KEYS) {
      const firstKey = hitsByKey.keys().next().value;
      if (firstKey !== undefined) hitsByKey.delete(firstKey);
    }
    hitsByKey.set(key, recent);

    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - recent.length)));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil((recent[0] + windowMs) / 1000)));
    return next();
  };
}

module.exports = {
  createRateLimiter,
  extractClientIp,
};
