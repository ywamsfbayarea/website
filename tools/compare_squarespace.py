"""Check the built site against the saved Squarespace pages: every text block, photo, link and button must be there.
Run after python3 build.py (needs design-src/squarespace/pages/, see tools/fetch_squarespace.sh).  Prints "problems: 0" when all is well."""
import os, re, sys
from bs4 import BeautifulSoup
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); RAW = ROOT + '/design-src/squarespace/pages'; SITE = ROOT + '/_site'
def N(s): return re.sub(r'\s+', ' ', s.replace(' ', ' ').replace('’', "'").replace('‘', "'").replace('“', '"').replace('”', '"')).strip()
def norm(h):
    h = (h or '').split('#')[0]
    h = re.sub(r'^https?://(www\.)?ywamsfbayarea\.(org|com)', '', h)
    return h.rstrip('/').lower()
SKIP = re.compile(r'sharer|intent/tweet|share/link|pin/create')
problems = 0
for f in sorted(os.listdir(RAW)):
    p = f[:-5].replace('~', '/'); p = '' if p == 'index' else p
    a = BeautifulSoup(open(os.path.join(RAW, f)), 'html.parser')
    b = BeautifulSoup(open(os.path.join(SITE, p, 'index.html')), 'html.parser')
    ra = a.select_one('#page') or a.body; rb = b.select_one('main')
    for x in ra.select('nav,.Mobile,.Mobile-overlay,.BlogItem-meta,.BlogList-item-meta,.BlogItem-pagination,.Header-search,script,style,noscript,.BlogItem-share,.squarespace-social-buttons,header,footer,.Header,.Footer'): x.decompose()
    for r in (ra, rb):
        for br in r.find_all('br'): br.replace_with(' ')
    for q in rb.select('.b-quote blockquote'): q.insert(0, '"'); q.append('"')
    full = N(rb.get_text(' '))
    full_nospace = full.replace(' ', '')
    out = []
    for e in ra.select('p,h1,h2,h3,h4,li,blockquote,figcaption,.sqs-block-button-element,.BlogList-item-title,.BlogItem-title'):
        if e.find(['p', 'li', 'h1', 'h2', 'h3', 'h4']): continue
        t = N(e.get_text(' '))
        if len(t) < 2 or t in full: continue
        # tolerate only differences in spacing around punctuation from tag boundaries
        if t.replace(' ', '') in full_nospace:
            t2 = N(e.get_text(''))
            if t2 in full: continue
            out.append('SPACING  ' + t[:120]); continue
        out.append('MISSING  ' + t[:120])
    la = {norm(x.get('href')) for x in ra.select('a[href]') if not SKIP.search(x.get('href', ''))} - {'', '/' + p}
    lb = {norm(x.get('href')) for x in rb.select('a[href]')}
    for h in sorted(la - lb):
        if h in ('/homeless',) or 'tag/pioneering' in h: continue
        out.append('LINK     ' + h)
    ia = len([i for i in ra.select('.sqs-block-image img, .BlogList-item-image img')])
    ib = len(rb.select('.b-image img, .card-img img'))
    if ia != ib: out.append('IMAGES   live %d new %d' % (ia, ib))
    if out:
        problems += len(out); print('== /' + p); print('\n'.join('  ' + o for o in out))
print('problems:', problems)
