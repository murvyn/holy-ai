#!/bin/sh
# Runs Quiet Time's own AI code (guides, study notes, Ask, with its checks) against the answering
# model in holy-ai/.env (MODEL_URL, HOLY_MODEL, MODEL_KEY: Groq's gpt-oss-120b, say). Writes eval/out/report.md.
# Guides and study notes need a paid tier: they are far over Groq's free 8,000 tokens a minute.
set -e
HOLY=$(cd "$(dirname "$0")/.." && pwd)
QT=${QUIET_TIME:-$HOME/Documents/code/the-quiet-time}
set -a; . "$HOLY/.env"; set +a
cd "$QT/server"
STUDY_PROVIDER=openai \
STUDY_BASE_URL=${MODEL_URL:-http://127.0.0.1:11434/v1} \
STUDY_MODEL=${EVAL_MODEL:-${HOLY_MODEL:-gpt-oss:20b}} \
STUDY_API_KEY=${MODEL_KEY:-ollama} \
exec npx ts-node -T -P tsconfig.json "$HOLY/eval/run.ts"
