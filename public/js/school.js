(() => {
  const { brandLogoHtml, escapeHtml, api } = window.Bimchik;

  async function initSchoolPage() {
    const headerBrand = document.getElementById('header-brand');
    if (headerBrand) {
      headerBrand.innerHTML = brandLogoHtml('Школа грумінгу · Дніпро');
    }

    const footerBrand = document.getElementById('footer-brand');
    if (footerBrand) {
      footerBrand.innerHTML = brandLogoHtml('Дві локації в центрі Дніпра 🇺🇦');
    }

    // Keep footer salon addresses synced with live DB if available
    try {
      const data = await api('/api/bootstrap');
      const el = document.getElementById('footer-locations');
      if (el && Array.isArray(data.salons) && data.salons.length) {
        el.innerHTML = data.salons
          .map(
            (s) => `
          <div class="footer-location-item">
            <a class="footer-phone" href="tel:${escapeHtml(s.phone.replace(/[^\d+]/g, ''))}">${escapeHtml(s.phone)}</a>
            <span class="footer-address">${escapeHtml(s.address)}</span>
          </div>`
          )
          .join('');
      }
    } catch {
      // Static fallback locations already rendered in HTML
    }
  }

  document.addEventListener('DOMContentLoaded', initSchoolPage);
})();
