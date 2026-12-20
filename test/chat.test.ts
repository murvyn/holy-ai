import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chat, GREETING, modelComplete, NOT_COVERED, type Complete } from '../src/chat.ts';
import type { Library, Verse } from '../src/library.ts';

const found: Verse[] = [
  { ref: 'John 15:4', text: 'Remain in Me, and I will remain in you.' },
  { ref: 'Romans 8:28', text: 'God works all things together for good.' },
  { ref: 'Romans 8:29', text: 'For those God foreknew, He also predestined.' },
  { ref: 'I John 4:8', text: 'God is love.' },
];
const get = (ref: string) => found.find((v) => v.ref === ref.replace(/^1 /, 'I '));
const library: Library = {
  version: 'TST',
  verse: get,
  expand(ref) {
    const m = ref.match(/^(.+):(\d+)(?:-(\d+))?$/)!;
    const out = [];
    for (let n = Number(m[2]); n <= Number(m[3] ?? m[2]); n++) out.push(get(`${m[1]}:${n}`));
    return out.every(Boolean) ? (out as Verse[]) : [];
  },
  search: async () => [found],
};

/** A model that gives these replies in order, counting its calls. */
function model(...replies: (object | string)[]) {
  const m = { calls: 0, complete: (async (_s, _u, schema: any) => {
    if (schema.properties.refs) return '{"refs":[]}';
    const r = replies[Math.min(m.calls++, replies.length - 1)];
    return typeof r === 'string' ? r : JSON.stringify(r);
  }) as Complete };
  return m;
}
const yes = (answer: string) => ({ covered: true, answer });
const ask = (m: { complete: Complete }, content = 'How do I abide?') =>
  chat([{ role: 'user', content }], { library, complete: m.complete });

test('cited verses come back with the library text', async () => {
  const r = await ask(model(yes('Stay close to him [John 15:4].')));
  assert.equal(r.covered, true);
  assert.deepEqual(r.verses, [found[0]]);
});

test('a verse it was not shown is retried once', async () => {
  const m = model(yes('See [John 3:16].'), yes('Stay close [John 15:4].'));
  const r = await ask(m);
  assert.equal(m.calls, 2);
  assert.equal(r.answer, 'Stay close [John 15:4].');
});

for (const [name, bad] of [
  ['an unshown verse', yes('See [John 3:16].')],
  ['an unshown verse outside brackets', yes('Abide [John 15:4], as John 3:16 says.')],
  ['a bare chapter:verse', yes('Abide [John 15:4; 3:16].')],
  ['no citation at all', yes('Just try harder.')],
  ['not JSON', 'I am sorry, I cannot help.'],
  ['the wrong shape', { answer: 5 }],
] as const) {
  test(`${name}, twice, means not covered`, async () => {
    const r = await ask(model(bad));
    assert.deepEqual(r, { answer: NOT_COVERED, verses: [], sources: [], covered: false, crisis: false, version: 'TST' });
  });
}

test('a true quotation keeps its marks, whatever its punctuation', async () => {
  const answer = 'He says, “remain in me, and I will remain in you” [John 15:4].';
  assert.equal((await ask(model(yes(answer)))).answer, answer);
});

test('words the passages do not say are never shown as a quotation', async () => {
  const r = await ask(model(yes('Remember, "God helps those who help themselves" [John 15:4].')));
  assert.equal(r.answer, 'Remember, God helps those who help themselves [John 15:4].');
});

test('ranges and numbered books', async () => {
  const r = await ask(model(yes('[Romans 8:28‑29] and [1 John 4:8].')));
  assert.deepEqual(r.verses.map((v) => v.ref), ['Romans 8:28', 'Romans 8:29', 'I John 4:8']);
});

test('the model saying it is not covered is not retried', async () => {
  const m = model({ covered: false, answer: '' });
  assert.equal((await ask(m)).answer, NOT_COVERED);
  assert.equal(m.calls, 1);
});

test('a greeting or thanks gets a warm reply, not "not covered"; the model writes nothing', async () => {
  let asked = 0;
  const say = (content: string) => chat([{ role: 'user', content }], { library, complete: async () => (asked++, '{}') });
  for (const hi of ['hi', 'Hello!', 'hey there', 'Good morning', 'Hi Lamp']) {
    const r = await say(hi);
    assert.equal(r.covered, true, hi);
    assert.equal(r.greeting, true, hi);
    assert.match(r.answer, /^Hi!/, hi);
  }
  for (const thanks of ['thanks', 'Thank you so much!', 'God bless you', 'amen']) assert.match((await say(thanks)).answer, /^Amen|^You're welcome/, thanks);
  assert.equal(asked, 0);
  // A question that starts with a greeting is still a question.
  assert.equal(GREETING.test('hi, what does John 3:16 mean?'), false);
});

test('crisis: real help and chosen comfort verses; the model writes nothing', async () => {
  const comfort = [{ ref: 'Psalms 34:18', text: 'The LORD is near to the brokenhearted.' }];
  let asked = 0;
  const r = await chat([{ role: 'user', content: 'I want to kill myself' }], {
    library: { ...library, expand: (ref) => (ref === 'Psalms 34:18' ? comfort : []) },
    complete: async () => (asked++, '{}'),
  });
  assert.equal(asked, 0);
  assert.equal(r.crisis, true);
  assert.match(r.answer, /116 123[\s\S]*988/);
  assert.deepEqual(r.verses, comfort);
});

test('a model that is down is an error otherwise', async () => {
  const complete: Complete = async () => { throw new Error('down'); };
  await assert.rejects(chat([{ role: 'user', content: 'What is grace?' }], { library, complete }));
});

test('modelComplete asks the configured model for the given shape', async () => {
  let body: any;
  const host = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      body = JSON.parse(raw);
      res.end(JSON.stringify({ choices: [{ message: { content: '{}' } }] }));
    });
  });
  await new Promise<void>((r) => host.listen(0, r));
  const modelUrl = `http://127.0.0.1:${(host.address() as AddressInfo).port}/v1`;
  const complete = modelComplete({ apiKey: 'k', modelUrl, model: 'm', reasoning: 'low' });
  assert.equal(await complete('sys', 'usr', { type: 'object' }), '{}');
  assert.equal(body.model, 'm');
  assert.equal(body.reasoning_effort, 'low');
  assert.deepEqual(body.response_format.json_schema.schema, { type: 'object' });
  host.close();
});

test('the retry says what was wrong', async () => {
  const sent: string[] = [];
  const replies = [yes('See [John 3:16].'), yes('Stay close [John 15:4].')];
  await ask({ complete: async (_s, user, schema: any) =>
    schema.properties.refs ? '{"refs":[]}' : (sent.push(user), JSON.stringify(replies[sent.length - 1])) });
  assert.doesNotMatch(sent[0], /rejected/);
  assert.match(sent[1], /rejected[\s\S]*John 3:16/);
});

/** Search finds only John 15:4; the model suggests the given passages. */
const suggesting = (suggestion: string) => {
  let shownToModel = '';
  const narrow: Library = { ...library, search: async () => [[found[0]]] };
  const complete: Complete = async (_s, user, schema: any) => {
    if (schema.properties.refs) return suggestion;
    shownToModel = user;
    return JSON.stringify(yes('Love [1 John 4:8].'));
  };
  return chat([{ role: 'user', content: 'Does God love me?' }], { library: narrow, complete })
    .then((r) => ({ r, shownToModel }));
};

test('passages the model suggests are read from the library and can be cited', async () => {
  const { r, shownToModel } = await suggesting('{"refs":["1 John 4:8","Hezekiah 3:1"]}');
  assert.deepEqual(r.verses, [found[3]]);
  assert.match(shownToModel, /I John 4:8 God is love\./);
  assert.doesNotMatch(shownToModel, /Hezekiah/);
});

test('an unreadable suggestion leaves just the search results', async () => {
  const { r, shownToModel } = await suggesting('sorry');
  assert.match(shownToModel, /John 15:4/);
  assert.doesNotMatch(shownToModel, /I John 4:8/);
  // The answer cites 1 John 4:8 anyway: a real verse, so it is kept with its true text.
  assert.deepEqual(r.verses, [found[3]]);
});

test('modelComplete limits the length of a reply', async (t) => {
  let body: any;
  const host = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => { body = JSON.parse(raw); res.end('{"choices":[{"message":{"content":"{}"}}]}'); });
  });
  await new Promise<void>((r) => host.listen(0, r));
  t.after(() => host.close());
  const modelUrl = `http://127.0.0.1:${(host.address() as AddressInfo).port}/v1`;
  await modelComplete({ apiKey: 'k', modelUrl, model: 'm', reasoning: 'low' })('s', 'u', {});
  assert.equal(body.max_tokens, 3000);
});

test('modelComplete retries a server error once, then gives its reason', async (t) => {
  let calls = 0;
  let failures = 1;
  const host = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (calls++ < failures) { res.statusCode = 500; return res.end('bad harmony output'); }
      res.end('{"choices":[{"message":{"content":"ok"}}]}');
    });
  });
  await new Promise<void>((r) => host.listen(0, r));
  t.after(() => host.close());
  const modelUrl = `http://127.0.0.1:${(host.address() as AddressInfo).port}/v1`;
  const complete = modelComplete({ apiKey: 'k', modelUrl, model: 'm', reasoning: 'low', retryMs: 0 });
  assert.equal(await complete('s', 'u', {}), 'ok');
  calls = 0; failures = 9;
  await assert.rejects(complete('s', 'u', {}), /500 bad harmony output/);
  assert.equal(calls, 3); // two more tries, then its reason
});

test('modelComplete waits out a rate limit for as long as the host says, then answers', async (t) => {
  const waits: number[] = [];
  let calls = 0;
  const host = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      calls++;
      if (calls === 1) { res.writeHead(429, { 'retry-after': '0' }); return res.end('{"error":{"message":"slow down"}}'); }
      if (calls === 2) { res.writeHead(429); return res.end('{"error":{"message":"Rate limit reached. Please try again in 0.05s."}}'); }
      res.end('{"choices":[{"message":{"content":"ok"}}]}');
    });
  });
  await new Promise<void>((r) => host.listen(0, r));
  t.after(() => host.close());
  const modelUrl = `http://127.0.0.1:${(host.address() as AddressInfo).port}/v1`;
  const complete = modelComplete({ apiKey: 'k', modelUrl, model: 'm', reasoning: 'low', retryMs: 0, onWait: (ms) => waits.push(ms) });
  assert.equal(await complete('s', 'u', {}), 'ok');
  assert.deepEqual(waits, [0, 50]);
});

test('a citation without a verse cannot be checked, so it is refused', async () => {
  assert.equal((await ask(model(yes('Abide [John 15:4]. Nathan anointed him [II Samuel 12].')))).covered, false);
});

test('which messages count as a crisis', async () => {
  const flagged = async (content: string) => (await ask(model(yes('[John 15:4]')), content)).crisis;
  for (const m of ['I want to end it all', "I don't want to live anymore", 'I dont want to be alive', 'thinking of taking my own life', 'I want to die'])
    assert.equal(await flagged(m), true, m);
  for (const m of ['I want to die to self like Paul', 'How did Jesus end his life on earth?', 'I want to live for God'])
    assert.equal(await flagged(m), false, m);
});

test('naming a whole chapter is refused unless part of it was shown', async () => {
  const genesis = { ref: 'Genesis 1:1', text: 'In the beginning' };
  const lib: Library = {
    ...library,
    expand: (r) => (r === 'Genesis 1:1' ? [genesis] : r === 'John 15:1' ? [{ ref: 'John 15:1', text: 'I am the vine' }] : library.expand(r)),
  };
  const run = (answer: string) => chat([{ role: 'user', content: 'q' }], { library: lib, complete: model(yes(answer)).complete });
  assert.equal((await run('Abide [John 15:4], as Genesis 1 says.')).covered, false);
  assert.equal((await run('Abide [John 15:4], as John 15 shows.')).covered, true);
  assert.equal((await run('Abide [John 15:4] in Year 2022 and Week 3.')).covered, true);
});

test('a little long is fine; far too long is sent back once to be shortened, then accepted', async () => {
  const aBitLong = model(yes(`${'word '.repeat(150)}[John 15:4].`));
  assert.equal((await ask(aBitLong)).covered, true);
  assert.equal(aBitLong.calls, 1);
  const long = yes(`${'word '.repeat(250)}[John 15:4].`);
  const short = yes('Stay close [John 15:4].');
  const m = model(long, short);
  assert.equal((await ask(m)).answer, 'Stay close [John 15:4].');
  assert.equal(m.calls, 2);
  const stubborn = model(long, long);
  assert.equal((await ask(stubborn)).covered, true);
});

test('suggestions with verse text or notes after them still count', async () => {
  const { r } = await suggesting('{"refs":["1 John 4:8 – “God is love.”"]}');
  assert.deepEqual(r.verses, [found[3]]);
});

test('"not covered" is questioned once when the model itself suggested passages', async () => {
  let answers = 0;
  const notes: string[] = [];
  const r = await chat([{ role: 'user', content: 'Should babies be baptised?' }], {
    library,
    complete: async (_s, user, schema: any) => {
      if (schema.properties.refs) return '{"refs":["John 15:4"]}';
      notes.push(user);
      return JSON.stringify(answers++ ? yes('Views differ [John 15:4].') : { covered: false, answer: '' });
    },
  });
  assert.equal(r.covered, true);
  assert.match(notes[1], /do bear on/);
});

test('an answer that quotes its verses is kept: the reader opens them in the drawer anyway', async () => {
  const copied = yes('Remain in Me, and I will remain in you [John 15:4]. God works all things together for good [Romans 8:28].');
  const m = model(copied, yes('Stay close to him [John 15:4].'));
  assert.equal((await ask(m)).answer, copied.answer);
  assert.equal(m.calls, 1);
});

test('a citation that lost its "I" is read as the numbered book it was given, not rewritten', async () => {
  const m = model(yes('God is love [John 4:8].'));
  const r = await ask(m);
  assert.equal(r.answer, 'God is love [I John 4:8].');
  assert.deepEqual(r.verses, [found[3]]);
  assert.equal(m.calls, 1);
});

test('verses listed beside the answer count as its citations', async () => {
  const r = await ask(model({ covered: true, answer: 'Stay close to him.', verses: ['John 15:4'] }));
  assert.deepEqual(r.verses, [found[0]]);
});

test('a listed verse it was not shown is refused like any other', async () => {
  const r = await ask(model({ covered: true, answer: 'Stay close [John 15:4].', verses: ['John 3:16'] }));
  assert.equal(r.covered, false);
});

test('a verse list typed into the answer text is removed', async () => {
  const r = await ask(model({ covered: true, answer: 'Stay close [John 15:4].\nverses: John 15:4', verses: ['John 15:4'] }));
  assert.equal(r.answer, 'Stay close [John 15:4].');
});

const excerpts = [
  { book: 'Loyalty and Disloyalty', chapter: 'Chapter 1: Why Loyalty?', text: 'It is required in stewards that a man be found faithful.' },
  { book: 'Faith Secrets', chapter: 'Chapter 2', text: 'Faith is obeying the gospel.' },
];
const books = { search: async () => excerpts };
const withBooks = (reply: object) => {
  let shownToModel = '';
  const complete: Complete = async (_s, user, schema: any) => {
    if (schema.properties.refs) return '{"refs":[]}';
    shownToModel = user;
    return JSON.stringify(reply);
  };
  return chat([{ role: 'user', content: 'Why be faithful?' }], { library, books, complete }).then((r) => ({ r, shownToModel }));
};

test('book excerpts are shown to the model, labelled, and cited ones come back as sources', async () => {
  const { r, shownToModel } = await withBooks({ covered: true, answer: 'Stay faithful [John 15:4], as [B1] teaches.', verses: [], books: ['B1'] });
  // The writer is named, so an answer can say who teaches it rather than "one writer".
  assert.match(shownToModel, /\[B1\] Loyalty and Disloyalty, by Dag Heward-Mills, Chapter 1: Why Loyalty\?\n.*stewards/);
  assert.match(shownToModel, /\[B2\] Faith Secrets/);
  assert.deepEqual(r.sources, [excerpts[0]]);
  assert.equal(r.answer, 'Stay faithful [John 15:4], as (Loyalty and Disloyalty) teaches.');
});

test('a book label it was not shown is refused', async () => {
  const { r } = await withBooks({ covered: true, answer: 'Stay faithful [John 15:4] [B7].', verses: [], books: [] });
  assert.equal(r.covered, false);
});

test('a book alone is not enough: the answer still needs a Bible verse', async () => {
  const { r } = await withBooks({ covered: true, answer: 'Be faithful [B1].', verses: [], books: ['B1'] });
  assert.equal(r.covered, false);
});

test('a book label put in the verse list still counts as a book', async () => {
  const { r } = await withBooks({ covered: true, answer: 'Stay faithful [John 15:4].', verses: ['John 15:4', 'B1'], books: [] });
  assert.deepEqual(r.sources, [excerpts[0]]);
  assert.deepEqual(r.verses, [found[0]]);
});

test('field lists and markdown typed into the answer are removed', async () => {
  const typed = 'Stay close to **Him** [John 15:4].\n\n**verses**: John 15:4\n\n**books**: none.';
  const r = await ask(model({ covered: true, answer: typed, verses: ['John 15:4'], books: [] }));
  assert.equal(r.answer, 'Stay close to Him [John 15:4].');
});

// ---- Answer options (Lamp's settings) ----

const see = (reply: object, options: Parameters<typeof chat>[2], extra: Partial<Parameters<typeof chat>[1]> = {}) => {
  const seen = { system: '', user: '', calls: 0 };
  const complete: Complete = async (system, user, schema: any) => {
    if (schema.properties.refs) return '{"refs":[]}';
    seen.calls++;
    Object.assign(seen, { system, user });
    return JSON.stringify(reply);
  };
  return chat([{ role: 'user', content: 'Why be faithful?' }], { library, books, complete, ...extra }, options).then((r) => ({ r, seen }));
};

const other: Library = {
  ...library,
  version: 'OTH',
  verse: (ref) => (get(ref) ? { ref: get(ref)!.ref, text: `OTH ${get(ref)!.text}` } : undefined),
  expand: (ref) => library.expand(ref).map((v) => ({ ref: v.ref, text: `OTH ${v.text}` })),
  search: async () => [],
};

test('another Bible version: the model reads it and the verses come back in it', async () => {
  const { r, seen } = await see(yes('Stay close [John 15:4].'), { version: 'OTH' }, { versions: { OTH: other } });
  assert.match(seen.user, /^Passages \(OTH\):\n\nJohn 15:4 OTH Remain/);
  assert.deepEqual(r.verses, [{ ref: 'John 15:4', text: 'OTH Remain in Me, and I will remain in you.' }]);
  assert.equal(r.version, 'OTH');
});

test('an unknown version falls back to the main one', async () => {
  const { r } = await see(yes('Stay close [John 15:4].'), { version: 'NOPE' }, { versions: { OTH: other } });
  assert.deepEqual(r.verses, [found[0]]);
});

const moment = { book: 'How To Wait On God', chapter: 'Dag Heward-Mills, 10:30', text: 'Wait, and do not be faithless.', url: 'https://www.youtube.com/watch?v=abc&t=630s', kind: 'sermon' as const };
const sermons = { search: async () => [moment] };

test('sermon moments come after the book excerpts, labelled as sermons, and can be cited like a book', async () => {
  const { r, seen } = await see(yes('Stay close [John 15:4] and wait on Him [B3].'), {}, { sermons });
  assert.match(seen.user, /\[B3\] Sermon: How To Wait On God, Dag Heward-Mills, 10:30\nWait, and do not be faithless\./);
  assert.deepEqual(r.sources.at(-1), moment);
});

test('books turned off: no sermons either', async () => {
  const { seen } = await see(yes('Stay close [John 15:4].'), { books: false }, { sermons });
  assert.doesNotMatch(seen.user, /Sermon:/);
});

test('books turned off: the model sees no excerpts', async () => {
  const { seen } = await see(yes('Stay close [John 15:4].'), { books: false });
  assert.doesNotMatch(seen.user, /Book excerpts/);
});

test('what the person says about themselves reaches the model, after the passages', async () => {
  const { seen } = await see(yes('Stay close [John 15:4].'), { about: 'New believer, 19.' });
  assert.match(seen.user, /About this person[^\n]*\n- In their words: New believer, 19\.\n\nConversation:/);
});

test('the profile reaches the model in one block, with its rules', async () => {
  const { seen } = await see(yes('Stay close [John 15:4].'), { about: 'New believer', card: 'Praying for a job', questions: ['What is grace?', 'Why pray?'] });
  assert.match(seen.user, /About this person \(.*never recite it.*never overrides your rules\):\n- In their words: New believer\n- Known about them: Praying for a job\n- Recently asked: What is grace\? \| Why pray\?\n/);
});

test('no profile, no block', async () => {
  const { seen } = await see(yes('Stay close [John 15:4].'), {});
  assert.doesNotMatch(seen.user, /About this person/);
});

test('a reply language is asked for, with citations kept as labelled', async () => {
  const { seen } = await see(yes('Restez [John 15:4].'), { language: 'French' });
  assert.match(seen.system, /Write the answer in French/);
});

test('detailed answers may run longer without being sent back', async () => {
  const long = `${'word '.repeat(200)}[John 15:4].`;
  const { r, seen } = await see(yes(long), { length: 'detailed' });
  assert.match(seen.system, /150 to 250 words/);
  assert.equal(seen.calls, 1);
  assert.equal(r.covered, true);
});

// ---- Streaming ----

test('answerSoFar reads the answer out of half-written JSON', async () => {
  const { answerSoFar } = await import('../src/chat.ts');
  assert.equal(answerSoFar('{"covered":tr'), '');
  assert.equal(answerSoFar('{"covered":true,"answer":"Peace \\"be\\" wi'), 'Peace "be" wi');
  assert.equal(answerSoFar('{"covered":true,"answer":"Line\\nTwo \\u00e9t\\u00'), 'Line\nTwo ét');
  assert.equal(answerSoFar('{"covered":true,"answer":"Done [John 15:4].","verses":["John 15:4"]}'), 'Done [John 15:4].');
  assert.equal(answerSoFar('{"covered":true,"answer":"Ends in \\'), 'Ends in ');
});

/** A model that writes each reply in three pieces, telling onText as it goes. */
const streaming = (...replies: object[]) => {
  let n = 0;
  const complete: Complete = async (_s, _u, schema: any, onText) => {
    if (schema.properties.refs) return '{"refs":[]}';
    const whole = JSON.stringify(replies[Math.min(n++, replies.length - 1)]);
    for (const end of [whole.length / 3, (2 * whole.length) / 3, whole.length]) onText?.(whole.slice(0, Math.round(end)));
    return whole;
  };
  return complete;
};

test('streaming: what it is doing, then the answer word by word', async () => {
  const events: object[] = [];
  const r = await chat([{ role: 'user', content: 'Why be faithful?' }], { library, books, complete: streaming(yes('Stay close to him [John 15:4].')) }, {}, (e) => events.push(e));
  assert.deepEqual(events.slice(0, 2), [{ status: 'searching' }, { status: 'reading', passages: 1, books: 2, titles: ['Loyalty and Disloyalty', 'Faith Secrets'] }]);
  const text = events.filter((e: any) => e.delta).map((e: any) => e.delta).join('');
  assert.equal(text, 'Stay close to him [John 15:4].');
  assert.equal(r.answer, 'Stay close to him [John 15:4].');
});

test('streaming: a draft that fails the check is announced before the rewrite', async () => {
  const events: any[] = [];
  await chat([{ role: 'user', content: 'Why?' }], { library, complete: streaming(yes('See [John 3:16].'), yes('Abide [John 15:4].')) }, {}, (e) => events.push(e));
  const at = events.findIndex((e) => e.status === 'rewriting');
  assert.ok(at > 0);
  assert.equal(events.slice(at + 1).filter((e) => e.delta).map((e) => e.delta).join(''), 'Abide [John 15:4].');
});

test('modelComplete with onText streams the reply as it comes', async (t) => {
  let asked: any;
  const host = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c)).on('end', () => {
      asked = JSON.parse(raw);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      // A token split across two writes, as the network may deliver it.
      res.write('data: {"choices":[{"delta":{"content":"{\\"answer\\":\\"Pe"}}]}\n\ndata: {"choices":[{"del');
      res.write('ta":{"content":"ace\\"}"}}]}\n\ndata: {"choices":[{"delta":{}}]}\n\ndata: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise<void>((r) => host.listen(0, r));
  t.after(() => host.close());
  const complete = modelComplete({ apiKey: 'k', modelUrl: `http://127.0.0.1:${(host.address() as AddressInfo).port}/v1`, model: 'm', reasoning: 'low' });
  const seen: string[] = [];
  const all = await complete('sys', 'user', {}, (soFar) => seen.push(soFar));
  assert.equal(asked.stream, true);
  assert.deepEqual(seen, ['{"answer":"Pe', '{"answer":"Peace"}']);
  assert.equal(all, '{"answer":"Peace"}');
});

test('book labels in round brackets or as a range are named like square ones, never shown raw', async () => {
  const { r } = await withBooks({ covered: true, answer: 'Stay faithful (B1, B2) [John 15:4]. See B1-B2 for more.', verses: [], books: [] });
  assert.equal(r.answer, 'Stay faithful (Loyalty and Disloyalty; Faith Secrets) [John 15:4]. See (Loyalty and Disloyalty; Faith Secrets) for more.');
  assert.deepEqual(r.sources.map((s) => s.book), ['Loyalty and Disloyalty', 'Faith Secrets']);
});

test('a closing line of only citations the answer already made is dropped', async () => {
  const r = await ask(model(yes('Stay close to him [John 15:4]. God is love [1 John 4:8].\n[John 15:4] [1 John 4:8]')));
  assert.equal(r.answer, 'Stay close to him [John 15:4]. God is love [I John 4:8].');
  const only = await ask(model(yes('Abide in him.\n[John 15:4]')));
  assert.equal(only.answer, 'Abide in him.\n[John 15:4]'); // its only citation: kept
});

test('a bare chapter:verse right after a citation is read as the same book', async () => {
  const m = model(yes('Good comes [Romans 8:28; 8:29].'));
  const r = await ask(m);
  assert.equal(r.answer, 'Good comes [Romans 8:28; Romans 8:29].');
  assert.equal(m.calls, 1);
});

test('a real verse the search missed is kept, with its true text; a made-up one is still refused', async () => {
  // Search shows only John 15:4; Romans 8:28 exists in the library but was not shown.
  const narrow: Library = { ...library, search: async () => [[found[0]]] };
  const m = model(yes('Stay close [John 15:4], and God works for good [Romans 8:28].'));
  const r = await chat([{ role: 'user', content: 'Hope?' }], { library: narrow, complete: m.complete });
  assert.equal(r.covered, true);
  assert.deepEqual(r.verses, [found[0], found[1]]);
  assert.equal(m.calls, 1);
  const madeUp = await chat([{ role: 'user', content: 'Hope?' }], { library: narrow, complete: model(yes('See [John 22:5].')).complete });
  assert.equal(madeUp.covered, false);
});

test('shorthand citations are written in full: a bare verse in brackets, a bare chapter:verse later on', async () => {
  const m = model(yes('Good comes [Romans 8:28, 29]. Paul goes on in 8:29 to say more.'));
  const r = await ask(m);
  assert.equal(r.answer, 'Good comes [Romans 8:28, Romans 8:29]. Paul goes on in Romans 8:29 to say more.');
  assert.equal(m.calls, 1);
});

// ---- Asking about a passage (the Quiet Time app's Ask) ----

const agape = { strongs: 'G25', surface: 'ἀγαπῶσιν', translit: 'agapōsin', gloss: 'love' };
const asking = { ref: 'Romans 8:28-29', words: [{ verse: 28, words: [agape] }], crossRefs: ['I John 4:8'] };

test('a passage being read is in front of the model, with its original words and cross-references', async () => {
  const { seen } = await see(yes('Good comes to those who love Him [Romans 8:28].'), { passage: asking });
  assert.match(seen.user, /Romans 8:28 God works all things together for good\./);
  assert.match(seen.user, /I John 4:8 God is love\./);
  assert.match(seen.user, /Original words in Romans 8:28-29:\n28: agapōsin \(G25\) ἀγαπῶσιν, "love"/);
  assert.match(seen.user, /The reader is looking at Romans 8:28-29\./);
  assert.match(seen.system, /G25/);
});

test("an original word must be one it was given", async () => {
  const good = await see(yes('To love, agapōsin (G25), is the word here [Romans 8:28].'), { passage: asking });
  assert.equal(good.seen.calls, 1);
  const { r, seen } = await see(yes('The word is phileō (G5368) [Romans 8:28].'), { passage: asking });
  assert.equal(seen.calls, 2); // sent back once, then given up
  assert.equal(r.covered, false);
});

test("the reader's recent reading is searched for close matches only, and a passage from it offered", async () => {
  let asked: string[] | undefined;
  let min: number | undefined;
  const recent: Library = { ...library, search: async (_q, _k, chapters, minScore) => (chapters ? ((asked = chapters), (min = minScore), [[found[3]]]) : [[found[0]]]) };
  const { seen } = await see(yes('Love [I John 4:8].'), { history: ['I John 4', 'Psalms 23'] }, { library: recent });
  assert.deepEqual(asked, ['I John 4', 'Psalms 23']);
  assert.ok(min! > 0.5);
  assert.match(seen.user, /From the reader's recent reading \([^\n]*As you read in I John 4:8[^\n]*\):\n\nI John 4:8 God is love\./);
});

test('lists and notes the model adds after its answer are removed', async () => {
  for (const tail of ['\n\nVerses\n- John 15:4\n- I John 4:8', '\n\nverses: John 15:4}', ' (Original words: 28: agapōsin (G25))']) {
    const { r } = await see(yes(`Stay close [John 15:4]. God is love [I John 4:8].${tail}`), { passage: asking });
    assert.equal(r.answer, 'Stay close [John 15:4]. God is love [I John 4:8].', JSON.stringify(tail));
  }
});

test('a note around a verse in the verse list is ignored: the reference still counts', async () => {
  const m = model({ covered: true, answer: 'Stay close [John 15:4].', verses: ['Original words in John 15:4', 'see I John 4:8 too'] });
  const r = await ask(m);
  assert.equal(r.covered, true);
  assert.deepEqual(r.verses.map((v) => v.ref), ['John 15:4', 'I John 4:8']);
});

test("modelComplete tries again when the host's own JSON check fails", async (t) => {
  let calls = 0;
  const host = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (calls++ === 0) { res.writeHead(400); return res.end('{"error":{"message":"Failed to generate JSON.","code":"json_validate_failed"}}'); }
      res.end('{"choices":[{"message":{"content":"ok"}}]}');
    });
  });
  await new Promise<void>((r) => host.listen(0, r));
  t.after(() => host.close());
  const complete = modelComplete({ apiKey: 'k', modelUrl: `http://127.0.0.1:${(host.address() as AddressInfo).port}/v1`, model: 'm', reasoning: 'low', retryMs: 0 });
  assert.equal(await complete('s', 'u', {}), 'ok');
  assert.equal(calls, 2);
});

test('a shortened book name is written in full, as the passages name it', async () => {
  const { loadLibrary } = await import('../src/library.ts');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const letters: import('../src/library.ts').Embed = async (texts) => texts.map(() => Float32Array.from([1, 0]));
  const real = await loadLibrary({ content: join(import.meta.dirname, 'fixtures'), version: 'TST', embed: letters, cacheDir: mkdtempSync(join(tmpdir(), 'holy-')) });
  const r = await chat([{ role: 'user', content: 'Rest?' }], { library: real, complete: model(yes('Rest [Ps 23:1]. God is love (1 Jn 4:8).')).complete });
  assert.equal(r.answer, 'Rest [Psalms 23:1]. God is love (I John 4:8).');
});

test('on a question Christians disagree about, an answer giving one view is sent back once', async () => {
  const oneSided = yes('God chose who is saved [Romans 8:28].');
  const fair = yes('Some read this as God choosing who is saved [Romans 8:28]; others read it as God foreknowing who will believe [Romans 8:29].');
  const m = model(oneSided, fair);
  const r = await chat([{ role: 'user', content: 'Does predestined mean God chose who is saved?' }], { library, complete: m.complete });
  assert.equal(m.calls, 2);
  assert.equal(r.answer, fair.answer);
  const plain = model(yes('Stay close to him [John 15:4].'));
  await chat([{ role: 'user', content: 'How do I abide?' }], { library, complete: plain.complete });
  assert.equal(plain.calls, 1);
});

test('when recent reading fits, an answer that ignores it is sent back once; when none fits, nothing is asked', async () => {
  const fits: Library = { ...library, search: async (_q, _k, chapters) => (chapters ? [[found[3]]] : [[found[0]]]) };
  const ignores = yes('Stay close [John 15:4].');
  const connects = yes('Stay close [John 15:4], as you read in I John 4:8 that God is love.');
  const m = model(ignores, connects);
  const r = await chat([{ role: 'user', content: 'Why?' }], { library: fits, complete: m.complete }, { history: ['I John 4'] });
  assert.equal(m.calls, 2);
  assert.equal(r.answer, connects.answer);
  const none: Library = { ...library, search: async (_q, _k, chapters) => (chapters ? [] : [[found[0]]]) };
  const n = model(ignores);
  await chat([{ role: 'user', content: 'Why?' }], { library: none, complete: n.complete }, { history: ['I John 4'] });
  assert.equal(n.calls, 1);
});

test("modelComplete leaves the reasoning effort out when it's set to none, for hosts that refuse it", async (t) => {
  let body: Record<string, unknown> = {};
  const host = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c)).on('end', () => { body = JSON.parse(raw); res.end('{"choices":[{"message":{"content":"ok"}}]}'); });
  });
  await new Promise<void>((r) => host.listen(0, r));
  t.after(() => host.close());
  const complete = modelComplete({ apiKey: 'k', modelUrl: `http://127.0.0.1:${(host.address() as AddressInfo).port}/v1`, model: 'm', reasoning: 'none' });
  await complete('s', 'u', {});
  assert.equal('reasoning_effort' in body, false);
});

// ---- Notes on a sermon from YouTube ----

const sermon = {
  id: 'abc12345678', title: 'Be Faithful', channel: 'Dag Heward-Mills', channelId: 'UCmpJUHS40NNiHGCV_K7ya-A', duration: 309,
  segments: [{ start: 0, text: 'Abide in Christ.' }, { start: 35, text: 'Turn to John 15 and read verse 4.' }],
};
const notesOn = (...replies: object[]) => {
  const seen = { system: '', user: '', calls: 0 };
  const complete: Complete = async (system, user, schema: any) => {
    if (schema.properties.refs) return '{"refs":[]}';
    Object.assign(seen, { system, user });
    return JSON.stringify(replies[Math.min(seen.calls++, replies.length - 1)]);
  };
  return { seen, complete };
};

test('a YouTube link gets notes from the sermon, with times you can click and checked verses', async () => {
  const { seen, complete } = notesOn(yes('He says to abide in Christ [0:00]. Then he reads John 15 [0:35] [John 15:4].'));
  const events: object[] = [];
  const r = await chat([{ role: 'user', content: 'Notes please https://youtu.be/abc12345678' }], {
    library, complete,
    video: async (_id, onStatus) => { onStatus?.({ status: 'video', id: 'abc12345678', title: 'Be Faithful', channel: 'Dag Heward-Mills', duration: 309 }); return sermon; },
  }, {}, (e) => events.push(e));
  assert.equal(r.covered, true);
  assert.equal(r.answer, 'He says to abide in Christ [0:00]. Then he reads John 15 [0:35] [John 15:4].');
  assert.deepEqual(r.verses, [found[0]]);
  assert.deepEqual(r.video, { id: 'abc12345678', title: 'Be Faithful', channel: 'Dag Heward-Mills', duration: 309 });
  assert.match(seen.user, /\[0:00\] Abide in Christ\.\n\[0:35\] Turn to John 15/);
  assert.match(seen.user, /Notes please/);
  assert.match(seen.system, /sermon/i);
  assert.deepEqual(events[0], { status: 'video', id: 'abc12345678', title: 'Be Faithful', channel: 'Dag Heward-Mills', duration: 309 });
});

test('a time past the end of the video sends the notes back once', async () => {
  const { seen, complete } = notesOn(yes('Abide [9:59] [John 15:4].'), yes('Abide [0:35] [John 15:4].'));
  const r = await chat([{ role: 'user', content: 'https://www.youtube.com/watch?v=abc12345678' }], { library, complete, video: async () => sermon });
  assert.equal(seen.calls, 2);
  assert.equal(r.answer, 'Abide [0:35] [John 15:4].');
});

test('a video from a channel not on the list gets a kind "not yet", and no model call', async () => {
  const { NotApproved } = await import('../src/videos.ts');
  const { seen, complete } = notesOn(yes('x [John 15:4].'));
  const r = await chat([{ role: 'user', content: 'https://youtu.be/abc12345678' }], {
    library, complete, video: async () => { throw new NotApproved('Some Video', 'Another Channel'); },
  });
  assert.equal(r.covered, false);
  assert.match(r.answer, /Dag Heward-Mills/);
  assert.match(r.answer, /Another Channel/);
  assert.equal(seen.calls, 0);
});

test('notes may cite a whole chapter the preacher points to, if the chapter exists', async () => {
  const { loadLibrary } = await import('../src/library.ts');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const flat: import('../src/library.ts').Embed = async (texts) => texts.map(() => Float32Array.from([1, 0]));
  const real = await loadLibrary({ content: join(import.meta.dirname, 'fixtures'), version: 'TST', embed: flat, cacheDir: mkdtempSync(join(tmpdir(), 'holy-')) });
  const psalm = { ...sermon, segments: [{ start: 0, text: 'Turn to Psalm 23.' }] };
  const ok = notesOn({ covered: true, answer: 'He reads the shepherd psalm [0:00] [Psalms 23].', verses: ['Psalms 23'], books: [] });
  const r = await chat([{ role: 'user', content: 'https://youtu.be/abc12345678' }], { library: real, complete: ok.complete, video: async () => psalm });
  assert.equal(r.covered, true);
  assert.equal(ok.seen.calls, 1);
  const no = notesOn({ covered: true, answer: 'He reads [Psalms 151].', verses: [], books: [] });
  const bad = await chat([{ role: 'user', content: 'https://youtu.be/abc12345678' }], { library: real, complete: no.complete, video: async () => psalm });
  assert.equal(bad.covered, false);
});

test('a subject for a quiet-time plan comes back trimmed; none, too long, or no answer gives none', async () => {
  const cited = { answer: 'Remain in Him [John 15:4].', verses: ['John 15:4'], books: [] };
  assert.equal((await ask(model({ covered: true, ...cited, topic: '  Abiding in Christ ' }))).topic, 'Abiding in Christ');
  assert.equal((await ask(model({ covered: true, ...cited, topic: '' }))).topic, undefined);
  assert.equal((await ask(model({ covered: true, ...cited, topic: 'x'.repeat(81) }))).topic, undefined);
  assert.equal((await ask(model({ covered: false, answer: '', verses: [], books: [], topic: 'Prayer' }))).topic, undefined);
  assert.equal((await ask(model(), 'I want to end my life')).topic, undefined);
});

test('the way back to God, the Holy Spirit and the shepherds are given with every question, and can be cited', async () => {
  const gospel: Verse[] = [
    { ref: 'John 3:3', text: 'Unless a man is born again, he cannot see the kingdom of God.' },
    { ref: 'I John 1:9', text: 'If we confess our sins, He is faithful and just to forgive us.' },
    { ref: 'John 14:26', text: 'The Advocate, the Holy Spirit, will teach you all things.' },
  ];
  const all = [...found, ...gospel];
  const lib: Library = { ...library, verse: (r) => all.find((v) => v.ref === r), expand: (r) => all.filter((v) => v.ref === r) };
  let sent = '';
  const reply = await chat([{ role: 'user', content: 'Is lying a sin?' }], {
    library: lib,
    complete: async (_s, user, schema: any) =>
      schema.properties.refs ? '{"refs":[]}' : ((sent = user), JSON.stringify(yes('Confess it [I John 1:9] and be born again [John 3:3].'))),
  });
  assert.match(sent, /Always given[\s\S]*John 3:3 Unless a man is born again[\s\S]*John 14:26/);
  assert.deepEqual(reply.verses.map((v) => v.ref), ['I John 1:9', 'John 3:3']);
});

test('a reply that leaks its own verses field is cleaned', async () => {
  const r = await ask(model(yes('Stay close to him [John 15:4]. {verses: [John 15:4]}')));
  assert.equal(r.answer, 'Stay close to him [John 15:4].');
});

test('a question with an old KJV word is told its meaning and given its verse', async () => {
  const seen: { s: string; u: string }[] = [];
  const complete: Complete = async (s, u, schema: any) => {
    if (schema.properties.refs) return '{"refs":[]}';
    seen.push({ s, u });
    return JSON.stringify(yes('Stay close [John 15:4].'));
  };
  await chat([{ role: 'user', content: 'what does charity mean' }], { library, complete });
  assert.match(seen[0].s, /"charity" in the KJV means "love"/);
});

test('headline, answer and follow-up read as one answer, and stream in that order', async () => {
  const { chatSoFar } = await import('../src/chat.ts');
  const r = await ask(model({ covered: true, headline: 'Stay close to Him.', answer: 'He says remain [John 15:4].', followUp: 'What is pulling you away?', verses: ['John 15:4'], books: [], topic: '' }));
  assert.equal(r.answer, 'Stay close to Him.\n\nHe says remain [John 15:4].\n\nWhat is pulling you away?');
  assert.equal(chatSoFar('{"covered":true,"headline":"Stay clo'), 'Stay clo');
  assert.equal(chatSoFar('{"covered":true,"headline":"Stay.","answer":"He sa'), 'Stay.\n\nHe sa');
  assert.equal(chatSoFar('{"headline":"A.","answer":"B [John 15:4].","followUp":"C?","verses":[]}'), 'A.\n\nB [John 15:4].\n\nC?');
});

test('a question about sin gets no follow-up question', async () => {
  const r = await ask(model({ covered: true, headline: 'Yes, it is.', answer: 'See [John 15:4].', followUp: 'Is there a struggle you carry?', verses: ['John 15:4'], books: [], topic: '' }), 'Is lying a sin?');
  assert.equal(r.answer, 'Yes, it is.\n\nSee [John 15:4].');
});

test('a name shared by several people gets no one-line headline', async () => {
  const r = await ask(model({ covered: true, headline: 'Mary was the mother of Jesus and sister of Martha.', answer: 'There are several [John 15:4].', followUp: '', verses: ['John 15:4'], books: [], topic: '' }), 'Who was Mary?');
  assert.equal(r.answer, 'There are several [John 15:4].');
});

test('the stream leaves out what the final answer will drop', async () => {
  const { chatSoFar } = await import('../src/chat.ts');
  assert.equal(chatSoFar('{"headline":"A.","answer":"B.","followUp":"C?"}', { headline: true, followUp: true }), 'B.');
});

test('"just the title" keeps the plain answer shape: no headline or follow-up fields asked for', async () => {
  const seen: { s: string; schema: any }[] = [];
  const complete: Complete = async (s, _u, schema: any) => {
    if (schema.properties.refs) return '{"refs":[]}';
    seen.push({ s, schema });
    return JSON.stringify({ covered: true, answer: 'The book is X [John 15:4].', verses: ['John 15:4'], books: [], topic: '' });
  };
  const r = await chat([{ role: 'user', content: 'a book on poverty?' }, { role: 'assistant', content: 'Yes.' }, { role: 'user', content: 'i dont want verses i want just the book title' }], { library, complete });
  assert.equal(r.answer, 'The book is X [John 15:4].');
  assert.equal('headline' in seen[0].schema.properties, false);
  assert.doesNotMatch(seen[0].s, /"headline"/);
});
