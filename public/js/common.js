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

  function brandLogoHtml(subText = '') {
    return `
      <span class="brand-lockup${subText ? ' has-sub' : ''}">
        <img src="/images/logo-head.png" alt="" class="brand-head-img" width="166" height="200" aria-hidden="true" />
        <span class="brand-text-stack">
          <img src="/images/logo-wordmark.png" alt="BIMCHIK" class="brand-wordmark-img" width="436" height="160" />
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

  function catRoleBadge(groomer) {
    if (!groomer) return '';
    if (groomer.cat_tier === 'top') {
      return '<span class="tier-badge tier-cat-top">Топ майстер по котах</span>';
    }
    if (groomer.handles_cats) {
      return '<span class="tag-pill cat">Котомайстер</span>';
    }
    return '';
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
    catRoleBadge,
  };
})();
