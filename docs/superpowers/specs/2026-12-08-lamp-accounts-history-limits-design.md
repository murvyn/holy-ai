# Lamp: accounts, chat history and limits (design)

## Why
Lamp is going from a page on the developer's Mac to something other people use. Anyone should be able to try it without signing up. Signing in gives more questions and keeps chats on every device. Everyone has a limit, because every question runs the model and will cost money once a hosted model is used.

## Decided with the user
- **Accounts are Quiet Time accounts.** Same Google (later Apple) sign-in as the Quiet Time app; one person, one account across both.
- **Holy AI signs in on the page's behalf** (approach 2 below).
- **Limits:** guests 5 questions per 24 hours, also capped at 20 per 24 hours per internet connection (IP) across all guests on it; signed-in people 30 per 24 hours across all their devices.
- **Guest history:** kept on that browser; moved into the account when the guest signs in.

## Goals
- A guest can ask, see past chats on that browser, and sign in without losing them.
- A signed-in person sees the same history on any device, can delete a chat, and can sign out.
- Limits hold for every way in: clearing cookies resets a guest's own count, not the IP cap.
- Deleting a Quiet Time account deletes that person's Lamp chats.

## Non-goals (this round)
Apple sign-in on the web (needs a real https domain; comes with one), email or password accounts, paid plans, sharing or editing chats, streaming replies, an admin page.

## Anti-goals
- A login token readable by page scripts, or Holy AI holding Quiet Time's `JWT_SECRET` (it can forge any Quiet Time login).
- A person in crisis turned away by a limit.
- Charging a question when Lamp fails to answer it.
- One person reading another's chats by guessing an id.

## Constraints
- No paid services. No new runtime dependencies in Holy AI: `node:sqlite`, `node:crypto`, `node:http`.
- Quiet Time changes go on a branch off `dev`, in a separate git worktree; the user's current branch (`chore/android-version-6`) is not touched.
- The key-protected `/v1/chat` and `/v1/chat/completions` stay as they are, for Quiet Time's server.
- The page keeps `web/DESIGN.md` (references, tokens, the serif-for-sources rule).

## Approaches
1. **Browser signs in at Quiet Time, sends Quiet Time's token to Holy AI.** Holy AI would need `JWT_SECRET` to verify it, and the token would live in page storage. Rejected (anti-goals).
2. **Holy AI as the go-between (chosen).** The page gets a Google credential and posts it to Holy AI. Holy AI asks Quiet Time, server to server, who it is; Quiet Time verifies it with its existing `TokenVerifier` and account-linking rules and returns the user. Holy AI keeps its own session; the page holds only an HttpOnly cookie.
3. **Lamp's own Google accounts.** Rejected by the user: two accounts per person, two places to delete data.

## Design

### Sessions
- Cookie `lamp` = 32 random bytes, base64url. `HttpOnly; SameSite=Lax; Path=/; Max-Age=90 days`, plus `Secure` when the request came over https (`X-Forwarded-Proto` when `TRUST_PROXY=1`). The database stores only its SHA-256, so a leaked database hands out no sessions.
- A request without a valid cookie gets a new guest session.
- Signing in replaces the cookie with a new one (no session fixation). Signing out deletes the session; the next request is a new guest.
- Every state-changing `/api` call must be `POST`/`DELETE` with `content-type: application/json`; with `SameSite=Lax` that blocks cross-site requests.
- The client IP is the socket address, or the first `X-Forwarded-For` entry only when `TRUST_PROXY=1` (behind Traefik). Without that setting the header is ignored, so nobody can fake an IP to dodge the guest cap.

### Sign-in
1. The page shows Google's own button (Google Identity Services, client id from `GOOGLE_WEB_CLIENT_ID`, served to the page by `GET /api/me`).
2. Google gives the page a credential (an ID token). The page posts it to `POST /api/auth/google`.
3. Holy AI calls Quiet Time `POST /internal/identify` with `{ provider: 'google', identityToken }` and `Authorization: Bearer <QT_INTERNAL_KEY>`.
4. Quiet Time verifies the token (issuer, audience list, signature), finds, links or creates the user by the same rules as app sign-in, and returns `{ id, displayName, email }`. It issues no app tokens.
5. Sign-in attempts are throttled by Holy AI per visitor IP (10 a minute). Quiet Time's own per-IP sign-in throttle must not apply to `/internal/identify`, because every call reaches it from Holy AI's one address; the internal key guards that endpoint instead.
6. Holy AI makes a member session for that user id and moves the guest's chats and today's usage into the account (`adopt`). Guest questions already asked count toward the 30.

### Limits
- One row per accepted question: `usage(subject, ip, at)`, where subject is `user:<id>` or `guest:<session>`.
- Before a question runs: count rows in the last 24 hours for the subject (5 guest, 30 member), and for guests also for the IP across guest rows (20). Over: `429 { error, limit, resetAt, signIn: true|false }`; `resetAt` is when the oldest counted row turns 24 hours old.
- A crisis message is answered **before** the limit check and is never counted.
- If the answer fails (the model is down, a 503), the usage row is removed.
- One question at a time per session: a second while one is running gets `409`.
- Numbers come from settings: `LAMP_GUEST_DAILY=5`, `LAMP_GUEST_IP_DAILY=20`, `LAMP_MEMBER_DAILY=30`.

### History
- `threads(id uuid, owner, title, created_at, updated_at)`. The owner is `user:<id>` or `guest:<session>`, and the title is the first question cut to 80 characters.
- `messages(id, thread_id, role, content, reply_json, created_at)`. `reply_json` holds verses, sources, covered and crisis, so a reopened chat renders exactly as it did.
- The conversation sent to the model comes from the stored thread (the last 6 messages), never from the page, so a page cannot invent earlier turns.
- Every read and delete checks the owner and answers `404` when it doesn't match (no hint that the id exists).
- Guest sessions unused for 30 days are deleted with their chats and usage. This runs at start-up and then daily.

### Endpoints (cookie-authenticated, under `/api`)
| Method | Path | Does |
|---|---|---|
| GET | `/api/me` | Guest or member (name), questions used and limit, reset time, Google client id |
| POST | `/api/chat` | `{ threadId?, question }` → `{ threadId, reply, usage }`; creates the thread if none |
| GET | `/api/threads` | The owner's last 100 threads, newest first: id, title, updated_at |
| GET | `/api/threads/:id` | That thread's messages |
| DELETE | `/api/threads/:id` | Deletes it |
| POST | `/api/auth/google` | `{ credential }` → signs in (above) |
| POST | `/api/auth/signout` | Ends the session |
| DELETE | `/internal/users/:id` | Bearer `HOLY_API_KEY`; called by Quiet Time when an account is deleted; removes the user's sessions, threads and usage |

Store: `data/lamp.db` (gitignored), WAL mode, one process.

The key-protected `/v1/chat` and `/v1/chat/completions` are unchanged: no history, no Lamp limits (Quiet Time keeps its own).

Holy AI settings: `QT_URL`, `QT_INTERNAL_KEY`, `GOOGLE_WEB_CLIENT_ID`, `TRUST_PROXY`, `LAMP_GUEST_DAILY`, `LAMP_GUEST_IP_DAILY`, `LAMP_MEMBER_DAILY`. If `QT_URL` or `GOOGLE_WEB_CLIENT_ID` is missing, Lamp runs guest-only and hides the sign-in button.

### Quiet Time changes (branch off `dev`, own worktree)
1. `AuthService`: split `signIn` into `resolveUser` (find, link or create; the existing rules) and `issue`. `signInWithProvider` behaves exactly as now.
2. `POST /internal/identify`, guarded by `QT_INTERNAL_KEY` (constant-time compare) and skipped by the per-IP throttler (see Sign-in, step 5). It calls `TokenVerifier.verify` and then `resolveUser`, and returns `{ id, displayName, email }`.
3. `DELETE /account`: after deleting the user, call Holy AI `DELETE /internal/users/:id`. This is best effort; a failure is logged, and the operator can repeat it.
4. Configuration: put the website's Google client id in its own `LAMP_GOOGLE_CLIENT_ID`, which only `/internal/identify` accepts. It must never go into the app's `GOOGLE_CLIENT_ID`, or a credential handed to the Lamp page could be exchanged at `/auth/google` for a full app session (found in the final review). Also set `QT_INTERNAL_KEY`, `HOLY_URL` and `HOLY_API_KEY`.

### The page
- A left rail, after the Perplexity analysis: "New chat", history grouped Today / Yesterday / Previous 7 days / Older, then the usage line ("3 of 5 left today") and the Google button or the person's name with "Sign out". On phones the rail is a drawer opened from the top bar.
- The open chat is in the URL (`/?c=<threadId>`), so reload and back work.
- At the limit, the composer is replaced inline by the reason and the time it resets. Guests also get the sign-in button.
- The key dialog is removed.

## Calls made after the builder check (mine, correctable)
- Sign-in throttling moves to Holy AI, per visitor IP; Quiet Time's internal endpoint skips its per-IP throttle.
- `X-Forwarded-For` is trusted only with `TRUST_PROXY=1`.
- Account deletion also ends that person's Lamp sessions.
- Key-protected endpoints keep no history and have no Lamp limits.
- Without Quiet Time settings, Lamp still runs, guests only.

## Left to the builder
Exact markup within `web/DESIGN.md`, wording of error states, how often cleanup runs, and the shape of test fakes.

## Needs the user (one-time)
Create a Google OAuth **web** client id in Quiet Time's Google Cloud project, with authorised JavaScript origin `http://localhost:8787` (later the real domain). It goes in Quiet Time's `LAMP_GOOGLE_CLIENT_ID` and Holy AI's `GOOGLE_WEB_CLIENT_ID`, not in `GOOGLE_CLIENT_ID`.
