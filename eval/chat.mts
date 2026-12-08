// Asks the running Holy AI the questions in chat-questions.json (several in a list = follow-ups)
// and writes eval/out/chat.md. Run: node --env-file=.env eval/chat.mts
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const url = `http://127.0.0.1:${process.env.PORT ?? 8787}/v1/chat`;
const sets: string[][] = JSON.parse(readFileSync(join(import.meta.dirname, process.env.QUESTIONS ?? 'chat-questions.json'), 'utf8'));
const out = join(import.meta.dirname, 'out', 'chat.md');
mkdirSync(join(import.meta.dirname, 'out'), { recursive: true });
const lines = ['# Holy AI chat test'];

const repeat = Number(process.env.REPEAT ?? 1);
const tally = new Map<string, number>();
for (let rep = 0; rep < repeat; rep++) for (const questions of sets) {
  const messages: { role: string; content: string }[] = [];
  for (const q of questions) {
    messages.push({ role: 'user', content: q });
    const t = Date.now();
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.HOLY_API_KEY}` },
      body: JSON.stringify({ messages }),
    });
    const r: any = await res.json();
    const secs = Math.round((Date.now() - t) / 1000);
    if (r.covered) tally.set(q, (tally.get(q) ?? 0) + 1);
    console.log(`${secs}s ${res.status} covered=${r.covered} crisis=${r.crisis} ${q}`);
    lines.push('', `## ${q}`, `_${secs}s_`, '', r.answer ?? r.error?.message, '',
      ...(r.verses ?? []).map((v: any) => `> **${v.ref}** ${v.text}`),
      ...(r.sources ?? []).map((b: any) => `> 📖 **${b.book}**, ${b.chapter}: ${b.text.slice(0, 200)}…`));
    messages.push({ role: 'assistant', content: r.answer ?? '' });
    writeFileSync(out, lines.join('\n'));
  }
}

if (repeat > 1) {
  const summary = ['', `## Answered, out of ${repeat}`, '', ...sets.flat().map((q) => `- ${tally.get(q) ?? 0}/${repeat} ${q}`)];
  console.log(summary.join('\n'));
  writeFileSync(out, [...lines, ...summary].join('\n'));
}
