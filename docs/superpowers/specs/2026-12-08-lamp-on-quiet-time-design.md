# Lamp on Quiet Time's stack (design)

## Why
The user wants Lamp built on the same tools as Quiet Time: a Next.js page with shadcn/ui and TanStack Query, and a NestJS server. Quiet Time's server already has accounts, a database and Google sign-in, so Lamp's user features move there instead of living in a second backend.

## Decided with the user
- **Two servers, no more.** Quiet Time's server (NestJS) does everything for users: sign-in, chat history, limits. Holy AI only answers questions (Bible and book search plus the model). No further splitting.
- Frontend: Next.js + shadcn/ui + TanStack Query.
- Everything Lamp does today stays: guests and members, limits (guest 5, guest IP 20, member 30 per 24 hours), history on the browser for guests and moved into the account on sign-in, the crisis path never blocked, the sidebar after ChatGPT's, Google's button and One Tap.

## Goals
- Same behaviour as the current Lamp (spec `2026-12-08-lamp-accounts-history-limits-design.md`), on the new stack.
- Holy AI shrinks to the answer engine: no accounts, no page, no database.

## Non-goals
Streaming replies, Apple sign-in on the web, deployment, new features.

## Anti-goals
- Login tokens readable by page scripts.
- A person in crisis turned away by a limit.
- Charging a question Lamp failed to answer.
- Reading another person's chats by guessing an id.
- The crisis wording or rules copied into a second place, where they can drift.

## Approaches
1. **Lamp's API in Quiet Time's server, Holy AI answers only (chosen).** One place for accounts and data; account deletion cleans up through the database.
2. Keep Holy AI as Lamp's backend, rewritten in NestJS. Rejected by the user: a second backend with its own accounts.
3. Everything, AI included, in Quiet Time's server. Rejected: the library is heavy (131 books in memory) and must sit next to the model, which may be on a different machine.

## Design

### Where things live
- **Lamp page:** new folder `lamp/` in the Quiet Time repo, next to `server/` and `site/`. Next.js App Router, TypeScript, shadcn/ui, TanStack Query. *(my call: it ships with its backend)*
- **Lamp API:** new `lamp` module in Quiet Time's server.
- **Answers:** Holy AI's existing key-protected `POST /v1/chat`.

### Quiet Time server: `lamp` module
- **Tables (Prisma):** `LampSession` (token hash, optional userId, lastSeen), `LampThread` (owner: userId or sessionId, title, timestamps), `LampMessage` (thread, role, content, reply JSON), `LampUsage` (owner, ip, at). User-owned rows cascade on user delete.
- **Endpoints**, all `@Public()` for the JWT guard and checked by a Lamp session guard instead:
  `GET /lamp/me`, `POST /lamp/chat`, `GET /lamp/threads`, `GET|DELETE /lamp/threads/:id`, `POST /lamp/auth/google`, `POST /lamp/auth/signout`. Same shapes and rules as Holy AI's `/api/*` today.
- **Session:** HttpOnly cookie, SameSite=Lax, sha256 stored, 90 days, resent on `/lamp/me`, replaced on sign-in.
- **Sign-in:** verify the Google credential against `LAMP_GOOGLE_CLIENT_ID` only (the `audienceOverride` already on branch `feat/lamp-identify`), then `resolveUser` (also on that branch). Move the guest's threads and usage into the account. Throttle 10 a minute per IP.
- **Chat:** check limits; send the last 6 stored messages to Holy AI `/v1/chat` with `HOLY_API_KEY`; save the reply; remove the usage row if Holy AI fails; one question at a time per session (409).
- **Crisis at the limit:** call Holy AI with `crisisOnly: true`. Holy AI answers with its help reply if the message is a crisis, or `{ crisis: false }` without running the model. The rules stay only in Holy AI.
- **Cleanup:** idle guests (30 days) deleted daily.

### Holy AI
- Delete `src/lamp.ts`, `src/store.ts`, `web/`, the `/api/*` and `/` routes, and the Google and Quiet Time settings.
- Add `crisisOnly` to `POST /v1/chat`.
- Move to port 8790. *(my call: the Lamp page takes 8787, the origin already registered with Google)*

### Lamp page
- shadcn `Sidebar` (it gives the phone drawer): New chat, Search chats, chats grouped by day, delete dialog, questions left, Google button for guests, avatar row for members. Chat area, composer, starters and limit card as now.
- Keeps `web/DESIGN.md`: tokens, Hanken Grotesk for the interface, Source Serif 4 for Scripture and book quotes.
- TanStack Query for `me`, the thread list and a thread; a mutation for asking.
- Open chat in the URL (`?c=`).
- `/api/*` is rewritten by Next.js to Quiet Time's `/lamp/*`, so the cookie stays on the page's own address.

### What happens to the open work
- Holy AI PR #1: replaced by the trimmed Holy AI.
- Quiet Time PR #109: `resolveUser` and `audienceOverride` are kept; `/internal/identify` and the Holy AI delete hook are removed, since nothing needs them.

## Left to the builder
Exact Prisma field names, file layout inside `lamp/`, test setup for the page, how the daily cleanup is scheduled.
