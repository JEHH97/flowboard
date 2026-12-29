#!/bin/sh
# Usage: DATABASE_URL=postgres://... scripts/backup.sh [output.dump]
set -eu
OUT="${1:-flowboard-backup-$(date +%F-%H%M).dump}"
: "${DATABASE_URL:?DATABASE_URL is required}"
pg_dump "$DATABASE_URL" -Fc -f "$OUT"
pg_restore --list "$OUT" >/dev/null
echo "Backup verified: $OUT"
ls -lh "$OUT"
