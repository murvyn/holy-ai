#!/bin/sh
# Sends the sermon library (data/videos: transcripts and their search vectors) to the server, where
# Holy AI takes in new ones every 10 minutes. Only what changed travels. Run hourly by
# `sh scripts/sermons-agent.sh start`; safe to run by hand. Settings (.env):
#   SERMON_SYNC_TO=root@your-server:/opt/holyai/data/videos   SERMON_SYNC_KEY=~/.ssh/your_key
set -e
HERE=$(cd "$(dirname "$0")/.." && pwd)
eval "$(grep -E '^SERMON_SYNC_(TO|KEY)=' "$HERE/.env")"
[ -n "$SERMON_SYNC_TO" ] || { echo "SERMON_SYNC_TO is not set in .env"; exit 0; }
KEY=$(eval echo "${SERMON_SYNC_KEY:-~/.ssh/id_ed25519}")
SSH="ssh -i $KEY -o BatchMode=yes -o ConnectTimeout=20"
HOST=${SERMON_SYNC_TO%%:*}
DIR=${SERMON_SYNC_TO#*:}
$SSH "$HOST" "mkdir -p '$DIR'"
rsync -a --include='*.json' --include='*.v256' --exclude='*' -e "$SSH" "$HERE/data/videos/" "$SERMON_SYNC_TO/"
# Holy AI runs as uid 1000 and writes vectors beside each sermon it embeds itself.
$SSH "$HOST" "chown -R 1000:1000 '$DIR'"
echo "$(date '+%Y-%m-%d %H:%M:%S') synced $(ls "$HERE"/data/videos/*.json 2>/dev/null | wc -l | tr -d ' ') sermons to $HOST"
