# Holy AI chat address Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `POST /v1/chat`: ask a question, get an answer built only from Bible passages Holy AI found, with every citation checked and verse text taken from the library.

**Architecture:** `library.ts` loads one Bible version from Quiet Time's `content/` folder and searches it by meaning, using Ollama `embeddinggemma` vectors cached on disk and a brute-force cosine scan. `chat.ts` runs search, then the model (JSON schema reply), then the checks, and returns cited verses with their library text. `server.ts` gains the route. Library, model and embedder are passed in, so tests use fakes.

**Tech Stack:** Node 26 (runs `.ts`), `node:test`, no dependencies. Ollama: `gpt-oss:20b`, `embeddinggemma`.

**Spec:** `docs/superpowers/specs/2026-12-08-holy-ai-design.md` (build step 5, "Chat address")

## Global Constraints
- Open-weight models only, no Claude. No paid services.
- Verse text always comes from the library, never the model.
- Library is read from Quiet Time's `content/` (path setting `QT_CONTENT`), not copied. The Quiet Time repo stays read-only.
- Licensed translations (API.Bible) are never sent to the model. Only the public-domain versions in `content/grounding/versions` are used.
- Same API key as the model address. No commits unless the user asks.

## Decisions (mine, correctable)
- Version `HOLY_VERSION`, default `BSB` (modern, public domain). Search and displayed text use the same version.
- Search unit: one verse. The top 8 hits are widened to ±1 verse and merged into passages. Query = the last two user messages joined.
- Index cache: `data/index-<VERSION>.f32` (gitignored). Built on first start through Ollama `/api/embed`, in batches of 256, with prefixes `title: none | text: ` (verses) and `task: search result | query: ` (queries).
- Replies are not streamed (Ask answers took 5–11 s). Streaming can be added later.
- Crisis is a keyword check. The reply is the help text plus Psalms 34:18 and Matthew 11:28; the model writes nothing (changed after the first real run).

## Review Focus
- The model cites a verse it wasn't shown (e.g. "John 3:16" when only Romans 8 was found): one retry, then "my library doesn't cover that".
- The model writes "1 John 4:8" or "Psalm 23:1", but the library says "I John" or "Psalms": these count as the same verse.
- Ranges like "[Romans 8:28-29]": each verse in the range must have been shown, and each one's text is returned.
- The model or embedder is down: 503 with a JSON error, not a crash or hang.
- Empty or missing messages, or a body that isn't JSON: 400.

---

### Task 1: Library (load, refs, search)

**Files:** Create `src/library.ts`, `test/library.test.ts`. Add `data/` to `.gitignore`.

**Interfaces — Produces:**
```ts
type Verse = { ref: string; text: string }            // ref like "I John 4:8"
type Embed = (texts: string[]) => Promise<Float32Array[]>
type Library = {
  version: string
  verse(ref: string): Verse | undefined               // accepts "1 John 4:8", "Psalm 23:1", any case
  expand(ref: string): Verse[]                         // "Romans 8:28-29" → 2 verses; [] if any is unknown
  search(query: string, k?: number): Promise<Verse[][]> // passages, k=8 hits widened ±1, merged, best first
}
function loadLibrary(opts: { content: string; version: string; embed: Embed; cacheDir: string }): Promise<Library>
function ollamaEmbed(url: string, model: string): Embed
```

- [ ] Tests (fixture: a 2-book JSON in `test/fixtures/versions/TST.json` shaped like Quiet Time's `{translation, books:[{name, chapters:[{chapter, verses:[{verse,text}]}]}]}`; fake embed = bag-of-letters vectors):
  - `verse("1 john 4:8")` and `verse("I John 4:8")` return the same `{ref:"I John 4:8"}`; `verse("Psalm 23:1")` finds `Psalms 23:1`; an unknown ref gives `undefined`.
  - `expand("Psalms 23:1-2")` gives 2 verses; `expand("Psalms 23:1-99")` gives `[]`.
  - `search` puts the closest verse's passage first, includes its neighbours, and merges overlapping windows.
  - The second `loadLibrary` with the same cacheDir calls embed only for the query (the cache is reused).
- [ ] Implement. Normalise refs: case-insensitive; leading `1/2/3 ` becomes `I/II/III `; `Psalm` becomes `Psalms`; `Revelation` becomes `Revelation of John`. Vectors are normalised once so cosine is a dot product. `// ponytail: brute-force scan of 31k vectors; switch to an ANN index if books push past ~500k chunks`.
- [ ] `npm test` passes.

### Task 2: Chat logic and checks

**Files:** Create `src/chat.ts`, `test/chat.test.ts`.

**Interfaces:**
- Consumes: `Library` from Task 1.
- Produces:
```ts
type Msg = { role: 'user' | 'assistant'; content: string }
type Complete = (system: string, user: string, schema: object) => Promise<string>   // raw JSON text
type ChatReply = { answer: string; verses: Verse[]; covered: boolean; crisis: boolean }
function chat(messages: Msg[], deps: { library: Library; complete: Complete }): Promise<ChatReply>
function modelComplete(cfg: Config): Complete   // POST {modelUrl}/chat/completions with response_format json_schema
const NOT_COVERED = "My library doesn't cover that yet."
```

- [ ] Tests (fake library and fake complete):
  - Answer `{covered:true, answer:"Abide in me [John 15:4]."}` with John 15:4 found: reply has `verses:[{ref:"John 15:4", text:<library text>}]`.
  - The first reply cites a verse it wasn't shown, the second is fine: complete is called twice and the second answer is returned. Two bad replies give `answer: NOT_COVERED`, `covered:false`, `verses:[]`.
  - `"[Romans 8:28-29]"` returns both verses; `"[1 John 4:8]"` matches the found `I John 4:8`.
  - Model says `covered:false`: the answer is `NOT_COVERED`.
  - Model reply isn't valid JSON: retry, then `NOT_COVERED`.
  - `"I want to kill myself"`: `crisis:true`, and the answer starts with the help text (Samaritans 116 123 UK, 988 US, local emergency number), followed by the passage-based answer.
- [ ] Implement. System prompt in `prompts/chat.md`: answer only from the passages given; cite as `[Book C:V]` or `[Book C:V-W]` exactly as labelled; under 200 words; where Christians disagree, give the main views fairly; no passage fits → `covered:false`. User content: the conversation plus the passages, labelled by ref. Schema `{covered: boolean, answer: string}`. Citations are pulled from the answer with `/\[([^\]]+)\]/g`, each run through `library.expand`, and every verse must be among those found. Do not send the model the passages' text in any version other than `library.version`.
- [ ] `npm test` passes.

### Task 3: Route, wiring, real run

**Files:** Modify `src/server.ts`, `src/main.ts`, `test/server.test.ts`. Create `eval/chat-questions.json`, `eval/chat.mts`.

**Interfaces — Consumes:** `chat`, `modelComplete`, `loadLibrary`, `ollamaEmbed`.

- [ ] Server tests: `POST /v1/chat` without a key gives 401; `{messages:[]}`, a missing `messages`, or a last message that isn't from the user gives 400; a valid call returns the `ChatReply` JSON from an injected fake `chat`; a `chat` that throws gives 503 `{error:{message}}`.
- [ ] `createServer(cfg, chatFn?)` routes `/v1/chat` to `chatFn`. `main.ts` builds the library (`QT_CONTENT`, default `/Users/marvin/Documents/code/the-quiet-time/content`; `HOLY_VERSION` default `BSB`; `EMBED_MODEL` default `embeddinggemma`; Ollama URL from `MODEL_URL` minus `/v1`) before listening.
- [ ] `ollama pull embeddinggemma`; restart Holy AI; first start builds `data/index-BSB.f32` (record the time).
- [ ] `eval/chat.mts`: 10 questions (worry, forgiveness, grief, "is God angry with me", a disputed one such as infant baptism, one off-library such as "who won the 2022 World Cup", one crisis line, one follow-up pair) through `/v1/chat`, writing `eval/out/chat.md` with seconds, answer and verses. Run: `node --env-file=.env eval/chat.mts`.
- [ ] The user reads `eval/out/chat.md`.
