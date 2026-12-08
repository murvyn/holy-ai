# Holy AI model address + first comparison: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use `- [ ]`.

**Goal:** An open model running locally behind Holy AI's own address, called by Quiet Time's real
AI code, with results the user can judge.

**Architecture:** Ollama serves the model. `src/server.ts` is Holy AI: an OpenAI-style address with
its own key that forwards to whatever model is configured. The comparison drives Quiet Time's
own `StudyProvider` (Kimi path) at Holy AI, so no Quiet Time file changes.

**Tech Stack:** Node 26 (runs `.ts` directly), `node:test`, no dependencies. Ollama 0.40.

**Spec:** `docs/superpowers/specs/2026-12-08-holy-ai-design.md` (build order steps 1-3)

## Global Constraints
- No Claude anywhere in Holy AI. Open-weight models only; model is a setting.
- Quiet Time repo: read-only in this plan. Its outputs in `content/grounding/notes` are not overwritten.
- No commits unless the user asks (holy-ai is not a git repo yet).

## Review Focus
- Wrong or missing key → 401, nothing forwarded.
- Model host down → 503 with a JSON error (Quiet Time then falls back).
- Streaming request (the Python generator streams) → passed through as it arrives.
- Oversized or non-JSON body → 413 / 400, not a crash.
- Caller names any model → the configured one is used.

---

### Task 1: Ollama ready and measured
- [ ] `brew upgrade ollama`; `ollama --version` shows 0.40.x.
- [ ] Start `OLLAMA_CONTEXT_LENGTH=32768 ollama serve` in the background.
- [ ] `ollama pull gpt-oss:20b` (13.8 GB). `embeddinggemma` waits for the chat.
- [ ] One short request; record `ollama ps` memory and tokens/s from `ollama run --verbose`.

### Task 2: Holy AI model address

**Files:** Create `package.json`, `src/server.ts`, `test/server.test.ts`.

**Interfaces — Produces:** `createServer(cfg: Config): http.Server` and
`type Config = { apiKey: string; modelUrl: string; modelKey?: string; model: string; reasoning: string }`.
Settings from env: `HOLY_API_KEY` (required, refuse to start without), `MODEL_URL`
(default `http://127.0.0.1:11434/v1`), `MODEL_KEY`, `HOLY_MODEL` (default `gpt-oss:20b`),
`HOLY_REASONING` (default `low`), `PORT` (default `8787`).

- [ ] Tests (fake upstream on a random port), all failing first:
  - `GET /health` → 200.
  - `POST /v1/chat/completions` without / with wrong `Authorization: Bearer` → 401, upstream not called.
  - Valid call → upstream gets the body with `model` = configured model, `reasoning_effort`
    = `low` unless the caller set one, `Authorization: Bearer <modelKey>` when set; caller gets
    upstream's status and body.
  - `stream: true` → `text/event-stream` chunks reach the caller.
  - Upstream unreachable → 503 `{ error: { message } }`.
  - Non-JSON body → 400; body over 5 MB → 413; any other path → 404.
- [ ] Implement with `node:http` and `fetch`; key compared with `timingSafeEqual`.
- [ ] `npm test` passes; `npm start` with a real key answers a one-line curl through Ollama.

### Task 3: Comparison through Quiet Time's own code

**Files:** Create `eval/run.ts`, `eval/questions.json`; outputs in `eval/out/` (ignored).

Run `sh eval/run.sh` (it moves into Quiet Time's `server/` for its `ts-node`, `tsconfig.json` and
prompt/grounding paths, and points the Kimi provider at Holy AI).

- [ ] For Psalm 23, Romans 8, 1 Chronicles 25: study notes (`provider.generate` + `verify`), whole-chapter
  guide (`provider.complete(guidePrompt, …, 'guide')` + `parseGuide` + `verifyGuide`, empty history,
  `lean` bundle). Record seconds, tokens, problems, and save the output.
- [ ] Five Ask questions from `questions.json` (`complete(…, 'ask')` + `unreal`), same records.
- [ ] Write `eval/out/report.md`: per item, time, pass/fail, problems, and the text, next to the
  existing Claude / Kimi / hand-written notes for the same chapter.
- [ ] Flag anything over Quiet Time's 180 s timeout.
