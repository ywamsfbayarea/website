/* Google Analytics 4 and/or Google Tag Manager, loaded only when an ID is set in the admin (Settings), and only after the visitor says yes.
   Google Analytics sets cookies, so the first visit shows a small choice; the answer is remembered in this browser.
   Cloudflare Web Analytics (the other option in Settings) sets no cookies and needs no question. */
(function () {
  var s = document.currentScript, id = s && s.getAttribute('data-ga'), gtm = s && s.getAttribute('data-gtm'), privacy = s && s.getAttribute('data-privacy');
  if (!id && !gtm) return;
  var KEY = 'analytics-consent', loaded = false;
  function get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function set(v) { try { localStorage.setItem(KEY, v); } catch (e) {} }
  function load() {
    if (loaded) return; loaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    function add(src) { var t = document.createElement('script'); t.async = true; t.src = src; document.head.appendChild(t); }
    if (id) { window.gtag('config', id); add('https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id)); }
    if (gtm) { window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' }); add('https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(gtm)); }
  }
  function ask() {
    if (document.querySelector('.cookie')) return;
    var box = document.createElement('div'), p = document.createElement('p'), row = document.createElement('div');
    box.className = 'cookie'; box.setAttribute('role', 'region'); box.setAttribute('aria-label', 'Cookie choice');
    p.appendChild(document.createTextNode('May we use Google Analytics cookies to see how people find and use this website? It helps us improve it. '));
    if (privacy) { var a = document.createElement('a'); a.href = privacy; a.textContent = 'Privacy policy'; p.appendChild(a); }
    row.className = 'row-btns';
    [['Accept', 'yes', 'btn btn-small'], ['No thanks', 'no', 'btn btn-small btn-ghost']].forEach(function (b) {
      var btn = document.createElement('button'); btn.type = 'button'; btn.className = b[2]; btn.textContent = b[0];
      btn.addEventListener('click', function () {
        set(b[1]); box.parentNode.removeChild(box);
        if (b[1] === 'yes') load();
        else if (loaded) location.reload();  // changed their mind: reload without Google Analytics
      });
      row.appendChild(btn);
    });
    box.appendChild(p); box.appendChild(row); document.body.appendChild(box);
  }
  // a link to #cookie-settings (on the privacy page) lets people change their answer
  function check() { if (location.hash === '#cookie-settings') ask(); }
  window.addEventListener('hashchange', check);
  var choice = get();
  if (choice === 'yes') load();
  if (/[?&]edit=1/.test(location.search)) return;
  function start() { if (!choice && !navigator.globalPrivacyControl) ask(); check(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
