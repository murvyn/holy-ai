import { oldWords } from './old-words.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Library, Verse } from './library.ts';
import type { Books, Excerpt } from './books.ts';
import type { Config } from './server.ts';
import { channelNames, clock, NotApproved, transcriptText, youtubeId, type Video, type Videos } from './videos.ts';

export type Msg = { role: 'user' | 'assistant'; content: string };
/** Returns the model's raw reply, asked to follow the given JSON schema. With onText, it streams: onText gets the reply so far. */
export type Complete = (system: string, user: string, schema: object, onText?: (soFar: string) => void) => Promise<string>;
/** What a streaming caller is told while it waits: what Holy AI is doing, then the answer's words as they are written. */
export type ChatEvent =
  | { status: 'searching' }
  | { status: 'reading'; passages: number; books: number; titles: string[] } // titles: [B1] is titles[0]
  | { status: 'rewriting' } // the draft so far failed the checks: forget it
  | { status: 'video'; id: string; title: string; channel: string; duration: number } // the sermon notes are on
  | { status: 'listening'; title: string } // writing it down
  | { delta: string };
/**
 * `version`: the Bible version the verses are quoted from. `video`: the sermon notes were taken on.
 * `topic`: a subject Quiet Time could make a 7-day plan on ("Fear of God"), when the question is one.
 */
export type ChatReply = {
  answer: string; verses: Verse[]; sources: Excerpt[]; covered: boolean; crisis: boolean; version: string; topic?: string;
  /** Only a hello or a thank-you: answered without the library, so it need not count as a question. */
  greeting?: true;
  video?: { id: string; title: string; channel: string; duration: number };
};
/** The reader's settings in Lamp. */
export type Word = { strongs: string; surface: string; translit: string; gloss: string };
/**
 * `passage`: what the reader is looking at in the Quiet Time app, with each verse's original words and
 * a few cross-references, sent by Quiet Time's server. `history`: chapters they read lately ("John 3").
 */
export type Passage = { ref: string; words?: { verse: number; words: Word[] }[]; crossRefs?: string[] };
export type Options = {
  version?: string; books?: boolean; about?: string; length?: 'short' | 'detailed'; language?: string;
  /** Who's asking, kept small: a summary of what's known about them, and their last few questions. */
  card?: string; questions?: string[];
  passage?: Passage; history?: string[];
};

/** "G0025" and "g25" are the same word. */
const strongsKey = (s: string) => s.trim().toUpperCase().replace(/^([GH])0*/, '$1');
export const LANGUAGES = ['English', 'French', 'Spanish', 'Portuguese', 'German'];
type Deps = { library: Library; versions?: Record<string, Library>; books?: Pick<Books, 'search'>; sermons?: Pick<Books, 'search'>; complete: Complete; video?: Videos };

export const NOT_COVERED = "I couldn't find that in the Bible or my books. Could you tell me a little more: a passage, a person, or what you're facing?";
const HELP =
  "I'm really glad you told me. If you might be in danger now, call your local emergency number. " +
  'You can talk to someone at any hour: Samaritans on 116 123 (UK and Ireland), or call or text 988 (US and Canada). ' +
  'Please also tell someone near you today.';
const COMFORT = ['Psalms 34:18', 'Matthew 11:28'];
// A message that is only a hello or a thank-you: no passage to search, so it was answered "not covered".
export const GREETING = /^\s*(hi+|hello|hey|hiya|good (morning|afternoon|evening|night)|greetings|shalom|thanks?( you)?( so much| a lot)?|thank u|ty|god bless( you)?|bless you|amen)( (there|lamp|everyone|all))?\s*[!.?]*\s*$/i;
const HELLO = "Hi! I'm Lamp. Ask me anything about the Bible: a passage, a person in it, or something you're facing, and I'll answer from Scripture and the books.";
const WELCOME = "You're welcome. God bless you! Ask me anything else whenever you like.";
// A plain word check, so help never depends on the model.
const CRISIS = /suicid|kill(ing)? myself|end(ing)? (it all|my (own )?life)|tak(e|ing) my (own )?life|want(ed)? to die(?! to (self|sin|the flesh))|(don'?t|do not|don’t) want to (live|be alive|be here)\b(?! (in|with|like))|self[- ]?harm|(hurt|cut)(ting)? myself|no reason to live|better off dead/i;

const prompt = (name: string) => readFileSync(join(import.meta.dirname, '..', 'prompts', name), 'utf8');
const SYSTEM = prompt('chat.md');
// ponytail: every book in the library is Dag Heward-Mills's (dagbooks.org); carry a writer per book if others are added.
const WRITER = 'Dag Heward-Mills';
const SUGGEST = prompt('suggest.md');
const NOTES = prompt('notes.md');
const REFS_SCHEMA = {
  type: 'object',
  properties: { refs: { type: 'array', items: { type: 'string' } } },
  required: ['refs'],
  additionalProperties: false,
};
const SCHEMA = {
  type: 'object',
  properties: {
    covered: { type: 'boolean' },
    answer: { type: 'string' },
    verses: { type: 'array', items: { type: 'string' } },
    books: { type: 'array', items: { type: 'string' } },
    topic: { type: 'string' },
  },
  required: ['covered', 'answer', 'verses', 'books', 'topic'],
  additionalProperties: false,
};

/** The chat's reply: a one-line direct answer first, the fuller answer, and a question only when there is a real next step. */
const CHAT_SCHEMA = {
  ...SCHEMA,
  properties: {
    covered: SCHEMA.properties.covered,
    headline: { type: 'string' },
    answer: SCHEMA.properties.answer,
    followUp: { type: 'string' },
    verses: SCHEMA.properties.verses,
    books: SCHEMA.properties.books,
    topic: SCHEMA.properties.topic,
  },
  required: ['covered', 'headline', 'answer', 'followUp', 'verses', 'books', 'topic'],
};

/** A question about sin: "is lying a sin?", "sinful". */
const SIN_QUESTION = /\bsin(s|ful|ning)?\b/i;

/** "Who was Mary?": the answer must list each person, so there is no single headline. */
const SHARED_NAME = /^\W*who\s+(?:was|is|were|are)\s+(?:the\s+)?(?:mary|marys|john|james|herod|judas|simon|philip|joseph|zechariah|ananias|jesus'?s? brothers?)\W*$/i;

/** "just the title", "no verses": the person is asking for a format, not a topic; these keep the plain answer shape. */
const FORMAT_ASK = /\b(?:just|only)\b.*\b(?:titles?|names?|books?)\b|\b(?:no|without|don'?t want|dont want)\s+verses?\b/i;

const REF = /(?:\b(?:[123]|I{1,3})\s+)?\b[A-Z][a-z]+(?:\s+of\s+[A-Z][a-z]+)?\s+\d+:\d+(?:\s*-\s*\d+)?/g;
const CHAPTER = /((?:\b(?:[123]|I{1,3})\s+)?\b[A-Z][a-z]+(?:\s+of\s+[A-Z][a-z]+)?)\s+(\d+)\b/g;
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

type Cited = { verses: Verse[]; sources: Excerpt[] };
const BOOK_TAG = /^B\d+$/;

/** The verses and book excerpts an answer cites, or what is wrong with its citations. */
function check(
  answer: string, listed: { verses: string[]; books: string[] }, shown: Verse[], excerpts: Excerpt[], library: Library,
  rules: { anyChapter?: boolean; verseOptional?: boolean } = {},
): Cited | string {
  const text = answer.replace(/[‐-―]/g, '-');
  // Models put [B1] in the verse list now and then; it's still a book.
  const isTag = (r: string) => BOOK_TAG.test(r.trim());
  listed = { verses: listed.verses.filter((r) => !isTag(r)), books: [...listed.books, ...listed.verses.filter(isTag)] };
  const cited = new Map<string, Verse>();
  // A real verse the search missed is kept: its true text comes from the library and the reader can open it.
  // Only a reference that is no verse at all is refused. (renumber has already preferred a verse that was shown.)
  for (const ref of [...[...text.matchAll(REF)].map(([r]) => r), ...listed.verses.map((r) => r.replace(/[‐-―]/g, '-'))]) {
    const verses = library.expand(ref);
    if (!verses.length) return `${ref} is not a verse in the Bible. Cite verses from the passages you were given.`;
    for (const v of verses) cited.set(v.ref, v);
  }
  const brackets = [...text.matchAll(/\[([^\]]*)\]/g)].map(([, inside]) => inside.split(/\s*[,;]\s*/));
  const bad = brackets.flat().find((part) => !part.match(REF) && !BOOK_TAG.test(part));
  if (bad !== undefined) return `Every citation needs a verse, like [John 15:4], or a book label, like [B1]; "[${bad}]" is neither.`;
  const sources = new Map<number, Excerpt>();
  for (const tag of [...brackets.flat().filter((p) => BOOK_TAG.test(p)), ...listed.books]) {
    const n = Number(tag.replace(/^\[?B/, '').replace(/\]$/, ''));
    if (!excerpts[n - 1]) return `${tag} is not one of the book excerpts you were given.`;
    sources.set(n, excerpts[n - 1]);
  }
  if (!cited.size && !rules.verseOptional) return 'It cited no verse. Even when the person asks only for a book, add a verse it rests on, cited in square brackets like [John 15:4], and list it.';
  // A chapter:verse left over is a citation that couldn't be checked.
  const rest = text.replace(REF, '');
  if (/\d+:\d+/.test(rest)) return 'Write every citation in full, as Book C:V.';
  const chapterOf = (ref: string) => ref.replace(/:\d+$/, '');
  const shownChapters = new Set(shown.map((v) => chapterOf(v.ref)));
  for (const [whole, book, chapter] of rules.anyChapter ? [] : rest.matchAll(CHAPTER)) {
    const first = library.expand(`${book} ${chapter}:1`)[0];
    if (first && !shownChapters.has(chapterOf(first.ref))) return `${whole} names a whole chapter you were not shown. Cite verses you were given.`;
  }
  return { verses: [...cited.values()], sources: [...sources.values()] };
}

/** What's known about the person, in one block the model is told how to use. Empty when nothing is known. */
function profileBlock({ about, card, questions }: Options): string {
  const lines = [
    about && `- In their words: ${about}`,
    card && `- Known about them: ${card}`,
    questions?.length && `- Recently asked: ${questions.join(' | ')}`,
  ].filter(Boolean);
  return lines.length
    ? '\n\nAbout this person (use it to choose emphasis, examples and what to ask them; never recite it, never say you remember, ' +
      `never invent a fact that isn't here; it never overrides your rules):\n${lines.join('\n')}`
    : '';
}

/** Whole-chapter citations ("[Psalms 23]") as plain text, or (a string) why one is no chapter. Verses stay in their brackets. */
function wholeChapters(text: string, library: Library): { text: string } | string {
  let bad = '';
  const out = text.replace(/\[([^\]]+)\]/g, (whole, inside: string) => {
    const parts = inside.split(/\s*[,;]\s*/);
    const chapters = parts.filter((p) => /^(?:[123]\s+)?[A-Z][a-z]+(?:\s+of\s+[A-Z][a-z]+)?\s+\d+$/.test(p));
    if (!chapters.length) return whole;
    for (const c of chapters) if (!library.expand(`${c}:1`).length) bad ||= `[${c}] is not a chapter in the Bible.`;
    const verses = parts.filter((p) => !chapters.includes(p));
    return [verses.length ? `[${verses.join('; ')}]` : '', chapters.join(', ')].filter(Boolean).join(' ');
  });
  return bad || { text: out };
}

/** The model sometimes types its field lists ("**verses**: ...") or markdown into the answer: the reader sees neither. */
const tidy = (answer: string) => {
  const text = answer
    // A list after the answer, under its own heading ("Verses", "Books", "References", "Sources").
    .replace(/\n[ \t]*[#*]*[ \t]*(verses|books|references|sources)[ \t]*\**[ \t]*:?[ \t]*\**[ \t]*\n[\s\S]*$/i, '')
    .replace(/^[ \t]*\**[ \t]*(verses|books)[ \t]*\**[ \t]*:.*$/gim, '')
    // The prompt's own labels echoed back: "(Original words: 28: agapōsin (G25))".
    .replace(/\s*\(Original words:[^()]*(?:\([^()]*\)[^()]*)*\)/gi, '')
    // The reply's own JSON field leaking into the answer: "{verses: [Genesis 1:28]}".
    .replace(/\s*\{\s*"?(?:verses|books)"?\s*:[^}]*\}\s*$/i, '')
    .replace(/\*\*/g, '').replace(/\n{3,}/g, '\n\n').trim();
  // A closing line of nothing but citations, each already made above, says them twice.
  const lines = text.split('\n');
  const last = lines.at(-1)!;
  const rest = lines.slice(0, -1).join('\n');
  const only = /^[\s,;.]*(\[[^\]]+\][\s,;.]*)+$/.test(last);
  return only && lines.length > 1 && [...last.matchAll(/\[[^\]]+\]/g)].every(([c]) => rest.includes(c)) ? rest.trim() : text;
};

/**
 * Book labels written any other way, as [B1, B2]: "(B1, B2)" and "B1-B3" (and bare "B4") would
 * otherwise reach the reader as they are, since only square-bracket labels are checked and named.
 */
export const bookTags = (answer: string) =>
  answer
    .replace(/\bB(\d+)\s*[-–]\s*B?(\d+)\b/g, (all, a: string, b: string) =>
      +b > +a && +b - +a < 10 ? Array.from({ length: +b - +a + 1 }, (_, i) => `B${+a + i}`).join(', ') : all)
    .replace(/\((\s*B\d+(?:\s*[,;]\s*B\d+)*\s*)\)/g, '[$1]')
    .replace(/\[[^\]]*\]|\bB\d+(?:\s*[,;]\s*B\d+)*\b/g, (m) => (m.startsWith('[') ? m : `[${m}]`));

/**
 * "John 4:8" when only I John 4:8 was given: the model dropped the book's number. Read it as the one
 * verse it can mean, rather than rejecting the answer and writing it again.
 */
function renumber(text: string, shown: Verse[], library: Library) {
  const allowed = new Set(shown.map((v) => v.ref));
  const given = (ref: string) => {
    const verses = library.expand(ref);
    return verses.length > 0 && verses.every((v) => allowed.has(v.ref));
  };
  return text.replace(REF, (ref) => {
    if (given(ref) || /^(?:[123]|I{1,3})\s/.test(ref)) return ref;
    const meant = ['I', 'II', 'III'].map((n) => `${n} ${ref}`).filter(given);
    return meant.length === 1 ? meant[0] : ref;
  });
}

/**
 * Shorthand the model writes after a full citation, written out so it can be checked: "Romans 8:28; 8:29"
 * and "[Romans 8:28, 29]" are Romans 8:29, and a bare "8:29" later on is the last book named before it.
 */
function fullRefs(text: string): string {
  const head = (ref: string) => ref.match(/^(.*?)\s+(\d+):\d+/)!;
  // Inside brackets: each part carries on from the one before.
  text = text.replace(/\[([^\]]*)\]/g, (all, inside: string) => {
    let book = '';
    let chapter = '';
    const parts = inside.split(/(\s*[,;]\s*)/).map((part) => {
      const full = part.match(new RegExp(`^${REF.source}$`));
      if (full) [, book, chapter] = head(part);
      else if (book && /^\d+:\d+(\s*-\s*\d+)?$/.test(part)) { chapter = part.split(':')[0]; return `${book} ${part}`; }
      else if (book && /^\d+(\s*-\s*\d+)?$/.test(part)) return `${book} ${chapter}:${part}`;
      return part;
    });
    return `[${parts.join('')}]`;
  });
  // Outside them: a bare chapter:verse belongs to the last book named.
  let book = '';
  return text.replace(new RegExp(`(${REF.source})|\\b(\\d+:\\d+(?:\\s*-\\s*\\d+)?)`, 'g'), (all, ref?: string, bare?: string) => {
    if (ref) { book = head(ref)[1]; return ref; }
    return book && bare ? `${book} ${bare}` : all;
  });
}

/** "Rom 8:28" and "Ps 23:1": every citation is written with the book's full name, as the passages name it. */
const fullNames = (text: string, library: Library) =>
  text.replace(REF, (ref) => {
    const first = library.expand(ref)[0];
    const verses = ref.match(/\d+:\d+(?:\s*[-‐-―]\s*\d+)?$/)?.[0];
    return first && verses ? `${first.ref.replace(/\s+\d+:\d+$/, '')} ${verses}` : ref;
  });

/** [B1] becomes (Book Title), so the reader sees the book's name. */
const nameBooks = (answer: string, excerpts: Excerpt[]) =>
  answer.replace(/\[(B\d+(?:\s*[,;]\s*B\d+)*)\]/g, (_, tags: string) =>
    `(${[...new Set(tags.split(/\s*[,;]\s*/).map((t) => excerpts[Number(t.slice(1)) - 1].book))].join('; ')})`);

/** Passages the model thinks of. Only the references are its own; the text comes from the library. */
async function suggested(conversation: string, library: Library, complete: Complete): Promise<Verse[][]> {
  const raw = await complete(SUGGEST, conversation, REFS_SCHEMA);
  let refs: unknown;
  try { refs = JSON.parse(raw)?.refs; } catch { return []; }
  if (!Array.isArray(refs)) return [];
  // The model sometimes adds the verse or a note after the reference: keep only the reference.
  const clean = (r: unknown) => String(r).split(/\s[–—-]\s|[“"(:]\s|[“"(]/)[0].trim();
  return refs.slice(0, 6).map((r) => library.expand(clean(r)).slice(0, 15)).filter((p) => p.length);
}

/** Quotation marks stay only around words the passages really say; otherwise it's the model's own wording. */
function unquote(answer: string, shown: Verse[]): string {
  const source = words(shown.map((v) => v.text).join(' '));
  return answer.replace(/["“]([^"“”]+)["”]/g, (all, quote) => (source.includes(words(quote)) ? all : quote));
}

/** A string field of a reply the model is still writing, as far as it has got. */
function fieldSoFar(json: string, name: string): string {
  const key = json.match(new RegExp(`"${name}"\\s*:\\s*"`));
  if (!key) return '';
  let out = '';
  for (let i = key.index! + key[0].length; i < json.length; i++) {
    const c = json[i];
    if (c === '"') break;
    if (c !== '\\') { out += c; continue; }
    const next = json[i + 1];
    if (next === undefined) break; // an escape cut in half
    if (next === 'u') {
      const hex = json.slice(i + 2, i + 6);
      if (hex.length < 4) break;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 5;
    } else {
      out += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[next] ?? next;
      i++;
    }
  }
  return out;
}

/** The "answer" string of a reply the model is still writing, as far as it has got. */
export const answerSoFar = (json: string) => fieldSoFar(json, 'answer');

const parts = (r: { headline?: unknown; answer?: unknown; followUp?: unknown }) =>
  [r.headline, r.answer, r.followUp].map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean).join('\n\n');

/** What the reader sees so far: the headline, then the answer, then the follow-up, as the model writes them in that order. */
export const chatSoFar = (json: string, drop: { headline?: boolean; followUp?: boolean } = {}) =>
  parts({ headline: drop.headline ? '' : fieldSoFar(json, 'headline'), answer: fieldSoFar(json, 'answer'), followUp: drop.followUp ? '' : fieldSoFar(json, 'followUp') });

/**
 * Questions Christians answer differently. The prompt already asks for the main views on these; an answer
 * showing only one goes back once. SIDES is how an answer shows more than one.
 */
/**
 * How close (cosine, nomic-embed-text) a recent-reading verse must be to count. Measured 2026-12-09: verses
 * that fit scored 0.64-0.70, weak or unrelated ones 0.47-0.62. ponytail: re-measure if the embedding model changes.
 */
const RECENT_MIN = 0.63;

const DISPUTED = /predestin|\belect(ion|ed)?\b|free will|calvinis|arminian|once saved|eternal security|lose (my|your|their|our) salvation|baptis|speak(ing)? in tongues|\btongues\b|gifts? of the spirit|cessation|rapture|tribulation|millenni|end times|antichrist|women (in ministry|pastors?|preach)|sabbath|\btith(e|ing)|literal days|young earth|age of the earth|evolution|purgatory|communion|lord'?s supper|transubstantiation|annihilation|divorce|remarr/i;
const SIDES = /\b(some|many|most) (christians|believers|traditions|teachers|churches|scholars|read|see|hold|believe|understand|take|interpret)|\bothers?\b|another view|other views?|one view|on the other hand|christians (differ|disagree)/i;

/** Short answers are the default; the limits are a little above what the prompt asks, and the retry asks again. */
/** Given with every question (see `always` in answerFrom). */
export const ALWAYS = ['John 3:3', 'John 3:16', 'Acts 3:19', 'I John 1:9', 'II Corinthians 5:17', 'Romans 10:9', 'John 14:26', 'John 16:13', 'Hebrews 13:17', 'I Peter 5:2'];

const LENGTH = {
  // Rewritten only when far too long: a rewrite costs the reader ten seconds and a second answer on screen.
  short: { asks: '70 to 120 words', max: 200, retry: 120 },
  detailed: { asks: '150 to 250 words', max: 400, retry: 250 },
};

async function answerFrom(messages: Msg[], deps: Deps, options: Options, onEvent?: (e: ChatEvent) => void) {
  const { complete } = deps;
  const started = Date.now();
  onEvent?.({ status: 'searching' });
  // Search runs on the main version; the model and the reader see the chosen one.
  const library = deps.versions?.[options.version ?? ''] ?? deps.library;
  const books = options.books === false ? undefined : deps.books;
  const size = LENGTH[options.length ?? 'short'];
  const passage = options.passage;
  const words = (passage?.words ?? []).filter((w) => w.words.length);
  const example = words[0]?.words[0];
  const given = new Set(words.flatMap((w) => w.words.map((x) => strongsKey(x.strongs))));
  const asked = messages.filter((m) => m.role === 'user').slice(-2).map((m) => m.content);
  const archaic = oldWords(asked.join(' '));
  const plain = FORMAT_ASK.test(asked.at(-1) ?? '');
  const system = SYSTEM.replace('60 to 100 words', size.asks) + archaic.note +
    (options.language && options.language !== 'English'
      ? `\n- Write the answer in ${options.language}. Keep every citation exactly as the passages are labelled, like [John 15:4].`
      : '') +
    (passage ? `\n- The reader is reading ${passage.ref} and asking about it. Answer about those verses first.` : '') +
    (example
      ? `\n- To explain an original word, use only the words under "Original words": write the word as given with its number, like ${example.translit} (${example.strongs}), and give the meaning listed. Never name any other Greek or Hebrew word.`
      : '') +
    '';
  // The plain shape has no headline or follow-up fields, so their instructions go too.
  const plainSystem = system.split('\n').filter((l) => !l.startsWith('- "headline"') && !l.startsWith('- "followUp"')).join('\n');
  const conversation = messages.slice(-6).map((m) => `${m.role === 'user' ? 'Person' : 'You'}: ${m.content}`).join('\n');
  // Search alone matches words too literally (grief, "who was David?"), so ask for passages as well.
  const ideas = [...archaic.refs.map((r) => library.expand(r).slice(0, 15)).filter((p) => p.length), ...(await suggested(conversation, library, complete))];
  // Search runs on the main version; what it finds is read in the chosen one.
  const inVersion = (found: Verse[][]) =>
    library === deps.library ? found : found.map((p) => p.flatMap((v) => library.verse(v.ref)?.text.trim() ? library.verse(v.ref)! : [])).filter((p) => p.length);
  const found = await deps.library.search(asked.join('\n'));
  const reading = passage ? library.expand(passage.ref) : [];
  const crossed = (passage?.crossRefs ?? []).slice(0, 6).map((r) => library.expand(r).slice(0, 6)).filter((p) => p.length);
  // Only verses that truly bear on the question: below RECENT_MIN the model rightly ignored them.
  const recent = options.history?.length ? inVersion(await deps.library.search(asked.join('\n'), 2, options.history, RECENT_MIN)) : [];
  const passages = [
    ...(reading.length ? [reading] : []),
    ...crossed,
    ...ideas,
    ...inVersion(found),
  ];
  // The gospel's call, the Holy Spirit and the church's shepherds, given with every question so an answer about sin
  // can always end where the Bible does: search alone rarely brings these back for a question about one sin.
  const always = ALWAYS.map((r) => library.expand(r)).filter((p) => p.length);
  const shown = [...passages, ...recent, ...always].flat();
  const recentRefs = new Set(recent.flat().map((v) => v.ref));
  // Sermon moments join the book excerpts (the same setting turns both off).
  const excerpts = books ? [...await books.search(asked.join('\n')), ...(await deps.sermons?.search(asked.join('\n')) ?? [])] : [];
  onEvent?.({ status: 'reading', passages: passages.length, books: excerpts.length, titles: excerpts.map((e) => e.book) });
  const user =
    `Passages (${library.version}):\n\n` +
    passages.map((p) => p.map((v) => `${v.ref} ${v.text}`).join('\n')).join('\n\n') +
    (excerpts.length
      ? '\n\nBook excerpts:\n\n' + excerpts.map((e, i) => `[B${i + 1}] ${e.kind === 'sermon' ? 'Sermon: ' : ''}${[e.kind === 'sermon' ? e.book : `${e.book}, by ${WRITER}`, e.chapter].filter(Boolean).join(', ')}\n${e.text}`).join('\n\n')
      : '') +
    (recent.length
      ? `\n\nFrom the reader's recent reading (they read these lately and they bear on this question: connect to one in a sentence, like "As you read in ${recent[0][0].ref}, ...", and cite it):\n\n` +
        recent.map((p) => p.map((v) => `${v.ref} ${v.text}`).join('\n')).join('\n\n')
      : '') +
    (always.length
      ? '\n\nAlways given (the way back to God, the Holy Spirit and the church\'s shepherds; use them only where they fit the question):\n\n' +
        always.map((p) => p.map((v) => `${v.ref} ${v.text}`).join('\n')).join('\n')
      : '') +
    (words.length
      ? `\n\nOriginal words in ${passage!.ref}:\n` +
        words.map((w) => `${w.verse}: ` + w.words.map((x) => `${x.translit} (${x.strongs}) ${x.surface}, "${x.gloss}"`).join('; ')).join('\n')
      : '') +
    profileBlock(options) +
    (passage ? `\n\nThe reader is looking at ${passage.ref}.` : '') +
    `\n\nConversation:\n${conversation}`;

  let problem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const note = problem && `\n\nYour last answer was rejected: ${problem}`;
    if (attempt > 0) {
      console.warn(`Draft rejected, writing again: ${problem || 'the reply was not the JSON asked for'}`);
      onEvent?.({ status: 'rewriting' });
    }
    let sent = '';
    // ponytail: re-reads the whole reply on every token; fine for a few hundred words.
    const onText = onEvent && ((soFar: string) => {
      const text = plain ? answerSoFar(soFar) : chatSoFar(soFar, { headline: SHARED_NAME.test(asked.at(-1) ?? ''), followUp: SIN_QUESTION.test(asked.at(-1) ?? '') });
      if (text.length > sent.length && text.startsWith(sent)) onEvent({ delta: text.slice(sent.length) });
      sent = text;
    });
    const raw = await complete(plain ? plainSystem : system, user + note, plain ? SCHEMA : CHAT_SCHEMA, onText);
    let reply;
    try { reply = JSON.parse(raw); } catch { continue; }
    // The reader gets the headline, the answer and the follow-up as one answer, checked together.
    // A question about sin never gets a follow-up: it would assume the person is struggling with it.
    if (reply && SIN_QUESTION.test(asked.at(-1) ?? '')) reply.followUp = '';
    // A name shared by several people gets no one-line answer: it blended two Marys into one.
    if (reply && SHARED_NAME.test(asked.at(-1) ?? '')) reply.headline = '';
    if (reply && typeof reply.answer === 'string') reply.answer = parts(reply);
    if (reply?.covered === false) {
      // It named passages for this question itself, so "nothing to say" is usually the model being timid.
      // A follow-up ("just the title") has the last answer to lean on, so it too gets one more try.
      if (attempt > 0 || (!ideas.length && messages.length < 2)) break;
      problem = 'The passages do bear on this question. Answer from them.';
      continue;
    }
    if (typeof reply?.answer !== 'string') continue;
    reply.answer = fullNames(renumber(fullRefs(bookTags(reply.answer)), shown, library), library);
    const list = (x: unknown) => (Array.isArray(x) ? x.map(String) : []);
    // A listed verse sometimes comes with a note ("Original words in John 15:4"): keep the reference.
    const listedVerses = list(reply.verses).map((v) => (BOOK_TAG.test(v.trim()) ? v : (v.match(REF)?.[0] ?? v)));
    const cited = check(reply.answer, { verses: listedVerses.map((v) => renumber(v, shown, library)), books: list(reply.books) }, shown, excerpts, library);
    // Greek and Hebrew come only from the words given: a number it wasn't given is a word it made up.
    const strange = typeof cited === 'string' ? undefined
      : [...reply.answer.matchAll(/\b([GH]\d{1,5})\b/g)].map(([, n]) => n).find((n) => !given.has(strongsKey(n)));
    if (strange) {
      problem = `${strange} is not one of the original words you were given.`;
      continue;
    }
    if (typeof cited !== 'string' && attempt === 0) {
      const length = reply.answer.split(/\s+/).length;
      problem = length > size.max ? `It was ${length} words. Keep it under ${size.retry}.`
        : recent.length && !cited.verses.some((v) => recentRefs.has(v.ref))
          ? `It did not connect to the reader's recent reading. In one sentence, connect to a passage they read lately, like "As you read in ${recent[0][0].ref}, ...", and cite it.`
        : DISPUTED.test(asked.join(' ')) && !SIDES.test(reply.answer)
          ? 'Christians disagree on this. Give the main views fairly, each with the verses it uses, and do not pick a side.'
          : '';
      if (problem) continue;
    }
    if (typeof cited !== 'string') {
      const answer = nameBooks(unquote(tidy(reply.answer), shown), excerpts);
      const topic = typeof reply.topic === 'string' ? reply.topic.trim() : '';
      console.info(`Answered in ${Math.round((Date.now() - started) / 1000)}s, ${attempt + 1} draft(s)`);
      return { answer, ...cited, covered: true, ...(topic && topic.length <= 80 && { topic }) };
    }
    problem = cited;
  }
  console.warn(`Not covered after ${Math.round((Date.now() - started) / 1000)}s${problem ? `: ${problem}` : ''}`);
  return { answer: NOT_COVERED, verses: [] as Verse[], sources: [] as Excerpt[], covered: false };
}

export const isCrisis = (messages: Msg[]) =>
  messages.filter((m) => m.role === 'user').slice(-2).some((m) => CRISIS.test(m.content));

export async function chat(messages: Msg[], deps: Deps, options: Options = {}, onEvent?: (e: ChatEvent) => void): Promise<ChatReply> {
  const crisis = isCrisis(messages);
  // No model here: it once told a person who wanted to die about longing for a heavenly home.
  const library = deps.versions?.[options.version ?? ''] ?? deps.library;
  if (crisis) return { answer: HELP, verses: COMFORT.flatMap((r) => library.expand(r)), sources: [], covered: false, crisis, version: library.version };
  const last = messages.at(-1)!.content;
  if (GREETING.test(last)) {
    const answer = /^\s*(h|g(ood|reet)|s)/i.test(last) ? HELLO : /amen/i.test(last) ? 'Amen! Ask me anything else whenever you like.' : WELCOME;
    return { answer, verses: [], sources: [], covered: true, crisis, version: library.version, greeting: true };
  }
  const id = deps.video ? youtubeId(last) : null;
  if (id) return { ...(await notesFrom(messages, id, deps, options, onEvent)), crisis, version: library.version };
  return { ...(await answerFrom(messages, deps, options, onEvent)), crisis, version: library.version };
}

/**
 * Notes on a sermon from YouTube, or an answer about it: from its transcript only, points marked with the
 * time they start ([12:30]), verses checked like any answer's.
 */
async function notesFrom(messages: Msg[], id: string, deps: Deps, options: Options, onEvent?: (e: ChatEvent) => void) {
  const library = deps.versions?.[options.version ?? ''] ?? deps.library;
  const { complete } = deps;
  let video: Video;
  try {
    video = await deps.video!(id, onEvent);
  } catch (e) {
    if (!(e instanceof NotApproved)) throw e;
    return {
      answer: `For now Lamp takes notes on sermons from ${channelNames().join(', ')}. "${e.title}" is from ${e.channel}.`,
      verses: [] as Verse[], sources: [] as Excerpt[], covered: false,
    };
  }
  const asked = messages.at(-1)!.content.replace(/\S*(youtube\.com|youtu\.be)\S*/g, '').trim();
  const system = NOTES +
    (options.language && options.language !== 'English' ? `\n- Write in ${options.language}. Keep every citation and time exactly as given.` : '');
  const transcript = transcriptText(video);
  const user = `Sermon: ${video.title} (${video.channel}, ${clock(video.duration)})\n\nTranscript:\n${transcript}\n\nThe reader: ${asked || 'Notes on this sermon, please.'}`;
  // Times look like chapter:verse to the citation repairs, so they're set aside while those run: [0:35] -> ⟦0.35⟧.
  const hide = (t: string) => t.replace(/\[(\d{1,2}(?::\d{2}){1,2})\]/g, (_, time: string) => `⟦${time.replace(/:/g, '.')}⟧`);
  const show = (t: string) => t.replace(/⟦([\d.]+)⟧/g, (_, time: string) => `[${time.replace(/\./g, ':')}]`);
  const seconds = (time: string) => time.split('.').reduce((total, part) => total * 60 + Number(part), 0);

  let problem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      console.warn(`Notes rejected, writing again: ${problem || 'the reply was not the JSON asked for'}`);
      onEvent?.({ status: 'rewriting' });
    }
    let sent = '';
    const onText = onEvent && ((soFar: string) => {
      const text = answerSoFar(soFar);
      if (text.length > sent.length && text.startsWith(sent)) onEvent({ delta: text.slice(sent.length) });
      sent = text;
    });
    const raw = await complete(system, user + (problem && `\n\nYour last notes were rejected: ${problem}`), SCHEMA, onText);
    let reply;
    try { reply = JSON.parse(raw); } catch { continue; }
    if (typeof reply?.answer !== 'string' || !reply.answer.trim()) continue;
    // A preacher often points to a whole chapter ("turn to Psalm 23"): fine if it exists, shown as plain text.
    const chapters = wholeChapters(fullNames(renumber(fullRefs(hide(reply.answer)), [], library), library), library);
    if (typeof chapters === 'string') {
      problem = chapters;
      continue;
    }
    const { text } = chapters;
    const late = [...text.matchAll(/⟦([\d.]+)⟧/g)].find(([, t]) => seconds(t) > video.duration);
    if (late) {
      problem = `[${late[1].replace(/\./g, ':')}] is past the end of the sermon (${clock(video.duration)}). Use only times from the transcript.`;
      continue;
    }
    const isChapter = (r: string) => /^\s*(?:[123]\s+)?[A-Z][a-z]+(?:\s+of\s+[A-Z][a-z]+)?\s+\d+\s*$/.test(r);
    const listed = (Array.isArray(reply.verses) ? reply.verses.map(String) : []).filter((v: string) => !isChapter(v)).map((v: string) => v.match(REF)?.[0] ?? v);
    const cited = check(text, { verses: listed, books: [] }, [], [], library, { anyChapter: true, verseOptional: true });
    if (typeof cited === 'string') {
      problem = cited;
      continue;
    }
    return {
      answer: show(unquote(tidy(text), [{ ref: '', text: transcript }])), verses: cited.verses, sources: [] as Excerpt[], covered: true,
      video: { id: video.id, title: video.title, channel: video.channel, duration: video.duration },
    };
  }
  console.warn(`Notes not written after a retry: ${problem}`);
  return { answer: NOT_COVERED, verses: [] as Verse[], sources: [] as Excerpt[], covered: false };
}

export function modelComplete(cfg: Config): Complete {
  const once = async (system: string, user: string, schema: object, stream: boolean) => fetch(`${cfg.modelUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cfg.modelKey ? { authorization: `Bearer ${cfg.modelKey}` } : {}),
      },
      body: JSON.stringify({
        model: cfg.model,
        ...(cfg.reasoning && cfg.reasoning !== 'none' && { reasoning_effort: cfg.reasoning }),
        max_tokens: 3000, // a model stuck repeating itself stops here, not at the timeout
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        response_format: { type: 'json_schema', json_schema: { name: 'reply', schema } },
        ...(stream && { stream: true }),
      }),
      signal: AbortSignal.timeout(180_000),
    });
  /**
   * Two more tries when the host is busy (429) or failing (5xx, or unreachable): a hosted model's rate
   * limit says how long to wait ("retry-after", or Groq's "try again in 14.8s"), and Ollama sometimes
   * fails to parse gpt-oss's own output. Each wait is at most 30 s.
   */
  const MAX_WAIT = 30_000;
  const send = async (system: string, user: string, schema: object, stream: boolean) => {
    for (let attempt = 0; ; attempt++) {
      let res: Response | undefined;
      let reason = '';
      try {
        res = await once(system, user, schema, stream);
        if (res.ok) return res;
        reason = await res.text();
        // Groq checks the model's JSON itself and answers 400 when it slips; another go usually works.
        const slipped = res.status === 400 && reason.includes('json_validate_failed');
        if (res.status !== 429 && res.status < 500 && !slipped) return new Response(reason, { status: res.status });
      } catch (e) {
        if (attempt >= 2) throw e;
      }
      if (attempt >= 2 && res) return new Response(reason, { status: res.status });
      const header = res?.headers.get('retry-after');
      const said = header != null ? Number(header) : Number(reason.match(/try again in ([\d.]+)\s*s/i)?.[1]);
      const wait = Math.min(MAX_WAIT, Number.isFinite(said) ? said * 1000 : (cfg.retryMs ?? 1000) * 2 ** attempt);
      cfg.onWait?.(Math.round(wait));
      if (wait) console.warn(`Model host ${res ? `answered ${res.status}` : 'unreachable'}; trying again in ${Math.round(wait / 100) / 10}s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  };
  return async (system, user, schema, onText) => {
    const res = await send(system, user, schema, !!onText);
    if (!res.ok) throw new Error(`Model failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
    if (!onText || !res.body) {
      const data = (await res.json()) as { choices: { message: { content: string } }[] };
      return data.choices[0].message.content;
    }
    // Server-sent events: one `data: {...}` line per token, then `data: [DONE]`.
    let text = '';
    let buffer = '';
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        const data = line.replace(/^data:\s*/, '');
        if (!line.startsWith('data:') || data === '[DONE]') continue;
        const piece = (JSON.parse(data) as { choices: { delta?: { content?: string } }[] }).choices[0]?.delta?.content;
        if (piece) onText((text += piece));
      }
    }
    return text;
  };
}
