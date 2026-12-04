/* YWAM SF Bay Area admin service (Cloudflare Worker + D1).

   The admin page (admin/) talks only to this service. The service:
   - keeps everyone's sign-in (email + password, invites and password resets by email);
   - holds the ONLY GitHub key (a Worker secret), so nobody's browser ever has it;
   - decides what each level may do: administrators publish everything; editors publish page content
     (content/pages/*.json); the menu, footer and settings (content/settings.json), new pages and embedded code
     need an administrator; contributors' changes wait in a queue until someone who may publish them approves;
   - sends the notification emails (Resend);
   - takes the website's contact and sign-up forms (POST /form) and emails them to the team. Nothing from a form is
     stored: only a hashed visitor key and a time, for the rate limit.

   Secrets (Cloudflare dashboard or `npx wrangler secret put NAME`): GITHUB_TOKEN, RESEND_KEY, SETUP_KEY,
   FORM_TO (optional: where forms go when settings.json has no form_email).
   Settings (wrangler.toml [vars]): REPO, BRANCH, ALLOWED_ORIGINS, ADMIN_URL, SITE_URL, MAIL_FROM, BUILD_WORKFLOW, GITHUB_API. */

const DAY = 86400, HOUR = 3600;
const SESSION_IDLE = 45 * 60, SESSION_MAX = 12 * HOUR;
const INVITE_TTL = 7 * DAY, RESET_TTL = 2 * HOUR;
const LOCK_AFTER = 8, LOCK_FOR = 15 * 60;
const PBKDF2_ITER = 100000;                       // the highest Cloudflare Workers allow
const ROLES = ['admin', 'editor', 'contributor'];
const ROLE_NAME = { admin: 'Administrator', editor: 'Editor', contributor: 'Contributor' };
const SITE_NAME = 'YWAM SF Bay Area';
const FORM_MAX_FIELDS = 30, FORM_MAX_VALUE = 5000, FORM_LIMIT = 5, FORM_WINDOW = 10 * 60, FORM_MAX_BYTES = 200000;

/* ------------------------------------------------------------------ small helpers */
const now = () => Math.floor(Date.now() / 1000);
const enc = new TextEncoder();
function b64(buf) { let s = ''; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s); }
function b64url(buf) { return b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function fromB64(s) { const bin = atob(s); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a; }
function utf8ToB64(str) { return b64(enc.encode(str)); }
function b64ToUtf8(s) { return new TextDecoder().decode(fromB64(String(s).replace(/\s/g, ''))); }
function randomToken() { return b64url(crypto.getRandomValues(new Uint8Array(32))); }
async function sha256(s) { return b64url(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
function safeEqual(a, b) {
  a = String(a || ''); b = String(b || '');
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0 && a.length > 0;
}
async function hashPassword(pw, saltB64) {
  const salt = saltB64 ? fromB64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256);
  return { hash: b64(bits), salt: b64(salt) };
}
const normEmail = (e) => String(e || '').trim().toLowerCase();
const validEmail = (e) => /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(e) && e.length <= 200;
const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 80);
const cleanLine = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
function pwProblem(pw) {
  pw = String(pw || '');
  if (pw.length < 10) return 'Use at least 10 characters.';
  if (pw.length > 200) return 'That password is too long.';
  if (/^(.)\1+$/.test(pw)) return 'Choose a password that isn’t one repeated character.';
  return '';
}
async function visitorKey(env, req) { return sha256((req.headers.get('CF-Connecting-IP') || '') + '|' + (env.SETUP_KEY || '')); }

class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }
const fail = (status, message, extra) => { throw new HttpError(status, message, extra); };

/* ------------------------------------------------------------------ what each level may do */
// The only files the admin may change: the site settings (menu, footer, form email, analytics), one JSON file per page,
// and photos.
const SETTINGS_PATH = 'content/settings.json';
const PAGE_PATH = /^content\/pages\/[a-z0-9][a-z0-9-]{0,120}\.json$/;
const UPLOAD_PATH = /^content\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(?:jpe?g|png|webp)$/;
// Editors publish and approve page content (EDITOR_FILES: content/pages/*.json). settings.json (menu, footer, form email,
// analytics) needs an administrator, also when an editor changes it.
const EDITOR_FILES = PAGE_PATH;
function policy(path) {
  if (EDITOR_FILES.test(path)) return { reviewers: 'editor' };
  if (path === SETTINGS_PATH) return { reviewers: 'admin' };
  return null;
}
// Embedded code blocks ({t: "code", html}) put raw HTML on the site, so only administrators may add, change or remove them.
// New pages also need an administrator.
function codeBlocks(text) {
  const out = []; let d;
  try { d = JSON.parse(text || '{}'); } catch (e) { return out; }
  (function walk(o) {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') { if (o.t === 'code') out.push(String(o.html || '')); Object.keys(o).forEach((k) => { if (o[k] && typeof o[k] === 'object') walk(o[k]); }); }
  })(d);
  return out;
}
const PAGE_TYPES = ['index', 'page', 'list', 'post'];
function pageMeta(text) { try { const d = JSON.parse(text); return JSON.stringify([d.hidden || false, d.type || '', d.noindex || false]); } catch (e) { return ''; } }
function adminOnly(path, oldText, newText) {
  if (!PAGE_PATH.test(path)) return false;
  if (oldText == null) return true;  // new pages: administrators only
  if (pageMeta(oldText) !== pageMeta(newText)) return true;  // hiding a page or changing its type
  return JSON.stringify(codeBlocks(oldText)) !== JSON.stringify(codeBlocks(newText));
}
function canPublish(user, path, needsAdmin) {
  if (user.role === 'admin') return true;
  if (needsAdmin) return false;
  const pol = policy(path);
  return user.role === 'editor' && !!pol && pol.reviewers === 'editor';
}
const canReview = (user, reviewers) => user.role === 'admin' || (reviewers === 'editor' && user.role === 'editor');

/* ------------------------------------------------------------------ the list of pages */
const PAGE_FILE = /^[a-z0-9][a-z0-9-]{0,120}\.json$/;
const pathFromName = (n) => (n === 'home' ? '/' : '/' + n.split('--').join('/') + '/');
function pageList(entries) {
  return entries.filter((e) => e.type === 'blob' && PAGE_FILE.test(e.name)).map((e) => {
    const name = e.name.replace(/\.json$/, ''); let d = {};
    if (e.text) { try { d = JSON.parse(e.text) || {}; } catch (err) {} }
    return { name, file: 'pages/' + e.name, path: typeof d.path === 'string' ? d.path : pathFromName(name), title: typeof d.title === 'string' ? d.title : '', type: typeof d.type === 'string' ? d.type : '' };
  }).sort((a, b) => (a.path === '/' ? -1 : b.path === '/' ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/* ------------------------------------------------------------------ GitHub (the website's files) */
function gh(env) {
  const api = env.GITHUB_API || 'https://api.github.com', repo = env.REPO, branch = env.BRANCH || 'main';
  const who = { name: SITE_NAME + ' site admin', email: 'site-admin@ywamsfbayarea.org' };
  async function call(method, url, body) {
    if (!String(env.GITHUB_TOKEN || '').trim()) fail(503, 'The admin service has no GitHub key yet (GITHUB_TOKEN).');
    const r = await fetch(api + url, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'ywamsfbayarea-admin-service', 'Content-Type': 'application/json' }
    });
    const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) {}
    if (!r.ok) { const err = new HttpError(r.status === 404 ? 404 : 502, (data && data.message) || ('GitHub error ' + r.status)); err.gh = r.status; throw err; }
    return data;
  }
  const enc_ = (p) => p.split('/').map(encodeURIComponent).join('/');
  return {
    async get(path, ref) {
      try {
        const d = await call('GET', `/repos/${repo}/contents/${enc_(path)}?ref=${encodeURIComponent(ref || branch)}`);
        return { sha: d.sha, text: d.content != null && d.encoding === 'base64' ? b64ToUtf8(d.content) : null, size: d.size };
      } catch (e) { if (e.gh === 404) return { sha: null, text: null }; throw e; }
    },
    async put(path, b64content, message, sha, author) {
      const body = { message, content: b64content, branch, committer: who };
      if (author) body.author = { name: author, email: who.email };   // people's own emails never go to GitHub
      if (sha) body.sha = sha;
      try { return await call('PUT', `/repos/${repo}/contents/${enc_(path)}`, body); }
      catch (e) { if (e.gh === 409 || e.gh === 422) fail(409, 'Someone else saved this at the same moment. Reload and try again.'); throw e; }
    },
    async history(path) {
      const list = await call('GET', `/repos/${repo}/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(branch)}&per_page=30`);
      return (list || []).map((c) => ({ sha: c.sha, message: (c.commit.message || '').split('\n')[0], who: (c.commit.author && c.commit.author.name) || '', date: c.commit.author && c.commit.author.date }));
    },
    // Every page file with its title and address, in one request (GraphQL); if that fails, just the file names.
    async listPages() {
      const [owner, name] = String(repo).split('/');
      try {
        const query = 'query($owner:String!,$name:String!,$expr:String!){repository(owner:$owner,name:$name){object(expression:$expr){... on Tree{entries{name type object{... on Blob{text}}}}}}}';
        const d = await call('POST', '/graphql', { query, variables: { owner, name, expr: branch + ':content/pages' } });
        const entries = d && d.data && d.data.repository && d.data.repository.object && d.data.repository.object.entries;
        if (Array.isArray(entries)) return pageList(entries.map((e) => ({ name: e.name, type: e.type, text: e.object && e.object.text })));
      } catch (e) { if (e.status === 503) throw e; }
      let list = [];
      try { list = await call('GET', `/repos/${repo}/contents/content/pages?ref=${encodeURIComponent(branch)}`); }
      catch (e) { if (e.gh !== 404) throw e; }
      return pageList((Array.isArray(list) ? list : []).map((e) => ({ name: e.name, type: e.type === 'file' ? 'blob' : e.type })));
    },
    async build(since) {                                     // the site build started after a change, for "is it live yet?"
      try {
        const wf = env.BUILD_WORKFLOW || 'Build site';
        const d = await call('GET', `/repos/${repo}/actions/runs?per_page=15`);
        const runs = (d.workflow_runs || []).filter((r) => r.name === wf && (!since || new Date(r.created_at || r.updated_at).getTime() >= since));
        const run = runs[runs.length - 1];                     // the first build after the change
        return run ? { name: run.name, status: run.status, conclusion: run.conclusion, at: run.updated_at } : { status: 'queued', at: new Date().toISOString() };
      } catch (e) { return { unavailable: true }; }      // the GitHub key can't read Actions: the admin just waits a little
    }
  };
}

/* ------------------------------------------------------------------ email (Resend) */
async function resend(env, msg) {
  if (!env.RESEND_KEY) { console.log('[mail skipped: no RESEND_KEY]', [].concat(msg.to).join(', '), msg.subject); return false; }
  try {
    const r = await fetch(env.RESEND_API || 'https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ from: env.MAIL_FROM || SITE_NAME + ' website <forms@ywamsfbayarea.org>' }, msg))
    });
    if (!r.ok) { console.log('[mail failed]', r.status, await r.text()); return false; }
    return true;
  } catch (e) { console.log('[mail failed]', e.message); return false; }
}
async function sendMail(env, to, subject, lines) {
  to = [].concat(to).filter(Boolean);
  if (!to.length) return;
  await resend(env, { to, subject, text: lines.join('\n') + '\n\n— ' + SITE_NAME + ' site admin\n' + (env.ADMIN_URL || '') });
}
async function emailsFor(env, roles, exceptId) {
  const q = await env.DB.prepare(`SELECT id, email FROM users WHERE disabled = 0 AND pw_hash IS NOT NULL AND role IN (${roles.map(() => '?').join(',')})`).bind(...roles).all();
  return q.results.filter((u) => u.id !== exceptId).map((u) => u.email);
}
const reviewerRoles = (r) => (r === 'editor' ? ['admin', 'editor'] : ['admin']);

/* ------------------------------------------------------------------ database helpers */
async function audit(env, userId, action, detail) {
  await env.DB.prepare('INSERT INTO audit (at, user_id, action, detail) VALUES (?, ?, ?, ?)').bind(now(), userId || null, action, String(detail || '').slice(0, 500)).run();
}
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, roleName: ROLE_NAME[u.role], toured: !!u.toured, active: !!u.pw_hash, disabled: !!u.disabled });
async function newSession(env, user) {
  const token = randomToken(), t = now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires, last_seen) VALUES (?, ?, ?, ?)').bind(await sha256(token), user.id, t + SESSION_MAX, t).run();
  await env.DB.prepare('DELETE FROM sessions WHERE expires < ? OR last_seen < ?').bind(t, t - SESSION_IDLE).run();
  return token;
}
async function newLink(env, userId, kind) {
  const token = randomToken();
  await env.DB.prepare('UPDATE links SET used = 1 WHERE user_id = ? AND kind = ? AND used = 0').bind(userId, kind).run();
  await env.DB.prepare('INSERT INTO links (token_hash, user_id, kind, expires) VALUES (?, ?, ?, ?)').bind(await sha256(token), userId, kind, now() + (kind === 'invite' ? INVITE_TTL : RESET_TTL)).run();
  return token;
}
async function useLink(env, token, kind) {
  const row = await env.DB.prepare('SELECT * FROM links WHERE token_hash = ? AND kind = ?').bind(await sha256(String(token || '')), kind).first();
  if (!row || row.used || row.expires < now()) fail(400, kind === 'invite' ? 'This invitation link has expired or was already used. Ask an administrator to send a new one.' : 'This reset link has expired or was already used. Ask for a new one.');
  return row;
}
async function currentUser(env, req) {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,})$/.exec(req.headers.get('Authorization') || '');
  if (!m) fail(401, 'Please sign in.');
  const th = await sha256(m[1]), t = now();
  const s = await env.DB.prepare('SELECT * FROM sessions WHERE token_hash = ?').bind(th).first();
  if (!s || s.expires < t || s.last_seen < t - SESSION_IDLE) { if (s) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(th).run(); fail(401, 'You were signed out. Please sign in again.'); }
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(s.user_id).first();
  if (!u || u.disabled || !u.pw_hash) fail(401, 'Your access has been turned off.');
  if (t - s.last_seen > 60) await env.DB.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').bind(t, th).run();
  u._session = th;
  return u;
}
const need = (u, ...roles) => { if (!roles.includes(u.role)) fail(403, 'Your access level can’t do that.'); };

/* ------------------------------------------------------------------ content: read, publish or submit */
function checkContent(path, content) {
  if (typeof content !== 'string') fail(400, 'Missing content.');
  if (content.length > 900000) fail(413, 'That’s too much text for one save.');
  let d; try { d = JSON.parse(content); } catch (e) { fail(400, 'That content isn’t valid.'); }
  if (!d || typeof d !== 'object' || Array.isArray(d)) fail(400, 'That content isn’t valid.');
  if (PAGE_PATH.test(path)) {
    if (!Array.isArray(d.sections)) fail(400, 'A page needs its sections.');
    // a page's address always follows its file name, so nobody can point one page at another page's (or the admin's) address
    const want = pathFromName(path.replace(/^content\/pages\//, '').replace(/\.json$/, ''));
    if (d.path !== undefined && d.path !== want) fail(400, 'A page’s address can’t be changed here.');
    if (d.type !== undefined && !PAGE_TYPES.includes(d.type)) fail(400, 'That page type isn’t known.');
  }
}
function commitMessage(summary, path, who, approver) {
  const what = cleanName(summary) || path.replace(/^content\//, '');
  return `${what}: updated by ${who}${approver ? ', approved by ' + approver : ''} (site admin)`;
}
async function publish(env, user, path, content, summary, baseSha, approver) {
  const g = gh(env), cur = await g.get(path);
  if (baseSha !== undefined && baseSha !== null && cur.sha && baseSha !== cur.sha) fail(409, 'Someone else changed this since you opened it. Reload to see their version, then make your change again.', { current_sha: cur.sha });
  const r = await g.put(path, utf8ToB64(content), commitMessage(summary, path, user.name, approver && approver.name), cur.sha, user.name);
  return r && r.content ? r.content.sha : null;
}
async function notifyPublished(env, actor, path, summary) {
  // Administrators and editors hear about every change an editor publishes, so nothing goes live unnoticed.
  const to = await emailsFor(env, ['editor', 'admin'], actor.id);
  await sendMail(env, to, `Published: ${cleanName(summary) || path}`, [`${actor.name} (${ROLE_NAME[actor.role]}) published a change to “${cleanName(summary) || path}”.`, 'It goes live on the website in about two minutes.', '', 'See the history or undo it in the admin page:']);
}

/* ------------------------------------------------------------------ website forms */
let formCache = { at: 0, email: '' };   // settings.json form_email, read from GitHub at most every 5 minutes per Worker instance
async function formRecipients(env) {
  if (!formCache.at || Date.now() - formCache.at > 5 * 60 * 1000) {
    try {
      const f = await gh(env).get(SETTINGS_PATH); let d = {};
      try { d = JSON.parse(f.text || '{}') || {}; } catch (e) {}
      formCache = { at: Date.now(), email: String(d.form_email || '') };
    } catch (e) { formCache.at = Date.now() - 4 * 60 * 1000; }   // GitHub unreachable: keep the last known address, try again in a minute
  }
  const raw = formCache.email.trim() ? formCache.email : String(env.FORM_TO || '');
  return raw.split(/[\s,;]+/).map(normEmail).filter(validEmail).slice(0, 5);
}
function originAllowed(env, req) {
  const origin = req.headers.get('Origin') || '';
  return String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).includes(origin);
}

/* ------------------------------------------------------------------ routes */
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

route('GET', '/health', async (req, env) => {
  const setup = !(await env.DB.prepare('SELECT 1 FROM users LIMIT 1').first());
  const out = { ok: true, setup };
  // While nobody has signed up yet, say which secrets are present (never their values) to help with setup.
  if (setup) out.secrets = { SETUP_KEY: !!String(env.SETUP_KEY || '').trim(), GITHUB_TOKEN: !!String(env.GITHUB_TOKEN || '').trim(), RESEND_KEY: !!env.RESEND_KEY };
  out.forms = { email: !!env.RESEND_KEY, FORM_TO: !!String(env.FORM_TO || '').trim() };
  return out;
});

// First administrator. Only works while there are no accounts, and needs the SETUP_KEY secret.
route('POST', '/setup', async (req, env, body) => {
  if (await env.DB.prepare('SELECT 1 FROM users LIMIT 1').first()) fail(403, 'The admin is already set up.');
  const want = String(env.SETUP_KEY || '').trim(), got = String(body.setup_key || '').trim();   // ignore stray spaces from copy and paste
  if (!want) fail(403, 'The service has no setup key yet. Add the SETUP_KEY secret in Cloudflare (Workers & Pages → ywamsfbayarea-admin → Settings → Variables and Secrets).');
  if (!safeEqual(got, want)) fail(403, 'That setup key isn’t right.');
  const email = normEmail(body.email), name = cleanName(body.name);
  if (!validEmail(email) || !name) fail(400, 'Enter your name and email.');
  const p = pwProblem(body.password); if (p) fail(400, p);
  const h = await hashPassword(body.password);
  const r = await env.DB.prepare('INSERT INTO users (email, name, role, pw_hash, pw_salt, created) VALUES (?, ?, ?, ?, ?, ?)').bind(email, name, 'admin', h.hash, h.salt, now()).run();
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(r.meta.last_row_id).first();
  await audit(env, user.id, 'setup', 'first administrator');
  return { token: await newSession(env, user), user: publicUser(user) };
});

route('POST', '/auth/login', async (req, env, body) => {
  const email = normEmail(body.email), t = now();
  const u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  const wrong = 'That email and password don’t match. Check them, or use “Forgot password?”.';
  if (!u || !u.pw_hash || u.disabled) { await hashPassword(String(body.password || ''), 'AAAAAAAAAAAAAAAAAAAAAA=='); fail(401, wrong); }   // same timing either way
  if (u.locked_until > t) fail(429, 'Too many tries. Wait 15 minutes, or use “Forgot password?”.');
  const h = await hashPassword(String(body.password || ''), u.pw_salt);
  if (!safeEqual(h.hash, u.pw_hash)) {
    const f = u.failed + 1;
    await env.DB.prepare('UPDATE users SET failed = ?, locked_until = ? WHERE id = ?').bind(f >= LOCK_AFTER ? 0 : f, f >= LOCK_AFTER ? t + LOCK_FOR : 0, u.id).run();
    if (f >= LOCK_AFTER) await audit(env, u.id, 'locked', 'too many failed sign-ins');
    fail(401, wrong);
  }
  await env.DB.prepare('UPDATE users SET failed = 0, locked_until = 0 WHERE id = ?').bind(u.id).run();
  await audit(env, u.id, 'sign-in', '');
  return { token: await newSession(env, u), user: publicUser(u) };
});

route('POST', '/auth/logout', async (req, env) => {
  const u = await currentUser(env, req);
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(u._session).run();
  return { ok: true };
});

route('POST', '/auth/forgot', async (req, env, body) => {
  const email = normEmail(body.email);
  const u = validEmail(email) && await env.DB.prepare('SELECT * FROM users WHERE email = ? AND disabled = 0').bind(email).first();
  if (u) {
    const kind = u.pw_hash ? 'reset' : 'invite';
    const token = await newLink(env, u.id, kind);
    const url = (env.ADMIN_URL || '') + '#' + kind + '=' + token;
    await sendMail(env, u.email, kind === 'reset' ? 'Reset your ' + SITE_NAME + ' admin password' : 'Your ' + SITE_NAME + ' admin invitation', [
      `Hi ${u.name},`, '', kind === 'reset' ? 'Someone (hopefully you) asked to reset your password for the ' + SITE_NAME + ' website admin. Choose a new one here (the link works for 2 hours):' : 'Here’s a fresh link to set up your account for the ' + SITE_NAME + ' website admin:',
      url, '', 'If you didn’t ask for this, you can ignore this email; your password hasn’t changed.']);
    await audit(env, u.id, 'reset-requested', '');
  }
  return { ok: true };   // the same answer whether or not the email has an account
});

route('POST', '/auth/reset', async (req, env, body) => {
  const link = await useLink(env, body.token, 'reset');
  const p = pwProblem(body.password); if (p) fail(400, p);
  const h = await hashPassword(body.password);
  await env.DB.prepare('UPDATE users SET pw_hash = ?, pw_salt = ?, failed = 0, locked_until = 0 WHERE id = ?').bind(h.hash, h.salt, link.user_id).run();
  await env.DB.prepare('UPDATE links SET used = 1 WHERE token_hash = ?').bind(link.token_hash).run();
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(link.user_id).run();    // sign out everywhere else
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(link.user_id).first();
  await audit(env, u.id, 'password-reset', '');
  return { token: await newSession(env, u), user: publicUser(u) };
});

route('POST', '/auth/invite-info', async (req, env, body) => {
  const link = await useLink(env, body.token, 'invite');
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(link.user_id).first();
  return { name: u.name, email: u.email, roleName: ROLE_NAME[u.role] };
});
route('POST', '/auth/accept', async (req, env, body) => {
  const link = await useLink(env, body.token, 'invite');
  const p = pwProblem(body.password); if (p) fail(400, p);
  const h = await hashPassword(body.password), name = cleanName(body.name);
  if (name) await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(name, link.user_id).run();
  await env.DB.prepare('UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?').bind(h.hash, h.salt, link.user_id).run();
  await env.DB.prepare('UPDATE links SET used = 1 WHERE token_hash = ?').bind(link.token_hash).run();
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(link.user_id).first();
  await audit(env, u.id, 'joined', ROLE_NAME[u.role]);
  return { token: await newSession(env, u), user: publicUser(u) };
});

route('GET', '/me', async (req, env) => {
  const u = await currentUser(env, req);
  const waiting = {};
  if (u.role !== 'contributor') {
    const roles = u.role === 'admin' ? ['admin', 'editor'] : ['editor'];
    waiting.changes = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM changes WHERE status = 'pending' AND reviewers IN (${roles.map(() => '?').join(',')})`).bind(...roles).first()).n;
  }
  waiting.mine = (await env.DB.prepare("SELECT COUNT(*) AS n FROM changes WHERE user_id = ? AND status IN ('pending', 'sent_back')").bind(u.id).first()).n;
  waiting.sent_back = (await env.DB.prepare("SELECT COUNT(*) AS n FROM changes WHERE user_id = ? AND status = 'sent_back'").bind(u.id).first()).n;
  return { user: publicUser(u), waiting };
});
route('POST', '/me/toured', async (req, env) => { const u = await currentUser(env, req); await env.DB.prepare('UPDATE users SET toured = 1 WHERE id = ?').bind(u.id).run(); return { ok: true }; });
route('POST', '/me/password', async (req, env, body) => {
  const u = await currentUser(env, req);
  const h0 = await hashPassword(String(body.current || ''), u.pw_salt);
  if (!safeEqual(h0.hash, u.pw_hash)) fail(400, 'Your current password isn’t right.');
  const p = pwProblem(body.password); if (p) fail(400, p);
  const h = await hashPassword(body.password);
  await env.DB.prepare('UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?').bind(h.hash, h.salt, u.id).run();
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(u.id, u._session).run();
  await audit(env, u.id, 'password-changed', '');
  return { ok: true };
});

/* people (administrators; editors manage contributors) */
route('GET', '/users', async (req, env) => {
  const u = await currentUser(env, req); need(u, 'admin', 'editor');
  const q = await env.DB.prepare("SELECT * FROM users ORDER BY role = 'admin' DESC, role = 'editor' DESC, name").all();
  return { users: q.results.map(publicUser) };
});
route('POST', '/users', async (req, env, body) => {
  const u = await currentUser(env, req); need(u, 'admin', 'editor');
  const email = normEmail(body.email), name = cleanName(body.name), role = body.role;
  if (u.role === 'editor' && role !== 'contributor') fail(403, 'Editors can invite contributors only.');
  if (!validEmail(email)) fail(400, 'Enter a valid email address.');
  if (!name) fail(400, 'Enter their name.');
  if (!ROLES.includes(role)) fail(400, 'Choose an access level.');
  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) fail(409, 'Someone with that email already has access.');
  const r = await env.DB.prepare('INSERT INTO users (email, name, role, created) VALUES (?, ?, ?, ?)').bind(email, name, role, now()).run();
  const id = r.meta.last_row_id, token = await newLink(env, id, 'invite');
  await sendMail(env, email, 'You’re invited to edit the ' + SITE_NAME + ' website', [
    `Hi ${name},`, '', `${u.name} has given you ${ROLE_NAME[role]} access to the ${SITE_NAME} website admin.`,
    'Choose your password here (the link works for 7 days):', (env.ADMIN_URL || '') + '#invite=' + token, '',
    'A short guided tour starts the first time you sign in.']);
  await audit(env, u.id, 'invited', `${name} as ${ROLE_NAME[role]}`);
  // Until email is set up (no RESEND_KEY), the administrator gets the link to pass on themselves.
  const out = { user: publicUser(await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first()) };
  if (!env.RESEND_KEY) out.invite_link = (env.ADMIN_URL || '') + '#invite=' + token;
  return out;
});
route('PATCH', '/users/:id', async (req, env, body, p) => {
  const u = await currentUser(env, req); need(u, 'admin', 'editor');
  const t = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(+p.id).first(); if (!t) fail(404, 'Not found.');
  // Editors may resend a contributor's invitation or turn a contributor off/on; nothing else.
  if (u.role === 'editor' && (t.role !== 'contributor' || (body.role !== undefined && body.role !== 'contributor'))) fail(403, 'Editors can manage contributors only.');
  const admins = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0 AND pw_hash IS NOT NULL").first()).n;
  const losesAdmin = t.role === 'admin' && !t.disabled && ((body.role && body.role !== 'admin') || body.disabled === true);
  if (losesAdmin && admins <= 1) fail(400, 'There must always be at least one administrator.');
  if (body.role !== undefined) { if (!ROLES.includes(body.role)) fail(400, 'Choose an access level.'); await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(body.role, t.id).run(); }
  if (body.name !== undefined) { const n = cleanName(body.name); if (n) await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(n, t.id).run(); }
  if (body.disabled !== undefined) {
    await env.DB.prepare('UPDATE users SET disabled = ? WHERE id = ?').bind(body.disabled ? 1 : 0, t.id).run();
    if (body.disabled) await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(t.id).run();
  }
  let inviteLink = null;
  if (body.resend_invite && !t.pw_hash) {
    const token = await newLink(env, t.id, 'invite');
    if (!env.RESEND_KEY) inviteLink = (env.ADMIN_URL || '') + '#invite=' + token;
    await sendMail(env, t.email, 'Your ' + SITE_NAME + ' admin invitation', [`Hi ${t.name},`, '', 'Here’s a new link to set up your account for the ' + SITE_NAME + ' website admin (it works for 7 days):', (env.ADMIN_URL || '') + '#invite=' + token]);
  }
  await audit(env, u.id, 'person-updated', `${t.name}: ${JSON.stringify({ role: body.role, disabled: body.disabled, resend: !!body.resend_invite })}`);
  const res = { user: publicUser(await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(t.id).first()) };
  if (inviteLink) res.invite_link = inviteLink;
  return res;
});
route('DELETE', '/users/:id', async (req, env, body, p) => {
  const u = await currentUser(env, req); need(u, 'admin');
  const t = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(+p.id).first(); if (!t) fail(404, 'Not found.');
  if (t.id === u.id) fail(400, 'You can’t remove yourself. Ask another administrator.');
  if (t.role === 'admin') { const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0 AND pw_hash IS NOT NULL").first()).n; if (n <= 1 && t.pw_hash) fail(400, 'There must always be at least one administrator.'); }
  await env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(t.id), env.DB.prepare('DELETE FROM links WHERE user_id = ?').bind(t.id), env.DB.prepare('DELETE FROM users WHERE id = ?').bind(t.id)]);
  await audit(env, u.id, 'person-removed', t.name);
  return { ok: true };
});
route('GET', '/audit', async (req, env) => {
  const u = await currentUser(env, req); need(u, 'admin');
  const q = await env.DB.prepare('SELECT a.at, a.action, a.detail, u.name FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 200').all();
  return { entries: q.results };
});

/* content */
route('GET', '/pages', async (req, env) => {
  await currentUser(env, req);
  return { pages: await gh(env).listPages() };
});
route('GET', '/content', async (req, env, body, p, url) => {
  const u = await currentUser(env, req);
  const path = url.searchParams.get('path') || '';
  if (!policy(path)) fail(400, 'Unknown file.');
  const f = await gh(env).get(path);
  // Someone whose change is waiting sees their own waiting version, so they can keep working on it.
  const pending = await env.DB.prepare("SELECT id, content, created, status, note FROM changes WHERE path = ? AND user_id = ? AND status IN ('pending', 'sent_back') ORDER BY id DESC LIMIT 1").bind(path, u.id).first();
  return { path, sha: f.sha, content: f.text, pending: pending || null };
});

route('PUT', '/content', async (req, env, body) => {
  const u = await currentUser(env, req);
  const path = String(body.path || ''), pol = policy(path);
  if (!pol) fail(400, 'That can’t be edited here.');
  checkContent(path, body.content);
  const cur = await gh(env).get(path);
  const needsAdmin = adminOnly(path, cur.text, body.content);
  if (canPublish(u, path, needsAdmin)) {
    await publish(env, u, path, body.content, body.summary, body.base_sha, null);
    await env.DB.prepare("UPDATE changes SET status = 'withdrawn', decided = ? WHERE path = ? AND user_id = ? AND status IN ('pending', 'sent_back')").bind(now(), path, u.id).run();
    await audit(env, u.id, 'published', cleanName(body.summary) || path);
    if (u.role === 'editor') await notifyPublished(env, u, path, body.summary);
    return { published: true };
  }
  // Waits for approval: one open change per person per file (a new save replaces the old one).
  const reviewers = needsAdmin ? 'admin' : pol.reviewers, t = now();
  const open = await env.DB.prepare("SELECT id FROM changes WHERE path = ? AND user_id = ? AND status IN ('pending', 'sent_back')").bind(path, u.id).first();
  let id;
  if (open) { id = open.id; await env.DB.prepare("UPDATE changes SET content = ?, summary = ?, base_sha = ?, reviewers = ?, status = 'pending', note = '', created = ?, decided = NULL WHERE id = ?").bind(body.content, cleanName(body.summary), cur.sha, reviewers, t, id).run(); }
  else id = (await env.DB.prepare('INSERT INTO changes (user_id, path, content, summary, base_sha, reviewers, created) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(u.id, path, body.content, cleanName(body.summary), cur.sha, reviewers, t).run()).meta.last_row_id;
  await audit(env, u.id, 'submitted', cleanName(body.summary) || path);
  await sendMail(env, await emailsFor(env, reviewerRoles(reviewers), u.id), `Waiting for your approval: ${cleanName(body.summary) || path}`, [
    `${u.name} (${ROLE_NAME[u.role]}) submitted a change to “${cleanName(body.summary) || path}”.`, '', 'Open the admin page to see it side by side with what’s live now, then approve it or send it back with a note:']);
  return { published: false, change: id, reviewers: reviewers === 'editor' ? 'an editor or administrator' : 'an administrator' };
});

// Photos: published straight away for everyone signed in (a photo isn't shown anywhere until a page uses it).
route('POST', '/upload', async (req, env, body) => {
  const u = await currentUser(env, req);
  const name = String(body.name || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+/, '');
  const path = 'content/uploads/' + name;
  if (!UPLOAD_PATH.test(path)) fail(400, 'Photos must be JPG, PNG or WebP.');
  const data = String(body.data || '');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(data) || data.length > 11000000) fail(413, 'That photo is too large. Use one under 8 MB.');
  const head = fromB64(data.slice(0, 32));
  const isJpg = head[0] === 0xff && head[1] === 0xd8, isPng = head[0] === 0x89 && head[1] === 0x50, isWebp = head[8] === 0x57 && head[9] === 0x45;
  if (!(isJpg || isPng || isWebp)) fail(400, 'That file isn’t a photo.');
  const g = gh(env), cur = await g.get(path);
  if (cur.sha) fail(409, 'A photo with that name already exists. Rename the file and try again.');
  await g.put(path, data, `Photo ${name}: uploaded by ${u.name} (site admin)`, null, u.name);
  await audit(env, u.id, 'uploaded', name);
  return { path: 'uploads/' + name };
});

/* approvals */
route('GET', '/changes', async (req, env, body, p, url) => {
  const u = await currentUser(env, req);
  const mine = url.searchParams.get('mine') === '1';
  let q;
  if (mine || u.role === 'contributor') q = await env.DB.prepare("SELECT c.*, u.name AS who, r.name AS reviewer FROM changes c JOIN users u ON u.id = c.user_id LEFT JOIN users r ON r.id = c.reviewer_id WHERE c.user_id = ? ORDER BY c.id DESC LIMIT 50").bind(u.id).all();
  else {
    const roles = u.role === 'admin' ? ['admin', 'editor'] : ['editor'];
    q = await env.DB.prepare(`SELECT c.*, u.name AS who, r.name AS reviewer FROM changes c JOIN users u ON u.id = c.user_id LEFT JOIN users r ON r.id = c.reviewer_id WHERE (c.status = 'pending' AND c.reviewers IN (${roles.map(() => '?').join(',')})) OR (c.decided > ?) ORDER BY c.status = 'pending' DESC, c.id DESC LIMIT 100`).bind(...roles, now() - 14 * DAY).all();
  }
  return { changes: q.results.map((c) => ({ id: c.id, path: c.path, summary: c.summary, who: c.who, status: c.status, note: c.note, reviewer: c.reviewer, created: c.created, decided: c.decided, reviewers: c.reviewers, content: c.content, base_sha: c.base_sha })) };
});
route('POST', '/changes/:id/approve', async (req, env, body, p) => {
  const u = await currentUser(env, req);
  const c = await env.DB.prepare('SELECT * FROM changes WHERE id = ?').bind(+p.id).first();
  if (!c || c.status !== 'pending') fail(404, 'That change isn’t waiting any more.');
  if (!canReview(u, c.reviewers)) fail(403, 'Only an administrator can approve this.');
  if (u.role !== 'admin') { const cur = await gh(env).get(c.path); if (adminOnly(c.path, cur.text, c.content)) fail(403, 'This change adds or changes embedded code (or a new page), so only an administrator can approve it.'); }
  const author = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(c.user_id).first() || { name: 'a former contributor' };
  await publish(env, author, c.path, c.content, c.summary, body.force ? undefined : c.base_sha, u);
  await env.DB.prepare("UPDATE changes SET status = 'approved', reviewer_id = ?, note = ?, decided = ? WHERE id = ?").bind(u.id, cleanName(body.note || '').slice(0, 500), now(), c.id).run();
  await audit(env, u.id, 'approved', `${c.summary || c.path} by ${author.name}`);
  if (author.email) await sendMail(env, author.email, `Approved: ${c.summary || c.path}`, [`Good news: ${u.name} approved your change to “${c.summary || c.path}”. It goes live in about two minutes.`, body.note ? `\nNote from ${u.name}: ${String(body.note).slice(0, 500)}` : '']);
  return { ok: true };
});
route('POST', '/changes/:id/send-back', async (req, env, body, p) => {
  const u = await currentUser(env, req);
  const c = await env.DB.prepare('SELECT * FROM changes WHERE id = ?').bind(+p.id).first();
  if (!c || c.status !== 'pending') fail(404, 'That change isn’t waiting any more.');
  if (!canReview(u, c.reviewers)) fail(403, 'Only an administrator can review this.');
  const note = String(body.note || '').trim().slice(0, 1000);
  if (!note) fail(400, 'Add a short note so they know what to change.');
  await env.DB.prepare("UPDATE changes SET status = 'sent_back', reviewer_id = ?, note = ?, decided = ? WHERE id = ?").bind(u.id, note, now(), c.id).run();
  const author = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(c.user_id).first();
  await audit(env, u.id, 'sent-back', `${c.summary || c.path}`);
  if (author) await sendMail(env, author.email, `Sent back: ${c.summary || c.path}`, [`${u.name} sent back your change to “${c.summary || c.path}” with this note:`, '', note, '', 'Your version is kept. Open it in the admin page, make the changes and submit it again:']);
  return { ok: true };
});
route('POST', '/changes/:id/withdraw', async (req, env, body, p) => {
  const u = await currentUser(env, req);
  const c = await env.DB.prepare('SELECT * FROM changes WHERE id = ? AND user_id = ?').bind(+p.id, u.id).first();
  if (!c || !['pending', 'sent_back'].includes(c.status)) fail(404, 'Not found.');
  await env.DB.prepare("UPDATE changes SET status = 'withdrawn', decided = ? WHERE id = ?").bind(now(), c.id).run();
  return { ok: true };
});

/* history and undo */
route('GET', '/history', async (req, env, body, p, url) => {
  const u = await currentUser(env, req); need(u, 'admin', 'editor');
  const path = url.searchParams.get('path') || '';
  if (!policy(path)) fail(400, 'Unknown file.');
  const g = gh(env), sha = url.searchParams.get('sha');
  if (sha) { if (!/^[0-9a-f]{40}$/.test(sha)) fail(400, 'Bad version.'); const f = await g.get(path, sha); return { content: f.text }; }
  return { versions: await g.history(path) };
});
route('POST', '/history/restore', async (req, env, body) => {
  const u = await currentUser(env, req); need(u, 'admin');
  const path = String(body.path || ''), sha = String(body.sha || '');
  if (!policy(path) || !/^[0-9a-f]{40}$/.test(sha)) fail(400, 'Bad request.');
  const g = gh(env), old = await g.get(path, sha);
  if (old.text == null) fail(404, 'That version has no content.');
  await publish(env, u, path, old.text, `Undo: ${path.replace(/^content\//, '')} back to ${sha.slice(0, 7)}`, undefined, null);
  await audit(env, u.id, 'restored', `${path} to ${sha.slice(0, 7)}`);
  return { ok: true };
});
route('GET', '/build', async (req, env, body, p, url) => { await currentUser(env, req); const since = Date.parse(url.searchParams.get('since') || '') || 0; return { build: await gh(env).build(since) }; });

/* the website's contact and sign-up forms: emailed to the team, never stored */
route('POST', '/form', async (req, env, body) => {
  if (!originAllowed(env, req)) fail(403, 'Not allowed from this site.');
  if (body.website) return { ok: true, message: 'Thank you!' };   // the hidden field only robots fill in: drop it quietly
  const form = cleanLine(body.form, 120) || 'Website form';
  const page = /^\/[A-Za-z0-9/._~%-]{0,300}$/.test(String(body.page || '')) ? String(body.page) : '';
  const f = body.fields;
  if (!f || typeof f !== 'object' || Array.isArray(f)) fail(400, 'Please fill in the form.');
  const keys = Object.keys(f);
  if (keys.length > FORM_MAX_FIELDS) fail(413, 'That form has too many fields.');
  const rows = [];
  for (const k of keys) {
    let v = f[k];
    if (Array.isArray(v)) { if (v.length > 50 || v.some((x) => x !== null && typeof x === 'object')) fail(400, 'That form isn’t valid.'); v = v.map((x) => String(x == null ? '' : x)).join(', '); }
    else if (v === null || v === undefined) v = '';
    else if (typeof v === 'object') fail(400, 'That form isn’t valid.');
    v = String(v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
    if (v.length > FORM_MAX_VALUE) fail(413, 'Please keep each answer under 5,000 characters.');
    rows.push([cleanLine(k, 200) || 'Field', v]);
  }
  if (!rows.some((r) => r[1])) fail(400, 'Please fill in the form.');
  // At most FORM_LIMIT messages per visitor per 10 minutes. Only a hashed key and the time are kept, for an hour.
  const ip = await visitorKey(env, req), t = now();
  await env.DB.prepare('DELETE FROM form_hits WHERE created < ?').bind(t - HOUR).run();
  const recent = (await env.DB.prepare('SELECT COUNT(*) AS n FROM form_hits WHERE ip_hash = ? AND created > ?').bind(ip, t - FORM_WINDOW).first()).n;
  if (recent >= FORM_LIMIT) fail(429, 'Thank you! You’ve sent several messages already. Please try again in a few minutes.');
  await env.DB.prepare('INSERT INTO form_hits (ip_hash, created) VALUES (?, ?)').bind(ip, t).run();
  const to = await formRecipients(env);
  if (!to.length || !env.RESEND_KEY) { console.log('[form not set up]', to.length ? 'no RESEND_KEY' : 'no form_email or FORM_TO'); fail(503, 'Sorry, the form isn’t working right now. Please email us instead.'); }
  // Reply-to: the submitter's email, if they gave one (a field called "email" first).
  const emailRow = rows.find((r) => /e-?mail/i.test(r[0]) && validEmail(normEmail(r[1]))) || rows.find((r) => validEmail(normEmail(r[1])));
  const where = page ? (String(env.SITE_URL || 'https://ywamsfbayarea.org/').replace(/\/+$/, '') + page) : 'the website';
  const lines = [`New message from the “${form}” form on ${where}`, ''];
  rows.forEach(([label, v]) => { if (v.indexOf('\n') >= 0) lines.push(label + ':', v, ''); else lines.push(label + ': ' + v); });
  lines.push('', '—', `Sent by the ${SITE_NAME} website. ` + (emailRow ? `Reply to this email to answer ${normEmail(emailRow[1])}.` : 'No email address was given.'));
  const first = cleanLine((rows.find((r) => /name/i.test(r[0]) && r[1]) || [])[1], 60);
  const msg = { to, subject: cleanLine(`Website form: ${form}${first ? ' – ' + first : ''}`, 160), text: lines.join('\n') };
  if (emailRow) msg.reply_to = normEmail(emailRow[1]);
  if (!(await resend(env, msg))) fail(502, 'Sorry, your message couldn’t be sent. Please try again in a minute or email us.');
  return { ok: true, message: 'Thank you! Your message was sent.' };
});

/* ------------------------------------------------------------------ entry point */
function cors(env, req) {
  const origin = req.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const h = { 'Vary': 'Origin' };
  if (allowed.includes(origin)) Object.assign(h, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'Access-Control-Max-Age': '600' });
  return { h, ok: !origin || allowed.includes(origin) };
}
function json(data, status, extra) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }, extra) });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), c = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: c.ok ? 204 : 403, headers: c.h });
    if (!c.ok) return json({ error: 'Not allowed from this site.' }, 403, c.h);
    const path = url.pathname.replace(/^\/api(?=\/)/, '').replace(/\/+$/, '') || '/';
    try {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(path); if (!m) continue;
        let body = {};
        if (req.method !== 'GET' && req.method !== 'DELETE') {
          const limit = path === '/form' ? FORM_MAX_BYTES : 12000000;
          if (+(req.headers.get('Content-Length') || 0) > limit) fail(413, 'That’s too large.');
          const text = await req.text();
          if (text.length > limit) fail(413, 'That’s too large.');
          try { body = JSON.parse(text || '{}'); } catch (e) { body = {}; }
          if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
        }
        return json(await r.handler(req, env, body, m.groups || {}, url), 200, c.h);
      }
      return json({ error: 'Not found.' }, 404, c.h);
    } catch (e) {
      if (e instanceof HttpError) return json(Object.assign({ error: e.message }, e.extra || {}), e.status, c.h);
      console.log('[error]', e && e.stack || e);
      return json({ error: 'Something went wrong on our side. Try again in a minute.' }, 500, c.h);
    }
  }
};

export const _test = { policy, adminOnly, canPublish, pwProblem, pageList };
