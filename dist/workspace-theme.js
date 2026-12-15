// Apply the remembered theme before styles paint, so revisits use the selected colors immediately.
(() => {
  const key = 'sanzo-workspace-theme';
  const root = document.documentElement;
  const entry = 'sanzo-home-theme';
  function preferredTheme() {
    try {
      if (sessionStorage.getItem(entry) === 'dark') return 'dark';
      return localStorage.getItem(key) === 'light' ? 'light' : 'dark';
    } catch { return 'dark'; }
  }
  let theme = preferredTheme();
  function applyTheme(next, remember = false) {
    theme = next;
    root.dataset.theme = theme;
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0a1120' : '#dce9f6');
    const button = document.querySelector('#theme-toggle');
    if (button) {
      const action = theme === 'dark' ? '切换到浅色模式' : '切换到深色模式';
      button.setAttribute('aria-label', action);
      button.title = action;
      document.querySelector('#theme-label').textContent = theme === 'dark' ? '深色' : '浅色';
      document.querySelector('#theme-icon').setAttribute('href', theme === 'dark' ? '#i-moon' : '#i-sun');
    }
    if (remember) {
      try { sessionStorage.removeItem(entry); localStorage.setItem(key, theme); } catch { /* Keep the current page usable. */ }
    }
    document.dispatchEvent(new Event('sanzo-themechange'));
  }
  applyTheme(theme);
  document.addEventListener('DOMContentLoaded', () => {
    applyTheme(theme);
    document.querySelector('#theme-toggle')?.addEventListener('click', () => applyTheme(theme === 'dark' ? 'light' : 'dark', true));
  }, {once:true});
  window.addEventListener('pageshow', event => {
    if (event.persisted) applyTheme(preferredTheme());
  });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) applyTheme(preferredTheme());
  });
})();
