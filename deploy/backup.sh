#!/usr/bin/env bash
# Daily backup of the database and the private documents (guides/launch.md §6). Run as root from cron:
#   15 3 * * * /opt/poshtiban/app/deploy/backup.sh >> /var/log/poshtiban-backup.log 2>&1
# Set POSHTIBAN_OFFSITE (an rsync destination, e.g. backup@other-host:/srv/poshtiban) so the copies also live on another
# machine; the folder is mirrored into <destination>/poshtiban-backups/, so old copies disappear there too. A backup on the same disk is not enough.
set -euo pipefail
DB="${POSHTIBAN_DB:-poshtiban}"
DEST="${POSHTIBAN_BACKUP_DIR:-/var/backups/poshtiban}"
DOCS="${POSHTIBAN_DOCS:-/opt/poshtiban/app/backend/storage/private}"
KEEP_DAYS="${POSHTIBAN_KEEP_DAYS:-14}"
# The privacy texts promise backups are kept at most 14 days.
if ! [[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] || (( 10#$KEEP_DAYS > 14 )); then echo "POSHTIBAN_KEEP_DAYS must be a number up to 14" >&2; exit 1; fi
KEEP_DAYS=$((10#$KEEP_DAYS))   # "015" means 15 to find, so normalise before use
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
umask 077
mkdir -p "$DEST"
# -mmin, not -mtime: -mtime +14 keeps files until they are 15 full days old.
prune() { find "$DEST" \( -name 'db-*.dump' -o -name 'docs-*.tar.gz' \) -mmin +$((KEEP_DAYS * 1440)) -delete; }
mirror() {   # into a fixed subfolder, so --delete can never touch anything else at the destination (e.g. a home folder)
  [ -n "${POSHTIBAN_OFFSITE:-}" ] || return 0
  rsync -a --delete "$DEST/" "${POSHTIBAN_OFFSITE%/}/poshtiban-backups/"   # the other machine keeps exactly the same set
}
# A failed dump must not keep old copies longer: drop this run's partial files, still prune the off-site copy, fail.
failed() { rm -f "$DEST/db-$stamp.dump" "$DEST/docs-$stamp.tar.gz"; mirror || true; echo "$stamp backup FAILED (old copies were still pruned)" >&2; }
prune
trap failed ERR
sudo -u postgres pg_dump --format=custom "$DB" > "$DEST/db-$stamp.dump"   # root writes the file: the folder is root-only
tar -czf "$DEST/docs-$stamp.tar.gz" -C "$(dirname "$DOCS")" "$(basename "$DOCS")"
trap - ERR
mirror
offsite="not set"; [ -z "${POSHTIBAN_OFFSITE:-}" ] || offsite="mirrored to ${POSHTIBAN_OFFSITE%/}/poshtiban-backups/"
echo "$stamp backup ok: $(du -sh "$DEST/db-$stamp.dump" | cut -f1) database, $(du -sh "$DEST/docs-$stamp.tar.gz" | cut -f1) documents; off-site: $offsite"
