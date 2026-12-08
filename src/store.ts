import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ChatReply } from './chat.ts';

/** Whose data a row is: a signed-in Quiet Time user, or one browser's guest session. */
export type Owner = `user:${string}` | `guest:${string}`;
export type Session = { id: string; userId: string | null; name: string | null; lastSeen: number };
export type ThreadSummary = { id: string; title: string; updatedAt: number };
export type StoredMessage = { role: 'user' | 'assistant'; content: string; reply: ChatReply | null; createdAt: number };

export type Store = ReturnType<typeof openStore>;

const DAY = 86_400_000;
const GUEST_IDLE = 30 * DAY;
const MEMBER_IDLE = 90 * DAY;
// Only the hash is kept, so a copy of the database hands out no sessions.
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, user_id TEXT, name TEXT, last_seen INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
    CREATE TABLE IF NOT EXISTS usage (
      id INTEGER PRIMARY KEY, subject TEXT NOT NULL, ip TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS usage_subject ON usage (subject, at);
    CREATE INDEX IF NOT EXISTS usage_ip ON usage (ip, at);
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS threads_owner ON threads (owner, updated_at);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
      role TEXT NOT NULL, content TEXT NOT NULL, reply TEXT, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS messages_thread ON messages (thread_id, id);
  `);
  const q = (sql: string) => db.prepare(sql);
  const stamps = (rows: unknown[]) => rows.map((r) => Number((r as { at: number }).at));

  return {
    createSession(userId: string | null, name: string | null, now: number): { token: string; session: Session } {
      const token = randomBytes(32).toString('base64url');
      const session = { id: hash(token), userId, name, lastSeen: now };
      q('INSERT INTO sessions (id, user_id, name, last_seen) VALUES (?, ?, ?, ?)').run(session.id, userId, name, now);
      return { token, session };
    },

    /** The session for a cookie value; undefined when unknown or idle too long. Marks it seen. */
    findSession(token: string, now: number): Session | undefined {
      const row = q('SELECT id, user_id, name, last_seen FROM sessions WHERE id = ?').get(hash(token)) as
        | { id: string; user_id: string | null; name: string | null; last_seen: number }
        | undefined;
      if (!row || now - row.last_seen > (row.user_id ? MEMBER_IDLE : GUEST_IDLE)) return undefined;
      q('UPDATE sessions SET last_seen = ? WHERE id = ?').run(now, row.id);
      return { id: row.id, userId: row.user_id, name: row.name, lastSeen: now };
    },

    deleteSession(id: string) {
      q('DELETE FROM sessions WHERE id = ?').run(id);
    },

    recordUsage(subject: Owner, ip: string, at: number): number {
      return Number(q('INSERT INTO usage (subject, ip, at) VALUES (?, ?, ?)').run(subject, ip, at).lastInsertRowid);
    },

    removeUsage(id: number) {
      q('DELETE FROM usage WHERE id = ?').run(id);
    },

    usageSince(subject: Owner, since: number): number[] {
      return stamps(q('SELECT at FROM usage WHERE subject = ? AND at > ? ORDER BY at').all(subject, since));
    },

    /** Guest questions from one IP, whichever guest session asked them. */
    guestIpUsageSince(ip: string, since: number): number[] {
      return stamps(q("SELECT at FROM usage WHERE ip = ? AND subject LIKE 'guest:%' AND at > ? ORDER BY at").all(ip, since));
    },

    createThread(owner: Owner, title: string, at: number): string {
      const id = randomUUID();
      q('INSERT INTO threads (id, owner, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, owner, title, at, at);
      return id;
    },

    listThreads(owner: Owner, limit: number): ThreadSummary[] {
      return (q('SELECT id, title, updated_at FROM threads WHERE owner = ? ORDER BY updated_at DESC, rowid DESC LIMIT ?')
        .all(owner, limit) as { id: string; title: string; updated_at: number }[])
        .map((r) => ({ id: r.id, title: r.title, updatedAt: Number(r.updated_at) }));
    },

    /** A thread and its messages, or undefined when it is not this owner's. */
    thread(owner: Owner, id: string): { title: string; messages: StoredMessage[] } | undefined {
      const t = q('SELECT title FROM threads WHERE id = ? AND owner = ?').get(id, owner) as { title: string } | undefined;
      if (!t) return undefined;
      const rows = q('SELECT role, content, reply, created_at FROM messages WHERE thread_id = ? ORDER BY id').all(id) as
        { role: 'user' | 'assistant'; content: string; reply: string | null; created_at: number }[];
      return {
        title: t.title,
        messages: rows.map((r) => ({
          role: r.role, content: r.content, reply: r.reply ? JSON.parse(r.reply) : null, createdAt: Number(r.created_at),
        })),
      };
    },

    addMessage(threadId: string, role: 'user' | 'assistant', content: string, reply: ChatReply | null, at: number): number {
      const id = q('INSERT INTO messages (thread_id, role, content, reply, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(threadId, role, content, reply ? JSON.stringify(reply) : null, at).lastInsertRowid;
      q('UPDATE threads SET updated_at = ? WHERE id = ?').run(at, threadId);
      return Number(id);
    },

    removeMessage(id: number) {
      q('DELETE FROM messages WHERE id = ?').run(id);
    },

    /** Whether a thread still exists, whoever owns it now (it may have been deleted mid-answer). */
    threadExists(id: string): boolean {
      return q('SELECT 1 FROM threads WHERE id = ?').get(id) !== undefined;
    },

    /** Removes a thread that has no messages, whoever owns it now (a sign-in may have moved it). */
    deleteEmptyThread(id: string) {
      q('DELETE FROM threads WHERE id = ? AND NOT EXISTS (SELECT 1 FROM messages WHERE thread_id = ?)').run(id, id);
    },

    deleteThread(owner: Owner, id: string): boolean {
      return Number(q('DELETE FROM threads WHERE id = ? AND owner = ?').run(id, owner).changes) > 0;
    },

    /** A guest signed in: their chats and today's questions become the account's. */
    adopt(from: Owner, to: Owner) {
      q('UPDATE threads SET owner = ? WHERE owner = ?').run(to, from);
      q('UPDATE usage SET subject = ? WHERE subject = ?').run(to, from);
    },

    /** The Quiet Time account was deleted. */
    deleteUser(userId: string) {
      q('DELETE FROM sessions WHERE user_id = ?').run(userId);
      q('DELETE FROM threads WHERE owner = ?').run(`user:${userId}`);
      q('DELETE FROM usage WHERE subject = ?').run(`user:${userId}`);
    },

    /** Guests idle 30 days go with their data; members idle 90 days are signed out and keep theirs. */
    deleteIdle(now: number) {
      q('DELETE FROM sessions WHERE user_id IS NULL AND last_seen < ?').run(now - GUEST_IDLE);
      q('DELETE FROM sessions WHERE user_id IS NOT NULL AND last_seen < ?').run(now - MEMBER_IDLE);
      // 'guest:' is 6 characters, so the session id starts at character 7.
      q("DELETE FROM threads WHERE owner LIKE 'guest:%' AND substr(owner, 7) NOT IN (SELECT id FROM sessions)").run();
      q("DELETE FROM usage WHERE subject LIKE 'guest:%' AND substr(subject, 7) NOT IN (SELECT id FROM sessions)").run();
      q('DELETE FROM usage WHERE at < ?').run(now - 2 * DAY); // outside every window
    },
  };
}
