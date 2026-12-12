import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readEpub, type Book } from './books.ts';

/** A chapter of a book, as the Quiet Time app shows it: prose, and Scripture quotes with their reference. */
export type Block = { kind: 'text'; text: string } | { kind: 'quote'; text: string; ref: string };

const DAGBOOKS: Record<string, { title: string; slug: string }> =
  JSON.parse(readFileSync(join(import.meta.dirname, 'dagbooks.json'), 'utf8'));

// A paragraph that is only a reference: "Proverbs 25:23", "1 Corinthians 5:6", "Matthew 5:3-12", "Psalm 23:1 (KJV)".
const REF_ONLY = /^((?:[123]|I{1,3})?\s?[A-Z][a-z]+(?: of [A-Z][a-z]+)?)\s(\d+:\d+(?:\s*[-–]\s*\d+)?)(?:\s*\(\w+\))?$/;
const ROMAN: Record<string, string> = { '1': 'I', '2': 'II', '3': 'III' };
const FALLBACK = 'Psalms 1:1-6';

/** "1 Corinthians 5:6" → "I Corinthians 5:6", the names the Bible index uses; undefined when it isn't a reference. */
function asRef(paragraph: string): string | undefined {
  const m = paragraph.trim().match(REF_ONLY);
  if (!m) return undefined;
  const book = m[1].replace(/^([123])\s?/, (_, n: string) => `${ROMAN[n]} `).replace(/^Psalm$/, 'Psalms');
  return `${book} ${m[2].replace(/\s*[-–]\s*/, '-')}`;
}

export function blocks(paragraphs: string[]): Block[] {
  const out: Block[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const ref = i + 1 < paragraphs.length && !asRef(paragraphs[i]) ? asRef(paragraphs[i + 1]) : undefined;
    if (ref) { out.push({ kind: 'quote', text: paragraphs[i], ref: paragraphs[i + 1].trim() }); i++; }
    else out.push({ kind: 'text', text: paragraphs[i] });
  }
  return out;
}

export function firstRef(paragraphs: string[], real: (ref: string) => boolean = () => true): string | undefined {
  for (const p of paragraphs) { const r = asRef(p); if (r && real(r)) return r; }
  return undefined;
}

/** Each chapter's anchor: its first real reference, else the one before, else the next, else Psalm 1. */
export function anchors(chapters: { paragraphs: string[] }[], real?: (ref: string) => boolean): string[] {
  const own = chapters.map((c) => firstRef(c.paragraphs, real));
  return own.map((r, i) => r ?? own.slice(0, i).reverse().find(Boolean) ?? own.slice(i + 1).find(Boolean) ?? FALLBACK);
}

const FRONT = /^((table of )?contents|foreword)$/i;
const isContents = (paragraphs: string[]) => paragraphs.filter((p) => /^chapter\s+\d+/i.test(p)).length >= paragraphs.length / 2;

/** The chapters a plan reads, one a day: a contents list or a foreword is not a day's reading. */
export const planChapters = <C extends { name: string; paragraphs: string[] }>(chapters: C[]): C[] =>
  chapters.filter((c) => !FRONT.test(c.name.trim()) && !isContents(c.paragraphs));

export const slugFor = (epubTitle: string): string | undefined => DAGBOOKS[epubTitle]?.slug;
export const titleFor = (epubTitle: string): string | undefined => DAGBOOKS[epubTitle]?.title;

export type BookChapter = { name: string; blocks: Block[] };
export type BookShelf = { chapter(slug: string, n: number): BookChapter | null; cover(slug: string): Buffer | null };

/**
 * Chapters and covers by dagbooks.org slug, for the Quiet Time app's book plans. The EPUBs are read on first use.
 * ponytail: every book stays in memory once read (about 30 MB for all 131); evict if memory gets tight.
 */
export function bookShelf({ dir, coversDir, slugOf = slugFor }: { dir: string; coversDir: string; slugOf?: (title: string) => string | undefined }): BookShelf {
  let bySlug: Map<string, Book> | undefined;
  const shelf = () => (bySlug ??= new Map(
    readdirSync(dir).filter((f) => f.endsWith('.epub')).flatMap((f) => {
      const b = readEpub(join(dir, f));
      const slug = slugOf(b.title);
      return slug ? [[slug, b] as const] : [];
    }),
  ));
  return {
    chapter(slug, n) {
      const b = shelf().get(slug);
      const c = b && planChapters(b.chapters)[n - 1];
      return c && n >= 1 ? { name: c.name, blocks: blocks(c.paragraphs) } : null;
    },
    cover(slug) {
      // The slug becomes a filename: only the ones a book really has.
      if (!shelf().has(slug)) return null;
      const f = join(coversDir, `${slug}.jpg`);
      return existsSync(f) ? readFileSync(f) : null;
    },
  };
}
