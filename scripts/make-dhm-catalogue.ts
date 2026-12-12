/**
 * Writes the Quiet Time app's catalogue of Dag Heward-Mills books: titles, chapter names and each chapter's
 * anchor passage, no body text. Anchors are checked against the KJV, so the app can always read them.
 *
 *   node scripts/make-dhm-catalogue.ts <out.json> <quiet-time/content/kjv>
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readEpub } from '../src/books.ts';
import { anchors, planChapters, slugFor, titleFor } from '../src/bookplans.ts';

const [out, kjv] = process.argv.slice(2);
if (!out || !kjv) throw new Error('usage: make-dhm-catalogue.ts <out.json> <content/kjv>');
const dir = process.env.BOOKS_DIR ?? join(import.meta.dirname, '..', 'data', 'books');

const index: { name: string; file: string }[] = JSON.parse(readFileSync(join(kjv, 'index.json'), 'utf8'));
const verses = new Map<string, number[]>(); // book → verse count per chapter
const versesOf = (book: string) => {
  if (!verses.has(book)) {
    const f = index.find((b) => b.name === book)!.file;
    verses.set(book, JSON.parse(readFileSync(join(kjv, f), 'utf8')).chapters.map((c: { verses: unknown[] }) => c.verses.length));
  }
  return verses.get(book)!;
};
const real = (ref: string) => {
  const m = ref.match(/^(.+) (\d+):(\d+)(?:-(\d+))?$/);
  if (!m || !index.some((b) => b.name === m[1])) return false;
  const n = versesOf(m[1])[Number(m[2]) - 1];
  return n !== undefined && Number(m[3]) >= 1 && Number(m[4] ?? m[3]) <= n && Number(m[3]) <= Number(m[4] ?? m[3]);
};

const books = readdirSync(dir).filter((f) => f.endsWith('.epub')).flatMap((f) => {
  const b = readEpub(join(dir, f));
  const slug = slugFor(b.title);
  if (!slug) { console.warn(`No dagbooks.org slug for "${b.title}" (${f}); left out.`); return []; }
  const chapters = planChapters(b.chapters);
  const a = anchors(chapters, real);
  return [{ slug, title: titleFor(b.title)!, chapters: chapters.map((c, i) => ({ name: c.name, anchor: a[i] })) }];
}).sort((x, y) => x.title.localeCompare(y.title));

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(books, null, 1) + '\n');
console.log(`${books.length} books, ${books.reduce((n, b) => n + b.chapters.length, 0)} chapters → ${out}`);
