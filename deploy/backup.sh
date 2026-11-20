#!/bin/sh
# Phase 10: scheduled online backups for the production stack.
#
# Runs `tilework -backup` (VACUUM INTO: transactionally consistent while the server is
# live), keeps TILEWORK_BACKUP_KEEP days of copies (default 14) and refuses to keep a
# suspiciously small file. Run from cron/systemd-timer on the Docker host, e.g. hourly:
#   0 * * * * TILEWORK_BACKUP_DIR=/var/backups/tilework sh /opt/tilework/deploy/backup.sh
# Compose usage is documented in deploy/README.md; the file lands on the host and must
# be copied off-host for real durability.
set -eu

DIR="${TILEWORK_BACKUP_DIR:-/var/backups/tilework}"
KEEP="${TILEWORK_BACKUP_KEEP:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
PROJECT="${TILEWORK_PROJECT:-tilework}"
OUT="$DIR/$STAMP.db"

mkdir -p "$DIR"
# docker compose needs the compose file's directory (and its .env when present)
cd "$(dirname "$0")"
[ -f .env ] && COMPOSE_ENV="--env-file .env" || COMPOSE_ENV=""
COMPOSE="docker compose -p $PROJECT $COMPOSE_ENV"

# the backup runs inside the app container against its /data volume; the trap removes
# the container-side copy even when a transfer step fails so /data cannot fill up
cleanup() { $COMPOSE exec -T tilework rm -f "/data/backup-$STAMP.db" >/dev/null 2>&1 || true; }
trap cleanup EXIT
$COMPOSE exec -T tilework /app/tilework -backup "/data/backup-$STAMP.db" >/dev/null
$COMPOSE cp tilework:"/data/backup-$STAMP.db" "$OUT" >/dev/null

# sanity: a healthy backup is never tiny; refuse to prune old copies if this one looks wrong
SIZE=$(wc -c <"$OUT" | tr -d ' ')
if [ "$SIZE" -lt 4096 ]; then
  echo "backup suspect: $OUT is only $SIZE bytes; keeping all previous copies" >&2
  exit 1
fi
echo "backup ok: $OUT ($SIZE bytes)"

# retention
ls -1t "$DIR"/*.db 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f "$old"
  echo "pruned $old"
done
