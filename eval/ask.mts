// The Quiet Time app's Ask, through Holy AI: the passage, its original words and cross-references, and
// recent chapters, as Quiet Time's server sends them. Prints each answer for a side-by-side read.
// Run: node --env-file=.env eval/ask.mts > eval/ask-holy.md   (Holy AI must be running)
// EVAL_PAUSE=60 waits that many seconds between questions, for a free tier's per-minute limit.
// EVAL_ONLY=predestin|separate runs just the questions matching it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const content = process.env.QT_CONTENT ?? '/Users/marvin/Documents/code/the-quiet-time/content';
const url = process.env.HOLY_URL ?? 'http://127.0.0.1:8790';

type Q = { chapter: string; from: number; to: number; question: string; history?: string[] };
export const QUESTIONS: Q[] = [
  { chapter: 'genesis-1', from: 1, to: 2, question: 'What does the Hebrew word for "created" mean here?' },
  { chapter: 'genesis-1', from: 26, to: 27, question: 'What does it mean that we are made in the image of God?' },
  { chapter: 'genesis-1', from: 1, to: 5, question: 'Were these literal days?' },
  { chapter: 'i-chronicles-21', from: 24, to: 25, question: 'Why would David not take the threshing floor for free?' },
  { chapter: 'i-chronicles-21', from: 1, to: 2, question: 'Why was counting the people a sin?', history: ['2 Samuel 24'] },
  { chapter: 'i-samuel-16', from: 7, to: 7, question: 'What does "the LORD looketh on the heart" mean for me?' },
  { chapter: 'i-samuel-16', from: 13, to: 14, question: 'Why did an evil spirit from the LORD trouble Saul?' },
  { chapter: 'john-15', from: 4, to: 5, question: 'What does "abide" mean in the Greek?' },
  { chapter: 'john-15', from: 1, to: 2, question: 'What does it mean that the Father prunes the branches?', history: ['Psalms 23', 'Romans 8'] },
  { chapter: 'john-15', from: 13, to: 15, question: 'How can I be a friend of Jesus?' },
  { chapter: 'philippians-4', from: 6, to: 7, question: 'How do I stop being anxious?' },
  { chapter: 'philippians-4', from: 13, to: 13, question: 'Does this mean I can do anything I want?' },
  { chapter: 'philippians-4', from: 11, to: 12, question: 'What is the Greek word for content here?' },
  { chapter: 'psalms-23', from: 1, to: 1, question: 'What does the Hebrew name LORD mean here?' },
  { chapter: 'psalms-23', from: 4, to: 4, question: 'What is the valley of the shadow of death?', history: ['John 15'] },
  { chapter: 'psalms-23', from: 5, to: 6, question: 'What does it mean that my cup runneth over?' },
  { chapter: 'romans-8', from: 28, to: 28, question: 'What does the Greek word for "love" here mean?' },
  { chapter: 'romans-8', from: 29, to: 30, question: 'Does predestined mean God chose who is saved?' },
  { chapter: 'romans-8', from: 38, to: 39, question: 'Can anything separate me from God?', history: ['John 15', 'Psalms 23'] },
  { chapter: 'romans-8', from: 1, to: 2, question: 'What does no condemnation mean if I keep sinning?' },
];

type Verse = { verse: number; words: { strongs: string; surface: string; translit: string; gloss: string }[]; crossRefs: { ref: string }[] };

const pause = Number(process.env.EVAL_PAUSE ?? 0) * 1000;
const only = process.env.EVAL_ONLY ? new RegExp(process.env.EVAL_ONLY, 'i') : null;
for (const [i, q] of QUESTIONS.filter((q) => !only || only.test(q.question)).entries()) {
  if (i && pause) await new Promise((r) => setTimeout(r, pause));
  const ch = JSON.parse(readFileSync(join(content, 'grounding', 'chapters', `${q.chapter}.json`), 'utf8'));
  const vs = (ch.verses as Verse[]).filter((v) => v.verse >= q.from && v.verse <= q.to);
  const ref = `${ch.displayName} ${ch.chapter}:${q.from}${q.to > q.from ? `-${q.to}` : ''}`;
  const passage = {
    ref,
    words: vs.filter((v) => v.words.length).map((v) => ({ verse: v.verse, words: v.words.map(({ strongs, surface, translit, gloss }) => ({ strongs, surface, translit, gloss })) })),
    crossRefs: vs.flatMap((v) => v.crossRefs.slice(0, 3).map((c) => c.ref)).slice(0, 6),
  };
  const started = Date.now();
  const res = await fetch(`${url}/v1/chat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.HOLY_API_KEY}` },
    body: JSON.stringify({ messages: [{ role: 'user', content: q.question }], options: { version: 'KJV', books: false, passage, ...(q.history && { history: q.history }) } }),
  });
  const r = (await res.json()) as { answer?: string; covered?: boolean; error?: { message: string } };
  const secs = Math.round((Date.now() - started) / 1000);
  if (!r.answer) {
    console.log(`### ${ref}: ${q.question}\n\n**(failed: ${r.error?.message ?? res.status})**\n`);
    continue;
  }
  console.log(`### ${ref}: ${q.question}${q.history ? `\n_Recently read: ${q.history.join(', ')}_` : ''}\n\n${r.covered ? '' : '**(not covered: Claude would answer)** '}${r.answer.replace(/\[([^\]]+)\]/g, '$1')}\n\n_${secs}s_\n`);
}
