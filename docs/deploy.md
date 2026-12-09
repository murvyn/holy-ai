# Putting Holy AI on a server

Holy AI is one Node process with no npm dependencies. It needs:

- **A model host** for answers: any OpenAI-compatible API. gpt-oss-120b on Groq or DeepInfra.
  Check one before switching: `npm run check-model` (or `npm run check-model deepinfra`).
- **Ollama** for search embeddings (`nomic-embed-text`, small: a CPU is enough).
- **Quiet Time's `content` folder**, read-only: `grounding/versions/*.json` (BSB, ASV, NHEB, YLT; not in
  git, copy it across) and `kjv/` (in git).
- **A lasting `data` folder**: `books/` (the 131 EPUBs) and the search indexes. Copy your Mac's
  `holy-ai/data` across: building the indexes from scratch embeds every verse and book page, which
  takes hours on a CPU.

## With Docker

```sh
cp .env.example .env          # fill in HOLY_API_KEY, MODEL_URL, HOLY_MODEL, MODEL_KEY
docker compose up -d
docker compose exec ollama ollama pull nomic-embed-text     # once
```

`compose.yaml` mounts `${QT_CONTENT_DIR:-../the-quiet-time/content}` at `/content` and
`${HOLY_DATA:-./data}` at `/data`. The container runs as uid 1000: on Linux, `chown -R 1000 data`.
It publishes port 8790 on the host's loopback only. Quiet Time's server reaches it at
`HOLY_URL=http://127.0.0.1:8790` (or by service name on a shared Docker network). Never expose it
to the internet: `HOLY_API_KEY` is its only lock.

## Then in Quiet Time's server

```sh
HOLY_URL=http://127.0.0.1:8790
HOLY_API_KEY=<the same key>
ASK_ENGINE=holy            # the app's Ask (Claude answers whatever Holy AI can't)
```

For the app's guides, lessons and notes on the same model (no Holy AI in between), set
`STUDY_PROVIDER=openai` with `STUDY_BASE_URL`, `STUDY_MODEL`, `STUDY_API_KEY` (see Quiet Time's
`server/.env.example`).

## Checks

- `GET /health` is 200 once the Bible and books are loaded.
- The start line lists the model and the Bible versions that loaded; a missing version is left out
  with a warning.
- Rejected drafts and model-host waits are logged with their reason.
