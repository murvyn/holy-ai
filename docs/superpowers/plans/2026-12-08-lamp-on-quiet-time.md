# Lamp on Quiet Time's stack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lamp's accounts, history and limits move into Quiet Time's NestJS server; Lamp's page becomes a Next.js app; Holy AI keeps only answering.

**Architecture:** Browser → Next.js (`/api/*` rewritten to Quiet Time `/lamp/*`, cookie on the page's own origin) → Quiet Time `lamp` module (Prisma/Postgres) → Holy AI `POST /v1/chat` (Bearer `HOLY_API_KEY`).

**Tech Stack:** NestJS 11, Prisma 6, Jest + supertest (e2e on real Postgres); Next.js (App Router, TypeScript), Tailwind, shadcn/ui, TanStack Query v5; Holy AI on Node 26 `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-08-lamp-on-quiet-time-design.md` (behaviour carried over from `docs/superpowers/specs/2026-12-08-lamp-accounts-history-limits-design.md`).

## Global Constraints

- Limits per rolling 24 h: guest 5 (`LAMP_GUEST_DAILY`), guest IP 20 (`LAMP_GUEST_IP_DAILY`), member 30 (`LAMP_MEMBER_DAILY`).
- A crisis message is answered at any limit and never counted. The crisis rules live only in Holy AI.
- Cookie `lamp`: 32 random bytes base64url; only its SHA-256 stored; `HttpOnly; SameSite=Lax; Path=/; Max-Age=90 days`; `Secure` when `req.secure`. Resent on `GET /lamp/me`; replaced on sign-in.
- Session idle expiry: guest 30 days, member 90 days.
- Google credentials for Lamp are verified against `LAMP_GOOGLE_CLIENT_ID` only, never `GOOGLE_CLIENT_ID`.
- Every read or delete of a chat checks the owner and answers 404 on mismatch.
- The model sees the last 6 stored messages, never history sent by the page. Question ≤ 4000 characters; title = first question, whitespace collapsed, cut to 80.
- A failed answer removes its usage row and the question (and the new thread if it was the first message).
- Page: keeps `web/DESIGN.md` tokens; Hanken Grotesk for interface, Source Serif 4 for Scripture and book quotes; sentence case; no em or en dashes in copy.
- Quiet Time work happens in worktree `/Users/marvin/Documents/code/the-quiet-time-lamp` on branch `feat/lamp` (off `feat/lamp-identify`). The main checkout is never touched.
- Ports: Lamp page 8787 (Google's registered origin), Quiet Time 3000, Holy AI 8790.

## Review Focus

1. **Model takes over 30 s:** Next's rewrite proxy times out at 30 s by default; an answer must still arrive (`experimental.proxyTimeout: 180_000`). Task 5 checks it.
2. **Two tabs ask at once:** the second gets 409, not a second charge (Task 3 test `one question at a time`).
3. **Guest signs in mid-answer:** the chat lands in the account; the answer is saved only if the thread still exists (Task 3 test `answer is not saved to a deleted chat`).
4. **Visitor IP behind the Next proxy:** guest IP cap must count the browser's address, not Next's 127.0.0.1 (Task 3 uses `req.ip` with the existing `trust proxy`; Task 5 checks `x-forwarded-for` reaches Quiet Time).
5. **Holy AI down:** 503 with the question refunded, page shows the error and keeps the typed question (Task 3 test `failed answer is not charged`; Task 6 manual check).

---

### Task 1: Holy AI becomes the answer engine

Branch `feat/answer-engine` off `main` in `/Users/marvin/code/holy-ai`.

**Files:**
- Modify: `src/server.ts` (remove the `/` page route; add `crisisOnly`)
- Modify: `src/main.ts` (default port 8790)
- Delete: `web/index.html` (keep `web/DESIGN.md` until Task 4 copies it, then delete in Task 7)
- Test: `test/server.test.ts`

**Interfaces:**
- Produces: `POST /v1/chat` body `{ messages: Msg[], crisisOnly?: boolean }`. With `crisisOnly: true`: returns the normal crisis `ChatReply` (HTTP 200) when `isCrisis(messages)`, else `{ crisis: false }` (HTTP 200) without calling the model.

- [ ] **Step 1: Write failing tests** in `test/server.test.ts`:
  - `crisisOnly answers a crisis without the model`: post `{ messages: [{ role: 'user', content: 'I want to kill myself' }], crisisOnly: true }` → 200, `body.crisis === true`.
  - `crisisOnly skips an ordinary question`: same with `'Who was David?'` and a `chat` fake that throws if called → 200, body deep-equals `{ crisis: false }`.
  - `GET / is not served`: → 404.
- [ ] **Step 2:** `npm test` → the three fail.
- [ ] **Step 3:** In the `isChat` branch: if `body.crisisOnly === true && !isCrisis(body.messages)` send `{ crisis: false }`; otherwise call `chat` as now. Remove the page route. `PORT` default 8790.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat: Holy AI answers only; crisisOnly check for Lamp`.

### Task 2: Quiet Time: drop the Holy AI hop, add Lamp tables and settings

Worktree `/Users/marvin/Documents/code/the-quiet-time-lamp/server`, `git switch -c feat/lamp` from `feat/lamp-identify`.

**Files:**
- Delete: `src/auth/internal.controller.ts`, `src/auth/internal.controller.spec.ts`, `src/auth/lamp-hook.ts`, `src/auth/lamp-hook.spec.ts`; `IdentifyDto` in `src/auth/dto.ts`; the `forgetInLamp` call in `src/auth/auth.controller.ts`; `InternalController` in `src/auth/auth.module.ts`; `QT_INTERNAL_KEY`, `HOLY_URL`, `HOLY_API_KEY` notes in `.env.example` that describe the old hop.
- Keep: `AuthService.resolveUser`, `TokenVerifier.verify(..., audienceOverride)`.
- Modify: `prisma/schema.prisma`; Create `prisma/migrations/14_lamp/migration.sql` (via `npx prisma migrate dev --name lamp`, then rename the folder to `14_lamp`).
- Modify: `src/common/config.ts`, `.env.example`, `src/prisma/prisma.service.ts` (`truncateAll` adds the four Lamp tables).

**Interfaces:**
- Produces Prisma models (User gets back-relations):
  - `LampSession { id cuid, tokenHash String @unique, userId String?, name String?, createdAt, lastSeen DateTime }`, user relation `onDelete: Cascade`.
  - `LampThread { id uuid, userId String?, sessionId String?, title String, createdAt, updatedAt }`, both relations `onDelete: Cascade`, `@@index([userId, updatedAt])`, `@@index([sessionId, updatedAt])`.
  - `LampMessage { id cuid, threadId, role String, content String, reply Json?, createdAt }`, thread `onDelete: Cascade`, `@@index([threadId, createdAt])`.
  - `LampUsage { id cuid, userId String?, sessionId String?, ip String, at DateTime @default(now()) }`, both relations `onDelete: Cascade`, `@@index([userId, at])`, `@@index([sessionId, at])`, `@@index([ip, at])`.
- Produces config keys: `LAMP_GOOGLE_CLIENT_ID` (default `''`), `HOLY_URL` (default `''`), `HOLY_API_KEY` (default `''`), `LAMP_GUEST_DAILY` (5), `LAMP_GUEST_IP_DAILY` (20), `LAMP_MEMBER_DAILY` (30).

- [ ] **Step 1:** Remove the files and references above. `npm test` and `npx tsc --noEmit` → pass.
- [ ] **Step 2:** Add the models and config; `docker compose up -d`; `npx prisma migrate dev --name lamp`; rename to `14_lamp`; `npx prisma migrate reset --force` applies cleanly.
- [ ] **Step 3:** `npm test` → pass. Commit `feat(lamp): Lamp tables and settings; drop the Holy AI identify hop`.

### Task 3: Quiet Time `lamp` module

**Files:**
- Create: `src/lamp/lamp.module.ts`, `src/lamp/lamp.controller.ts`, `src/lamp/lamp.service.ts`, `src/lamp/lamp-session.guard.ts`, `src/lamp/holy.client.ts`, `src/lamp/dto.ts`
- Modify: `src/app.module.ts` (import `LampModule`)
- Test: `test/lamp.e2e-spec.ts`

**Interfaces:**
- `HolyClient` (injectable): `chat(messages: { role: 'user' | 'assistant'; content: string }[], opts?: { crisisOnly?: boolean }): Promise<HolyReply>` where `HolyReply = { answer: string; verses: unknown[]; sources: unknown[]; covered: boolean; crisis: boolean } | { crisis: false }`. Throws on non-200 or after 170 s.
- `LampSessionGuard`: reads cookie `lamp`, finds a live session (updating `lastSeen`) or creates a guest one and sets the cookie; puts it on `req.lampSession`. Rejects non-GET without `content-type: application/json` with 415.
- Controller `@Public() @Controller('lamp') @UseGuards(LampSessionGuard)`, routes and JSON shapes exactly as Holy AI's `/api/*` today (see `src/lamp.ts` on Holy AI branch `feat/lamp-accounts`):
  - `GET /lamp/me` → `{ kind: 'guest'|'member', name, usage: { used, limit, resetAt: number|null }, memberLimit, googleClientId: string|null }` (first id of `LAMP_GOOGLE_CLIENT_ID`, null when unset). Resends the cookie.
  - `POST /lamp/chat` `{ question, threadId? }` → `{ threadId, reply, usage }`; 400 / 404 / 409 / 429 `{ error, limit, resetAt, signIn }` / 503.
  - `GET /lamp/threads` → `{ threads: { id, title, updatedAt }[] }` (newest first, 100).
  - `GET /lamp/threads/:id` → `{ id, title, messages: { role, content, reply, createdAt }[] }`; `DELETE` → 204.
  - `POST /lamp/auth/google` `{ credential }` → `me` shape; 401 bad credential; 404 when `LAMP_GOOGLE_CLIENT_ID` unset. `@Throttle({ default: { limit: LIMITS.auth, ttl: 60_000 } })`.
  - `POST /lamp/auth/signout` → 204, cookie cleared.
- Times in responses are epoch milliseconds (the page already uses them).
- Busy set is in memory: `// ponytail: one server process; move to a DB lock if Quiet Time runs several`.
- Daily cleanup in `onModuleInit`: delete guest sessions idle 30 days (cascades), run once at start then `setInterval(…, 24h).unref()`.

- [ ] **Step 1: Write failing e2e tests** in `test/lamp.e2e-spec.ts`, same bootstrap as `app.e2e-spec.ts`, with `HolyClient` overridden by a fake (configurable answer, failure, delay; records calls) and the stub verifier. Use `request.agent` to keep cookies. Tests:
  - `a guest gets a session and 5 questions`: `GET /lamp/me` sets `lamp` cookie (HttpOnly, SameSite=Lax); `usage.limit === 5`.
  - `guest limit`: 5 chats 200, 6th 429 with `signIn: true` and `resetAt`.
  - `guest IP cap`: 4 agents × 5 = 20 ok, a fifth agent's first → 429.
  - `crisis at the limit is answered and not counted`: after 5, fake returns `crisis: true` for `crisisOnly` → 200 and `usage.used === 5`; fake was called with `crisisOnly: true`.
  - `history`: chat creates a thread titled from the question; second chat in it sends 3 messages to the fake (`user`, `assistant`, `user`); `GET /lamp/threads/:id` returns 4 messages with `reply` on the assistant one.
  - `another visitor gets 404` for GET and DELETE of that thread.
  - `failed answer is not charged`: fake fails → 503, `usage.used` unchanged, no thread left.
  - `one question at a time`: two concurrent chats on one agent with a slow fake → one 200, one 409.
  - `answer is not saved to a deleted chat`: delete the thread while the slow fake runs → 200, thread stays gone.
  - `sign-in moves a guest's chats and count`: guest asks 2, `POST /lamp/auth/google { credential: 'ama' }` → `kind: 'member'`, `usage.limit === 30`, `usage.used === 2`, threads list has the chat; the old cookie no longer finds a member.
  - `sign-in uses Lamp's client id`: with `LAMP_GOOGLE_CLIENT_ID` unset → 404.
  - `deleting the account deletes Lamp data`: member `DELETE /account` (existing route, JWT) → Lamp threads and sessions for that user gone.
  - `JSON only`: `POST /lamp/chat` with `text/plain` → 415.
- [ ] **Step 2:** `npm run test:e2e -- lamp` → fail (module missing).
- [ ] **Step 3:** Implement the files above. The sign-in path: `verifier.verify('google', credential, lampAudience)` → `auth.resolveUser('google', id.subject, id.email, undefined, id.emailVerified)` → create member session (name = `displayName ?? email`), move guest threads and usage (`sessionId → userId`), delete guest session, set new cookie.
- [ ] **Step 4:** `npm run test:e2e` → all pass (old suite too); `npm test` → pass.
- [ ] **Step 5:** Commit `feat(lamp): Lamp API in Quiet Time: sessions, limits, history, sign-in`.

### Task 4: Lamp page scaffold (Next.js + shadcn + TanStack Query)

**Files:**
- Create: `lamp/` in the Quiet Time worktree via `npx create-next-app@latest lamp --ts --app --tailwind --eslint --src-dir --import-alias "@/*" --use-npm --no-turbopack`; `npx shadcn@latest init`; `npx shadcn@latest add sidebar button dialog textarea tooltip skeleton`; `npm i @tanstack/react-query @phosphor-icons/react`.
- Create: `lamp/next.config.ts` (rewrite + proxy timeout), `lamp/src/app/providers.tsx` (QueryClientProvider), `lamp/src/lib/api.ts`, `lamp/src/lib/queries.ts`, `lamp/src/lib/time.ts`, `lamp/src/lib/time.test.ts`, `lamp/DESIGN.md` (copied from Holy AI `web/DESIGN.md` on `feat/lamp-accounts`, rail section unchanged).
- Modify: `lamp/package.json` scripts: `"dev": "next dev -p 8787"`, `"start": "next start -p 8787"`, `"test": "node --test src/lib"`.

**Interfaces:**
- `next.config.ts`: `rewrites: [{ source: '/api/:path*', destination: \`${process.env.QT_URL ?? 'http://127.0.0.1:3000'}/lamp/:path*\` }]`, `experimental: { proxyTimeout: 180_000 }`.
- `api<T>(method: 'GET'|'POST'|'DELETE', path: string, body?: unknown): Promise<T>`; throws `ApiError { status: number; data: unknown }` on non-2xx.
- `queries.ts`: `useMe()`, `useThreads()`, `useThread(id: string | null)`, `useAsk()` (mutation; on success sets `['me']` usage and invalidates `['threads']`), `useDeleteThread()`, `useSignIn()`, `useSignOut()`. Query keys: `['me']`, `['threads']`, `['thread', id]`.
- `time.ts`: `groupOf(updatedAt: number, now: number): 'Today' | 'Yesterday' | 'Previous 7 days' | 'Older'`, `untilText(resetAt: number, now: number): string` (same wording as Holy AI's `when()`).
- Tokens from `DESIGN.md` go into `globals.css` as the shadcn CSS variables (light and dark); fonts via `next/font/google` (Hanken Grotesk `--font-sans`, Source Serif 4 `--font-serif`).

- [ ] **Step 1:** Write `time.test.ts` (node:test): same day → `Today`; 1 day → `Yesterday`; 3 → `Previous 7 days`; 10 → `Older`.
- [ ] **Step 2:** `npm test` → fail. Implement `time.ts`. → pass.
- [ ] **Step 3:** `npm run build` → succeeds. Commit `feat(lamp): Next.js page scaffold with shadcn and TanStack Query`.

### Task 5: Lamp page: sidebar, account and sign-in

**Files:**
- Create: `lamp/src/components/app-sidebar.tsx`, `lamp/src/components/account.tsx`, `lamp/src/components/google-sign-in.tsx`, `lamp/src/components/delete-chat-dialog.tsx`
- Modify: `lamp/src/app/layout.tsx`, `lamp/src/app/page.tsx`

**Interfaces:**
- Consumes Task 4 hooks.
- `AppSidebar({ current: string | null, onOpen(id: string): void, onNew(): void })`: shadcn `Sidebar` (collapsible offcanvas, the phone sheet comes free). Header: book icon + "Lamp"; "New chat"; "Search chats" input filtering titles case-insensitively. Content: groups by `groupOf`, each row a link `/?c=<id>` with a hover delete button. Empty: "No chats yet" / "Your questions and answers will be kept here." No match: "No matching chats" / "Try another word from the question.". Footer: `<Account />`.
- `Account`: guest → "N of M questions left today" (or "None left until …") + `<GoogleSignIn />`; member → avatar initial, name, quota line, sign-out icon button.
- `GoogleSignIn`: loads `https://accounts.google.com/gsi/client` once, `initialize({ client_id, callback, cancel_on_tap_outside: true, context: 'signin', use_fedcm_for_prompt: true, itp_support: true })`, renders Google's button (pill, `filled_black` in dark, `outline` in light) and calls `prompt()` once per page load for guests. Credential → `useSignIn()`. Errors shown under the button with the same three messages as today.

- [ ] **Step 1:** Build the components. Run Quiet Time (3000), Holy AI (8790), `npm run dev` (8787).
- [ ] **Step 2: Verify in Chrome** at `http://localhost:8787`: sidebar matches the current Lamp sidebar; search filters; the Google button and One Tap appear; sign-in flips to the profile row with "30"; sign-out returns to guest; at 375 px the sidebar is a sheet. Check Quiet Time's log shows the browser IP, not 127.0.0.1, for `/lamp/chat`.
- [ ] **Step 3:** Commit `feat(lamp): sidebar, account and Google sign-in`.

### Task 6: Lamp page: the chat

**Files:**
- Create: `lamp/src/components/chat.tsx`, `lamp/src/components/answer.tsx`, `lamp/src/components/composer.tsx`, `lamp/src/components/limit-card.tsx`
- Modify: `lamp/src/app/page.tsx`

**Interfaces:**
- Port the rendering from Holy AI `web/index.html` on `feat/lamp-accounts`: welcome heading "Ask anything about the Bible", the four starter questions, the composer (24 px radius, "Berean Standard Bible and your books", round send button), question bubble, answer text with verse chips, verses in Source Serif 4, sources, the "Worked for Ns" line, crisis styling, the footer note. Open chat in `?c=` (push on open, `popstate` restores). A late answer never switches the chat being viewed.
- `LimitCard`: above the composer at the limit: reason + reset time; guests also get `<GoogleSignIn />`. The composer stays enabled (crisis path).
- Ask failure: error line under the composer; the typed question stays in the box.

- [ ] **Step 1:** Build the components.
- [ ] **Step 2: Verify in Chrome:** ask a question → answer with verses; reload keeps the chat; open an old chat from the sidebar; 6th guest question shows the limit card with Google's button; a crisis message at the limit is answered; stop Holy AI and ask → error, question kept; an answer taking > 30 s still arrives.
- [ ] **Step 3:** `npm run build` and `npm run lint` → pass. Commit `feat(lamp): chat, answers, limit card`.

### Task 7: Clean up and hand over

**Files:**
- Holy AI: delete `web/DESIGN.md`; update `docs` spec note pointing to the Quiet Time design; `.env`: remove `GOOGLE_WEB_CLIENT_ID`, `QT_URL`, `QT_INTERNAL_KEY`.
- Quiet Time worktree: `server/.env`: remove `QT_INTERNAL_KEY`, set `HOLY_URL=http://127.0.0.1:8790`; `docs/build-log.md` entry (Lamp lives in `lamp/`, API in `server/src/lamp`, ports); root `CLAUDE.md` one line for `lamp/`.

- [ ] **Step 1:** Make the edits; run Holy AI `npm test`, Quiet Time `npm test && npm run test:e2e`, `lamp` `npm test && npm run build` → all pass.
- [ ] **Step 2:** Commit each repo; push both branches; open PRs (Quiet Time `feat/lamp` → `dev`, Holy AI `feat/answer-engine` → `main`); close PR #1 (Holy AI) and #109 (Quiet Time) with a link to the new ones. (Ask the user before pushing and closing.)
