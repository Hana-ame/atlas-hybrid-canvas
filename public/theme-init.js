/*
 * Early theme bootstrap.
 *
 * This used to be an inline <script> in index.html. It was extracted so the
 * app can be served with a strict Content-Security-Policy that does NOT need
 * `script-src 'unsafe-inline'` — the CSP would otherwise have to be weakened
 * for the whole app just to run these few lines.
 *
 * Must stay synchronous and non-deferred: it sets the `dark` class on
 * <html> before first paint to avoid a flash of the wrong theme.
 */
(function () {
  try {
    var pref = window.localStorage.getItem('atlas-hybrid-canvas:theme');
    var isDark =
      pref === 'dark' ||
      (pref !== 'light' &&
        window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches);
    var root = document.documentElement;
    root.classList.toggle('dark', isDark);
    root.dataset.theme = isDark ? 'dark' : 'light';
    root.style.colorScheme = isDark ? 'dark' : 'light';
  } catch (e) {}
})();
