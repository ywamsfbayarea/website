/* ywamsfbayarea.org: menus and contact forms. No libraries. */
(function () {
  'use strict';
  // ---- phone menu
  var btn = document.querySelector('.menu-btn'), menu = document.getElementById('mobile-menu');
  function setMenu(open) {
    if (!menu) return;
    menu.hidden = !open; btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    document.body.style.overflow = open ? 'hidden' : '';
    if (open) { var f = menu.querySelector('.menu-close'); if (f) f.focus(); } else if (btn) btn.focus();
  }
  if (btn) btn.addEventListener('click', function () { setMenu(true); });
  if (menu) {
    menu.querySelector('.menu-close').addEventListener('click', function () { setMenu(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !menu.hidden) setMenu(false); });
  }
  // ---- menu folders: open on click/tap too (hover already works with a mouse)
  Array.prototype.forEach.call(document.querySelectorAll('.nav-folder > .nav-item'), function (b) {
    b.addEventListener('click', function () {
      var f = b.parentNode, open = !f.classList.contains('open');
      Array.prototype.forEach.call(document.querySelectorAll('.nav-folder.open'), function (o) { if (o !== f) { o.classList.remove('open'); o.firstChild.setAttribute('aria-expanded', 'false'); } });
      f.classList.toggle('open', open); b.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  });
  document.addEventListener('click', function (e) {
    if (!e.target.closest || e.target.closest('.nav-folder')) return;
    Array.prototype.forEach.call(document.querySelectorAll('.nav .nav-folder.open'), function (o) { o.classList.remove('open'); o.firstChild.setAttribute('aria-expanded', 'false'); });
  });
  // ---- contact forms: sent through the site's admin service, which emails the team
  var service = document.body.getAttribute('data-form-service') || '';
  Array.prototype.forEach.call(document.querySelectorAll('form[data-form]'), function (form) {
    var msg = form.querySelector('.form-msg'), sendBtn = form.querySelector('button[type=submit]');
    function say(t, bad) { msg.textContent = t; msg.className = 'form-msg' + (bad ? ' bad' : ''); }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var fields = {}, missing = null;
      Array.prototype.forEach.call(form.querySelectorAll('input, textarea'), function (el) {
        if (el.name === 'website') return;
        if (el.required && !el.value.trim() && !missing) missing = el;
        if (el.type === 'email' && el.value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(el.value) && !missing) missing = el;
        fields[el.name] = el.value.trim();
      });
      if (missing) { say('Please fill in “' + (missing.name || 'this field') + '”.', true); missing.focus(); return; }
      if (!service) { say('Sorry, this form isn’t connected yet. Please email us instead.', true); return; }
      sendBtn.disabled = true; say('Sending…');
      fetch(service.replace(/\/$/, '') + '/form', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, referrerPolicy: 'no-referrer',
        body: JSON.stringify({ form: form.getAttribute('data-form'), page: location.pathname, fields: fields, website: (form.querySelector('[name=website]') || {}).value || '' })
      }).then(function (r) {
        if (!r.ok) throw new Error(r.status);
        form.reset(); say(form.getAttribute('data-thanks') || 'Thank you!');
      }).catch(function () {
        say('Sorry, that didn’t send. Please try again in a minute, or email us.', true);
      }).then(function () { sendBtn.disabled = false; });
    });
  });
})();
