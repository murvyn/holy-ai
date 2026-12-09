import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { vectorIndex, type Embed } from './vectors.ts';

export { ollamaEmbed, type Embed } from './vectors.ts';
export type Verse = { ref: string; text: string };
export type Library = {
  version: string;
  verse(ref: string): Verse | undefined;
  /** "Romans 8:28-29" -> two verses; [] if any of them doesn't exist. */
  expand(ref: string): Verse[];
  /** Passages, best first. */
  search(query: string, k?: number): Promise<Verse[][]>;
};

const bookKey = (name: string) =>
  name.toLowerCase().replace(/\s+/g, ' ').trim()
    .replace(/^([123]) /, (_, n) => 'i'.repeat(Number(n)) + ' ')
    .replace(/^psalm$/, 'psalms')
    .replace(/^revelation$/, 'revelation of john');

export async function loadLibrary(
  opts: { content: string; version: string; embed?: Embed; cacheDir: string },
): Promise<Library> {
  const { content, version, embed, cacheDir } = opts;
  const bible = JSON.parse(readFileSync(join(content, 'grounding', 'versions', `${version}.json`), 'utf8'));

  const verses: (Verse & { chapter: string })[] = [];
  const index = new Map<string, number>();
  for (const book of bible.books) {
    for (const c of book.chapters) {
      for (const v of c.verses) {
        index.set(`${bookKey(book.name)} ${c.chapter}:${v.verse}`, verses.length);
        verses.push({ ref: `${book.name} ${c.chapter}:${v.verse}`, text: v.text, chapter: `${book.name} ${c.chapter}` });
      }
    }
  }
  const books = [...new Set(bible.books.map((b: { name: string }) => bookKey(b.name)))] as string[];
  // "Coloss" or "1 Cor": a shortened name is fine as long as only one book starts that way.
  const findBook = (name: string) => {
    const key = bookKey(name);
    if (books.includes(key)) return key;
    const starts = books.filter((b) => b.startsWith(key));
    return starts.length === 1 ? starts[0] : key;
  };
  const at = (i: number): Verse => ({ ref: verses[i].ref, text: verses[i].text });

  const expand = (ref: string): Verse[] => {
    const m = ref.replace(/[‐-―]/g, '-').trim().match(/^(.+?)\s+(\d+):(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) return [];
    const [, book, chapter, from, to = from] = m;
    const out: Verse[] = [];
    for (let n = Number(from); n <= Number(to); n++) {
      const i = index.get(`${findBook(book)} ${chapter}:${n}`);
      if (i === undefined) return [];
      out.push(at(i));
    }
    return out;
  };

  // Without embed this version only supplies verse text; search finds nothing.
  const nearest = embed ? await vectorIndex(verses.map((v) => v.text), embed, join(cacheDir, `index-${version}.f32`)) : async () => [];

  return {
    version,
    expand,
    verse: (ref) => expand(ref)[0],
    async search(query, k = 8) {
      const hits = await nearest(query, k);

      // Widen each hit by a verse either side (same chapter), then merge windows that touch.
      let spans: { from: number; to: number; rank: number }[] = [];
      hits.forEach((i, rank) => {
        const same = (j: number) => verses[j]?.chapter === verses[i].chapter;
        let span = { from: same(i - 1) ? i - 1 : i, to: same(i + 1) ? i + 1 : i, rank };
        spans = spans.filter((s) => {
          const touches = verses[s.from].chapter === verses[i].chapter && s.from <= span.to + 1 && span.from <= s.to + 1;
          if (touches) span = { from: Math.min(s.from, span.from), to: Math.max(s.to, span.to), rank: Math.min(s.rank, span.rank) };
          return !touches;
        });
        spans.push(span);
      });
      return spans.sort((a, b) => a.rank - b.rank)
        .map((s) => Array.from({ length: s.to - s.from + 1 }, (_, n) => at(s.from + n)));
    },
  };
}
