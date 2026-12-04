// End-to-end test of the admin service, run locally: `node test/run.mjs` (from service/).
// Uses Miniflare (a local Cloudflare) with a real D1 database, plus a fake GitHub and a fake email service.
import { Miniflare } from 'miniflare';
import http from 'node:http';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

/* ---------- fake GitHub + Resend */
const files = new Map();          // path -> {sha, b64}
const commits = [];               // {sha, path, message, author, b64}
const mails = [];
let graphqlDown = false, mailDown = false;
const sha = (s) => crypto.createHash('sha1').update(s + Math.random()).digest('hex');
function seed(path, obj) { const b = Buffer.from(JSON.stringify(obj, null, 2)).toString('base64'); const s = sha(path); files.set(path, { sha: s, b64: b }); commits.push({ sha: s, path, message: 'seed', author: 'seed', b64: b }); }
const page = (path, title, items, extra) => Object.assign({ path, title, description: '', type: 'page', sections: [{ id: 'main', items }] }, extra || {});
seed('content/settings.json', { site_title: 'YWAM San Francisco Bay Area', tagline: 'Hello', nav: [{ label: 'Donate', url: '/donate' }], footer_links: [], form_email: 'team@example.org' });
seed('content/pages/home.json', page('/', 'Home', [{ t: 'text', html: '<h1>Welcome</h1>' }], { type: 'index' }));
seed('content/pages/east-bay--berkeley.json', page('/east-bay/berkeley/', 'Berkeley', [{ t: 'text', html: '<p>Berkeley</p>' }, { t: 'code', html: '<div class="x"></div>' }], { type: 'post' }));
seed('content/pages/donate.json', page('/donate/', 'Donate', [{ t: 'button', text: 'Give', url: 'https://example.org/give' }]));
files.set('content/uploads/logo.png', { sha: sha('logo'), b64: '' });
const server = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const send = (st, obj) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/emails') { if (mailDown) return send(500, { message: 'down' }); mails.push(JSON.parse(body)); return send(200, { id: 'm' }); }
  if (req.headers.authorization !== 'Bearer TEST-GH-TOKEN') return send(401, { message: 'Bad credentials' });
  if (u.pathname === '/graphql') {
    if (graphqlDown) return send(200, { errors: [{ message: 'Resource not accessible by personal access token' }] });
    const v = JSON.parse(body).variables;
    assert.equal(v.owner + '/' + v.name, 'o/r'); assert.equal(v.expr, 'main:content/pages');
    const entries = [...files.keys()].filter((p) => /^content\/pages\/[^/]+$/.test(p)).map((p) => ({ name: p.split('/').pop(), type: 'blob', object: { text: Buffer.from(files.get(p).b64, 'base64').toString() } }));
    return send(200, { data: { repository: { object: { entries } } } });
  }
  let m;
  if ((m = /^\/repos\/o\/r\/contents\/(.+)$/.exec(u.pathname))) {
    const path = decodeURIComponent(m[1]);
    if (req.method === 'GET') {
      const ref = u.searchParams.get('ref');
      if (path === 'content/pages') return send(200, [...files.keys()].filter((p) => /^content\/pages\/[^/]+$/.test(p)).map((p) => ({ name: p.split('/').pop(), path: p, type: 'file' })));
      if (ref && /^[0-9a-f]{40}$/.test(ref)) { const c = commits.find((x) => x.sha === ref && x.path === path); return c ? send(200, { sha: c.sha, content: c.b64, encoding: 'base64' }) : send(404, { message: 'Not Found' }); }
      const f = files.get(path); return f ? send(200, { sha: f.sha, content: f.b64, encoding: 'base64', size: 1 }) : send(404, { message: 'Not Found' });
    }
    if (req.method === 'PUT') {
      const b = JSON.parse(body), f = files.get(path);
      if (f && b.sha !== f.sha) return send(409, { message: 'sha mismatch' });
      if (!f && b.sha) return send(422, { message: 'no such file' });
      const s = sha(path); files.set(path, { sha: s, b64: b.content });
      commits.unshift({ sha: s, path, message: b.message, author: b.author && b.author.name, authorEmail: b.author && b.author.email, b64: b.content });
      return send(200, { content: { sha: s } });
    }
  }
  if (u.pathname === '/repos/o/r/commits') { const p = u.searchParams.get('path'); return send(200, commits.filter((c) => c.path === p).map((c) => ({ sha: c.sha, commit: { message: c.message, author: { name: c.author, date: '2026-12-01T00:00:00Z' } } }))); }
  if (u.pathname === '/repos/o/r/actions/runs') return send(200, { workflow_runs: [{ name: 'Build site', status: 'completed', conclusion: 'success', updated_at: 'now' }] });
  send(404, { message: 'Not Found' });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;

/* ---------- local Cloudflare */
const SITE = 'https://ywamsfbayarea.org';
const mfOpts = (bindings) => ({ modules: true, modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }], scriptPath: 'src/index.js', compatibilityDate: '2024-11-01', d1Databases: ['DB'], bindings });
const mf = new Miniflare(mfOpts({ REPO: 'o/r', BRANCH: 'main', ALLOWED_ORIGINS: SITE + ',https://www.ywamsfbayarea.org,http://localhost:8000', ADMIN_URL: SITE + '/admin/', SITE_URL: SITE + '/', GITHUB_API: base, RESEND_API: base + '/emails', GITHUB_TOKEN: 'TEST-GH-TOKEN', RESEND_KEY: 'TEST-RESEND', SETUP_KEY: 'setup-key-123456', MAIL_FROM: 'YWAM SF Bay Area website <forms@ywamsfbayarea.org>' }));
async function schema(m) { const db = await m.getD1Database('DB'); for (const stmt of fs.readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(stmt).run(); return db; }
const db = await schema(mf);

async function call(method, path, body, token, origin = SITE, m = mf, ip = '203.0.113.1') {
  const h = { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip };
  if (origin) h.Origin = origin;
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await m.dispatchFetch('https://svc.test' + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, ...d };
}
const linkFrom = (mail, kind) => new RegExp('#' + kind + '=([A-Za-z0-9_-]+)').exec(mail.text)[1];
const fileJson = (p) => JSON.parse(Buffer.from(files.get(p).b64, 'base64').toString());
const pageText = (p, edit) => { const d = fileJson(p); edit(d); return JSON.stringify(d, null, 2); };
let n = 0; const ok = (name) => console.log('  ✓ ' + name, ++n && '');

/* ---------- tests */
let r = await call('GET', '/health'); assert.equal(r.setup, true); assert.equal(r.secrets.GITHUB_TOKEN, true); ok('fresh service asks for setup and says which secrets are set');
r = await call('POST', '/setup', { setup_key: 'nope', email: 'pat@example.org', name: 'Pat', password: 'correct horse 1' }); assert.equal(r.status, 403); ok('setup refuses a wrong setup key');
r = await call('POST', '/setup', { setup_key: 'setup-key-123456', email: 'Pat@Example.org', name: 'Pat', password: 'short' }); assert.equal(r.status, 400); ok('setup refuses a short password');
r = await call('POST', '/setup', { setup_key: ' setup-key-123456 ', email: 'Pat@Example.org', name: 'Pat', password: 'correct horse 1' }); assert.equal(r.user.role, 'admin'); const admin = r.token; ok('first administrator created');
r = await call('POST', '/setup', { setup_key: 'setup-key-123456', email: 'x@example.org', name: 'X', password: 'correct horse 1' }); assert.equal(r.status, 403); ok('setup can’t run twice');
r = await call('GET', '/health', null, null, 'https://evil.example'); assert.equal(r.status, 403); ok('other websites are refused (CORS)');
for (const o of ['https://www.ywamsfbayarea.org', 'http://localhost:8000']) { r = await call('GET', '/health', null, null, o); assert.equal(r.ok, true, o); }
ok('www and localhost:8000 are allowed');
r = await call('GET', '/health', null, null, 'https://example.org'); assert.equal(r.status, 403); ok('another website can’t use this service');

r = await call('POST', '/auth/login', { email: 'pat@example.org', password: 'wrong password' }); assert.equal(r.status, 401); ok('wrong password refused');
r = await call('POST', '/auth/login', { email: 'PAT@example.org', password: 'correct horse 1' }); assert.ok(r.token); ok('sign in (email is not case-sensitive)');
r = await call('GET', '/me'); assert.equal(r.status, 401); ok('no token → signed out');

// invites
r = await call('POST', '/users', { email: 'robin@example.org', name: 'Robin', role: 'editor' }, admin); assert.equal(r.user.active, false);
let mail = mails.at(-1); assert.deepEqual(mail.to, ['robin@example.org']); assert.match(mail.subject, /YWAM SF Bay Area/); assert.equal(mail.from, 'YWAM SF Bay Area website <forms@ywamsfbayarea.org>');
assert.match(mail.text, /https:\/\/ywamsfbayarea\.org\/admin\/#invite=/); const inv = linkFrom(mail, 'invite'); ok('administrator invites an editor by email (link to ywamsfbayarea.org/admin/)');
r = await call('POST', '/auth/invite-info', { token: inv }); assert.equal(r.roleName, 'Editor'); ok('invite link shows who it’s for');
r = await call('POST', '/auth/accept', { token: inv, password: 'robin password 1' }); const editor = r.token; assert.equal(r.user.role, 'editor'); ok('editor accepts and is signed in');
r = await call('POST', '/auth/accept', { token: inv, password: 'robin password 2' }); assert.equal(r.status, 400); ok('invite link works only once');
await call('POST', '/users', { email: 'sam@example.org', name: 'Sam', role: 'contributor' }, admin);
r = await call('POST', '/auth/accept', { token: linkFrom(mails.at(-1), 'invite'), password: 'sam password 1' }); const contrib = r.token; ok('contributor joins');
r = await call('POST', '/users', { email: 'x@example.org', name: 'X', role: 'admin' }, editor); assert.equal(r.status, 403); ok('editors can’t add administrators');
r = await call('POST', '/users', { email: 'x2@example.org', name: 'X2', role: 'editor' }, editor); assert.equal(r.status, 403); ok('editors can’t add editors');
r = await call('POST', '/users', { email: 'helper@example.org', name: 'Helper', role: 'contributor' }, editor); assert.equal(r.user.role, 'contributor'); ok('editors can invite contributors');
{ const list = (await call('GET', '/users', null, editor)).users; const helper = list.find((x) => x.email === 'helper@example.org'), patU = list.find((x) => x.email === 'pat@example.org');
  r = await call('PATCH', `/users/${helper.id}`, { role: 'editor' }, editor); assert.equal(r.status, 403); ok('editors can’t promote a contributor');
  r = await call('PATCH', `/users/${patU.id}`, { disabled: true }, editor); assert.equal(r.status, 403); ok('editors can’t turn off an administrator');
  r = await call('PATCH', `/users/${helper.id}`, { disabled: true }, editor); assert.equal(r.user.disabled, true); ok('editors can turn off a contributor');
  r = await call('DELETE', `/users/${helper.id}`, null, editor); assert.equal(r.status, 403); ok('only administrators remove people'); }
r = await call('POST', '/users', { email: 'robin@example.org', name: 'R2', role: 'editor' }, admin); assert.equal(r.status, 409); ok('no duplicate accounts');

// the list of pages
r = await call('GET', '/pages'); assert.equal(r.status, 401); ok('the page list needs a sign-in');
r = await call('GET', '/pages', null, contrib);
assert.deepEqual(r.pages.map((p) => p.name), ['home', 'donate', 'east-bay--berkeley']);
assert.deepEqual(r.pages[2], { name: 'east-bay--berkeley', file: 'pages/east-bay--berkeley.json', path: '/east-bay/berkeley/', title: 'Berkeley', type: 'post' }); ok('page list comes from the repo, with titles and addresses (one GraphQL request)');
graphqlDown = true; r = await call('GET', '/pages', null, admin); graphqlDown = false;
assert.equal(r.pages.length, 3); assert.equal(r.pages[2].path, '/east-bay/berkeley/'); assert.equal(r.pages[2].title, ''); ok('if GraphQL isn’t allowed, the list falls back to file names');

// publishing
const HOME = 'content/pages/home.json', BERK = 'content/pages/east-bay--berkeley.json', SET = 'content/settings.json';
r = await call('PUT', '/content', { path: HOME, content: pageText(HOME, (d) => { d.sections[0].items[0].html = '<h1>Welcome home</h1>'; }), summary: 'Page: Home', base_sha: files.get(HOME).sha }, admin);
assert.equal(r.published, true); assert.match(commits[0].message, /^Page: Home: updated by Pat \(site admin\)$/); assert.equal(commits[0].authorEmail, 'site-admin@ywamsfbayarea.org'); ok('administrator publishes a page; people’s own emails never go to GitHub');
r = await call('PUT', '/content', { path: HOME, content: pageText(HOME, () => {}), summary: 'x', base_sha: 'stale' }, admin); assert.equal(r.status, 409); ok('stale edit is refused instead of overwriting someone else');
const before = mails.length;
r = await call('PUT', '/content', { path: BERK, content: pageText(BERK, (d) => { d.title = 'Berkeley campus'; }), summary: 'Page: Berkeley' }, editor); assert.equal(r.published, true);
assert.ok(mails.slice(before).some((m) => m.to.includes('pat@example.org') && /Published: Page: Berkeley/.test(m.subject))); ok('editor publishes page content without approval; administrators are emailed');
r = await call('PUT', '/content', { path: BERK, content: pageText(BERK, (d) => { d.sections[0].items[1].html = '<script>alert(1)</script>'; }), summary: 'Page: Berkeley' }, editor); assert.equal(r.published, false); assert.match(r.reviewers, /administrator/); ok('editor changing embedded code waits for an administrator');
r = await call('PUT', '/content', { path: 'content/pages/new-page.json', content: JSON.stringify(page('/new-page/', 'New', [])), summary: 'New page' }, editor); assert.equal(r.published, false); assert.match(r.reviewers, /administrator/); ok('editor adding a new page waits for an administrator');
r = await call('PUT', '/content', { path: SET, content: pageText(SET, (d) => { d.tagline = 'Changed'; }), summary: 'Menu & footer' }, editor); assert.equal(r.published, false); assert.match(r.reviewers, /administrator/); ok('editor’s change to the menu/footer/settings waits for an administrator');
for (const bad of ['admin/keys.json', 'content/../admin/keys.json', 'content/pages/../settings.json', 'content/pages/Home.json', 'content/pages/-x.json', 'content/pages/a/b.json', 'content/pages/x.json.bak', 'content/blog/x.json', 'content/comments.json', 'content/other.json', '.github/workflows/build.yml', 'content/Settings.JSON', 'service/src/index.js']) {
  r = await call('PUT', '/content', { path: bad, content: '{"sections":[]}' }, admin); assert.equal(r.status, 400, bad);
  r = await call('GET', '/content?path=' + encodeURIComponent(bad), null, admin); assert.equal(r.status, 400, bad);
}
ok('only settings.json and content/pages/<name>.json can be read or changed (not keys, workflows, code or other folders)');
r = await call('PUT', '/content', { path: HOME, content: '{not json' }, admin); assert.equal(r.status, 400);
r = await call('PUT', '/content', { path: HOME, content: '{"title":"No sections"}' }, admin); assert.equal(r.status, 400); ok('broken content is refused');
r = await call('PUT', '/content', { path: BERK, content: pageText(BERK, (d) => { d.path = '/admin/'; }), summary: 'Page: Berkeley' }, admin); assert.equal(r.status, 400); ok('a page can’t be given another address (even by an administrator)');
r = await call('PUT', '/content', { path: BERK, content: pageText(BERK, (d) => { d.type = 'evil" onload="x'; }), summary: 'Page: Berkeley' }, admin); assert.equal(r.status, 400); ok('unknown page types are refused');
r = await call('PUT', '/content', { path: BERK, content: pageText(BERK, (d) => { d.hidden = true; }), summary: 'Page: Berkeley' }, editor); assert.equal(r.published, false); assert.match(r.reviewers, /administrator/); ok('an editor hiding a page waits for an administrator');

// contributor → editor approval (page content)
const m0 = mails.length;
r = await call('PUT', '/content', { path: 'content/pages/donate.json', content: pageText('content/pages/donate.json', (d) => { d.sections[0].items[0].text = 'Give today'; }), summary: 'Page: Donate' }, contrib); assert.equal(r.published, false); assert.match(r.reviewers, /editor/);
assert.ok(mails.slice(m0).some((m) => m.to.includes('robin@example.org') && /Waiting for your approval/.test(m.subject))); ok('contributor’s page change waits; editors are emailed');
r = await call('GET', '/content?path=content/pages/donate.json', null, contrib); assert.ok(r.pending); ok('contributor sees their own waiting version');
r = await call('GET', '/changes', null, editor); const pc = r.changes.find((c) => c.path === 'content/pages/donate.json' && c.status === 'pending'); assert.ok(pc); ok('editor sees it in the approval queue');
assert.ok(!r.changes.some((c) => c.path === SET && c.status === 'pending')); ok('editors don’t see settings changes in their queue');
r = await call('POST', `/changes/${pc.id}/approve`, {}, editor); assert.equal(r.ok, true); assert.match(commits[0].message, /updated by Sam, approved by Robin/);
assert.equal(fileJson('content/pages/donate.json').sections[0].items[0].text, 'Give today');
assert.match(mails.at(-1).subject, /^Approved/); assert.deepEqual(mails.at(-1).to, ['sam@example.org']); ok('editor approves; it goes live credited to both; contributor is emailed');
r = await call('PUT', '/content', { path: BERK, content: pageText(BERK, (d) => { d.sections[0].items[1].html = '<iframe></iframe>'; }), summary: 'Page: Berkeley' }, contrib); assert.match(r.reviewers, /administrator/);
r = await call('GET', '/changes', null, editor); assert.ok(!r.changes.some((c) => c.id === r.change && c.status === 'pending')); ok('a contributor’s code change goes to administrators only');

// contributor → admin approval (settings), send back, resubmit, conflict
r = await call('PUT', '/content', { path: SET, content: pageText(SET, (d) => { d.footer_note = 'Hi'; }), summary: 'Menu & footer' }, contrib); const cid = r.change;
r = await call('POST', `/changes/${cid}/approve`, {}, editor); assert.equal(r.status, 403); ok('editors can’t approve settings (administrators only)');
r = await call('POST', `/changes/${cid}/send-back`, { note: '' }, admin); assert.equal(r.status, 400); ok('sending back needs a note');
r = await call('POST', `/changes/${cid}/send-back`, { note: 'Please add the year.' }, admin); assert.equal(r.ok, true); assert.match(mails.at(-1).text, /Please add the year/); ok('administrator sends it back; contributor gets the note by email');
r = await call('GET', '/me', null, contrib); assert.equal(r.waiting.sent_back, 1); ok('contributor’s home page shows it was sent back');
r = await call('PUT', '/content', { path: SET, content: pageText(SET, (d) => { d.footer_note = 'Hi, 2026'; }), summary: 'Menu & footer' }, contrib); assert.equal(r.change, cid); ok('resubmitting reuses the same change');
await call('PUT', '/content', { path: SET, content: pageText(SET, (d) => { d.tagline = 'Admin edit'; }), summary: 'Settings' }, admin);
r = await call('POST', `/changes/${cid}/approve`, {}, admin); assert.equal(r.status, 409); ok('approving warns if the file changed since it was submitted');
r = await call('POST', `/changes/${cid}/approve`, { force: true }, admin); assert.equal(r.ok, true); assert.equal(fileJson(SET).footer_note, 'Hi, 2026'); ok('… and can be approved anyway');
r = await call('GET', '/me', null, admin); assert.ok(r.waiting.changes >= 3); ok('administrator’s home page counts what’s waiting');

// photos
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5bd0000000049454e44ae426082', 'hex').toString('base64');
r = await call('POST', '/upload', { name: 'Team Photo.PNG', data: png }, contrib); assert.equal(r.path, 'uploads/team-photo.png'); assert.ok(files.has('content/uploads/team-photo.png')); ok('photo upload goes to content/uploads/ (name cleaned up)');
r = await call('POST', '/upload', { name: 'evil.png', data: Buffer.from('<svg onload=alert(1)>').toString('base64') }, contrib); assert.equal(r.status, 400); ok('a non-photo pretending to be a photo is refused');
r = await call('POST', '/upload', { name: 'x.svg', data: png }, admin); assert.equal(r.status, 400);
r = await call('POST', '/upload', { name: '../pages/x.png', data: png }, admin); assert.ok(!r.path || /^uploads\/[a-z0-9]/.test(r.path)); assert.ok(![...files.keys()].some((k) => /^content\/pages\/.*png$/.test(k))); ok('only JPG, PNG, WebP, and only into content/uploads/');
r = await call('POST', '/upload', { name: 'logo.png', data: png }, admin); assert.equal(r.status, 409); ok('an existing photo is never overwritten');

// forgot password
const m1 = mails.length;
r = await call('POST', '/auth/forgot', { email: 'nobody@example.org' }); assert.equal(r.ok, true); assert.equal(mails.length, m1); ok('unknown email: same answer, no email (doesn’t reveal who has access)');
r = await call('POST', '/auth/forgot', { email: 'robin@example.org' }); const rt = linkFrom(mails.at(-1), 'reset'); ok('“Forgot password?” emails a reset link');
r = await call('POST', '/auth/reset', { token: rt, password: 'brand new pass 9' }); assert.ok(r.token); ok('new password set from the link');
r = await call('GET', '/me', null, editor); assert.equal(r.status, 401); ok('resetting signs out old sessions');
r = await call('POST', '/auth/login', { email: 'robin@example.org', password: 'robin password 1' }); assert.equal(r.status, 401);
r = await call('POST', '/auth/login', { email: 'robin@example.org', password: 'brand new pass 9' }); const editor2 = r.token; assert.ok(editor2); ok('old password stops working, new one works');
r = await call('POST', '/auth/reset', { token: rt, password: 'another pass 99' }); assert.equal(r.status, 400); ok('reset link works only once');

// lockout
for (let i = 0; i < 8; i++) await call('POST', '/auth/login', { email: 'sam@example.org', password: 'nope nope nope' });
r = await call('POST', '/auth/login', { email: 'sam@example.org', password: 'sam password 1' }); assert.equal(r.status, 429); ok('8 wrong passwords lock the account for 15 minutes');

// history
r = await call('GET', '/history?path=' + HOME, null, editor2); assert.ok(r.versions.length >= 2); ok('history lists past versions');
const seedSha = r.versions.at(-1).sha;
r = await call('GET', '/history?path=' + HOME + '&sha=' + seedSha, null, editor2); assert.match(r.content, /Welcome/); ok('an old version can be read');
r = await call('POST', '/history/restore', { path: HOME, sha: seedSha }, editor2); assert.equal(r.status, 403); ok('only administrators can undo to an old version');
r = await call('POST', '/history/restore', { path: HOME, sha: seedSha }, admin); assert.equal(fileJson(HOME).sections[0].items[0].html, '<h1>Welcome</h1>'); ok('administrator restores an old version in one click');
r = await call('GET', '/build?since=' + new Date().toISOString(), null, editor2); assert.ok(r.build); ok('“is it live yet?” check works');

// people management
const users = (await call('GET', '/users', null, admin)).users; const patId = users.find((u) => u.email === 'pat@example.org').id, samId = users.find((u) => u.email === 'sam@example.org').id;
r = await call('PATCH', `/users/${patId}`, { role: 'editor' }, admin); assert.equal(r.status, 400); ok('the last administrator can’t be demoted');
r = await call('DELETE', `/users/${patId}`, null, admin); assert.equal(r.status, 400); ok('administrators can’t remove themselves');
r = await call('PATCH', `/users/${samId}`, { disabled: true }, admin); assert.equal(r.user.disabled, true);
r = await call('POST', '/auth/login', { email: 'sam@example.org', password: 'sam password 1' }); assert.equal(r.status, 401); ok('turning someone off blocks sign-in');
r = await call('GET', '/audit', null, admin); assert.ok(r.entries.some((e) => e.action === 'approved')); ok('audit log records who did what');
r = await call('GET', '/audit', null, editor2); assert.equal(r.status, 403); ok('only administrators see the audit log');

// website forms
const SECRET = 'my secret message 7f3a';
const form = (fields, extra) => Object.assign({ form: 'Contact us', page: '/east-bay/berkeley/', fields }, extra || {});
let mc = mails.length;
r = await call('POST', '/form', form({ Name: 'Jo Visitor', Email: 'Jo@Example.org', Subject: 'Hello', Message: SECRET + '\nsecond line' }), null, SITE, mf, '198.51.100.7');
assert.equal(r.ok, true); mail = mails.at(-1); assert.equal(mails.length, mc + 1);
assert.deepEqual(mail.to, ['team@example.org']); assert.equal(mail.reply_to, 'jo@example.org'); assert.equal(mail.from, 'YWAM SF Bay Area website <forms@ywamsfbayarea.org>');
assert.match(mail.subject, /Contact us – Jo Visitor/); assert.match(mail.text, /https:\/\/ywamsfbayarea\.org\/east-bay\/berkeley\//); assert.match(mail.text, /Message:\nmy secret message 7f3a\nsecond line/); ok('a form is emailed to settings.json form_email, reply-to the visitor');
mc = mails.length;
r = await call('POST', '/form', form({ Name: 'Bot', Message: 'buy now' }, { website: 'http://spam.example' }), null, SITE, mf, '198.51.100.8'); assert.equal(r.status, 200); assert.equal(mails.length, mc); ok('robots (hidden “website” field filled) are dropped quietly');
r = await call('POST', '/form', form({ Name: 'Jo', Message: 'hi' }), null, 'https://evil.example', mf, '198.51.100.9'); assert.equal(r.status, 403);
r = await call('POST', '/form', form({ Name: 'Jo', Message: 'hi' }), null, null, mf, '198.51.100.9'); assert.equal(r.status, 403); assert.equal(mails.length, mc); ok('forms are only taken from the website’s own pages (CORS)');
const many = {}; for (let i = 0; i < 31; i++) many['F' + i] = 'x';
r = await call('POST', '/form', form(many), null, SITE, mf, '198.51.100.10'); assert.equal(r.status, 413); ok('more than 30 fields refused');
r = await call('POST', '/form', form({ Message: 'x'.repeat(5001) }), null, SITE, mf, '198.51.100.10'); assert.equal(r.status, 413);
r = await call('POST', '/form', form({ Message: 'x'.repeat(5000) }), null, SITE, mf, '198.51.100.10'); assert.equal(r.ok, true); ok('answers are limited to 5,000 characters');
r = await call('POST', '/form', form({ Message: { nested: 1 } }), null, SITE, mf, '198.51.100.10'); assert.equal(r.status, 400);
r = await call('POST', '/form', form({ Name: '', Message: '  ' }), null, SITE, mf, '198.51.100.10'); assert.equal(r.status, 400);
r = await call('POST', '/form', { form: 'x', fields: 'hello' }, null, SITE, mf, '198.51.100.10'); assert.equal(r.status, 400); ok('empty or malformed forms refused');
r = await call('POST', '/form', form({ Interests: ['Youth', 'Sports'], 'Email address': 'not-an-email' }), null, SITE, mf, '198.51.100.11'); assert.equal(r.ok, true); assert.match(mails.at(-1).text, /Interests: Youth, Sports/); assert.equal(mails.at(-1).reply_to, undefined); ok('checkbox lists are joined; no reply-to without a valid email');
r = await call('POST', '/form', form({ Name: 'Jo\r\nBcc: x@evil.example', Message: 'x' }), null, SITE, mf, '198.51.100.12'); assert.ok(!/[\r\n]/.test(mails.at(-1).subject)); ok('no line breaks in the subject');
for (let i = 0; i < 5; i++) r = await call('POST', '/form', form({ Message: 'again ' + i }), null, SITE, mf, '198.51.100.20');
assert.equal(r.ok, true); r = await call('POST', '/form', form({ Message: 'sixth' }), null, SITE, mf, '198.51.100.20'); assert.equal(r.status, 429);
r = await call('POST', '/form', form({ Message: 'other visitor' }), null, SITE, mf, '198.51.100.21'); assert.equal(r.ok, true); ok('5 messages per visitor per 10 minutes');
mailDown = true; r = await call('POST', '/form', form({ Message: 'x' }), null, SITE, mf, '198.51.100.22'); mailDown = false; assert.equal(r.status, 502); ok('if email fails, the visitor is told (not a false “thank you”)');
{
  const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all()).results.map((t) => t.name);
  for (const t of tables) { const rows = (await db.prepare(`SELECT * FROM ${t}`).all()).results; assert.ok(!JSON.stringify(rows).includes(SECRET) && !JSON.stringify(rows).toLowerCase().includes('jo@example.org'), t); }
  const hit = (await db.prepare('SELECT * FROM form_hits LIMIT 1').first()); assert.deepEqual(Object.keys(hit).sort(), ['created', 'ip_hash']); assert.ok(!/198\.51/.test(hit.ip_hash));
  ok('form messages are never stored: only a hashed visitor key and a time');
}
{
  // No form_email in settings.json: forms go to the FORM_TO secret.
  const mf2 = new Miniflare(mfOpts({ REPO: 'o/r-empty', BRANCH: 'main', ALLOWED_ORIGINS: SITE, SITE_URL: SITE + '/', GITHUB_API: base, RESEND_API: base + '/emails', GITHUB_TOKEN: 'TEST-GH-TOKEN', RESEND_KEY: 'k', SETUP_KEY: 'k', FORM_TO: 'office@example.org' }));
  await schema(mf2);
  r = await call('POST', '/form', form({ Email: 'a@example.org', Message: 'hi' }), null, SITE, mf2); assert.equal(r.ok, true); assert.deepEqual(mails.at(-1).to, ['office@example.org']); ok('without form_email, forms go to FORM_TO');
  r = await call('GET', '/health', null, null, SITE, mf2); assert.deepEqual(r.forms, { email: true, FORM_TO: true }); await mf2.dispose();
  const mf3 = new Miniflare(mfOpts({ REPO: 'o/r-empty', ALLOWED_ORIGINS: SITE, GITHUB_API: base, RESEND_API: base + '/emails', GITHUB_TOKEN: 'TEST-GH-TOKEN', RESEND_KEY: 'k', SETUP_KEY: 'k' }));
  await schema(mf3);
  mc = mails.length; r = await call('POST', '/form', form({ Message: 'hi' }), null, SITE, mf3); assert.equal(r.status, 503); assert.equal(mails.length, mc); ok('no address anywhere: the visitor is asked to email instead');
  await mf3.dispose();
}

console.log(`\n${n} checks passed`);
await mf.dispose(); server.close();
