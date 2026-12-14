import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { vectorIndex, type Embed } from './vectors.ts';

export { ollamaEmbed, type Embed } from './vectors.ts';
export type Verse = { ref: string; text: string };
export type Library = {
  version: string;
  verse(ref: string): Verse | undefined;
  /** "Romans 8:28-29" -> two verses; [] if any of them doesn't exist. */
  expand(ref: string): Verse[];
  /** Passages, best first; with `chapters` ("John 3"), only from those; with `minScore`, only close matches. */
  search(query: string, k?: number, chapters?: string[], minScore?: number): Promise<Verse[][]>;
};

/** Quiet Time's KJV (content/kjv): one file per book, listed in index.json, read as one Bible. */
function readKjv(dir: string) {
  const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as { displayName: string; file: string }[];
  return {
    books: index.map((row) => ({
      name: row.displayName,
      chapters: (JSON.parse(readFileSync(join(dir, row.file), 'utf8')) as { chapters: unknown[] }).chapters,
    })),
  };
}

const SHORT: Record<string, string> = {
  jn: 'john', jhn: 'john', mt: 'matthew', mk: 'mark', mrk: 'mark', lk: 'luke', jas: 'james',
  dt: 'deuteronomy', jdg: 'judges', phm: 'philemon', php: 'philippians', pss: 'psalms',
  // "Phil" starts both Philippians and Philemon; by convention it is Philippians.
  phil: 'philippians', phlm: 'philemon',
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
  const file = join(content, 'grounding', 'versions', `${version}.json`);
  const bible = !existsSync(file) && version === 'KJV' ? readKjv(join(content, 'kjv')) : JSON.parse(readFileSync(file, 'utf8'));

  const verses: (Verse & { chapter: string; key: string })[] = [];
  const index = new Map<string, number>();
  for (const book of bible.books) {
    for (const c of book.chapters) {
      for (const v of c.verses) {
        index.set(`${bookKey(book.name)} ${c.chapter}:${v.verse}`, verses.length);
        verses.push({ ref: `${book.name} ${c.chapter}:${v.verse}`, text: v.text, chapter: `${book.name} ${c.chapter}`, key: `${bookKey(book.name)} ${c.chapter}` });
      }
    }
  }
  const books = [...new Set(bible.books.map((b: { name: string }) => bookKey(b.name)))] as string[];
  // "Coloss" or "1 Cor": a shortened name is fine as long as only one book starts that way.
  const findBook = (name: string) => {
    // Short forms that aren't the start of the name ("Jn" for John), after any "I"/"II"/"III".
    const key = bookKey(name).replace(/^((?:i{1,3} )?)(\S+)$/, (all, n: string, rest: string) => (SHORT[rest] ? n + SHORT[rest] : all));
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
    async search(query, k = 8, chapters, minScore = -1) {
      const keep = chapters && new Set(chapters.map((c) => {
        const m = c.trim().match(/^(.+?)\s+(\d+)$/);
        return m ? `${findBook(m[1])} ${m[2]}` : '';
      }));
      const hits = (await nearest(query, k, keep && ((i) => keep.has(verses[i].key)))).filter(([, s]) => s >= minScore).map(([i]) => i);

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
