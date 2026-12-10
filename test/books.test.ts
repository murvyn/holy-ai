import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readEpub, chunk, loadBooks } from '../src/books.ts';
import type { Embed } from '../src/library.ts';

const dir = mkdtempSync(join(tmpdir(), 'holy-books-'));
const shelf = join(dir, 'shelf');
mkdirSync(shelf);
const epub = join(shelf, 'loyalty.epub');
execFileSync('zip', ['-qrX', epub, 'mimetype', 'META-INF', 'OEBPS'], { cwd: join(import.meta.dirname, 'fixtures', 'epub') });

test('reads the title and the chapters in reading order, skipping front matter', () => {
  const book = readEpub(epub);
  assert.equal(book.title, 'Loyalty & Faith');
  assert.deepEqual(book.chapters.map((c) => c.name), ['Chapter 1: Why Loyalty?', 'Chapter 2: Stages']);
  const first = book.chapters[0].paragraphs[0];
  assert.match(first, /^Loyalty is the “first” thing & more\. alpha/);
  assert.doesNotMatch(book.chapters.map((c) => c.paragraphs.join(' ')).join(' '), /<|copyright|ISBN/);
});

test('text in plain divs, with the chapter name from the table of contents', () => {
  const other = join(dir, 'catch.epub');
  execFileSync('zip', ['-qrX', other, 'mimetype', 'META-INF', 'OEBPS'], { cwd: join(import.meta.dirname, 'fixtures', 'epub2') });
  const book = readEpub(other);
  assert.deepEqual(book.chapters.map((c) => [c.name, c.paragraphs.length]), [['Chapter 1 - Soaking', 2]]);
});

test('a paragraph longer than the limit is split between sentences', () => {
  const parts = chunk({ title: 'T', chapters: [{ name: 'c', paragraphs: ['One two three four. '.repeat(150).trim()] }] }, 250);
  assert.ok(parts.length >= 3);
  assert.ok(parts.every((p) => p.text.split(' ').length <= 250 && p.text.endsWith('four.')));
});

test('chunks break between paragraphs, near the word limit', () => {
  const parts = chunk(readEpub(epub), 250);
  assert.deepEqual(parts.map((p) => [p.chapter, p.text.split(' ').length]), [
    ['Chapter 1: Why Loyalty?', 247],
    ['Chapter 1: Why Loyalty?', 120],
    ['Chapter 2: Stages', 400],
  ]);
  assert.ok(parts.every((p) => p.book === 'Loyalty & Faith'));
});

test('search finds the closest excerpt, and the index is cached', async () => {
  let embedded = 0;
  const embed: Embed = async (texts) => {
    embedded += texts.length;
    return texts.map((t) => Float32Array.from(['alpha', 'beta', 'gamma', 'delta'].map((w) => t.split(w).length - 1)));
  };
  const cacheDir = join(dir, 'cache');
  const books = await loadBooks({ dir: shelf, embed, cacheDir });
  const [best] = await books.search('delta', 1);
  assert.equal(best.chapter, 'Chapter 2: Stages');
  assert.equal(best.book, 'Loyalty & Faith');
  embedded = 0;
  await (await loadBooks({ dir: shelf, embed, cacheDir })).search('beta', 1);
  assert.equal(embedded, 1);
});

test('no books folder means no excerpts, not an error', async () => {
  const books = await loadBooks({ dir: join(dir, 'missing'), embed: async () => [], cacheDir: join(dir, 'cache') });
  assert.deepEqual(await books.search('anything'), []);
});

test('an excerpt carries the book’s clean title and its free page on dagbooks.org', async () => {
  const { withLink } = await import('../src/books.ts');
  assert.deepEqual(withLink({ book: 'TS2. Hope Secrets', chapter: 'Chapter 1', text: 'Hope.' }), {
    book: 'Hope Secrets', chapter: 'Chapter 1', text: 'Hope.', url: 'https://dagbooks.org/book/hope-secrets',
  });
  const unknown = { book: 'Some Other Book', chapter: '', text: 'x' };
  assert.deepEqual(withLink(unknown), unknown);
});
