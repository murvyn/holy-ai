import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkSermon, loadSermonLibrary } from '../src/sermons.ts';
import type { Video } from '../src/videos.ts';

const sermon = (id: string, title: string, lines: [number, string][], duration = 3600): Video => ({
  id, title, channel: 'Dag Heward-Mills', channelId: 'UC1', duration, segments: lines.map(([start, text]) => ({ start, text })),
});

test('a sermon is cut into pieces of about two and a half minutes, each starting where it is said', () => {
  const v = sermon('a', 'Faith', [[0, 'Praise the Lord.'], [60, 'Turn to Hebrews 11.'], [140, 'Faith is the substance.'], [160, 'Now Abraham.'], [400, 'Amen.']]);
  assert.deepEqual(chunkSermon(v), [
    { start: 0, text: 'Praise the Lord. Turn to Hebrews 11. Faith is the substance.' },
    { start: 160, text: 'Now Abraham.' },
    { start: 400, text: 'Amen.' },
  ]);
});

// An embedding that only knows two words: enough to tell fear from marriage.
const embed = async (texts: string[]) => texts.map((t) => {
  const v = new Float32Array(768);
  v[0] = /fear|afraid/i.test(t) ? 1 : 0;
  v[1] = /marri|wife|husband/i.test(t) ? 1 : 0;
  v[2] = 0.1;
  return v;
});

test('the library finds the sermon moment that speaks to a question, with a link to that minute', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'holy-library-'));
  writeFileSync(join(dir, 'fear1234567.json'), JSON.stringify(sermon('fear1234567', 'Be Strong', [[0, 'Welcome.'], [630, 'Do not be afraid, fear not.']])));
  writeFileSync(join(dir, 'marr1234567.json'), JSON.stringify(sermon('marr1234567', 'Be Faithful', [[0, 'Love your wife.']])));
  writeFileSync(join(dir, 'song1234567.json'), JSON.stringify(sermon('song1234567', 'Worship Collection Vol. 3', [[0, 'Fear not, sing.']])));
  const library = await loadSermonLibrary({ dir, embed, minWords: 0 });
  const [hit] = await library.search('I am afraid of the future', 1);
  assert.deepEqual(hit, {
    book: 'Be Strong', chapter: 'Dag Heward-Mills, 10:30', text: 'Do not be afraid, fear not.',
    url: 'https://www.youtube.com/watch?v=fear1234567&t=630s', kind: 'sermon',
  });
  assert.ok(existsSync(join(dir, 'fear1234567.v256'))); // kept, so the next start doesn't embed it again
  assert.equal(existsSync(join(dir, 'song1234567.v256')), false); // songs aren't sermons
});

test('sermons collected later are found after a refresh, and nothing below the bar is offered', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'holy-library-'));
  const library = await loadSermonLibrary({ dir, embed, minScore: 0.5, minWords: 0 });
  assert.deepEqual(await library.search('afraid'), []);
  writeFileSync(join(dir, 'fear1234567.json'), JSON.stringify(sermon('fear1234567', 'Be Strong', [[0, 'Fear not.'], [200, 'Love your wife.']])));
  await library.refresh();
  assert.deepEqual((await library.search('afraid')).map((e) => e.text), ['Fear not.']);
});

test('filler (applause, greetings, music breaks) is left out of the index', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'holy-library-'));
  const words = (n: number) => Array.from({ length: n }, () => 'fear').join(' ');
  writeFileSync(join(dir, 'fear1234567.json'), JSON.stringify(sermon('fear1234567', 'Be Strong', [[0, 'Thank you. Thank you. Clap.'], [200, words(70)]])));
  const library = await loadSermonLibrary({ dir, embed });
  assert.deepEqual((await library.search('afraid', 5)).map((e) => e.chapter), ['Dag Heward-Mills, 3:20']);
});

// The embedding server has one processor: a big batch outlasts the request and blocks every search behind it.
test('a sermon is indexed one piece at a time, so searches can get in between', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'holy-library-'));
  writeFileSync(join(dir, 'long1234567.json'), JSON.stringify(sermon('long1234567', 'Be Strong', [[0, 'Fear not.'], [200, 'Love your wife.'], [400, 'Amen.']])));
  const sizes: number[] = [];
  const library = await loadSermonLibrary({ dir, minWords: 0, embed: (texts) => { sizes.push(texts.length); return embed(texts); } });
  assert.deepEqual(sizes, [1, 1, 1]);
  assert.equal((await library.search('afraid', 1))[0].text, 'Fear not.');
});
