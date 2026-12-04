# YWAM SF Bay Area admin service: setup guide

This small service sits between the website admin page (https://ywamsfbayarea.org/admin/) and GitHub. It holds the only
GitHub key, keeps everyone's sign-in (email + password, invites and "Forgot password?" by email), enforces the three
levels (administrator, editor, contributor), sends the notification emails, and delivers the website's contact and
sign-up forms to your inbox. It runs free on Cloudflare Workers; emails go through Resend (free tier).

Everything below is done in the Cloudflare, Resend and GitHub websites and at your domain's DNS provider. No programs
to install. Allow about 30 minutes, plus up to an hour for the email check. **Never paste any key into a chat or an
email**: each key goes only into the box named here.

Until this is done, the admin page works in "key mode": the person who looks after the site sets it up once with a
GitHub key (the admin page explains how), and every editor signs in with a name and password.

## 1. Cloudflare account

1. Sign up at https://dash.cloudflare.com/sign-up (a shared YWAM SF Bay Area email is best long-term; a personal one is
   fine to start, and more members can be added later under Manage account → Members). Turn on two-factor sign-in
   (My Profile → Authentication).
2. Open **Workers & Pages** once. If it asks you to choose a `workers.dev` subdomain, pick one (for example `ywamsfbayarea`).
3. Copy your **Account ID** (Workers & Pages overview, right-hand side, or the ⋯ menu next to the account name).

## 2. Let GitHub deploy the service

1. Cloudflare → My Profile → **API Tokens → Create Token** → template **Edit Cloudflare Workers** → Use template.
   Under Permissions press **+ Add more** and add **Account · D1 · Edit**. Account Resources: your account.
   Zone Resources: All zones (the template needs it; the site doesn't use any zone). Continue → Create Token → copy it.
2. GitHub → the `ywamsfbayarea/website` repository → **Settings → Secrets and variables → Actions → New repository secret**:
   - `CLOUDFLARE_API_TOKEN`: the token from step 1.
   - `CLOUDFLARE_ACCOUNT_ID`: the Account ID.
3. GitHub → **Actions → Deploy admin service → Run workflow**. It runs the tests, creates the database and the tables,
   deploys the service and shows its address (like `https://ywamsfbayarea-admin.ywamsfbayarea.workers.dev`). Later
   changes to `service/` deploy themselves.

## 3. The service's secrets (Cloudflare dashboard)

Easiest: GitHub → the `website` repository → **Settings → Secrets and variables → Actions → New repository secret**, then
**Actions → Deploy admin service → Run workflow**, which copies them to Cloudflare as encrypted secrets. Use these names
(the GitHub key is called `ADMIN_GITHUB_TOKEN` there, because GitHub reserves names starting with `GITHUB_`).
Or in Cloudflare: Workers & Pages → **ywamsfbayarea-admin → Settings → Variables and Secrets → Add**, type **Secret**:

- `SETUP_KEY`: make up a long phrase (five or more random words). You'll type it once, at first sign-in.
- `GITHUB_TOKEN`: on github.com, signed in as an owner of the `ywamsfbayarea` organization: Settings → Developer
  settings → Personal access tokens → **Fine-grained tokens → Generate new token**. Name "YWAM SF Bay Area admin
  service", Resource owner **ywamsfbayarea**, expiry 1 year, Repository access **Only select repositories → website**,
  Permissions **Contents: Read and write** and **Actions: Read-only**. Generate, copy, paste it straight into this box.
  Put a reminder in your calendar 11 months from now to replace it.
- `RESEND_KEY`: from step 4 below (add it when email is ready; until then the admin shows invitation links to copy,
  and the website's forms ask visitors to email instead).
- `FORM_TO` (optional): an email address for the website's forms, used only when **Admin → Settings → Form emails** is
  empty. Several addresses can be separated with commas.

Deploying again never removes these secrets.

## 4. Email (Resend)

1. Sign up at https://resend.com → **Domains → Add domain** → `ywamsfbayarea.org`.
2. Resend shows three or four DNS records (on `send.ywamsfbayarea.org` and `resend._domainkey`).
   They don't touch your existing email records (MX), so email to your current addresses keeps working.
3. At your domain's DNS provider (GoDaddy: My Products → ywamsfbayarea.org → **DNS**) → **Add record** for each one,
   copying the type, name and value exactly. Back in Resend press **Verify** (it can take up to an hour).
4. Resend → **API Keys → Create API key**, permission "Sending access", domain `ywamsfbayarea.org`.
   Copy it and paste it into the Worker's `RESEND_KEY` secret (step 3).

Emails come from `forms@ywamsfbayarea.org` (the `MAIL_FROM` setting in `wrangler.toml`). Nobody needs to read that
mailbox: form emails have the visitor's address as "reply-to", so pressing Reply answers them.

## 5. Switch the admin page over

Tell Claude (or whoever looks after the site) the service's address from step 2.3. It isn't secret. They'll
set it in `admin/index.html` (the `admin-service` meta tag and the `connect-src` line), and give the website's forms
the address `<service address>/form`, then publish.

## 6. First sign-in

1. Open https://ywamsfbayarea.org/admin/. It shows **Create the first administrator**.
2. Enter the `SETUP_KEY` phrase, your email, your name and a password. You're signed in, and the tour starts.
3. **People → Invite someone** for everyone else. They get an email to choose their own password.
4. If the admin was used in key mode before, delete that old GitHub key (GitHub → Fine-grained tokens), and ask
   whoever looks after the site to remove `admin/keys.json`.

## Day to day

- **Forgot password:** "Forgot password?" on the sign-in screen emails a reset link (valid 2 hours).
- **Someone leaves:** People → Turn off.
- **Where form emails go:** Admin → Settings → Form emails (an administrator changes it).
- **The GitHub key expires** (yearly): make a new one as in step 3 and replace the `GITHUB_TOKEN` secret.
  Nobody needs to be re-added.
- **Updating the service code:** push to `service/`; the Deploy admin service Action tests and deploys it and updates the tables.

## For developers

- `npm install`, then `node test/run.mjs` (from `service/`) runs the end-to-end checks locally with a fake
  GitHub and mailbox. The deploy workflow runs them before every deploy.
- `node test/dev.mjs` runs the service on http://127.0.0.1:8787 with the real `content/`, for trying the admin
  page locally (set its `admin-service` meta to that address in a local copy). Allowed page origin: http://localhost:8000.
- Files the admin may change: `content/settings.json`, `content/pages/<name>.json` (`[a-z0-9][a-z0-9-]{0,120}`) and new
  photos in `content/uploads/` (JPG, PNG, WebP; never overwritten). See `policy()` in `src/index.js`.
- Levels: editors publish and approve page files (`EDITOR_FILES`); `settings.json`, new pages and any change to an
  embedded code block (`{"t": "code"}`) need an administrator (`adminOnly()`); contributors' changes wait for approval.
- `GET /pages` lists `content/pages/` with each page's title, address and type (one GraphQL request; falls back to the
  file names).
- `POST /form` (public, CORS limited to `ALLOWED_ORIGINS`): JSON `{form, page, fields: {label: value}, website}`.
  `website` is a hidden honeypot: if filled, the message is dropped quietly. Up to 30 fields, 5,000 characters each,
  5 messages per visitor per 10 minutes. Emailed to settings.json `form_email` (cached 5 minutes) or `FORM_TO`, with
  reply-to set to the visitor's email field. Answers `{ok: true, message}` or `{error}` with status 400/403/413/429/502/503.
  Nothing from the message is stored; the rate limit keeps a salted hash of the visitor's IP and a time, for an hour.
- `BUILD_WORKFLOW` in `wrangler.toml` must match the name of the workflow that builds the site, so the admin can say
  when a change is live.
