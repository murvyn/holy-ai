import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Books, Excerpt } from './books.ts';
import type { Embed } from './vectors.ts';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { clock, parseWhisper, type Segment, type Video } from './videos.ts';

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
/**
 * 10-minute pieces: DeepInfra's Whisper slowed to a crawl on 30-minute ones of repetitive prayer
 * (one took 2.5 minutes, then stalled three times); the same audio in 10-minute pieces took 8–65 s.
 */
const PIECE_SECONDS = 600;
/** DeepInfra's openai/whisper-large-v3-turbo, per second of audio. */
const PRICE_PER_SECOND = 3.33e-6;

export const costOf = (seconds: number) => seconds * PRICE_PER_SECOND;

export const isSermon = (title: string, seconds: number) =>
  Number.isFinite(seconds) && seconds >= MIN_SECONDS && seconds <= MAX_SECONDS && !NOT_A_SERMON.test(title);

/** One channel's `yt-dlp --flat-playlist --print "%(id)s\t%(view_count)s\t%(duration)s\t%(title)s"`, as queue rows. */
export function parseListing(raw: string, channel: { name: string; id: string }): Queued[] {
  return raw.split('\n').flatMap((line) => {
    const [id, views, duration, ...title] = line.split('\t');
    const seconds = Number(duration);
    const name = title.join('\t');
    if (!id || !isSermon(name, seconds)) return [];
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
export async function collectOne(v: Queued, deps: { dataDir: string; run?: Run; transcribe: (file: string) => Promise<Segment[]>; atOnce?: number }): Promise<Video> {
  const { dataDir, run = runCommand, transcribe, atOnce = 4 } = deps;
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
    const parts = await inBatches(mine(), atOnce, async (file, i) => ({ offset: i * PIECE_SECONDS, segments: await transcribe(join(tmp, file)) }));
    const video: Video = { id: v.id, title: v.title, channel: v.channel, channelId: v.channelId, duration: v.duration, segments: stitch(parts) };
    mkdirSync(join(dataDir, 'videos'), { recursive: true });
    writeFileSync(join(dataDir, 'videos', `${v.id}.json`), JSON.stringify(video));
    return video;
  } finally {
    rmSync(audio, { force: true });
    if (existsSync(tmp)) for (const f of mine()) rmSync(join(tmp, f), { force: true });
  }
}

/** Whisper on this Mac (whisper-cli, free): one piece at a time, about 35× faster than the sermon with large-v3-turbo. */
export function localWhisper(cfg: { model: string; run?: Run; whisper?: string }) {
  const run = cfg.run ?? runCommand;
  return async (file: string): Promise<Segment[]> => {
    const base = file.replace(/\.mp3$/, '');
    try {
      await run('ffmpeg', ['-loglevel', 'error', '-y', '-i', file, '-ar', '16000', '-ac', '1', `${base}.wav`]);
      await run(cfg.whisper ?? 'whisper-cli', ['-m', cfg.model, '-f', `${base}.wav`, '-oj', '-of', base, '-np']);
      return parseWhisper(readFileSync(`${base}.json`, 'utf8'));
    } finally {
      rmSync(`${base}.wav`, { force: true });
      rmSync(`${base}.json`, { force: true });
    }
  };
}

/**
 * DeepInfra's Whisper (OpenAI-style audio endpoint), timed segments. A piece is tried three times:
 * one dropped upload shouldn't cost a four-hour sermon. The error names the network's own reason.
 */
export function hostedWhisper(cfg: { url: string; key: string; model?: string; retryMs?: number; timeoutMs?: number }) {
  const once = async (file: string): Promise<Segment[]> => {
    // A timer that keeps the program alive: AbortSignal.timeout's doesn't, so a stalled upload used
    // to leave Node nothing to wait on, and it quit mid-sermon instead of trying again.
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(new Error('the upload stalled')), cfg.timeoutMs ?? 5 * 60_000);
    try {
    const form = new FormData();
    form.set('model', cfg.model ?? 'openai/whisper-large-v3-turbo');
    form.set('response_format', 'verbose_json');
    form.set('file', new Blob([readFileSync(file)], { type: 'audio/mpeg' }), 'audio.mp3');
    const res = await fetch(`${cfg.url}/audio/transcriptions`, {
      method: 'POST', headers: { authorization: `Bearer ${cfg.key}` }, body: form, signal: stop.signal,
    });
    if (!res.ok) throw new Error(`Whisper host ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const { segments } = (await res.json()) as { segments: { start: number; text: string }[] };
    return segments.map((s) => ({ start: s.start, text: s.text }));
    } finally {
      clearTimeout(timer);
    }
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

/** A sermon in pieces of about two and a half minutes, each starting where it is said. */
export function chunkSermon(v: Video, seconds = 150): { start: number; text: string }[] {
  const out: { start: number; text: string }[] = [];
  for (const s of v.segments) {
    const last = out.at(-1);
    if (last && s.start - last.start < seconds) last.text += ` ${s.text}`;
    else out.push({ start: s.start, text: s.text });
  }
  return out;
}

/** Search vectors cut to their first 256 numbers (nomic-embed-text keeps most of its meaning there): a third of the memory. */
const DIMS = 256;
const shrink = (v: Float32Array) => {
  const out = v.slice(0, DIMS);
  const len = Math.hypot(...out) || 1;
  return out.map((x) => x / len);
};

/**
 * The sermon library as a search, like the books: the moments that speak to a question, each linking
 * to YouTube at that minute. Each sermon's vectors are kept beside it (<id>.v256), so only new
 * sermons are embedded; `refresh` takes in what the collector has added since.
 */
export async function loadSermonLibrary(opts: { dir: string; embed: Embed; minScore?: number; minWords?: number; wait?: boolean }): Promise<Books & { refresh(): Promise<void> }> {
  // minWords: a piece with less is applause, greetings or a music break, and would match anything churchy.
  const { dir, embed, minScore = 0, minWords = 60 } = opts;
  const pieces: (Excerpt & { vector: Float32Array })[] = [];
  const seen = new Set<string>();
  let running: Promise<void> | null = null;

  const add = async (id: string) => {
    const v = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')) as Video;
    seen.add(id);
    if (!isSermon(v.title, v.duration)) return;
    const chunks = chunkSermon(v).filter((c) => c.text.split(/\s+/).length >= minWords);
    const kept = join(dir, `${id}.v256`);
    let flat: Float32Array | null = null;
    if (existsSync(kept)) {
      const buf = readFileSync(kept);
      flat = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      if (flat.length !== chunks.length * DIMS) flat = null; // written down again since: embed afresh
    }
    if (!flat) {
      const vectors: Float32Array[] = [];
      // One piece a request: the embedding server has one processor, and a batch of 64 outlasted the
      // request, was thrown away and tried again for ever, with every search waiting behind it.
      for (const c of chunks) vectors.push(shrink((await embed([`search_document: ${c.text}`]))[0]));
      flat = new Float32Array(chunks.length * DIMS);
      vectors.forEach((x, i) => flat!.set(x, i * DIMS));
      writeFileSync(kept, flat);
    }
    chunks.forEach((c, i) => pieces.push({
      book: v.title, chapter: `${v.channel}, ${clock(c.start)}`, text: c.text,
      url: `https://www.youtube.com/watch?v=${v.id}&t=${Math.floor(c.start)}s`, kind: 'sermon',
      vector: flat!.subarray(i * DIMS, (i + 1) * DIMS),
    }));
  };

  const refresh = () => (running ??= (async () => {
    const ids = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : [];
    for (const id of ids.filter((id) => !seen.has(id))) {
      try { await add(id); } catch (e) { seen.delete(id); console.warn(`Sermon ${id} not indexed yet: ${String(e).slice(0, 160)}`); }
    }
  })().finally(() => { running = null; }));

  if (opts.wait ?? true) await refresh();
  else void refresh();

  return {
    refresh,
    search: async (query, k = 2) => {
      if (!pieces.length) return [];
      const q = shrink((await embed([`search_query: ${query}`]))[0]);
      // ponytail: brute-force scan, ~170k pieces when the whole library is in; an ANN index past that
      return pieces
        .map((p) => { let s = 0; for (let d = 0; d < DIMS; d++) s += q[d] * p.vector[d]; return [s, p] as const; })
        .filter(([s]) => s >= minScore)
        .sort((a, b) => b[0] - a[0])
        .slice(0, k)
        .map(([, { vector: _, ...e }]) => e);
    },
  };
}
