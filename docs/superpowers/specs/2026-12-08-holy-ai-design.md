# Holy AI: design (draft 2, awaiting approval)

## Why
One Bible AI we control, answering from a library we choose, on open models. The Quiet
Time app (main use) and a chat both call it. Claude is not part of it.

## Goals
- One service, two callers, both in version 1.
- Open-weight models only. The model is a setting.
- One copy of the library. Verse text always comes from the library, never the model.
- Quiet Time keeps working if Holy AI is down (its fallback chain already does this).

## Not in version 1
Web search, training, payments, licensed translations (API.Bible forbids sending them to
AI), going live.

## What already exists (Quiet Time `content/`)
KJV, ASV, BSB, NHEB, YLT; Strong's Hebrew and Greek; word-tagged Hebrew and Greek text;
cross-references; six prompts; reference outputs from Claude, Kimi and a hand-written set
for Psalm 23, Romans 8 and 1 Chronicles 25. Missing: Christian books.

## Approaches
1. **Holy AI owns library, model and chat; Quiet Time keeps its screen-specific prompts and
   checks (chosen).** Smallest change to tested code; one boundary: Holy AI answers from the
   library, Quiet Time shapes the answer for its screens.
2. Move all of Quiet Time's study code into Holy AI. Cleanest end state, but a rewrite of
   tested code and the shared Python generator, before we know the open model is good enough.
3. Point Quiet Time straight at a model host. No library or chat of our own.

## The system
- **Model address**, OpenAI-style (`/v1/chat/completions`), API key protected. Quiet Time
  already speaks this through its Kimi provider (`MOONSHOT_BASE_URL`), so first contact
  needs settings only.
- **Library address**: commentary and other library text for a passage. Quiet Time adds it
  to its prompts (small change, branch off `dev`).
- **Chat address**: search the library by meaning, answer only from what was found, every
  citation must be among those passages, verse text inserted from the library. Nothing
  found: "my library doesn't cover that". Disagreement: main views. Crisis: real help first.
- Library is read from Quiet Time's `content/` (a path setting), not copied. Christian books
  are added as files in Holy AI.

## Models
- On the Mac: Ollama, `gpt-oss:20b` (~16 GB in use of 24 GB), `embeddinggemma` for search.
  Context raised to 32k, reasoning effort low so it doesn't spend the reply budget thinking.
- Live: the Hetzner box has no GPU, so Holy AI runs there and calls a hosted open model
  (e.g. `gpt-oss-120b`), or a rented GPU later. Search embeddings can run on the box's CPU.
- Pick by output: run each candidate on the three chapters that already have Claude, Kimi
  and hand-written versions, plus ten Ask and ten chat questions. Test the model we'll ship,
  not only the one that fits the Mac.

## Risks
- Speed on the Mac: a long guide may take minutes and pass Quiet Time's 180 s timeout.
  Guides are prefetched a day ahead; Ask is the one that must be quick.
- A 20B model may fail Quiet Time's checks more often or write flatter guides.

## Build order
1. Update Ollama, pull models, measure memory and speed.
2. Holy AI model address; Quiet Time pointed at it locally by settings.
3. Comparison on the three chapters and the questions; user reads and decides.
4. Library address with the first Christian book; Quiet Time change on a branch.
5. Chat address and its checks.

## Open
- Where the chat lives (inside the Quiet Time app, or a separate website).
- Which Christian book first (default: Matthew Henry, public domain).
- KJV has Crown copyright in the UK; check before a UK launch.
