import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approved, clock, loadVideos, NotApproved, parseWhisper, transcriptText, youtubeId, type Video } from '../src/videos.ts';

test('a YouTube link is found in any of its forms, inside a message', () => {
  for (const text of [
    'Notes please https://www.youtube.com/watch?v=eshK_LSCHQI',
    'https://youtube.com/watch?feature=share&v=eshK_LSCHQI&t=30',
    'https://youtu.be/eshK_LSCHQI?si=abc',
    'https://www.youtube.com/live/eshK_LSCHQI',
    'https://m.youtube.com/shorts/eshK_LSCHQI',
    'https://www.youtube.com/embed/eshK_LSCHQI',
  ]) assert.equal(youtubeId(text), 'eshK_LSCHQI', text);
  assert.equal(youtubeId('What does John 3:16 mean?'), null);
  assert.equal(youtubeId('https://example.com/watch?v=eshK_LSCHQI'), null);
});

test('only the approved channels, by channel id', () => {
  assert.ok(approved('UCmpJUHS40NNiHGCV_K7ya-A')); // Dag Heward-Mills
  assert.ok(approved('UC-Q62CxirbzkZi8u2U561lQ')); // Meeting God
  assert.equal(approved('UCxUczVpjGCVqWeeeFpe4lkw'), false); // a look-alike books channel
});

test('times read as YouTube shows them', () => {
  assert.equal(clock(5), '0:05');
  assert.equal(clock(750), '12:30');
  assert.equal(clock(3694), '1:01:34');
});

test("Whisper's output becomes timed lines; the transcript groups them about every 30 seconds", () => {
  const segments = parseWhisper(JSON.stringify({
    transcription: [
      { offsets: { from: 0, to: 4000 }, text: ' Praise the Lord.' },
      { offsets: { from: 4000, to: 9000 }, text: ' [MUSIC]' },
      { offsets: { from: 9000, to: 20000 }, text: ' Be faithful in marriage.' },
      { offsets: { from: 35000, to: 40000 }, text: ' Turn to Hebrews 13.' },
    ],
  }));
  assert.deepEqual(segments, [
    { start: 0, text: 'Praise the Lord.' },
    { start: 9, text: 'Be faithful in marriage.' },
    { start: 35, text: 'Turn to Hebrews 13.' },
  ]);
  const video: Video = { id: 'x', title: 't', channel: 'c', channelId: 'id', duration: 60, segments };
  assert.equal(transcriptText(video), '[0:00] Praise the Lord. Be faithful in marriage.\n[0:35] Turn to Hebrews 13.');
});

test('a video is fetched once: metadata, audio, Whisper, then kept; an unapproved channel is turned away', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'holy-videos-'));
  const calls: string[] = [];
  let channelId = 'UCmpJUHS40NNiHGCV_K7ya-A';
  const run = async (cmd: string, args: string[]) => {
    calls.push(cmd);
    if (cmd === 'yt-dlp' && args.includes('--print')) {
      return JSON.stringify({ id: 'abc', title: 'Be Faithful', channel: 'Dag Heward-Mills', channel_id: channelId, duration: 309 });
    }
    if (cmd === 'yt-dlp') writeFileSync(join(dir, 'tmp', 'abc.m4a'), 'audio');
    if (cmd === 'ffmpeg') writeFileSync(args.at(-1)!, 'wav');
    if (cmd === 'whisper-cli') {
      const out = args[args.indexOf('-of') + 1];
      writeFileSync(`${out}.json`, JSON.stringify({ transcription: [{ offsets: { from: 1000 }, text: ' Be faithful.' }] }));
    }
    return '';
  };
  const videos = loadVideos({ dataDir: dir, model: 'model.bin', run });
  const statuses: string[] = [];
  const v = await videos('abc', (s) => statuses.push(s.status));
  assert.deepEqual(v, { id: 'abc', title: 'Be Faithful', channel: 'Dag Heward-Mills', channelId, duration: 309, segments: [{ start: 1, text: 'Be faithful.' }] });
  assert.deepEqual(statuses, ['video', 'listening']);
  assert.ok(existsSync(join(dir, 'videos', 'abc.json')));
  assert.equal(existsSync(join(dir, 'tmp', 'abc.m4a')), false); // the audio isn't kept

  calls.length = 0;
  statuses.length = 0;
  assert.deepEqual(await videos('abc', (s) => statuses.push(s.status)), v);
  assert.deepEqual(statuses, ['video']); // a kept video still says which it is
  assert.deepEqual(calls, []); // kept: no download the second time

  channelId = 'UCxUczVpjGCVqWeeeFpe4lkw';
  const err = await videos('other').catch((e) => e);
  assert.ok(err instanceof NotApproved);
  assert.equal(err.channel, 'Dag Heward-Mills');
  assert.equal(JSON.parse(readFileSync(join(dir, 'videos', 'abc.json'), 'utf8')).title, 'Be Faithful');
});
