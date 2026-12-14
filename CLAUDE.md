# ywamsfbayarea.org: guide for Claude (and anyone taking over)

The website of YWAM San Francisco Bay Area, moved off Squarespace (Dec 2026) to plain static pages on
**GitHub Pages**, with its **own /admin/** page so the team can edit text and photos without code.

**This is a completely separate website from ywamsanfrancisco.org.** It has its own repo, admin page, accounts,
Cloudflare Worker, database and email setup. Its admin/service code was originally modelled on that site's design, but
nothing here connects to it. **Never change, push to, or reuse anything belonging to ywamsanfrancisco.org**
(its repo, Cloudflare account, Worker, keys or DNS). Links *to* ywamsanfrancisco.org pages in `content/` are ordinary
links the Bay Area site already had; they're fine.

- GitHub repo: `ywamsfbayarea/website` (public: GitHub Pages is free only for public repos on the org's Free plan).
- Domain: ywamsfbayarea.org. DNS at GoDaddy (`domaincontrol.com`). Email is Google Workspace: **never touch the MX records.**
- Admin sign-in service: Cloudflare Worker `ywamsfbayarea-admin` + D1 database (setup in `service/README.md`).

## Layout

| Path | What |
|---|---|
| `content/settings.json` | Menu (with folders), tagline, site description, logo, footer links and contact details, phone quick buttons (`mobile_buttons`), form email, analytics IDs |
| `content/pages/<name>.json` | One file per page. The address always comes from the file name (`/` → `--`; home = `home.json`); the `path` field must match it |
| `content/redirects.json` | Old addresses → new pages (Squarespace URL mappings, menu folder addresses) |
| `content/uploads/` | Photos (originals). The build makes 800/1600/2400px copies (and a re-compressed full-size copy, `wfull/`) in `_cache/`; full camera-size originals are never offered to browsers, and opaque PNG photos become JPEGs |
| `build.py` | The generator: content → `_site/` (HTML, sitemap, robots, 404, redirect pages) |
| `assets/site.css`, `assets/site.js` | All styles; phone menu, menu folders, contact forms, motion (reveals, parallax, 3D tilt, sticky header) |
| `admin/` | The admin page (pure JS), adapted from the SF site |
| `service/` | Sign-in/approval service (Cloudflare Worker + D1) and the contact-form mailer (`POST /form`) |
| `tools/import_squarespace.py` | One-time import from the saved Squarespace pages (don't re-run after editing starts: it overwrites content/) |
| `tools/fetch_squarespace.sh` | Saves the old Squarespace pages into `design-src/squarespace/pages/` (only while the domain still points at Squarespace) |
| `tools/compare_squarespace.py` | Checks `_site/` against the saved Squarespace pages: every text block, photo, link and button. Must print `problems: 0` |
| `tools/check_links.py` | Every internal link/image in `_site/` must exist |
| `.github/workflows/build.yml` | Builds and publishes on every push to `content/`, `assets/`, `admin/`, `build.py` |
| `design-src/squarespace/` | The list of old addresses; the raw HTML (`pages/`) is git-ignored |

## Page format

```json
{"path": "/east-bay/berkeley/", "title": "Berkeley", "description": "", "type": "index|page|list|post",
 "heading": "(posts)", "posts": [{"title", "url", "page?", "image", "excerpt"}],   // list pages only; page = the post page when url goes to another site
 "sections": [{"id": "main", "background": {"src": "uploads/x.jpg", "focus": "0.5,0.3"}, "items": [ITEM]}]}
```
ITEM = a block, or `{"t": "row", "cols": [{"span": 1-12, "items": [ITEM]}]}` (columns; stacked on phones).
Blocks: `text{html}`, `image{src,alt,w,h,link?,caption?,layout?,ratio?,focus?}`, `button{text,url,size small|medium|large,align}`,
`spacer{size}` (34px steps, halves allowed), `line`, `quote{html,source}`, `map{lat,lng,zoom,title}` (grey Google map embed, no key),
`form{name,fields,button,thanks}` (sent to the service, which emails `form_email`), `code{html}` (raw HTML: administrators only;
the Donate page's giving chooser is one).

- `image.ratio` crops the photo to height = ratio % of width (Squarespace's block aspect ratio); `focus` is the "x,y" focal point.
  `layout: stack` shows the caption's first paragraph as a large bold title; `collage` puts it in a dark card over the photo.
- Text, buttons, quotes, forms, lines and code that sit at the top level of a page or home section (not in columns) are drawn in
  the middle two thirds of the width (`.nw`), as Squarespace did; photos and maps stay full width. Posts don't do this.
- Posts get share links and Previous/Next links to the other posts of the same place list (tag lists are ignored).
- `index` = the home page style: stacked full-width sections, photo bands with white text.
- A page whose first section has a background photo gets the transparent header over it (white menu), like Squarespace did.
- Rich text allows p, h1–h4, strong, em, u, a, br, ul, ol, li, blockquote; `class="ta-center|ta-right"` on paragraphs/headings.
  `rich()` in build.py rebuilds it from a real HTML parse (allowed tags only, text escaped); links go through `url()`
  (site paths, https, mailto, tel only). The service refuses changed page addresses and unknown types; hiding a page,
  changing its type or any code block needs an administrator.

## Launch checklist items (Dec 2026)

- Every page gets a `<title>` (pages sharing a title get their place added), a meta description (typed in the admin, or else the
  page's first paragraph, or else its links; `description` in settings as the last resort), Open Graph/Twitter tags with the
  page's first photo (1600px copy), a favicon set made from the logo (`favicon.ico`, `icon-192/512.png`, `apple-touch-icon.png`,
  `site.webmanifest`), and `width`/`height` on every photo. Every photo in `content/` has alt text: keep filling it in.
- `/privacy` and `/terms` (content/pages/privacy.json, terms.json) are linked in the footer automatically while they exist.
  They describe only what the website does (forms via the service and Resend, Click & Pledge, analytics, embeds, GitHub Pages):
  update them if that changes.
- Cookies: the site sets none. Google Analytics (if an ID is set) loads only after the visitor accepts the small box from
  `assets/ga.js`; `#cookie-settings` reopens it. Cloudflare Web Analytics needs no question.
- Forms: errors under each field, a spinner while sending, the service's own error message, then a thank-you panel in place of the form.
- Phones (≤860px): `mobile_buttons` (up to two) stay at the bottom once the page scrolls, hidden while typing and on the page they link to.
- The 404 page links home, to Contact Us and to every menu link.

## Build and preview

```bash
python3 build.py                       # -> _site/ (~15 s; first run resizes photos)
python3 -m http.server -d _site 8000   # http://localhost:8000
python3 tools/check_links.py
python3 tools/compare_squarespace.py   # while the saved Squarespace pages exist: must print problems: 0
BASE=/website/ python3 build.py        # only if served from ywamsfbayarea.github.io/website/ before the domain moves
```
Needs Python 3 + Pillow (`pip install pillow`) and BeautifulSoup only for the importer.

## Look

Keeps the old site's colours (black #131516, white, greys, #e8e8e8 lines) and its Squarespace grid, with a newer type pair:
**Fraunces** (headings, quotes, titles, phone menu) and **Inter** (text, menus, labels, buttons), both from Google Fonts
(`FONTS` in build.py; the CSS variables are `--display` and `--sans`). h1 70px Fraunces 600; h2 is a 12px uppercase Inter label;
body Inter 17px/1.75; black top bar with the tagline; 178px white header (140px on tablets) that turns into an 80px frosted bar
once you scroll past it.
Spacing follows Squarespace's grid: 80px page padding (56/40/28/20 on smaller screens), every block 17px above and below,
34px column gutters, 120px around home sections (200px for photo bands), p margins 18px. Place lists are a 4-column grid
(3 / 2 / 1 on smaller screens) under a 340px photo band.

Motion lives in `assets/site.js` and the end of `assets/site.css`, no libraries:
blocks rise in as they scroll into view (columns one after another), photos come forward out of 3D space, photo bands drift
slower than the page (parallax), the home page's first photo settles slowly and its words follow the mouse a little, photos in
columns and place cards tilt in 3D under the mouse with a soft light, buttons fill on hover, menus fold down in 3D, a progress
line runs along the top, a back-to-top button appears, and pages cross-fade (cross-document view transitions).
It only runs when site.js adds `.motion` to `<html>`: never with "reduce motion" switched on, never in the admin's editor
(`?edit=1` adds `.is-editing` and shows everything still), and nothing is hidden if scripts don't run.
Breakpoints: 1200, 1024 (tablet landscape), 860 (phone menu; rows of 4+ columns wrap two to a line), 640 (columns stack).
Squarespace's own template code was **not** copied; the CSS is written from scratch.

## Rules

- Never invent facts about the ministry. Copy only changes when the team asks.
- Never put tokens or keys in the repo, a chat or an email. They live only in the Cloudflare dashboard / GitHub secrets.
- The repo is public: nothing private goes in `content/` (no home addresses, no personal phone numbers unless already public).
- Keep the strict Content-Security-Policy (`csp()` in build.py): add any new outside service there or it will be blocked.
- Known broken links carried over from Squarespace (404 there too): `/alumni`, `/vulnerable` on the Peoples page (`/homeless` now points to `/the-unhoused`, and the old address redirects there).
