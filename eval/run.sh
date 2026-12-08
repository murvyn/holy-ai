#!/bin/sh
# Runs Quiet Time's own AI code against the local Holy AI. Holy AI must be running.
set -e
HOLY=$(cd "$(dirname "$0")/.." && pwd)
QT=${QUIET_TIME:-$HOME/Documents/code/the-quiet-time}
set -a; . "$HOLY/.env"; set +a
cd "$QT/server"
STUDY_PROVIDER=kimi \
MOONSHOT_MODEL=${HOLY_MODEL:-gpt-oss:20b} \
MOONSHOT_BASE_URL=http://127.0.0.1:${PORT:-8787}/v1 \
MOONSHOT_API_KEY=$HOLY_API_KEY \
exec npx ts-node -T -P tsconfig.json "$HOLY/eval/run.ts"
