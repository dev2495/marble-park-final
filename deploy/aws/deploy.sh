#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [[ ! -f .env ]]; then
  echo "Missing $SCRIPT_DIR/.env; create it from .env.example." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source .env
set +a

required=(
  APP_HOST DATA_ROOT POSTGRES_DB POSTGRES_USER POSTGRES_PASSWORD JWT_SECRET
  BOOTSTRAP_OWNER_NAME BOOTSTRAP_OWNER_EMAIL BOOTSTRAP_OWNER_PASSWORD
  SESSION_IDLE_TIMEOUT_MINUTES
)
for name in "${required[@]}"; do
  if [[ -z "${!name:-}" ]]; then
    echo "Required variable $name is empty." >&2
    exit 1
  fi
done

if [[ "$SESSION_IDLE_TIMEOUT_MINUTES" != "15" ]]; then
  echo "SESSION_IDLE_TIMEOUT_MINUTES must be exactly 15 in production." >&2
  exit 1
fi

if [[ "${#POSTGRES_PASSWORD}" -lt 24 || "${#JWT_SECRET}" -lt 48 || "${#BOOTSTRAP_OWNER_PASSWORD}" -lt 16 ]]; then
  echo "Production secrets do not meet the minimum length policy." >&2
  exit 1
fi

if [[ "$APP_HOST" == http://* || "$APP_HOST" == https://* || "$APP_HOST" == */* ]]; then
  echo "APP_HOST must be a hostname without scheme or path." >&2
  exit 1
fi

# A build needs a few GB for a while. A full disk stops the database, so stop here instead.
free_gb="$(( $(df -Pk "$(docker info --format '{{.DockerRootDir}}')" | awk 'NR == 2 { print $4 }') / 1048576 ))"
if [[ "$free_gb" -lt "${MIN_FREE_GB:-5}" ]]; then
  echo "Only $free_gb GB is free on this server; an update needs ${MIN_FREE_GB:-5} GB. Nothing was changed." >&2
  echo "Free some space first: 'docker image ls' shows old releases, and $DATA_ROOT/backups holds the backups." >&2
  exit 1
fi

export COMPOSE_PARALLEL_LIMIT=1
docker compose --env-file .env config --quiet
docker compose --env-file .env build --pull
docker compose --env-file .env up -d --wait --wait-timeout 300
# Caddyfile is a single-file bind mount. Recreate Caddy so atomic source syncs
# cannot leave the container attached to the previous file inode.
docker compose --env-file .env up -d --force-recreate --wait --wait-timeout 120 caddy
docker compose --env-file .env exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker compose --env-file .env exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
docker compose --env-file .env exec -T api npm run db:seed --workspace=apps/api
docker compose --env-file .env ps

# Each build leaves several GB behind. Once the new release is healthy, drop build cache not used
# for a week and untagged images older than a week. Tagged rollback images, volumes and data are not touched.
docker builder prune --force --filter until=168h || echo "WARNING: old build cache was not removed" >&2
docker image prune --force --filter until=168h || echo "WARNING: untagged images were not removed" >&2
df -h /

echo "Deployment healthy. Complete authenticated release smoke checks before handover."
