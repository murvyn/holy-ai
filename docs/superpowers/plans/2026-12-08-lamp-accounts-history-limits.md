# Lamp accounts, history and limits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lamp works for guests and for people signed in with their Quiet Time account, keeps chat history, and enforces daily limits (5 guest, 20 per guest IP, 30 member).

**Architecture:** Holy AI gains a SQLite store (`node:sqlite`) and cookie-authenticated `/api` routes for the page. Sign-in goes page → Holy AI → Quiet Time `/internal/identify` (server to server), so the page only ever holds an HttpOnly session cookie. Quiet Time gets that endpoint and a delete hook on a branch in its own worktree.

**Tech Stack:** Holy AI: Node 26, `node:sqlite`, `node:crypto`, `node:http`, `node:test`, no dependencies. Quiet Time: NestJS 11, Prisma, Jest.

**Spec:** `docs/superpowers/specs/2026-12-08-lamp-accounts-history-limits-design.md`

## Global Constraints
- Holy AI: no new runtime dependencies. Holy AI work happens on branch `feat/lamp-accounts`.
- Cookie: name `lamp`, 32 random bytes base64url, `HttpOnly; SameSite=Lax; Path=/; Max-Age=7776000`, plus `Secure` on https. The store keeps only `sha256(token)` hex.
- Limits per rolling 24 hours: guest 5 (`LAMP_GUEST_DAILY`), guest IP 20 (`LAMP_GUEST_IP_DAILY`), member 30 (`LAMP_MEMBER_DAILY`).
- Guest sessions idle for 30 days are deleted with their data. Member sessions idle for 90 days expire; the member's data stays.
- State-changing `/api` requests need `content-type: application/json`, or they get 415.
- Crisis messages are answered before any limit check and are never counted. A failed answer is never counted.
- The key-protected `/v1/*` routes are unchanged.
- Quiet Time: a worktree at `/Users/marvin/Documents/code/the-quiet-time-lamp`, branch `feat/lamp-identify` off `dev`. The main checkout (branch `chore/android-version-6`, with an uncommitted `build.gradle.kts`) is never touched.
- Page: keep to `web/DESIGN.md`; no em or en dashes in interface copy.
- **Contract, Holy AI → Quiet Time:** `POST {QT_URL}/internal/identify`, `authorization: Bearer {QT_INTERNAL_KEY}`, body `{"provider":"google","identityToken":string}`. Answers 200 `{"id":string,"displayName":string|null,"email":string|null}`; 401 for a wrong key or a bad token; 400 for a bad body.
- **Contract, Quiet Time → Holy AI:** `DELETE {HOLY_URL}/internal/users/{id}`, `authorization: Bearer {HOLY_API_KEY}`. Answers 204; 401 for a wrong key.

## Review Focus
- Two tabs ask at once on one session: the second gets 409 and is not charged. (Task 2)
- A guest signs in while a question is still running: the finished chat ends up in the account. (Task 3)
- A forged or unknown `lamp` cookie becomes a fresh guest, never an error or someone else's session. (Task 2)
- `POST /api/chat` with someone else's `threadId` gets 404 and writes nothing. (Task 2)
- `X-Forwarded-For` is ignored without `TRUST_PROXY=1`, so the guest IP cap can't be dodged. (Task 2)

---

### Task 1: Store (Holy AI)

**Files:** Create `src/store.ts`, `test/store.test.ts`.

**Interfaces — Produces:**
```ts
type Owner = `user:${string}` | `guest:${string}`;
type Session = { id: string; userId: string | null; name: string | null; lastSeen: number };
type ThreadSummary = { id: string; title: string; updatedAt: number };
type StoredMessage = { role: 'user' | 'assistant'; content: string; reply: ChatReply | null; createdAt: number };
type Store = {
  createSession(userId: string | null, name: string | null, now: number): { token: string; session: Session };
  findSession(token: string, now: number): Session | undefined; // bumps lastSeen; undefined if unknown or expired
  deleteSession(id: string): void;
  recordUsage(subject: Owner, ip: string, at: number): number;  // row id
  removeUsage(id: number): void;
  usageSince(subject: Owner, since: number): number[];          // timestamps, oldest first
  guestIpUsageSince(ip: string, since: number): number[];       // guest rows only, oldest first
  createThread(owner: Owner, title: string, at: number): string; // randomUUID
  listThreads(owner: Owner, limit: number): ThreadSummary[];     // newest first
  thread(owner: Owner, id: string): { title: string; messages: StoredMessage[] } | undefined;
  addMessage(threadId: string, role: 'user' | 'assistant', content: string, reply: ChatReply | null, at: number): number;
  removeMessage(id: number): void;
  deleteThread(owner: Owner, id: string): boolean;
  adopt(from: Owner, to: Owner): void;  // threads and usage
  deleteUser(userId: string): void;     // sessions, threads, messages, usage
  deleteIdle(now: number): void;        // guests idle 30 d (with data), members idle 90 d (session only)
};
function openStore(path: string): Store; // ':memory:' in tests; WAL; schema created if missing
```

- [ ] Tests (`:memory:`, fixed clock):
  - `a session is found by its token, not by its id`: `findSession(token)` returns it with `lastSeen` bumped; `findSession(session.id)` and `findSession('nope')` give `undefined`.
  - `sessions expire`: a guest idle for more than 30 days and a member idle for more than 90 days are not found.
  - `usage counts inside the window, oldest first`: rows at t, t+1, and t-25h; `usageSince(owner, t-24h)` gives `[t, t+1]`; `guestIpUsageSince` ignores `user:` rows.
  - `threads belong to their owner`: `thread(otherOwner, id)` gives `undefined`, `deleteThread(otherOwner, id)` gives `false`, and `listThreads` is newest first by last message.
  - `messages keep their reply`: an assistant message's `reply` round-trips as an object.
  - `adopt moves threads and usage`; `deleteUser removes everything of that user` (sessions, threads, messages, usage); `deleteIdle keeps member data`.
- [ ] Run `node --test test/store.test.ts`: fails (no module). Implement with `DatabaseSync`, prepared statements, `PRAGMA journal_mode=WAL`, `foreign_keys=ON`, and `messages.thread_id ... ON DELETE CASCADE`. Run again: passes.
- [ ] `npm test`: all pass. Commit `feat: Lamp store (sessions, usage, threads)`.

### Task 2: Sessions, `/api/me` and `/api/chat` (Holy AI)

**Files:** Create `src/lamp.ts`, `test/lamp.test.ts`. Modify `src/chat.ts` (export `isCrisis`), `src/server.ts` (export `readBody` and `send`; route `/api/*` and `/internal/*` to Lamp), `test/server.test.ts`.

**Interfaces:**
- Consumes: Task 1 `Store`; `chat`, `ChatReply` and `Msg` from `src/chat.ts`.
- Produces:
```ts
// src/chat.ts
export function isCrisis(messages: Msg[]): boolean; // chat() uses it too, so behaviour is unchanged
// src/lamp.ts
type QtUser = { id: string; displayName: string | null; email: string | null };
type LampConfig = {
  store: Store; chat: (messages: Msg[]) => Promise<ChatReply>;
  identify?: (credential: string) => Promise<QtUser>; googleClientId?: string;
  limits: { guest: number; guestIp: number; member: number };
  internalKey: string; trustProxy: boolean; now?: () => number;
};
type Usage = { used: number; limit: number; resetAt: number | null };
export function lampRoutes(cfg: LampConfig): (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
// src/server.ts
export function createServer(cfg: Config, chat?: ..., lamp?: (req, res) => Promise<boolean>): http.Server;
```
- `GET /api/me` → `{ kind: 'guest' | 'member', name, usage: Usage, googleClientId: string | null }` (`googleClientId` is null when `identify` is absent).
- `POST /api/chat` `{ threadId?, question }` → `{ threadId, reply, usage }`. Order:
  1. Validate (400).
  2. Check thread ownership (404).
  3. Check busy (409).
  4. Build context: the last 6 stored messages plus the question.
  5. If `isCrisis`: answer, store, don't count.
  6. Otherwise check limits (429 `{ error, limit, resetAt, signIn }`), record usage, store the thread (if new) and the question, and run `chat`. On a throw: remove the usage, the question and a new thread, then 503.
  7. Store the answer.

  Steps 6 and 7 store before and after the model, so a sign-in mid-answer moves the thread (Task 3).
- `resetAt` is `stamps[stamps.length - limit] + 24h` when over; in `Usage` it is the oldest stamp + 24h, or null.

- [ ] Tests (a real `createServer` on port 0, `:memory:` store, fake `chat` counting calls, fixed clock):
  - `a new visitor gets a guest cookie`: `Set-Cookie` matches `/^lamp=[\w-]{43}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=7776000$/`; `/api/me` is `{ kind: 'guest', usage: { used: 0, limit: 5, resetAt: null } }`.
  - `a forged cookie becomes a fresh guest` (Review Focus): `lamp=forged` gets a new `Set-Cookie` and 200.
  - `guests get 5, then 429 with signIn true`: 5 × 200, then 429 with `signIn: true` and `resetAt = first + 86400000`; `chat` called 5 times.
  - `the IP cap holds across cookies`: 4 sessions × 5 = 20 OK, the 21st guest question from a new cookie gets 429.
  - `X-Forwarded-For is ignored without trustProxy` (Review Focus): the same as above, with varying `X-Forwarded-For`, still caps at 20. With `trustProxy: true`, different headers count separately.
  - `a crisis question is answered at the limit and not counted`: after 5, "I want to die" gets 200 with `reply.crisis`; usage stays 5.
  - `a failed answer is not counted or stored`: `chat` throws → 503, usage 0, `/api/threads` empty.
  - `context comes from the stored thread`: a second question passes 3 messages (user, assistant, user) to `chat`; the client cannot add any.
  - `someone else's threadId` (Review Focus): 404, `chat` not called, that thread unchanged.
  - `one question at a time` (Review Focus): two parallel posts on one cookie → one 200, one 409; usage 1.
  - `bad input`: missing or blank question, over 4000 characters → 400; a non-JSON content type → 415.
- [ ] Run `node --test test/lamp.test.ts`: fails. Implement. Passes.
- [ ] `npm test`: all pass. Commit `feat: Lamp sessions, limits and chat with history`.

### Task 3: History, sign-in, sign-out, account deletion; wiring (Holy AI)

**Files:** Modify `src/lamp.ts`, `test/lamp.test.ts`, `src/main.ts`. Create `qtIdentify` in `src/lamp.ts`.

**Interfaces:**
- Consumes: Task 2 `lampRoutes`, `LampConfig`, `QtUser`; Task 1 `adopt`, `deleteUser`, `deleteIdle`.
- Produces:
  - `export function qtIdentify(qtUrl: string, key: string): (credential: string) => Promise<QtUser>`. It throws `SignInRefused` on 401 and anything else on failure.
  - `GET /api/threads` → `{ threads: ThreadSummary[] }` (100).
  - `GET /api/threads/:id` → `{ id, title, messages }` or 404.
  - `DELETE /api/threads/:id` → 204 or 404.
  - `POST /api/auth/google` `{ credential }` → the `/api/me` body plus a new `Set-Cookie`. It answers 404 when sign-in isn't configured, 401 when refused, 503 when Quiet Time can't be reached, and 429 after 10 tries a minute per IP.
  - `POST /api/auth/signout` → 204 plus `Set-Cookie: lamp=; Max-Age=0; ...`.
  - `DELETE /internal/users/:id` with Bearer `internalKey` → 204, or 401 for a wrong key.
- `main.ts` env:
  - `QT_URL`, `QT_INTERNAL_KEY`: `identify` is set only when both are.
  - `GOOGLE_WEB_CLIENT_ID`.
  - `TRUST_PROXY=1`.
  - The three limits, with defaults 5, 20 and 30.
  - The store at `data/lamp.db`.
  - `deleteIdle` at start, then every 24 h (`unref`).

- [ ] Tests (fake `identify`; a fake Quiet Time HTTP server for `qtIdentify`):
  - `history lists, opens and deletes only your own`.
  - `signing in keeps the guest's chats and usage`: 2 guest questions → sign in → `kind: 'member'`, `usage.used` 2 of 30, the threads listed, the old cookie no longer works.
  - `a sign-in during a running answer lands in the account` (Review Focus): `chat` waits on a promise; sign in from the same cookie; release it; the thread is in the member's list with both messages.
  - `sign-in errors`: refused → 401 and the guest session still works; unreachable → 503; 11th try in a minute → 429; no `identify` → 404 and `/api/me` gives `googleClientId: null`.
  - `signing out ends the session`: afterwards the old cookie is a new guest.
  - `deleting a Quiet Time account removes the person's Lamp data`: wrong key → 401; right key → 204, threads gone, sessions gone.
  - `qtIdentify sends the contract request`: method, path, bearer, body; 401 → `SignInRefused`.
- [ ] Run, watch the tests fail, implement, watch them pass. `npm test`: all pass.
- [ ] Manual check: start with no `QT_URL`; with `curl -c jar -b jar`, `GET /api/me` and one `POST /api/chat` work, and `data/lamp.db` exists. Commit `feat: Lamp history, sign-in via Quiet Time, account deletion`.

### Task 4: The page (Holy AI)

**Files:** Modify `web/index.html`, `web/DESIGN.md` (add the rail to the references), `test/server.test.ts` (the page still serves).

**Interfaces:** Consumes the `/api` routes from Tasks 2 and 3. The key dialog and `localStorage` key are removed.

- [ ] Build to `web/DESIGN.md`:
  - **Rail:** 280px, after Perplexity: canvas, hairline divider, items 32px tall at 6px radius. It holds "New chat", history grouped Today / Yesterday / Previous 7 days / Older, and a delete button on each item's hover or focus.
  - **Foot of the rail:** the usage line "3 of 5 left today" (members "12 of 30 left today"), then either Google's own button (GIS, `googleClientId` from `/api/me`, hidden when null) or the name with "Sign out".
  - **Phones:** under 52rem the rail is a drawer behind the top bar's menu button, with `inert` on the page while it's open.
  - **URL:** the open chat is `?c=<id>` (`history.pushState`); reload and Back reopen it.
  - **Limit reached:** 429 replaces the composer with "You've used today's 5 questions. They come back at 4:12 pm." (time from `resetAt`, via `Intl.DateTimeFormat`). Guests also get "Sign in for 30 a day" and the Google button.
- [ ] Browser check with Playwright, a server with `LAMP_GUEST_DAILY=2`, and the real model:
  - ask 2 → rail shows the chat, usage "0 of 2 left today"; ask a 3rd → the limit panel shows;
  - reload with `?c=` → the chat reopens; delete → it's gone;
  - check at 390px and 1280px, in light and dark.
- [ ] `npm test`: all pass. Commit `feat: Lamp page with history rail, usage and sign-in`.

### Task 5: `/internal/identify` (Quiet Time worktree)

**Files:** in `server/`: modify `src/auth/auth.service.ts`, `src/auth/auth.module.ts`, `.env.example`. Create `src/auth/internal.controller.ts`, `src/auth/internal.controller.spec.ts`. Modify `src/auth/auth.service.spec.ts`.

**Interfaces:**
- Produces `AuthService.resolveUser(provider, subject, email?, displayName?, emailVerified?): Promise<{ id; email; displayName }>`. This is the existing find, link or create, including the P2002 retry. `signInWithProvider` becomes `this.issue(await this.resolveUser(...))`.
- Produces `POST /internal/identify` per the contract. It is `@Public()` and `@SkipThrottle()`. The key is checked with `timingSafeEqual` on sha256 digests against `QT_INTERNAL_KEY`; when that setting is unset, it answers 401.

- [ ] Setup:
  - `git -C /Users/marvin/Documents/code/the-quiet-time worktree add ../the-quiet-time-lamp -b feat/lamp-identify dev`
  - in `server/`: `npm ci && npx prisma generate`
  - `npm test`: passes before any change.
- [ ] Tests (Jest, mocks as in `auth.service.spec.ts`):
  - `resolveUser links by verified email and issues nothing`: `jwt.signAsync` and `refreshToken.create` are not called.
  - `signInWithProvider still issues tokens`.
  - `identify needs the internal key`: missing or wrong → 401, the verifier not called.
  - `identify returns the user, no tokens`: body `{ id, displayName, email }` only.
  - `a bad token is 401`: the verifier throws `UnauthorizedException`, and it propagates.
  - `an unknown provider is 400`.
- [ ] Watch them fail, implement, watch them pass. Run `npm test` and `npm run build`. Add `QT_INTERNAL_KEY=`, `HOLY_URL=`, `HOLY_API_KEY=` to `.env.example`. Commit `feat(auth): internal identify endpoint for Lamp`.

### Task 6: Account deletion reaches Lamp (Quiet Time worktree)

**Files:** in `server/`: create `src/auth/lamp-hook.ts`, `src/auth/lamp-hook.spec.ts`; modify `src/auth/auth.controller.ts` (`deleteAccount`).

**Interfaces — Produces:** `export async function forgetInLamp(userId: string, log: { warn(m: string): void }): Promise<void>`. It sends `DELETE {HOLY_URL}/internal/users/{userId}` with Bearer `HOLY_API_KEY` and a 5 s timeout. It does nothing when `HOLY_URL` is unset, and never throws: failures are logged.

- [ ] Tests (stub global `fetch`):
  - `calls Lamp with the key`: URL, method, header.
  - `skips when HOLY_URL is unset`: `fetch` not called.
  - `a failure is logged, not thrown`: `fetch` rejects or returns 500 → `warn` called, and it resolves.
- [ ] `deleteAccount` calls `forgetInLamp(user.id, this.log)` after the user row is deleted. Watch fail, implement, pass. Run `npm test` and `npm run build`. Commit `feat(auth): deleting an account deletes its Lamp chats`.

### Finish
- Push `feat/lamp-accounts` (Holy AI) and `feat/lamp-identify` (Quiet Time); no merges.
- Real sign-in waits for the user's Google web client id (`http://localhost:8787`). With it:
  - Quiet Time: put the web id in `LAMP_GOOGLE_CLIENT_ID` (never in `GOOGLE_CLIENT_ID`); set `QT_INTERNAL_KEY` (32+ characters).
  - Holy AI: set `QT_URL`, `QT_INTERNAL_KEY`, `GOOGLE_WEB_CLIENT_ID`.
  - Then sign in for real once.
