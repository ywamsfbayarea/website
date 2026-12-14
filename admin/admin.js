/* YWAM SF Bay Area · site admin
   Content lives in the GitHub repo ywamsfbayarea/website: content/settings.json (menu, footer, form email, analytics)
   and one file per page in content/pages/<name>.json. Saving a file there rebuilds the site (GitHub Actions).

   Two ways to run, chosen by <meta name="admin-service"> in index.html:
   1. Service mode (the meta has the service's address). Everyone signs in with email + password to the admin
      service (a Cloudflare Worker, see /service). The service holds the only GitHub key and enforces the three
      levels: administrators publish everything, editors publish page content, contributors submit changes for
      approval. Invites and "Forgot password?" work by email. Approvals, people and history are managed here.
   2. Key mode (the meta is empty: the setup before the service exists). Each editor unlocks the site's GitHub key
      with their own password (AES-256-GCM, PBKDF2-SHA256 600,000 rounds, copies in admin/keys.json). Everyone can
      publish everything.

   Everything shown on screen is built with textContent / DOM APIs. The only HTML ever inserted is rich text that was
   first rebuilt by richSerialize() from an allow-list (p, h1-h4, strong, em, u, a, br, ul, ol, li, blockquote), and the
   page's CSP blocks any other script or connection. */
(function () {
  'use strict';
  if (window.top !== window.self) { document.body.textContent = ''; return; }   // no framing

  var REPO = 'ywamsfbayarea/website', BRANCH = 'main', API = 'https://api.github.com', SITE_ORIGIN = 'https://ywamsfbayarea.org';
  var KEYS_PATH = 'admin/keys.json', ITER = 600000, IDLE_MS = 30 * 60 * 1000, MIN_PW = 14;
  // The site this admin edits: the page's own address (the real domain, or a local copy on localhost), else the real domain.
  // the site is wherever this admin page is, minus "admin/" (the domain root, or /website/ on the github.io preview)
  var SITE = /^(https:\/\/[^/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(location.origin)
    ? location.origin + location.pathname.replace(/admin\/[^/]*$/, '') : SITE_ORIGIN + '/';
  var RAW = 'https://raw.githubusercontent.com/' + REPO + '/' + BRANCH + '/content/';   // photos not on the built site yet
  var SERVICE = ((document.querySelector('meta[name="admin-service"]') || {}).content || '').trim().replace(/\/+$/, '');
  var LS = { get: function (k) { try { return localStorage.getItem('ywamsfba.' + k); } catch (e) { return null; } }, set: function (k, v) { try { if (v == null) localStorage.removeItem('ywamsfba.' + k); else localStorage.setItem('ywamsfba.' + k, v); } catch (e) {} } };
  var SS = { get: function (k) { try { return sessionStorage.getItem('ywamsfba.' + k); } catch (e) { return null; } }, set: function (k, v) { try { if (v == null) sessionStorage.removeItem('ywamsfba.' + k); else sessionStorage.setItem('ywamsfba.' + k, v); } catch (e) {} } };
  var PAGE_FILE = /^[a-z0-9][a-z0-9-]{0,120}\.json$/;
  var EDIT_FILE = /^(settings\.json|pages\/[a-z0-9][a-z0-9-]{0,120}\.json)$/;
  var LINK_RE = /^(https?:\/\/[^\s<>"]+|mailto:[^\s<>"]+|tel:[+\d\s().-]+|\/[^\s<>"]*|#[A-Za-z0-9_-]*)$/i;

  /* ------------------------------------------------------------------ tiny DOM helper */
  function h(tag, attrs) {
    var el = document.createElement(tag), kids = [].slice.call(arguments, 2);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'style') el.style.cssText = v;   // CSSOM, allowed by the CSP
      else el.setAttribute(k, v === true ? '' : v);
    });
    kids.forEach(function add(c) { if (c == null || c === false) return; if (Array.isArray(c)) return c.forEach(add); el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return el;
  }
  var app = document.getElementById('app');
  function mount(node) { app.className = ''; app.textContent = ''; app.appendChild(node); }
  var toastEl;
  function toast(msg, bad) {
    if (!toastEl) { toastEl = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.appendChild(toastEl); }
    toastEl.textContent = msg; toastEl.className = 'toast on' + (bad ? ' bad' : '');
    clearTimeout(toastEl._t); toastEl._t = setTimeout(function () { toastEl.className = 'toast'; }, bad ? 6500 : 3400);
  }

  /* ------------------------------------------------------------------ base64 + crypto (key mode) */
  function b64(buf) { var s = '', b = new Uint8Array(buf); for (var i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); }
  function unb64(s) { var bin = atob(s), b = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); return b; }
  function utf8b64(str) { return b64(new TextEncoder().encode(str)); }
  function b64utf8(s) { return new TextDecoder().decode(unb64(s.replace(/\s/g, ''))); }
  var enc = new TextEncoder();
  function norm(name) { return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase(); }
  function deriveKey(pw, salt, iter) {
    return crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveKey']).then(function (base) {
      return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    });
  }
  function sealToken(token, name, pw) {
    var salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    return deriveKey(pw, salt, ITER).then(function (key) {
      return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: enc.encode(norm(name)) }, key, enc.encode(token));
    }).then(function (ct) { return { name: String(name).trim(), iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct), added: new Date().toISOString().slice(0, 10) }; });
  }
  function openToken(u, pw) {
    return deriveKey(pw, unb64(u.salt), u.iter || ITER).then(function (key) {
      return crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(u.iv), additionalData: enc.encode(norm(u.name)) }, key, unb64(u.ct));
    }).then(function (pt) { return new TextDecoder().decode(pt); });
  }

  /* ------------------------------------------------------------------ GitHub API (key mode) */
  var TOKEN = null, ME = null, KEYS = null, TOKEN_EXPIRES = null, CAN_ACTIONS = true;
  function gh(method, path, body) {
    return fetch(API + path, {
      method: method, cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: { 'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      var exp = r.headers.get('github-authentication-token-expiration'); if (exp) TOKEN_EXPIRES = exp;
      if (r.status === 204) return null;
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error((j && j.message) || ('GitHub error ' + r.status)); e.status = r.status; throw e; }
        return j;
      });
    });
  }
  function readFile(path) { return gh('GET', '/repos/' + REPO + '/contents/' + path + '?ref=' + BRANCH + '&t=' + Date.now()).then(function (j) { return { text: b64utf8(j.content || ''), sha: j.sha }; }, function (e) { if (e.status === 404) return { text: null, sha: null }; throw e; }); }
  function commitFiles(files, message) {   // one commit containing several files: [{path, text} | {path, base64}]
    var base, tree;
    return gh('GET', '/repos/' + REPO + '/git/ref/heads/' + BRANCH).then(function (ref) {
      base = ref.object.sha; return gh('GET', '/repos/' + REPO + '/git/commits/' + base);
    }).then(function (c) {
      tree = c.tree.sha;
      return Promise.all(files.map(function (f) {
        return gh('POST', '/repos/' + REPO + '/git/blobs', { content: f.base64 != null ? f.base64 : utf8b64(f.text), encoding: 'base64' }).then(function (b) { return { path: f.path, mode: '100644', type: 'blob', sha: b.sha }; });
      }));
    }).then(function (entries) { return gh('POST', '/repos/' + REPO + '/git/trees', { base_tree: tree, tree: entries }); })
      .then(function (t) { return gh('POST', '/repos/' + REPO + '/git/commits', { message: message, tree: t.sha, parents: [base] }); })
      .then(function (c) { return gh('PATCH', '/repos/' + REPO + '/git/refs/heads/' + BRANCH, { sha: c.sha, force: false }).then(function () { return c.sha; }); });
  }
  function currentSha(path) { return gh('GET', '/repos/' + REPO + '/contents/' + path + '?ref=' + BRANCH + '&t=' + Date.now()).then(function (j) { return j.sha; }, function (e) { if (e.status === 404) return null; throw e; }); }
  function loadPublicKeys() { return fetch('keys.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : { users: [] }; }).catch(function () { return { users: [] }; }); }
  function saveKeys(newKeys, msg) {
    return currentSha(KEYS_PATH).then(function (sha) {
      return gh('PUT', '/repos/' + REPO + '/contents/' + KEYS_PATH, { message: msg, content: utf8b64(JSON.stringify(newKeys, null, 2) + '\n'), sha: sha || undefined, branch: BRANCH });
    }).then(function () { KEYS = newKeys; });
  }
  function loadKeysFresh() { return readFile(KEYS_PATH).then(function (f) { if (f.text) KEYS = JSON.parse(f.text); }, function () {}); }

  /* ------------------------------------------------------------------ admin service (service mode) */
  var STOKEN = null, USER = null, WAITING = {};
  function api(method, path, body) {
    var headers = { 'Content-Type': 'application/json' };
    if (STOKEN) headers.Authorization = 'Bearer ' + STOKEN;
    return fetch(SERVICE + path, { method: method, headers: headers, cache: 'no-store', referrerPolicy: 'no-referrer', body: body ? JSON.stringify(body) : undefined })
      .catch(function () { var e = new Error('Couldn’t reach the admin service. Check your internet connection.'); e.status = 0; throw e; })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) {
            var e = new Error(j.error || ('Error ' + r.status)); e.status = r.status; e.data = j;
            if (r.status === 401 && STOKEN && path !== '/auth/logout') { STOKEN = null; SS.set('token', null); DIRTY = false; setTimeout(function () { showLogin(e.message); }, 0); }
            throw e;
          }
          return j;
        });
      });
  }
  function startSession(r) { STOKEN = r.token; SS.set('token', STOKEN); USER = r.user; ME = USER.name; touch(); }

  /* The list of pages: every content/pages/*.json in the repo, with its title and address. */
  var PAGES = null, PAGE_MAP = {};
  function pathFromName(n) { return n === 'home' ? '/' : '/' + n.split('--').join('/') + '/'; }
  function pageList(entries) {
    return entries.filter(function (e) { return e.type === 'blob' && PAGE_FILE.test(e.name); }).map(function (e) {
      var name = e.name.replace(/\.json$/, ''), d = {};
      if (e.text) { try { d = JSON.parse(e.text) || {}; } catch (err) {} }
      return { name: name, file: 'pages/' + e.name, path: typeof d.path === 'string' ? d.path : pathFromName(name), title: typeof d.title === 'string' ? d.title : '', type: typeof d.type === 'string' ? d.type : '' };
    }).sort(function (a, b) { return a.path === '/' ? -1 : b.path === '/' ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0; });
  }
  function loadPages(fresh) {
    if (PAGES && !fresh) return Promise.resolve(PAGES);
    return store.pages().then(function (list) { PAGES = list; PAGE_MAP = {}; list.forEach(function (p) { PAGE_MAP[p.name] = p; }); return list; });
  }
  function pageLabel(p) { return (p.title || p.name) + ' (' + p.path + ')'; }

  /* One interface for both modes. */
  var PRACTICE = false;
  var store = {
    read: function (path) {
      if (SERVICE) return api('GET', '/content?path=' + encodeURIComponent(path)).then(function (r) { return { text: r.content, sha: r.sha, pending: r.pending }; });
      return readFile(path);
    },
    save: function (path, text, summary, sha, photos) {
      if (PRACTICE) return new Promise(function (res) { setTimeout(function () { res({ published: canPublishFile(path), practice: true }); }, 700); });
      if (SERVICE) {
        var up = Promise.resolve();
        Object.keys(photos).forEach(function (p) { up = up.then(function () { return api('POST', '/upload', { name: p.replace(/^uploads\//, ''), data: photos[p] }).catch(function (e) { if (e.status !== 409) throw e; }); }); });
        return up.then(function () { return api('PUT', '/content', { path: path, content: text, summary: summary, base_sha: sha }); });
      }
      return currentSha(path).then(function (cur) {
        if (cur && sha && cur !== sha) { var e = new Error('Someone else changed this while you were editing. Copy anything you need, then reload.'); e.conflict = true; throw e; }
        var files = [{ path: path, text: text }].concat(Object.keys(photos).map(function (p) { return { path: 'content/' + p, base64: photos[p] }; }));
        return commitFiles(files, summary + ': updated by ' + ME + ' (site admin)');
      }).then(function (commit) { return { published: true, commit: commit }; });
    },
    pages: function () {
      if (SERVICE) return api('GET', '/pages').then(function (r) { return r.pages || []; });
      return gh('GET', '/repos/' + REPO + '/contents/content/pages?ref=' + BRANCH + '&t=' + Date.now()).then(function (list) {
        var names = (Array.isArray(list) ? list : []).map(function (e) { return { name: e.name, type: e.type === 'file' ? 'blob' : e.type }; });
        var q = 'query($owner:String!,$name:String!,$expr:String!){repository(owner:$owner,name:$name){object(expression:$expr){... on Tree{entries{name type object{... on Blob{text}}}}}}}';
        return fetch(API + '/graphql', { method: 'POST', cache: 'no-store', referrerPolicy: 'no-referrer', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: q, variables: { owner: REPO.split('/')[0], name: REPO.split('/')[1], expr: BRANCH + ':content/pages' } }) })
          .then(function (r) { return r.json(); }).then(function (d) {
            var en = d && d.data && d.data.repository && d.data.repository.object && d.data.repository.object.entries;
            return Array.isArray(en) ? en.map(function (e) { return { name: e.name, type: e.type, text: e.object && e.object.text }; }) : null;
          }).catch(function () { return null; }).then(function (en) { return pageList(en || names); });
      });
    },
    history: function (path) {
      if (SERVICE) return api('GET', '/history?path=' + encodeURIComponent(path)).then(function (r) { return r.versions; });
      return gh('GET', '/repos/' + REPO + '/commits?sha=' + BRANCH + '&path=' + encodeURIComponent(path) + '&per_page=30').then(function (list) { return list.map(function (c) { return { sha: c.sha, message: c.commit.message.split('\n')[0], who: c.commit.author.name, date: c.commit.author.date }; }); });
    },
    version: function (path, sha) {
      if (SERVICE) return api('GET', '/history?path=' + encodeURIComponent(path) + '&sha=' + sha).then(function (r) { return r.content; });
      return gh('GET', '/repos/' + REPO + '/contents/' + path + '?ref=' + sha).then(function (j) { return b64utf8(j.content || ''); });
    },
    restore: function (path, sha, label) {
      if (PRACTICE) return Promise.resolve();
      if (SERVICE) return api('POST', '/history/restore', { path: path, sha: sha });
      return store.version(path, sha).then(function (text) { return commitFiles([{ path: path, text: text }], label + ': restored an earlier version by ' + ME + ' (site admin)'); });
    },
    recent: function () {
      if (SERVICE) return Promise.resolve(null);
      return gh('GET', '/repos/' + REPO + '/commits?sha=' + BRANCH + '&path=content&per_page=10');
    }
  };
  function ROLE() { return SERVICE ? (USER && USER.role) : 'admin'; }
  function ROLE_LABEL() { return SERVICE ? (USER && USER.roleName) : 'Editor'; }
  function isReviewer() { return SERVICE && USER && USER.role !== 'contributor'; }
  // Editors publish (and approve) page content: content/pages/*.json. The menu, footer and settings (settings.json),
  // new pages and embedded code wait for an administrator. Same rule as the service (EDITOR_FILES and adminOnly there).
  function canPublishFile(file) { file = String(file || '').replace(/^content\//, ''); if (!SERVICE) return true; var r = ROLE(); if (r === 'admin') return true; return r === 'editor' && /^pages\//.test(file); }

  /* ------------------------------------------------------------------ session */
  var idleT;
  function touch() { clearTimeout(idleT); if (TOKEN || STOKEN) idleT = setTimeout(function () { logout('You were signed out after 30 minutes without activity.'); }, IDLE_MS); }
  ['click', 'keydown', 'pointermove', 'scroll'].forEach(function (ev) { document.addEventListener(ev, touch, { passive: true }); });
  function logout(msg) {
    if (SERVICE && STOKEN) api('POST', '/auth/logout').catch(function () {});
    TOKEN = null; STOKEN = null; SS.set('token', null); USER = null; ME = null; DIRTY = false; PRACTICE = false; PAGES = null; clearTimeout(idleT); showLogin(msg);
  }
  window.addEventListener('beforeunload', function (e) { if (DIRTY && !PRACTICE) { e.preventDefault(); e.returnValue = ''; } });

  /* ------------------------------------------------------------------ sign-in screens */
  function gate(cardKids, wide) { return h('div', { class: 'gate' }, h('div', { class: 'gate-card' + (wide ? ' wide' : '') }, h('div', { class: 'gate-mark', text: 'YWAM SF BAY AREA' }), cardKids)); }
  function field(label, input, hint) { return h('label', { class: 'fld' }, h('span', { text: label }), input, hint ? h('small', { text: hint }) : null); }
  function pwCheck(pw, name, min) {
    min = min || MIN_PW;
    if (pw.length < min) return 'Use at least ' + min + ' characters. A short sentence or four random words works well.';
    if (norm(name) && norm(pw).indexOf(norm(name)) >= 0) return 'Please don’t include your name in the password.';
    if (/^(.)\1+$/.test(pw) || /^(password|ywam|letmein|1234)/i.test(pw)) return 'That password is too easy to guess.';
    return '';
  }
  function busy(btn, on, label) { btn.disabled = on; if (label) btn.textContent = label; }

  function boot() {
    if (!window.crypto || !crypto.subtle) { mount(gate([h('h1', { text: 'Secure connection needed' }), h('p', { text: 'Open this page over https (ywamsfbayarea.org/admin/) in an up-to-date browser.' })])); return; }
    if (!SERVICE) { loadPublicKeys().then(function (k) { KEYS = k && Array.isArray(k.users) ? k : { version: 1, users: [] }; if (KEYS.users.length) showLogin(); else showSetup(); }); return; }
    var m = /^#(invite|reset)=([A-Za-z0-9_-]{20,})$/.exec(location.hash);
    if (m) { history.replaceState(null, '', location.pathname); return m[1] === 'invite' ? showInvite(m[2]) : showReset(m[2]); }
    var saved = SS.get('token');
    if (saved) { STOKEN = saved; return api('GET', '/me').then(function (r) { USER = r.user; ME = USER.name; WAITING = r.waiting || {}; touch(); showApp('overview'); }).catch(function () { STOKEN = null; SS.set('token', null); boot(); }); }
    api('GET', '/health').then(function (r) { if (r.setup) showServiceSetup(); else showLogin(); }).catch(function (e) { mount(gate([h('h1', { text: 'Can’t reach the admin' }), h('p', { text: e.message + ' If this keeps happening, tell whoever looks after the site.' }), h('button', { class: 'btn', type: 'button', text: 'Try again', onclick: boot })])); });
  }

  function showLogin(msg) {
    if (SERVICE) return showServiceLogin(msg);
    var name = h('input', { autocomplete: 'username', required: true, autocapitalize: 'words' });
    var pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    var err = h('p', { class: 'err', role: 'alert', text: msg || '' });
    var btn = h('button', { class: 'btn', type: 'submit', text: 'Log in' });
    var form = h('form', { onsubmit: function (e) {
      e.preventDefault(); err.textContent = '';
      var u = KEYS.users.filter(function (x) { return norm(x.name) === norm(name.value); })[0];
      busy(btn, true, 'Checking…');
      var failed = function () { busy(btn, false, 'Log in'); err.textContent = 'That name and password don’t match.'; pw.value = ''; pw.focus(); };
      if (!u) { setTimeout(failed, 900); return; }
      openToken(u, pw.value).then(function (tok) {
        TOKEN = tok; ME = u.name; pw.value = '';
        return gh('GET', '/repos/' + REPO).then(function () { touch(); showApp('overview'); });
      }, failed).catch(function (e) {
        TOKEN = null; busy(btn, false, 'Log in');
        err.textContent = (e.status === 401 || e.status === 403) ? 'The site’s GitHub key has expired or been revoked. Ask whoever set up the admin to replace it.' : 'Couldn’t reach GitHub: ' + e.message;
      });
    } }, field('Your name', name), field('Password', pw), err, btn);
    mount(gate([h('span', { class: 'kick', text: 'Site admin' }), h('h1', { text: 'Welcome back.' }), h('p', { text: 'Log in to update the pages, menu and photos of the YWAM SF Bay Area website.' }), form,
      h('p', { class: 'gate-foot', text: 'Forgotten your password? Ask another editor to remove you and add you again.' })]));
    name.focus();
  }
  function showServiceLogin(msg) {
    var email = h('input', { type: 'email', autocomplete: 'username', required: true, autocapitalize: 'off', spellcheck: 'false' });
    var pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    var err = h('p', { class: 'err', role: 'alert', text: msg || '' });
    var btn = h('button', { class: 'btn', type: 'submit', text: 'Sign in' });
    var form = h('form', { onsubmit: function (e) {
      e.preventDefault(); err.textContent = ''; busy(btn, true, 'Signing in…');
      api('POST', '/auth/login', { email: email.value, password: pw.value }).then(function (r) { pw.value = ''; startSession(r); return api('GET', '/me'); })
        .then(function (r) { WAITING = r.waiting || {}; showApp('overview'); })
        .catch(function (e) { busy(btn, false, 'Sign in'); err.textContent = e.message; pw.value = ''; pw.focus(); });
    } }, field('Email', email), field('Password', pw), err, btn);
    mount(gate([h('span', { class: 'kick', text: 'Site admin' }), h('h1', { text: 'Welcome back.' }), h('p', { text: 'Sign in to update the YWAM SF Bay Area website.' }), form,
      h('p', { class: 'gate-foot' }, h('button', { class: 'link', type: 'button', text: 'Forgot password?', onclick: function () { showForgot(email.value); } }))]));
    email.focus();
  }
  function showForgot(prefill) {
    var email = h('input', { type: 'email', autocomplete: 'username', required: true, value: prefill || '' });
    var err = h('p', { class: 'err', role: 'alert' }), btn = h('button', { class: 'btn', type: 'submit', text: 'Email me a reset link' });
    var body = h('div', null, h('form', { onsubmit: function (e) {
      e.preventDefault(); err.textContent = ''; busy(btn, true, 'Sending…');
      api('POST', '/auth/forgot', { email: email.value }).then(function () {
        body.textContent = ''; body.appendChild(h('p', { class: 'okmsg', text: 'Check your email.' })); body.appendChild(h('p', { text: 'If ' + email.value + ' has access, a link to choose a new password is on its way. It works for 2 hours. (Check your spam folder too.)' }));
      }).catch(function (e2) { busy(btn, false, 'Email me a reset link'); err.textContent = e2.message; });
    } }, field('Your email', email), err, btn));
    mount(gate([h('span', { class: 'kick', text: 'Forgot password' }), h('h1', { text: 'Reset your password.' }), h('p', { text: 'We’ll email you a link to choose a new one.' }), body,
      h('p', { class: 'gate-foot' }, h('button', { class: 'link', type: 'button', text: '← Back to sign in', onclick: function () { showLogin(); } }))]));
    email.focus();
  }
  function newPasswordForm(intro, btnText, submit, withName) {
    var name = withName ? h('input', { autocomplete: 'name', value: withName.trim() }) : null;
    var pw = h('input', { type: 'password', autocomplete: 'new-password', required: true }), pw2 = h('input', { type: 'password', autocomplete: 'new-password', required: true });
    var err = h('p', { class: 'err', role: 'alert' }), btn = h('button', { class: 'btn', type: 'submit', text: btnText });
    return h('form', { onsubmit: function (e) {
      e.preventDefault(); err.textContent = '';
      var bad = pwCheck(pw.value, name ? name.value : '', 10); if (bad) { err.textContent = bad; return; }
      if (pw.value !== pw2.value) { err.textContent = 'The two passwords don’t match.'; return; }
      busy(btn, true, 'Saving…');
      submit(pw.value, name ? name.value : '').catch(function (e2) { busy(btn, false, btnText); err.textContent = e2.message; });
    } }, intro, name ? field('Your name', name, 'Shown on every change you make.') : null, field('New password', pw, 'At least 10 characters. A short sentence or four random words works well.'), field('New password again', pw2), err, btn);
  }
  function afterSignIn(r, msg) { startSession(r); return api('GET', '/me').then(function (m) { WAITING = m.waiting || {}; showApp('overview'); toast(msg); }); }
  function showReset(token) {
    mount(gate([h('span', { class: 'kick', text: 'New password' }), h('h1', { text: 'Choose a new password.' }),
      newPasswordForm(null, 'Save and sign in', function (pw) { return api('POST', '/auth/reset', { token: token, password: pw }).then(function (r) { return afterSignIn(r, 'Password changed. You’re signed in.'); }); })]));
  }
  function showInvite(token) {
    mount(gate([h('p', { class: 'loading', text: 'Checking your invitation…' })]));
    api('POST', '/auth/invite-info', { token: token }).then(function (inf) {
      mount(gate([h('span', { class: 'kick', text: 'Welcome' }), h('h1', { text: 'Set up your account.' }),
        h('p', { text: 'You’ve been given ' + inf.roleName + ' access to the YWAM SF Bay Area website, as ' + inf.email + '. Choose a password to finish.' }),
        newPasswordForm(null, 'Create my account', function (pw, name) { return api('POST', '/auth/accept', { token: token, password: pw, name: name }).then(function (r) { return afterSignIn(r, 'Welcome, ' + r.user.name.split(' ')[0] + '!'); }); }, inf.name)]));
    }).catch(function (e) { mount(gate([h('h1', { text: 'This link doesn’t work' }), h('p', { text: e.message }), h('button', { class: 'btn', type: 'button', text: 'Go to sign in', onclick: function () { showLogin(); } })])); });
  }
  function showServiceSetup() {
    var key = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false' }), email = h('input', { type: 'email', autocomplete: 'username' });
    var form = newPasswordForm(h('div', null, field('Setup key', key, 'The SETUP_KEY you saved on Cloudflare.'), field('Your email', email)), 'Finish setup', function (pw, nm) {
      return api('POST', '/setup', { setup_key: key.value, email: email.value, name: nm, password: pw }).then(function (r) { key.value = ''; return afterSignIn(r, 'Setup complete. Welcome, ' + r.user.name.split(' ')[0] + '.'); });
    }, ' ');
    mount(gate([h('span', { class: 'kick', text: 'First-time setup' }), h('h1', { text: 'Create the first administrator.' }), h('p', { text: 'This is a one-time step. After this, invite everyone else from People.' }), form]));
  }
  function showSetup() {   // key mode
    var tok = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'github_pat_…' });
    var name = h('input', { autocomplete: 'name' }), pw = h('input', { type: 'password', autocomplete: 'new-password' }), pw2 = h('input', { type: 'password', autocomplete: 'new-password' });
    var err = h('p', { class: 'err', role: 'alert' }), btn = h('button', { class: 'btn', type: 'submit', text: 'Finish setup' });
    var form = h('form', { onsubmit: function (e) {
      e.preventDefault(); err.textContent = '';
      var t = tok.value.trim();
      if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(t)) { err.textContent = 'That doesn’t look like a GitHub token. It should start with github_pat_.'; return; }
      if (!name.value.trim()) { err.textContent = 'Add your name.'; return; }
      var bad = pwCheck(pw.value, name.value); if (bad) { err.textContent = bad; return; }
      if (pw.value !== pw2.value) { err.textContent = 'The two passwords don’t match.'; return; }
      busy(btn, true, 'Encrypting and saving…'); TOKEN = t;
      gh('GET', '/repos/' + REPO + '/contents/content/settings.json?ref=' + BRANCH).then(function () { return sealToken(t, name.value, pw.value); })
        .then(function (u) { return saveKeys({ version: 1, repo: REPO, users: [u] }, 'Admin setup: add editor ' + u.name); })
        .then(function () { ME = name.value.trim(); tok.value = ''; pw.value = ''; pw2.value = ''; touch(); showApp('overview'); toast('Setup complete. Welcome, ' + ME + '.'); })
        .catch(function (e2) { TOKEN = null; busy(btn, false, 'Finish setup'); err.textContent = (e2.status === 401) ? 'GitHub didn’t accept that token.' : (e2.status === 403 || e2.status === 404) ? 'That token can’t write to the site. Check it has Contents: Read and write on ' + REPO + '.' : 'Something went wrong: ' + e2.message; });
    } },
      field('GitHub token', tok, 'Used once to set things up. It’s stored only in encrypted form.'), field('Your name', name, 'Shown on every change you make.'),
      field('Choose a password', pw, 'At least ' + MIN_PW + ' characters. A short sentence or four random words works well.'), field('Password again', pw2), err, btn);
    mount(gate([h('span', { class: 'kick', text: 'First-time setup' }), h('h1', { text: 'Set up the site admin.' }),
      h('p', { text: 'This is a one-time step for whoever looks after the site. You’ll create a GitHub key that can only edit this one website, then lock it with your password. (Later, the sign-in service replaces this: see service/README.md.)' }),
      h('ol', null,
        h('li', null, 'On GitHub, open Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.'),
        h('li', null, 'Resource owner: ', h('code', { text: REPO.split('/')[0] }), '. Repository access: Only select repositories → ', h('code', { text: REPO.split('/')[1] }), '.'),
        h('li', null, 'Permissions: Contents → Read and write. Optionally Actions → Read-only, so the admin can show when changes are live.'),
        h('li', null, 'Set an expiry (up to a year), generate it, and paste it below.')),
      form], true));
  }

  /* ------------------------------------------------------------------ sections */
  var F = {
    text: function (k, l, o) { return Object.assign({ k: k, l: l, t: 'text' }, o); },
    area: function (k, l, o) { return Object.assign({ k: k, l: l, t: 'area', full: true }, o); },
    photo: function (k, l, o) { return Object.assign({ k: k, l: l || 'Photo', t: 'photo', full: true }, o); },
    link: function (k, l, o) { return Object.assign({ k: k, l: l, t: 'link' }, o); }
  };
  var NAV_LINK_HINT = 'A page on this site like /peoples, or a full link starting with https://';
  var SECTIONS = [
    { id: 'overview', title: 'Home' },
    { id: 'pages', grp: 'Website', title: 'Pages' },
    { id: 'visual', grp: 'Website', title: 'Visual editor' },
    { id: 'menu', grp: 'Every page', file: 'settings.json', title: 'Menu & footer', page: '', summary: 'Menu & footer',
      intro: 'The menu at the top of every page, the footer links, the tagline and the logo.',
      beforeSave: function (d) {
        (d.nav || []).forEach(function (x) {
          if (Array.isArray(x.items) && !x.items.length) delete x.items;
          if (Array.isArray(x.items) && x.items.length && !String(x.url || '').trim()) delete x.url;
        });
      },
      fields: [F.text('site_title', 'Site name', { req: true }), F.text('tagline', 'Tagline', { full: true }),
        F.area('description', 'Description for Google and sharing', { hint: 'Used for any page that has no description of its own (and no paragraph to borrow one from). About 120–155 characters.' }),
        F.photo('logo', 'Logo', { hint: 'A PNG with a transparent background works best. It keeps its transparency.' }),
        { k: 'nav', l: 'Main menu', t: 'list', add: 'Add a menu item', title: function (x) { return x.label || 'New menu item'; }, sub: function (x) { return x.items && x.items.length ? 'Folder · ' + x.items.length + ' link' + (x.items.length > 1 ? 's' : '') : (x.url || 'No link yet'); },
          blank: { label: '', url: '' },
          fields: [F.text('label', 'Label', { req: true }), F.link('url', 'Link', { hint: NAV_LINK_HINT + '. Leave empty for a folder.' }),
            { k: 'items', l: 'Folder: links shown under this item', t: 'list', add: 'Add a link to this folder', title: function (x) { return x.label || 'New link'; }, sub: function (x) { return x.url || ''; }, blank: { label: '', url: '' },
              fields: [F.text('label', 'Label', { req: true }), F.link('url', 'Link', { req: true, hint: NAV_LINK_HINT })] }] },
        { k: 'footer_links', l: 'Footer links', t: 'list', add: 'Add a footer link', title: function (x) { return x.label || 'New link'; }, sub: function (x) { return x.url || ''; }, blank: { label: '', url: '' },
          fields: [F.text('label', 'Label', { req: true }), F.link('url', 'Link', { req: true, hint: NAV_LINK_HINT })] },
        F.area('footer_note', 'Footer note (optional)', { hint: 'A line of small print at the bottom of every page.' }),
        F.text('contact_email', 'Contact email in the footer (optional)', { hint: 'Shown at the bottom of every page, next to a link to the Contact Us page.' }),
        F.text('contact_phone', 'Contact phone in the footer (optional)', { hint: 'Only a public office number.' }),
        F.area('contact_address', 'Mailing address in the footer (optional)', { hint: 'One line per row, e.g. a PO box. The website is public: never a home address.' }),
        { k: 'mobile_buttons', l: 'Buttons at the bottom of the screen on phones', t: 'list', add: 'Add a button', title: function (x) { return x.label || 'New button'; }, sub: function (x) { return x.url || ''; }, blank: { label: '', url: '' },
          hint: 'Up to two. They stay in view on phones as people scroll; the last one is filled in black. Remove both to turn this off.',
          fields: [F.text('label', 'Label', { req: true }), F.link('url', 'Link', { req: true, hint: NAV_LINK_HINT })] }] },
    { id: 'settings', grp: 'Every page', file: 'settings.json', title: 'Settings', page: '', summary: 'Settings',
      intro: 'Where the website’s forms are sent, and visitor statistics.',
      fields: [{ k: 'form_email', l: 'Form emails', t: 'emails', full: true, hint: 'Every contact and sign-up form on the site is emailed here. Separate several addresses with commas. Nothing is stored on the website.' },
        { k: 'analytics_cloudflare_token', t: 'text', full: true, l: 'Cloudflare Web Analytics token (optional, no cookies)', hint: 'The 32-character token from Cloudflare → Web Analytics → Add a site. Leave empty to turn off.' },
        { k: 'analytics_ga4_id', t: 'text', full: true, l: 'Google Analytics 4 measurement ID (optional)', hint: 'Looks like G-ABC123XYZ. Leave empty for no Google Analytics. Not needed if Google Analytics is set up inside Tag Manager.' },
        { k: 'analytics_gtm_id', t: 'text', full: true, l: 'Google Tag Manager container ID (optional)', hint: 'Looks like GTM-ABC1234. Tags run only after a visitor accepts cookies. Leave empty for no Tag Manager.' }] }
  ];
  function pageSec(name) {
    var p = PAGE_MAP[name] || {};
    return { id: 'page:' + name, name: name, file: 'pages/' + name + '.json', title: p.title || name, page: p.path || pathFromName(name), render: renderPageEditor, validate: validatePage, beforeSave: cleanPage, isPage: true };
  }
  function secFor(id) {
    if (/^page:[a-z0-9][a-z0-9-]{0,120}$/.test(String(id))) return pageSec(id.slice(5));
    return SECTIONS.filter(function (x) { return x.id === id && x.file; })[0];
  }

  /* "How this works" panels: the exact steps for each part of the admin. */
  var HOWTO = {
    overview: ['Pick what you want to change in the menu on the left.', 'For quick word or photo changes, use the Visual editor: open a page and click the text right on it.', 'To change anything else on a page (links, buttons, the order of things, adding or removing a photo or paragraph), open it under Pages.', 'The menu at the top of every page and the footer are under Menu & footer.', 'Make your changes, then press the button at the bottom of the screen. Changes go live about 1–2 minutes after they’re published; refresh the page (Cmd+Shift+R or Ctrl+Shift+R) if you don’t see them.'],
    pages: ['Every page of the website is listed here. Type in the search box to find one.', 'Click a page to edit its title, its description for Google and everything on it, block by block.', 'To just change some words or a photo, the Visual editor is quicker.'],
    page: ['The page is made of sections, and each section of blocks (text, photos, buttons…), in the order they appear. Click a block to open it.', 'Text: select words and use the buttons above the text for bold, italic, headings, lists and links.', 'Use ↑ and ↓ to move a block, ✕ to remove it, and the “Add” buttons at the end of a section or column for new text, photos, buttons, space or a line.', '“Columns” blocks place things side by side. Open a column to change what’s in it.', 'Press Publish at the bottom when you’re done. History shows earlier versions.'],
    visual: ['Pick a page at the top. Everything outlined can be changed: click a heading, paragraph or button label and type.', 'In longer text, the small bar has B (bold), I (italic) and Link. Enter starts a new paragraph, Shift+Enter a new line; press Done or click elsewhere to finish, Esc to undo.', 'Click an outlined photo (or “Change photo” on a background) to replace it.', 'The menu and footer are shared by every page, so changes there show everywhere.', 'Use Desktop, Tablet and Phone to check how it looks. Your changes are kept as a draft in this browser until you press Publish, and History can undo them afterwards.', 'To add, remove or move things, or change links, open the page under Pages.'],
    menu: ['Each menu item is a link, or a folder with links inside it (leave the item’s own link empty and add links to the folder).', 'Links to pages on this site start with a slash, like /peoples. Links elsewhere start with https://.', 'Use ↑ and ↓ to change the order, ✕ to remove an item.', 'The tagline and logo appear at the top of every page.'],
    settings: ['Form emails: every contact and sign-up form on the site is sent to these addresses. Replying to one of those emails answers the person who filled in the form.', 'The analytics settings are optional. Leave them empty if you don’t use them.'],
    approvals: ['Each card is a change someone submitted. “See what changed” shows the old and new text side by side.', 'Approve it to publish it, or Send back with a short note saying what to change.', 'They get an email either way.'],
    mine: ['Changes you submitted that are waiting for approval, and ones that were sent back with a note.', 'To fix a sent-back change, open it: your version is still there. Make the change and submit it again.'],
    people: ['Invite someone with their name, email and level. They get an email to choose their own password.', 'Administrators: everything, including people, the menu, footer and settings. Editors: publish page changes straight away and approve contributors’ page changes; their changes to the menu, footer and settings (and to embedded code) go to an administrator; they can invite contributors. Contributors: everything waits for approval.', 'Turn someone off when they leave; you can turn them back on later.'],
    account: ['Change your password here. Forgot it? Use “Forgot password?” on the sign-in screen.'],
    guide: ['This page lists every “How this works” panel in one place. Press Print to keep a copy.']
  };
  function howto(id, open) {
    var steps = HOWTO[id]; if (!steps) return null;
    var seen = +(LS.get('howto.' + id) || 0); LS.set('howto.' + id, seen + 1);
    var d = h('details', { class: 'howto', 'data-tour': 'howto' }, h('summary', null, h('span', { class: 'q', 'aria-hidden': 'true', text: '?' }), 'How this works'), h('ol', null, steps.map(function (s) { return h('li', { text: s }); })));
    if (open || seen < 2) d.open = true;
    return d;
  }

  /* ------------------------------------------------------------------ formatting */
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function pd(s) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? { y: +m[1], m: +m[2], d: +m[3] } : null; }
  function fmtDate(s) { var d = pd(s); return d ? MON[d.m - 1] + ' ' + d.d + ', ' + d.y : (s || ''); }
  function todaySF() { try { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }); } catch (e) { return new Date().toISOString().slice(0, 10); } }
  function ago(t) { var ms = typeof t === 'number' ? t * 1000 : new Date(t).getTime(), s = (Date.now() - ms) / 1000; if (s < 90) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' h ago'; return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
  function showSome(box, items, render, first, step) {
    var n = 0, btn = h('button', { class: 'link show-more', type: 'button' });
    function more() {
      var upto = Math.min(items.length, n + (n ? step || 10 : first || 5));
      for (; n < upto; n++) box.appendChild(render(items[n], n));
      btn.textContent = 'Show more (' + (items.length - n) + ' older)';
      btn.hidden = n >= items.length;
    }
    btn.addEventListener('click', more); more();
    if (box.parentNode) box.parentNode.insertBefore(btn, box.nextSibling); else box.appendChild(btn);
    return btn;
  }
  function chip(status) { var L = { pending: 'Waiting for approval', sent_back: 'Sent back', approved: 'Published', withdrawn: 'Withdrawn', rejected: 'Removed' }; return h('span', { class: 'chip ' + status, text: L[status] || status }); }
  function plainText(v) { var d = new DOMParser().parseFromString('<!doctype html><body>' + String(v || ''), 'text/html').body; return (d.textContent || '').replace(/\s+/g, ' ').trim(); }

  /* ------------------------------------------------------------------ rich text (allow-list)
     Text blocks, quotes and captions are stored as simple HTML: p, h1–h4, strong, em, u, a (https, mailto, tel or a page on
     this site), br, ul, ol, li, blockquote, and class="ta-center" / "ta-right" on paragraphs and headings. Anything else
     (pasted styles, spans, images, scripts) is dropped and only its words are kept. The site build checks it again. */
  var RB = { P: 'p', H1: 'h1', H2: 'h2', H3: 'h3', H4: 'h4', H5: 'h4', H6: 'h4', BLOCKQUOTE: 'blockquote', UL: 'ul', OL: 'ol', LI: 'li' };
  var RI = { B: 'strong', STRONG: 'strong', I: 'em', EM: 'em', U: 'u' };
  var RDROP = /^(SCRIPT|STYLE|TEMPLATE|IFRAME|OBJECT|EMBED|SVG|MATH|IMG|PICTURE|VIDEO|AUDIO|CANVAS|INPUT|BUTTON|SELECT|TEXTAREA|NOSCRIPT|HEAD|TITLE|META|LINK)$/;
  function escHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function richSerialize(root, inline) {
    function align(n) {
      var st = (n.style && n.style.textAlign) || n.getAttribute('align') || '', c = ' ' + (n.getAttribute('class') || '') + ' ';
      var v = st || (/ ta-center /.test(c) ? 'center' : / ta-right /.test(c) ? 'right' : '');
      return v === 'center' ? ' class="ta-center"' : v === 'right' ? ' class="ta-right"' : '';
    }
    function kids(n) { var o = ''; [].forEach.call(n.childNodes, function (c) { o += walk(c); }); return o; }
    function tidy(z) { z = z.replace(/^\s+|\s+$/g, ''); if (/<br>$/.test(z) && z.replace(/<br>$/, '').replace(/<[^>]+>/g, '').trim()) z = z.replace(/(\s*<br>)+$/, ''); return z; }
    function walk(n) {
      if (n.nodeType === 3) return escHtml(n.nodeValue.replace(/ /g, ' ').replace(/\s+/g, ' '));
      if (n.nodeType !== 1) return '';
      var t = n.tagName.toUpperCase();
      if (t === 'BR') return '<br>';
      if (RDROP.test(t)) return '';
      if (t === 'A') { var hr = (n.getAttribute('href') || '').trim(), inner = kids(n); return LINK_RE.test(hr) && inner.replace(/<[^>]+>/g, '').trim() ? '<a href="' + escHtml(hr).replace(/"/g, '&quot;') + '">' + inner + '</a>' : inner; }
      var st = n.getAttribute('style') || '';
      var w = RI[t] || (t === 'SPAN' ? (/font-weight:\s*(bold|[6-9]00)/.test(st) ? 'strong' : /font-style:\s*italic/.test(st) ? 'em' : /text-decoration[^;]*underline/.test(st) ? 'u' : '') : '');
      if (w) { var x = kids(n); return x.replace(/<br>/g, '').replace(/<[^>]+>/g, '').trim() ? '<' + w + '>' + x + '</' + w + '>' : x; }
      if (inline) { var y = tidy(kids(n)); return (RB[t] || t === 'DIV') ? (y ? y + '<br>' : '') : y; }
      if (t === 'UL' || t === 'OL') { var li = ''; [].forEach.call(n.childNodes, function (c) { if (c.nodeType === 1 && c.tagName.toUpperCase() === 'LI') li += walk(c); else { var s = tidy(walk(c)); if (s) li += '<li>' + s + '</li>'; } }); return li ? '<' + RB[t] + '>' + li + '</' + RB[t] + '>' : ''; }
      if (t === 'LI') return '<li>' + tidy(kids(n).replace(/<\/?(p|h[1-4]|blockquote)( class="[^"]*")?>/g, ' ')) + '</li>';
      if (RB[t]) { var z = tidy(kids(n)); if (/<(p|h[1-4]|ul|ol|blockquote)\b/.test(z) && t !== 'BLOCKQUOTE') return z; return '<' + RB[t] + align(n) + '>' + z + '</' + RB[t] + '>'; }
      if (t === 'DIV' || t === 'SECTION' || t === 'ARTICLE' || t === 'FIGURE' || t === 'FIGCAPTION' || t === 'HEADER' || t === 'FOOTER' || t === 'MAIN') return blocks(n, align(n));
      return kids(n);
    }
    function blocks(parent, cls) {   // block-level children as they are; loose words and inline tags gathered into paragraphs
      var out = '', buf = '';
      function flush() { var b = tidy(buf); if (b) out += '<p' + (cls || '') + '>' + b + '</p>'; buf = ''; }
      [].forEach.call(parent.childNodes, function (c) {
        var tag = c.nodeType === 1 ? c.tagName.toUpperCase() : '';
        if (RB[tag] || /^(DIV|SECTION|ARTICLE|FIGURE|FIGCAPTION|HEADER|FOOTER|MAIN)$/.test(tag)) { flush(); out += walk(c); }
        else buf += walk(c);
      });
      flush();
      return out;
    }
    if (inline) { var s = tidy(kids(root)).replace(/(<br>\s*){3,}/g, '<br><br>'); return s.replace(/^(<br>\s*)+/, '').trim(); }
    return blocks(root, '').replace(/<p( class="[^"]*")?><\/p>/g, '');
  }
  function parseHtml(html) { return new DOMParser().parseFromString('<!doctype html><body><div>' + String(html || '') + '</div>', 'text/html').body.firstChild; }
  function richNorm(html, inline) { return richSerialize(parseHtml(html), inline); }
  function setRich(el, html, inline) { el.innerHTML = richNorm(html, inline); }   // safe: only allow-listed tags and checked links

  function richField(f, obj) {
    var inline = !!f.inline;
    var ed = h('div', { class: 'rich-ed' + (inline ? ' inline' : ''), contenteditable: 'true', role: 'textbox', 'aria-multiline': inline ? 'false' : 'true', 'aria-label': f.l, spellcheck: 'true' });
    setRich(ed, obj[f.k] || '', inline);
    function sync() { obj[f.k] = richSerialize(ed, inline); changed(); ed.dispatchEvent(new CustomEvent('retitle', { bubbles: true })); }
    ed.addEventListener('input', sync);
    ed.addEventListener('focus', function () { try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (e) {} });
    ed.addEventListener('keydown', function (e) {
      if (inline && e.key === 'Enter') { e.preventDefault(); document.execCommand('insertLineBreak'); sync(); }
      if ((e.metaKey || e.ctrlKey) && /^[biu]$/i.test(e.key)) { e.preventDefault(); document.execCommand({ b: 'bold', i: 'italic', u: 'underline' }[e.key.toLowerCase()]); sync(); }
    });
    ed.addEventListener('paste', function (e) {   // paste as clean text: paragraphs from blank lines
      var txt = (e.clipboardData || window.clipboardData).getData('text/plain'); if (txt == null) return;
      e.preventDefault();
      var html = inline ? escHtml(txt.replace(/\r/g, '')).replace(/\n+/g, '<br>') : txt.replace(/\r/g, '').split(/\n{2,}/).map(function (p) { return '<p>' + escHtml(p).replace(/\n/g, '<br>') + '</p>'; }).join('');
      document.execCommand('insertHTML', false, html); sync();
    });
    var saved = null;
    function keep() { var s = window.getSelection(); if (s.rangeCount && ed.contains(s.anchorNode)) saved = s.getRangeAt(0).cloneRange(); }
    function restore() { ed.focus(); if (saved) { var s = window.getSelection(); s.removeAllRanges(); s.addRange(saved); } }
    ed.addEventListener('keyup', keep); ed.addEventListener('mouseup', keep);
    function cmd(c, v) { ed.focus(); document.execCommand(c, false, v || null); sync(); }
    function b(label, title, fn, cls) { return h('button', { type: 'button', class: 'tb' + (cls ? ' ' + cls : ''), title: title, 'aria-label': title, text: label, onmousedown: function (e) { e.preventDefault(); }, onclick: fn }); }
    function link() {
      keep(); var u = prompt('Link address: a page on this site like /donate, or a full link starting with https:// (or mailto:)', '/'); if (!u) return;
      u = u.trim(); if (!LINK_RE.test(u)) { toast('Links must be a page address like /donate, or start with https://, mailto: or tel:.', true); return; }
      restore(); if (window.getSelection().isCollapsed) document.execCommand('insertHTML', false, '<a href="' + escHtml(u).replace(/"/g, '&quot;') + '">' + escHtml(u) + '</a>'); else document.execCommand('createLink', false, u); sync();
    }
    var tools = inline ? [b('B', 'Bold', function () { cmd('bold'); }), b('I', 'Italic', function () { cmd('italic'); }, 'i'), b('U', 'Underline', function () { cmd('underline'); }, 'u'), h('span', { class: 'sep' }), b('Link', 'Add a link to the selected words', link), b('Unlink', 'Remove the link', function () { cmd('unlink'); })]
      : [b('Text', 'Normal text', function () { cmd('formatBlock', 'p'); }), b('Title', 'Big title', function () { cmd('formatBlock', 'h1'); }), b('H2', 'Heading', function () { cmd('formatBlock', 'h2'); }), b('H3', 'Small heading', function () { cmd('formatBlock', 'h3'); }),
        h('span', { class: 'sep' }), b('B', 'Bold', function () { cmd('bold'); }), b('I', 'Italic', function () { cmd('italic'); }, 'i'), b('U', 'Underline', function () { cmd('underline'); }, 'u'),
        h('span', { class: 'sep' }), b('• List', 'Bulleted list', function () { cmd('insertUnorderedList'); }), b('1. List', 'Numbered list', function () { cmd('insertOrderedList'); }), b('“ Quote', 'Quote', function () { cmd('formatBlock', 'blockquote'); }),
        h('span', { class: 'sep' }), b('Left', 'Align left', function () { cmd('justifyLeft'); }), b('Centre', 'Centre', function () { cmd('justifyCenter'); }), b('Right', 'Align right', function () { cmd('justifyRight'); }),
        h('span', { class: 'sep' }), b('Link', 'Add a link to the selected words', link), b('Unlink', 'Remove the link', function () { cmd('unlink'); }), b('Clear', 'Remove bold, italic and links from the selection', function () { cmd('removeFormat'); cmd('unlink'); })];
    return h('div', { class: 'rich-wrap' }, h('div', { class: 'rich-tools', role: 'toolbar', 'aria-label': 'Formatting' }, tools), ed);
  }

  /* ------------------------------------------------------------------ app shell */
  var CUR = null, DATA = null, SHA = null, DIRTY = false, PENDING = {}, PREVIEW = {}, VE_NEXT = null;
  var shellEls = {};
  function extraNav() {
    var x = [];
    if (SERVICE) {
      if (isReviewer()) x.push({ id: 'approvals', title: 'Waiting for approval', badge: WAITING.changes });
      x.push({ id: 'mine', title: 'My submitted changes', badge: WAITING.sent_back, hide: ROLE() !== 'contributor' && !WAITING.mine });
      if (ROLE() === 'admin' || ROLE() === 'editor') x.push({ id: 'people', title: 'People' });
      x.push({ id: 'account', title: 'My account' });
    } else x.push({ id: 'editors', title: 'Editors & security' });
    x.push({ id: 'guide', title: 'Help guide' });
    return x.filter(function (i) { return !i.hide; });
  }
  function showApp(id) {
    var nav = h('nav', { 'aria-label': 'Sections', 'data-tour': 'nav' }), lastGrp = null;
    function navBtn(s) { nav.appendChild(h('button', { class: 'nav', type: 'button', 'data-id': s.id, onclick: function () { go(s.id); } }, s.title, s.badge ? h('span', { class: 'badge', text: String(s.badge), 'aria-label': s.badge + ' waiting' }) : null)); }
    navBtn({ id: 'overview', title: 'Home' });
    if (SERVICE) {
      var tasks = extraNav().filter(function (i) { return ['approvals', 'mine'].indexOf(i.id) >= 0; });
      if (tasks.length) { nav.appendChild(h('div', { class: 'grp', text: 'To do' })); tasks.forEach(navBtn); }
    }
    SECTIONS.forEach(function (s) {
      if (s.id === 'overview') return;
      if (s.grp !== lastGrp && s.grp) nav.appendChild(h('div', { class: 'grp', text: s.grp }));
      lastGrp = s.grp; navBtn(s);
    });
    nav.appendChild(h('div', { class: 'grp', text: 'You' }));
    extraNav().filter(function (i) { return ['approvals', 'mine'].indexOf(i.id) < 0; }).forEach(navBtn);
    var helpBtn = h('button', { class: 'help-btn', type: 'button', 'data-tour': 'help', onclick: function () { openHelp(helpBtn); } }, h('span', { class: 'q', 'aria-hidden': 'true', text: '?' }), 'Help & tour');
    var side = h('aside', { class: 'side' }, h('div', { class: 'brand' }, 'YWAM SF BAY AREA', h('small', { text: 'Site admin' })), nav, helpBtn,
      h('div', { class: 'who' }, 'Signed in as', h('b', { text: ME }), h('small', { class: 'lvl', text: ROLE_LABEL() }), h('button', { class: 'link', type: 'button', text: 'Sign out', onclick: function () { if (!DIRTY || PRACTICE || confirm('You have unsaved changes. Sign out anyway?')) logout('You’ve been signed out.'); } })));
    var main = h('main', { class: 'main', id: 'main' });
    var saveSt = h('span', { class: 'st' }), saveBtn = h('button', { class: 'btn', type: 'button', 'data-tour': 'save', text: 'Publish', onclick: save });
    var undoBtn = h('button', { class: 'btn ghost', type: 'button', text: 'Discard changes', onclick: function () { if (confirm('Discard your unsaved changes?')) { if (CUR === 'visual' && VE) LS.set(veDraftKey(VE.name), null); go(CUR, true); } } });
    var bar = h('div', { class: 'savebar', role: 'region', 'aria-label': 'Unsaved changes' }, saveSt, h('div', { class: 'acts' }, undoBtn, saveBtn));
    var practiceBar = h('div', { class: 'practice-bar', role: 'status' }, h('b', { text: 'Practice mode' }), ' Nothing you do here changes the website. ', h('button', { class: 'link', type: 'button', text: 'Leave practice mode', onclick: function () { setPractice(false); } }));
    shellEls = { side: side, nav: nav, main: main, bar: bar, saveSt: saveSt, saveBtn: saveBtn, practiceBar: practiceBar };
    mount(h('div', { class: 'shell' + (PRACTICE ? ' practicing' : '') }, practiceBar, side, main, bar));
    go(id, true);
    var toured = SERVICE ? (USER && USER.toured) : LS.get('toured.' + norm(ME));
    if (!toured) setTimeout(function () { startTour(); }, 600);
  }
  function refreshWaiting() { if (!SERVICE) return; api('GET', '/me').then(function (r) { WAITING = r.waiting || {}; USER = r.user; if (!DIRTY) showAppKeep(CUR); }).catch(function () {}); }
  function showAppKeep(id) { var y = window.scrollY; showApp(id); window.scrollTo(0, y); }
  function setDirty(v) { DIRTY = v; shellEls.bar.classList.toggle('on', v); shellEls.saveSt.textContent = v ? (PRACTICE ? 'Practice: you have unsaved changes.' : 'You have unsaved changes.') : ''; }
  function changed() { setDirty(true); }
  function saveLabel(s) {
    if (!SERVICE) return 'Publish';
    return canPublishFile(s && s.file) ? 'Publish' : 'Submit for approval';
  }
  function go(id, force) {
    if (!force && DIRTY && id !== CUR && !PRACTICE && !confirm('You have unsaved changes on this page. Leave without saving?')) return;
    CUR = id; DATA = null; SHA = null; PENDING = {}; setDirty(false);
    var navId = /^page:/.test(id) ? 'pages' : id;
    [].forEach.call(shellEls.nav.querySelectorAll('button.nav'), function (b) { if (b.getAttribute('data-id') === navId) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    shellEls.side.classList.remove('open');
    shellEls.main.textContent = '';
    shellEls.main.appendChild(h('p', { class: 'loading', text: 'Loading…' }));
    window.scrollTo(0, 0);
    var screens = { overview: renderOverview, pages: renderPages, visual: renderVisual, editors: renderEditors, approvals: renderApprovals, mine: renderMine, people: renderPeople, account: renderAccount, guide: renderGuide };
    if (screens[id]) return screens[id]();
    var s = secFor(id);
    if (!s) return go('overview', true);
    shellEls.saveBtn.textContent = saveLabel(s);
    store.read('content/' + s.file).then(function (f) {
      if (CUR !== id) return;
      if (f.text == null && !f.pending) throw new Error('This file isn’t in the website (any more).');
      DATA = JSON.parse((f.text == null ? null : f.text) || '{}'); SHA = f.sha;
      var note = null;
      if (f.pending) {
        try { DATA = JSON.parse(f.pending.content); } catch (e) {}
        note = f.pending.status === 'sent_back'
          ? h('div', { class: 'notice warn' }, h('b', { text: 'Sent back with a note: ' }), f.pending.note || '', h('br'), 'This is your version. Make the changes and submit it again.')
          : h('div', { class: 'notice' }, h('b', { text: 'Waiting for approval. ' }), 'You’re seeing the version you submitted ' + ago(f.pending.created) + '. Any new changes you submit replace it.');
      }
      (s.render || renderSection)(s, note);
    }).catch(function (e) { if (CUR !== id) return; shellEls.main.textContent = ''; shellEls.main.appendChild(h('p', { class: 'err', text: 'Couldn’t load this: ' + e.message })); });
  }
  function top(title, intro, acts) {
    return h('div', { class: 'mtop' }, h('div', null, h('button', { class: 'btn ghost small menu-btn', type: 'button', text: '☰ Menu', onclick: function () { shellEls.side.classList.add('open'); } }), h('h1', { text: title }), intro ? h('p', { text: intro }) : null), acts ? h('div', { class: 'acts' }, acts) : null);
  }

  /* ------------------------------------------------------------------ home */
  function renderOverview() {
    var main = shellEls.main; main.textContent = '';
    main.appendChild(top('Hello, ' + String(ME).split(' ')[0] + '.', SERVICE && ROLE() === 'contributor' ? 'Pick something on the left. Your changes are sent to an editor or administrator to approve before they go live.' : 'Pick something on the left to make changes. Published changes go live on the website in about 1–2 minutes.', [h('a', { class: 'btn ghost', href: SITE, target: '_blank', rel: 'noopener', text: 'View the site ↗' })]));
    main.appendChild(howto('overview'));
    var cards = h('div', { class: 'cards' }); main.appendChild(cards);
    cards.appendChild(h('div', { class: 'card' }, h('small', { class: 'kick', text: 'Quick start' }), h('b', { text: 'What would you like to do?' }),
      h('div', { class: 'qs' }, h('button', { class: 'btn small', type: 'button', text: 'Change words or photos', onclick: function () { go('visual'); } }), h('button', { class: 'btn ghost small', type: 'button', text: 'All pages', onclick: function () { go('pages'); } }), h('button', { class: 'btn ghost small', type: 'button', text: 'Menu & footer', onclick: function () { go('menu'); } }))));
    if (SERVICE) {
      if (isReviewer()) cards.appendChild(h('div', { class: 'card' + (WAITING.changes ? ' alert' : '') }, h('small', { class: 'kick', text: 'Waiting for your approval' }), h('b', { text: String(WAITING.changes || 0) }), h('p', { text: WAITING.changes ? 'Changes from other people.' : 'Nothing waiting.' }), WAITING.changes ? h('button', { class: 'link', type: 'button', text: 'Review them', onclick: function () { go('approvals'); } }) : null));
      if (WAITING.mine) cards.appendChild(h('div', { class: 'card' + (WAITING.sent_back ? ' alert' : '') }, h('small', { class: 'kick', text: 'Your submitted changes' }), h('b', { text: String(WAITING.mine) }), h('p', { text: WAITING.sent_back ? WAITING.sent_back + ' sent back with a note.' : 'Waiting for approval.' }), h('button', { class: 'link', type: 'button', text: 'See them', onclick: function () { go('mine'); } })));
    }
    store.read('content/settings.json').then(function (f) {
      var d = {}; try { d = JSON.parse(f.text || '{}'); } catch (e) {}
      var to = String(d.form_email || '').trim();
      cards.appendChild(h('div', { class: 'card' + (to ? '' : ' alert') }, h('small', { class: 'kick', text: 'Website forms' }), h('b', { text: to ? 'Sent to ' + to.split(/[\s,;]+/).filter(Boolean).length + ' address' + (to.split(/[\s,;]+/).filter(Boolean).length > 1 ? 'es' : '') : 'No address set' }),
        h('p', { text: to ? to : 'Contact and sign-up forms need an email address to go to.' }), h('button', { class: 'link', type: 'button', text: 'Change in Settings', onclick: function () { go('settings'); } })));
    }).catch(function () {});
    loadPages().then(function (list) {
      cards.appendChild(h('div', { class: 'card' }, h('small', { class: 'kick', text: 'Pages' }), h('b', { text: String(list.length) }), h('p', { text: 'pages on the website.' }), h('button', { class: 'link', type: 'button', text: 'See all pages', onclick: function () { go('pages'); } })));
    }).catch(function () {});
    if (SERVICE && ROLE() === 'admin') {
      var act = h('ul', { class: 'hist' });
      main.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Recent activity' }), h('p', { class: 'hint', text: 'Who published, approved or invited what. Every published version can be put back with the History button.' }), act));
      api('GET', '/audit').then(function (r) {
        var rows = (r.entries || []).slice(0, 60);
        if (!rows.length) act.appendChild(h('li', null, h('span', { class: 'empty', text: 'Nothing yet.' })));
        showSome(act, rows, function (e) { return h('li', null, h('span', { text: (e.name || 'Someone') + ': ' + String(e.action || '').replace(/-/g, ' ') + (e.detail ? ' · ' + e.detail : '') }), h('time', { text: ago(e.at) })); }, 5, 10);
      }).catch(function () { act.appendChild(h('li', null, h('span', { class: 'empty', text: 'Couldn’t load recent activity.' }))); });
    }
    if (!SERVICE) {
      var exp = TOKEN_EXPIRES ? new Date(TOKEN_EXPIRES.replace(' UTC', 'Z').replace(' ', 'T')) : null;
      if (exp && !isNaN(exp)) {
        var days = Math.round((exp - Date.now()) / 864e5);
        cards.appendChild(h('div', { class: 'card' + (days < 30 ? ' alert' : '') }, h('small', { class: 'kick', text: 'GitHub key' }), h('b', { text: days < 0 ? 'Expired' : 'Expires in ' + days + ' days' }), h('p', { text: days < 30 ? 'Replace it soon under Editors & security, or the admin will stop working.' : 'On ' + exp.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) + '.' })));
      }
      var hist = h('ul', { class: 'hist' });
      main.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Recent changes' }), h('p', { class: 'hint', text: 'Every save is kept, so anything can be rolled back with the History button.' }), hist));
      store.recent().then(function (list) {
        if (!list.length) hist.appendChild(h('li', null, h('span', { class: 'empty', text: 'No changes yet.' })));
        list.forEach(function (c) { hist.appendChild(h('li', null, h('span', { text: c.commit.message.split('\n')[0] }), h('time', { datetime: c.commit.author.date, text: ago(c.commit.author.date) }))); });
      }).catch(function () { hist.appendChild(h('li', null, h('span', { class: 'empty', text: 'Couldn’t load the history.' }))); });
    }
    main.appendChild(h('div', { class: 'panel tipbox' }, h('h2', { text: 'New here?' }), h('p', { class: 'hint', text: 'Take the two-minute tour, or switch on practice mode to try everything without changing the website.' }),
      h('div', { class: 'row' }, h('button', { class: 'btn slate', type: 'button', text: 'Take the tour', onclick: function () { startTour(); } }), h('button', { class: 'btn ghost', type: 'button', text: PRACTICE ? 'Leave practice mode' : 'Practice mode', onclick: function () { setPractice(!PRACTICE); } }))));
  }

  /* ------------------------------------------------------------------ pages list */
  function renderPages() {
    var main = shellEls.main; main.textContent = '';
    var refresh = h('button', { class: 'btn ghost', type: 'button', text: 'Refresh list', onclick: function () { PAGES = null; renderPages(); } });
    main.appendChild(top('Pages', 'Every page on the website. Click one to edit everything on it.', [refresh]));
    main.appendChild(howto('pages'));
    var q = h('input', { type: 'search', class: 'search', placeholder: 'Search pages…', 'aria-label': 'Search pages' });
    var list = h('div', { class: 'page-list', 'data-tour': 'pagelist' }, h('p', { class: 'loading', text: 'Loading the list of pages…' }));
    main.appendChild(h('div', { class: 'panel' }, q, list));
    var TYPES = { index: 'Home', page: 'Page', list: 'List', post: 'Story' };
    function draw() {
      list.textContent = '';
      var term = q.value.trim().toLowerCase();
      var rows = (PAGES || []).filter(function (p) { return !term || (p.title + ' ' + p.path).toLowerCase().indexOf(term) >= 0; });
      if (!rows.length) { list.appendChild(h('p', { class: 'empty', text: term ? 'No pages match.' : 'No pages found.' })); return; }
      rows.forEach(function (p) {
        list.appendChild(h('button', { type: 'button', class: 'page-row', onclick: function () { go('page:' + p.name); } },
          h('span', null, h('span', { class: 'pt', text: p.title || p.name }), h('br'), h('span', { class: 'pp', text: p.path })), h('span', { class: 'ty', text: TYPES[p.type] || p.type || 'Page' }), h('span', { class: 'chev', 'aria-hidden': 'true', text: '›' })));
      });
    }
    q.addEventListener('input', draw);
    loadPages().then(function () { if (CUR === 'pages') draw(); }).catch(function (e) { list.textContent = ''; list.appendChild(h('p', { class: 'err', text: 'Couldn’t load the list of pages: ' + e.message })); });
  }

  /* ------------------------------------------------------------------ generic form editor (Menu & footer, Settings) */
  function renderSection(s, note) {
    var main = shellEls.main; main.textContent = '';
    var view = h('a', { class: 'btn ghost', href: SITE + (s.page || ''), target: '_blank', rel: 'noopener', text: 'View on site ↗' });
    var histBtn = !SERVICE || ROLE() !== 'contributor' ? h('button', { class: 'btn ghost', type: 'button', 'data-tour': 'history', text: 'History', onclick: function () { showHistory(s); } }) : null;
    main.appendChild(top(s.title, s.intro, [histBtn, view]));
    main.appendChild(howto(s.id));
    if (note) main.appendChild(note);
    main.appendChild(h('div', { id: 'pubstatus' }));
    main.appendChild(h('div', { class: 'panel', 'data-tour': 'form' }, fieldsFor(s.fields, DATA)));
  }
  function fieldsFor(fields, obj) {
    var wrap = h('div', { class: 'grid' });
    fields.forEach(function (f) { var el = renderField(f, obj); if (f.full || f.t === 'list' || f.t === 'area' || f.t === 'photo' || f.t === 'bool' || f.t === 'rich') el.classList.add('full'); wrap.appendChild(el); });
    return wrap;
  }
  function inputFor(f, obj, type) {
    var i = h('input', { type: type, value: obj[f.k] == null ? '' : String(obj[f.k]), required: f.req || null });
    if (type === 'number') { i.min = '0'; i.step = '1'; i.inputMode = 'numeric'; }
    i.addEventListener('input', function () {
      var v = i.value;
      if (type === 'number') v = v === '' ? '' : +v;
      else if (f.t === 'decimal') v = v.trim() !== '' && !isNaN(+v) ? +v : v;
      obj[f.k] = v; changed(); i.dispatchEvent(new CustomEvent('retitle', { bubbles: true }));
    });
    if (f.t === 'link' || f.t === 'emails') i.addEventListener('change', function () { obj[f.k] = i.value.trim(); i.value = obj[f.k]; });
    return i;
  }
  function renderField(f, obj) {
    var t = f.t;
    if (t === 'text' || t === 'link' || t === 'email' || t === 'emails' || t === 'number' || t === 'decimal') {
      var inp = inputFor(f, obj, t === 'number' ? 'number' : t === 'email' ? 'email' : 'text');
      if (t === 'link') { inp.spellcheck = false; inp.autocapitalize = 'off'; inp.placeholder = '/page-address or https://…'; }
      if (t === 'decimal') inp.inputMode = 'decimal';
      if (f.readonly) inp.readOnly = true;
      return field(f.l, inp, f.hint);
    }
    if (t === 'area') { var a = h('textarea', { required: f.req || null, class: f.cls || null }); a.value = obj[f.k] || ''; a.addEventListener('input', function () { obj[f.k] = a.value; changed(); a.dispatchEvent(new CustomEvent('retitle', { bubbles: true })); }); return field(f.l, a, f.hint); }
    if (t === 'rich') return h('div', { class: 'fld' }, h('span', { text: f.l }), richField(f, obj), f.hint ? h('small', { text: f.hint }) : null);
    if (t === 'select') {
      var sel = h('select'), cur = obj[f.k], vals = f.opts.map(function (o) { return Array.isArray(o) ? o[0] : o; });
      if (cur == null || cur === '') sel.appendChild(h('option', { value: '', text: '(the usual)' }));
      else if (vals.indexOf(cur) < 0) sel.appendChild(h('option', { value: String(cur), text: String(cur) }));
      f.opts.forEach(function (o) { var v = Array.isArray(o) ? o[0] : o, l = Array.isArray(o) ? o[1] : o; sel.appendChild(h('option', { value: v, text: l })); });
      sel.value = cur == null ? '' : String(cur);
      sel.addEventListener('change', function () { if (sel.value === '') delete obj[f.k]; else obj[f.k] = sel.value; changed(); sel.dispatchEvent(new CustomEvent('retitle', { bubbles: true })); });
      return field(f.l, sel, f.hint);
    }
    if (t === 'bool') { var cb = h('input', { type: 'checkbox', checked: !!obj[f.k] }); cb.addEventListener('change', function () { obj[f.k] = cb.checked; changed(); cb.dispatchEvent(new CustomEvent('retitle', { bubbles: true })); }); return h('label', { class: 'toggle' }, cb, h('span', { class: 'sw', 'aria-hidden': 'true' }), h('span', { text: f.l })); }
    if (t === 'photo') return photoField(f, obj);
    if (t === 'list') return listField(f, obj);
    return h('div');
  }

  /* photos: shown from the website (/uploads/…), or straight from the repo if the site hasn't been rebuilt yet */
  function photoSrc(v) {
    if (!v) return '';
    if (PREVIEW[v]) return PREVIEW[v];
    if (/^uploads\/[A-Za-z0-9._-]+$/.test(v)) return SITE + v;
    return '';
  }
  function photoImg(v, cls) {
    var src = photoSrc(v), im = h('img', { class: cls, src: src, alt: '' });
    if (!PREVIEW[v] && /^uploads\/[A-Za-z0-9._-]+$/.test(v)) im.addEventListener('error', function once() { im.removeEventListener('error', once); im.src = RAW + v; });
    return im;
  }
  function photoName(base) { return String(base || 'photo').toLowerCase().replace(/<[^>]+>/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'photo'; }
  function photoField(f, obj) {
    var pv, file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/heic,image/heif' }), note = h('span', { class: 'new' });
    function draw() { var n = photoSrc(obj[f.k]) ? photoImg(obj[f.k], 'pv') : h('div', { class: 'pv none', text: 'No photo' }); if (pv) pv.replaceWith(n); pv = n; }
    draw();
    file.addEventListener('change', function () {
      var fl = file.files && file.files[0]; file.value = ''; if (!fl) return;
      note.textContent = 'Preparing photo…';
      resizeImage(fl, 2000).then(function (r) {
        var path = 'uploads/' + photoName(obj.alt || obj.label || obj.title || f.base || 'photo') + '-' + todaySF().replace(/-/g, '') + '-' + Math.random().toString(36).slice(2, 6) + '.' + r.ext;
        PENDING[path] = r.base64; PREVIEW[path] = r.dataUrl; obj[f.k] = path;
        if (f.dims) { obj.w = r.w; obj.h = r.h; }
        changed(); draw(); note.textContent = 'New photo, saved when you publish.';
        pick.textContent = 'Replace photo';
        pv.dispatchEvent(new CustomEvent('retitle', { bubbles: true }));
      }).catch(function (e) { note.textContent = ''; toast(e.message, true); });
    });
    var pick = h('button', { class: 'btn slate small', type: 'button', text: obj[f.k] ? 'Replace photo' : 'Upload photo', onclick: function () { file.click(); } });
    var rm = f.noRemove ? null : h('button', { class: 'link', type: 'button', text: 'Remove photo', onclick: function () { obj[f.k] = ''; changed(); draw(); note.textContent = ''; pick.textContent = 'Upload photo'; pv.dispatchEvent(new CustomEvent('retitle', { bubbles: true })); } });
    return h('div', { class: 'fld' }, h('span', { text: f.l }), h('div', { class: 'photo' }, pv, h('div', { class: 'pa' }, pick, rm, note, file)), f.hint ? h('small', { text: f.hint }) : null);
  }
  // Photos are made smaller in the browser before upload (at most 2000 px). PNGs stay PNG (logos keep their transparency).
  function resizeImage(file, max) {
    if (file.size > 25 * 1024 * 1024) return Promise.reject(new Error('That photo is over 25 MB. Please choose a smaller one.'));
    var png = file.type === 'image/png';
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), im = new Image();
      im.onload = function () {
        var w = im.naturalWidth, hh = im.naturalHeight, s = Math.min(1, max / Math.max(w, hh));
        var c = document.createElement('canvas'); c.width = Math.round(w * s); c.height = Math.round(hh * s);
        var ctx = c.getContext('2d'); if (!png) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); } ctx.drawImage(im, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        var dataUrl = png ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.85);
        if (dataUrl.length > 10500000) { rej(new Error('That picture is too large even after resizing. Try a JPEG photo instead.')); return; }
        res({ dataUrl: dataUrl, base64: dataUrl.split(',')[1], w: c.width, h: c.height, ext: png ? 'png' : 'jpg' });
      };
      im.onerror = function () { URL.revokeObjectURL(url); rej(new Error('This browser can’t read that photo. Try a JPEG or PNG (on iPhone, Safari can convert HEIC photos).')); };
      im.src = url;
    });
  }

  function listField(f, obj) {
    if (!Array.isArray(obj[f.k])) obj[f.k] = [];
    var arr = obj[f.k], list = h('div', { class: 'list' });
    function itemTitle(x) { return f.title ? f.title(x) : (x.label || x.title || x.name || 'New item'); }
    function draw(openIdx) {
      list.textContent = '';
      if (!arr.length) list.appendChild(h('p', { class: 'empty', text: 'Nothing here yet.' }));
      arr.forEach(function (x, i) {
        var thumbF = f.fields.filter(function (q) { return q.t === 'photo'; })[0];
        var ttl = h('span', { class: 'ttl' }), thumb = null;
        function retitle() {
          ttl.textContent = ''; ttl.appendChild(document.createTextNode(itemTitle(x) || 'New item'));
          var sb = f.sub ? f.sub(x) : ''; if (sb) ttl.appendChild(h('small', { text: sb }));
          if (thumbF) { var n = photoSrc(x[thumbF.k]) ? photoImg(x[thumbF.k], 'thumb') : h('span', { class: 'thumb ini', text: (itemTitle(x) || '?').split(/\s+/).map(function (w) { return w[0] || ''; }).join('').slice(0, 2).toUpperCase() }); if (thumb) thumb.replaceWith(n); thumb = n; }
        }
        var up = h('button', { class: 'ib', type: 'button', 'aria-label': 'Move up', text: '↑', disabled: i === 0 || null, onclick: function (e) { e.stopPropagation(); arr.splice(i - 1, 0, arr.splice(i, 1)[0]); changed(); draw(); } });
        var dn = h('button', { class: 'ib', type: 'button', 'aria-label': 'Move down', text: '↓', disabled: i === arr.length - 1 || null, onclick: function (e) { e.stopPropagation(); arr.splice(i + 1, 0, arr.splice(i, 1)[0]); changed(); draw(); } });
        var del = h('button', { class: 'ib del', type: 'button', 'aria-label': 'Delete', text: '✕', onclick: function (e) { e.stopPropagation(); if (confirm('Delete “' + (itemTitle(x) || 'this item') + '”? It disappears from the site when you publish.')) { arr.splice(i, 1); changed(); draw(); } } });
        var item = h('div', { class: 'item' + (i === openIdx ? '' : ' closed') });
        var header = h('header', { role: 'button', tabindex: '0', 'aria-expanded': String(i === openIdx), onclick: function () { var c = item.classList.toggle('closed'); header.setAttribute('aria-expanded', String(!c)); }, onkeydown: function (e) { if (e.target === header && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); header.click(); } } });
        retitle();
        header.appendChild(h('span', { class: 'chev', 'aria-hidden': 'true', text: '›' }));
        if (thumb) header.appendChild(thumb);
        header.appendChild(ttl); header.appendChild(h('span', { class: 'tools' }, up, dn, del));
        var body = h('div', { class: 'body' }, fieldsFor(f.fields, x));
        body.addEventListener('retitle', function () { var old = thumb; retitle(); if (old && old !== thumb && !thumb.parentNode) header.insertBefore(thumb, ttl); });
        item.appendChild(header); item.appendChild(body); list.appendChild(item);
      });
    }
    draw();
    var add = h('button', { class: 'btn ghost small add', type: 'button', 'data-tour': 'add', text: '+ ' + (f.add || 'Add'), onclick: function () { arr.push(JSON.parse(JSON.stringify(f.blank || {}))); changed(); draw(arr.length - 1); var last = list.lastChild; if (last) { var inp = last.querySelector('input,textarea,select'); if (inp) inp.focus(); last.scrollIntoView({ block: 'nearest' }); } } });
    return h('div', { class: f.nested ? 'sublist' : '' }, h('div', { class: 'fld', style: 'margin-bottom:8px' }, h('span', { text: f.l }), f.hint ? h('small', { class: 'hint', text: f.hint }) : null), list, add);
  }
  SECTIONS.forEach(function (s) { (s.fields || []).forEach(function (f) { (f.fields || []).forEach(function (g) { if (g.t === 'list') g.nested = true; }); }); });

  /* ------------------------------------------------------------------ page editor: title, description and every block */
  var BLOCK_LABEL = { text: 'Text', image: 'Photo', button: 'Button', spacer: 'Space', line: 'Line', quote: 'Quote', map: 'Map', form: 'Form', code: 'Embed', row: 'Columns' };
  var FORM_TYPES = [['name', 'Name'], ['email', 'Email'], ['text', 'Short answer'], ['textarea', 'Long answer']];
  var BLOCK_FIELDS = {
    text: [{ k: 'html', l: 'Text', t: 'rich' }],
    image: [F.photo('src', 'Photo', { dims: true, noRemove: true, base: 'photo' }), F.text('alt', 'Describe the photo for people who can’t see it (alt text)', { full: true }),
      F.link('link', 'Link when the photo is clicked (optional)', { full: true, hint: NAV_LINK_HINT }), { k: 'caption', l: 'Caption (optional)', t: 'rich', inline: true }],
    button: [F.text('text', 'Button text', { req: true }), F.link('url', 'Link', { req: true, hint: 'A page like /donate, a full https:// link, or mailto:name@example.org' }),
      { k: 'size', l: 'Size', t: 'select', opts: [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']] }, { k: 'align', l: 'Position', t: 'select', opts: [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']] }],
    spacer: [{ k: 'size', l: 'Height (1 = small … 5 = large; halves like 1.5 work too)', t: 'decimal' }],
    line: [],
    quote: [{ k: 'html', l: 'Quote', t: 'rich' }, F.text('source', 'Who said it (optional)', { full: true })],
    map: [F.text('title', 'Place name'), F.text('address', 'Address', { full: true }), { k: 'lat', l: 'Latitude', t: 'decimal', hint: 'e.g. 37.7749' }, { k: 'lng', l: 'Longitude', t: 'decimal', hint: 'e.g. -122.4194' }, { k: 'zoom', l: 'Zoom (1 = world, 18 = street)', t: 'number' }],
    form: [F.text('name', 'Form name (used in the email subject)'), F.text('button', 'Button text'), F.area('thanks', 'Message after sending'),
      { k: 'fields', l: 'Questions', t: 'list', nested: true, add: 'Add a question', title: function (x) { return x.label || 'New question'; }, sub: function (x) { var o = FORM_TYPES.filter(function (t) { return t[0] === x.type; })[0]; return (o ? o[1] : x.type || '') + (x.required ? ' · required' : ''); },
        blank: { type: 'text', label: '', required: false }, fields: [{ k: 'type', l: 'Kind of answer', t: 'select', opts: FORM_TYPES }, F.text('label', 'Question', { req: true }), { k: 'required', l: 'Required', t: 'bool' }] }]
  };
  var BLOCK_BLANK = { text: { t: 'text', html: '' }, image: { t: 'image', src: '', alt: '' }, button: { t: 'button', text: '', url: '', size: 'small', align: 'center' }, spacer: { t: 'spacer', size: 1 }, line: { t: 'line' } };
  function blockSummary(b) {
    switch (b.t) {
      case 'text': return plainText(b.html).slice(0, 100) || '(empty line)';
      case 'quote': return plainText(b.html).slice(0, 100) + (b.source ? ' — ' + b.source : '');
      case 'image': return b.alt || (b.src ? b.src.replace(/^uploads\//, '') : 'No photo yet');
      case 'button': return (b.text || 'No text yet') + (b.url ? '  →  ' + b.url : '');
      case 'spacer': return 'Empty space';
      case 'line': return 'A dividing line';
      case 'map': return b.title || b.address || 'Map';
      case 'form': return (b.name || 'Form') + ' · ' + (b.fields || []).length + ' questions';
      case 'code': return 'Embedded code (videos, widgets)';
      case 'row': return (b.cols || []).length + ' columns side by side';
      default: return b.t || '';
    }
  }
  function renderPageEditor(s, note) {
    var main = shellEls.main; main.textContent = '';
    var d = DATA;
    if (d.title) s.title = d.title;
    var back = h('button', { class: 'btn ghost', type: 'button', text: '← All pages', onclick: function () { go('pages'); } });
    var vis = h('button', { class: 'btn ghost', type: 'button', text: 'Visual editor', onclick: function () { VE_NEXT = s.name; go('visual'); } });
    var histBtn = !SERVICE || ROLE() !== 'contributor' ? h('button', { class: 'btn ghost', type: 'button', 'data-tour': 'history', text: 'History', onclick: function () { showHistory(s); } }) : null;
    var view = h('a', { class: 'btn ghost', href: SITE + String(d.path || s.page).replace(/^\//, ''), target: '_blank', rel: 'noopener', text: 'View on site ↗' });
    main.appendChild(top(d.title || s.name, (d.path || s.page) + (SERVICE && ROLE() === 'editor' ? ' · Your changes to this page are published straight away.' : ''), [back, vis, histBtn, view]));
    main.appendChild(howto('page'));
    if (note) main.appendChild(note);
    main.appendChild(h('div', { id: 'pubstatus' }));
    var about = [F.text('title', 'Page title', { req: true, full: true, hint: 'Shown at the top of the page, in the browser tab and in Google.' }), F.area('description', 'Description for Google and sharing', { hint: 'About 120–155 characters: what someone will find on this page.' })];
    if (d.heading !== undefined) about.splice(1, 0, F.text('heading', 'Heading on the page', { full: true }));
    main.appendChild(h('div', { class: 'panel', 'data-tour': 'form' }, h('div', { class: 'panel-head' }, h('h2', { text: 'About this page' })), fieldsFor(about, d)));
    if (Array.isArray(d.posts)) main.appendChild(h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', { text: 'Listed on this page' }), h('small', { text: d.posts.length + ' items' })),
      fieldsFor([{ k: 'posts', l: 'Items', t: 'list', add: 'Add an item', title: function (x) { return x.title || 'New item'; }, sub: function (x) { return x.url || ''; }, blank: { title: '', url: '', image: '', excerpt: '' },
        fields: [F.text('title', 'Title', { req: true, full: true }), F.link('url', 'Link', { full: true, hint: NAV_LINK_HINT }), F.photo('image', 'Photo'), F.area('excerpt', 'Short text')] }], d)));
    (d.sections || []).forEach(function (sec, si) {
      if (!Array.isArray(sec.items)) sec.items = [];
      var bg = h('div');
      function drawBg() {
        bg.textContent = '';
        if (sec.background && typeof sec.background === 'object') bg.appendChild(photoField({ k: 'src', l: 'Background photo', base: 'background', hint: 'Shown behind this section. Remove it for a plain background.' }, sec.background));
        else bg.appendChild(h('button', { class: 'btn ghost small', type: 'button', text: '+ Background photo', onclick: function () { sec.background = { src: '' }; drawBg(); } }));
      }
      drawBg();
      main.appendChild(h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', { text: 'Section ' + (si + 1) }), sec.id ? h('small', { text: String(sec.id).replace(/[-_]/g, ' ') }) : null), bg, blockList(sec.items)));
    });
    if (!(d.sections || []).length) main.appendChild(h('p', { class: 'empty', text: 'This page has no sections.' }));
  }
  function blockList(arr) {
    var box = h('div', { class: 'blocks' });
    function draw(openIdx) {
      box.textContent = '';
      if (!arr.length) box.appendChild(h('p', { class: 'empty', text: 'Nothing here yet.' }));
      arr.forEach(function (b, i) { box.appendChild(blockCard(arr, i, draw, openIdx === i)); });
      var add = h('div', { class: 'addbar' }, h('span', { text: 'Add' }));
      [['text', 'Text'], ['image', 'Photo'], ['button', 'Button'], ['spacer', 'Space'], ['line', 'Line']].forEach(function (t) {
        add.appendChild(h('button', { class: 'btn ghost small', type: 'button', text: '+ ' + t[1], onclick: function () { arr.push(JSON.parse(JSON.stringify(BLOCK_BLANK[t[0]]))); changed(); draw(arr.length - 1); var last = box.querySelectorAll(':scope > .item'); last = last[last.length - 1]; if (last) { last.scrollIntoView({ block: 'nearest' }); var ed = last.querySelector('.rich-ed,input'); if (ed) ed.focus(); } } }));
      });
      box.appendChild(add);
    }
    draw();
    return box;
  }
  function blockCard(arr, i, redraw, open) {
    var b = arr[i], isRow = b.t === 'row';
    var ttl = h('span', { class: 'ttl' }), thumb = null;
    function retitle() {
      ttl.textContent = blockSummary(b);
      if (b.t === 'image') { var n = photoSrc(b.src) ? photoImg(b.src, 'thumb') : h('span', { class: 'thumb ini', text: '?' }); if (thumb && thumb.parentNode) thumb.replaceWith(n); thumb = n; }
    }
    retitle();
    var up = h('button', { class: 'ib', type: 'button', 'aria-label': 'Move up', text: '↑', disabled: i === 0 || null, onclick: function (e) { e.stopPropagation(); arr.splice(i - 1, 0, arr.splice(i, 1)[0]); changed(); redraw(); } });
    var dn = h('button', { class: 'ib', type: 'button', 'aria-label': 'Move down', text: '↓', disabled: i === arr.length - 1 || null, onclick: function (e) { e.stopPropagation(); arr.splice(i + 1, 0, arr.splice(i, 1)[0]); changed(); redraw(); } });
    var del = h('button', { class: 'ib del', type: 'button', 'aria-label': 'Remove', text: '✕', onclick: function (e) {
      e.stopPropagation();
      var what = isRow ? 'these columns and everything in them' : 'this ' + (BLOCK_LABEL[b.t] || 'block').toLowerCase() + ' block';
      if (confirm('Remove ' + what + '? It disappears from the page when you publish.' + (b.t === 'code' && ROLE() !== 'admin' ? ' (An administrator will need to approve this.)' : ''))) { arr.splice(i, 1); changed(); redraw(); }
    } });
    var item = h('div', { class: 'item' + (isRow ? ' rowblk' : '') + (open || isRow ? '' : ' closed') });
    var header = h('header', { role: 'button', tabindex: '0', 'aria-expanded': String(!!(open || isRow)), onclick: function () { var c = item.classList.toggle('closed'); header.setAttribute('aria-expanded', String(!c)); }, onkeydown: function (e) { if (e.target === header && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); header.click(); } } },
      h('span', { class: 'chev', 'aria-hidden': 'true', text: '›' }), h('span', { class: 'btype', text: BLOCK_LABEL[b.t] || b.t || 'Block' }), thumb, ttl, h('span', { class: 'tools' }, up, dn, del));
    var body = h('div', { class: 'body' });
    if (isRow) {
      var cols = h('div', { class: 'cols' });
      (b.cols || []).forEach(function (c, ci) {
        if (!Array.isArray(c.items)) c.items = [];
        cols.appendChild(h('div', { class: 'col' }, h('span', { class: 'col-l', text: 'Column ' + (ci + 1) + (c.span ? ' · width ' + c.span + ' of 12' : '') }), blockList(c.items)));
      });
      body.appendChild(cols);
    } else if (b.t === 'code') {
      if (ROLE() === 'admin') body.appendChild(fieldsFor([F.area('html', 'Embed code (HTML)', { cls: 'codebox', hint: 'Only paste code from a source you trust, such as a video or donation widget. It is put on the page exactly as it is.' })], b));
      else body.appendChild(h('p', { class: 'hint', text: 'Embedded code (for example a video or a widget). Only an administrator can change it.' }));
    } else if (BLOCK_FIELDS[b.t]) {
      body.appendChild(fieldsFor(BLOCK_FIELDS[b.t], b));
    } else body.appendChild(h('p', { class: 'hint', text: 'This kind of block can’t be changed here.' }));
    body.addEventListener('retitle', function (e) { if (isRow) return; e.stopPropagation(); retitle(); if (thumb && !thumb.parentNode) header.insertBefore(thumb, ttl); });
    item.appendChild(header); item.appendChild(body);
    return item;
  }
  function walkBlocks(items, where, errs) {
    (items || []).forEach(function (b, i) {
      var w = where + ' › ' + (BLOCK_LABEL[b.t] || 'Block') + ' ' + (i + 1);
      if (b.t === 'row') { (b.cols || []).forEach(function (c, ci) { walkBlocks(c.items, where + ' › Column ' + (ci + 1), errs); }); return; }
      if (b.t === 'text' && !String(b.html || '').trim()) errs.push(w + ' is empty. Write something, or remove it with ✕.');
      if (b.t === 'image' && !b.src) errs.push(w + ': choose a photo, or remove the block with ✕.');
      if (b.t === 'image' && b.link && !LINK_RE.test(String(b.link).trim())) errs.push(w + ': the link must be a page like /donate or start with https://');
      if (b.t === 'button') {
        if (!String(b.text || '').trim()) errs.push(w + ': add the button text.');
        if (!LINK_RE.test(String(b.url || '').trim())) errs.push(w + ': the button link must be a page like /donate, start with https://, or be mailto:.');
      }
      if (b.t === 'map') ['lat', 'lng', 'zoom'].forEach(function (k) { if (b[k] !== undefined && b[k] !== '' && isNaN(+b[k])) errs.push(w + ': “' + k + '” must be a number.'); });
      if (b.t === 'form') (b.fields || []).forEach(function (q, qi) { if (!String(q.label || '').trim()) errs.push(w + ': question ' + (qi + 1) + ' needs a label.'); });
    });
  }
  function validatePage(d) {
    var errs = [];
    if (!String(d.title || '').trim()) errs.push('The page needs a title.');
    (d.posts || []).forEach(function (p, i) { if (!String(p.title || '').trim()) errs.push('Listed item ' + (i + 1) + ' needs a title.'); if (p.url && !LINK_RE.test(String(p.url).trim())) errs.push('Listed item ' + (i + 1) + ': the link isn’t valid.'); });
    (d.sections || []).forEach(function (sec, si) { walkBlocks(sec.items, 'Section ' + (si + 1), errs); });
    return errs;
  }
  function cleanPage(d) {
    (d.sections || []).forEach(function (sec) {
      if (sec.background && !String(sec.background.src || '').trim()) delete sec.background;
      (function walk(items) { (items || []).forEach(function (b) {
        if (b.t === 'row') return (b.cols || []).forEach(function (c) { walk(c.items); });
        if (b.t === 'image') { if (b.link === '') delete b.link; if (b.caption === '') delete b.caption; }
        if (typeof b.url === 'string') b.url = b.url.trim();
      }); })(sec.items);
    });
  }

  /* ------------------------------------------------------------------ validation + save */
  function validate(fields, obj, path, errs) {
    fields.forEach(function (f) {
      var v = obj[f.k];
      if (f.t === 'list') { (v || []).forEach(function (x, i) { validate(f.fields, x, path + ' › ' + (f.title ? f.title(x) : (x.label || x.title || (f.l + ' #' + (i + 1)))), errs); }); return; }
      if (f.req && (v == null || String(v).trim() === '')) errs.push(path + ': “' + f.l + '” is required.');
      if (f.t === 'link' && v && !LINK_RE.test(String(v).trim())) errs.push(path + ': “' + f.l + '” must be a page address like /peoples, or start with https://');
      if (f.t === 'email' && v && !/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(String(v).trim())) errs.push(path + ': “' + f.l + '” isn’t a valid email address.');
      if (f.t === 'emails' && v && String(v).split(/[\s,;]+/).filter(Boolean).some(function (e) { return !/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(e); })) errs.push(path + ': “' + f.l + '” must be email addresses separated by commas.');
      if (f.t === 'number' && v !== '' && v != null && (isNaN(+v) || +v < 0)) errs.push(path + ': “' + f.l + '” must be a number.');
    });
    return errs;
  }
  function usedPhotos(o, out) { if (Array.isArray(o)) o.forEach(function (x) { usedPhotos(x, out); }); else if (o && typeof o === 'object') Object.keys(o).forEach(function (k) { var v = o[k]; if (typeof v === 'string' && PENDING[v]) out[v] = 1; else usedPhotos(v, out); }); return out; }
  function save() {
    if (CUR === 'visual') return visualPublish();
    var s = secFor(CUR); if (!s || !s.file || !DATA) return;
    var data = JSON.parse(JSON.stringify(DATA));
    if (s.beforeSave) s.beforeSave(data);
    var errs = s.validate ? s.validate(data) : validate(s.fields, data, s.title, []);
    if (errs.length) { toast(errs[0], true); return; }
    var btn = shellEls.saveBtn, label = saveLabel(s); busy(btn, true, PRACTICE ? 'Practising…' : (label === 'Submit for approval' ? 'Submitting…' : 'Publishing…'));
    var photos = {}; Object.keys(usedPhotos(data, {})).forEach(function (p) { photos[p] = PENDING[p]; });
    var summary = s.isPage ? 'Page: ' + (data.title || s.name) : (s.summary || s.title);
    store.save('content/' + s.file, JSON.stringify(data, null, 1) + '\n', summary, SHA, photos).then(function (r) {
      PENDING = {}; setDirty(false); busy(btn, false, label);
      if (s.isPage && PAGE_MAP[s.name]) PAGE_MAP[s.name].title = data.title;
      if (r.practice) { toast(r.published ? 'Practice: this would now be published.' : 'Practice: this would now be sent for approval.'); return; }
      if (!r.published) { toast('Sent for approval. ' + (r.reviewers ? 'We’ll email ' + r.reviewers + '.' : '')); refreshWaiting(); return; }
      toast('Published. It’ll be live in about 1–2 minutes.');
      return store.read('content/' + s.file).then(function (f) { SHA = f.sha; watchBuild(r.commit); });
    }).catch(function (e) {
      busy(btn, false, label);
      if (!SERVICE && e.status === 401) { logout('The GitHub key was rejected. It may have expired. Log in again, or ask whoever set up the admin to replace the key.'); return; }
      if (e.status === 401) return;
      toast(e.conflict || e.status === 409 ? e.message : 'Couldn’t save: ' + e.message, true);
    });
  }
  function watchBuild(sha) {
    var box = document.getElementById('pubstatus'); if (!box) return;
    var st = h('div', { class: 'status', role: 'status' }, h('span', { class: 'sp' }), h('span', { text: 'Publishing your change… This usually takes 1–2 minutes. You can keep working or leave this page.' }));
    box.textContent = ''; box.appendChild(st);
    var tries = 0, t0 = Date.now();
    function done(ok, msg) { st.className = 'status ' + (ok ? 'done' : 'fail'); st.lastChild.textContent = msg; }
    function poll() {
      var req = SERVICE ? api('GET', '/build?since=' + encodeURIComponent(new Date(t0 - 15000).toISOString())).then(function (r) { var b = r.build; return b && b.unavailable ? 'skip' : (b || null); })
        : (!CAN_ACTIONS || !sha ? Promise.resolve('skip') : gh('GET', '/repos/' + REPO + '/actions/runs?head_sha=' + sha + '&per_page=1').then(function (r) { var run = r.workflow_runs && r.workflow_runs[0]; return run ? { status: run.status, conclusion: run.conclusion } : null; }));
      req.then(function (run) {
        if (run === 'skip') { setTimeout(function () { done(true, 'Saved. Your change should be live now. If you don’t see it, refresh the page (Cmd+Shift+R on a Mac, Ctrl+Shift+R on Windows).'); }, 75000); return; }
        if (run && run.status === 'completed') {
          if (run.conclusion === 'success') setTimeout(function () { done(true, 'Live on the site. If you don’t see it yet, refresh the page (Cmd+Shift+R on a Mac, Ctrl+Shift+R on Windows); browsers can show the old version for a few minutes.'); }, 30000);
          else done(false, 'The site couldn’t rebuild with this change. Your edit is saved; let whoever looks after the site know.');
          return;
        }
        if (++tries < 40) setTimeout(poll, 6000); else done(true, 'Saved. It’s taking a while to publish; check the site in a few minutes.');
      }).catch(function (e) { if (!SERVICE && (e.status === 403 || e.status === 404)) { CAN_ACTIONS = false; poll(); } else if (++tries < 40) setTimeout(poll, 8000); });
    }
    setTimeout(poll, 8000);
  }

  /* ------------------------------------------------------------------ visual editor
     The page is shown in a same-origin frame (SITE + page address + ?edit=1). The site marks what can be changed:
       data-edit="pages/<name>.json|sections.0.items.3.html"   text (the path must lead to a string in that file)
       data-edit="settings.json|tagline"                       text shared by every page
       data-edit-img="pages/<name>.json|sections.0.items.2.src" a photo: on an <img>, or a background (any other element)
       data-edit-type="rich|inline|line" (optional)            how the text is edited; otherwise a path ending in .html is
                                                               rich text, .caption is one line with bold/italic/links, and
                                                               anything else is plain text.
     Changes are kept as a draft in this browser until Publish, which writes each JSON file through store.save. */
  var VE = null;
  function veDraftKey(name) { return 'vdraft.' + norm(ME) + '.' + (name || 'home'); }
  function veClean(s) { return String(s == null ? '' : s).replace(/ /g, ' ').replace(/\s+/g, ' ').trim(); }
  function veSplit(k) { var i = String(k).indexOf('|'); return i < 0 ? null : { file: k.slice(0, i), path: k.slice(i + 1) }; }
  function getPath(obj, path) { return String(path).split('.').reduce(function (o, p) { return o == null ? o : o[p]; }, obj); }
  function setPath(obj, path, value) {
    var parts = String(path).split('.'), o = obj;
    for (var i = 0; i < parts.length - 1; i++) { if (o == null || typeof o !== 'object') return false; o = o[parts[i]]; }
    var last = parts[parts.length - 1];
    if (o == null || typeof o[last] !== 'string') return false;
    o[last] = value; return true;
  }
  function veParent(obj, path) { var p = String(path).split('.'); p.pop(); return p.length ? getPath(obj, p.join('.')) : obj; }
  function veNorm(kind, v) { return kind === 'rich' ? richNorm(v, false) : kind === 'inline' ? richNorm(v, true) : kind === 'img' ? String(v || '') : veClean(v); }
  function veLoadDraft(name) { try { return JSON.parse(LS.get(veDraftKey(name)) || 'null'); } catch (e) { return null; } }
  function veSaveDraft() {
    if (!VE) return;
    var n = Object.keys(VE.changes).length;
    setDirty(n > 0);
    shellEls.saveSt.textContent = n ? (PRACTICE ? 'Practice: ' : '') + n + (n === 1 ? ' change' : ' changes') + ' on this page, kept as a draft in this browser. Not live until you publish.' : '';
    if (!n) { LS.set(veDraftKey(VE.name), null); return; }
    var photos = {}; Object.keys(VE.changes).forEach(function (k) { var v = VE.changes[k]; if (VE.photos[v]) photos[v] = VE.photos[v]; });
    var d = { at: Date.now(), changes: VE.changes, dims: VE.dims, photos: photos };
    try { localStorage.setItem('ywamsfba.' + veDraftKey(VE.name), JSON.stringify(d)); }
    catch (e) { d.photos = {}; LS.set(veDraftKey(VE.name), JSON.stringify(d)); }   // photos too big to keep: they'll need choosing again
  }

  function renderVisual() {
    var main = shellEls.main; main.textContent = '';
    main.appendChild(top('Visual editor', 'Click any outlined text or photo on the page to change it. Nothing goes live until you press Publish.', []));
    main.appendChild(howto('visual'));
    var pages = h('select', { 'aria-label': 'Page' });
    var wrap = h('div', { class: 've-wrap', 'data-dev': 'desktop' });
    var devs = h('div', { class: 've-devs', role: 'group', 'aria-label': 'Preview size' });
    [['desktop', 'Desktop'], ['tablet', 'Tablet'], ['phone', 'Phone']].forEach(function (d, i) {
      devs.appendChild(h('button', { type: 'button', class: 've-dev', 'aria-pressed': i === 0 ? 'true' : 'false', text: d[1], onclick: function (e) {
        [].forEach.call(devs.children, function (b) { b.setAttribute('aria-pressed', b === e.currentTarget ? 'true' : 'false'); });
        wrap.setAttribute('data-dev', d[0]);
      } }));
    });
    var count = h('span', { class: 've-count', role: 'status' });
    var allBtn = h('button', { class: 'btn ghost small', type: 'button', text: 'Edit everything on this page', onclick: function () { if (VE) go('page:' + VE.name); } });
    main.appendChild(h('div', { id: 'pubstatus' }));
    main.appendChild(h('div', { class: 've-bar' }, h('label', { class: 've-page' }, h('span', { text: 'Page' }), pages), devs, allBtn, count));
    var draftBox = h('div'); main.appendChild(draftBox);
    var frame = h('iframe', { class: 've-frame', title: 'Page preview: click outlined text or photos to edit' });
    wrap.appendChild(frame); main.appendChild(wrap);
    var file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/heic,image/heif', style: 'display:none' });
    main.appendChild(file);
    main.appendChild(h('p', { class: 'hint', text: 'The menu and footer are shared by every page, so a change there shows everywhere. To add, remove or move things, or change links, use “Edit everything on this page”.' }));

    var want = VE_NEXT || (VE && VE.name) || 'home'; VE_NEXT = null;
    loadPages().then(function (list) {
      if (CUR !== 'visual') return;
      list.forEach(function (p) { pages.appendChild(h('option', { value: p.name, text: pageLabel(p) })); });
      if (!PAGE_MAP[want]) want = list.length ? list[0].name : 'home';
      pages.value = want; open(want);
    }).catch(function (e) { count.textContent = 'Couldn’t load the list of pages: ' + e.message; });
    pages.addEventListener('change', function () {
      if (VE && Object.keys(VE.changes).length && !PRACTICE && !confirm('Your changes on this page are kept as a draft. Switch page? (Come back to this page to publish them.)')) { pages.value = VE.name; return; }
      open(pages.value);
    });
    shellEls.saveBtn.textContent = saveLabel({ file: 'pages/' + want + '.json' });

    function open(name) {
      VE = { name: name, frame: frame, changes: {}, jsonOrig: {}, domOrig: {}, kinds: {}, files: {}, photos: {}, dims: {}, ext: {} };
      PENDING = {}; setDirty(false); count.textContent = 'Loading the page…'; draftBox.textContent = '';
      shellEls.saveBtn.textContent = saveLabel({ file: 'pages/' + name + '.json' });
      var p = PAGE_MAP[name] || {};
      frame.src = SITE + String(p.path || pathFromName(name)).replace(/^\//, '') + '?edit=1&t=' + Date.now();
    }
    function sameKey(doc, k, img) { var a = img ? 'data-edit-img' : 'data-edit'; return [].filter.call(doc.querySelectorAll('[' + a + ']'), function (x) { return x.getAttribute(a) === k; }); }
    function imp(el, prop, val) { el.style.setProperty(prop, val, 'important'); }
    function decorate(el, changed) {
      imp(el, 'outline', el.tagName === 'IMG' ? '2px dashed rgba(19,21,22,.6)' : '1px dashed rgba(19,21,22,.6)');
      imp(el, 'outline-offset', el.tagName === 'IMG' ? '-2px' : '2px');
      imp(el, 'cursor', el.hasAttribute('data-edit') ? 'text' : 'pointer');
      if (changed) imp(el, 'box-shadow', '0 0 0 3px #C9A227'); else el.style.removeProperty('box-shadow');
    }
    function showValue(doc, k, v) {
      var kind = VE.kinds[k];
      if (kind === 'img') { sameKey(doc, k, true).forEach(function (x) { setPhoto(x, VE.photoUrl[v] || v); decorate(x, v !== VE.jsonOrig[k]); }); return; }
      sameKey(doc, k).forEach(function (x) {
        if (kind === 'line') x.textContent = v; else x.innerHTML = richNorm(v, kind === 'inline');   // allow-listed HTML only
        decorate(x, veNorm(kind, v) !== veNorm(kind, VE.jsonOrig[k]));
      });
    }
    function setPhoto(el, src) {
      if (el.tagName === 'IMG') {
        el.removeAttribute('srcset'); el.removeAttribute('sizes');
        if (el.parentNode && el.parentNode.tagName === 'PICTURE') [].slice.call(el.parentNode.querySelectorAll('source')).forEach(function (s) { s.remove(); });
        el.src = src;
      } else el.style.setProperty('background-image', 'url("' + String(src).replace(/["\\\n]/g, '') + '")', 'important');
    }
    function uiButton(doc, label, title, fn) {
      var b = doc.createElement('button'); b.type = 'button'; b.textContent = label; b.title = title; b.setAttribute('data-ve-ui', '');
      b.style.cssText = 'border:0;border-radius:4px;background:transparent;color:#fff;padding:6px 10px;font:600 13px system-ui,sans-serif;cursor:pointer';
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
      b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); fn(b); });
      return b;
    }
    function floatBar(doc, el, buttons) {
      [].forEach.call(doc.querySelectorAll('[data-ve-float]'), function (x) { x.remove(); });
      var bar = doc.createElement('div'); bar.setAttribute('data-ve-float', ''); bar.setAttribute('data-ve-ui', '');
      bar.style.cssText = 'position:fixed;z-index:2147483647;display:flex;gap:2px;padding:4px;background:#131516;border-radius:6px;box-shadow:0 6px 20px rgba(0,0,0,.3)';
      buttons.filter(Boolean).forEach(function (b) { bar.appendChild(uiButton(doc, b[0], b[1], b[2])); });
      doc.body.appendChild(bar);
      var r = el.getBoundingClientRect(), vh = doc.defaultView.innerHeight, vw = doc.defaultView.innerWidth;
      var t = r.top - bar.offsetHeight - 8; if (t < 8) t = Math.min(vh - bar.offsetHeight - 8, r.bottom + 8);
      bar.style.top = t + 'px'; bar.style.left = Math.max(8, Math.min(r.left, vw - bar.offsetWidth - 8)) + 'px';
      return bar;
    }

    frame.addEventListener('load', function () {
      if (!VE || VE.frame !== frame) return;
      var doc; try { doc = frame.contentDocument; } catch (e) { doc = null; }
      if (!doc || !doc.body) { count.textContent = 'This page can’t be edited here (it must be on the same website as the admin).'; return; }
      var name = VE.name, ve = VE;
      ve.photoUrl = {};
      var els = [].slice.call(doc.querySelectorAll('[data-edit]')), imgs = [].slice.call(doc.querySelectorAll('[data-edit-img]'));
      var files = {};
      els.concat(imgs).forEach(function (el) { var s = veSplit(el.getAttribute('data-edit') || el.getAttribute('data-edit-img')); if (s && EDIT_FILE.test(s.file)) files[s.file] = 1; });
      var ef = (doc.querySelector('meta[name="edit-file"]') || {}).content || '';
      allBtn.hidden = !/^pages\/[a-z0-9][a-z0-9-]{0,120}\.json$/.test(ef) && !files['pages/' + name + '.json'];
      Promise.all(Object.keys(files).map(function (f) {
        return store.read('content/' + f).then(function (r) {
          var text = (r.pending && r.pending.content) || r.text;
          ve.files[f] = JSON.parse(text || '{}');
        }).catch(function () { ve.files[f] = null; });
      })).then(function () {
        if (VE !== ve) return;
        var n = 0;
        function take(el, attr) {
          var k = el.getAttribute(attr), s = veSplit(k);
          if (!s || !EDIT_FILE.test(s.file) || !ve.files[s.file]) return false;
          var v = getPath(ve.files[s.file], s.path);
          if (typeof v !== 'string') return false;
          if (attr === 'data-edit-img') ve.kinds[k] = 'img';
          else {
            var t = el.getAttribute('data-edit-type');
            ve.kinds[k] = /^(rich|inline|line)$/.test(t || '') ? t : /\.html$/.test(s.path) ? 'rich' : /\.caption$/.test(s.path) ? 'inline' : 'line';
          }
          if (!(k in ve.jsonOrig)) { ve.jsonOrig[k] = v; ve.domOrig[k] = ve.kinds[k] === 'img' ? '' : ve.kinds[k] === 'line' ? el.textContent : el.innerHTML; n++; }
          el.setAttribute('data-ve-ok', '');
          decorate(el, false);
          return true;
        }
        els.forEach(function (el) { take(el, 'data-edit'); });
        imgs.forEach(function (el) {
          if (!take(el, 'data-edit-img') || el.tagName === 'IMG') return;
          if (doc.defaultView.getComputedStyle(el).position === 'static') el.style.position = 'relative';
          var ov = doc.createElement('div'); ov.setAttribute('data-ve-ui', '');
          ov.style.cssText = 'position:absolute;top:10px;right:10px;z-index:2147483646;background:#131516;border-radius:6px;padding:3px';
          ov.appendChild(uiButton(doc, 'Change photo', 'Replace this background photo', function () { pickPhoto(el); }));
          el.appendChild(ov);
        });
        count.textContent = n ? n + ' things you can change on this page' : 'Nothing on this page can be edited here. Use “Edit everything on this page”.';
        var dr = veLoadDraft(name);
        if (dr && dr.changes && Object.keys(dr.changes).length) {
          draftBox.appendChild(h('div', { class: 'notice warn' }, h('b', { text: 'Unpublished draft. ' }), 'You have ' + Object.keys(dr.changes).length + ' change(s) on this page from ' + ago(dr.at) + ' that were never published. ',
            h('button', { class: 'btn small', type: 'button', text: 'Restore them', onclick: function () { applyDraft(dr); draftBox.textContent = ''; } }), ' ',
            h('button', { class: 'btn ghost small', type: 'button', text: 'Throw them away', onclick: function () { LS.set(veDraftKey(name), null); draftBox.textContent = ''; } })));
        }
      });
      // links, forms and page scripts' clicks don't run while editing
      doc.addEventListener('click', function (e) {
        var t = e.target;
        if (t.closest && t.closest('[data-ve-ui]')) return;
        var ed = t.closest && t.closest('[data-edit][data-ve-ok]'), im = t.closest && t.closest('img[data-edit-img][data-ve-ok]');
        if (!ed && !im && doc.elementsFromPoint) {   // photos under a shading layer or a link: look beneath the click
          var under = doc.elementsFromPoint(e.clientX, e.clientY);
          for (var u = 0; u < under.length; u++) { if (under[u].matches('img[data-edit-img][data-ve-ok]')) { im = under[u]; break; } if (under[u].tagName === 'IMG') break; }
        }
        var a = t.closest && t.closest('a[href],button,[type=submit]');
        if (a || ed || im) { e.preventDefault(); e.stopPropagation(); }
        if (ed) return startEdit(ed);
        if (im) return pickPhoto(im);
      }, true);
      doc.addEventListener('submit', function (e) { e.preventDefault(); }, true);
    });

    function mark(k, v) {
      if (veNorm(VE.kinds[k], v) === veNorm(VE.kinds[k], VE.jsonOrig[k])) delete VE.changes[k]; else VE.changes[k] = v;
      veSaveDraft();
    }
    function startEdit(el) {
      if (el.isContentEditable) return;
      var doc = frame.contentDocument, k = el.getAttribute('data-edit'), kind = VE.kinds[k];
      if (!kind) return;
      var before = kind === 'line' ? el.textContent : el.innerHTML;
      if (kind === 'line') { try { el.contentEditable = 'plaintext-only'; } catch (e) {} if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true'; }
      else el.contentEditable = 'true';
      el.spellcheck = true; el.focus();
      try { doc.execCommand('defaultParagraphSeparator', false, 'p'); } catch (e) {}
      var r = doc.createRange(); r.selectNodeContents(el); var sel = doc.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      var bar = kind === 'line' ? null : floatBar(doc, el, [
        ['B', 'Bold', function () { doc.execCommand('bold'); }],
        ['I', 'Italic', function () { doc.execCommand('italic'); }],
        ['Link', 'Add a link to the selected words', function () {
          var keep = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
          var u = prompt('Link address: a page on this site like /donate, or a full link starting with https:// (or mailto:)', '/'); if (!u) return;
          u = u.trim(); if (!LINK_RE.test(u)) { toast('Links must be a page address like /donate, or start with https://, mailto: or tel:.', true); return; }
          el.focus(); if (keep) { sel.removeAllRanges(); sel.addRange(keep); }
          if (!sel.isCollapsed) doc.execCommand('createLink', false, u);
        }],
        ['Unlink', 'Remove the link', function () { doc.execCommand('unlink'); }],
        ['Done', 'Finish editing', function () { el.blur(); }]]);
      function key(e) {
        if (e.key === 'Enter' && (kind === 'line' || (kind === 'inline' && !e.shiftKey))) { e.preventDefault(); if (kind === 'inline') doc.execCommand('insertLineBreak'); else el.blur(); return; }
        if (e.key === 'Enter' && e.shiftKey && kind === 'rich') { e.preventDefault(); doc.execCommand('insertLineBreak'); return; }
        if (e.key === 'Escape') { if (kind === 'line') el.textContent = before; else el.innerHTML = before; el.blur(); }
      }
      function paste(e) {
        var txt = (e.clipboardData || {}).getData ? e.clipboardData.getData('text/plain') : null; if (txt == null || kind === 'line') return;
        e.preventDefault();
        doc.execCommand('insertHTML', false, kind === 'inline' ? escHtml(txt).replace(/\r?\n/g, '<br>') : txt.replace(/\r/g, '').split(/\n{2,}/).map(function (p) { return '<p>' + escHtml(p).replace(/\n/g, '<br>') + '</p>'; }).join(''));
      }
      function input() { var v = kind === 'line' ? el.textContent : el.innerHTML; sameKey(doc, k).forEach(function (x) { if (x !== el) { if (kind === 'line') x.textContent = v; else x.innerHTML = richNorm(v, kind === 'inline'); } }); }
      function done(e) {
        if (bar && e && e.relatedTarget && bar.contains(e.relatedTarget)) return;
        el.removeEventListener('keydown', key); el.removeEventListener('input', input); el.removeEventListener('blur', done); el.removeEventListener('paste', paste);
        el.contentEditable = 'false'; el.removeAttribute('contenteditable');
        if (bar && bar.parentNode) bar.remove();
        var v = kind === 'line' ? veClean(el.textContent) : richSerialize(el, kind === 'inline');
        if (!plainText(v)) {
          toast('That can’t be empty. To remove something, use “Edit everything on this page”.', true);
          v = VE.changes[k] != null ? VE.changes[k] : VE.jsonOrig[k];
          sameKey(doc, k).forEach(function (x) { if (VE.changes[k] == null) { if (kind === 'line') x.textContent = VE.domOrig[k]; else x.innerHTML = richNorm(VE.domOrig[k], kind === 'inline'); } });
          if (VE.changes[k] != null) showValue(doc, k, v);
          return;
        }
        showValue(doc, k, v);
        mark(k, v);
      }
      el.addEventListener('keydown', key); el.addEventListener('input', input); el.addEventListener('blur', done); el.addEventListener('paste', paste);
    }
    var photoTarget = null;
    function pickPhoto(el) { photoTarget = el; file.click(); }
    file.addEventListener('change', function () {
      var fl = file.files && file.files[0]; file.value = ''; if (!fl || !photoTarget || !VE) return;
      var el = photoTarget, k = el.getAttribute('data-edit-img'), ve = VE;
      toast('Preparing photo…');
      resizeImage(fl, 2000).then(function (r) {
        if (VE !== ve) return;
        var path = 'uploads/' + photoName(el.getAttribute('alt') || ve.name) + '-' + todaySF().replace(/-/g, '') + '-' + Math.random().toString(36).slice(2, 6) + '.' + r.ext;
        ve.photos[path] = r.base64; ve.photoUrl[path] = r.dataUrl; ve.dims[k] = { w: r.w, h: r.h }; PENDING[path] = r.base64; PREVIEW[path] = r.dataUrl;
        showValue(frame.contentDocument, k, path); mark(k, path);
        toast('New photo in place. It goes live when you publish.');
      }).catch(function (e) { toast(e.message, true); });
    });
    function applyDraft(dr) {
      var doc = frame.contentDocument;
      Object.keys(dr.changes).forEach(function (k) {
        if (!VE.kinds[k]) return;   // no longer on this page
        var v = dr.changes[k];
        if (VE.kinds[k] === 'img') {
          var b = dr.photos && dr.photos[v]; if (!b) return;   // photo too big to keep in the draft: choose it again
          VE.photos[v] = b; PENDING[v] = b; VE.photoUrl[v] = 'data:image/' + (/\.png$/.test(v) ? 'png' : 'jpeg') + ';base64,' + b;
          if (dr.dims && dr.dims[k]) VE.dims[k] = dr.dims[k];
        }
        VE.changes[k] = v; showValue(doc, k, v);
      });
      veSaveDraft();
    }
  }
  function visualPublish() {
    if (!VE) return;
    var ve = VE, keys = Object.keys(ve.changes); if (!keys.length) return;
    var byFile = {};
    keys.forEach(function (k) { var s = veSplit(k); if (s && EDIT_FILE.test(s.file)) (byFile[s.file] = byFile[s.file] || []).push([k, s.path]); });
    var btn = shellEls.saveBtn, label = btn.textContent; busy(btn, true, PRACTICE ? 'Practising…' : 'Publishing…');
    var chain = Promise.resolve(), lastCommit = null, sent = false, skipped = [], done = [];
    Object.keys(byFile).sort().forEach(function (f) {
      chain = chain.then(function () {
        return store.read('content/' + f).then(function (r) {
          var obj = JSON.parse((r.pending && r.pending.content) || r.text || '{}'), photos = {}, n = 0;
          byFile[f].forEach(function (kp) {
            var k = kp[0], kind = ve.kinds[k], cur = getPath(obj, kp[1]);
            if (typeof cur !== 'string' || veNorm(kind, cur) !== veNorm(kind, ve.jsonOrig[k])) { skipped.push(k); return; }   // changed by someone else meanwhile
            var v = ve.changes[k];
            if (!setPath(obj, kp[1], v)) { skipped.push(k); return; }
            n++; done.push(k);
            if (kind === 'img') {
              if (ve.photos[v]) photos[v] = ve.photos[v];
              var par = veParent(obj, kp[1]);
              if (/\.src$/.test(kp[1]) && par && typeof par === 'object' && ('w' in par || 'h' in par) && ve.dims[k]) { par.w = ve.dims[k].w; par.h = ve.dims[k].h; }
            }
          });
          if (!n) return;
          var what = f === 'settings.json' ? 'Menu & footer' : 'Page: ' + (obj.title || f.replace(/^pages\/|\.json$/g, ''));
          return store.save('content/' + f, JSON.stringify(obj, null, 1) + '\n', 'Visual editor: ' + what, r.sha, photos).then(function (res) {
            if (res.commit) lastCommit = res.commit; if (!res.published) sent = true;
          });
        });
      });
    });
    chain.then(function () {
      busy(btn, false, label);
      done.forEach(function (k) { ve.jsonOrig[k] = ve.changes[k]; delete ve.changes[k]; });
      skipped.forEach(function (k) { delete ve.changes[k]; });
      PENDING = {}; veSaveDraft();
      try { var doc = ve.frame.contentDocument; Object.keys(ve.kinds).forEach(function (k) { (ve.kinds[k] === 'img' ? [].filter.call(doc.querySelectorAll('[data-edit-img]'), function (x) { return x.getAttribute('data-edit-img') === k; }) : [].filter.call(doc.querySelectorAll('[data-edit]'), function (x) { return x.getAttribute('data-edit') === k; })).forEach(function (x) { x.style.removeProperty('box-shadow'); }); }); } catch (e) {}
      if (skipped.length) toast(skipped.length + ' item(s) were changed by someone else while you were editing, so they were left as they are. Reload the page and check them.', true);
      else if (PRACTICE) toast('Practice: these changes would now be ' + (sent ? 'sent for approval.' : 'published.'));
      else toast(sent ? 'Sent for approval.' : 'Published. It’ll be live in about 1–2 minutes.');
      if (sent && !PRACTICE) refreshWaiting();
      if (lastCommit && !PRACTICE) watchBuild(lastCommit);
    }).catch(function (e) {
      busy(btn, false, label);
      if (!SERVICE && e.status === 401) { logout('The GitHub key was rejected. It may have expired. Log in again, or ask whoever set up the admin to replace the key.'); return; }
      toast(e.conflict || e.status === 409 ? e.message : 'Couldn’t publish: ' + e.message + ' Your changes are still kept as a draft.', true);
    });
  }

  /* ------------------------------------------------------------------ history and undo */
  function flatten(o, pre, out, parentKey) {
    out = out || {};
    if (Array.isArray(o)) o.forEach(function (x, i) {
      var lab = parentKey === 'sections' ? 'Section ' + (i + 1) : parentKey === 'cols' ? 'Column ' + (i + 1)
        : x && x.t ? (BLOCK_LABEL[x.t] || x.t) + ' ' + (i + 1) : (x && (x.label || x.title || x.name)) || '#' + (i + 1);
      flatten(x, pre ? pre + ' › ' + lab : lab, out);
    });
    else if (o && typeof o === 'object') Object.keys(o).forEach(function (k) {
      var skip = k === 'items' || k === 'cols' || k === 'sections';
      flatten(o[k], skip ? pre : (pre ? pre + ' › ' + k : k), out, k);
    });
    else out[pre] = o == null ? '' : (/(^|› )(html|caption)$/.test(pre) ? plainText(o) || String(o) : String(o));
    return out;
  }
  function diffView(oldText, newText) {
    var a = {}, b = {}; try { a = flatten(JSON.parse(oldText || '{}'), ''); } catch (e) {} try { b = flatten(JSON.parse(newText || '{}'), ''); } catch (e) {}
    var keys = Object.keys(Object.assign({}, a, b)).filter(function (k) { return a[k] !== b[k]; });
    if (!keys.length) return h('p', { class: 'empty', text: 'No differences.' });
    var tb = h('tbody'), t = h('table', { class: 'diff' }, h('thead', null, h('tr', null, h('th', { text: 'Where' }), h('th', { text: 'Before' }), h('th', { text: 'After' }))), tb);
    keys.slice(0, 60).forEach(function (k) { tb.appendChild(h('tr', null, h('td', { class: 'k', text: k }), h('td', { class: 'old', text: a[k] == null ? '—' : a[k] }), h('td', { class: 'new', text: b[k] == null ? '(removed)' : b[k] }))); });
    if (keys.length > 60) tb.appendChild(h('tr', null, h('td', { colspan: '3', class: 'empty', text: '…and ' + (keys.length - 60) + ' more differences.' })));
    return h('div', { class: 'diffwrap' }, t);
  }
  function showHistory(s) {
    if (DIRTY && !PRACTICE && !confirm('You have unsaved changes. Leave them to see the history?')) return;
    setDirty(false);
    var main = shellEls.main; main.textContent = '';
    main.appendChild(top('History: ' + s.title, 'Every published version is kept. See what changed, and put an earlier version back if something went wrong.', [h('button', { class: 'btn ghost', type: 'button', text: '← Back to editing', onclick: function () { go(s.id, true); } })]));
    var list = h('div', { class: 'list' }); main.appendChild(h('div', { class: 'panel' }, list));
    list.appendChild(h('p', { class: 'loading', text: 'Loading…' }));
    var path = 'content/' + s.file, canRestore = !SERVICE || ROLE() === 'admin';
    Promise.all([store.history(path), store.read(path)]).then(function (res) {
      var versions = res[0] || [], live = res[1].text; list.textContent = '';
      if (!versions.length) list.appendChild(h('p', { class: 'empty', text: 'No history yet.' }));
      showSome(list, versions, function (v, i) {
        var box = h('div', { class: 'body' }), item = h('div', { class: 'item closed' });
        var header = h('header', { role: 'button', tabindex: '0', onclick: function () {
          var closed = item.classList.toggle('closed'); if (closed || box.childNodes.length) return;
          box.appendChild(h('p', { class: 'loading', text: 'Loading…' }));
          store.version(path, v.sha).then(function (text) {
            box.textContent = '';
            box.appendChild(h('p', { class: 'hint', text: i === 0 ? 'This is the version on the website now.' : 'Differences between this version (Before) and the one on the website now (After):' }));
            if (i) box.appendChild(diffView(text, live));
            if (i && canRestore) box.appendChild(h('button', { class: 'btn slate small', type: 'button', text: 'Put this version back', onclick: function (e) {
              if (!confirm('Put back the version from ' + ago(v.date) + '? The current version stays in the history, so you can undo this too.')) return;
              busy(e.target, true, 'Restoring…');
              store.restore(path, v.sha, s.title).then(function () { toast(PRACTICE ? 'Practice: this version would now be restored.' : 'Restored. It’ll be live in about 1–2 minutes.'); go(s.id, true); }).catch(function (er) { busy(e.target, false, 'Put this version back'); toast(er.message, true); });
            } }));
            if (i && !canRestore) box.appendChild(h('p', { class: 'hint', text: 'Only administrators can put an old version back.' }));
          }).catch(function (e) { box.textContent = ''; box.appendChild(h('p', { class: 'err', text: e.message })); });
        }, onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); header.click(); } } },
          h('span', { class: 'chev', 'aria-hidden': 'true', text: '›' }), h('span', { class: 'ttl' }, String(v.message || '').replace(/ \(site admin\)$/, ''), h('small', { text: (v.who ? v.who + ' · ' : '') + ago(v.date) })), i === 0 ? h('span', { class: 'chip approved', text: 'Live now' }) : null);
        item.appendChild(header); item.appendChild(box); return item;
      }, 8, 15);
    }).catch(function (e) { list.textContent = ''; list.appendChild(h('p', { class: 'err', text: 'Couldn’t load the history: ' + e.message })); });
  }

  /* ------------------------------------------------------------------ approvals (service mode) */
  function sectionFor(path) {
    var f = String(path || '').replace(/^content\//, ''), m = /^pages\/([a-z0-9][a-z0-9-]{0,120})\.json$/.exec(f);
    if (m) return pageSec(m[1]);
    return f === 'settings.json' ? secFor('menu') : null;
  }
  function renderApprovals() {
    var main = shellEls.main; main.textContent = '';
    main.appendChild(top('Waiting for approval', ROLE() === 'admin' ? 'Changes from contributors, and editors’ changes to the menu, footer, settings, new pages and embedded code. Approve to publish, or send back with a note.' : 'Contributors’ changes to pages. Approve to publish, or send back with a note.'));
    main.appendChild(howto('approvals'));
    var wrap = h('div'); main.appendChild(wrap); wrap.appendChild(h('p', { class: 'loading', text: 'Loading…' }));
    api('GET', '/changes').then(function (r) {
      wrap.textContent = '';
      var pending = r.changes.filter(function (c) { return c.status === 'pending'; }), done = r.changes.filter(function (c) { return c.status !== 'pending'; });
      if (!pending.length) wrap.appendChild(h('div', { class: 'panel' }, h('p', { class: 'empty', text: 'Nothing is waiting.' })));
      pending.forEach(function (c) { wrap.appendChild(changeCard(c, true)); });
      if (done.length) { wrap.appendChild(h('h2', { class: 'subhead', text: 'Decided in the last two weeks' })); done.forEach(function (c) { wrap.appendChild(changeCard(c, false)); }); }
    }).catch(function (e) { wrap.textContent = ''; wrap.appendChild(h('p', { class: 'err', text: e.message })); });
  }
  function changeCard(c, actions) {
    var s = sectionFor(c.path), name = c.summary || (s && s.title) || c.path;
    var diffBox = h('div'), note = h('textarea', { placeholder: 'A short note for ' + c.who + ' (required to send back, optional to approve)', 'aria-label': 'Note' });
    var card = h('div', { class: 'panel change' },
      h('div', { class: 'chead' }, h('div', null, h('h3', { text: name }), h('p', { class: 'hint', text: 'From ' + c.who + ' · ' + ago(c.created) + (c.reviewer ? ' · ' + (c.status === 'approved' ? 'approved' : 'reviewed') + ' by ' + c.reviewer : '') })), chip(c.status)),
      c.note && !actions ? h('p', { class: 'cnote', text: '“' + c.note + '”' }) : null,
      h('button', { class: 'link', type: 'button', text: 'See what changed', onclick: function (e) {
        if (diffBox.childNodes.length) { diffBox.textContent = ''; e.target.textContent = 'See what changed'; return; }
        e.target.textContent = 'Hide changes'; diffBox.appendChild(h('p', { class: 'loading', text: 'Loading…' }));
        store.read(c.path).then(function (f) { diffBox.textContent = ''; diffBox.appendChild(f.text == null ? h('p', { class: 'hint', text: 'This is a new page.' }) : diffView(f.text, c.content)); }).catch(function (er) { diffBox.textContent = er.message; });
      } }), diffBox);
    if (actions) {
      var ap = h('button', { class: 'btn', type: 'button', text: 'Approve & publish' }), sb = h('button', { class: 'btn ghost', type: 'button', text: 'Send back' });
      ap.addEventListener('click', function () {
        if (PRACTICE) { toast('Practice: this would be approved and published.'); return; }
        busy(ap, true, 'Publishing…');
        var send = function (force) { return api('POST', '/changes/' + c.id + '/approve', { note: note.value, force: force }); };
        send(false).catch(function (e) {
          if (e.status === 409 && confirm('This has changed since ' + c.who + ' submitted it. Approving will replace those newer changes with this version. Approve anyway?')) return send(true);
          throw e;
        }).then(function (r) { if (r) { toast('Approved. It’ll be live in about 1–2 minutes.'); refreshWaiting(); renderApprovals(); } else busy(ap, false, 'Approve & publish'); })
          .catch(function (e) { busy(ap, false, 'Approve & publish'); toast(e.message, true); });
      });
      sb.addEventListener('click', function () {
        if (!note.value.trim()) { note.focus(); toast('Add a short note so ' + c.who + ' knows what to change.', true); return; }
        if (PRACTICE) { toast('Practice: this would be sent back with your note.'); return; }
        busy(sb, true, 'Sending…');
        api('POST', '/changes/' + c.id + '/send-back', { note: note.value }).then(function () { toast('Sent back. ' + c.who + ' will get your note by email.'); refreshWaiting(); renderApprovals(); }).catch(function (e) { busy(sb, false, 'Send back'); toast(e.message, true); });
      });
      card.appendChild(h('div', { class: 'fld' }, note));
      card.appendChild(h('div', { class: 'row' }, ap, sb));
    }
    return card;
  }
  function renderMine() {
    var main = shellEls.main; main.textContent = '';
    main.appendChild(top('My submitted changes', 'What you’ve sent for approval, and what happened to it.'));
    main.appendChild(howto('mine'));
    var wrap = h('div'); main.appendChild(wrap);
    api('GET', '/changes?mine=1').then(function (r) {
      if (!r.changes.length) { wrap.appendChild(h('div', { class: 'panel' }, h('p', { class: 'empty', text: 'You haven’t submitted anything yet.' }))); return; }
      r.changes.forEach(function (c) {
        var s = sectionFor(c.path), open = c.status === 'pending' || c.status === 'sent_back';
        wrap.appendChild(h('div', { class: 'panel change' }, h('div', { class: 'chead' }, h('div', null, h('h3', { text: c.summary || (s && s.title) || c.path }), h('p', { class: 'hint', text: 'Submitted ' + ago(c.created) + (c.reviewer ? ' · ' + c.reviewer : '') })), chip(c.status)),
          c.note ? h('p', { class: 'cnote', text: '“' + c.note + '”' }) : null,
          h('div', { class: 'row' }, s && open ? h('button', { class: 'btn slate small', type: 'button', text: c.status === 'sent_back' ? 'Fix and resubmit' : 'Open it', onclick: function () { go(s.id); } }) : null,
            open ? h('button', { class: 'link', type: 'button', text: 'Withdraw', onclick: function () { if (!confirm('Withdraw this change? It won’t be published.')) return; api('POST', '/changes/' + c.id + '/withdraw').then(function () { toast('Withdrawn.'); refreshWaiting(); renderMine(); }).catch(function (e) { toast(e.message, true); }); } }) : null)));
      });
    }).catch(function (e) { wrap.appendChild(h('p', { class: 'err', text: e.message })); });
  }

  /* ------------------------------------------------------------------ people + account (service mode) */
  var LEVELS = [['admin', 'Administrator'], ['editor', 'Editor'], ['contributor', 'Contributor']];
  // Before email is set up, the service returns the invitation link for the administrator to pass on.
  function showInviteLink(name, link) {
    var box = h('input', { readonly: true, value: link, style: 'width:100%;font-size:13px', onfocus: function () { this.select(); } });
    var copy = h('button', { class: 'btn small', type: 'button', text: 'Copy link', onclick: function () { box.select(); try { navigator.clipboard.writeText(link).then(function () { copy.textContent = 'Copied'; }); } catch (e) { document.execCommand('copy'); copy.textContent = 'Copied'; } } });
    var panel = h('div', { class: 'notice warn', role: 'alert' }, h('b', { text: 'Email isn’t set up yet. ' }), 'Send this link to ' + name + ' yourself (by text or email). It works for 7 days and only once:', h('div', { style: 'display:flex;gap:8px;margin-top:8px' }, box, copy));
    var main = shellEls.main; main.insertBefore(panel, main.children[1] || null); panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function renderPeople() {
    var main = shellEls.main; main.textContent = '';
    main.appendChild(top('People', 'Everyone who can sign in to this admin, and what they can do.'));
    main.appendChild(howto('people'));
    var tb = h('tbody'), tbl = h('table', { class: 'users' }, h('thead', null, h('tr', null, h('th', { text: 'Name' }), h('th', { text: 'Level' }), h('th', { text: 'Status' }), h('th', { text: '' }))), tb);
    main.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Who has access' }), tbl));
    function draw() {
      api('GET', '/users').then(function (r) {
        tb.textContent = '';
        r.users.forEach(function (u) {
          var ed = ROLE() === 'editor', canManage = !ed || u.role === 'contributor';
          var me = u.id === USER.id, sel = h('select', { 'aria-label': 'Level for ' + u.name, disabled: me || ed || null });
          LEVELS.forEach(function (l) { sel.appendChild(h('option', { value: l[0], text: l[1] })); }); sel.value = u.role;
          sel.addEventListener('change', function () { api('PATCH', '/users/' + u.id, { role: sel.value }).then(function () { toast(u.name + ' is now ' + sel.options[sel.selectedIndex].text + '.'); u.role = sel.value; }).catch(function (e) { sel.value = u.role; toast(e.message, true); }); });
          var acts = h('td', { class: 'acts' });
          if (!u.active && !u.disabled && canManage) acts.appendChild(h('button', { class: 'link', type: 'button', text: 'Resend invite', onclick: function () { api('PATCH', '/users/' + u.id, { resend_invite: true }).then(function (r2) { if (r2 && r2.invite_link) showInviteLink(u.name, r2.invite_link); else toast('Invitation sent again to ' + u.email + '.'); }).catch(function (e) { toast(e.message, true); }); } }));
          if (canManage && !me) acts.appendChild(h('button', { class: 'link', type: 'button', text: u.disabled ? 'Turn on' : 'Turn off', onclick: function () { api('PATCH', '/users/' + u.id, { disabled: !u.disabled }).then(function () { toast(u.name + (u.disabled ? ' can sign in again.' : ' can no longer sign in.')); draw(); }).catch(function (e) { toast(e.message, true); }); } }));
          if (!me && !ed) acts.appendChild(h('button', { class: 'link danger', type: 'button', text: 'Remove', onclick: function () { if (!confirm('Remove ' + u.name + ' completely? (To keep their history but stop them signing in, use Turn off.)')) return; api('DELETE', '/users/' + u.id).then(function () { toast(u.name + ' was removed.'); draw(); }).catch(function (e) { toast(e.message, true); }); } }));
          tb.appendChild(h('tr', null, h('td', null, h('b', { text: u.name }), me ? h('small', { text: ' (you)' }) : null, h('br'), h('small', { class: 'muted', text: u.email })), h('td', null, sel), h('td', null, h('span', { class: 'chip ' + (u.disabled ? 'rejected' : u.active ? 'approved' : 'pending'), text: u.disabled ? 'Off' : u.active ? 'Active' : 'Invited' })), acts));
        });
      }).catch(function (e) { tb.appendChild(h('tr', null, h('td', { colspan: '4', class: 'err', text: e.message }))); });
    }
    draw();
    var nn = h('input', { autocomplete: 'off' }), ne = h('input', { type: 'email', autocomplete: 'off' }), nr = h('select');
    LEVELS.forEach(function (l) { if (ROLE() === 'admin' || l[0] === 'contributor') nr.appendChild(h('option', { value: l[0], text: l[1] })); }); nr.value = 'contributor';
    var err = h('p', { class: 'err', role: 'alert' }), btn = h('button', { class: 'btn', type: 'submit', text: 'Send invitation' });
    main.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Invite someone' }), h('p', { class: 'hint', text: 'They’ll get an email with a link to choose their own password. The link works for 7 days.' + (ROLE() === 'editor' ? ' Editors can invite contributors; ask an administrator to add an editor or administrator.' : '') }),
      h('form', { onsubmit: function (e) {
        e.preventDefault(); err.textContent = '';
        if (PRACTICE) { toast('Practice: an invitation would now be sent.'); return; }
        busy(btn, true, 'Sending…');
        api('POST', '/users', { name: nn.value, email: ne.value, role: nr.value }).then(function (r) { if (r && r.invite_link) showInviteLink(nn.value, r.invite_link); else toast('Invitation sent to ' + ne.value + '.'); nn.value = ne.value = ''; busy(btn, false, 'Send invitation'); draw(); })
          .catch(function (e2) { busy(btn, false, 'Send invitation'); err.textContent = e2.message; });
      } }, h('div', { class: 'grid' }, field('Name', nn), field('Email', ne), field('Level', nr)), err, btn),
      h('details', { class: 'levels' }, h('summary', { text: 'What can each level do?' }),
        h('ul', null, h('li', null, h('b', { text: 'Administrator: ' }), 'everything, including inviting people, the menu, footer and settings, new pages, embedded code, approving changes and putting old versions back.'),
          h('li', null, h('b', { text: 'Editor: ' }), 'publishes changes to pages straight away, approves contributors’ page changes and invites contributors. Changes to the menu, footer, settings and embedded code go to an administrator.'),
          h('li', null, h('b', { text: 'Contributor: ' }), 'can change anything, but nothing goes live until an editor or administrator approves it.')))));
  }
  function renderAccount() {
    var main = shellEls.main; main.textContent = '';
    main.appendChild(top('My account', USER.email + ' · ' + USER.roleName));
    main.appendChild(howto('account'));
    var cur = h('input', { type: 'password', autocomplete: 'current-password' }), pw = h('input', { type: 'password', autocomplete: 'new-password' }), pw2 = h('input', { type: 'password', autocomplete: 'new-password' });
    var err = h('p', { class: 'err', role: 'alert' }), btn = h('button', { class: 'btn slate', type: 'submit', text: 'Change my password' });
    main.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Change your password' }), h('form', { onsubmit: function (e) {
      e.preventDefault(); err.textContent = '';
      var bad = pwCheck(pw.value, ME, 10); if (bad) { err.textContent = bad; return; }
      if (pw.value !== pw2.value) { err.textContent = 'The two new passwords don’t match.'; return; }
      busy(btn, true);
      api('POST', '/me/password', { current: cur.value, password: pw.value }).then(function () { cur.value = pw.value = pw2.value = ''; busy(btn, false); toast('Password changed. You’ve been signed out on your other devices.'); }).catch(function (e2) { busy(btn, false); err.textContent = e2.message; });
    } }, h('div', { class: 'grid' }, field('Current password', cur), field('New password', pw, 'At least 10 characters.'), field('New password again', pw2)), err, btn)));
  }

  /* ------------------------------------------------------------------ editors & security (key mode) */
  function renderEditors() {
    var main = shellEls.main; main.textContent = '';
    main.appendChild(top('Editors & security', 'Everyone who can log in to this admin. Each person has their own password, and every change is saved with their name.'));
    var tb = h('tbody'), tbl = h('table', { class: 'users' }, h('thead', null, h('tr', null, h('th', { text: 'Name' }), h('th', { text: 'Added' }), h('th', { text: '' }))), tb);
    function draw() {
      tb.textContent = '';
      KEYS.users.forEach(function (u, i) {
        var me = norm(u.name) === norm(ME);
        tb.appendChild(h('tr', null, h('td', null, u.name, me ? h('small', { class: 'muted', text: ' (you)' }) : null), h('td', { text: u.added ? fmtDate(u.added) : '' }),
          h('td', { style: 'text-align:right' }, me ? null : h('button', { class: 'link', type: 'button', text: 'Remove', onclick: function () {
            if (!confirm('Remove ' + u.name + '? They won’t be able to log in any more.')) return;
            if (PRACTICE) { toast('Practice: ' + u.name + ' would now be removed.'); return; }
            var nk = JSON.parse(JSON.stringify(KEYS)); nk.users.splice(i, 1);
            saveKeys(nk, 'Admin: remove editor ' + u.name + ' (by ' + ME + ')').then(function () { toast(u.name + ' was removed.'); draw(); }).catch(function (e) { toast('Couldn’t remove: ' + e.message, true); });
          } }))));
      });
    }
    loadKeysFresh().then(draw);
    main.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Who can log in' }), h('p', { class: 'hint', text: 'Removing someone stops them logging in here. If they might have kept a copy of the site’s key, also replace the key below.' }), tbl));
    var nn = h('input', { autocomplete: 'off' }), np = h('input', { type: 'password', autocomplete: 'new-password' }), np2 = h('input', { type: 'password', autocomplete: 'new-password' }), ne = h('p', { class: 'err', role: 'alert' });
    var nb = h('button', { class: 'btn', type: 'submit', text: 'Add editor' });
    main.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Add an editor' }), h('p', { class: 'hint', text: 'Choose a starting password together, in person or by phone. Don’t send it by email or text.' }),
      h('form', { onsubmit: function (e) {
        e.preventDefault(); ne.textContent = '';
        var name = nn.value.trim(); if (!name) { ne.textContent = 'Add their name.'; return; }
        if (KEYS.users.some(function (u) { return norm(u.name) === norm(name); })) { ne.textContent = 'There’s already an editor with that name.'; return; }
        var bad = pwCheck(np.value, name); if (bad) { ne.textContent = bad; return; }
        if (np.value !== np2.value) { ne.textContent = 'The two passwords don’t match.'; return; }
        if (PRACTICE) { toast('Practice: ' + name + ' would now be added.'); return; }
        busy(nb, true, 'Encrypting…');
        sealToken(TOKEN, name, np.value).then(function (u) {
          return loadKeysFresh().then(function () { var nk = JSON.parse(JSON.stringify(KEYS)); nk.users.push(u); return saveKeys(nk, 'Admin: add editor ' + name + ' (by ' + ME + ')'); });
        }).then(function () { nn.value = np.value = np2.value = ''; busy(nb, false, 'Add editor'); toast(name + ' can now log in.'); draw(); })
          .catch(function (e2) { busy(nb, false, 'Add editor'); ne.textContent = 'Couldn’t add: ' + e2.message; });
      } }, h('div', { class: 'grid' }, field('Name', nn), field('Password', np, 'At least ' + MIN_PW + ' characters.'), field('Password again', np2)), ne, nb)));
    var cp = h('input', { type: 'password', autocomplete: 'new-password' }), cp2 = h('input', { type: 'password', autocomplete: 'new-password' }), ce = h('p', { class: 'err', role: 'alert' });
    var cb = h('button', { class: 'btn slate', type: 'submit', text: 'Change my password' });
    main.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Change your password' }),
      h('form', { onsubmit: function (e) {
        e.preventDefault(); ce.textContent = '';
        var bad = pwCheck(cp.value, ME); if (bad) { ce.textContent = bad; return; }
        if (cp.value !== cp2.value) { ce.textContent = 'The two passwords don’t match.'; return; }
        cb.disabled = true;
        sealToken(TOKEN, ME, cp.value).then(function (u) {
          return loadKeysFresh().then(function () { var nk = JSON.parse(JSON.stringify(KEYS)); var i = nk.users.findIndex(function (x) { return norm(x.name) === norm(ME); }); u.added = (nk.users[i] || {}).added || u.added; if (i >= 0) nk.users[i] = u; else nk.users.push(u); return saveKeys(nk, 'Admin: ' + ME + ' changed their password'); });
        }).then(function () { cp.value = cp2.value = ''; cb.disabled = false; toast('Password changed.'); }).catch(function (e2) { cb.disabled = false; ce.textContent = 'Couldn’t change it: ' + e2.message; });
      } }, h('div', { class: 'grid' }, field('New password', cp), field('New password again', cp2)), ce, cb)));
    var rk = h('input', { type: 'password', autocomplete: 'off', placeholder: 'github_pat_…' }), rp = h('input', { type: 'password', autocomplete: 'current-password' }), re = h('p', { class: 'err', role: 'alert' });
    var rb = h('button', { class: 'btn ghost', type: 'submit', text: 'Replace the key' });
    var expTxt = TOKEN_EXPIRES ? 'The current key expires on ' + new Date(TOKEN_EXPIRES.replace(' UTC', 'Z').replace(' ', 'T')).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) + '. ' : '';
    main.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Replace the GitHub key' }),
      h('p', { class: 'hint', text: expTxt + 'Do this before the key expires, or if someone who left might have a copy. Make the new key the same way as at setup, then delete the old one on GitHub. Because each editor’s copy is locked with their own password, everyone else will need to be added again afterwards.' }),
      h('form', { onsubmit: function (e) {
        e.preventDefault(); re.textContent = '';
        var t = rk.value.trim(); if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(t)) { re.textContent = 'That doesn’t look like a GitHub token.'; return; }
        var bad = pwCheck(rp.value, ME); if (bad) { re.textContent = bad; return; }
        if (!confirm('Replace the key? Everyone except you will need to be added again.')) return;
        rb.disabled = true; var old = TOKEN; TOKEN = t;
        gh('GET', '/repos/' + REPO + '/contents/content/settings.json?ref=' + BRANCH).then(function () { return sealToken(t, ME, rp.value); })
          .then(function (u) { return saveKeys({ version: 1, repo: REPO, users: [u] }, 'Admin: key replaced by ' + ME); })
          .then(function () { rk.value = rp.value = ''; rb.disabled = false; toast('Key replaced. Now delete the old key on GitHub, and add the other editors again.'); renderEditors(); })
          .catch(function (e2) { TOKEN = old; rb.disabled = false; re.textContent = 'That key didn’t work: ' + e2.message; });
      } }, h('div', { class: 'grid' }, field('New GitHub key', rk), field('Your password (new or current)', rp)), re, rb)));
  }

  /* ------------------------------------------------------------------ help: guide, practice mode, tour */
  function levelText() {
    if (!SERVICE) return 'Every editor can publish everything. Changes go live in about 1–2 minutes.';
    var r = ROLE();
    if (r === 'contributor') return 'Everything you change is sent to an editor or administrator to approve. You’ll get an email when it’s approved or sent back.';
    if (r === 'editor') return 'You publish changes to pages straight away, approve contributors’ page changes and invite contributors. Changes to the menu, footer, settings and embedded code go to an administrator to approve.';
    return 'You can do everything, including inviting people, approving changes and putting old versions back.';
  }
  function renderGuide() {
    var main = shellEls.main; main.textContent = '';
    main.appendChild(top('Help guide', 'Every “How this works” panel in one place. Print it or save it as a PDF to keep a copy.', [h('button', { class: 'btn ghost', type: 'button', text: 'Print', onclick: function () { window.print(); } }), h('button', { class: 'btn slate', type: 'button', text: 'Take the tour', onclick: function () { startTour(); } })]));
    main.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Your level: ' + ROLE_LABEL() }), h('p', { class: 'hint', text: levelText() }),
      h('ol', { class: 'basics' }, h('li', { text: 'Choose what to change in the menu (on a phone, tap ☰ Menu).' }), h('li', { text: 'Make your changes. Nothing is saved until you press the button at the bottom.' }), h('li', { text: SERVICE && ROLE() === 'contributor' ? 'Press “Submit for approval”.' : 'Press “Publish”. Watch the message at the top: it tells you when it’s live.' }), h('li', { text: 'Made a mistake? Press History to see or put back an earlier version.' }))));
    var titles = { overview: 'Getting started', pages: 'Pages', page: 'Editing a page', visual: 'Visual editor', menu: 'Menu & footer', settings: 'Settings', approvals: 'Approving changes', mine: 'Your submitted changes', people: 'People and levels', account: 'Your account' };
    ['overview', 'pages', 'page', 'visual', 'menu', 'settings'].concat(SERVICE ? ['approvals', 'mine', 'people', 'account'] : []).forEach(function (id) {
      if (!HOWTO[id]) return;
      main.appendChild(h('div', { class: 'panel guide-item' }, h('h2', { text: titles[id] }), h('ol', null, HOWTO[id].map(function (t) { return h('li', { text: t }); }))));
    });
  }
  function setPractice(on) {
    PRACTICE = on; DIRTY = false;
    showAppKeep(CUR || 'overview');
    toast(on ? 'Practice mode is on. Try anything: nothing will change on the website.' : 'Practice mode is off. Changes now go to the website.');
  }
  function openHelp(anchor) {
    var old = document.querySelector('.help-menu'); if (old) { old.remove(); return; }
    var m = h('div', { class: 'help-menu', role: 'menu' },
      h('button', { type: 'button', role: 'menuitem', text: 'Take the tour', onclick: function () { m.remove(); startTour(); } }),
      h('button', { type: 'button', role: 'menuitem', text: PRACTICE ? 'Leave practice mode' : 'Practice mode (nothing goes live)', onclick: function () { m.remove(); setPractice(!PRACTICE); } }),
      h('button', { type: 'button', role: 'menuitem', text: 'Help guide (printable)', onclick: function () { m.remove(); go('guide'); } }));
    anchor.parentNode.insertBefore(m, anchor);
    setTimeout(function () { document.addEventListener('click', function off(e) { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('click', off); } }); }, 0);
  }

  var TOUR = null;
  function tourSteps() {
    var r = ROLE(), contrib = SERVICE && r === 'contributor';
    return [
      { title: 'Welcome to the site admin', text: 'This is where you keep the YWAM SF Bay Area website up to date. This quick tour shows you around. It takes about a minute.' },
      { sel: '[data-tour="nav"]', title: 'The menu', text: 'Everything you can change is listed here: the website’s pages, the Visual editor, and the menu and footer shared by every page.', side: 'right', mobileMenu: true },
      { go: 'menu', sel: '[data-tour="howto"]', title: '“How this works”', text: 'Every screen starts with the exact steps for that task. Open it whenever you’re unsure.' },
      { sel: '[data-tour="form"]', title: 'Make your changes', text: 'Edit the text, links and photos here. Use the arrows to reorder things, ✕ to remove one, and “+ Add” to add a new one. Nothing changes on the website yet.' },
      { sel: '[data-tour="save"]', showBar: true, title: contrib ? 'Submit for approval' : 'Publish', text: contrib ? 'When you’re happy, press “Submit for approval”. An editor or administrator checks it, and you get an email when it’s approved or sent back with a note.' : (r === 'editor' ? 'When you’re happy, press the button at the bottom. Page changes are published straight away (live about 1–2 minutes later). The menu, footer and settings say “Submit for approval”: an administrator checks them first.' : 'When you’re happy, press “Publish”. Your change is live on the website about 1–2 minutes later, and a message at the top tells you when.') },
      !contrib ? { sel: '[data-tour="history"]', title: 'History and undo', text: 'Every published version is kept. Press History to see what changed and who changed it' + (r === 'admin' ? ', and to put an earlier version back in one click.' : '. An administrator can put an earlier version back.') } : null,
      SERVICE && !contrib ? { go: 'overview', sel: '.side .grp', title: 'Your to-do list', text: 'Changes waiting for your approval appear under “To do”, with a number when something is waiting. You’ll also get an email.', side: 'right', mobileMenu: true } : null,
      { go: 'overview', sel: '.nav[data-id="visual"]', title: 'Visual editor', text: 'The quickest way to change words and photos: open a page, click the outlined text right on it, and type. Check it on Desktop, Tablet and Phone, then publish. Your edits are kept as a draft until you do.', side: 'right', mobileMenu: true },
      { sel: '.nav[data-id="pages"]', title: 'Pages', text: 'Every page of the website, block by block: text, photos, buttons, columns. Change links, add or remove things and change their order here.', side: 'right', mobileMenu: true },
      { sel: '[data-tour="help"]', title: 'Help is always here', text: 'Replay this tour, open the printable guide, or switch on practice mode to try everything without changing the website.', side: 'right', mobileMenu: true },
      { go: 'overview', title: 'You’re ready!', text: 'Tip: start in practice mode if you want to experiment. When you’re ready, pick something in the menu and make your first change.', final: true }
    ].filter(Boolean);
  }
  function startTour() {
    endTour();
    var steps = tourSteps(), i = 0;
    var shade = h('div', { class: 'tour-shade' }), ring = h('div', { class: 'tour-ring' }), card = h('div', { class: 'tour-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'tour-t' });
    document.body.appendChild(shade); document.body.appendChild(ring); document.body.appendChild(card);
    TOUR = { shade: shade, ring: ring, card: card };
    function finish() {
      endTour();
      if (SERVICE) { if (USER && !USER.toured) { USER.toured = true; api('POST', '/me/toured').catch(function () {}); } }
      else LS.set('toured.' + norm(ME), '1');
    }
    function show() {
      var st = steps[i];
      shellEls.bar.classList.toggle('tour-show', !!st.showBar);
      var mobile = window.matchMedia('(max-width:860px)').matches;
      shellEls.side.classList.toggle('open', !!(st.mobileMenu && mobile));
      var ready = st.go && st.go !== CUR ? new Promise(function (res) { go(st.go, true); var n = 0; (function wait() { if ((!st.sel || document.querySelector(st.sel)) || n++ > 40) return res(); setTimeout(wait, 100); })(); }) : Promise.resolve();
      ready.then(function () {
        var el = st.sel ? document.querySelector(st.sel) : null;
        card.textContent = '';
        card.appendChild(h('small', { class: 'kick', text: 'Step ' + (i + 1) + ' of ' + steps.length }));
        card.appendChild(h('h2', { id: 'tour-t', text: st.title }));
        card.appendChild(h('p', { text: st.text }));
        var next = h('button', { class: 'btn', type: 'button', text: st.final ? 'Finish' : 'Next', onclick: function () { if (st.final) return finish(); i++; show(); } });
        card.appendChild(h('div', { class: 'row' }, i ? h('button', { class: 'btn ghost small', type: 'button', text: 'Back', onclick: function () { i--; show(); } }) : null, next, !st.final ? h('button', { class: 'link', type: 'button', text: 'Skip tour', onclick: finish }) : null,
          st.final && !PRACTICE ? h('button', { class: 'btn ghost small', type: 'button', text: 'Try practice mode', onclick: function () { finish(); setPractice(true); } }) : null));
        if (el) {
          var tall = el.getBoundingClientRect().height > window.innerHeight * 0.45, docked = mobile || tall;
          el.scrollIntoView({ block: docked ? 'start' : 'center', behavior: 'instant' });
          if (docked && !(st.mobileMenu && mobile)) window.scrollBy(0, -16);
          setTimeout(function () {
            var r = el.getBoundingClientRect(), pad = 6;
            if (docked) {
              var maxH = window.innerHeight - card.offsetHeight - 40;
              ring.style.cssText = 'display:block;top:' + Math.max(4, r.top - pad) + 'px;left:' + (r.left - pad) + 'px;width:' + (r.width + pad * 2) + 'px;height:' + Math.max(40, Math.min(r.height + pad * 2, maxH)) + 'px';
              shade.classList.add('ringed');
              card.style.cssText = mobile ? 'left:12px;right:12px;bottom:12px' : 'right:24px;bottom:24px;width:360px';
              return;
            }
            ring.style.cssText = 'display:block;top:' + (r.top - pad) + 'px;left:' + (r.left - pad) + 'px;width:' + (r.width + pad * 2) + 'px;height:' + Math.min(r.height + pad * 2, window.innerHeight - 20) + 'px';
            shade.classList.add('ringed');
            var cw = Math.min(360, window.innerWidth - 32), ch = card.offsetHeight, x, y;
            if (st.side === 'right' && r.right + cw + 24 < window.innerWidth) { x = r.right + 18; y = Math.max(16, Math.min(r.top, window.innerHeight - ch - 16)); }
            else if (r.bottom + ch + 24 < window.innerHeight) { x = Math.max(16, Math.min(r.left, window.innerWidth - cw - 16)); y = r.bottom + 14; }
            else { x = Math.max(16, Math.min(r.left, window.innerWidth - cw - 16)); y = Math.max(16, r.top - ch - 14); }
            card.style.cssText = 'left:' + x + 'px;top:' + y + 'px;width:' + cw + 'px';
          }, 60);
        } else { ring.style.cssText = 'display:none'; shade.classList.remove('ringed'); card.style.cssText = 'left:50%;top:50%;transform:translate(-50%,-50%);width:' + Math.min(420, window.innerWidth - 32) + 'px'; }
        next.focus();
      });
    }
    card.addEventListener('keydown', function (e) { if (e.key === 'Escape') finish(); });
    show();
  }
  function endTour() {
    if (!TOUR) return;
    TOUR.shade.remove(); TOUR.ring.remove(); TOUR.card.remove(); TOUR = null;
    if (shellEls.bar) shellEls.bar.classList.remove('tour-show');
    if (shellEls.side) shellEls.side.classList.remove('open');
  }
  window.addEventListener('resize', function () { if (TOUR) endTour(); });

  boot();
})();
