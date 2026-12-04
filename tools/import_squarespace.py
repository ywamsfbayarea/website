"""One-time import of ywamsfbayarea.org from Squarespace into content/.

Reads the saved page HTML in design-src/squarespace/pages/ (fetched by tools/fetch_squarespace.sh),
turns every page into content/pages/<name>.json (sections -> rows -> columns -> blocks) and downloads every
photo into content/uploads/. Site-wide things (menu, tagline, logo, footer) go to content/settings.json.

Run:  python3 tools/import_squarespace.py            (downloads missing photos)
      OFFLINE=1 python3 tools/import_squarespace.py  (no downloads; photo paths still written)

Re-running overwrites content/pages/ and content/settings.json: only do it before editing starts.
"""
import hashlib, html, json, os, re, sys, time, urllib.parse, urllib.request
from bs4 import BeautifulSoup, NavigableString, Comment

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, 'design-src', 'squarespace', 'pages')
CONTENT = os.path.join(ROOT, 'content')
UPLOADS = os.path.join(CONTENT, 'uploads')
OFFLINE = os.environ.get('OFFLINE') == '1'
SITE_HOSTS = ('ywamsfbayarea.org', 'www.ywamsfbayarea.org', 'ywamsfbayarea.com', 'www.ywamsfbayarea.com')

# ---------------------------------------------------------------- photos
_photo_cache = {}
def photo(url):
    """Squarespace image URL -> 'uploads/<name>' (downloaded once)."""
    if not url: return ''
    url = url.strip()
    if url.startswith('//'): url = 'https:' + url
    base = url.split('?')[0]
    if 'squarespace' not in base and 'sqspcdn' not in base: return url
    if base in _photo_cache: return _photo_cache[base]
    fname = urllib.parse.unquote(base.rsplit('/', 1)[1]).replace('+', ' ')
    stem, ext = os.path.splitext(fname)
    ext = ext.lower() if ext.lower() in ('.jpg', '.jpeg', '.png', '.gif', '.webp') else '.jpg'
    stem = re.sub(r'[^a-z0-9]+', '-', stem.lower()).strip('-')[:50] or 'photo'
    name = '%s-%s%s' % (stem, hashlib.sha1(base.encode()).hexdigest()[:6], ext)
    dest = os.path.join(UPLOADS, name)
    if not OFFLINE and not os.path.exists(dest):
        src = base + ('' if ext == '.gif' else '?format=2500w')
        for attempt in range(3):
            try:
                req = urllib.request.Request(src, headers={'User-Agent': 'Mozilla/5.0 (YWAM Bay Area site migration)'})
                data = urllib.request.urlopen(req, timeout=60).read()
                if len(data) < 200: raise ValueError('too small')
                os.makedirs(UPLOADS, exist_ok=True)
                open(dest, 'wb').write(data); time.sleep(0.3); break
            except Exception as e:
                if attempt == 2: print('PHOTO FAILED', src, e, file=sys.stderr)
                time.sleep(2)
    _photo_cache[base] = 'uploads/' + name
    return _photo_cache[base]

# ---------------------------------------------------------------- links and text
def link(href):
    """Make site links relative paths (/east-bay/berkeley) and keep outside links as they are."""
    if not href: return ''
    href = href.strip()
    if href.startswith('//'): href = 'https:' + href
    p = urllib.parse.urlparse(href)
    if p.scheme in ('http', 'https') and p.netloc.lower() in SITE_HOSTS:
        href = (p.path or '/') + (('#' + p.fragment) if p.fragment else '')
    if href.rstrip('/') == '/homeless':  # old page, now /the-unhoused (redirect kept)
        href = '/the-unhoused'
    if href.startswith('/s/'):  # Squarespace file storage
        return 'https://ywamsfbayarea.org' + href
    return href

ALLOWED = {'p', 'h1', 'h2', 'h3', 'h4', 'strong', 'em', 'b', 'i', 'u', 'a', 'br', 'ul', 'ol', 'li', 'blockquote', 's', 'sup', 'sub', 'span'}
def clean_html(node, top=True):
    """Keep simple formatting only: the admin edits this as rich text."""
    out = []
    for c in node.children:
        if isinstance(c, Comment): continue
        if isinstance(c, NavigableString):
            out.append(html.escape(str(c), quote=False)); continue
        tag = c.name
        if tag in ('style', 'script', 'noscript'): continue
        if tag == 'b': tag = 'strong'
        if tag == 'i': tag = 'em'
        inner = clean_html(c, False)
        if tag not in ALLOWED:
            out.append(inner); continue
        attrs = ''
        if tag == 'a':
            href = link(c.get('href', ''))
            attrs = ' href="%s"' % html.escape(href)
            if c.get('target') == '_blank': attrs += ' target="_blank" rel="noopener"'
        if tag in ('p', 'h1', 'h2', 'h3', 'h4'):
            st = c.get('style', '') + ' ' + ' '.join(c.get('class', []))
            m = re.search(r'text-align:\s*(center|right)|sqsrte-text-align--(center|right)|text-align-(center|right)', st)
            if m: attrs = ' class="ta-%s"' % (m.group(1) or m.group(2) or m.group(3))
        if tag == 'span':  # spans only carry Squarespace styling
            out.append(inner); continue
        if tag == 'br': out.append('<br>'); continue
        if tag in BLOCK_TAGS: inner = inner.strip()
        if tag in ('p', 'h1', 'h2', 'h3', 'h4', 'li') and not inner.strip():
            if tag == 'p': out.append('<p></p>')
            continue
        if tag in INLINE_TAGS:
            # keep the spaces that sat just inside an inline tag ("the<em> word </em>and") outside it
            lead = ' ' if inner[:1].isspace() else ''
            trail = ' ' if inner[-1:].isspace() else ''
            out.append('%s<%s%s>%s</%s>%s' % (lead, tag, attrs, inner.strip(), tag, trail)); continue
        out.append('<%s%s>%s</%s>' % (tag, attrs, inner, tag))
    s = re.sub(r'[ \t\r\n\u00a0]+', lambda m: '\u00a0' if m.group(0) == '\u00a0' else ' ', ''.join(out))
    if not top: return s
    # spaces only matter inside text: drop the ones between block tags
    s = re.sub(r'\s*(</?(?:p|h1|h2|h3|h4|ul|ol|li|blockquote)(?: [^>]*)?>|<br>)\s*', lambda m: m.group(1), s)
    return s.strip()

BLOCK_TAGS = {'p', 'h1', 'h2', 'h3', 'h4', 'li', 'ul', 'ol', 'blockquote'}
INLINE_TAGS = {'strong', 'em', 'u', 'a', 's', 'sup', 'sub'}

def txt(node): return re.sub(r'\s+', ' ', node.get_text(' ', strip=True)) if node else ''

# ---------------------------------------------------------------- blocks
CONTAINER = 1330  # Squarespace content width (px) at a normal desktop window

def spacer_size(b, width):
    """Height of a Squarespace spacer in 34px steps (the block's 17px padding top and bottom included).
    Unsized spacers are one line (about 32px) plus data-aspect-ratio % of the column width."""
    cls = ' '.join(b.get('class', []))
    if 'sized' in cls.split():
        return vsize(b)
    try: ratio = float(b.get('data-aspect-ratio') or 0)
    except ValueError: ratio = 0
    px = 34 + 32 + ratio / 100 * CONTAINER * width / 12
    return max(1, round(px / 34 * 2) / 2)

def vsize(b):
    m = re.search(r'vsize-(\d+)', ' '.join(b.get('class', [])))
    return int(m.group(1)) if m else 1

def block(b, warnings, width=12):
    cls = ' '.join(b.get('class', []))
    content = b.select_one('.sqs-block-content') or b
    extra = {}
    m = re.search(r'float-(left|right)', cls)
    if m:
        extra['float'] = m.group(1)
        s = re.search(r'span-(\d+)', cls)
        if s: extra['span'] = int(s.group(1))
    if 'sqs-block-html' in cls:
        h = clean_html(content)
        return dict(t='text', html=h, **extra) if h else None
    if 'sqs-block-spacer' in cls:
        return dict(t='spacer', size=spacer_size(b, width), **extra)
    if 'sqs-block-horizontalrule' in cls:
        return dict(t='line', **extra)
    if 'sqs-block-button' in cls:
        a = b.select_one('a')
        cont = b.select_one('.sqs-block-button-container')
        align = 'center'
        if cont:
            m = re.search(r'container--(left|center|right)', ' '.join(cont.get('class', [])))
            if m: align = m.group(1)
        return dict(t='button', text=txt(a), url=link(a.get('href', '') if a else ''),
                    size=(cont.get('data-button-size') if cont else None) or 'medium', align=align, **extra)
    if 'sqs-block-image' in cls:
        img = b.select_one('img')
        if not img: return None
        src = img.get('data-src') or img.get('data-image') or img.get('src')
        a = b.select_one('a[href]')
        cap = b.select_one('.image-caption, figcaption')
        layout = 'inline'
        w = b.select_one('[data-sqsp-image-classic-block-layout]')
        if w: layout = w.get('data-sqsp-image-classic-block-layout')
        out = dict(t='image', src=photo(src), alt=img.get('alt', ''), **extra)
        if layout and layout != 'inline': out['layout'] = layout
        dims = img.get('data-image-dimensions')
        if dims and 'x' in dims: out['w'], out['h'] = [int(x) for x in dims.split('x')]
        # Squarespace crops inline photos to the block's aspect ratio (height as % of width)
        try: ratio = float(b.get('data-aspect-ratio') or 0)
        except ValueError: ratio = 0
        if ratio and layout == 'inline' and out.get('w') and abs(ratio - out['h'] / out['w'] * 100) > 1.5:
            out['ratio'] = round(ratio, 2)
            fp = img.get('data-image-focal-point')
            if fp and fp != '0.5,0.5': out['focus'] = fp
        if a: out['link'] = link(a.get('href'))
        if cap and txt(cap): out['caption'] = clean_html(cap)
        # design overlays (card/poster) keep their title text as a caption
        for sel in ('.image-title', '.image-subtitle'):
            t = b.select_one(sel)
            if t and txt(t): out.setdefault('caption', clean_html(t))
        return out
    if 'sqs-block-quote' in cls:
        bq = b.select_one('blockquote')
        for s in bq.select('span'):
            if s.get_text() in ('“', '”', '"'): s.decompose()
        src = b.select_one('figcaption, .source')
        return dict(t='quote', html=clean_html(bq), source=txt(src), **extra)
    if 'sqs-block-map' in cls:
        node = b.select_one('[data-context]')
        loc = {}
        if node:
            try: loc = json.loads(node['data-context']).get('location', {})
            except Exception: pass
        return dict(t='map', lat=loc.get('markerLat') or loc.get('mapLat'), lng=loc.get('markerLng') or loc.get('mapLng'),
                    zoom=loc.get('mapZoom', 12), title=loc.get('addressTitle', ''),
                    address=', '.join(x for x in (loc.get('addressLine1'), loc.get('addressLine2')) if x), size=vsize(b), **extra)
    if 'sqs-block-form' in cls:
        ctx = b.select_one('script.sqs-form-block-context')
        c = json.loads(ctx.string) if ctx else {}
        fields = []
        for f in c.get('formFields', []):
            typ = f.get('type', 'text')
            item = {'type': typ, 'label': f.get('title') or f.get('label') or '', 'required': bool(f.get('required'))}
            if f.get('description'): item['help'] = f['description']
            if f.get('placeholder'): item['placeholder'] = f['placeholder']
            if f.get('options'): item['options'] = f['options']
            fields.append(item)
        return dict(t='form', name=c.get('formName', ''), fields=fields, button=c.get('formSubmitButtonText') or 'Submit',
                    thanks=c.get('formSubmissionMessage', {}).get('html', '') if isinstance(c.get('formSubmissionMessage'), dict) else (c.get('formSubmissionMessage') or 'Thank you!'),
                    **extra)
    if 'sqs-block-code' in cls:
        cc = b.select_one('.sqs-code-container')
        raw = cc.decode_contents().strip() if cc else ''
        raw = re.sub(r'https?://images\.squarespace-cdn\.com/[^"\')\s]+', lambda m: photo(m.group(0)), raw)
        return dict(t='code', html=raw, **extra)
    if 'sqs-block-video' in cls or 'sqs-block-embed' in cls:
        j = b.get('data-block-json')
        warnings.append('embed block kept as code')
        return dict(t='code', html=content.decode_contents().strip(), **extra)
    warnings.append('unknown block: ' + cls)
    return None

def only_space(items):
    return all(i.get('t') == 'spacer' for i in items)

def layout(node, warnings, width=12):
    """sqs-layout / row / col  ->  list of items; a row is {'t':'row','cols':[{'span':n,'items':[...]}]}.
    Spacers that only pad a column sideways are dropped (the column stays, empty); spacers that add height between
    blocks or rows are kept."""
    items = []
    for c in node.find_all(recursive=False):
        cls = c.get('class', [])
        if 'row' in cls:
            cols = []
            for col in c.find_all(recursive=False):
                m = re.search(r'span-(\d+)', ' '.join(col.get('class', [])))
                span = int(m.group(1)) if m else 12
                cols.append({'span': span, 'items': layout(col, warnings, width * span / 12)})
            real = [x for x in cols if x['items'] and not only_space(x['items'])]
            if not real:
                # a row of nothing but space: keep its height as one spacer
                h = max((sum(i['size'] for i in x['items']) for x in cols if x['items']), default=0)
                if h: items.append({'t': 'spacer', 'size': h})
                continue
            for x in cols:
                if only_space(x['items']): x['items'] = []
                else:
                    while x['items'] and x['items'][-1].get('t') == 'spacer': x['items'].pop()
            if len(real) == 1 and (real[0]['span'] == 12 or len(cols) == 1):
                items.extend(real[0]['items'])
            else: items.append({'t': 'row', 'cols': cols})
        elif 'sqs-block' in cls:
            b = block(c, warnings, width)
            if b: items.append(b)
        elif 'col' in cls:
            items.extend(layout(c, warnings, width))
    return items

def bg(node):
    img = node.select_one('img[data-src]') if node else None
    if not img: return None
    out = {'src': photo(img['data-src'])}
    fp = img.get('data-image-focal-point')
    if fp and fp != '0.5,0.5': out['focus'] = fp
    return out

# ---------------------------------------------------------------- pages
def page_name(fname):
    p = fname[:-5].replace('~', '/')
    return '' if p == 'index' else p

def convert(fname):
    s = BeautifulSoup(open(os.path.join(RAW, fname), encoding='utf-8'), 'html.parser')
    path = page_name(fname)
    warnings = []
    title = (s.title.string or '').split(' — ')[0].strip() if s.title else path
    desc = s.find('meta', attrs={'name': 'description'})
    body_cls = ' '.join(s.body.get('class', []))
    kind = re.search(r'collection-type-([a-z-]+)', body_cls).group(1)
    view = 'item' if 'view-item' in body_cls else 'list'
    page = {'path': '/' + path + ('/' if path else ''), 'title': title,
            'description': desc.get('content', '').strip() if desc else ''}
    sections = []
    if kind == 'index':
        page['type'] = 'index'
        for sec in s.select('.Index-page'):
            sec_img = sec.select_one('.Index-page-image')
            lay = sec.select_one('.Index-page-content .sqs-layout')
            sections.append({k: v for k, v in {'id': sec.get('id'), 'background': bg(sec_img),
                             'items': layout(lay, warnings) if lay else []}.items() if v or k == 'items'})
    else:
        intro = s.select_one('section.Intro')
        if intro:
            lay = intro.select_one('.Intro-content')
            sec = {'id': 'intro', 'background': bg(intro.select_one('.Intro-image')),
                   'items': layout(lay, warnings) if lay and 'empty' not in lay.get('class', []) else []}
            if sec['background'] or sec['items']: sections.append({k: v for k, v in sec.items() if v or k == 'items'})
        if kind == 'blog' and view == 'item':
            page['type'] = 'post'
            art = s.select_one('article.BlogItem')
            page['heading'] = txt(art.select_one('.BlogItem-title'))
            sections.append({'id': 'main', 'items': layout(art.select_one('.sqs-layout'), warnings)})
        elif kind == 'blog':
            page['type'] = 'list'
            posts = []
            for a in s.select('article.BlogList-item'):
                img = a.select_one('.BlogList-item-image img')
                ex = a.select_one('.BlogList-item-excerpt')
                if ex:
                    for r in ex.select('.BlogList-item-readmore'): r.decompose()
                ia = a.select_one('.BlogList-item-image a[href]') or a.select_one('.BlogList-item-readmore[href]')
                item = {'title': txt(a.select_one('.BlogList-item-title')),
                        'url': link(a.select_one('.BlogList-item-title').get('href'))}
                # link posts: the title goes to the outside site, the photo and "Read More" to the post page
                if ia and link(ia.get('href')) != item['url']: item['page'] = link(ia.get('href'))
                posts.append(dict(item, **{
                              'image': photo(img.get('data-src')) if img else '',
                              'excerpt': clean_html(ex) if ex else ''}))
            page['posts'] = posts
            sections.append({'id': 'main', 'items': []})
        else:
            page['type'] = 'page'
            main = s.select_one('.Main-content .sqs-layout') or s.select_one('.sqs-layout[data-type="page"]')
            sections.append({'id': 'main', 'items': layout(main, warnings) if main else []})
    page['sections'] = sections
    return path, page, warnings

def settings(fname='index.html'):
    s = BeautifulSoup(open(os.path.join(RAW, fname), encoding='utf-8'), 'html.parser')
    nav = []
    root = s.select_one('.Header--bottom .Header-nav--primary') or s.select_one('.Header-nav--primary')
    for c in root.select(':scope > .Header-nav-inner > *') or root.find_all(recursive=False):
        cls = ' '.join(c.get('class', []))
        if 'Header-nav-item--folder' in cls:
            t = c.select_one('.Header-nav-folder-title')
            nav.append({'label': txt(t), 'items': [{'label': txt(a), 'url': link(a['href'])} for a in c.select('.Header-nav-folder-item')]})
        elif c.name == 'a':
            nav.append({'label': txt(c), 'url': link(c['href'])})
    logo = s.select_one('.Header-branding-logo')
    social = [{'label': txt(a), 'url': link(a['href'])} for a in s.select('footer a') if 'squarespace.com' not in a.get('href', '')]
    return {
        'site_title': 'YWAM San Francisco Bay Area',
        'tagline': txt(s.select_one('.Header-tagline')),
        'logo': photo(logo.get('src') if logo else ''),
        'nav': nav,
        'footer_links': social,
        'footer_note': '',
        'form_email': '',
        'analytics_cloudflare_token': '',
        'analytics_ga4_id': '',
    }

if __name__ == '__main__':
    os.makedirs(os.path.join(CONTENT, 'pages'), exist_ok=True)
    report = []
    for f in sorted(os.listdir(RAW)):
        if not f.endswith('.html'): continue
        path, page, warns = convert(f)
        out = os.path.join(CONTENT, 'pages', (path.replace('/', '--') or 'home') + '.json')
        json.dump(page, open(out, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
        open(out, 'a').write('\n')
        report.append('%-50s %-6s %s' % (page['path'], page['type'], '; '.join(sorted(set(warns)))))
    st = settings()
    json.dump(st, open(os.path.join(CONTENT, 'settings.json'), 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
    print('\n'.join(report))
    print('photos:', len(_photo_cache))
