// Does a model host work with Holy AI? Checks what Holy AI relies on: replies held to a JSON
// layout, streamed replies, and how fast it answers. Nothing is changed.
//
//   npm run check-model              the host in .env (MODEL_URL, HOLY_MODEL, MODEL_KEY)
//   npm run check-model deepinfra    DeepInfra, with DEEPINFRA_KEY from .env
//   npm run check-model groq         Groq, with GROQ_KEY (or MODEL_KEY) from .env
import { answerSoFar, modelComplete } from '../src/chat.ts';

const env = process.env;
const PRESETS: Record<string, { url: string; model: string; key?: string }> = {
  deepinfra: { url: 'https://api.deepinfra.com/v1/openai', model: 'openai/gpt-oss-120b', key: env.DEEPINFRA_KEY },
  groq: { url: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', key: env.GROQ_KEY ?? env.MODEL_KEY },
};
const name = process.argv[2];
const preset = name ? PRESETS[name] : undefined;
if (name && !preset) {
  console.error(`No preset "${name}". Try: ${Object.keys(PRESETS).join(', ')}, or nothing for .env's host.`);
  process.exit(1);
}
const host = preset ?? { url: env.MODEL_URL ?? 'http://127.0.0.1:11434/v1', model: env.HOLY_MODEL ?? 'gpt-oss:20b', key: env.MODEL_KEY };
console.log(`Checking ${host.model} at ${host.url}\n`);

const complete = modelComplete({ apiKey: '', modelUrl: host.url, modelKey: host.key, model: host.model, reasoning: env.HOLY_REASONING ?? 'low' });
const schema = {
  type: 'object',
  properties: {
    covered: { type: 'boolean' },
    answer: { type: 'string' },
    verses: { type: 'array', items: { type: 'string' } },
  },
  required: ['covered', 'answer', 'verses'],
  additionalProperties: false,
};
const system = 'You answer Bible questions in two sentences. Reply with JSON: covered (true), answer, and verses (the references you used).';
const user = 'Passages:\nJohn 15:4 Remain in Me, and I will remain in you.\n\nQuestion: What does it mean to abide in Christ?';
const follows = (raw: string) => {
  try {
    const j = JSON.parse(raw);
    return j.covered === true && typeof j.answer === 'string' && j.answer.length > 10 && Array.isArray(j.verses) && Object.keys(j).length === 3;
  } catch {
    return false;
  }
};

let failed = 0;
/** A check whose result is fine but worth knowing returns `note: ...`. */
const check = async (label: string, run: () => Promise<string>) => {
  const started = Date.now();
  try {
    const result = await run();
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    console.log(result.startsWith('note: ') ? `NOTE  ${label}  ${secs}s  ${result.slice(6)}` : `PASS  ${label}  ${secs}s  ${result}`);
  } catch (e) {
    failed++;
    const message = e instanceof Error ? e.message : String(e);
    const plain = /\b402\b|positive balance|insufficient|quota/i.test(message) ? 'the account has no balance: add credit on the host first'
      : /\b401\b|invalid api key|unauthor/i.test(message) ? 'the key was refused: check it in .env'
      : /\b403\b|access denied/i.test(message) ? 'access denied: a VPN is often the cause'
      : message.slice(0, 300);
    console.log(`FAIL  ${label}  ${plain}`);
  }
};

await check('reply held to the JSON layout', async () => {
  const raw = await complete(system, user, schema);
  if (!follows(raw)) throw new Error(`layout not followed: ${raw.slice(0, 200)}`);
  return JSON.parse(raw).answer.slice(0, 80);
});

await check('streamed reply, word by word', async () => {
  let pieces = 0;
  let firstWords = 0;
  const started = Date.now();
  const raw = await complete(system, user, schema, (soFar) => {
    pieces++;
    if (!firstWords && answerSoFar(soFar)) firstWords = Date.now() - started;
  });
  if (!follows(raw)) throw new Error(`layout not followed: ${raw.slice(0, 200)}`);
  // Some hosts check the whole JSON before sending any of it: the answer then appears at once, not word by word.
  if (pieces < 3) return `note: the answer arrives whole, not word by word (fine if it's quick: ${((Date.now() - started) / 1000).toFixed(1)}s)`;
  return `${pieces} pieces, first words after ${(firstWords / 1000).toFixed(1)}s`;
});

console.log(failed ? `\n${failed} check(s) failed: Holy AI won't work well on this host as it is.` : '\nThis host works with Holy AI.');
process.exit(failed ? 1 : 0);
