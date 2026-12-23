#!/usr/bin/env bash
# Puts a backup back into the live system.
#   sudo ./restore.sh /srv/marble-park/backups/<timestamp> [--yes]
#
# Live is not touched until the backup has been proved good:
#   1. checksums, and the files archive opens
#   2. the database is loaded into a separate database and counted
#   3. the files are unpacked next to the live ones
#   4. you see both sets of figures and confirm (--yes skips the question)
# Only then do the web and API stop, and the names are swapped. Nothing is deleted: the
# database and files that were live are kept under a dated name, so a restore can be undone.
# Run it inside tmux, so a dropped connection does not stop it half way.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [[ "$EUID" -ne 0 ]]; then
  echo "Run this with sudo: the backups and live files belong to root." >&2
  exit 1
fi
if [[ ! -f .env ]]; then
  echo "Missing $SCRIPT_DIR/.env" >&2
  exit 1
fi
if [[ $# -lt 1 || $# -gt 2 || ! -d "$1" || ( $# -eq 2 && "$2" != "--yes" ) ]]; then
  echo "Usage: $0 /absolute/path/to/backup-directory [--yes]" >&2
  exit 1
fi

backup_dir="$(cd "$1" && pwd)"
confirmed="${2:-}"
for required in database.dump assets.tar.gz SHA256SUMS; do
  [[ -f "$backup_dir/$required" ]] || { echo "Missing $backup_dir/$required" >&2; exit 1; }
done

set -a
# shellcheck disable=SC1091
source .env
set +a

# The nightly backup and a restore never run together: whoever comes second stops at once.
exec 9>"${DATA_ROOT}/backups/.backup.lock"
flock -n 9 || { echo "A backup or another restore is running. Try again when it has finished." >&2; exit 1; }

stamp="$(date -u +%Y%m%d%H%M%S)"
checked_db="${POSTGRES_DB}_restore_${stamp}"
previous_db="${POSTGRES_DB}_before_${stamp}"
new_assets="${DATA_ROOT}/.assets-restore-${stamp}"
previous_assets="${DATA_ROOT}/assets.pre-restore.${stamp}"

compose=(docker compose --env-file .env -f compose.yaml)
sql() { "${compose[@]}" exec -T postgres psql --username "$POSTGRES_USER" --dbname "$1" --set ON_ERROR_STOP=1 --tuples-only --no-align --command "$2" < /dev/null; }
figures() { sql "$1" "SELECT 'orders ' || (SELECT count(*) FROM \"SalesOrder\") || ', quotes ' || (SELECT count(*) FROM \"Quote\") || ', payments ' || (SELECT count(*) FROM \"CustomerPayment\") || ', users ' || (SELECT count(*) FROM \"User\") || ', newest order ' || coalesce((SELECT max(\"createdAt\")::text FROM \"SalesOrder\"), 'none')"; }
exists() { [[ "$(sql postgres "SELECT count(*) FROM pg_database WHERE datname = '$1'")" == 1 ]]; }
rename_db() { sql postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$1' AND pid <> pg_backend_pid()" > /dev/null; sql postgres "ALTER DATABASE \"$1\" RENAME TO \"$2\"" > /dev/null; }

stage=check
done=0
had_live=0
exists "$POSTGRES_DB" && had_live=1
finish() {
  local code=$?
  trap '' HUP INT TERM # nothing may interrupt the clean-up
  trap - EXIT
  [[ $done -eq 1 ]] && exit 0
  [[ $code -eq 0 ]] && code=1
  set +e
  if [[ "$stage" == check ]]; then
    echo "RESTORE STOPPED before anything live was changed." >&2
  else
    echo "RESTORE FAILED while swapping. Putting the previous data back." >&2
    "${compose[@]}" stop api web
    if [[ -d "$previous_assets" ]]; then
      [[ -d "${DATA_ROOT}/assets" ]] && mv "${DATA_ROOT}/assets" "$new_assets/assets"
      mv "$previous_assets" "${DATA_ROOT}/assets"
    fi
    if exists "$previous_db"; then
      exists "$POSTGRES_DB" && rename_db "$POSTGRES_DB" "$checked_db"
      rename_db "$previous_db" "$POSTGRES_DB"
    fi
    # The API creates an empty database when it finds none, so it only starts on the real one.
    if [[ $had_live -eq 1 ]] && exists "$POSTGRES_DB" && ! exists "$previous_db" && [[ -d "${DATA_ROOT}/assets" && ! -d "$previous_assets" ]] \
      && "${compose[@]}" up -d --wait --wait-timeout 300; then
      echo "The previous data is live again: $(figures "$POSTGRES_DB")" >&2
    else
      echo "COULD NOT PUT EVERYTHING BACK. The web and API may be stopped; no data was deleted. Check:" >&2
      echo "  live database must be called $POSTGRES_DB (the previous one is $previous_db)" >&2
      echo "  live files must be in ${DATA_ROOT}/assets (the previous ones are in $previous_assets)" >&2
      echo "  then run: docker compose --env-file .env up -d --wait" >&2
      exit "$code" # keep every copy for whoever repairs this
    fi
  fi
  sql postgres "DROP DATABASE IF EXISTS \"$checked_db\"" > /dev/null 2>&1
  rm -rf -- "$new_assets"
  exit "$code"
}
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
trap finish EXIT

echo "1/4 Checking the backup files"
(cd "$backup_dir" && sha256sum --check SHA256SUMS)

# Both copies sit on the live disk for a while: stop now rather than fill it.
needed_kb=$(( $(gzip -dc "$backup_dir/assets.tar.gz" | wc -c) / 1024 + $(sql postgres "SELECT coalesce(max(pg_database_size(datname)), 0) / 1024 FROM pg_database WHERE datname = '$POSTGRES_DB'") * 2 + 2097152 ))
free_kb="$(df -Pk "$DATA_ROOT" | awk 'NR == 2 { print $4 }')"
if [[ "$free_kb" -lt "$needed_kb" ]]; then
  echo "Not enough free space: this needs about $(( needed_kb / 1048576 + 1 )) GB and $(( free_kb / 1048576 )) GB is free." >&2
  exit 1
fi

echo "2/4 Loading the backup into a separate database (live keeps running)"
sql postgres "CREATE DATABASE \"$checked_db\"" > /dev/null
"${compose[@]}" exec -T postgres pg_restore \
  --username "$POSTGRES_USER" --dbname "$checked_db" \
  --no-owner --no-privileges --exit-on-error < "$backup_dir/database.dump"
backup_figures="$(figures "$checked_db")"
[[ "$(sql "$checked_db" "SELECT count(*) > 0 FROM \"User\" WHERE active AND role IN ('owner', 'admin')")" == t ]] \
  || { echo "This backup has no active owner or admin, so nobody could sign in." >&2; exit 1; }

echo "3/4 Unpacking the files next to the live ones"
mkdir -m 700 "$new_assets"
tar -C "$new_assets" -xzf "$backup_dir/assets.tar.gz"
[[ -d "$new_assets/assets" ]] || { echo "The files archive has no assets folder." >&2; exit 1; }

echo
echo "In the backup: $backup_figures"
echo "Live now:      $(figures "$POSTGRES_DB" 2>/dev/null || echo 'cannot be read')"
echo "Everything entered in live after the backup will no longer be shown."
if [[ "$confirmed" != "--yes" ]]; then
  read -r -p "Type RESTORE to continue: " answer || answer=""
  [[ "$answer" == RESTORE ]] || { echo "Not confirmed." >&2; exit 1; }
fi

echo "4/4 Swapping the backup in"
stage=swap
"${compose[@]}" stop api web
if exists "$POSTGRES_DB"; then rename_db "$POSTGRES_DB" "$previous_db"; fi
rename_db "$checked_db" "$POSTGRES_DB"
if [[ -d "${DATA_ROOT}/assets" ]]; then
  mv "${DATA_ROOT}/assets" "$previous_assets"
fi
mv "$new_assets/assets" "${DATA_ROOT}/assets"
"${compose[@]}" up -d --wait --wait-timeout 300
done=1
rmdir -- "$new_assets" || true

"${compose[@]}" ps
echo "Restore complete: $backup_dir"
echo "Live now: $(figures "$POSTGRES_DB")"
echo "Kept in case you need it (delete by hand once you are sure): database $previous_db, files $previous_assets"
