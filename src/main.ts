import { join } from 'node:path';
import { createServer } from './server.ts';
import { chat, modelComplete } from './chat.ts';
import { loadLibrary, ollamaEmbed } from './library.ts';
import { loadBooks } from './books.ts';
import { lampRoutes, qtIdentify } from './lamp.ts';
import { openStore } from './store.ts';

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
const port = Number(env.PORT ?? 8787);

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
// Christian books: every .epub in this folder. Adding or removing one rebuilds the book index.
const books = await loadBooks({ dir: env.BOOKS_DIR ?? join(data, 'books'), embed, cacheDir: data });
const complete = modelComplete(cfg);
const answer = (messages: Parameters<typeof chat>[0]) => chat(messages, { library, books, complete });

// Lamp, the chat page: sessions, history and limits. Sign-in needs Quiet Time; without it Lamp is guest-only.
const store = openStore(join(data, 'lamp.db'));
const tidy = () => store.deleteIdle(Date.now());
tidy();
setInterval(tidy, 86_400_000).unref();
const count = (v: string | undefined, fallback: number) => (v && Number(v) > 0 ? Number(v) : fallback);
const lamp = lampRoutes({
  store,
  chat: answer,
  identify: env.QT_URL && env.QT_INTERNAL_KEY ? qtIdentify(env.QT_URL, env.QT_INTERNAL_KEY) : undefined,
  googleClientId: env.GOOGLE_WEB_CLIENT_ID,
  limits: {
    guest: count(env.LAMP_GUEST_DAILY, 5),
    guestIp: count(env.LAMP_GUEST_IP_DAILY, 20),
    member: count(env.LAMP_MEMBER_DAILY, 30),
  },
  internalKey: cfg.apiKey,
  trustProxy: env.TRUST_PROXY === '1',
});

createServer(cfg, answer, lamp).listen(port, '127.0.0.1', () =>
  console.log(`Holy AI on http://127.0.0.1:${port}, model ${cfg.model} at ${cfg.modelUrl}`),
);
