"""Each book's cover, from its EPUB, as <slug>.jpg 600 px tall, for the Quiet Time app's book plans.

    python3 scripts/make-dhm-covers.py data/books data/covers

The slug is the dagbooks.org one, matched to the EPUB by title through src/dagbooks.json. Needs Pillow.
"""
import html, io, json, os, re, sys, zipfile
from PIL import Image

books_dir, out_dir = sys.argv[1], sys.argv[2]
here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
dagbooks = json.load(open(os.path.join(here, 'src', 'dagbooks.json')))
os.makedirs(out_dir, exist_ok=True)
made = 0
for f in sorted(os.listdir(books_dir)):
    if not f.endswith('.epub'):
        continue
    z = zipfile.ZipFile(os.path.join(books_dir, f))
    opf = next(n for n in z.namelist() if n.endswith('.opf'))
    title = re.search(r'<dc:title[^>]*>([\s\S]*?)</dc:title>', z.read(opf).decode('utf8', 'ignore'))
    # Same cleanup as readEpub: entities decoded, line breaks and runs of spaces collapsed.
    name = re.sub(r'\s+', ' ', html.unescape(title.group(1))).strip() if title else ''
    slug = dagbooks.get(name, {}).get('slug')
    image = next((n for n in z.namelist() if re.search(r'\.(jpe?g|png)$', n, re.I)), None)
    if not slug or not image:
        print(f'skipped {f}', file=sys.stderr)
        continue
    im = Image.open(io.BytesIO(z.read(image))).convert('RGB')
    im = im.resize((round(im.width * 600 / im.height), 600), Image.LANCZOS)
    im.save(os.path.join(out_dir, f'{slug}.jpg'), quality=82, optimize=True)
    made += 1
print(f'{made} covers → {out_dir}')
