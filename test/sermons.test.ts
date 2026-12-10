import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectOne, costOf, nextUp, parseListing, stitch, type Queued } from '../src/sermons.ts';

const q = (id: string, views: number, duration = 3600): Queued => ({ id, title: id, channel: 'Dag Heward-Mills', channelId: 'UCmpJUHS40NNiHGCV_K7ya-A', views, duration });

test("a channel listing becomes the queue's rows; streams without a length and very long ones are left out", () => {
  const rows = parseListing('a1\t500\t3600\tOvercoming Fear\nb2\tNA\t1200\tFaith\nc3\t9\tNA\tLive now\nd4\t7\t20000\tAll-night prayer\n', { name: 'Dag Heward-Mills', id: 'UC1' });
  assert.deepEqual(rows, [
    { id: 'a1', title: 'Overcoming Fear', channel: 'Dag Heward-Mills', channelId: 'UC1', views: 500, duration: 3600 },
    { id: 'b2', title: 'Faith', channel: 'Dag Heward-Mills', channelId: 'UC1', views: 0, duration: 1200 },
  ]);
});

test('next up: most watched first, skipping what is done and what failed three times', () => {
  const queue = [q('a', 10), q('b', 900), q('c', 50), q('d', 70)];
  assert.equal(nextUp(queue, new Set(), {})?.id, 'b');
  assert.equal(nextUp(queue, new Set(['b']), { d: 3 })?.id, 'c');
  assert.equal(nextUp(queue, new Set(['a', 'b', 'c', 'd']), {}), undefined);
});

test('pieces are sent at most four at a time, and kept in order', async () => {
  const { inBatches } = await import('../src/sermons.ts');
  let running = 0, most = 0;
  const out = await inBatches([1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async (n) => {
    running++; most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, 5 * (10 - n)));
    running--;
    return n * 10;
  });
  assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70, 80, 90]);
  assert.equal(most, 4);
});

test('cost: DeepInfra whisper-large-v3-turbo per second of audio', () => {
  assert.equal(costOf(3600).toFixed(4), '0.0120');
});

test('pieces are stitched back with their times, notes like [Music] dropped', () => {
  assert.deepEqual(stitch([
    { offset: 0, segments: [{ start: 0.4, text: ' Praise the Lord.' }, { start: 5, text: ' [Music]' }] },
    { offset: 1800, segments: [{ start: 2.6, text: ' Turn to John 15.' }] },
  ]), [{ start: 0, text: 'Praise the Lord.' }, { start: 1803, text: 'Turn to John 15.' }]);
});

test('one sermon: download, cut into 10-minute pieces, transcribe each, save, delete the audio', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'holy-sermons-'));
  const run = async (cmd: string, args: string[]) => {
    if (cmd === 'yt-dlp') writeFileSync(args[args.indexOf('-o') + 1], 'audio');
    if (cmd === 'ffmpeg') for (const n of ['000', '001']) writeFileSync(args.at(-1)!.replace('%03d', n), 'piece');
    return '';
  };
  const sent: string[] = [];
  const transcribe = async (file: string) => {
    sent.push(file.slice(-7));
    return file.endsWith('000.mp3') ? [{ start: 1, text: 'First half.' }] : [{ start: 2, text: 'Second half.' }];
  };
  const video = await collectOne(q('abc', 5, 2400), { dataDir: dir, run, transcribe });
  assert.deepEqual(sent.sort(), ['000.mp3', '001.mp3']);
  assert.deepEqual(video.segments, [{ start: 1, text: 'First half.' }, { start: 602, text: 'Second half.' }]);
  assert.equal(JSON.parse(readFileSync(join(dir, 'videos', 'abc.json'), 'utf8')).title, 'abc');
  assert.equal(existsSync(join(dir, 'tmp', 'abc.m4a')), false);
  assert.equal(existsSync(join(dir, 'tmp', 'abc-000.mp3')), false);
});

test('a piece that fails to upload is tried again, twice; the error says why', async () => {
  const { hostedWhisper } = await import('../src/sermons.ts');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const f = join(mkdtempSync(join(tmpdir(), 'holy-piece-')), 'p.mp3');
  writeFileSync(f, 'x');
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls < 3) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    return new Response(JSON.stringify({ segments: [{ start: 0, text: 'Amen.' }] }));
  }) as typeof fetch;
  try {
    const t = hostedWhisper({ url: 'http://x', key: 'k', retryMs: 0 });
    assert.deepEqual(await t(f), [{ start: 0, text: 'Amen.' }]);
    assert.equal(calls, 3);
    calls = -10;
    await assert.rejects(t(f), /ECONNRESET/);
  } finally {
    globalThis.fetch = real;
  }
});

test('songs, worship sets and short clips are not sermons', () => {
  const rows = parseListing([
    'a\t9\t3600\tHow To Wait On God',
    'b\t9\t3360\tJoshua Heward-Mills Worship Collection Vol. 3',
    'c\t9\t2400\tPraise and Worship | First Love Church',
    'd\t9\t120\tExperience SWOLLEN SUNDAY',
    'e\t9\t300\tStaying Faithful When Marriage Is Tested',
    'f\t9\t1800\tInstrumental Music for Prayer',
    'g\t9\t1800\tChoir Ministration',
  ].join('\n'), { name: 'Dag Heward-Mills', id: 'UC1' });
  assert.deepEqual(rows.map((r) => r.id), ['a', 'e']);
});

test('an upload that hangs is cut off and tried again', async () => {
  const { hostedWhisper } = await import('../src/sermons.ts');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const f = join(mkdtempSync(join(tmpdir(), 'holy-piece-')), 'p.mp3');
  writeFileSync(f, 'x');
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = ((_url: unknown, init: { signal: AbortSignal }) => {
    calls++;
    if (calls === 1) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    return Promise.resolve(new Response(JSON.stringify({ segments: [{ start: 0, text: 'Amen.' }] })));
  }) as unknown as typeof fetch;
  try {
    const t = hostedWhisper({ url: 'http://x', key: 'k', retryMs: 0, timeoutMs: 20 });
    assert.deepEqual(await t(f), [{ start: 0, text: 'Amen.' }]);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = real;
  }
});

test('local Whisper on this Mac: the piece is made 16 kHz, written down, and its times read back', async () => {
  const { localWhisper } = await import('../src/sermons.ts');
  const { mkdtempSync, writeFileSync, existsSync: exists } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'holy-local-'));
  const piece = join(dir, 'abc-000.mp3');
  writeFileSync(piece, 'mp3');
  const calls: string[] = [];
  const run = async (cmd: string, args: string[]) => {
    calls.push(cmd);
    if (cmd === 'ffmpeg') writeFileSync(args.at(-1)!, 'wav');
    if (cmd === 'whisper-cli') writeFileSync(`${args[args.indexOf('-of') + 1]}.json`, JSON.stringify({ transcription: [{ offsets: { from: 2500 }, text: ' Amen.' }] }));
    return '';
  };
  const t = localWhisper({ model: 'm.bin', run });
  assert.deepEqual(await t(piece), [{ start: 3, text: 'Amen.' }]);
  assert.deepEqual(calls, ['ffmpeg', 'whisper-cli']);
  assert.equal(exists(join(dir, 'abc-000.wav')), false);
  assert.equal(exists(join(dir, 'abc-000.json')), false);
});
