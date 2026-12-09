import { join } from 'node:path';
import { createServer } from './server.ts';
import { chat, modelComplete } from './chat.ts';
import { loadLibrary, ollamaEmbed } from './library.ts';
import { loadBooks } from './books.ts';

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
  reasoning: env.HOLY_REASONING ?? 'low',
};
const port = Number(env.PORT ?? 8790);

// Search runs on Ollama even when the answering model is hosted elsewhere.
const ollama = env.OLLAMA_URL ?? 'http://127.0.0.1:11434';
const embed = ollamaEmbed(ollama, env.EMBED_MODEL ?? 'nomic-embed-text');
const data = join(import.meta.dirname, '..', 'data');
const library = await loadLibrary({
  content: env.QT_CONTENT ?? '/Users/marvin/Documents/code/the-quiet-time/content',
  version: env.HOLY_VERSION ?? 'BSB',
  embed,
  cacheDir: data,
});
// Other versions only supply verse text: search runs on the main one.
const versions = Object.fromEntries(await Promise.all(
  (env.HOLY_VERSIONS ?? 'ASV,NHEB,YLT,KJV').split(',').map((v) => v.trim()).filter((v) => v && v !== library.version)
    .map(async (version) => [version, await loadLibrary({ content: env.QT_CONTENT ?? '/Users/marvin/Documents/code/the-quiet-time/content', version, cacheDir: data })]),
));
// Christian books: every .epub in this folder. Adding or removing one rebuilds the book index.
const books = await loadBooks({ dir: env.BOOKS_DIR ?? join(data, 'books'), embed, cacheDir: data });
const complete = modelComplete(cfg);

createServer(cfg, (messages, options, onEvent) => chat(messages, { library, versions: { ...versions, [library.version]: library }, books, complete }, options, onEvent)).listen(port, '127.0.0.1', () =>
  console.log(`Holy AI on http://127.0.0.1:${port}, model ${cfg.model} at ${cfg.modelUrl}`),
);
