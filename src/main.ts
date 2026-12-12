import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from './server.ts';
import { chat, modelComplete } from './chat.ts';
import { loadLibrary, ollamaEmbed } from './library.ts';
import { openaiEmbed } from './vectors.ts';
import { loadBooks } from './books.ts';
import { bookShelf } from './bookplans.ts';
import { loadVideos } from './videos.ts';
import { loadSermonLibrary } from './sermons.ts';

const env = process.env;
if (!env.HOLY_API_KEY) {
  console.error('HOLY_API_KEY is not set. Refusing to start without a key.');
  process.exit(1);
}

const cfg = {
  apiKey: env.HOLY_API_KEY,
  modelUrl: env.MODEL_URL ?? 'http://127.0.0.1:11434/v1',
  modelKey: env.MODEL_KEY,
  model: env.HOLY_MODEL ?? 'gpt-oss:20b',
  otherModels: (env.HOLY_OTHER_MODELS ?? '').split(',').map((m) => m.trim()).filter(Boolean),
  reasoning: env.HOLY_REASONING ?? 'low',
};
const port = Number(env.PORT ?? 8790);
// 127.0.0.1 on a laptop; 0.0.0.0 in a container, where the proxy in front is the only way in.
const host = env.HOST ?? '127.0.0.1';
// Quiet Time's content folder: the Bible versions (grounding/versions, not in git) and the KJV (kjv/).
const content = env.QT_CONTENT ?? '/Users/marvin/Documents/code/the-quiet-time/content';
// Indexes and the books: built once, then reused, so keep this on a lasting disk.
const data = env.DATA_DIR ?? join(import.meta.dirname, '..', 'data');
const mainVersion = env.HOLY_VERSION ?? 'BSB';
if (!existsSync(join(content, 'grounding', 'versions', `${mainVersion}.json`))) {
  console.error(`No Bible at ${join(content, 'grounding', 'versions', `${mainVersion}.json`)}. Set QT_CONTENT to Quiet Time's content folder.`);
  process.exit(1);
}

// Search runs on Ollama even when the answering model is hosted elsewhere.
const ollama = env.OLLAMA_URL ?? 'http://127.0.0.1:11434';
// EMBED_URL: an OpenAI-style embeddings server (llama.cpp) instead of Ollama; same model, same vectors.
const embed = env.EMBED_URL
  ? openaiEmbed(env.EMBED_URL, env.EMBED_MODEL ?? 'nomic-embed-text')
  : ollamaEmbed(ollama, env.EMBED_MODEL ?? 'nomic-embed-text');
const library = await loadLibrary({
  content,
  version: mainVersion,
  embed,
  cacheDir: data,
});
// Other versions only supply verse text: search runs on the main one.
// A version whose file is missing is left out, with a warning, rather than stopping the start.
const versions = Object.fromEntries((await Promise.all(
  (env.HOLY_VERSIONS ?? 'ASV,NHEB,YLT,KJV').split(',').map((v) => v.trim()).filter((v) => v && v !== library.version)
    .map(async (version) => {
      try {
        return [[version, await loadLibrary({ content, version, cacheDir: data })]];
      } catch (e) {
        console.warn(`Bible version ${version} left out: ${e instanceof Error ? e.message : e}`);
        return [];
      }
    }),
)).flat());
// Christian books: every .epub in this folder. Adding or removing one rebuilds the book index.
const books = await loadBooks({ dir: env.BOOKS_DIR ?? join(data, 'books'), embed, cacheDir: data });
// The sermon library (scripts/collect-sermons.ts fills DATA_DIR/videos): indexed in the background,
// new sermons taken in every 10 minutes. SERMON_MIN_SCORE keeps loosely related moments out.
const sermons = await loadSermonLibrary({ dir: join(data, 'videos'), embed, minScore: Number(env.SERMON_MIN_SCORE ?? 0.7), wait: false });
setInterval(() => void sermons.refresh(), 10 * 60_000).unref();
const complete = modelComplete(cfg);
// Sermon notes from YouTube: on when a Whisper model is there (yt-dlp, ffmpeg and whisper-cli must be installed).
const whisperModel = env.WHISPER_MODEL ?? join(content, 'models', 'ggml-base.en-q5_1.bin');
const video = existsSync(whisperModel)
  ? loadVideos({ dataDir: data, model: whisperModel, ytdlp: env.YTDLP, whisper: env.WHISPER_CLI, ffmpeg: env.FFMPEG })
  : undefined;
if (!video) console.warn(`No Whisper model at ${whisperModel}: notes on YouTube sermons are off.`);

// Read once in the background, so the first reader of a book plan doesn't wait the ~7 s it takes.
const shelf = bookShelf({ dir: env.BOOKS_DIR ?? join(data, 'books'), coversDir: env.COVERS_DIR ?? join(data, 'covers') });
setTimeout(() => shelf.chapter('', 1), 1000).unref();

createServer(
  cfg,
  (messages, options, onEvent) => chat(messages, { library, versions: { ...versions, [library.version]: library }, books, sermons, complete, video }, options, onEvent),
  (query) => books.search(query),
  shelf,
).listen(port, host, () =>
  console.log(`Holy AI on http://${host}:${port}, model ${cfg.model} at ${cfg.modelUrl}; versions ${[library.version, ...Object.keys(versions)].join(', ')}; sermon notes ${video ? 'on' : 'off'}`),
);
