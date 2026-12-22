#!/usr/bin/env bash
# Real restore check (audit F-07): dump a migrated database with pg_dump, run deploy/restore.sh into a NEW database, compare row counts.
# Usage: PGHOST=.. PGPORT=.. PGUSER=.. PGPASSWORD=.. ci_restore_check.sh <source database>
# Only `sudo -u postgres` is stubbed (a CI runner has no postgres OS user); pg_dump, createdb and pg_restore are the real tools.
set -euo pipefail
SRC="${1:?usage: ci_restore_check.sh <source database>}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NEW="restore_check_$$"
W="$(mktemp -d)"; mkdir "$W/bin"
cleanup() { dropdb --if-exists "$NEW" 2>/dev/null || true; rm -rf "$W"; }
trap cleanup EXIT
printf '#!/bin/sh\nshift 2\nexec "$@"\n' > "$W/bin/sudo"; chmod +x "$W/bin/sudo"   # drops "-u postgres"
for role in poshtiban poshtiban_owner; do
  psql -qAt -d "$SRC" -c "SELECT 1 FROM pg_roles WHERE rolname = '$role'" | grep -q 1 || psql -q -d "$SRC" -c "CREATE ROLE $role"
done
psql -q -d "$SRC" -c "INSERT INTO audit_log (id, action, details) SELECT 'restore-check-' || g, 'restore.check', '{}' FROM generate_series(1, 3) g"
pg_dump --format=custom "$SRC" > "$W/db.dump"
mkdir -p "$W/private" && echo doc > "$W/private/a.bin" && tar -czf "$W/docs.tar.gz" -C "$W" private
PATH="$W/bin:$PATH" TMPDIR="$W" bash "$ROOT/deploy/restore.sh" "$W/db.dump" "$W/docs.tar.gz" "$NEW"
for t in audit_log '"user"' service_request technician_document; do
  a="$(psql -qAt -d "$SRC" -c "SELECT count(*) FROM $t")"; b="$(psql -qAt -d "$NEW" -c "SELECT count(*) FROM $t")"
  [ "$a" = "$b" ] || { echo "row count differs in $t: source $a, restored $b" >&2; exit 1; }
  echo "$t: $a rows restored"
done
[ "$(psql -qAt -d "$NEW" -c "SELECT count(*) FROM audit_log WHERE action = 'restore.check'")" -ge 3 ] || { echo "seeded rows missing after restore" >&2; exit 1; }
# the API's user reads and adds rows, and can neither touch old lines nor the protection itself
api() { psql -qAt -v ON_ERROR_STOP=1 -d "$NEW" -c "SET ROLE poshtiban" -c "$1" 2>&1; }
api "INSERT INTO audit_log (id, action, details) VALUES ('restore-check-api', 'restore.check', '{}')" > /dev/null || { echo "the API user can't write the audit log" >&2; exit 1; }
for sql in "ALTER TABLE audit_log DISABLE TRIGGER ALL" "DROP TRIGGER audit_log_no_update_delete ON audit_log" "TRUNCATE audit_log" "DELETE FROM audit_log" "UPDATE ledger_entry SET change = 0" "DELETE FROM tech_wallet_entry" "DROP TABLE quote"; do
  out="$(api "$sql")" && { echo "the API user was allowed: $sql" >&2; exit 1; }
  grep -qE "permission denied|must be owner" <<< "$out" || { echo "unexpected answer to $sql: $out" >&2; exit 1; }
done
echo "restore check ok"
