/**
 * Builds the sermon library on this Mac, most watched first, until the budget is spent.
 *   npm run sermons            run (the background agent runs this; see scripts/sermons-agent.sh)
 *   npm run sermons -- status  how far it is
 * Stops and starts freely: each finished sermon is saved, the next run carries on. While offline it
 * waits; when the Mac sleeps it simply pauses. On battery it freezes, mid-sermon too, until plugged in.
 * Free by default: Whisper runs on this Mac (data/models/ggml-large-v3-turbo-q5_0.bin, or SERMON_WHISPER_MODEL).
 * SERMON_WHISPER=deepinfra pays DeepInfra instead (DEEPINFRA_KEY), stopping at SERMON_BUDGET dollars (default 12).
 * DATA_DIR defaults to ./data.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectOne, costOf, hostedWhisper, localWhisper, nextUp, parseListing, runCommand, type Queued } from '../src/sermons.ts';

const data = process.env.DATA_DIR ?? join(import.meta.dirname, '..', 'data');
const dir = join(data, 'sermons');
mkdirSync(dir, { recursive: true });
const file = (name: string) => join(dir, name);
const read = <T>(name: string, fallback: T): T => (existsSync(file(name)) ? JSON.parse(readFileSync(file(name), 'utf8')) : fallback);
const write = (name: string, value: unknown) => writeFileSync(file(name), JSON.stringify(value));
const budget = Number(process.env.SERMON_BUDGET ?? 12);
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), ...a);
const done = () => new Set(existsSync(join(data, 'videos')) ? readdirSync(join(data, 'videos')).map((f) => f.replace(/\.json$/, '')) : []);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The queue, listed again once a week so new sermons join it. */
async function queue(): Promise<Queued[]> {
  if (existsSync(file('queue.json')) && Date.now() - statSync(file('queue.json')).mtimeMs < 7 * 86_400_000) return read('queue.json', []);
  const channels = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'src', 'channels.json'), 'utf8')) as { name: string; handle: string; id: string }[];
  const rows: Queued[] = [];
  for (const c of channels) {
    log(`listing ${c.handle}`);
    const raw = await runCommand('yt-dlp', ['--flat-playlist', '--no-warnings', '--print', '%(id)s\t%(view_count)s\t%(duration)s\t%(title)s', `https://www.youtube.com/${c.handle}/videos`]);
    rows.push(...parseListing(raw, c));
  }
  write('queue.json', rows);
  return rows;
}

const online = () => fetch('https://www.youtube.com/generate_204', { signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false);

if (process.argv[2] === 'status') {
  const q = read<Queued[]>('queue.json', []);
  const have = done();
  const finished = q.filter((v) => have.has(v.id));
  const spent = read('spent.json', { seconds: 0 }).seconds;
  console.log(`${finished.length} of ${q.length} sermons (${Math.round(finished.reduce((s, v) => s + v.duration, 0) / 3600)} of ${Math.round(q.reduce((s, v) => s + v.duration, 0) / 3600)} hours)`);
  if (process.env.SERMON_WHISPER === 'deepinfra') console.log(`spent $${costOf(spent).toFixed(2)} of $${budget}`);
  else console.log('free: written down on this Mac');
  const failed = Object.entries(read<Record<string, number>>('failed.json', {})).filter(([, n]) => n >= 3).length;
  if (failed) console.log(`${failed} skipped after three failures`);
  process.exit(0);
}

// One at a time: a second copy (a double start) leaves quietly.
const pidFile = file('running.pid');
if (existsSync(pidFile)) {
  try { process.kill(Number(readFileSync(pidFile, 'utf8')), 0); log('already running'); process.exit(0); } catch { /* stale */ }
}
writeFileSync(pidFile, String(process.pid));

// Paid only when asked for by name; otherwise nothing here costs money.
const paid = process.env.SERMON_WHISPER === 'deepinfra';
const model = process.env.SERMON_WHISPER_MODEL ?? join(data, 'models', 'ggml-large-v3-turbo-q5_0.bin');
if (paid && !process.env.DEEPINFRA_KEY) { log('DEEPINFRA_KEY is not set'); process.exit(1); }
if (!paid && !existsSync(model)) { log(`no Whisper model at ${model}`); process.exit(1); }
const transcribe = paid
  ? hostedWhisper({ url: 'https://api.deepinfra.com/v1/openai', key: process.env.DEEPINFRA_KEY! })
  : localWhisper({ model });
log(paid ? `writing down on DeepInfra (paid, up to $${budget})` : 'writing down on this Mac (free)');

// On battery, freeze whatever this job started (yt-dlp, ffmpeg, whisper-cli); plugged in, let it carry on.
const onBattery = () => { try { return execFileSync('pmset', ['-g', 'ps'], { encoding: 'utf8' }).includes("'Battery Power'"); } catch { return false; } };
let paused = onBattery();
let interrupted = false;
if (paused) log('on battery, waiting to be plugged in');
setInterval(() => {
  const battery = onBattery();
  if (battery !== paused) log(battery ? 'on battery, paused' : 'plugged in, carrying on');
  // Every tick while on battery: a new step may have started since the last one.
  if (battery || paused) spawnSync('pkill', [battery ? '-STOP' : '-CONT', '-P', String(process.pid)]);
  paused = battery;
  if (battery) interrupted = true;
}, 10_000);

for (;;) {
  while (paused) await sleep(5_000);
  while (!(await online())) { log('offline, waiting'); await sleep(60_000); }
  let q: Queued[];
  try { q = await queue(); } catch (e) { log(`could not list the channels: ${String(e).slice(0, 200)}`); await sleep(300_000); continue; }
  const failed = read<Record<string, number>>('failed.json', {});
  const v = nextUp(q, done(), failed);
  if (!v) { log('every sermon is done'); process.exit(0); }
  const spent = read('spent.json', { seconds: 0 });
  if (paid && costOf(spent.seconds + v.duration) > budget) { log(`budget reached: $${costOf(spent.seconds).toFixed(2)} of $${budget}`); process.exit(0); }
  const t = Date.now();
  interrupted = false;
  log(`starting ${v.id} "${v.title}" (${Math.round(v.duration / 60)} min, ${v.views} views)`);
  try {
    await collectOne(v, { dataDir: data, transcribe, atOnce: paid ? 4 : 1 });
    if (paid) write('spent.json', { seconds: spent.seconds + v.duration });
    log(`done ${v.id} "${v.title}" (${Math.round(v.duration / 60)} min, ${v.views} views) in ${Math.round((Date.now() - t) / 1000)}s` +
      (paid ? `; $${costOf(spent.seconds + v.duration).toFixed(2)} spent` : ''));
  } catch (e) {
    // Lost the connection mid-sermon: not the sermon's fault, so it isn't counted.
    if (!(await online())) { log(`connection lost during ${v.id}, will retry`); continue; }
    // Same for a long freeze: the download or the one-hour limit may have run out meanwhile.
    if (interrupted) { log(`${v.id} did not survive the pause, will retry`); continue; }
    failed[v.id] = (failed[v.id] ?? 0) + 1;
    write('failed.json', failed);
    log(`failed ${v.id} (${failed[v.id]}/3): ${String(e).slice(0, 300)}`);
    await sleep(30_000);
  }
}
