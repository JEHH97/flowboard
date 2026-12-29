#!/bin/sh
# Usage: DATABASE_URL=postgres://... scripts/restore.sh backup.dump
# Restores into the target database (clean + if-exists). Take a fresh
# backup of the target first if it contains anything you still need.
set -eu
FILE="${1:?backup file is required}"
: "${DATABASE_URL:?DATABASE_URL is required}"
pg_restore --list "$FILE" >/dev/null
pg_restore --clean --if-exists --no-owner --dbname "$DATABASE_URL" "$FILE"
echo "Restore complete from $FILE"
