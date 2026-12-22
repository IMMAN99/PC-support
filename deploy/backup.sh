#!/usr/bin/env bash
# Daily backup of the database and the private documents (guides/launch.md §6). Run as root from cron:
#   15 3 * * * /opt/poshtiban/app/deploy/backup.sh >> /var/log/poshtiban-backup.log 2>&1
# Set POSHTIBAN_OFFSITE (an rsync destination, e.g. backup@other-host:/srv/poshtiban) so the copies also live on another
# machine; the folder is mirrored into <destination>/poshtiban-backups/, so old copies disappear there too. A backup on the same disk is not enough.
# Only age-encrypted copies (*.age, made in $DEST/offsite/) leave the server: set POSHTIBAN_BACKUP_AGE_RECIPIENT to a public age key
# (age1...); the private key stays off the server. Without the recipient (or without `age`) nothing is sent and the script exits non-zero.
# Optional POSHTIBAN_BACKUP_PING: an address called only after a run where everything worked; the monitor behind it alerts when the call stops.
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
prune() { find "$DEST" \( -name 'db-*.dump' -o -name 'docs-*.tar.gz' -o -name 'db-*.dump.age' -o -name 'docs-*.tar.gz.age' \) -mmin +$((KEEP_DAYS * 1440)) -delete \
  || { echo "$stamp pruning old backups FAILED: copies older than $KEEP_DAYS days may remain; fix the cause (the privacy texts promise at most 14 days)" >&2; return 1; }; }
mirror() {   # encrypted copies only, from a fixed subfolder, so --delete can never touch anything else at the destination (e.g. a home folder)
  [ -n "${POSHTIBAN_OFFSITE:-}" ] || return 0
  if [ -z "${POSHTIBAN_BACKUP_AGE_RECIPIENT:-}" ] || ! command -v age >/dev/null 2>&1; then
    echo "off-site copy SKIPPED: set POSHTIBAN_BACKUP_AGE_RECIPIENT (public age key) and install age; plaintext is never sent" >&2
    return 1
  fi
  mkdir -p "$DEST/offsite"
  local f out
  rm -f "$DEST"/offsite/*.tmp   # leftovers of an interrupted run
  for f in "$DEST"/db-*.dump "$DEST"/docs-*.tar.gz; do
    [ -e "$f" ] || continue
    out="$DEST/offsite/$(basename "$f").age"
    # the copy keeps the original's date, so the 14-day limit counts from the backup, not from the encryption
    # written under a temporary name and renamed only when age succeeded, so a failed or killed run never leaves a half file that counts as done
    if [ ! -e "$out" ]; then
      if ! { age -r "$POSHTIBAN_BACKUP_AGE_RECIPIENT" -o "$out.tmp" "$f" && touch -r "$f" "$out.tmp" && mv "$out.tmp" "$out"; }; then
        rm -f "$out.tmp"; echo "off-site copy SKIPPED: encrypting $f failed" >&2; return 1
      fi
    fi
  done
  prune || return 1
  rsync -a --delete "$DEST/offsite/" "${POSHTIBAN_OFFSITE%/}/poshtiban-backups/"   # the other machine keeps exactly the same set
}
# Old copies are pruned only after this run's dump and archive both exist and read back (audit F-07): a failing run must never
# leave fewer backups than it found. On any failure: drop this run's partial files, say so, exit non-zero (a failed cron/timer run is the alert).
failed() { rm -f "$DEST/db-$stamp.dump" "$DEST/docs-$stamp.tar.gz"; echo "$stamp backup FAILED: no new backup was made, old copies were kept" >&2; exit 1; }
trap failed ERR
sudo -u postgres pg_dump --format=custom "$DB" > "$DEST/db-$stamp.dump"   # root writes the file: the folder is root-only
[ -s "$DEST/db-$stamp.dump" ]
tar -czf "$DEST/docs-$stamp.tar.gz" -C "$(dirname "$DOCS")" "$(basename "$DOCS")"
tar -tzf "$DEST/docs-$stamp.tar.gz" > /dev/null   # the archive reads back
trap - ERR
prune_status=0
prune || prune_status=1   # the new backup is complete; say so, and still try the mirror
mirror_status=0
mirror || mirror_status=$?   # the local backup is complete either way; a failed mirror only changes the exit status
offsite="not set"; [ -z "${POSHTIBAN_OFFSITE:-}" ] || offsite="mirrored (encrypted) to ${POSHTIBAN_OFFSITE%/}/poshtiban-backups/"
[ "$mirror_status" -eq 0 ] || offsite="FAILED or skipped (see above)"
echo "$stamp backup ok: $(du -sh "$DEST/db-$stamp.dump" | cut -f1) database, $(du -sh "$DEST/docs-$stamp.tar.gz" | cut -f1) documents; off-site: $offsite"
[ "$prune_status" -eq 0 ] || exit 1
[ "$mirror_status" -eq 0 ] || exit "$mirror_status"
[ -z "${POSHTIBAN_BACKUP_PING:-}" ] || curl -fsS -m 20 --retry 3 -o /dev/null "$POSHTIBAN_BACKUP_PING" \
  || echo "the backup is fine, but the backup monitor could not be reached" >&2
