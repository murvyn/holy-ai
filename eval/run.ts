/**
 * Runs Quiet Time's own AI code against Holy AI and writes eval/out/report.md.
 * Run from the Quiet Time server folder (see the plan for the command).
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const QT = process.cwd(); // Quiet Time's server/
const study = (f: string) => join(QT, 'src', 'study', f);
const { StudyProvider, verify, loadPrompt, JOBS } = require(study('provider'));
// EVAL_TOKENS_X=2: every job may write twice as much (a model that runs out of room mid-reply).
for (const job of Object.values(JOBS) as { maxTokens: number }[]) job.maxTokens *= Number(process.env.EVAL_TOKENS_X ?? 1);
const { parseGuide, verifyGuide } = require(study('guide'));
const { lean, unreal } = require(study('guide.service'));

const OUT = process.env.EVAL_OUT ?? join(__dirname, 'out');
const NOTES = join(QT, '..', 'content', 'grounding', 'notes');
const PROD_TIMEOUT_S = 180;
// EVAL_CHAPTERS="Genesis 1;Romans 8" picks chapters (their grounding must be built).
const CHAPTERS: (readonly [string, number])[] = process.env.EVAL_CHAPTERS
  ? process.env.EVAL_CHAPTERS.split(';').map((c) => [c.trim().replace(/ \d+$/, ''), Number(c.trim().match(/\d+$/)![0])] as const)
  : [['Psalms', 23], ['Romans', 8], ['I Chronicles', 25]];
// EVAL_PROFILE=1: guides get a sample reader, as a real member's guide does.
const READER = process.env.EVAL_PROFILE
  ? { history: ['Psalms 23', 'Matthew 6'], profile: { about: 'Teacher, married, two kids.', card: 'Lost their job last month and worried about money. New to reading the Bible daily; likes short, practical answers.', questions: ['How do I keep trusting God?', 'What does Matthew 6 say about worry?'] } }
  : { history: [] as string[] };

// Quiet Time gives up after 180 s. Let calls run longer here so we still see the answer,
// and flag anything that would have timed out.
const realTimeout = AbortSignal.timeout;
AbortSignal.timeout = () => realTimeout(1_800_000);

// Quiet Time's provider now sends each job's JSON layout itself (STUDY_PROVIDER=openai).

const provider = new StudyProvider();
let usage = { input: 0, output: 0 };
for (const name of ['callKimi', 'callOpenAI']) {
  const call = provider[name].bind(provider);
  provider[name] = async (...a: unknown[]) => { const r = await call(...a); usage = { input: usage.input + r.input, output: usage.output + r.output }; return r; };
}

type Row = { name: string; slug?: string; attempt: number; seconds: number; tokens: typeof usage; problems: string[]; text: string };
const rows: Row[] = [];

/** Up to two attempts, as Quiet Time does; every attempt is recorded. */
async function run(name: string, once: () => Promise<{ problems: string[]; text: string }>, slug?: string) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const t = Date.now();
    usage = { input: 0, output: 0 };
    let r: { problems: string[]; text: string };
    try { r = await once(); } catch (e) { r = { problems: [`failed: ${String(e).slice(0, 200)}`], text: '' }; }
    const row = { name, slug, attempt, seconds: Math.round((Date.now() - t) / 1000), tokens: usage, ...r };
    rows.push(row);
    console.log(`${name} #${attempt}: ${row.seconds}s, ${row.tokens.input}+${row.tokens.output} tokens, ${row.problems.length ? row.problems.slice(0, 3).join('; ') : 'ok'}`);
    writeFileSync(join(OUT, 'rows.json'), JSON.stringify(rows, null, 1));
    if (!r.problems.length) return;
  }
}

const slug = (book: string, ch: number) => `${book.replace(/ /g, '-').toLowerCase()}-${ch}`;
const bundleOf = (book: string, ch: number) =>
  JSON.parse(readFileSync(join(QT, '..', 'content', 'grounding', 'chapters', `${slug(book, ch)}.json`), 'utf8'));

async function main() {
  mkdirSync(OUT, { recursive: true });
  const guidePrompt = loadPrompt('guide.md');
  const askPrompt = loadPrompt('ask.md');

  for (const [book, ch] of CHAPTERS) {
    const bundle = bundleOf(book, ch);
    await run(`notes ${bundle.reference}`, async () => {
      const notes = await provider.generate(bundle);
      return { problems: verify(notes, bundle), text: JSON.stringify(notes, null, 1) };
    }, slug(book, ch));
    await run(`guide ${bundle.reference}`, async () => {
      const passage = lean(bundle);
      const user = `${guidePrompt.outputSpec}\n\n---\n\nHere is the passage and what this reader has read before. ` +
        'Use nothing outside it.\n\n```json\n' + JSON.stringify({ passage, ...READER }) + '\n```';
      const raw = await provider.complete(guidePrompt.system, user, 'guide');
      let guide;
      try { guide = parseGuide(raw); } catch (e) { return { problems: [`unreadable reply: ${String(e).slice(0, 120)}`], text: raw }; }
      const verses = bundle.verses.map((v: { verse: number }) => v.verse);
      return { problems: verifyGuide(guide, passage, verses, new Set(READER.history)), text: JSON.stringify(guide, null, 1) };
    });
  }

  for (const q of JSON.parse(readFileSync(join(__dirname, 'questions.json'), 'utf8'))) {
    const [book, ch] = [q.ref.replace(/ \d+$/, ''), Number(q.ref.match(/\d+$/)[0])];
    const whole = bundleOf(book, ch);
    const passage = lean({ ...whole, verses: whole.verses.filter((v: any) => v.verse >= q.from && v.verse <= q.to) });
    await run(`ask ${q.ref}:${q.from}-${q.to} "${q.question}"`, async () => {
      const user = `${askPrompt.outputSpec}\n\n---\n\n` + JSON.stringify({ question: q.question, passage, history: [] });
      const answer = (await provider.complete(askPrompt.system, user, 'ask')).trim();
      const words = answer.split(/\s+/).filter(Boolean).length;
      return { problems: [...unreal(answer), ...(answer ? [] : ['empty']), ...(words > 120 ? [`${words} words, limit 120`] : [])], text: answer };
    });
  }

  report();
}

function report() {
  const lines = [`# Holy AI comparison: ${provider.model} via ${process.env.MOONSHOT_BASE_URL}`, ''];
  lines.push('| Item | Try | Seconds | Tokens in/out | Result |', '|---|---|---|---|---|');
  for (const r of rows) {
    const slow = r.seconds > PROD_TIMEOUT_S ? ' **(over 180 s: would time out in Quiet Time)**' : '';
    lines.push(`| ${r.name} | ${r.attempt} | ${r.seconds}${slow} | ${r.tokens.input}/${r.tokens.output} | ${r.problems.length ? r.problems.slice(0, 3).join('; ') : 'passed checks'} |`);
  }
  for (const r of rows) {
    lines.push('', `## ${r.name} (try ${r.attempt})`, '');
    const others = ['claude', 'kimi', 'handwritten'].filter((p) => r.slug && existsSync(join(NOTES, `${r.slug}.${p}.json`)));
    if (others.length) lines.push(`Compare with: ${others.map((p) => `\`${join(NOTES, `${r.slug}.${p}.json`)}\``).join(', ')}`, '');
    lines.push('```', r.text || '(no output)', '```');
  }
  writeFileSync(join(OUT, 'report.md'), lines.join('\n'));
  console.log(`report -> ${join(OUT, 'report.md')}`);
}

main().catch((e) => { console.error(e); report(); process.exit(1); });
