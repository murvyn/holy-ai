import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

/**
 * Sermons from YouTube, as timed text. YouTube refuses automated caption downloads, so Holy AI
 * makes its own: yt-dlp fetches the audio, Whisper (whisper-cli) writes it down with times.
 * Each video is done once and kept in DATA_DIR/videos.
 */
export type Segment = { start: number; text: string };
export type Video = { id: string; title: string; channel: string; channelId: string; duration: number; segments: Segment[] };
export type VideoStatus =
  | { status: 'video'; id: string; title: string; channel: string; duration: number }
  | { status: 'listening'; title: string };
export type Videos = (id: string, onStatus?: (s: VideoStatus) => void) => Promise<Video>;

/** The channels Holy AI takes notes from, chosen by the owner (src/channels.json). By channel id: names can be copied. */
const CHANNELS = JSON.parse(readFileSync(join(import.meta.dirname, 'channels.json'), 'utf8')) as { name: string; id: string }[];
export const approved = (channelId: string) => CHANNELS.some((c) => c.id === channelId);
export const channelNames = () => [...new Set(CHANNELS.map((c) => c.name.replace(/ (Loyalty|Camps|Conference|Nations|Crusades).*$/, '')))];

export class NotApproved extends Error {
  title: string;
  channel: string;
  constructor(title: string, channel: string) {
    super(`${channel} is not one of the approved channels`);
    this.title = title;
    this.channel = channel;
  }
}

/** The video id in a YouTube link anywhere in the text, or null. */
export function youtubeId(text: string): string | null {
  const m = text.match(/(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^\s#]*&)?v=|live\/|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : null;
}

/** 750 -> "12:30", 3694 -> "1:01:34", as YouTube shows times. */
export function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const two = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** whisper-cli's JSON (-oj) as timed lines, without the "[MUSIC]"-style notes it adds. */
export function parseWhisper(raw: string): Segment[] {
  const { transcription } = JSON.parse(raw) as { transcription: { offsets: { from: number }; text: string }[] };
  return transcription
    .map((t) => ({ start: Math.round(t.offsets.from / 1000), text: t.text.trim() }))
    .filter((t) => t.text && !/^[[(][^\])]*[\])]$/.test(t.text));
}

/** The transcript as the model reads it: a "[12:30]" line about every 30 seconds. */
export function transcriptText(video: Video): string {
  const lines: { start: number; words: string[] }[] = [];
  for (const s of video.segments) {
    const last = lines.at(-1);
    if (last && s.start - last.start < 30) last.words.push(s.text);
    else lines.push({ start: s.start, words: [s.text] });
  }
  return lines.map((l) => `[${clock(l.start)}] ${l.words.join(' ')}`).join('\n');
}

type Run = (cmd: string, args: string[]) => Promise<string>;
const execFileAsync = promisify(execFile); // no shell: arguments go straight to the program
const runCommand: Run = async (cmd, args) => (await execFileAsync(cmd, args, { maxBuffer: 64 << 20, timeout: 30 * 60_000 })).stdout;

/** Two hours is a long sermon; longer is probably a stream or a compilation. */
const MAX_SECONDS = 2 * 3600;

export function loadVideos(opts: { dataDir: string; model: string; ytdlp?: string; whisper?: string; ffmpeg?: string; run?: Run }): Videos {
  const { dataDir, model, run = runCommand } = opts;
  const ytdlp = opts.ytdlp ?? 'yt-dlp';
  const whisper = opts.whisper ?? 'whisper-cli';
  const ffmpeg = opts.ffmpeg ?? 'ffmpeg';
  const kept = join(dataDir, 'videos');
  const tmp = join(dataDir, 'tmp');
  const working = new Map<string, Promise<Video>>();

  const fetchOne = async (id: string, onStatus?: (s: VideoStatus) => void): Promise<Video> => {
    const file = join(kept, `${id}.json`);
    if (existsSync(file)) {
      const kept = JSON.parse(readFileSync(file, 'utf8')) as Video;
      onStatus?.({ status: 'video', id, title: kept.title, channel: kept.channel, duration: kept.duration });
      return kept;
    }
    const url = `https://www.youtube.com/watch?v=${id}`;
    const meta = JSON.parse(await run(ytdlp, ['--skip-download', '--no-warnings', '--print', '%(.{id,title,channel,channel_id,duration})j', url])) as
      { title: string; channel: string; channel_id: string; duration: number };
    if (!approved(meta.channel_id)) throw new NotApproved(meta.title, meta.channel);
    if (meta.duration > MAX_SECONDS) throw new Error(`${meta.title} is over two hours long`);
    onStatus?.({ status: 'video', id, title: meta.title, channel: meta.channel, duration: meta.duration });

    mkdirSync(tmp, { recursive: true });
    const audio = join(tmp, `${id}.m4a`);
    const wav = join(tmp, `${id}.wav`);
    const out = join(tmp, id);
    try {
      await run(ytdlp, ['--no-warnings', '-f', 'bestaudio[ext=m4a]/bestaudio', '-o', audio, url]);
      onStatus?.({ status: 'listening', title: meta.title });
      await run(ffmpeg, ['-loglevel', 'error', '-y', '-i', audio, '-ar', '16000', '-ac', '1', wav]);
      await run(whisper, ['-m', model, '-f', wav, '-oj', '-of', out, '-np']);
      const video: Video = {
        id, title: meta.title, channel: meta.channel, channelId: meta.channel_id, duration: meta.duration,
        segments: parseWhisper(readFileSync(`${out}.json`, 'utf8')),
      };
      mkdirSync(kept, { recursive: true });
      writeFileSync(file, JSON.stringify(video));
      return video;
    } finally {
      for (const f of [audio, wav, `${out}.json`]) rmSync(f, { force: true });
    }
  };

  // Two people asking about the same video at once share one download.
  return (id, onStatus) => {
    let pending = working.get(id);
    if (!pending) {
      pending = fetchOne(id, onStatus).finally(() => working.delete(id));
      working.set(id, pending);
    }
    return pending;
  };
}
