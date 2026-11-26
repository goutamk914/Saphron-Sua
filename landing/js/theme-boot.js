/* Sets the theme before CSS paints so there is no light/dark flash.
   Loaded as a plain blocking <script src> in <head>: the CSP allows no inline scripts. */
(function () {
  var theme = null;
  try { theme = localStorage.getItem('sua_theme'); } catch (e) { theme = null; }
  if (theme !== 'dark' && theme !== 'light') {
    theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', theme);
})();
