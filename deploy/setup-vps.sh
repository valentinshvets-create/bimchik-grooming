#!/usr/bin/env bash
set -euo pipefail

# Одноразове безпечне встановлення BIMCHIK на Contabo Cloud VPS поруч з іншими сайтами
# Запуск на сервері:
#   curl -fsSL https://raw.githubusercontent.com/valentinshvets-create/bimchik-grooming/main/deploy/setup-vps.sh | sudo bash

REPO_URL="https://github.com/valentinshvets-create/bimchik-grooming.git"
APP_DIR="${APP_DIR:-/opt/bimchik}"
APP_PORT="${APP_PORT:-3010}"
DOMAIN="bimchik.com.ua"

echo "==> 1. Перевірка директорії ${APP_DIR}"
if [ -d "${APP_DIR}/.git" ]; then
  echo "    Репозиторій вже існує, оновлюємо..."
  git -C "$APP_DIR" fetch origin main
  git -C "$APP_DIR" reset --hard origin/main
else
  mkdir -p "$APP_DIR"
  git clone "$REPO_URL" "$APP_DIR"
fi

cd "$APP_DIR"
mkdir -p data data/backups

echo "==> 2. Налаштування .env (без перезапису існуючого)"
if [ ! -f .env ]; then
  SECRET=$(openssl rand -hex 32)
  cat > .env <<EOF
APP_PORT=${APP_PORT}
SESSION_SECRET=${SECRET}
EOF
  chmod 600 .env
  echo "    Створено .env з портом ${APP_PORT} та унікальним SESSION_SECRET"
else
  echo "    .env вже існує — залишаємо без змін"
fi

echo "==> 3. Запуск контейнера/сервісу на 127.0.0.1:${APP_PORT}"
chmod +x deploy/deploy.sh
APP_DIR="$APP_DIR" bash deploy/deploy.sh

echo "==> 4. Налаштування веб-сервера для ${DOMAIN}"
if command -v nginx >/dev/null 2>&1 && [ -d /etc/nginx/sites-available ]; then
  sed "s/127\.0\.0\.1:3010/127.0.0.1:${APP_PORT}/g" deploy/nginx-bimchik.conf > /etc/nginx/sites-available/bimchik.com.ua
  ln -sf /etc/nginx/sites-available/bimchik.com.ua /etc/nginx/sites-enabled/bimchik.com.ua
  nginx -t && systemctl reload nginx
  echo "    Nginx налаштовано для ${DOMAIN} -> 127.0.0.1:${APP_PORT}"
  echo "    Щоб увімкнути HTTPS після прописування DNS на hostiq.ua, виконайте:"
  echo "      sudo certbot --nginx -d ${DOMAIN} -d www.${DOMAIN}"
elif command -v caddy >/dev/null 2>&1; then
  echo "    Виявлено Caddy. Додайте вміст ${APP_DIR}/deploy/Caddyfile.snippet у /etc/caddy/Caddyfile та виконайте: sudo systemctl reload caddy"
else
  echo "    Веб-сервер Nginx/Caddy не знайдено автоматично — проксійте ${DOMAIN} на 127.0.0.1:${APP_PORT}"
fi

echo ""
echo "================================================================"
echo " ГОТОВО! BIMCHIK працює локально на http://127.0.0.1:${APP_PORT}"
echo " Дані SQLite зберігаються у: ${APP_DIR}/data/bimchik.db"
echo "================================================================"
