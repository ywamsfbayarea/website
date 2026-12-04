"""Site generator for ywamsfbayarea.org.

content/settings.json + content/pages/*.json  ->  _site/  (plain HTML, published by GitHub Pages)

    python3 build.py                 # build into _site/
    BASE=/website/ python3 build.py  # when served from a sub-folder (e.g. username.github.io/website/)
    python3 -m http.server -d _site 8000

Every value that comes from content/ goes through esc()/url() (text, links) or photo() (images): the admin page
is used by non-developers, so nothing they type can break a page or add a script. The only exception is the
"code" block, which only administrators can change.
Text, photos and buttons carry data-edit / data-edit-img hooks so the admin's Visual editor can edit them in place.
"""
import urllib.parse, hashlib, html, json, os, re, shutil, sys
from html.parser import HTMLParser
from datetime import date

ROOT = os.path.dirname(os.path.abspath(__file__))
CONTENT = os.path.join(ROOT, 'content')
OUT = os.path.join(ROOT, os.environ.get('OUT', '_site'))
BASE = os.environ.get('BASE', '/')
SITE_URL = os.environ.get('SITE_URL', 'https://ywamsfbayarea.org').rstrip('/')
INDEXING = os.environ.get('INDEXING', '1') == '1'
SIZES = (800, 1600)
PAGE_TYPES = ('index', 'page', 'list', 'post')
RESERVED = {'admin', 'assets', 'uploads', '404', 'sitemap.xml', 'robots.txt'}  # resized photo copies made for phones and normal screens

def esc(s): return html.escape(str(s or ''), quote=True)

def url(href):
    """Links typed in the admin: site paths, https, mailto and tel only."""
    href = str(href or '').strip()
    if not href: return ''
    if re.match(r'^(https?:|mailto:|tel:)', href, re.I): return href
    if href.startswith('#'): return href
    if href.startswith('/'):
        path, _, frag = href.partition('#')
        if path != '/' and not path.endswith('/') and '.' not in path.rsplit('/', 1)[-1]: path += '/'
        return BASE.rstrip('/') + path + ('#' + frag if frag else '')
    return '#'

def asset(p): return BASE + p.lstrip('/')

# ---------------------------------------------------------------- rich text (same rules the admin uses)
TAGS = {'p', 'h1', 'h2', 'h3', 'h4', 'strong', 'em', 'u', 'a', 'br', 'ul', 'ol', 'li', 'blockquote', 's', 'sup', 'sub'}
RENAME = {'b': 'strong', 'i': 'em'}
DROP_WITH_CONTENT = {'script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'textarea', 'title', 'svg', 'math', 'select'}

class _Rich(HTMLParser):
    """Rebuilds rich text from a real HTML parse: only the allowed tags, every text node escaped."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.open, self.skip = [], [], 0
    def handle_starttag(self, tag, attrs):
        tag = RENAME.get(tag, tag)
        if tag in DROP_WITH_CONTENT: self.skip += 1; return
        if self.skip or tag not in TAGS: return
        if tag == 'br': self.out.append('<br>'); return
        a = dict((k, v or '') for k, v in attrs)
        extra = ''
        if tag == 'a':
            extra = ' href="%s"' % esc(url(a.get('href')) or '#')
            if a.get('target') == '_blank': extra += ' target="_blank" rel="noopener"'
        if tag in ('p', 'h1', 'h2', 'h3', 'h4') and a.get('class') in ('ta-center', 'ta-right'): extra += ' class="%s"' % a['class']
        self.out.append('<%s%s>' % (tag, extra)); self.open.append(tag)
    def handle_startendtag(self, tag, attrs):
        if RENAME.get(tag, tag) == 'br' and not self.skip: self.out.append('<br>')
    def handle_endtag(self, tag):
        tag = RENAME.get(tag, tag)
        if tag in DROP_WITH_CONTENT: self.skip = max(0, self.skip - 1); return
        if self.skip or tag not in self.open: return
        while self.open:
            t = self.open.pop(); self.out.append('</%s>' % t)
            if t == tag: break
    def handle_data(self, data):
        if not self.skip: self.out.append(esc(data).replace('&#x27;', "'").replace('&quot;', '"'))

def rich(s):
    """Re-check rich text from content/ (the admin uses the same allow-list)."""
    p = _Rich(); p.feed(str(s or '')); p.close()
    return ''.join(p.out) + ''.join('</%s>' % t for t in reversed(p.open))

def plain(s): return re.sub(r'<[^>]+>', '', str(s or ''))

# ---------------------------------------------------------------- photos
PHOTO_INFO = {}
def photo_variants(rel):
    """uploads/x.jpg -> list of (url, width) incl. resized copies; made once and cached in _cache/."""
    if rel in PHOTO_INFO: return PHOTO_INFO[rel]
    src = os.path.join(CONTENT, rel)
    out = []
    if os.path.exists(src) and rel.lower().endswith(('.jpg', '.jpeg', '.png', '.webp')):
        try:
            from PIL import Image
            im = Image.open(src); w, h = im.size
            for size in SIZES:
                if w <= size * 1.15: continue
                name = 'w%d/%s' % (size, os.path.basename(rel))
                cache = os.path.join(ROOT, '_cache', name)
                if not os.path.exists(cache) or os.path.getmtime(cache) < os.path.getmtime(src):
                    os.makedirs(os.path.dirname(cache), exist_ok=True)
                    small = im.copy(); small.thumbnail((size, size * 4))
                    if cache.lower().endswith(('.jpg', '.jpeg')): small.convert('RGB').save(cache, quality=82, optimize=True, progressive=True)
                    else: small.save(cache, optimize=True)
                out.append(('uploads/' + name, size))
            out.append((rel, w))
        except Exception as e:
            print('photo problem', rel, e, file=sys.stderr)
    PHOTO_INFO[rel] = out
    return out

def photo_ok(rel):
    rel = str(rel or '')
    return rel if re.match(r'^uploads/[A-Za-z0-9._/ -]+$', rel) and '..' not in rel else ''

def img_tag(rel, alt='', sizes='100vw', cls='', edit='', lazy=True, extra=''):
    rel = photo_ok(rel)
    if not rel: return ''
    v = photo_variants(rel)
    srcset = ', '.join('%s %dw' % (esc(asset(u)), w) for u, w in v) if len(v) > 1 else ''
    best = next((u for u, w in v if w >= 1600), rel)
    a = ['src="%s"' % esc(asset(best)), 'alt="%s"' % esc(alt)]
    if srcset: a += ['srcset="%s"' % srcset, 'sizes="%s"' % sizes]
    if cls: a.append('class="%s"' % cls)
    if lazy: a.append('loading="lazy" decoding="async"')
    if edit: a.append('data-edit-img="%s"' % esc(edit))
    if extra: a.append(extra)
    return '<img %s>' % ' '.join(a)

# ---------------------------------------------------------------- blocks
def E(key): return ' data-edit="%s"' % esc(key) if key else ''

def render_items(items, key, ctx, width=12, top=False):
    out = []
    for i, it in enumerate(items or []):
        h = render_item(it, '%s.%d' % (key, i), ctx, width)
        # On the old site, text, buttons, quotes, forms and lines that ran the full width of a page sat in its middle
        # two thirds; photos, maps and columns kept the full width.
        if top and h and it.get('t') not in ('image', 'map', 'row', 'spacer'):
            h = '<div class="nw">%s</div>' % h
        out.append(h)
    return ''.join(out)

def is_btnmap(it):
    """A row with a photo in one column and only buttons (and spacers) in two or more others, like the Places map
    with a region button on each side. These get evenly sized buttons, and on smaller screens the photo then a grid of buttons."""
    if not isinstance(it, dict) or it.get('t') != 'row': return False
    img = btn = 0
    for c in it.get('cols') or []:
        kinds = {x.get('t') for x in (c.get('items') or []) if isinstance(x, dict)}
        if 'image' in kinds: img += 1
        elif kinds and kinds <= {'button', 'spacer'} and 'button' in kinds: btn += 1
        elif kinds: return False
    return img == 1 and btn >= 2

def render_item(it, key, ctx, width):
    t = it.get('t')
    fl = ''
    if it.get('float') in ('left', 'right'):
        fl = ' fl-%s" style="--span:%d' % (it['float'], int(it.get('span') or 6))
    if t == 'row':
        total = sum(int(c.get('span') or 1) for c in it.get('cols', [])) or 12
        cols = ''.join('<div class="col" style="--w:%.4f%%">%s</div>' % (
            100.0 * int(c.get('span') or 1) / total, render_items(c.get('items'), '%s.cols.%d.items' % (key, j), ctx, int(c.get('span') or 12)))
            for j, c in enumerate(it.get('cols', [])))
        return '<div class="row%s">%s</div>' % (' row-btnmap' if is_btnmap(it) else '', cols)
    if t == 'text':
        return '<div class="b b-text%s"%s>%s</div>' % (fl, E(key + '.html'), rich(it.get('html')))
    if t == 'spacer':
        try: size = float(it.get('size') or 1)
        except (TypeError, ValueError): size = 1
        return '<div class="b b-spacer" style="--s:%g" aria-hidden="true"></div>' % max(0.5, min(round(size * 2) / 2, 40))
    if t == 'line':
        return '<hr class="b b-line">'
    if t == 'button':
        size = it.get('size') if it.get('size') in ('small', 'medium', 'large') else 'medium'
        align = it.get('align') if it.get('align') in ('left', 'center', 'right') else 'center'
        return '<div class="b b-button%s al-%s"><a class="btn btn-%s" href="%s"%s>%s</a></div>' % (
            fl, align, size, esc(url(it.get('url'))), E(key + '.text'), esc(it.get('text')))
    if t == 'image':
        sizes = '(max-width: 640px) 100vw, %dvw' % max(10, round(100 * width / 12))
        extra = ''
        try: ratio = float(it.get('ratio') or 0)
        except (TypeError, ValueError): ratio = 0
        if 5 <= ratio <= 400:  # cropped to a fixed shape, like Squarespace did (height as % of width)
            try: fx, fy = [float(x) * 100 for x in str(it.get('focus') or '0.5,0.5').split(',')]
            except ValueError: fx = fy = 50
            extra = 'style="aspect-ratio:100/%g;object-fit:cover;object-position:%.0f%% %.0f%%"' % (ratio, fx, fy)
        im = img_tag(it.get('src'), it.get('alt'), sizes, edit=key + '.src', extra=extra)
        if not im: return ''
        if it.get('link'):
            ext = ' target="_blank" rel="noopener"' if url(it['link']).startswith('http') else ''
            im = '<a href="%s"%s>%s</a>' % (esc(url(it['link'])), ext, im)
        cap = '<figcaption%s>%s</figcaption>' % (E(key + '.caption'), rich(it['caption'])) if it.get('caption') else ''
        lay = it.get('layout') if it.get('layout') in ('stack', 'collage', 'poster', 'card', 'overlap') else 'inline'
        return '<figure class="b b-image lay-%s%s">%s%s</figure>' % (lay, fl, im, cap)
    if t == 'quote':
        src = '<figcaption%s>%s</figcaption>' % (E(key + '.source'), esc(it['source'])) if it.get('source') else ''
        return '<figure class="b b-quote"><blockquote%s>%s</blockquote>%s</figure>' % (E(key + '.html'), rich(it.get('html')), src)
    if t == 'map':
        try: lat, lng, z = float(it['lat']), float(it['lng']), int(it.get('zoom') or 12)
        except Exception: return ''
        z = max(1, min(z, 20))
        # no key needed for this embed; the old Squarespace map was a grey Google map too
        src = 'https://maps.google.com/maps?q=%.6f,%.6f&z=%d&output=embed' % (lat, lng, z)
        link = 'https://www.google.com/maps/search/?api=1&query=%.6f%%2C%.6f' % (lat, lng)
        h = max(250, min(int(it.get('size') or 12) * 35, 700))
        return ('<div class="b b-map"><iframe title="Map: %s" src="%s" style="height:%dpx" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>'
                '<a class="map-link" href="%s" target="_blank" rel="noopener">View larger map</a></div>') % (esc(it.get('title') or 'location'), esc(src), h, esc(link))
    if t == 'form':
        ctx['forms'] += 1
        fid = 'f%d' % ctx['forms']
        rows = []
        for i, f in enumerate(it.get('fields') or []):
            typ = f.get('type'); lab = esc(f.get('label')); req = ' required' if f.get('required') else ''
            star = ' <span class="req" aria-hidden="true">*</span>' if req else ''
            name = esc(f.get('label') or 'field%d' % i)
            if typ == 'name':
                rows.append('<fieldset class="ff ff-name"><legend>%s%s</legend><label><span>First name</span><input name="%s (first)" autocomplete="given-name"%s></label>'
                            '<label><span>Last name</span><input name="%s (last)" autocomplete="family-name"%s></label></fieldset>' % (lab, star, name, req, name, req))
            elif typ == 'textarea':
                rows.append('<label class="ff"><span>%s%s</span><textarea name="%s" rows="6" maxlength="5000"%s></textarea></label>' % (lab, star, name, req))
            else:
                kind = {'email': 'email', 'phone': 'tel'}.get(typ, 'text')
                ac = {'email': ' autocomplete="email"', 'phone': ' autocomplete="tel"'}.get(typ, '')
                rows.append('<label class="ff"><span>%s%s</span><input type="%s" name="%s" maxlength="500"%s%s></label>' % (lab, star, kind, name, ac, req))
        return ('<form class="b b-form" id="%s" data-form="%s" data-thanks="%s" novalidate>%s'
                '<label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label>'
                '<button type="submit" class="btn btn-small"%s>%s</button><p class="form-msg" role="status" aria-live="polite"></p></form>') % (
            fid, esc(it.get('name') or 'Contact form'), esc(plain(it.get('thanks')) or 'Thank you!'), ''.join(rows),
            E(key + '.button'), esc(it.get('button') or 'Submit'))
    if t == 'code':
        ctx['code'] = True
        h = str(it.get('html') or '')
        h = re.sub(r'(["\'(])uploads/', lambda m: m.group(1) + asset('uploads/'), h)
        return '<div class="b b-code">%s</div>' % h
    return ''

# ---------------------------------------------------------------- page shell
FONTS = 'https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,300..700;1,9..144,300..600&family=Inter:wght@400;500;600&display=swap'

def nav_html(st, cls):
    out = []
    for i, n in enumerate(st.get('nav') or []):
        if n.get('items'):
            sub = ''.join('<a href="%s"%s>%s</a>' % (esc(url(x.get('url'))), E('settings.json|nav.%d.items.%d.label' % (i, j)), esc(x.get('label')))
                          for j, x in enumerate(n['items']))
            out.append('<div class="nav-folder"><button type="button" class="nav-item" aria-expanded="false"%s>%s</button><div class="nav-sub">%s</div></div>'
                       % (E('settings.json|nav.%d.label' % i), esc(n.get('label')), sub))
        else:
            out.append('<a class="nav-item" href="%s"%s>%s</a>' % (esc(url(n.get('url'))), E('settings.json|nav.%d.label' % i), esc(n.get('label'))))
    return '<nav class="%s" aria-label="Main">%s</nav>' % (cls, ''.join(out))

def service_url(st):
    """The admin sign-in service also receives the contact forms. Its address is set once in admin/index.html."""
    if st.get('form_service'): return st['form_service'].strip().rstrip('/')
    try:
        m = re.search(r'<meta name="admin-service" content="([^"]*)"', open(os.path.join(ROOT, 'admin', 'index.html'), encoding='utf-8').read())
        v = (m.group(1) if m else '').strip().rstrip('/')
        return v if v.startswith('https://') else ''
    except OSError:
        return ''

def csp(st, has_code):
    script = ["'self'", 'https://static.cloudflareinsights.com', 'https://www.googletagmanager.com']
    if has_code: script += ["'unsafe-inline'", 'https://resources.connect.clickandpledge.com', 'https://connect.clickandpledge.com']
    return '; '.join([
        "default-src 'self'",
        'script-src ' + ' '.join(script),
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        'font-src https://fonts.gstatic.com',
        "img-src 'self' data: blob: https://*.google-analytics.com https://*.googletagmanager.com",
        "frame-src https://maps.google.com https://www.google.com https://connect.clickandpledge.com https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com",
        "connect-src 'self' %s https://cloudflareinsights.com https://*.google-analytics.com https://*.analytics.google.com",
        "form-action 'self' https://connect.clickandpledge.com",
        "base-uri 'self'",
    ]).replace('%s', service_url(st) or 'https://*.workers.dev')

def shell(st, page, body, ctx, edit_file):
    title = page.get('title') or ''
    site = st.get('site_title') or 'YWAM San Francisco Bay Area'
    full = site if page['path'] == '/' else '%s — %s' % (title, site)
    desc = page.get('description') or st.get('description') or ''
    canon = SITE_URL + page['path']
    logo = photo_ok(st.get('logo'))
    share = photo_ok(page.get('share_image') or st.get('share_image') or st.get('logo'))
    is_home = page['path'] == '/'
    secs = page.get('sections') or [{}]
    hero = is_home or bool(photo_ok((secs[0].get('background') or {}).get('src')))
    analytics = ''
    if st.get('analytics_cloudflare_token'):
        analytics += '<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon=\'{"token": "%s"}\'></script>' % esc(re.sub(r'[^A-Za-z0-9]', '', st['analytics_cloudflare_token']))
    if st.get('analytics_ga4_id'):
        analytics += '<script defer src="%s" data-ga="%s"></script>' % (esc(asset('assets/ga.js')), esc(re.sub(r'[^A-Za-z0-9-]', '', st['analytics_ga4_id'])))
    foot_links = ''.join('<a href="%s"%s>%s</a>' % (esc(url(l.get('url'))), E('settings.json|footer_links.%d.label' % i), esc(l.get('label')))
                         for i, l in enumerate(st.get('footer_links') or []))
    note = '<div class="foot-note"%s>%s</div>' % (E('settings.json|footer_note'), rich(st['footer_note'])) if st.get('footer_note') else ''
    service = esc(service_url(st))
    return '''<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="{csp}">
<title>{full}</title>
<meta name="description" content="{desc}">
{robots}<link rel="canonical" href="{canon}">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:type" content="website">
<meta property="og:url" content="{canon}">
{og_image}<meta name="edit-file" content="{edit_file}">
<link rel="icon" href="{favicon}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="{fonts}">
<link rel="stylesheet" href="{css}">
<script defer src="{js}"></script>
{analytics}</head>
<body class="{body_cls}" data-form-service="{service}">
<a class="skip" href="#main">Skip to content</a>
<div class="progress" aria-hidden="true"></div>
<div class="topbar"><div class="tagline" data-edit="settings.json|tagline">{tagline}</div></div>
<div class="head-wrap{wrap_cls}">
<header class="head{head_cls}">
<a class="brand" href="{home}" aria-label="{site} home">{logo}</a>
{nav}
<button type="button" class="menu-btn" aria-expanded="false" aria-controls="mobile-menu" aria-label="Open menu"><span></span><span></span><span></span></button>
</header>
</div>
<div class="mobile-menu" id="mobile-menu" hidden>
<button type="button" class="menu-close" aria-label="Close menu">&times;</button>
{mnav}
</div>
<main id="main">
{body}
</main>
<footer class="foot">
<nav class="foot-links" aria-label="Social">{foot_links}</nav>
{note}<p class="copy">&copy; {year} {site}</p>
</footer>
<button type="button" class="to-top" aria-label="Back to top">&uarr;</button>
</body>
</html>
'''.format(csp=esc(csp(st, ctx.get('code'))), full=esc(full), desc=esc(desc), canon=esc(canon), title=esc(title),
           robots='' if INDEXING else '<meta name="robots" content="noindex">\n',
           og_image=('<meta property="og:image" content="%s">\n' % esc(SITE_URL + '/' + share)) if share else '',
           edit_file=esc(edit_file), favicon=esc(asset(st.get('favicon') or 'assets/favicon.png')), fonts=FONTS,
           css=esc(asset('assets/site.css?v=' + ctx['v'])), js=esc(asset('assets/site.js?v=' + ctx['v'])), analytics=analytics,
           body_cls=('home' if is_home else 'type-' + (page.get('type') if page.get('type') in PAGE_TYPES else 'page')) + (' has-hero' if hero else ''), service=service,
           tagline=esc(st.get('tagline')), head_cls=' over' if hero else '', wrap_cls=' over-wrap' if hero else '', home=esc(asset('')), site=esc(site),
           logo=img_tag(logo, site + ' logo', '180px', 'logo', 'settings.json|logo', lazy=False) if logo else esc(site),
           nav=nav_html(st, 'nav'), mnav=nav_html(st, 'mnav'), body=body, foot_links=foot_links, note=note, year=date.today().year)

# ---------------------------------------------------------------- page bodies
def section_html(sec, key, ctx, page_type):
    bg = sec.get('background') or {}
    items = render_items(sec.get('items'), key + '.items', ctx, top=True)
    extra = ' sec-btnmap' if any(is_btnmap(x) for x in sec.get('items') or []) else ''
    if photo_ok(bg.get('src')):
        focus = bg.get('focus') or '0.5,0.5'
        try: fx, fy = [float(x) * 100 for x in focus.split(',')]
        except Exception: fx = fy = 50
        im = img_tag(bg['src'], '', '100vw', 'bg', key + '.background.src', lazy=ctx['first_bg_done'],
                     extra='style="object-position:%.0f%% %.0f%%"' % (fx, fy))
        ctx['first_bg_done'] = True
        return '<section class="sec sec-img%s" id="%s">%s<div class="sec-in">%s</div></section>' % (extra, esc(sec.get('id')), im, items)
    return '<section class="sec%s" id="%s"><div class="sec-in">%s</div></section>' % (extra, esc(sec.get('id')), items)

SHARE = [('Facebook', 'https://www.facebook.com/sharer/sharer.php?u=%s'), ('Twitter', 'https://twitter.com/intent/tweet?url=%s'),
         ('Tumblr', 'https://www.tumblr.com/share/link?url=%s'), ('Pinterest', 'https://www.pinterest.com/pin/create/link/?url=%s')]

def post_footer(page, ctx):
    """Share links and the previous/next post in the same place, as the old blog pages had."""
    u = urllib.parse.quote(SITE_URL + page['path'], safe='')
    share = ''.join('<a href="%s" target="_blank" rel="noopener">%s</a>' % (esc(f % u), n) for n, f in SHARE)
    nav = ''
    prev, nxt = (ctx.get('siblings') or {}).get(page['path'], (None, None))
    if prev: nav += '<a class="pn-prev" href="%s"><span>Previous</span>%s</a>' % (esc(url(prev['url'])), esc(prev.get('title')))
    if nxt: nav += '<a class="pn-next" href="%s"><span>Next</span>%s</a>' % (esc(url(nxt['url'])), esc(nxt.get('title')))
    return '<div class="post-share" aria-label="Share">%s</div>%s' % (share, '<nav class="post-nav" aria-label="More posts">%s</nav>' % nav if nav else '')

def body_for(page, ef, ctx):
    secs = page.get('sections') or []
    typ = page.get('type')
    out = []
    for i, s in enumerate(secs):
        key = '%s|sections.%d' % (ef, i)
        if typ in ('index',) or s.get('id') == 'intro':
            out.append(section_html(s, key, ctx, typ))
        elif typ == 'post':
            out.append('<article class="post"><h1 class="post-title"%s>%s</h1><div class="post-body">%s</div>%s</article>' % (
                E(ef + '|heading'), esc(page.get('heading') or page.get('title')), render_items(s.get('items'), key + '.items', ctx),
                post_footer(page, ctx)))
        elif s.get('items') or typ != 'list':
            out.append('<div class="content%s">%s</div>' % (' sec-btnmap' if any(is_btnmap(x) for x in s.get('items') or []) else '',
                                                          render_items(s.get('items'), key + '.items', ctx, top=True)))
    if typ == 'list':
        cards = []
        for j, p in enumerate(page.get('posts') or []):
            k = '%s|posts.%d' % (ef, j)
            im = img_tag(p.get('image'), p.get('title'), '(max-width: 640px) 100vw, 33vw', edit=k + '.image')
            # a "link post" sends its title to an outside site, and its photo and Read More to the post page
            page_url = url(p.get('page') or p.get('url'))
            cards.append('<article class="card"><a class="card-img" href="%s">%s</a><a class="card-title" href="%s"%s>%s</a>'
                         '<div class="card-ex"%s>%s</div><a class="more" href="%s">Read More <span aria-hidden="true">&rarr;</span></a></article>' % (
                esc(page_url), im, esc(url(p.get('url'))), E(k + '.title'), esc(p.get('title')),
                E(k + '.excerpt'), rich(p.get('excerpt')), esc(page_url)))
        out.append('<div class="content"><div class="cards">%s</div></div>' % ''.join(cards))
    return '\n'.join(out)

# ---------------------------------------------------------------- build
def file_hash(*paths):
    h = hashlib.sha1()
    for p in paths: h.update(open(p, 'rb').read())
    return h.hexdigest()[:10]

def main():
    st = json.load(open(os.path.join(CONTENT, 'settings.json'), encoding='utf-8'))
    if os.path.exists(OUT): shutil.rmtree(OUT)
    os.makedirs(OUT)
    shutil.copytree(os.path.join(ROOT, 'assets'), os.path.join(OUT, 'assets'))
    if os.path.isdir(os.path.join(ROOT, 'admin')):
        shutil.copytree(os.path.join(ROOT, 'admin'), os.path.join(OUT, 'admin'))
    v = file_hash(os.path.join(ROOT, 'assets', 'site.css'), os.path.join(ROOT, 'assets', 'site.js'))
    pages_dir = os.path.join(CONTENT, 'pages')
    sitemap = []
    siblings = {}
    for f in sorted(os.listdir(pages_dir)):
        if not f.endswith('.json') or '--tag--' in f: continue
        lp = json.load(open(os.path.join(pages_dir, f), encoding='utf-8'))
        posts = [dict(p, url=p.get('page') or p.get('url')) for p in (lp.get('posts') or []) if p.get('url')] if lp.get('type') == 'list' else []
        for i, p in enumerate(posts):
            key = '/' + str(p['url']).strip('/') + '/'
            siblings.setdefault(key, (posts[i - 1] if i else None, posts[i + 1] if i + 1 < len(posts) else None))
    for f in sorted(os.listdir(pages_dir)):
        if not f.endswith('.json'): continue
        page = json.load(open(os.path.join(pages_dir, f), encoding='utf-8'))
        if page.get('hidden'): continue
        # the address always comes from the file name (home.json = /, east-bay--berkeley.json = /east-bay/berkeley/)
        name = f[:-5]
        if not re.match(r'^[a-z0-9][a-z0-9-]*$', name) or name.split('--')[0] in RESERVED:
            print('skipping page with a reserved or odd file name', f, file=sys.stderr); continue
        path = '/' if name == 'home' else '/' + '/'.join(name.split('--')) + '/'
        if page.get('path') not in (None, path): print('note: %s says path %r; using %r' % (f, page.get('path'), path), file=sys.stderr)
        page['path'] = path
        if page.get('type') not in PAGE_TYPES: page['type'] = 'page'
        ef = 'pages/' + f
        ctx = {'v': v, 'forms': 0, 'code': False, 'first_bg_done': False, 'siblings': siblings}
        body = body_for(page, ef, ctx)
        doc = shell(st, page, body, ctx, ef)
        dest = os.path.join(OUT, path.strip('/'), 'index.html')
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        open(dest, 'w', encoding='utf-8').write(doc)
        if not page.get('noindex'): sitemap.append(SITE_URL + path)
    # photos: originals plus the resized copies
    shutil.copytree(os.path.join(CONTENT, 'uploads'), os.path.join(OUT, 'uploads'))
    for size in SIZES:
        d = os.path.join(ROOT, '_cache', 'w%d' % size)
        if os.path.isdir(d): shutil.copytree(d, os.path.join(OUT, 'uploads', 'w%d' % size))
    # old addresses -> new pages (Squarespace URL mappings and menu folders)
    rp = os.path.join(CONTENT, 'redirects.json')
    for r in (json.load(open(rp)).get('redirects', []) if os.path.exists(rp) else []):
        src, dst = str(r.get('from', '')), url(r.get('to'))
        if not re.match(r'^/([a-z0-9][a-z0-9-]*/)+$', src) or os.path.exists(os.path.join(OUT, src.strip('/'), 'index.html')): continue
        os.makedirs(os.path.join(OUT, src.strip('/')), exist_ok=True)
        open(os.path.join(OUT, src.strip('/'), 'index.html'), 'w').write(
            '<!DOCTYPE html><meta charset="utf-8"><title>Moved</title><link rel="canonical" href="%s">'
            '<meta http-equiv="refresh" content="0; url=%s"><a href="%s">This page has moved.</a>\n' % (esc(SITE_URL + r.get('to', '/')), esc(dst), esc(dst)))
    open(os.path.join(OUT, 'sitemap.xml'), 'w').write(
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n%s</urlset>\n'
        % ''.join('<url><loc>%s</loc></url>\n' % esc(u) for u in sitemap))
    open(os.path.join(OUT, 'robots.txt'), 'w').write(
        ('User-agent: *\nDisallow: /admin/\nSitemap: %s/sitemap.xml\n' % SITE_URL) if INDEXING else 'User-agent: *\nDisallow: /\n')
    if st.get('domain'): open(os.path.join(OUT, 'CNAME'), 'w').write(st['domain'].strip() + '\n')
    open(os.path.join(OUT, '.nojekyll'), 'w').write('')
    nf = {'path': '/404/', 'title': 'Page not found', 'type': 'page', 'sections': [{'id': 'main', 'items': [
        {'t': 'text', 'html': '<h1>Page not found</h1><p>Sorry, that page isn’t here. It may have moved.</p>'},
        {'t': 'button', 'text': 'Go to the home page', 'url': '/', 'size': 'small', 'align': 'left'}]}]}
    open(os.path.join(OUT, '404.html'), 'w').write(shell(st, nf, body_for(nf, '', {'v': v}), {'v': v, 'forms': 0}, ''))
    print('built %d pages into %s' % (len(sitemap), os.path.relpath(OUT, ROOT)))

if __name__ == '__main__':
    main()
