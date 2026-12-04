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
| `content/settings.json` | Menu (with folders), tagline, logo, footer links, form email, analytics IDs |
| `content/pages/<name>.json` | One file per page. The address always comes from the file name (`/` → `--`; home = `home.json`); the `path` field must match it |
| `content/redirects.json` | Old addresses → new pages (Squarespace URL mappings, menu folder addresses) |
| `content/uploads/` | Photos (originals). The build makes 800/1600px copies in `_cache/` |
| `build.py` | The generator: content → `_site/` (HTML, sitemap, robots, 404, redirect pages) |
| `assets/site.css`, `assets/site.js` | All styles; phone menu, menu folders, contact forms |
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

Matches the old Squarespace "Brine" design: EB Garamond (stand-in for Adobe Garamond Pro) for text and headings,
Barlow Condensed (stand-in for DIN Condensed) for menu, labels, `h2` and buttons. h1 70px bold; h2 14px uppercase label;
body 18px/1.8; black top bar (#131516) with the tagline; 178px white header with logo left and menu right.
Spacing copies Squarespace's grid: 80px page padding, every block 17px above and below, 34px column gutters,
120px around home sections (200px for photo bands), p margins 18px, h1/h3 15px, h2 15px/11.62px. Place lists are a 4-column grid
under a 278px photo band; post titles 52px bold.
Squarespace's own template code was **not** copied; the CSS is written from scratch.

## Rules

- Never invent facts about the ministry. Copy only changes when the team asks.
- Never put tokens or keys in the repo, a chat or an email. They live only in the Cloudflare dashboard / GitHub secrets.
- The repo is public: nothing private goes in `content/` (no home addresses, no personal phone numbers unless already public).
- Keep the strict Content-Security-Policy (`csp()` in build.py): add any new outside service there or it will be blocked.
- Known broken links carried over from Squarespace (404 there too): `/alumni`, `/vulnerable` on the Peoples page (`/homeless` now points to `/the-unhoused`, and the old address redirects there).
