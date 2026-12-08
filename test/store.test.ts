import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.ts';

const H = 3_600_000;
const D = 24 * H;
const T = 1_800_000_000_000; // a fixed clock
const fresh = () => openStore(':memory:');

test('a session is found by its token, not by its id', () => {
  const s = fresh();
  const { token, session } = s.createSession(null, null, T);
  assert.match(token, /^[\w-]{43}$/);
  assert.equal(session.userId, null);
  const found = s.findSession(token, T + 5);
  assert.equal(found?.id, session.id);
  assert.equal(found?.lastSeen, T + 5);
  assert.equal(s.findSession(session.id, T), undefined);
  assert.equal(s.findSession('nope', T), undefined);
});

test('sessions expire', () => {
  const s = fresh();
  const guest = s.createSession(null, null, T);
  const member = s.createSession('u1', 'Ama', T);
  assert.equal(s.findSession(guest.token, T + 31 * D), undefined);
  assert.equal(s.findSession(member.token, T + 31 * D)?.name, 'Ama');
  assert.equal(s.findSession(member.token, T + 31 * D + 91 * D), undefined);
});

test('usage counts inside the window, oldest first', () => {
  const s = fresh();
  s.recordUsage('guest:a', '1.1.1.1', T + 1);
  s.recordUsage('guest:a', '1.1.1.1', T);
  s.recordUsage('guest:a', '1.1.1.1', T - 25 * H);
  s.recordUsage('user:u1', '1.1.1.1', T);
  assert.deepEqual(s.usageSince('guest:a', T - 24 * H), [T, T + 1]);
  assert.deepEqual(s.guestIpUsageSince('1.1.1.1', T - 24 * H), [T, T + 1]);
  const id = s.recordUsage('guest:a', '1.1.1.1', T + 2);
  s.removeUsage(id);
  assert.equal(s.usageSince('guest:a', T - 24 * H).length, 2);
});

test('threads belong to their owner', () => {
  const s = fresh();
  const a = s.createThread('user:u1', 'First', T);
  const b = s.createThread('user:u1', 'Second', T + 1);
  s.addMessage(a, 'user', 'a later question', null, T + 5);
  assert.deepEqual(s.listThreads('user:u1', 10).map((t) => [t.id, t.updatedAt]), [[a, T + 5], [b, T + 1]]);
  assert.equal(s.thread('user:u2', a), undefined);
  assert.equal(s.deleteThread('user:u2', a), false);
  assert.equal(s.thread('user:u1', a)?.title, 'First');
  assert.equal(s.deleteThread('user:u1', a), true);
  assert.equal(s.thread('user:u1', a), undefined);
  assert.deepEqual(s.listThreads('user:u1', 1).map((t) => t.id), [b]);
});

test('messages keep their reply', () => {
  const s = fresh();
  const t = s.createThread('guest:g', 'Q', T);
  const reply = { answer: 'A [John 15:4].', verses: [{ ref: 'John 15:4', text: 'Remain in Me' }], sources: [], covered: true, crisis: false };
  s.addMessage(t, 'user', 'Q', null, T);
  const id = s.addMessage(t, 'assistant', reply.answer, reply, T + 1);
  assert.deepEqual(s.thread('guest:g', t), {
    title: 'Q',
    messages: [
      { role: 'user', content: 'Q', reply: null, createdAt: T },
      { role: 'assistant', content: reply.answer, reply, createdAt: T + 1 },
    ],
  });
  s.removeMessage(id);
  assert.equal(s.thread('guest:g', t)?.messages.length, 1);
});

test('adopt moves threads and usage', () => {
  const s = fresh();
  const t = s.createThread('guest:g', 'Q', T);
  s.recordUsage('guest:g', 'ip', T);
  s.adopt('guest:g', 'user:u1');
  assert.deepEqual(s.listThreads('user:u1', 10).map((x) => x.id), [t]);
  assert.deepEqual(s.listThreads('guest:g', 10), []);
  assert.deepEqual(s.usageSince('user:u1', T - D), [T]);
  assert.deepEqual(s.guestIpUsageSince('ip', T - D), []);
});

test('deleteUser removes everything of that user', () => {
  const s = fresh();
  const me = s.createSession('u1', 'Ama', T);
  const other = s.createSession('u2', null, T);
  const t = s.createThread('user:u1', 'Q', T);
  s.addMessage(t, 'user', 'Q', null, T);
  s.recordUsage('user:u1', 'ip', T);
  const keep = s.createThread('user:u2', 'Keep', T);
  s.deleteUser('u1');
  assert.equal(s.findSession(me.token, T), undefined);
  assert.ok(s.findSession(other.token, T));
  assert.equal(s.thread('user:u1', t), undefined);
  assert.deepEqual(s.usageSince('user:u1', T - D), []);
  assert.ok(s.thread('user:u2', keep));
});

test('deleteIdle removes idle guests with their data and keeps member data', () => {
  const s = fresh();
  const guest = s.createSession(null, null, T);
  const owner = `guest:${guest.session.id}` as const;
  const gt = s.createThread(owner, 'G', T);
  s.recordUsage(owner, 'ip', T);
  const member = s.createSession('u1', null, T);
  const mt = s.createThread('user:u1', 'M', T);
  s.deleteIdle(T + 91 * D);
  assert.equal(s.thread(owner, gt), undefined);
  assert.deepEqual(s.usageSince(owner, 0), []);
  assert.equal(s.findSession(member.token, T + 91 * D), undefined);
  assert.equal(s.thread('user:u1', mt)?.title, 'M');
});

test('deleteEmptyThread deletes only a thread with no messages', () => {
  const s = fresh();
  const empty = s.createThread('guest:g', 'E', T);
  const full = s.createThread('guest:g', 'F', T);
  s.addMessage(full, 'user', 'Q', null, T);
  s.deleteEmptyThread(empty);
  s.deleteEmptyThread(full);
  assert.deepEqual(s.listThreads('guest:g', 10).map((x) => x.id), [full]);
});

test('threadExists answers for any owner', () => {
  const s = fresh();
  const t = s.createThread('guest:g', 'Q', T);
  assert.equal(s.threadExists(t), true);
  s.deleteThread('guest:g', t);
  assert.equal(s.threadExists(t), false);
});
