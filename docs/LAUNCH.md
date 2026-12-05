# Launching the new ywamsfbayarea.org

**Status Dec 4 2026:** GitHub Pages custom domain set to ywamsfbayarea.org, SITE_BASE/INDEXING removed, service switched to the
real domain DNS switched at GoDaddy, Enforce HTTPS on (certificate until 2027-03-04, renews itself).
ywamsfbayarea.com forwards (GoDaddy, 301) to https://ywamsfbayarea.org/. Left: domain verification (6.5), step 7 (cancel Squarespace).

Squarespace keeps running until step 6, so nothing visible changes before then.
**Never paste a key or token into a chat or an email**: each one goes only into the box named here.

## 1. GitHub repository
1. In the `ywamsfbayarea` organization create a **public** repository named `website` (public is required for free GitHub Pages).
2. Push this folder to it (`main` branch).
3. Repository → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. Actions → **Build site** runs on every push. Until the domain moves, repository variables `SITE_BASE=/website/` and
   `INDEXING=0` (Settings → Secrets and variables → Actions → Variables) make the preview at
   `https://ywamsfbayarea.github.io/website/` work and keep it out of Google. (The admin page only works on the real domain.)

## 2. Sign-in service (Cloudflare) and email (Resend)
Done Dec 3 2026: the service is at https://ywamsfbayarea-admin.ywamsfbayarea.workers.dev (Cloudflare account set up,
GitHub secrets CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID added). Its own secrets and email: `service/README.md` steps 3–4. Was:
`https://ywamsfbayarea-admin.<name>.workers.dev`.

## 3. Connect the admin page and the forms to the service
In `admin/index.html` put the service address in the `admin-service` meta and add it to `connect-src`
(the comment there explains). The site's contact forms use the same address automatically.
Remove `http://localhost:8000` from `ALLOWED_ORIGINS` in `service/wrangler.toml`.

## 4. Who receives the contact forms
Admin → **Settings → Form email**. Nine pages have a contact form (Contact Us, Berkeley, Omed, Stanford, Sausalito,
Bayview, North Beach, Pioneering Opportunities, Jobs).

## 5. First sign-in
Open `/admin/`, enter the SETUP_KEY, create the first administrator, then invite the others from **People**.

## 6. Move the domain (GoDaddy DNS)
1. Repository → Settings → Pages → **Custom domain**: `ywamsfbayarea.org` → Save.
2. GoDaddy → ywamsfbayarea.org → **DNS**:
   - Replace the four Squarespace **A** records for `@` (198.49.23.x / 198.185.159.x) with GitHub's:
     `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`.
   - Change the **CNAME** `www` from `ext-cust.squarespace.com` to `ywamsfbayarea.github.io`.
   - **Do not touch the MX records** (Google Workspace email) or any TXT records you don't recognise.
3. Delete the repository variables `SITE_BASE` and `INDEXING`, then Actions → Build site → Run workflow.
   In `service/wrangler.toml` remove `https://ywamsfbayarea.github.io` from ALLOWED_ORIGINS and set ADMIN_URL / SITE_URL back to
   `https://ywamsfbayarea.org/admin/` and `https://ywamsfbayarea.org/` (pushing redeploys the service). The admin is then at
   https://ywamsfbayarea.org/admin/ (accounts carry over).
4. Back in Pages settings, wait for the DNS check, then tick **Enforce HTTPS** (can take up to an hour).
5. GitHub org → Settings → Pages → **verify the domain** (adds one TXT record) so nobody else can claim it.

## 7. After launch
- Check a few pages, the menu on a phone, a contact form, and the Donate chooser.
- Keep Squarespace for a couple of weeks as a fallback, then cancel the **website** plan only. Check first whether the domain
  itself is registered through Squarespace or GoDaddy, so cancelling doesn't take the domain with it.
- Put a reminder 11 months out to renew the GitHub token used by the service.
