import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { vectorIndex, type Embed } from './vectors.ts';

export type Book = { title: string; chapters: { name: string; paragraphs: string[] }[] };
/** `url`: where anyone can get the whole book, free. */
/** `kind: 'sermon'`: a moment in a sermon (book = its title, url = YouTube at that minute). */
export type Excerpt = { book: string; chapter: string; text: string; url?: string; kind?: 'sermon' };
export type Books = { search(query: string, k?: number): Promise<Excerpt[]> };

/**
 * Each book's page on dagbooks.org, where Dag Heward-Mills's books are free, and the title it goes by there
 * (the EPUBs' own titles carry series codes like "TS2."). Keyed by the EPUB title; a new book without an
 * entry still works, just without a link.
 */
const DAGBOOKS: Record<string, { title: string; slug: string }> =
  JSON.parse(readFileSync(join(import.meta.dirname, 'dagbooks.json'), 'utf8'));

export function withLink(e: Excerpt): Excerpt {
  const link = DAGBOOKS[e.book];
  return link ? { ...e, book: link.title, url: `https://dagbooks.org/book/${link.slug}` } : e;
}

const ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ldquo: '“', rdquo: '”',
  lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…',
};
const text = (html: string) =>
  html.replace(/<br\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) =>
      e[0] !== '#' ? (ENTITIES[e.toLowerCase()] ?? all)
        : String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))))
    .replace(/\s+/g, ' ').trim();

/** Reads an EPUB with the system's unzip: title, then chapters in reading order, front matter skipped. */
export function readEpub(path: string): Book {
  const read = (inner: string) => execFileSync('unzip', ['-p', path, inner], { maxBuffer: 64 << 20 }).toString('utf8');
  const opfPath = read('META-INF/container.xml').match(/full-path="([^"]+)"/)![1];
  const opf = read(opfPath);
  const hrefs = new Map([...opf.matchAll(/<item\b[^>]*>/g)].map(([tag]) =>
    [tag.match(/\bid="([^"]+)"/)?.[1], tag.match(/\bhref="([^"]+)"/)?.[1]]));
  // Chapter names from the table of contents, by file name (it may say .html for an .xhtml file).
  const stem = (href: string) => posix.basename(decodeURIComponent(href.split('#')[0])).replace(/\.x?html?$/i, '');
  const ncxHref = opf.match(/<item\b[^>]*href="([^"]+\.ncx)"/)?.[1];
  const ncx = ncxHref ? read(posix.join(posix.dirname(opfPath), ncxHref)) : '';
  const contents = new Map<string, string>();
  for (const [, label, src] of ncx.matchAll(/<navLabel>\s*<text>([\s\S]*?)<\/text>[\s\S]*?<content\b[^>]*src="([^"]+)"/g))
    if (!contents.has(stem(src))) contents.set(stem(src), text(label));

  const chapters: Book['chapters'] = [];
  for (const [, id] of opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)) {
    const href = hrefs.get(id);
    if (!href) continue;
    const html = read(posix.join(posix.dirname(opfPath), decodeURIComponent(href)));
    const body = html.replace(/^[\s\S]*?<body[^>]*>/i, '');
    // Innermost text blocks only: a div that wraps other blocks is not a paragraph.
    const blocks = [...body.matchAll(/<(p|li|div)\b[^>]*>((?:(?!<(?:p|li|div)\b)[\s\S])*?)<\/\1>/gi)];
    const paragraphs = blocks.map(([, , p]) => text(p)).filter(Boolean);
    const all = paragraphs.join(' ');
    // Covers, contents and copyright pages: too short, a list of contents, or the publisher's notice.
    if (all.split(' ').length < 100 || /ISBN|All rights reserved/i.test(all) || /^(table of )?contents$/i.test(paragraphs[0])) continue;
    const top = body.slice(0, blocks[0]?.index ?? 0);
    const headings = [...top.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map(([, h]) => text(h)).filter(Boolean);
    const name = (headings.slice(0, 2).join(': ') || contents.get(stem(href)) || '').replace(/^CHAPTER\b/, 'Chapter');
    chapters.push({ name, paragraphs });
  }
  const title = text(opf.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/)?.[1] ?? '') || path;
  return { title, chapters };
}

/** Joins whole paragraphs into excerpts of up to `max` words, splitting a longer paragraph between sentences. */
export function chunk(book: Book, max = 250): Excerpt[] {
  const out: Excerpt[] = [];
  for (const { name, paragraphs } of book.chapters) {
    let current: string[] = [];
    let count = 0;
    const flush = () => {
      if (current.length) out.push({ book: book.title, chapter: name, text: current.join(' ') });
      current = [];
      count = 0;
    };
    const pieces = paragraphs.flatMap((p) => (p.split(' ').length > max ? p.split(/(?<=[.!?…]["”’]?)\s+/) : [p]));
    for (const p of pieces) {
      const n = p.split(' ').length;
      if (count && count + n > max) flush();
      current.push(p);
      count += n;
    }
    flush();
  }
  return out;
}

/** Every .epub in `dir`, searchable by meaning. Reading and indexing happen once per set of files. */
export async function loadBooks(opts: { dir: string; embed: Embed; cacheDir: string }): Promise<Books> {
  const { dir, embed, cacheDir } = opts;
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.epub')).sort() : [];
  if (!files.length) return { search: async () => [] };

  const key = createHash('sha256')
    .update(files.map((f) => `${f}:${statSync(join(dir, f)).size}`).join('\n')).digest('hex').slice(0, 12);
  const cache = join(cacheDir, `books-${key}`);
  let excerpts: Excerpt[];
  if (existsSync(`${cache}.json`)) {
    excerpts = JSON.parse(readFileSync(`${cache}.json`, 'utf8'));
  } else {
    excerpts = files.flatMap((f) => chunk(readEpub(join(dir, f))));
    mkdirSync(dirname(cache), { recursive: true });
    writeFileSync(`${cache}.json`, JSON.stringify(excerpts));
  }
  const nearest = await vectorIndex(excerpts.map((e) => `${e.book}. ${e.chapter}. ${e.text}`), embed, `${cache}.f32`);
  return { search: async (query, k = 4) => (await nearest(query, k)).map(([i]) => withLink(excerpts[i])) };
}
