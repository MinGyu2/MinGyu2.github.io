// Applies the saved theme before first paint to avoid a light/dark flash.
(function () {
  try {
    var pref = localStorage.getItem('webpdf.theme') || 'system';
    var dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
    var lang = localStorage.getItem('webpdf.lang');
    if (lang === 'en' || lang === 'ko') document.documentElement.lang = lang;
  } catch (e) {
    /* storage unavailable: keep defaults */
  }
})();
