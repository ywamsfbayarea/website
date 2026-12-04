/* ywamsfbayarea.org: menus, contact forms and motion (reveals, parallax, 3D tilt, sticky header). No libraries. */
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

  // ---- motion: reveals, parallax, 3D tilt, sticky header, progress bar, back-to-top
  var root = document.documentElement, body = document.body;
  var editing = /[?&]edit=1/.test(location.search);
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var finePointer = window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches;
  var head = document.querySelector('.head'), bar = document.querySelector('.progress'), toTop = document.querySelector('.to-top');
  var hero = document.querySelector('.home main > .sec:first-child');
  if (editing) root.classList.add('is-editing');
  if (toTop) toTop.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' }); });

  var anim = !editing && !reduce && 'IntersectionObserver' in window;
  if (anim) {
    root.classList.add('motion');
    // reveal blocks as they scroll into view; columns in a row follow one another
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { rootMargin: '0px 0px -2% 0px', threshold: 0 });
    Array.prototype.forEach.call(document.querySelectorAll('main .b, main .card, .post-title, .post-share, .post-nav'), function (el) {
      if (hero && hero.contains(el)) return;
      if (el.classList.contains('b-spacer')) return;
      var col = el.closest('.col'), d = 0;
      if (col && col.parentNode) d = Array.prototype.indexOf.call(col.parentNode.children, col) * 0.09;
      if (el.classList.contains('card')) d = (Array.prototype.indexOf.call(el.parentNode.children, el) % 4) * 0.09;
      if (d) el.style.setProperty('--d', Math.min(d, 0.45) + 's');
      el.classList.add('rv'); io.observe(el);
    });
    // safety net: never leave anything hidden (printing, odd browsers)
    window.addEventListener('beforeprint', function () { Array.prototype.forEach.call(document.querySelectorAll('.rv'), function (el) { el.classList.add('in'); }); });

    // home page's first section: a scroll cue, and the words drift a little with the mouse
    if (hero) {
      var cue = document.createElement('span'); cue.className = 'scroll-cue'; cue.setAttribute('aria-hidden', 'true'); hero.appendChild(cue);
      if (finePointer) hero.addEventListener('pointermove', function (e) {
        var r = hero.getBoundingClientRect();
        hero.style.setProperty('--mx', ((e.clientX - r.left) / r.width - 0.5) * 2);
        hero.style.setProperty('--my', ((e.clientY - r.top) / r.height - 0.5) * 2);
      });
    }

    // 3D tilt on photos in columns and on place cards (mouse and trackpad only)
    if (finePointer) {
      var tiltable = document.querySelectorAll('main .row .b-image img, main .card');
      Array.prototype.forEach.call(tiltable, function (el) {
        var t = el;
        if (el.tagName === 'IMG') {
          if (el.closest('.sec-img')) return;
          t = document.createElement('span'); t.className = 'tilt' + (/\.png($|\?)/i.test(el.currentSrc || el.src) ? '' : ' boxy');
          el.parentNode.insertBefore(t, el); t.appendChild(el);
        } else t.classList.add('tilt');
        var max = el.tagName === 'IMG' ? 7 : 5;
        t.addEventListener('pointermove', function (e) {
          var r = t.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
          t.classList.add('on');
          t.style.setProperty('--ry', ((x - 0.5) * max * 2).toFixed(2) + 'deg');
          t.style.setProperty('--rx', ((0.5 - y) * max * 2).toFixed(2) + 'deg');
          t.style.setProperty('--gx', (x * 100).toFixed(1) + '%');
          t.style.setProperty('--gy', (y * 100).toFixed(1) + '%');
        });
        t.addEventListener('pointerleave', function () { t.classList.remove('on'); t.style.setProperty('--rx', '0deg'); t.style.setProperty('--ry', '0deg'); });
      });
    }
  }

  // one scroll handler, run once per frame
  var bands = anim ? Array.prototype.slice.call(document.querySelectorAll('.sec-img > .bg')) : [];
  var ticking = false, stuckAt = head && !head.classList.contains('over') ? 240 : 320;
  function frame() {
    ticking = false;
    var y = window.pageYOffset || root.scrollTop, vh = window.innerHeight, max = root.scrollHeight - vh;
    if (bar) bar.style.setProperty('--p', max > 0 ? Math.min(1, y / max).toFixed(4) : 0);
    body.classList.toggle('stuck', y > stuckAt);
    body.classList.toggle('show-top', y > vh * 1.2);
    if (head) head.classList.toggle('scrolled', y > 24);
    if (!anim) return;
    bands.forEach(function (img) {
      var r = img.parentNode.getBoundingClientRect();
      if (r.bottom < -50 || r.top > vh + 50) return;
      var p = (r.top + r.height / 2 - vh / 2) / (vh + r.height);   // -0.5 … 0.5 while on screen
      img.style.setProperty('--py', (p * -14).toFixed(2) + '%');
    });
    if (hero) {
      var k = Math.min(1, y / (vh * 0.85));
      hero.style.setProperty('--hero-o', (1 - k * 0.9).toFixed(3));
      hero.style.setProperty('--hero-y', (k * 90).toFixed(1) + 'px');
    }
  }
  function onScroll() { if (!ticking) { ticking = true; requestAnimationFrame(frame); } }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  frame();
})();
