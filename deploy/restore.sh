#!/usr/bin/env bash
# Restore a backup made by backup.sh into a NEW, empty database (never over the live one), then switch over.
#   restore.sh /var/backups/poshtiban/db-<stamp>.dump /var/backups/poshtiban/docs-<stamp>.tar.gz poshtiban_restore
set -euo pipefail
DUMP="$1"; DOCS_TGZ="$2"; NEW_DB="${3:-poshtiban_restore}"
sudo -u postgres createdb --owner=poshtiban "$NEW_DB"
sudo -u postgres pg_restore --no-owner --role=poshtiban --dbname="$NEW_DB" < "$DUMP"   # root reads the root-only file
mkdir -p /tmp/poshtiban-restore && tar -xzf "$DOCS_TGZ" -C /tmp/poshtiban-restore
echo "Restored database $NEW_DB and the documents folder into /tmp/poshtiban-restore/."
echo "Check them, then point DATABASE_URL at $NEW_DB (or rename), move the documents, and restart: systemctl restart poshtiban-api"
