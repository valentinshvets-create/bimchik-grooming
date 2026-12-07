// Shared utilities, BIMCHIK SVG logo & API helper

window.Bimchik = (() => {
  const DOW_SHORT = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  const DOW_FULL = ['Неділя', 'Понеділок', 'Вівторок', 'Середа', 'Четвер', "П'ятниця", 'Субота'];
  const MONTHS_GEN = [
    'січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
    'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня',
  ];

  const STATUS_META = {
    pending: { label: 'Очікує', cls: 'status-pending' },
    confirmed: { label: 'Підтверджено', cls: 'status-confirmed' },
    completed: { label: 'Завершено', cls: 'status-completed' },
    cancelled: { label: 'Скасовано', cls: 'status-cancelled' },
    no_show: { label: 'Не прийшов', cls: 'status-no_show' },
  };

  const TIER_META = {
    master: { label: 'Майстер', cls: 'tier-master' },
    senior: { label: 'Старший майстер', cls: 'tier-senior' },
    top: { label: 'Топ майстер', cls: 'tier-top' },
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function brandLogoHtml(subText = 'Грумінг & Навчання · Дніпро') {
    return `
      <span class="brand-lockup">
        <span class="brand-mark" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 36 36" fill="none">
            <path d="M10 15C10 10.5 13.6 7 18 7C22.4 7 26 10.5 26 15V19C26 23 22.5 26 18 26C13.5 26 10 23 10 19V15Z" fill="#142736"/>
            <path d="M8.5 11.5C6.2 12.2 5 15 6 17.5C6.8 19.3 8.8 19.5 10 18.2V12.5C9.5 11.8 9 11.3 8.5 11.5Z" fill="#142736"/>
            <path d="M27.5 11.5C29.8 12.2 31 15 30 17.5C29.2 19.3 27.2 19.5 26 18.2V12.5C26.5 11.8 27 11.3 27.5 11.5Z" fill="#142736"/>
            <ellipse cx="18" cy="18.2" rx="6.2" ry="5.5" fill="#FFFFFF"/>
            <circle cx="15.2" cy="15.6" r="1.35" fill="#142736"/>
            <circle cx="20.8" cy="15.6" r="1.35" fill="#142736"/>
            <ellipse cx="18" cy="18.4" rx="1.9" ry="1.3" fill="#142736"/>
            <path d="M16.2 20.4C17 21.4 19 21.4 19.8 20.4" stroke="#142736" stroke-width="1.3" stroke-linecap="round"/>
            <path d="M11.5 24.2L18 30.8L24.5 24.2C22.6 25.4 20.4 26 18 26C15.6 26 13.4 25.4 11.5 24.2Z" fill="#1FA2DF"/>
          </svg>
        </span>
        <span>
          <span class="brand-wordmark">
            <span class="bim">BIM</span><span class="ch">CH</span><span class="scissors-i" aria-label="I">
              <svg width="14" height="19" viewBox="0 0 18 24" fill="none">
                <circle cx="5.2" cy="19.2" r="3.1" stroke="#1FA2DF" stroke-width="2.1"/>
                <circle cx="12.8" cy="19.2" r="3.1" stroke="#1FA2DF" stroke-width="2.1"/>
                <path d="M6.8 16.5L13.2 2.5" stroke="#1FA2DF" stroke-width="2.2" stroke-linecap="round"/>
                <path d="M11.2 16.5L4.8 2.5" stroke="#1FA2DF" stroke-width="2.2" stroke-linecap="round"/>
                <circle cx="9" cy="11.2" r="1.2" fill="#142736"/>
              </svg>
            </span><span class="k">K</span>
          </span>
          ${subText ? `<span class="brand-sub">${escapeHtml(subText)}</span>` : ''}
        </span>
      </span>
    `;
  }

  function toast(message, type = 'info') {
    let stack = document.getElementById('toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toast-stack';
      stack.className = 'toast-stack';
      document.body.appendChild(stack);
    }
    const el = document.createElement('div');
    el.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(-6px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3400);
  }

  async function api(url, options = {}) {
    const cfg = {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    };
    if (cfg.body && typeof cfg.body !== 'string') {
      cfg.body = JSON.stringify(cfg.body);
    }
    const res = await fetch(url, cfg);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Помилка (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function parseDate(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  }

  function addDays(dateStr, offset) {
    const dt = parseDate(dateStr);
    dt.setUTCDate(dt.getUTCDate() + offset);
    return dt.toISOString().slice(0, 10);
  }

  function formatDateHuman(dateStr, todayStr = null) {
    if (!dateStr) return '';
    const dt = parseDate(dateStr);
    const dow = DOW_SHORT[dt.getUTCDay()];
    const day = dt.getUTCDate();
    const mon = MONTHS_GEN[dt.getUTCMonth()];
    if (todayStr && dateStr === todayStr) return `Сьогодні, ${day} ${mon}`;
    if (todayStr && dateStr === addDays(todayStr, 1)) return `Завтра, ${day} ${mon}`;
    return `${dow}, ${day} ${mon}`;
  }

  function formatShortDate(dateStr) {
    const dt = parseDate(dateStr);
    return {
      dow: DOW_SHORT[dt.getUTCDay()],
      day: dt.getUTCDate(),
      month: String(dt.getUTCMonth() + 1).padStart(2, '0'),
    };
  }

  function formatMoney(n) {
    return `${Number(n || 0).toLocaleString('uk-UA')} грн`;
  }

  function initials(name) {
    return String(name || '?')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('');
  }

  function formatInstagram(raw) {
    let str = String(raw || '').trim();
    if (!str) return null;
    str = str.replace(/^https?:\/\/(www\.)?(instagram\.com|instagr\.am)\//i, '');
    str = str.replace(/^(www\.)?(instagram\.com|instagr\.am)\//i, '');
    str = str.split(/[?#]/)[0].split('/')[0].replace(/^@+/, '').trim();
    const clean = str.replace(/[^a-zA-Z0-9._]/g, '').slice(0, 30);
    if (!clean) return null;
    return {
      username: clean,
      handle: `@${clean}`,
      url: `https://www.instagram.com/${encodeURIComponent(clean)}/`,
    };
  }

  function instagramLinkHtml(raw, opts = {}) {
    const ig = formatInstagram(raw);
    if (!ig) return '';
    const onSlot = Boolean(opts.onSlot);
    const cls = onSlot ? 'ig-link is-on-slot' : 'ig-link';
    const iconSize = onSlot ? 11 : 14;
    const stopProp = opts.stopPropagation ? ' onclick="event.stopPropagation();"' : '';
    return `<a href="${ig.url}" target="_blank" rel="noopener noreferrer" class="${cls}" title="Відкрити Instagram ${escapeHtml(ig.handle)}"${stopProp}><svg width="${iconSize}" height="${iconSize}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" style="flex-shrink:0;"><rect x="2.5" y="2.5" width="19" height="19" rx="5"/><circle cx="12" cy="12" r="4.2"/><circle cx="17.5" cy="6.5" r="1.2" fill="currentColor" stroke="none"/></svg><span>${escapeHtml(ig.handle)}</span></a>`;
  }

  function statusBadge(status) {
    const m = STATUS_META[status] || { label: status, cls: 'status-pending' };
    return `<span class="status-pill ${m.cls}">${escapeHtml(m.label)}</span>`;
  }

  function tierBadge(tier) {
    const m = TIER_META[tier] || { label: tier, cls: 'tier-master' };
    return `<span class="tier-badge ${m.cls}">${escapeHtml(m.label)}</span>`;
  }

  return {
    DOW_SHORT,
    DOW_FULL,
    STATUS_META,
    TIER_META,
    escapeHtml,
    brandLogoHtml,
    toast,
    api,
    addDays,
    formatDateHuman,
    formatShortDate,
    formatMoney,
    initials,
    formatInstagram,
    instagramLinkHtml,
    statusBadge,
    tierBadge,
  };
})();
