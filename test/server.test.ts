import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer, type Config } from '../src/server.ts';

// A fake model host that records what it was sent.
let seen: { body: any; auth?: string } | undefined;
const upstream = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = JSON.parse(raw);
    seen = { body, auth: req.headers.authorization };
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"In"}}]}\n\n');
      res.end('data: [DONE]\n\n');
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'In the beginning' } }] }));
    }
  });
});

let base = '';
let holy: http.Server;
let down: http.Server;
let downBase = '';

const cfg = (modelUrl: string): Config => ({
  apiKey: 'secret', modelUrl, modelKey: 'host-key', model: 'gpt-oss:20b', reasoning: 'low', otherModels: ['deepseek-ai/DeepSeek-V4.1-Flash'],
});

before(async () => {
  await new Promise<void>((r) => upstream.listen(0, r));
  const up = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
  holy = createServer(cfg(up));
  await new Promise<void>((r) => holy.listen(0, r));
  base = `http://127.0.0.1:${(holy.address() as AddressInfo).port}`;
  down = createServer(cfg('http://127.0.0.1:1/v1'));
  await new Promise<void>((r) => down.listen(0, r));
  downBase = `http://127.0.0.1:${(down.address() as AddressInfo).port}`;
});
after(() => { upstream.close(); holy.close(); down.close(); });

const ask = (body: unknown, key = 'secret', at = base) =>
  fetch(`${at}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const msg = { model: 'kimi-k2.6', messages: [{ role: 'user', content: 'Genesis 1:1?' }] };

test('health', async () => {
  assert.equal((await fetch(`${base}/health`)).status, 200);
});

test('wrong or missing key is refused and nothing is forwarded', async () => {
  seen = undefined;
  assert.equal((await ask(msg, 'nope')).status, 401);
  const none = await fetch(`${base}/v1/chat/completions`, { method: 'POST', body: JSON.stringify(msg) });
  assert.equal(none.status, 401);
  assert.equal(seen, undefined);
});

test('forwards to the configured model with low reasoning and the host key', async () => {
  const res = await ask(msg);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).choices[0].message.content, 'In the beginning');
  assert.equal(seen!.body.model, 'gpt-oss:20b');
  assert.equal(seen!.body.reasoning_effort, 'low');
  assert.deepEqual(seen!.body.messages, msg.messages);
  assert.equal(seen!.auth, 'Bearer host-key');
});

test('a caller may pick one of the other allowed models, and nothing else', async () => {
  await ask({ ...msg, model: 'deepseek-ai/DeepSeek-V4.1-Flash' });
  assert.equal(seen!.body.model, 'deepseek-ai/DeepSeek-V4.1-Flash');
  await ask({ ...msg, model: 'moonshotai/Kimi-K3' });
  assert.equal(seen!.body.model, 'gpt-oss:20b');
});

test('a caller may choose its own reasoning effort', async () => {
  await ask({ ...msg, reasoning_effort: 'high' });
  assert.equal(seen!.body.reasoning_effort, 'high');
});

test('streams pass through', async () => {
  const res = await ask({ ...msg, stream: true });
  assert.match(res.headers.get('content-type')!, /text\/event-stream/);
  const text = await res.text();
  assert.match(text, /"content":"In"/);
  assert.match(text, /\[DONE\]/);
});

test('model host down gives 503 with a JSON error', async () => {
  const res = await ask(msg, 'secret', downBase);
  assert.equal(res.status, 503);
  assert.ok((await res.json()).error.message);
});

test('bad bodies and unknown paths', async () => {
  assert.equal((await ask('not json')).status, 400);
  assert.equal((await ask('x'.repeat(5 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await fetch(`${base}/v1/other`)).status, 404);
});

test('chat address: key, input checks, reply, and failure', async (t) => {
  let got: unknown;
  let fail = false;
  const s = createServer(cfg('http://127.0.0.1:1/v1'), async (messages) => {
    if (fail) throw new Error('boom');
    got = messages;
    return { answer: 'Peace [John 14:27].', verses: [], sources: [], covered: true, crisis: false, version: 'BSB' };
  });
  await new Promise<void>((r) => s.listen(0, r));
  t.after(() => s.close());
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/chat`;
  const post = (body: unknown, key = 'secret') =>
    fetch(url, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const messages = [{ role: 'user', content: 'Peace?' }];

  assert.equal((await post({ messages }, 'nope')).status, 401);
  for (const bad of [
    'not json', {}, { messages: [] }, { messages: 'hi' }, { messages: [null] },
    { messages: [{ role: 'system', content: 'x' }] }, { messages: [{ role: 'user', content: '  ' }] },
    { messages: [{ role: 'user', content: 'x'.repeat(4001) }] },
    { messages: [{ role: 'assistant', content: 'x' }] },
  ]) assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  assert.equal(got, undefined);

  const ok = await post({ messages });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).answer, 'Peace [John 14:27].');
  assert.deepEqual(got, messages);

  fail = true;
  const down = await post({ messages });
  assert.equal(down.status, 503);
  assert.ok((await down.json()).error.message);
});

test('search address: book excerpts for a question, behind the key', async (t) => {
  let asked: string | undefined;
  const excerpt = { book: 'Read Your Bible, Pray Every Day', chapter: 'Chapter 10', text: 'Watch and pray.', url: 'https://dagbooks.org/book/x' };
  const s = createServer(cfg('http://127.0.0.1:1/v1'), undefined, async (query) => { asked = query; return [excerpt]; });
  await new Promise<void>((r) => s.listen(0, r));
  t.after(() => s.close());
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/search`;
  const post = (body: unknown, key = 'secret') =>
    fetch(url, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) });

  assert.equal((await post({ query: 'prayer' }, 'nope')).status, 401);
  for (const bad of [{}, { query: '' }, { query: 3 }, { query: 'x'.repeat(2001) }]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal(asked, undefined);

  const ok = await post({ query: 'praying every morning' });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { excerpts: [excerpt] });
  assert.equal(asked, 'praying every morning');
});

test('search address: 404 when the server has no books', async () => {
  const r = await fetch(`${base}/v1/search`, { method: 'POST', headers: { authorization: 'Bearer secret' }, body: '{"query":"x"}' });
  assert.equal(r.status, 404);
});

test('GET / is not served: the Lamp page lives in Quiet Time', async () => {
  assert.equal((await fetch(`${base}/`)).status, 404);
});

test('crisisOnly: a crisis is answered, anything else skips the model', async (t) => {
  let calls = 0;
  const s = createServer(cfg('http://127.0.0.1:1/v1'), async () => {
    calls++;
    return { answer: 'Help', verses: [], sources: [], covered: false, crisis: true };
  });
  await new Promise<void>((r) => s.listen(0, r));
  t.after(() => s.close());
  const post = (content: string) =>
    fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/chat`, {
      method: 'POST', headers: { authorization: 'Bearer secret' },
      body: JSON.stringify({ messages: [{ role: 'user', content }], crisisOnly: true }),
    });

  const crisis = await post('I want to kill myself');
  assert.equal(crisis.status, 200);
  assert.equal((await crisis.json()).crisis, true);
  assert.equal(calls, 1);

  const ordinary = await post('Who was David?');
  assert.equal(ordinary.status, 200);
  assert.deepEqual(await ordinary.json(), { crisis: false });
  assert.equal(calls, 1);
});

test('chat address: answer options pass through, and bad ones are refused', async (t) => {
  let got: unknown;
  const s = createServer(cfg('http://127.0.0.1:1/v1'), async (_m, options) => {
    got = options;
    return { answer: 'Peace [John 14:27].', verses: [], sources: [], covered: true, crisis: false, version: 'BSB' };
  });
  await new Promise<void>((r) => s.listen(0, r));
  t.after(() => s.close());
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/chat`;
  const post = (options: unknown) =>
    fetch(url, { method: 'POST', headers: { authorization: 'Bearer secret' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'Peace?' }], options }) });

  const good = { version: 'YLT', books: false, about: 'Pastor', length: 'detailed', language: 'French' };
  assert.equal((await post(good)).status, 200);
  assert.deepEqual(got, good);
  assert.equal((await post(undefined)).status, 200);
  assert.deepEqual(got, {});
  const profile = { card: 'Praying for a job', questions: ['What is grace?'] };
  assert.equal((await post(profile)).status, 200);
  assert.deepEqual(got, profile);
  for (const bad of ['x', [], { version: 'ylt!' }, { books: 'no' }, { about: 'x'.repeat(501) }, { length: 'huge' }, { language: 'Klingon' },
    { card: 'x'.repeat(401) }, { card: 3 }, { questions: ['a', 'b', 'c', 'd'] }, { questions: ['x'.repeat(121)] }, { questions: 'why' }]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
  }
});

test('chat address: stream:true sends what it is doing, then the reply, as lines of JSON', async (t) => {
  const s = createServer(cfg('http://127.0.0.1:1/v1'), async (_m, _o, onEvent) => {
    onEvent?.({ status: 'searching' });
    onEvent?.({ delta: 'Peace ' });
    return { answer: 'Peace [John 14:27].', verses: [], sources: [], covered: true, crisis: false, version: 'BSB' };
  });
  await new Promise<void>((r) => s.listen(0, r));
  t.after(() => s.close());
  const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/chat`, {
    method: 'POST', headers: { authorization: 'Bearer secret' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Peace?' }], stream: true }),
  });
  assert.match(res.headers.get('content-type')!, /application\/x-ndjson/);
  const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.slice(0, 2), [{ status: 'searching' }, { delta: 'Peace ' }]);
  assert.equal(lines.at(-1).reply.answer, 'Peace [John 14:27].');
});

test('chat address: a passage and recent reading are checked like any option', async (t) => {
  let got: unknown;
  const s = createServer(cfg('http://127.0.0.1:1/v1'), async (_m, options) => {
    got = options;
    return { answer: 'Peace [John 14:27].', verses: [], sources: [], covered: true, crisis: false, version: 'KJV' };
  });
  await new Promise<void>((r) => s.listen(0, r));
  t.after(() => s.close());
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/chat`;
  const post = (options: unknown) =>
    fetch(url, { method: 'POST', headers: { authorization: 'Bearer secret' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'Why?' }], options }) });
  const word = { strongs: 'G25', surface: 'ἀγαπῶσιν', translit: 'agapōsin', gloss: 'love' };
  const good = { version: 'KJV', passage: { ref: 'Romans 8:28-30', words: [{ verse: 28, words: [word] }], crossRefs: ['1 John 4:8'] }, history: ['John 3'] };
  assert.equal((await post(good)).status, 200);
  assert.deepEqual(got, good);
  for (const bad of [
    { passage: 'Romans 8' }, { passage: { ref: 'x'.repeat(61) } }, { passage: { ref: 'Romans 8:28', words: [{ verse: 'a', words: [] }] } },
    { passage: { ref: 'Romans 8:28', words: [{ verse: 28, words: [{ ...word, gloss: 5 }] }] } }, { passage: { ref: 'Romans 8:28', crossRefs: 'x' } },
    { history: 'John 3' }, { history: Array(31).fill('John 3') },
  ]) assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 80));
});

test('book chapters and covers, behind the key', async () => {
  const shelf = {
    chapter: (slug: string, n: number) => (slug === 'b' && n === 1 ? { name: 'Chapter 1', blocks: [{ kind: 'text' as const, text: 'hi' }] } : null),
    cover: (slug: string) => (slug === 'b' ? Buffer.from('JPEG') : null),
  };
  const s = createServer(cfg('http://127.0.0.1:1/v1'), undefined, undefined, shelf);
  await new Promise<void>((r) => s.listen(0, r));
  const at = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const get = (path: string, key = 'secret') => fetch(at + path, { headers: key ? { authorization: `Bearer ${key}` } : {} });
  try {
    const ok = await get('/v1/books/b/chapters/1');
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { name: 'Chapter 1', blocks: [{ kind: 'text', text: 'hi' }] });
    assert.equal((await get('/v1/books/b/chapters/2')).status, 404);
    const cover = await get('/v1/books/b/cover');
    assert.equal(cover.headers.get('content-type'), 'image/jpeg');
    assert.equal(await cover.text(), 'JPEG');
    assert.equal((await get('/v1/books/x/cover')).status, 404);
    assert.equal((await get('/v1/books/b/chapters/1', '')).status, 401);
  } finally { s.close(); }
});
