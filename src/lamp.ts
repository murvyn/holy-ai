import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';
import { isCrisis, type ChatReply, type Msg } from './chat.ts';
import { readBody, send } from './server.ts';
import type { Owner, Session, Store } from './store.ts';

/** Who Quiet Time says a sign-in belongs to. */
export type QtUser = { id: string; displayName: string | null; email: string | null };

export type LampConfig = {
  store: Store;
  chat: (messages: Msg[]) => Promise<ChatReply>;
  /** Asks Quiet Time who a Google credential belongs to. Absent: Lamp is guest-only. */
  identify?: (credential: string) => Promise<QtUser>;
  googleClientId?: string;
  limits: { guest: number; guestIp: number; member: number };
  /** Bearer key for `/internal` calls from Quiet Time. */
  internalKey: string;
  /** Behind a proxy (Traefik): believe X-Forwarded-For and X-Forwarded-Proto. */
  trustProxy: boolean;
  now?: () => number;
};

export type Usage = { used: number; limit: number; resetAt: number | null };

const DAY = 86_400_000;
const COOKIE_AGE = 90 * 24 * 60 * 60; // seconds
const MAX_QUESTION = 4000;
const CONTEXT = 6; // earlier messages the model sees
const TITLE = 80;

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

export function lampRoutes(cfg: LampConfig) {
  const now = cfg.now ?? Date.now;
  const { store } = cfg;
  const busy = new Set<string>(); // sessions with a question running

  const forwarded = (req: IncomingMessage, name: string) => {
    const v = req.headers[name];
    return cfg.trustProxy && typeof v === 'string' ? v.split(',')[0].trim() : undefined;
  };
  const ipOf = (req: IncomingMessage) => forwarded(req, 'x-forwarded-for') || req.socket.remoteAddress || '';
  const isHttps = (req: IncomingMessage) =>
    Boolean((req.socket as TLSSocket).encrypted) || forwarded(req, 'x-forwarded-proto') === 'https';

  const setCookie = (req: IncomingMessage, res: ServerResponse, token: string, maxAge = COOKIE_AGE) =>
    res.setHeader('set-cookie', `lamp=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`);

  const cookieOf = (req: IncomingMessage) =>
    (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith('lamp='))?.slice(5);

  /** This browser's session; a visitor without a valid cookie becomes a new guest. */
  function sessionOf(req: IncomingMessage, res: ServerResponse): Session {
    const token = cookieOf(req);
    const found = token ? store.findSession(token, now()) : undefined;
    if (found) return found;
    const created = store.createSession(null, null, now());
    setCookie(req, res, created.token);
    return created.session;
  }
  const ownerOf = (s: Session): Owner => (s.userId ? `user:${s.userId}` : `guest:${s.id}`);
  const limitOf = (s: Session) => (s.userId ? cfg.limits.member : cfg.limits.guest);

  function usageOf(s: Session): Usage {
    const stamps = store.usageSince(ownerOf(s), now() - DAY);
    return { used: stamps.length, limit: limitOf(s), resetAt: stamps.length ? stamps[0] + DAY : null };
  }

  /** The limit this question would break and when it frees up, or null. Guests also share a cap per IP. */
  function overLimit(s: Session, ip: string): { limit: number; resetAt: number } | null {
    const since = now() - DAY;
    const checks: [number[], number][] = [[store.usageSince(ownerOf(s), since), limitOf(s)]];
    if (!s.userId) checks.push([store.guestIpUsageSince(ip, since), cfg.limits.guestIp]);
    let worst: { limit: number; resetAt: number } | null = null;
    for (const [stamps, limit] of checks) {
      if (stamps.length < limit) continue;
      const resetAt = stamps[stamps.length - limit] + DAY; // when enough of them have aged out
      if (!worst || resetAt > worst.resetAt) worst = { limit, resetAt };
    }
    return worst;
  }

  const me = (s: Session) => ({
    kind: s.userId ? 'member' : 'guest',
    name: s.name,
    usage: usageOf(s),
    googleClientId: cfg.identify ? cfg.googleClientId ?? null : null,
  });

  async function readJson(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
    const raw = await readBody(req);
    if (raw === null) return void send(res, 413, 'Request too large');
    try {
      const body = JSON.parse(raw);
      if (body && typeof body === 'object' && !Array.isArray(body)) return body;
    } catch {}
    send(res, 400, 'Body must be a JSON object');
  }

  async function ask(req: IncomingMessage, res: ServerResponse, s: Session) {
    const body = await readJson(req, res);
    if (!body) return;
    const { question, threadId } = body;
    if (typeof question !== 'string' || !question.trim() || question.length > MAX_QUESTION) {
      return send(res, 400, `Ask a question of up to ${MAX_QUESTION} characters`);
    }
    if (threadId !== undefined && typeof threadId !== 'string') return send(res, 400, 'threadId must be a string');
    const owner = ownerOf(s);
    const earlier = threadId ? store.thread(owner, threadId) : undefined;
    if (threadId && !earlier) return send(res, 404, 'No such chat');
    if (busy.has(s.id)) return send(res, 409, 'One question at a time');

    busy.add(s.id);
    try {
      const text = question.trim();
      // The model sees the stored conversation, never one the page sends.
      const messages: Msg[] = [
        ...(earlier?.messages ?? []).slice(-CONTEXT).map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: text },
      ];
      // Help for someone in crisis never waits on a limit, and isn't counted.
      let usageId: number | undefined;
      if (!isCrisis(messages)) {
        const over = overLimit(s, ipOf(req));
        if (over) {
          return json(res, 429, { error: `That's all ${over.limit} questions for now.`, ...over, signIn: !s.userId });
        }
        usageId = store.recordUsage(owner, ipOf(req), now());
      }
      // Stored before the model runs, so a sign-in meanwhile carries this chat into the account.
      const id = threadId ?? store.createThread(owner, text.replace(/\s+/g, ' ').slice(0, TITLE), now());
      const questionId = store.addMessage(id, 'user', text, null, now());
      let reply: ChatReply;
      try {
        reply = await cfg.chat(messages);
      } catch (e) {
        console.error('Lamp chat failed:', e);
        if (usageId !== undefined) store.removeUsage(usageId);
        store.removeMessage(questionId);
        if (!threadId) store.deleteEmptyThread(id);
        return send(res, 503, 'Lamp could not answer just now');
      }
      store.addMessage(id, 'assistant', reply.answer, reply, now());
      json(res, 200, { threadId: id, reply, usage: usageOf(s) });
    } finally {
      busy.delete(s.id);
    }
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const path = new URL(req.url ?? '/', 'http://lamp').pathname;
    if (!path.startsWith('/api/') && !path.startsWith('/internal/')) return false;
    // A cross-site form can't send JSON, and SameSite=Lax keeps the cookie off cross-site fetches.
    if (req.method !== 'GET' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
      req.resume();
      send(res, 415, 'Send JSON');
      return true;
    }
    if (path.startsWith('/api/')) {
      const s = sessionOf(req, res);
      if (req.method === 'GET' && path === '/api/me') return json(res, 200, me(s)), true;
      if (req.method === 'POST' && path === '/api/chat') return await ask(req, res, s), true;
    }
    req.resume();
    send(res, 404, 'Not found');
    return true;
  };
}
