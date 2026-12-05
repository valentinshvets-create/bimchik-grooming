# BIMCHIK — Грумінг & Навчання · Дніпро (2 салони)

Повноцінна mobile-first веб-платформа для мережі грумінг-салонів **BIMCHIK** (`@bimchik.ua`, Дніпро) із живою онлайн-записом, перевіркою вільних слотів у реальному часі, кабінетом грумерів та адмін-панеллю на 2 локації.

Домен: **https://bimchik.com.ua**

---

## Деплой на Contabo Cloud VPS 4 + `bimchik.com.ua` (hostiq.ua) + Автодеплой з Antigravity

Проєкт запускається ізольовано на локальному порту `127.0.0.1:3010` у власному Docker-контейнері з постійним сховищем `./data:/app/data`, тому **не конфліктує з іншими сайтами на сервері** (наприклад, «Ейва»).

### Крок 1. DNS на `hostiq.ua`
У кабінеті **hostiq.ua** → DNS-зона домену `bimchik.com.ua` додайте 2 A-записи на IP вашого Contabo VPS:
- `A` · `@` → `<IP_ВАШОГО_CONTABO_VPS>`
- `A` · `www` → `<IP_ВАШОГО_CONTABO_VPS>`

### Крок 2. Одноразове встановлення на Contabo VPS
Підключіться по SSH до вашого Contabo VPS і виконайте одну команду:

```bash
curl -fsSL https://raw.githubusercontent.com/valentinshvets-create/bimchik-grooming/main/deploy/setup-vps.sh | sudo bash
```

Скрипт автоматично:
1. Склонує репозиторій у `/opt/bimchik`
2. Створить `/opt/bimchik/.env` з випадковим `SESSION_SECRET` та портом `3010`
3. Запустить Docker-контейнер (`bimchik-web`) з постійною SQLite-базою у `/opt/bimchik/data/bimchik.db`
4. Додасть окремий Nginx-конфіг `/etc/nginx/sites-available/bimchik.com.ua` (не зачіпаючи інші сайти)

Після оновлення DNS увімкніть безкоштовний SSL-сертифікат:
```bash
sudo certbot --nginx -d bimchik.com.ua -d www.bimchik.com.ua
```
*(Якщо на сервері використовується Caddy замість Nginx — просто додайте блок із `deploy/Caddyfile.snippet` у `/etc/caddy/Caddyfile` і перезавантажте Caddy.)*

### Крок 3. Автодеплой із Antigravity через GitHub Actions
Щоб кожна правка через Antigravity автоматично оновлювала `https://bimchik.com.ua` за ~20 секунд (з автоматичним бекапом БД перед оновленням):

1. На Contabo VPS згенеруйте окремий SSH-ключ для деплою:
   ```bash
   ssh-keygen -t ed25519 -C "github-actions-bimchik" -f ~/.ssh/bimchik_deploy -N ""
   cat ~/.ssh/bimchik_deploy.pub >> ~/.ssh/authorized_keys
   cat ~/.ssh/bimchik_deploy   # скопіюйте приватний ключ для GitHub Secrets
   ```
2. У GitHub-репозиторії відкрийте **Settings → Secrets and variables → Actions → New repository secret** і додайте:
   - `VPS_HOST` — IP вашого Contabo VPS
   - `VPS_USER` — ваш SSH-користувач (наприклад `root`)
   - `VPS_SSH_KEY` — вміст приватного ключа `~/.ssh/bimchik_deploy`
   - `VPS_PORT` *(опціонально, якщо SSH не на `22`)*
   - `VPS_APP_DIR` *(опціонально, за замовчуванням `/opt/bimchik`)*

Після цього будь-який `push` у `main` із чату Antigravity автоматично запускає `deploy/deploy.sh` на сервері, робить бекап `data/bimchik.db`, оновлює контейнер і перевіряє `/api/health`.

---

## Тестові доступи

- **Адмін-панель (`/admin`):** `admin` / `bimchik2026`
- **Кабінет грумера (`/groomer`):** пароль `1234`, логіни: `marina`, `viktoria`, `kateryna`, `alina`, `sofia`, `daryna`

## Локальний запуск (Node.js 22+)

```bash
npm install
npm start
```
