"""Check every internal link, image and script in _site/ points to a file that exists. Run after build.py."""
import os, re, sys, html, urllib.parse
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), os.environ.get('OUT', '_site'))
BASE = os.environ.get('BASE', '/')
bad = {}
for d, _, files in os.walk(OUT):
    for f in files:
        if not f.endswith('.html') or '/admin' in d: continue
        p = os.path.join(d, f); s = open(p, encoding='utf-8').read()
        for m in re.finditer(r'(?:href|src)="([^"]+)"|srcset="([^"]+)"', s):
            vals = [m.group(1)] if m.group(1) else [x.strip().split(' ')[0] for x in m.group(2).split(',')]
            for v in vals:
                v = html.unescape(v)
                if not v.startswith(BASE) or v.startswith('//'): continue
                path = urllib.parse.unquote(v[len(BASE) - 1:].split('#')[0].split('?')[0])
                t = os.path.join(OUT, path.lstrip('/'))
                if path.endswith('/'): t = os.path.join(t, 'index.html')
                if not os.path.exists(t): bad.setdefault(path, set()).add(os.path.relpath(p, OUT))
for k, v in sorted(bad.items()): print('MISSING', k, '<-', ', '.join(sorted(v))[:200])
print('%d missing targets' % len(bad)); sys.exit(1 if bad else 0)
