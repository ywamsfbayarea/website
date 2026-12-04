#!/bin/sh
# Save every old Squarespace page (listed in design-src/squarespace/all.txt) into design-src/squarespace/pages/
# for tools/import_squarespace.py and tools/compare_squarespace.py. Only works while ywamsfbayarea.org is still on Squarespace.
cd "$(dirname "$0")/../design-src/squarespace" || exit 1
mkdir -p pages
while read -r u; do
  p=${u#https://ywamsfbayarea.org/}; f=$(printf '%s' "$p" | tr '/' '~'); [ -z "$f" ] && f=index
  curl -sS -A "Mozilla/5.0 (YWAM Bay Area site migration)" -o "pages/$f.html" "$u" || echo "failed: $u"
done < all.txt
