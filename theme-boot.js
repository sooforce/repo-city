// Applies the saved or system theme before the page paints (used by the static pages).
(function () {
  var t = null;
  try { t = localStorage.getItem('rc-theme'); } catch (e) { /* storage unavailable */ }
  if (t !== 'light' && t !== 'dark') t = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
})();
