#!/usr/bin/env bash
# Builds the website and publishes it to the production server, where Caddy
# serves it at https://www.marblepark.in (see deploy/aws/Caddyfile).
#
#   website/scripts/deploy.sh            build, upload, switch over
#
# Needs: the `marble-park-prod` SSH alias, and the Caddy site block and
# volume from deploy/aws already live on the server (one-time; see README).
set -euo pipefail

HOST="${MP_DEPLOY_HOST:-marble-park-prod}"
TARGET="/srv/marble-park/website"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

npm run build
test -f dist/index.html

STAMP="$(date +%Y%m%d-%H%M%S)"
STAGE="/tmp/marble-park-website-$STAMP"
echo "Uploading to $HOST:$STAGE"
rsync -az --delete dist/ "$HOST:$STAGE/"

# Swap in the new build in one step, keeping the previous one for rollback.
ssh "$HOST" "set -e
  sudo mkdir -p '$TARGET'
  sudo rm -rf '$TARGET.previous'
  sudo cp -a '$TARGET' '$TARGET.previous'
  # New files first, then the pages that name them, then clear out the old ones.
  sudo rsync -a --exclude='*.html' '$STAGE/' '$TARGET/'
  sudo rsync -a --delete '$STAGE/' '$TARGET/'
  sudo chown -R root:root '$TARGET'
  sudo find '$TARGET' -type d -exec chmod 755 {} +
  sudo find '$TARGET' -type f -exec chmod 644 {} +
  rm -rf '$STAGE'"

echo "Published. Previous build kept at $TARGET.previous"
# The two modelled rooms must travel zipped (3.5 MB instead of 9): that is a Caddy rule in deploy/aws.
if curl -sI -H 'Accept-Encoding: gzip' https://www.marblepark.in/rooms/kitchen.glb | grep -qi '^content-encoding: gzip'; then
  echo "Rooms are served zipped."
else
  echo "WARNING: rooms are not served zipped. Is deploy/aws/Caddyfile live on the server?" >&2
fi
echo "Check: curl -sI https://www.marblepark.in | head -3"
