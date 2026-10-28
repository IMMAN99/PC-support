#!/usr/bin/env bash
# Daily backup of the database and the private documents (guides/launch.md §6). Run as root from cron:
#   15 3 * * * /opt/poshtiban/app/deploy/backup.sh >> /var/log/poshtiban-backup.log 2>&1
# Then copy /var/backups/poshtiban off the server (another machine or storage); a backup on the same disk is not enough.
set -euo pipefail
DB="${POSHTIBAN_DB:-poshtiban}"
DEST="${POSHTIBAN_BACKUP_DIR:-/var/backups/poshtiban}"
DOCS="${POSHTIBAN_DOCS:-/opt/poshtiban/app/backend/storage/private}"
KEEP_DAYS="${POSHTIBAN_KEEP_DAYS:-14}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
umask 077
mkdir -p "$DEST"
sudo -u postgres pg_dump --format=custom "$DB" > "$DEST/db-$stamp.dump"   # root writes the file: the folder is root-only
tar -czf "$DEST/docs-$stamp.tar.gz" -C "$(dirname "$DOCS")" "$(basename "$DOCS")"
find "$DEST" -name 'db-*.dump' -mtime +"$KEEP_DAYS" -delete
find "$DEST" -name 'docs-*.tar.gz' -mtime +"$KEEP_DAYS" -delete
echo "$stamp backup ok: $(du -sh "$DEST/db-$stamp.dump" | cut -f1) database, $(du -sh "$DEST/docs-$stamp.tar.gz" | cut -f1) documents"
