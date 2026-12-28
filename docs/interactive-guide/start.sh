#!/usr/bin/env bash
# Makes a fresh sample shop and starts the ERP on it (web 3000, API 4000). Needs PostgreSQL, Node, Python with Pillow and numpy.
#   ./start.sh          build, fresh data, start
#   ./start.sh fresh    fresh data only, with the build that is there
set -euo pipefail
cd "$(dirname "$0")"; . ./env.sh
case "$DATABASE_URL" in *guide*) ;; *) echo "The database name must hold 'guide'"; exit 1;; esac
mkdir -p out/photos/manual; python3 pictures.py out/photos/manual
if [ "${1:-}" != fresh ]; then
  (cd "$GUIDE_REPO/apps/api" && npx prisma generate && npx nest build)
  (cd "$GUIDE_REPO/apps/web" && NODE_ENV=production npx next build)
fi
[ -f out/api.pid ] && kill "$(cat out/api.pid)" 2>/dev/null || true
[ -f out/web.pid ] && kill "$(cat out/web.pid)" 2>/dev/null || true
sleep 1
psql "${DATABASE_URL%%\?*}" -qc 'DROP SCHEMA public CASCADE; CREATE SCHEMA public' 2>/dev/null
(cd "$GUIDE_REPO/apps/api" && npx prisma migrate deploy >/dev/null && SEED_MODE=demo npx tsx prisma/seed.ts)
(cd "$GUIDE_REPO/apps/api" && PORT=4000 exec node dist/src/main.js) > out/api.log 2>&1 & echo $! > out/api.pid
(cd "$GUIDE_REPO/apps/web" && NODE_ENV=production exec node "$(node -p "require.resolve('next/dist/bin/next')")" start -p 3000) > out/web.log 2>&1 & echo $! > out/web.pid
for _ in $(seq 60); do curl -sf -o /dev/null "$GUIDE_WEB/login" && curl -s -o /dev/null "$GUIDE_API" && break; sleep 1; done
node shop.mjs
./reset.sh save
