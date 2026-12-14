import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLibrary, type Embed } from '../src/library.ts';

// Fake embedder: letter counts. The query/document prefixes are stripped so only the text counts.
let embedded = 0;
const embed: Embed = async (texts) => {
  embedded += texts.length;
  return texts.map((t) => {
    const v = new Float32Array(26);
    for (const c of t.replace(/^.*search_(document|query): /, '')) {
      const i = c.charCodeAt(0) - 97;
      if (i >= 0 && i < 26) v[i]++;
    }
    return v;
  });
};
const content = join(import.meta.dirname, 'fixtures');
const cacheDir = mkdtempSync(join(tmpdir(), 'holy-'));
const load = () => loadLibrary({ content, version: 'TST', embed, cacheDir });
const refs = (vs: { ref: string }[]) => vs.map((v) => v.ref);

test('finds a verse however the book is spelled', async () => {
  const lib = await load();
  assert.deepEqual(lib.verse('1 john 4:8'), { ref: 'I John 4:8', text: 'zzzz' });
  assert.deepEqual(lib.verse('I John 4:8'), lib.verse('1 john 4:8'));
  assert.equal(lib.verse('Psalm 23:1')!.ref, 'Psalms 23:1');
  assert.equal(lib.verse('1 John 4:8')!.ref, 'I John 4:8');
  assert.equal(lib.verse('John 3:16'), undefined);
});

test('expands ranges, and refuses a range that runs past the chapter', async () => {
  const lib = await load();
  assert.deepEqual(refs(lib.expand('Psalms 23:1-2')), ['Psalms 23:1', 'Psalms 23:2']);
  assert.deepEqual(refs(lib.expand('Psalms 23:1‑2')), ['Psalms 23:1', 'Psalms 23:2']);
  assert.deepEqual(lib.expand('Psalms 23:1-99'), []);
  assert.deepEqual(lib.expand('nonsense'), []);
});

test('search returns the closest passage first, with neighbours, merging overlaps', async () => {
  const lib = await load();
  const [first] = await lib.search('cccc dddd', 2);
  assert.deepEqual(refs(first), ['Psalms 23:2', 'Psalms 23:3', 'Psalms 23:4', 'Psalms 23:5']);
  const [z] = await lib.search('zzzz', 1);
  assert.deepEqual(refs(z), ['I John 4:7', 'I John 4:8']);
});

test('the index is cached: a second load embeds only the query', async () => {
  await load();
  embedded = 0;
  await (await load()).search('aaaa', 1);
  assert.equal(embedded, 1);
});

test('a shortened book name works when only one book starts that way', async () => {
  const lib = await load();
  assert.equal(lib.verse('1 Joh 4:8')!.ref, 'I John 4:8');
  assert.equal(lib.verse('Ps 23:1')!.ref, 'Psalms 23:1');
});

test('"Phil" is Philippians and "Phlm" is Philemon, as models write them', async () => {
  const lib = await load();
  assert.equal(lib.verse('Phil 4:6')!.ref, 'Philippians 4:6');
  assert.equal(lib.verse('Phlm 1:1')!.ref, 'Philemon 1:1');
  assert.equal(lib.verse('Philem 1:1')!.ref, 'Philemon 1:1');
});

test('search can be kept to chosen chapters, as for a reader’s recent reading', async () => {
  const lib = await load();
  const near = await lib.search('zzzz', 1, ['Psalms 23']);
  assert.ok(near.flat().every((v) => v.ref.startsWith('Psalms 23:')));
  assert.equal((await lib.search('zzzz', 1, ['1 John 4']))[0].some((v) => v.ref === 'I John 4:8'), true);
});

test('the KJV is read from Quiet Time’s content/kjv, book by book', async () => {
  const kjv = await loadLibrary({ content, version: 'KJV', cacheDir });
  assert.deepEqual(kjv.verse('I John 4:8'), { ref: '1 John 4:8', text: 'He that loveth not knoweth not God; for God is love.' });
});
