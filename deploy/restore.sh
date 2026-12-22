#!/usr/bin/env bash
# Restore a backup made by backup.sh into a NEW, empty database (never over the live one), then switch over.
#   restore.sh /var/backups/poshtiban/db-<stamp>.dump /var/backups/poshtiban/docs-<stamp>.tar.gz poshtiban_restore
# Off-site copies end in .age: set POSHTIBAN_BACKUP_AGE_KEY to the private key file and pass the .age files as they are.
set -euo pipefail
[ $# -ge 2 ] || { echo "usage: restore.sh <db dump> <documents tar.gz> [new database name]" >&2; exit 2; }
DUMP="$1"; DOCS_TGZ="$2"; NEW_DB="${3:-poshtiban_restore}"
umask 077   # the documents are ID photos: nobody else on the server may read them
WORK="$(mktemp -d "${TMPDIR:-/tmp}/poshtiban-restore.XXXXXX")"   # mode 700, a fresh name every time
plain() {   # prints the path of a readable copy: .age files are decrypted into the private folder first
  case "$1" in
    *.age)
      [ -n "${POSHTIBAN_BACKUP_AGE_KEY:-}" ] || { echo "POSHTIBAN_BACKUP_AGE_KEY (private age key file) is needed for $1" >&2; exit 1; }
      age -d -i "$POSHTIBAN_BACKUP_AGE_KEY" -o "$WORK/$(basename "${1%.age}")" "$1"
      echo "$WORK/$(basename "${1%.age}")" ;;
    *) echo "$1" ;;
  esac
}
# decrypted copies (only .age inputs put files directly in $WORK) never stay behind, also when a step fails or the run is interrupted
trap 'rm -f "$WORK"/*.dump "$WORK"/*.tar.gz' EXIT
DUMP_FILE="$(plain "$DUMP")"; DOCS_FILE="$(plain "$DOCS_TGZ")"
sudo -u postgres createdb --owner=poshtiban_owner "$NEW_DB"
sudo -u postgres pg_restore --no-owner --no-acl --role=poshtiban_owner --dbname="$NEW_DB" < "$DUMP_FILE"   # root reads the root-only file
sudo -u postgres psql -q -v ON_ERROR_STOP=1 --dbname="$NEW_DB" < "$(dirname "${BASH_SOURCE[0]}")/db-roles.sql"   # the API's rights
mkdir "$WORK/documents" && tar -xzf "$DOCS_FILE" -C "$WORK/documents"
echo "Restored database $NEW_DB and the documents folder into $WORK/documents/."
echo "Check them, then point DATABASE_URL at $NEW_DB (or rename), move the documents, and restart: systemctl restart poshtiban-api. Delete $WORK afterwards."
