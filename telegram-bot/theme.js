// Classic script, loaded after the stylesheets so the theme is resolved before first paint.
// Only an explicit choice is stored; otherwise the page follows the system.
(() => {
  const key = 'coinswap-theme';
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const valid = (value) => (value === 'light' || value === 'dark' ? value : null);
  let chosen = null;
  let current = 'light';
  let toggle = null;
  try {
    chosen = valid(localStorage.getItem(key));
  } catch {
    /* Storage blocked: follow the system. */
  }

  function apply() {
    current = chosen || (system.matches ? 'dark' : 'light');
    root.dataset.theme = current;
    document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).backgroundColor;
    if (!toggle) return;
    document.getElementById('brand-logo').src = `assets/brand/lockup-${current === 'dark' ? 'pearl' : 'ink'}.png`;
    toggle.setAttribute('aria-pressed', String(current === 'dark'));
    toggle.title = `Switch to ${current === 'dark' ? 'light' : 'dark'} theme`;
  }

  apply();
  if (system.addEventListener) system.addEventListener('change', apply);
  else system.addListener?.(apply);
  window.addEventListener('storage', (event) => {
    if (event.key !== key && event.key !== null) return;
    chosen = valid(event.newValue);
    apply();
  });
  document.addEventListener('DOMContentLoaded', () => {
    toggle = document.getElementById('theme');
    toggle.addEventListener('click', () => {
      chosen = current === 'dark' ? 'light' : 'dark';
      apply();
      try {
        localStorage.setItem(key, chosen);
      } catch {
        /* The choice still holds for this page. */
      }
    });
    apply();
  });
})();
