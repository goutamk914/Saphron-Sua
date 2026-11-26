// Applies the saved theme before first paint (theme.js takes over once the app loads).
// Loaded as a plain blocking <script src> in <head>: the CSP allows no inline scripts.
(function () {
  try {
    var p = localStorage.getItem('sua_theme');
    var dark = p === 'dark' || (p !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  } catch (e) { /* storage unavailable: keep the default light theme */ }
})();
