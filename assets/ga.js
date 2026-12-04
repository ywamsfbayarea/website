/* Google Analytics 4, loaded only when an ID is set in the admin (Settings). */
(function () {
  var s = document.currentScript, id = s && s.getAttribute('data-ga');
  if (!id) return;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { window.dataLayer.push(arguments); };
  window.gtag('js', new Date()); window.gtag('config', id);
  setTimeout(function () { var t = document.createElement('script'); t.async = true; t.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id); document.head.appendChild(t); }, 1200);
})();
