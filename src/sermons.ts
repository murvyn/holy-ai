import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Segment, Video } from './videos.ts';

/**
 * The sermon library: every video on the approved channels, written down once with times.
 * Run by scripts/collect-sermons.ts on a home machine (YouTube refuses servers), most watched
 * first. Each finished sermon is a file in DATA_DIR/videos, the same as a pasted link's, so the
 * job can stop at any moment and carry on where it was.
 */
export type Queued = { id: string; title: string; channel: string; channelId: string; views: number; duration: number };

/** Longer is an all-night stream or a compilation, not a sermon. */
const MAX_SECONDS = 4 * 3600;
/** Shorter is a promo or a trailer. */
const MIN_SECONDS = 180;
/** Songs and worship sets: nothing to search for an answer in. */
const NOT_A_SERMON = /\b(worship|praise|music|choir|instrumental|songs?|hymns?|ministration)\b/i;
/** Uploads stay small: 30-minute pieces. */
const PIECE_SECONDS = 1800;
/** DeepInfra's openai/whisper-large-v3-turbo, per second of audio. */
const PRICE_PER_SECOND = 3.33e-6;

export const costOf = (seconds: number) => seconds * PRICE_PER_SECOND;

/** One channel's `yt-dlp --flat-playlist --print "%(id)s\t%(view_count)s\t%(duration)s\t%(title)s"`, as queue rows. */
export function parseListing(raw: string, channel: { name: string; id: string }): Queued[] {
  return raw.split('\n').flatMap((line) => {
    const [id, views, duration, ...title] = line.split('\t');
    const seconds = Number(duration);
    const name = title.join('\t');
    if (!id || !Number.isFinite(seconds) || seconds < MIN_SECONDS || seconds > MAX_SECONDS || NOT_A_SERMON.test(name)) return [];
    return [{ id, title: name, channel: channel.name, channelId: channel.id, views: Number(views) || 0, duration: seconds }];
  });
}

/** The most watched sermon not yet done, and not given up on (three failures). */
export function nextUp(queue: Queued[], done: Set<string>, failed: Record<string, number>): Queued | undefined {
  return queue.filter((v) => !done.has(v.id) && (failed[v.id] ?? 0) < 3).sort((a, b) => b.views - a.views)[0];
}

/** Pieces back into one transcript: each piece's times moved by where it starts, "[Music]"-style notes dropped. */
export function stitch(pieces: { offset: number; segments: Segment[] }[]): Segment[] {
  return pieces.flatMap(({ offset, segments }) => segments
    .map((s) => ({ start: Math.round(offset + s.start), text: s.text.trim() }))
    .filter((s) => s.text && !/^[[(][^\])]*[\])]$/.test(s.text)));
}

/** `work` on every item, at most `size` at once; results in the items' order. */
export async function inBatches<T, R>(items: T[], size: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

type Run = (cmd: string, args: string[]) => Promise<string>;
const execFileAsync = promisify(execFile); // no shell: arguments go straight to the program
export const runCommand: Run = async (cmd, args) => (await execFileAsync(cmd, args, { maxBuffer: 256 << 20, timeout: 60 * 60_000 })).stdout;

/** Downloads, cuts, transcribes and saves one sermon; the audio never outlives the call. */
export async function collectOne(v: Queued, deps: { dataDir: string; run?: Run; transcribe: (file: string) => Promise<Segment[]> }): Promise<Video> {
  const { dataDir, run = runCommand, transcribe } = deps;
  const tmp = join(dataDir, 'tmp');
  mkdirSync(tmp, { recursive: true });
  const audio = join(tmp, `${v.id}.m4a`);
  const pieces = join(tmp, `${v.id}-%03d.mp3`);
  const mine = () => readdirSync(tmp).filter((f) => f.startsWith(`${v.id}-`) && f.endsWith('.mp3')).sort();
  try {
    await run('yt-dlp', ['--no-warnings', '-q', '-f', 'bestaudio[ext=m4a]/bestaudio', '-o', audio, `https://www.youtube.com/watch?v=${v.id}`]);
    // 16 kHz mono at 32 kbps: all Whisper hears anyway, and a seventh of the upload.
    await run('ffmpeg', ['-loglevel', 'error', '-y', '-i', audio, '-ac', '1', '-ar', '16000', '-b:a', '32k',
      '-f', 'segment', '-segment_time', String(PIECE_SECONDS), pieces]);
    const parts = await inBatches(mine(), 4, async (file, i) => ({ offset: i * PIECE_SECONDS, segments: await transcribe(join(tmp, file)) }));
    const video: Video = { id: v.id, title: v.title, channel: v.channel, channelId: v.channelId, duration: v.duration, segments: stitch(parts) };
    mkdirSync(join(dataDir, 'videos'), { recursive: true });
    writeFileSync(join(dataDir, 'videos', `${v.id}.json`), JSON.stringify(video));
    return video;
  } finally {
    rmSync(audio, { force: true });
    if (existsSync(tmp)) for (const f of mine()) rmSync(join(tmp, f), { force: true });
  }
}

/**
 * DeepInfra's Whisper (OpenAI-style audio endpoint), timed segments. A piece is tried three times:
 * one dropped upload shouldn't cost a four-hour sermon. The error names the network's own reason.
 */
export function hostedWhisper(cfg: { url: string; key: string; model?: string; retryMs?: number }) {
  const once = async (file: string): Promise<Segment[]> => {
    const form = new FormData();
    form.set('model', cfg.model ?? 'openai/whisper-large-v3-turbo');
    form.set('response_format', 'verbose_json');
    form.set('file', new Blob([readFileSync(file)], { type: 'audio/mpeg' }), 'audio.mp3');
    const res = await fetch(`${cfg.url}/audio/transcriptions`, {
      method: 'POST', headers: { authorization: `Bearer ${cfg.key}` }, body: form, signal: AbortSignal.timeout(10 * 60_000),
    });
    if (!res.ok) throw new Error(`Whisper host ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const { segments } = (await res.json()) as { segments: { start: number; text: string }[] };
    return segments.map((s) => ({ start: s.start, text: s.text }));
  };
  return async (file: string): Promise<Segment[]> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await once(file);
      } catch (e) {
        const cause = (e as { cause?: { code?: string; message?: string } }).cause;
        if (attempt >= 3) throw new Error(`${(e as Error).message}${cause ? ` (${cause.code ?? cause.message})` : ''}`);
        await new Promise((r) => setTimeout(r, (cfg.retryMs ?? 10_000) * attempt));
      }
    }
  };
}
