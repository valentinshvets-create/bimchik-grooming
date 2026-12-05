#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$APP_DIR"

echo "==> [BIMCHIK] Deploying in $APP_DIR"

# Load local port if configured
APP_PORT=3010
if [ -f .env ]; then
  PORT_FROM_ENV=$(grep -E '^APP_PORT=' .env | tail -n1 | cut -d'=' -f2- | tr -d ' "\r' || true)
  if [ -n "${PORT_FROM_ENV:-}" ]; then
    APP_PORT="$PORT_FROM_ENV"
  fi
fi

# 1. Backup SQLite database before update (keep last 14 backups)
mkdir -p data/backups
if [ -f data/bimchik.db ]; then
  STAMP=$(date +%Y%m%d-%H%M%S)
  cp data/bimchik.db "data/backups/bimchik-${STAMP}.db"
  ls -1t data/backups/bimchik-*.db 2>/dev/null | tail -n +15 | xargs -r rm -f
  echo "==> Backed up data/bimchik.db -> data/backups/bimchik-${STAMP}.db"
fi

# 2. Pull latest code from GitHub main (data/ and .env are gitignored and untouched)
git fetch origin main
git reset --hard origin/main

# 3. Rebuild and restart container (or fallback to PM2 if Docker is not installed)
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  docker compose up -d --build --remove-orphans
elif command -v pm2 >/dev/null 2>&1; then
  npm ci --omit=dev || npm install --omit=dev
  PORT="$APP_PORT" pm2 reload bimchik || PORT="$APP_PORT" pm2 start src/server.js --name bimchik
  pm2 save
else
  echo "ERROR: Neither 'docker compose' nor 'pm2' found on server." >&2
  exit 1
fi

# 4. Health check
echo "==> Checking http://127.0.0.1:${APP_PORT}/api/health"
for i in $(seq 1 15); do
  if curl -fsS "http://127.0.0.1:${APP_PORT}/api/health" >/dev/null 2>&1; then
    echo "==> BIMCHIK is healthy on port ${APP_PORT}!"
    exit 0
  fi
  sleep 2
done

echo "ERROR: BIMCHIK health check failed on port ${APP_PORT}" >&2
if command -v docker >/dev/null 2>&1; then
  docker compose logs --tail=50
fi
exit 1
