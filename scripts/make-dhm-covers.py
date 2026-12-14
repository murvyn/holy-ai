"""Each book's cover, from its EPUB, as <slug>.jpg 600 px tall, for the Quiet Time app's book plans.

    python3 scripts/make-dhm-covers.py data/books data/covers

The slug is the dagbooks.org one, matched to the EPUB by title through src/dagbooks.json. Needs Pillow.
"""
import html, io, json, os, posixpath, re, sys, zipfile
from urllib.parse import unquote
from PIL import Image

books_dir, out_dir = sys.argv[1], sys.argv[2]
here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
dagbooks = json.load(open(os.path.join(here, 'src', 'dagbooks.json')))
os.makedirs(out_dir, exist_ok=True)
made = 0


def cover_of(z, opf, x):
    """The image the EPUB declares as its cover (EPUB 2 <meta name="cover">, EPUB 3 cover-image); else its first image.
    The first image alone is wrong for some books: a table or figure from inside comes before the cover."""
    href = None
    m = re.search(r'<meta[^>]*name="cover"[^>]*content="([^"]+)"', x) or re.search(r'<meta[^>]*content="([^"]+)"[^>]*name="cover"', x)
    if m:
        item = next((i for i in re.findall(r'<item\b[^>]*>', x) if re.search(r'\bid="%s"' % re.escape(m.group(1)), i)), None)
        href = item and re.search(r'href="([^"]+)"', item).group(1)
    if not href:
        item = next((i for i in re.findall(r'<item\b[^>]*>', x) if 'cover-image' in i), None)
        href = item and re.search(r'href="([^"]+)"', item).group(1)
    if href:
        path = posixpath.normpath(posixpath.join(posixpath.dirname(opf), unquote(href)))
        if path in z.namelist():
            return path
    return next((n for n in z.namelist() if re.search(r'\.(jpe?g|png)$', n, re.I)), None)


for f in sorted(os.listdir(books_dir)):
    if not f.endswith('.epub'):
        continue
    z = zipfile.ZipFile(os.path.join(books_dir, f))
    opf = next(n for n in z.namelist() if n.endswith('.opf'))
    x = z.read(opf).decode('utf8', 'ignore')
    title = re.search(r'<dc:title[^>]*>([\s\S]*?)</dc:title>', x)
    # Same cleanup as readEpub: entities decoded, line breaks and runs of spaces collapsed.
    name = re.sub(r'\s+', ' ', html.unescape(title.group(1))).strip() if title else ''
    slug = dagbooks.get(name, {}).get('slug')
    image = cover_of(z, opf, x)
    if not slug or not image:
        print(f'skipped {f}', file=sys.stderr)
        continue
    im = Image.open(io.BytesIO(z.read(image))).convert('RGB')
    im = im.resize((round(im.width * 600 / im.height), 600), Image.LANCZOS)
    im.save(os.path.join(out_dir, f'{slug}.jpg'), quality=82, optimize=True)
    made += 1
print(f'{made} covers → {out_dir}')
