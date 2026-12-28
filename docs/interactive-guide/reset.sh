#!/usr/bin/env bash
# ./reset.sh puts the sample shop back as start.sh made it, in under a second, so every guide starts from the same shop. ./reset.sh save keeps it (start.sh does that).
set -euo pipefail
cd "$(dirname "$0")"; . ./env.sh
case "$DATABASE_URL" in *guide*) ;; *) echo "The database name must hold 'guide'"; exit 1;; esac
DB="${DATABASE_URL%%\?*}"
if [ "${1:-}" = save ]; then pg_dump -Fc --data-only "$DB" -f out/shop.dump 2>/dev/null; exit; fi
psql -q "$DB" -c "do \$\$ begin execute (select 'truncate ' || string_agg(format('%I', tablename), ',') || ' cascade' from pg_tables where schemaname = 'public'); end \$\$"
pg_restore --data-only --disable-triggers -d "$DB" out/shop.dump
