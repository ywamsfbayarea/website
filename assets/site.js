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
  // ---- contact forms: sent through the site's admin service, which emails the team.
  // Each field says what's wrong right under it; sending shows a spinner; success replaces the form with a thank-you.
  var service = document.body.getAttribute('data-form-service') || '';
  Array.prototype.forEach.call(document.querySelectorAll('form[data-form]'), function (form) {
    var msg = form.querySelector('.form-msg'), sendBtn = form.querySelector('button[type=submit]'), tried = false, uid = 0;
    var fields = Array.prototype.filter.call(form.querySelectorAll('input, textarea'), function (el) { return el.name !== 'website'; });
    function say(t, bad) { msg.textContent = t; msg.className = 'form-msg' + (bad ? ' bad' : ''); }
    function box(el) { return el.closest('.ff-name label') || el.closest('.ff') || el.parentNode; }
    function labelOf(el) { var sp = box(el).querySelector('span'); return sp ? sp.textContent.replace(/\*/g, '').trim() : 'this field'; }
    function problem(el) {
      var v = el.value.trim();
      if (el.required && !v) return 'Please fill in ' + labelOf(el).toLowerCase() + '.';
      if (el.type === 'email' && v && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return 'Please check the email address. It should look like name@example.com.';
      if (el.type === 'tel' && v && !/^[0-9+().\s-]{7,}$/.test(v)) return 'Please check the phone number.';
      return '';
    }
    function mark(el) {
      var p = problem(el), b = box(el), m = b.querySelector('.ff-err');
      if (p) {
        if (!m) { m = document.createElement('span'); m.className = 'ff-err'; m.id = (form.id || 'form') + '-err' + (++uid); b.appendChild(m); }
        m.textContent = p; el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', m.id); b.classList.add('bad');
      } else {
        if (m) m.parentNode.removeChild(m);
        el.removeAttribute('aria-invalid'); el.removeAttribute('aria-describedby'); b.classList.remove('bad');
      }
      return !p;
    }
    fields.forEach(function (el) {
      el.addEventListener('input', function () { if (tried || el.hasAttribute('aria-invalid')) mark(el); });
      el.addEventListener('blur', function () { if (el.value.trim() || tried) mark(el); });
    });
    function busy(on) {
      sendBtn.disabled = on; sendBtn.classList.toggle('busy', on);
      if (on) form.setAttribute('aria-busy', 'true'); else form.removeAttribute('aria-busy');
    }
    function thanks() {
      var done = document.createElement('div'), h = document.createElement('h3'), p = document.createElement('p'), again = document.createElement('button');
      var t = (form.getAttribute('data-thanks') || '').trim();
      done.className = 'form-done'; done.setAttribute('role', 'status'); done.tabIndex = -1;
      h.textContent = /^thank you!?$/i.test(t) || !t ? 'Thank you!' : t;
      p.textContent = 'Your message was sent to our team. You can close this page, or keep looking around.';
      again.type = 'button'; again.className = 'btn btn-small btn-ghost'; again.textContent = 'Send another message';
      again.addEventListener('click', function () { done.parentNode.removeChild(done); form.hidden = false; say(''); (fields[0] || form).focus(); });
      done.appendChild(h); done.appendChild(p); done.appendChild(again);
      form.hidden = true; form.parentNode.insertBefore(done, form.nextSibling);
      done.focus({ preventScroll: true }); done.scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (window.gtag) window.gtag('event', 'generate_lead', { form_name: form.getAttribute('data-form') || '' });
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      tried = true;
      var bad = fields.filter(function (el) { return !mark(el); });
      if (bad.length) { say(bad.length === 1 ? 'Please fix the field marked in red.' : 'Please fix the ' + bad.length + ' fields marked in red.', true); bad[0].focus(); return; }
      if (!service) { say('Sorry, this form isn’t connected yet. Please email us instead.', true); return; }
      var data = {};
      fields.forEach(function (el) { data[el.name] = el.value.trim(); });
      busy(true); say('Sending…');
      var ctl = window.AbortController ? new AbortController() : null, timer = setTimeout(function () { if (ctl) ctl.abort(); }, 20000);
      fetch(service.replace(/\/$/, '') + '/form', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, referrerPolicy: 'no-referrer', signal: ctl ? ctl.signal : undefined,
        body: JSON.stringify({ form: form.getAttribute('data-form'), page: location.pathname, fields: data, website: (form.querySelector('[name=website]') || {}).value || '' })
      }).then(function (r) {
        if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { var err = new Error(r.status); err.status = r.status; err.text = j && j.error; throw err; });
        form.reset(); tried = false; say(''); thanks();
      }).catch(function (err) {
        var st = err && err.status;
        say(err && err.text && st !== 400 ? err.text + (st >= 500 ? ' Your message is still here.' : '')
          : st === 429 ? 'Too many messages were sent from here just now. Please wait a few minutes and try again, or email us.'
          : st === 400 || st === 413 ? 'Sorry, the form couldn’t be sent as it is. Please shorten your message or check the fields, then try again.'
          : !navigator.onLine ? 'You seem to be offline. Your message is still here: please try again once you’re connected.'
          : 'Sorry, that didn’t send. Your message is still here: please try again in a minute, or email us.', true);
      }).then(function () { clearTimeout(timer); busy(false); });
    });
  });

  // ---- photos: a soft grey placeholder until each one has loaded
  Array.prototype.forEach.call(document.querySelectorAll('main img'), function (img) {
    if (img.complete && img.naturalWidth) return;
    img.classList.add('ld');
    function done() { img.classList.remove('ld'); }
    img.addEventListener('load', done); img.addEventListener('error', done);
  });

  // ---- phones: keep the quick buttons (Contact us, Donate) out of the way while someone is typing
  document.addEventListener('focusin', function (e) { if (e.target.matches && e.target.matches('input, textarea, select')) document.body.classList.add('typing'); });
  document.addEventListener('focusout', function () { document.body.classList.remove('typing'); });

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
    body.classList.toggle('show-cta', !editing && y > vh * 0.6);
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
