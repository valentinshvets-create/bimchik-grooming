const crypto = require('node:crypto');
const { minutesToTime, isBookingEnded } = require('./slots');

const DOW_SHORT = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const MONTHS_GEN = [
  'січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
  'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня',
];

function getApiBase() {
  return String(process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
}

function getSetting(db, key) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  return row ? String(row.value) : null;
}

function setSetting(db, key, value) {
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
  ).run(key, String(value ?? ''));
}

function parseChatIds(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,;]+/);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = String(item || '').trim();
    if (/^-?\d{5,20}$/.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function maskBotToken(token) {
  const s = String(token || '').trim();
  if (!s) return '';
  if (s.length <= 14) return `${s.slice(0, 4)}…${s.slice(-3)}`;
  return `${s.slice(0, 10)}…${s.slice(-4)}`;
}

function ensureWebhookSecret(db) {
  let secret = getSetting(db, 'telegram_webhook_secret');
  if (!secret || secret.length < 16) {
    secret = crypto.randomBytes(24).toString('hex');
    setSetting(db, 'telegram_webhook_secret', secret);
  }
  return secret;
}

function getSeenChats(db) {
  try {
    const raw = getSetting(db, 'telegram_seen_chats');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function recordSeenChat(db, chat) {
  if (!chat || chat.id === undefined || chat.id === null) return;
  const id = String(chat.id);
  const title =
    chat.title ||
    [chat.first_name, chat.last_name].filter(Boolean).join(' ').trim() ||
    (chat.username ? `@${chat.username}` : `Chat ${id}`);
  const entry = {
    id,
    title,
    username: chat.username ? `@${chat.username}` : '',
    type: chat.type || 'private',
    seenAt: new Date().toISOString(),
  };
  const existing = getSeenChats(db).filter((c) => String(c.id) !== id);
  existing.unshift(entry);
  setSetting(db, 'telegram_seen_chats', JSON.stringify(existing.slice(0, 15)));
}

function getTelegramConfig(db) {
  const dbToken = getSetting(db, 'telegram_bot_token');
  const envToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const botToken = dbToken !== null ? dbToken.trim() : envToken;

  const dbChats = getSetting(db, 'telegram_chat_ids');
  const envChats = String(process.env.TELEGRAM_CHAT_ID || '').trim();
  const chatIds = parseChatIds(dbChats !== null ? dbChats : envChats);

  const dbEnabled = getSetting(db, 'telegram_enabled');
  const enabled =
    dbEnabled !== null
      ? dbEnabled === '1'
      : Boolean(envToken && parseChatIds(envChats).length > 0);

  const dbNotifyCancelled = getSetting(db, 'telegram_notify_cancelled');
  const notifyCancelled = dbNotifyCancelled !== null ? dbNotifyCancelled === '1' : true;

  const dbNotifyAdmin = getSetting(db, 'telegram_notify_admin_created');
  const notifyAdminCreated = dbNotifyAdmin === '1';

  const dbBaseUrl = getSetting(db, 'telegram_public_base_url');
  const publicBaseUrl = String(
    dbBaseUrl !== null && dbBaseUrl.trim()
      ? dbBaseUrl.trim()
      : process.env.PUBLIC_BASE_URL || 'https://bimchik.com.ua'
  ).replace(/\/+$/, '');

  return {
    enabled,
    botToken,
    botUsername: getSetting(db, 'telegram_bot_username') || '',
    botFirstName: getSetting(db, 'telegram_bot_first_name') || '',
    chatIds,
    notifyCancelled,
    notifyAdminCreated,
    publicBaseUrl,
    webhookSecret: ensureWebhookSecret(db),
    webhookActive: getSetting(db, 'telegram_webhook_active') === '1',
    lastError: getSetting(db, 'telegram_last_error') || '',
    lastSentAt: getSetting(db, 'telegram_last_sent_at') || '',
    seenChats: getSeenChats(db),
    tokenSource: dbToken !== null ? 'db' : envToken ? 'env' : 'none',
  };
}

function getPublicTelegramConfig(db) {
  const cfg = getTelegramConfig(db);
  return {
    enabled: cfg.enabled,
    hasToken: Boolean(cfg.botToken),
    maskedToken: maskBotToken(cfg.botToken),
    botUsername: cfg.botUsername,
    botFirstName: cfg.botFirstName,
    chatIds: cfg.chatIds,
    chatIdsText: cfg.chatIds.join(', '),
    notifyCancelled: cfg.notifyCancelled,
    notifyAdminCreated: cfg.notifyAdminCreated,
    publicBaseUrl: cfg.publicBaseUrl,
    webhookActive: cfg.webhookActive,
    lastError: cfg.lastError,
    lastSentAt: cfg.lastSentAt,
    seenChats: cfg.seenChats,
  };
}

async function callTelegramApi(botToken, method, payload = {}) {
  if (!botToken) return { ok: false, description: 'Bot token не налаштований' };
  const url = `${getApiBase()}/bot${botToken}/${method}`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(7000),
    });
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object') {
      return { ok: false, error_code: res.status, description: `HTTP ${res.status}` };
    }
    return data;
  } catch (err) {
    return { ok: false, description: err.message || 'Помилка зʼєднання з Telegram API' };
  }
}

function escapeHtmlTg(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatDateUk(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return String(dateStr || '');
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return `${DOW_SHORT[dt.getUTCDay()]}, ${d} ${MONTHS_GEN[m - 1]}`;
}

function formatInstagramHtml(ig) {
  const raw = String(ig || '').trim().replace(/^@+/, '');
  if (!raw) return '';
  const safeHandle = escapeHtmlTg(raw);
  return `<a href="https://www.instagram.com/${encodeURIComponent(raw)}/">@${safeHandle}</a>`;
}

function formatNewBookingMessage(booking, { statusOverride } = {}) {
  const status = statusOverride || booking.status || 'pending';
  const startTime = booking.start_time || minutesToTime(booking.start_min);
  const endTime = booking.end_time || minutesToTime(booking.end_min);
  const addons = Array.isArray(booking.addons)
    ? booking.addons
    : (() => {
        try {
          return JSON.parse(booking.addons_json || '[]');
        } catch {
          return [];
        }
      })();

  let header;
  if (status === 'confirmed' && statusOverride === 'confirmed') {
    header = `✅ <b>Запис підтверджено · ${escapeHtmlTg(booking.booking_code)}</b>`;
  } else if (status === 'cancelled' && statusOverride === 'cancelled') {
    header = `❌ <b>Запис скасовано · ${escapeHtmlTg(booking.booking_code)}</b>`;
  } else if (booking.created_by === 'admin') {
    header = `📋 <b>Новий запис (адмін) · ${escapeHtmlTg(booking.booking_code)}</b>`;
  } else {
    header = `🐾 <b>Новий онлайн-запис · ${escapeHtmlTg(booking.booking_code)}</b>`;
  }

  const petIcon = booking.pet_type === 'cat' ? '🐱' : '🐶';
  const petParts = [booking.pet_name, booking.breed_name].filter(Boolean).join(' · ');
  const weightSuffix = booking.pet_weight ? ` (${booking.pet_weight})` : '';
  const petLineText = `${petParts}${weightSuffix}`.trim();

  const lines = [
    header,
    '',
    `📍 <b>Салон:</b> ${escapeHtmlTg(booking.salon_short_name || booking.salon_name || '')}`,
    `✂️ <b>Майстер:</b> ${escapeHtmlTg(booking.groomer_name || '')}`,
    `📅 <b>Дата і час:</b> ${escapeHtmlTg(formatDateUk(booking.date))} · ${escapeHtmlTg(startTime)}–${escapeHtmlTg(endTime)}`,
  ];
  if (petLineText) {
    lines.push(`${petIcon} <b>Улюбленець:</b> ${escapeHtmlTg(petLineText)}`);
  }
  if (booking.service_title) {
    lines.push(`🧴 <b>Послуга:</b> ${escapeHtmlTg(booking.service_title)}`);
  }

  if (addons.length) {
    lines.push(`✨ <b>Додатково:</b> ${escapeHtmlTg(addons.map((a) => a.title || a.breed_name).join(', '))}`);
  }
  const flags = [];
  if (booking.has_mats) flags.push('⚠️ Є ковтуни');
  if (booking.is_kitten) flags.push('🐾 Малюк до 4 міс. (-20%)');
  if (flags.length) lines.push(flags.join(' · '));

  const priceText = booking.price_display || (Number(booking.total_price) > 0 ? `${booking.total_price} грн` : '');
  if (priceText) {
    lines.push(`💰 <b>Вартість:</b> ${escapeHtmlTg(priceText)} (~${Number(booking.duration_min) || 120} хв)`);
  }

  const contactLines = [];
  if (booking.client_name) {
    contactLines.push(`👤 <b>Клієнт:</b> ${escapeHtmlTg(booking.client_name)}`);
  }
  if (booking.client_phone) {
    contactLines.push(`📞 <b>Телефон:</b> ${escapeHtmlTg(booking.client_phone)}`);
  }
  const igHtml = formatInstagramHtml(booking.client_instagram);
  if (igHtml) {
    contactLines.push(`📸 <b>Instagram:</b> ${igHtml}`);
  }
  if (booking.client_notes) {
    contactLines.push(`💬 <b>Коментар:</b> ${escapeHtmlTg(booking.client_notes)}`);
  }
  if (contactLines.length) {
    lines.push('');
    lines.push(...contactLines);
  }

  return lines.join('\n');
}

function buildBookingInlineKeyboard(booking, publicBaseUrl, { showActionButtons = true } = {}) {
  const rows = [];
  if (showActionButtons && booking.status === 'pending') {
    rows.push([
      { text: '✅ Підтвердити', callback_data: `confirm:${booking.id}` },
      { text: '❌ Скасувати', callback_data: `cancel:${booking.id}` },
    ]);
  }

  const linkRow = [];
  if (publicBaseUrl && /^https:\/\//i.test(publicBaseUrl)) {
    linkRow.push({ text: '🔗 Адмін-панель', url: `${publicBaseUrl}/admin` });
  }
  const igHandle = String(booking.client_instagram || '').trim().replace(/^@+/, '');
  if (igHandle) {
    linkRow.push({ text: '📸 Instagram', url: `https://www.instagram.com/${encodeURIComponent(igHandle)}/` });
  }
  if (linkRow.length) rows.push(linkRow);

  return rows.length ? { inline_keyboard: rows } : undefined;
}

async function notifyNewBooking(db, booking) {
  try {
    const cfg = getTelegramConfig(db);
    if (!cfg.enabled || !cfg.botToken || !cfg.chatIds.length) return { skipped: true };
    if (booking.created_by === 'admin' && !cfg.notifyAdminCreated) return { skipped: true };

    const text = formatNewBookingMessage(booking);
    const reply_markup = buildBookingInlineKeyboard(booking, cfg.publicBaseUrl, {
      showActionButtons: booking.status === 'pending',
    });

    const results = await Promise.all(
      cfg.chatIds.map((chatId) =>
        callTelegramApi(cfg.botToken, 'sendMessage', {
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          ...(reply_markup ? { reply_markup } : {}),
        })
      )
    );

    const failed = results.filter((r) => !r.ok);
    if (failed.length < results.length) {
      setSetting(db, 'telegram_last_sent_at', new Date().toISOString());
    }
    if (failed.length) {
      setSetting(db, 'telegram_last_error', failed[0].description || 'Помилка надсилання');
    } else {
      setSetting(db, 'telegram_last_error', '');
    }
    return { ok: failed.length === 0, sent: results.length - failed.length, failed: failed.length };
  } catch (err) {
    console.error('Telegram notifyNewBooking error:', err);
    return { ok: false, error: err.message };
  }
}

async function notifyBookingCancelled(db, booking) {
  try {
    const cfg = getTelegramConfig(db);
    if (!cfg.enabled || !cfg.botToken || !cfg.chatIds.length || !cfg.notifyCancelled) {
      return { skipped: true };
    }
    const startTime = booking.start_time || minutesToTime(booking.start_min);
    const petLine = [booking.pet_name, booking.breed_name].filter(Boolean).join(' · ');
    const contactLine = [booking.client_name, booking.client_phone, booking.client_instagram]
      .filter(Boolean)
      .join(' · ');
    const lines = [
      `⚠️ <b>Клієнт скасував запис · ${escapeHtmlTg(booking.booking_code)}</b>`,
      '',
      `📍 ${escapeHtmlTg(booking.salon_short_name || '')} · ✂️ ${escapeHtmlTg(booking.groomer_name || '')}`,
      `📅 ${escapeHtmlTg(formatDateUk(booking.date))} о ${escapeHtmlTg(startTime)}`,
    ];
    if (petLine) lines.push(`🐾 ${escapeHtmlTg(petLine)}`);
    if (contactLine) lines.push(`👤 ${escapeHtmlTg(contactLine)}`);
    const text = lines.join('\n');

    await Promise.all(
      cfg.chatIds.map((chatId) =>
        callTelegramApi(cfg.botToken, 'sendMessage', {
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        })
      )
    );
    setSetting(db, 'telegram_last_sent_at', new Date().toISOString());
    return { ok: true };
  } catch (err) {
    console.error('Telegram notifyBookingCancelled error:', err);
    return { ok: false, error: err.message };
  }
}

async function saveAndVerifyTelegramSettings(db, input = {}) {
  const current = getTelegramConfig(db);

  const enabled = input.enabled !== undefined ? Boolean(input.enabled) : current.enabled;
  const clearToken = Boolean(input.clearToken);
  const rawNewToken = input.botToken !== undefined ? String(input.botToken).trim() : '';
  const botToken = clearToken ? '' : rawNewToken || current.botToken;

  const chatIds =
    input.chatIds !== undefined ? parseChatIds(input.chatIds) : current.chatIds;
  const notifyCancelled =
    input.notifyCancelled !== undefined ? Boolean(input.notifyCancelled) : current.notifyCancelled;
  const notifyAdminCreated =
    input.notifyAdminCreated !== undefined
      ? Boolean(input.notifyAdminCreated)
      : current.notifyAdminCreated;
  const publicBaseUrl =
    input.publicBaseUrl !== undefined && String(input.publicBaseUrl).trim()
      ? String(input.publicBaseUrl).trim().replace(/\/+$/, '')
      : current.publicBaseUrl;

  let botInfo = null;
  if (botToken && (rawNewToken || enabled || !current.botUsername)) {
    const me = await callTelegramApi(botToken, 'getMe', {});
    if (!me.ok || !me.result) {
      throw new Error(
        `Невірний токен бота Telegram (${me.description || 'перевірте токен з @BotFather'})`
      );
    }
    botInfo = me.result;
  }

  setSetting(db, 'telegram_enabled', enabled ? '1' : '0');
  if (clearToken || rawNewToken) {
    setSetting(db, 'telegram_bot_token', botToken);
  }
  if (botInfo) {
    setSetting(db, 'telegram_bot_username', botInfo.username || '');
    setSetting(db, 'telegram_bot_first_name', botInfo.first_name || '');
  } else if (clearToken) {
    setSetting(db, 'telegram_bot_username', '');
    setSetting(db, 'telegram_bot_first_name', '');
  }
  setSetting(db, 'telegram_chat_ids', chatIds.join(','));
  setSetting(db, 'telegram_notify_cancelled', notifyCancelled ? '1' : '0');
  setSetting(db, 'telegram_notify_admin_created', notifyAdminCreated ? '1' : '0');
  setSetting(db, 'telegram_public_base_url', publicBaseUrl);

  // Register or clean up webhook for interactive Confirm/Cancel buttons + /start Chat ID discovery
  const webhookSecret = ensureWebhookSecret(db);
  let webhookStatus = { configured: false, note: '' };
  if (enabled && botToken && /^https:\/\//i.test(publicBaseUrl)) {
    const wh = await callTelegramApi(botToken, 'setWebhook', {
      url: `${publicBaseUrl}/api/telegram/webhook`,
      secret_token: webhookSecret,
      allowed_updates: ['message', 'callback_query'],
    });
    if (wh.ok) {
      setSetting(db, 'telegram_webhook_active', '1');
      webhookStatus = { configured: true, note: 'Webhook активний (кнопки підтвердження в Telegram працюють)' };
    } else {
      setSetting(db, 'telegram_webhook_active', '0');
      webhookStatus = { configured: false, note: wh.description || 'Не вдалося встановити webhook' };
    }
  } else if (!enabled && botToken) {
    await callTelegramApi(botToken, 'deleteWebhook', {});
    setSetting(db, 'telegram_webhook_active', '0');
  }

  setSetting(db, 'telegram_last_error', '');
  return {
    config: getPublicTelegramConfig(db),
    webhook: webhookStatus,
  };
}

async function detectTelegramChats(db) {
  const cfg = getTelegramConfig(db);
  if (!cfg.botToken) {
    throw new Error('Спочатку вставте токен бота з @BotFather та збережіть налаштування');
  }

  // If webhook is not active, pull recent updates directly via getUpdates
  let polledCount = 0;
  let usedWebhookCache = false;
  if (!cfg.webhookActive) {
    const upd = await callTelegramApi(cfg.botToken, 'getUpdates', {
      limit: 30,
      allowed_updates: ['message', 'my_chat_member'],
    });
    if (upd.ok && Array.isArray(upd.result)) {
      for (const item of upd.result) {
        const chat = item.message?.chat || item.my_chat_member?.chat;
        if (chat) {
          recordSeenChat(db, chat);
          polledCount++;
        }
      }
    } else if (upd.error_code === 409) {
      usedWebhookCache = true;
    }
  } else {
    usedWebhookCache = true;
  }

  return {
    chats: getSeenChats(db),
    polledCount,
    usedWebhookCache,
  };
}

async function sendTestNotification(db) {
  const cfg = getTelegramConfig(db);
  if (!cfg.botToken) {
    throw new Error('Спочатку вкажіть токен Telegram-бота та збережіть');
  }
  if (!cfg.chatIds.length) {
    throw new Error('Додайте хоча б один Chat ID (надішліть /start боту та натисніть «Знайти чати»)');
  }

  const text = [
    '🐾 <b>BIMCHIK · Тестове сповіщення</b>',
    '',
    '✅ Telegram-бот успішно підключено!',
    'Сюди автоматично приходитимуть нові онлайн-записи з сайту з кнопками підтвердження.',
  ].join('\n');

  const results = await Promise.all(
    cfg.chatIds.map((chatId) =>
      callTelegramApi(cfg.botToken, 'sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
      })
    )
  );

  const failed = results.filter((r) => !r.ok);
  if (failed.length === results.length) {
    const msg = failed[0]?.description || 'Не вдалося надіслати повідомлення';
    setSetting(db, 'telegram_last_error', msg);
    throw new Error(`Помилка Telegram: ${msg}`);
  }

  setSetting(db, 'telegram_last_sent_at', new Date().toISOString());
  setSetting(db, 'telegram_last_error', failed.length ? failed[0].description || '' : '');
  return {
    ok: true,
    sentCount: results.length - failed.length,
    failedCount: failed.length,
  };
}

function loadEnrichedBooking(db, bookingId) {
  return db
    .prepare(
      `SELECT b.*, s.name AS salon_name, s.short_name AS salon_short_name, s.address AS salon_address,
              s.phone AS salon_phone, g.name AS groomer_name, g.tier AS groomer_tier
       FROM bookings b
       JOIN salons s ON s.id = b.salon_id
       JOIN groomers g ON g.id = b.groomer_id
       WHERE b.id = ?`
    )
    .get(bookingId);
}

function timingSafeStrEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function handleTelegramWebhook(db, req, res) {
  const cfg = getTelegramConfig(db);
  const headerSecret = req.headers['x-telegram-bot-api-secret-token'];
  if (!cfg.botToken || !timingSafeStrEqual(headerSecret, cfg.webhookSecret)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const update = req.body || {};

  try {
    // 1. Handle incoming message (/start or /id) and remember chat for 1-click Admin discovery
    const msg = update.message || update.edited_message;
    if (msg?.chat) {
      recordSeenChat(db, msg.chat);
      const text = String(msg.text || '').trim();
      if (/^\/(start|id)(@\w+)?(\s|$)/i.test(text)) {
        const chatId = String(msg.chat.id);
        const alreadyAdded = cfg.chatIds.includes(chatId);
        const reply = alreadyAdded
          ? `✅ <b>Цей чат уже підключено до BIMCHIK!</b>\nНові онлайн-записи надходитимуть сюди автоматично.\n\nChat ID: <code>${escapeHtmlTg(chatId)}</code>`
          : `🐾 <b>BIMCHIK · Бот сповіщень</b>\n\nВаш Chat ID: <code>${escapeHtmlTg(chatId)}</code>\n\nВставте цей ID в адмін-панелі BIMCHIK («2 Салони» → Telegram-бот) або натисніть там <b>«Знайти чати»</b>.`;
        await callTelegramApi(cfg.botToken, 'sendMessage', {
          chat_id: chatId,
          text: reply,
          parse_mode: 'HTML',
        });
      }
    }

    if (update.my_chat_member?.chat) {
      recordSeenChat(db, update.my_chat_member.chat);
    }

    // 2. Handle interactive Confirm / Cancel inline buttons from authorized chats ONLY
    const cq = update.callback_query;
    if (cq) {
      const chatId = String(cq.message?.chat?.id || '');
      const messageId = cq.message?.message_id;
      const data = String(cq.data || '');

      if (!cfg.chatIds.includes(chatId)) {
        await callTelegramApi(cfg.botToken, 'answerCallbackQuery', {
          callback_query_id: cq.id,
          text: 'Цей чат не авторизовано для керування записами',
          show_alert: true,
        });
        return res.json({ ok: true });
      }

      const match = /^(confirm|cancel):(\d+)$/.exec(data);
      if (match) {
        const action = match[1];
        const bookingId = Number(match[2]);
        const booking = loadEnrichedBooking(db, bookingId);

        if (!booking) {
          await callTelegramApi(cfg.botToken, 'answerCallbackQuery', {
            callback_query_id: cq.id,
            text: 'Запис не знайдено або видалено',
            show_alert: true,
          });
          return res.json({ ok: true });
        }

        const nextStatus = action === 'confirm' ? 'confirmed' : 'cancelled';
        const autoDisabled =
          nextStatus === 'cancelled'
            ? 1
            : isBookingEnded(booking.date, booking.end_min)
            ? 1
            : 0;

        db.prepare(
          `UPDATE bookings
           SET status = ?, auto_complete_disabled = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        ).run(nextStatus, autoDisabled, bookingId);

        const updatedBooking = { ...booking, status: nextStatus };

        await callTelegramApi(cfg.botToken, 'answerCallbackQuery', {
          callback_query_id: cq.id,
          text: nextStatus === 'confirmed' ? '✅ Запис підтверджено!' : '❌ Запис скасовано',
        });

        if (messageId) {
          const updatedText = formatNewBookingMessage(updatedBooking, { statusOverride: nextStatus });
          const updatedKeyboard = buildBookingInlineKeyboard(updatedBooking, cfg.publicBaseUrl, {
            showActionButtons: false,
          });
          await callTelegramApi(cfg.botToken, 'editMessageText', {
            chat_id: chatId,
            message_id: messageId,
            text: updatedText,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
            ...(updatedKeyboard ? { reply_markup: updatedKeyboard } : {}),
          });
        }
      }
    }
  } catch (err) {
    console.error('Telegram webhook error:', err);
  }

  return res.json({ ok: true });
}

module.exports = {
  getTelegramConfig,
  getPublicTelegramConfig,
  saveAndVerifyTelegramSettings,
  detectTelegramChats,
  sendTestNotification,
  notifyNewBooking,
  notifyBookingCancelled,
  handleTelegramWebhook,
  formatNewBookingMessage,
  parseChatIds,
};
