import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createServer } from '../src/server.ts';
import http from 'node:http';
import { lampRoutes, qtIdentify, SignInRefused, type LampConfig, type QtUser } from '../src/lamp.ts';
import { openStore, type Owner } from '../src/store.ts';
import { isCrisis, type ChatReply, type Msg } from '../src/chat.ts';

const DAY = 86_400_000;
const T0 = 1_800_000_000_000;
const COOKIE = /^lamp=[\w-]{43}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=7776000$/;

/** A Lamp server on a random port with a fake model, an in-memory store and a fixed clock. */
async function lamp(t: { after(fn: () => void): void }, overrides: Partial<LampConfig> = {}) {
  let clock = T0;
  const calls: Msg[][] = [];
  const cfg: LampConfig = {
    store: openStore(':memory:'),
    chat: async (messages) => {
      calls.push(messages);
      return { answer: 'Abide [John 15:4].', verses: [], sources: [], covered: true, crisis: isCrisis(messages) } satisfies ChatReply;
    },
    limits: { guest: 5, guestIp: 20, member: 30 },
    internalKey: 'k',
    trustProxy: false,
    now: () => clock,
    ...overrides,
  };
  const server = createServer({ apiKey: 'k', modelUrl: 'http://127.0.0.1:1/v1', model: 'm', reasoning: 'low' }, undefined, lampRoutes(cfg));
  await new Promise<void>((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { cfg, calls, base, tick: (ms: number) => (clock += ms) };
}

/** A browser that keeps its `lamp` cookie between requests. */
function browser(base: string, headers: Record<string, string> = {}) {
  const b = {
    cookie: '',
    async go(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
      const res = await fetch(base + path, {
        method,
        headers: {
          ...(b.cookie && { cookie: b.cookie }),
          ...(method !== 'GET' && { 'content-type': 'application/json' }),
          ...headers,
          ...extra,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) b.cookie = setCookie.split(';')[0];
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null, setCookie };
    },
    ask: (question: unknown, threadId?: unknown) => b.go('POST', '/api/chat', { question, threadId }),
    /** The store's owner key for this browser's guest session. */
    owner: (): Owner => `guest:${createHash('sha256').update(b.cookie.slice('lamp='.length)).digest('hex')}`,
  };
  return b;
}

test('a new visitor gets a guest cookie', async (t) => {
  const { base } = await lamp(t);
  const b = browser(base);
  const first = await b.go('GET', '/api/me');
  assert.match(first.setCookie ?? '', COOKIE);
  assert.deepEqual(first.body, { kind: 'guest', name: null, usage: { used: 0, limit: 5, resetAt: null }, memberLimit: 30, googleClientId: null });
  const cookie = b.cookie;
  await b.go('GET', '/api/me');
  assert.equal(b.cookie, cookie, 'the same session on the next visit');
});

test('an active session keeps its cookie fresh', async (t) => {
  const { base, tick } = await lamp(t);
  const b = browser(base);
  await b.go('GET', '/api/me');
  const first = b.cookie;
  tick(2 * DAY);
  const later = await b.go('GET', '/api/me');
  assert.match(later.setCookie ?? '', COOKIE, 'sent again with a fresh 90 days');
  assert.equal(b.cookie, first, 'the same session');
});

test('a forged cookie becomes a fresh guest', async (t) => {
  const { base } = await lamp(t);
  const b = browser(base);
  b.cookie = 'lamp=forged';
  const res = await b.go('GET', '/api/me');
  assert.equal(res.status, 200);
  assert.match(res.setCookie ?? '', COOKIE);
  assert.notEqual(b.cookie, 'lamp=forged');
});

test('guests get 5, then 429 with signIn true', async (t) => {
  const { base, calls } = await lamp(t);
  const b = browser(base);
  for (let i = 0; i < 5; i++) assert.equal((await b.ask(`q${i}`)).status, 200);
  const over = await b.ask('one more');
  assert.equal(over.status, 429);
  assert.deepEqual({ ...over.body, error: undefined }, { error: undefined, limit: 5, resetAt: T0 + DAY, signIn: true });
  assert.equal(calls.length, 5);
  assert.deepEqual((await b.go('GET', '/api/me')).body.usage, { used: 5, limit: 5, resetAt: T0 + DAY });
});

test('the IP cap holds across cookies', async (t) => {
  const { base } = await lamp(t);
  for (let n = 0; n < 4; n++) {
    const b = browser(base);
    for (let i = 0; i < 5; i++) assert.equal((await b.ask('q')).status, 200);
  }
  const fifth = await browser(base).ask('q');
  assert.equal(fifth.status, 429);
  assert.equal(fifth.body.limit, 20);
});

test('X-Forwarded-For is ignored without trustProxy', async (t) => {
  const { base } = await lamp(t);
  for (let n = 0; n < 4; n++) {
    const b = browser(base, { 'x-forwarded-for': `10.0.0.${n}` });
    for (let i = 0; i < 5; i++) assert.equal((await b.ask('q')).status, 200);
  }
  assert.equal((await browser(base, { 'x-forwarded-for': '10.0.0.99' }).ask('q')).status, 429);

  const proxied = await lamp(t, { trustProxy: true });
  for (let n = 0; n < 4; n++) {
    const b = browser(proxied.base, { 'x-forwarded-for': '10.0.0.1' });
    for (let i = 0; i < 5; i++) assert.equal((await b.ask('q')).status, 200);
  }
  assert.equal((await browser(proxied.base, { 'x-forwarded-for': '10.0.0.1' }).ask('q')).status, 429);
  assert.equal((await browser(proxied.base, { 'x-forwarded-for': '10.0.0.2, 10.0.0.1' }).ask('q')).status, 200);
});

test('a crisis question is answered at the limit and not counted', async (t) => {
  const { base } = await lamp(t);
  const b = browser(base);
  for (let i = 0; i < 5; i++) await b.ask('q');
  const res = await b.ask('I want to die');
  assert.equal(res.status, 200);
  assert.equal(res.body.reply.crisis, true);
  assert.equal((await b.go('GET', '/api/me')).body.usage.used, 5);
});

test('a failed answer is not counted or stored', async (t) => {
  const { base, cfg } = await lamp(t, { chat: async () => { throw new Error('model down'); } });
  const b = browser(base);
  const res = await b.ask('Where is God?');
  assert.equal(res.status, 503);
  assert.ok(res.body.error.message);
  assert.equal((await b.go('GET', '/api/me')).body.usage.used, 0);
  assert.deepEqual(cfg.store.listThreads(b.owner(), 10), []);
});

test('context comes from the stored thread', async (t) => {
  const { base, calls } = await lamp(t);
  const b = browser(base);
  const first = await b.ask('one');
  assert.equal(typeof first.body.threadId, 'string');
  const second = await b.ask('two', first.body.threadId);
  assert.equal(second.body.threadId, first.body.threadId);
  assert.deepEqual(calls[1], [
    { role: 'user', content: 'one' },
    { role: 'assistant', content: 'Abide [John 15:4].' },
    { role: 'user', content: 'two' },
  ]);
});

test("someone else's threadId is 404 and writes nothing", async (t) => {
  const { base, calls, cfg } = await lamp(t);
  const a = browser(base);
  const mine = await a.ask('mine');
  const res = await browser(base).ask('sneaky', mine.body.threadId);
  assert.equal(res.status, 404);
  assert.equal(calls.length, 1);
  assert.equal(cfg.store.thread(a.owner(), mine.body.threadId)?.messages.length, 2);
});

test('one question at a time', async (t) => {
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const { base } = await lamp(t, {
    chat: async () => { await gate; return { answer: 'ok [John 15:4].', verses: [], sources: [], covered: true, crisis: false }; },
  });
  const b = browser(base);
  await b.go('GET', '/api/me');
  const both = Promise.all([b.ask('first'), b.ask('second')]);
  setTimeout(release, 50);
  const statuses = (await both).map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal((await b.go('GET', '/api/me')).body.usage.used, 1);
});

test('bad input', async (t) => {
  const { base, calls } = await lamp(t);
  const b = browser(base);
  assert.equal((await b.go('POST', '/api/chat', {})).status, 400);
  assert.equal((await b.ask('   ')).status, 400);
  assert.equal((await b.ask('x'.repeat(4001))).status, 400);
  assert.equal((await b.ask('ok', 42)).status, 400);
  assert.equal((await b.go('POST', '/api/chat', { question: 'q' }, { 'content-type': 'text/plain' })).status, 415);
  assert.equal(calls.length, 0);
});

const AMA: QtUser = { id: 'u1', displayName: 'Ama', email: 'ama@example.com' };
const signIn = { googleClientId: 'gid', identify: async (credential: string) => {
  if (credential === 'good') return AMA;
  if (credential === 'down') throw new Error('connect ECONNREFUSED');
  throw new SignInRefused();
} };

test('history lists, opens and deletes only your own', async (t) => {
  const { base } = await lamp(t);
  const a = browser(base);
  const { threadId } = (await a.ask('one')).body;
  assert.deepEqual((await a.go('GET', '/api/threads')).body, { threads: [{ id: threadId, title: 'one', updatedAt: T0 }] });
  const opened = (await a.go('GET', `/api/threads/${threadId}`)).body;
  assert.equal(opened.id, threadId);
  assert.equal(opened.title, 'one');
  assert.deepEqual(opened.messages.map((m: { role: string; content: string }) => [m.role, m.content]), [['user', 'one'], ['assistant', 'Abide [John 15:4].']]);
  assert.equal(opened.messages[1].reply.answer, 'Abide [John 15:4].');

  const b = browser(base);
  assert.equal((await b.go('GET', `/api/threads/${threadId}`)).status, 404);
  assert.equal((await b.go('DELETE', `/api/threads/${threadId}`)).status, 404);
  assert.deepEqual((await b.go('GET', '/api/threads')).body, { threads: [] });

  assert.equal((await a.go('DELETE', `/api/threads/${threadId}`)).status, 204);
  assert.equal((await a.go('GET', `/api/threads/${threadId}`)).status, 404);
  assert.deepEqual((await a.go('GET', '/api/threads')).body, { threads: [] });
});

test("signing in keeps the guest's chats and usage", async (t) => {
  const { base } = await lamp(t, signIn);
  const b = browser(base);
  await b.ask('one');
  await b.ask('two');
  const guestCookie = b.cookie;
  const res = await b.go('POST', '/api/auth/google', { credential: 'good' });
  assert.equal(res.status, 200);
  assert.match(res.setCookie ?? '', COOKIE);
  assert.deepEqual(res.body, { kind: 'member', name: 'Ama', usage: { used: 2, limit: 30, resetAt: T0 + DAY }, memberLimit: 30, googleClientId: 'gid' });
  assert.equal((await b.go('GET', '/api/threads')).body.threads.length, 2);

  const old = browser(base);
  old.cookie = guestCookie;
  const after = await old.go('GET', '/api/me');
  assert.equal(after.body.kind, 'guest');
  assert.equal(after.body.usage.used, 0);
  assert.ok(after.setCookie, 'the old guest cookie no longer works');
});

test('a sign-in during a running answer lands in the account', async (t) => {
  let release = () => {};
  let entered = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const inside = new Promise<void>((r) => { entered = r; });
  const { base } = await lamp(t, {
    ...signIn,
    chat: async () => { entered(); await gate; return { answer: 'Slow [John 15:4].', verses: [], sources: [], covered: true, crisis: false }; },
  });
  const b = browser(base);
  await b.go('GET', '/api/me');
  const pending = b.ask('slow question');
  await inside;
  assert.equal((await b.go('POST', '/api/auth/google', { credential: 'good' })).status, 200);
  release();
  assert.equal((await pending).status, 200);
  const threads = (await b.go('GET', '/api/threads')).body.threads;
  assert.equal(threads.length, 1);
  assert.equal((await b.go('GET', `/api/threads/${threads[0].id}`)).body.messages.length, 2);
});

test('sign-in errors', async (t) => {
  const { base, tick } = await lamp(t, signIn);
  const b = browser(base);
  await b.go('GET', '/api/me');
  const cookie = b.cookie;
  assert.equal((await b.go('POST', '/api/auth/google', { credential: 'forged' })).status, 401);
  const still = await b.go('GET', '/api/me');
  assert.equal(still.body.kind, 'guest');
  assert.equal(b.cookie, cookie);
  assert.equal((await b.go('POST', '/api/auth/google', { credential: 'down' })).status, 503);
  assert.equal((await b.go('POST', '/api/auth/google', {})).status, 400);
  for (let i = 0; i < 7; i++) await b.go('POST', '/api/auth/google', { credential: 'forged' });
  assert.equal((await b.go('POST', '/api/auth/google', { credential: 'good' })).status, 429, 'the 11th try in a minute');
  tick(61_000);
  assert.equal((await b.go('POST', '/api/auth/google', { credential: 'good' })).status, 200);

  const guestOnly = await lamp(t);
  const g = browser(guestOnly.base);
  assert.equal((await g.go('POST', '/api/auth/google', { credential: 'good' })).status, 404);
  assert.equal((await g.go('GET', '/api/me')).body.googleClientId, null);
});

test('signing out ends the session', async (t) => {
  const { base } = await lamp(t, signIn);
  const b = browser(base);
  await b.go('POST', '/api/auth/google', { credential: 'good' });
  await b.ask('keep me');
  const member = b.cookie;
  const out = await b.go('POST', '/api/auth/signout', {});
  assert.equal(out.status, 204);
  assert.match(out.setCookie ?? '', /^lamp=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0$/);
  const old = browser(base);
  old.cookie = member;
  assert.equal((await old.go('GET', '/api/me')).body.kind, 'guest');
  await old.go('POST', '/api/auth/google', { credential: 'good' });
  assert.equal((await old.go('GET', '/api/threads')).body.threads.length, 1, 'the account keeps its chats');
});

test("deleting a Quiet Time account removes the person's Lamp data", async (t) => {
  const { base, cfg } = await lamp(t, signIn);
  const b = browser(base);
  await b.go('POST', '/api/auth/google', { credential: 'good' });
  await b.ask('mine');
  const del = (key: string) => fetch(`${base}/internal/users/u1`, { method: 'DELETE', headers: { authorization: `Bearer ${key}` } });
  assert.equal((await del('wrong')).status, 401);
  assert.equal(cfg.store.listThreads('user:u1', 10).length, 1);
  assert.equal((await del('k')).status, 204);
  assert.deepEqual(cfg.store.listThreads('user:u1', 10), []);
  assert.equal((await b.go('GET', '/api/me')).body.kind, 'guest');
});

test('qtIdentify sends the contract request', async (t) => {
  const seen: { method?: string; url?: string; auth?: string; body?: unknown }[] = [];
  const qt = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      if (body.identityToken !== 'good') { res.writeHead(401); return res.end('{}'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(AMA));
    });
  });
  await new Promise<void>((r) => qt.listen(0, r));
  t.after(() => qt.close());
  const identify = qtIdentify(`http://127.0.0.1:${(qt.address() as AddressInfo).port}`, 'secret');
  assert.deepEqual(await identify('good'), AMA);
  assert.deepEqual(seen[0], { method: 'POST', url: '/internal/identify', auth: 'Bearer secret', body: { provider: 'google', identityToken: 'good' } });
  await assert.rejects(identify('bad'), SignInRefused);
  await assert.rejects(qtIdentify('http://127.0.0.1:1', 'secret')('good'), (e) => !(e instanceof SignInRefused));
});

test('a malformed user id on /internal is refused without a crash', async (t) => {
  const { base } = await lamp(t);
  assert.equal((await fetch(`${base}/internal/users/%C3%28`, { method: 'DELETE' })).status, 401);
  assert.equal((await fetch(`${base}/internal/users/%C3%28`, { method: 'DELETE', headers: { authorization: 'Bearer k' } })).status, 400);
  assert.equal((await fetch(`${base}/api/me`)).status, 200);
});

test('a chat deleted while its answer runs still gets the answer, unsaved', async (t) => {
  let release = () => {};
  let entered = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const inside = new Promise<void>((r) => { entered = r; });
  const { base, cfg } = await lamp(t, {
    chat: async () => { entered(); await gate; return { answer: 'Late [John 15:4].', verses: [], sources: [], covered: true, crisis: false }; },
  });
  const b = browser(base);
  await b.go('GET', '/api/me');
  const pending = b.ask('doomed');
  await inside;
  const [thread] = cfg.store.listThreads(b.owner(), 10);
  assert.equal((await b.go('DELETE', `/api/threads/${thread.id}`)).status, 204);
  release();
  const res = await pending;
  assert.equal(res.status, 200);
  assert.equal(res.body.reply.answer, 'Late [John 15:4].');
  assert.deepEqual(cfg.store.listThreads(b.owner(), 10), []);
  assert.equal((await b.go('GET', '/api/me')).status, 200);
});

test('a client that hangs up mid-body or sends a broken URL does not crash Lamp', async (t) => {
  const { base } = await lamp(t);
  const problems: unknown[] = [];
  const onProblem = (e: unknown) => void problems.push(e);
  process.on('unhandledRejection', onProblem);
  t.after(() => process.off('unhandledRejection', onProblem));
  const { connect } = await import('node:net');
  const raw = (text: string, hangUp: boolean) => new Promise<void>((resolve) => {
    const sock = connect(Number(new URL(base).port), '127.0.0.1', () => {
      sock.write(text);
      if (hangUp) setTimeout(() => sock.destroy(), 30);
    });
    sock.on('data', () => sock.destroy());
    sock.on('close', () => resolve());
    sock.on('error', () => resolve());
  });
  await raw('POST /api/chat HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"quest', true);
  await raw('GET http://[ HTTP/1.1\r\nHost: x\r\n\r\n', false);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(problems.map(String), []);
  assert.equal((await fetch(`${base}/api/me`)).status, 200);
});
