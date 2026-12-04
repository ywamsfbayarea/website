// Local admin service for trying the admin page on your own computer, with the real content/ files and a pretend GitHub
// and mailbox (nothing leaves this computer). From service/:  node test/dev.mjs
// Then, from the folder with the built site (it must contain admin/):  python3 -m http.server 8000
// and open http://localhost:8000/admin/ with the admin-service meta set to http://127.0.0.1:8787 in that local copy
// (and http://127.0.0.1:8787 added to its connect-src). The setup key is "local-setup-key". Emails: http://127.0.0.1:8788/_mails
import { Miniflare } from 'miniflare';
import http from 'node:http'; import fs from 'node:fs'; import crypto from 'node:crypto';
const REPO = '..';  // run from service/
const files = new Map(), commits = [], mails = [];
const sha = () => crypto.randomBytes(20).toString('hex');
function load(rel) { const b = fs.readFileSync(REPO + '/' + rel).toString('base64'), s = sha(); files.set(rel, { sha: s, b64: b }); commits.push({ sha: s, path: rel, message: 'Earlier version', author: 'Import', b64: b }); }
if (fs.existsSync(REPO + '/content/settings.json')) load('content/settings.json');
for (const f of (fs.existsSync(REPO + '/content/pages') ? fs.readdirSync(REPO + '/content/pages') : [])) if (f.endsWith('.json')) load('content/pages/' + f);
const pageEntries = () => [...files.keys()].filter((p) => /^content\/pages\/[^/]+\.json$/.test(p));
const server = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const send = (st, o) => { res.writeHead(st, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end(JSON.stringify(o)); };
  const u = new URL(req.url, 'http://x'); let m;
  if (u.pathname === '/emails') { mails.push(JSON.parse(body)); return send(200, {}); }
  if (u.pathname === '/_mails') return send(200, mails);
  if (u.pathname === '/graphql') return send(200, { data: { repository: { object: { entries: pageEntries().map((p) => ({ name: p.split('/').pop(), type: 'blob', object: { text: Buffer.from(files.get(p).b64, 'base64').toString() } })) } } } });
  if ((m = /^\/repos\/o\/r\/contents\/(.+)$/.exec(u.pathname))) {
    const path = decodeURIComponent(m[1]), ref = u.searchParams.get('ref');
    if (req.method === 'GET') {
      if (path === 'content/pages') return send(200, pageEntries().map((p) => ({ name: p.split('/').pop(), path: p, type: 'file' })));
      if (ref && ref.length === 40) { const c = commits.find((x) => x.sha === ref && x.path === path); return c ? send(200, { sha: c.sha, content: c.b64, encoding: 'base64' }) : send(404, { message: 'Not Found' }); }
      const f = files.get(path); return f ? send(200, { sha: f.sha, content: f.b64, encoding: 'base64' }) : send(404, { message: 'Not Found' });
    }
    const b = JSON.parse(body), f = files.get(path); if (f && b.sha !== f.sha) return send(409, { message: 'conflict' });
    const s = sha(); files.set(path, { sha: s, b64: b.content }); commits.unshift({ sha: s, path, message: b.message, author: b.author && b.author.name, b64: b.content }); return send(200, { content: { sha: s } });
  }
  if (u.pathname === '/repos/o/r/commits') { const p = u.searchParams.get('path'); return send(200, commits.filter((c) => c.path === p).map((c) => ({ sha: c.sha, commit: { message: c.message, author: { name: c.author, date: new Date().toISOString() } } }))); }
  if (u.pathname === '/repos/o/r/actions/runs') return send(200, { workflow_runs: [{ name: 'Build site', status: 'completed', conclusion: 'success', updated_at: new Date().toISOString() }] });
  send(404, {});
});
server.listen(8788, '127.0.0.1');
const mf = new Miniflare({ modules: true, modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }], scriptPath: 'src/index.js', compatibilityDate: '2024-11-01', d1Databases: ['DB'], port: 8787, host: '127.0.0.1',
  bindings: { REPO: 'o/r', BRANCH: 'main', ALLOWED_ORIGINS: 'http://localhost:8000,http://127.0.0.1:8000', ADMIN_URL: 'http://localhost:8000/admin/', SITE_URL: 'http://localhost:8000/', GITHUB_API: 'http://127.0.0.1:8788', RESEND_API: 'http://127.0.0.1:8788/emails', GITHUB_TOKEN: 't', RESEND_KEY: 'k', SETUP_KEY: 'local-setup-key' } });
await mf.ready;
const db = await mf.getD1Database('DB');
for (const s of fs.readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
console.log('service ready on http://127.0.0.1:8787 (setup key: local-setup-key)');
