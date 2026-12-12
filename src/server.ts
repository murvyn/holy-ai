import http from 'node:http';
import { Readable } from 'node:stream';
import { timingSafeEqual, createHash } from 'node:crypto';
import type { BookShelf } from './bookplans.ts';
import { isCrisis, LANGUAGES, type ChatEvent, type ChatReply, type Msg, type Options } from './chat.ts';
import type { Excerpt } from './books.ts';

export type Config = {
  apiKey: string;
  /** OpenAI-style base URL of the model host, e.g. Ollama's http://127.0.0.1:11434/v1 */
  modelUrl: string;
  modelKey?: string;
  /** The model every request runs on, unless the caller names one of `otherModels`. */
  model: string;
  /** Other models a caller may pick on the same host (HOLY_OTHER_MODELS), e.g. a stronger one for heavy jobs. */
  otherModels?: string[];
  /** Default reasoning effort; low keeps thinking from eating the reply budget. */
  reasoning: string;
  /** First wait before retrying a busy or failing model host, doubled each time (tests set 0). */
  retryMs?: number;
  /** Told each wait, in ms, before it happens (for logs and tests). */
  onWait?: (ms: number) => void;
};

const MAX_BODY = 5 * 1024 * 1024;

const validMessages = (m: unknown): m is Msg[] =>
  Array.isArray(m) && m.length > 0 && m.at(-1)?.role === 'user' &&
  m.every((x) => (x?.role === 'user' || x?.role === 'assistant') &&
    typeof x.content === 'string' && x.content.trim() !== '' && x.content.length <= 4000);

const short = (x: unknown, max: number) => typeof x === 'string' && x.length <= max;
const many = (x: unknown, max: number, each: (y: unknown) => boolean) => x === undefined || (Array.isArray(x) && x.length <= max && x.every(each));

/** What the Quiet Time app is reading: its reference, each verse's original words, a few cross-references. */
const validPassage = (p: unknown) => {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
  const { ref, words, crossRefs } = p as Record<string, unknown>;
  const word = (w: unknown) => !!w && typeof w === 'object' &&
    ['strongs', 'surface', 'translit', 'gloss'].every((k) => short((w as Record<string, unknown>)[k], 200));
  return short(ref, 60) &&
    many(words, 200, (v) => !!v && typeof v === 'object' && Number.isInteger((v as { verse: unknown }).verse) &&
      many((v as { words: unknown }).words, 100, word)) &&
    many(crossRefs, 20, (r) => short(r, 60));
};

/** Lamp's settings: each optional, each checked. An unknown version is fine; the main one answers instead. */
const validOptions = (o: unknown): o is Options => {
  if (o === undefined) return true;
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  const { version, books, about, length, language, passage, history, card, questions } = o as Record<string, unknown>;
  return (version === undefined || (typeof version === 'string' && /^[A-Z]{2,6}$/.test(version))) &&
    (passage === undefined || validPassage(passage)) &&
    (history === undefined || (Array.isArray(history) && history.length <= 30 && history.every((h) => short(h, 60)))) &&
    (books === undefined || typeof books === 'boolean') &&
    (about === undefined || (typeof about === 'string' && about.length <= 500)) &&
    (card === undefined || (typeof card === 'string' && card.length <= 400)) &&
    (questions === undefined || (Array.isArray(questions) && questions.length <= 3 && questions.every((q) => short(q, 120)))) &&
    (length === undefined || length === 'short' || length === 'detailed') &&
    (language === undefined || LANGUAGES.includes(language as string));
};

const digest = (s: string) => createHash('sha256').update(s).digest();
const sameKey = (given: string, key: string) => timingSafeEqual(digest(given), digest(key));

function send(res: http.ServerResponse, status: number, message?: string) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(message ? { error: { message } } : { ok: true }));
}

/** Reads the body, draining past the limit so the caller still gets a clean 413. */
function readBody(req: http.IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= MAX_BODY) parts.push(c);
    });
    req.on('end', () => resolve(size > MAX_BODY ? null : Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

/** `search`: book excerpts for a question, for Quiet Time's own AI jobs to cite as Lamp does. */
export function createServer(
  cfg: Config,
  chat?: (messages: Msg[], options: Options, onEvent?: (e: ChatEvent) => void) => Promise<ChatReply>,
  search?: (query: string) => Promise<Excerpt[]>,
  books?: BookShelf,
): http.Server {
  return http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') return send(res, 200);
    // The Quiet Time app's book plans: GET /v1/books/<slug>/chapters/<n> and /v1/books/<slug>/cover.
    const book = req.method === 'GET' && books ? req.url?.match(/^\/v1\/books\/([a-z0-9-]+)\/(?:chapters\/(\d+)|(cover))$/) : null;
    if (book) {
      const auth = req.headers.authorization ?? '';
      if (!auth.startsWith('Bearer ') || !sameKey(auth.slice(7), cfg.apiKey)) return send(res, 401, 'Wrong or missing key');
      if (book[3]) {
        const jpeg = books!.cover(book[1]);
        if (!jpeg) return send(res, 404, 'No such cover');
        res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=604800' });
        return res.end(jpeg);
      }
      const chapter = books!.chapter(book[1], Number(book[2]));
      if (!chapter) return send(res, 404, 'No such chapter');
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(chapter));
    }
    const isChat = req.url === '/v1/chat' && chat !== undefined;
    const isSearch = req.url === '/v1/search' && search !== undefined;
    if (req.method !== 'POST' || (!isChat && !isSearch && req.url !== '/v1/chat/completions')) return send(res, 404, 'Not found');

    const auth = req.headers.authorization ?? '';
    const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!given || !sameKey(given, cfg.apiKey)) {
      req.resume();
      return send(res, 401, 'Wrong or missing key');
    }

    const raw = await readBody(req);
    if (raw === null) return send(res, 413, 'Request too large');
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    } catch {
      return send(res, 400, 'Body must be a JSON object');
    }

    if (isSearch) {
      if (!short(body.query, 2000) || !(body.query as string).trim()) return send(res, 400, 'query must be text under 2000 characters');
      try {
        const excerpts = await search(body.query as string);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ excerpts }));
      } catch (e) {
        console.error('Search failed:', e);
        return send(res, 503, 'Holy AI could not search just now');
      }
    }

    if (isChat) {
      if (!validMessages(body.messages)) return send(res, 400, 'messages must end with a user message, each under 4000 characters');
      if (!validOptions(body.options)) return send(res, 400, 'options has a value that is not allowed');
      // Lamp asks this at its daily limit: help for someone in crisis is never refused, and costs no model call.
      if (body.crisisOnly === true && !isCrisis(body.messages)) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ crisis: false }));
      }
      // stream: one JSON object per line: what it is doing, the answer's words, then { reply } or { error }.
      if (body.stream === true) {
        res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache, no-transform' });
        const line = (o: object) => res.write(JSON.stringify(o) + '\n');
        try {
          line({ reply: await chat(body.messages, body.options ?? {}, line) });
        } catch (e) {
          console.error('Chat failed:', e);
          line({ error: { message: 'Holy AI could not answer just now' } });
        }
        return res.end();
      }
      try {
        const reply = await chat(body.messages, body.options ?? {});
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(reply));
      } catch (e) {
        console.error('Chat failed:', e);
        return send(res, 503, 'Holy AI could not answer just now');
      }
    }

    if (!cfg.otherModels?.includes(body.model)) body.model = cfg.model;
    body.reasoning_effort ??= cfg.reasoning;

    // A caller that hangs up stops the model too, so nothing runs for nobody.
    const stop = new AbortController();
    res.on('close', () => { if (!res.writableFinished) stop.abort(); });

    let up: Response;
    try {
      up = await fetch(`${cfg.modelUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.modelKey ? { authorization: `Bearer ${cfg.modelKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: stop.signal,
      });
    } catch {
      if (!stop.signal.aborted) send(res, 503, 'The model is not reachable');
      return;
    }

    res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/json' });
    if (!up.body) return res.end();
    Readable.fromWeb(up.body as any).on('error', () => res.destroy()).pipe(res);
  });
}
