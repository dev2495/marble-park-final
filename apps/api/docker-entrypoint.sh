#!/bin/sh
# The app runs as the ordinary user "node" (1000), so a fault in it cannot change the app's own files or the
# system around it. Uploads written before that (Dec 2026), or put back by restore.sh, belong to root:
# hand those to "node" first. A folder already in order is only looked through.
set -eu

if [ "$(id -u)" -eq 0 ]; then
  for folder in "${CATALOGUE_IMAGE_STORAGE_DIR:-}" "${DOCUMENT_VAULT_STORAGE_DIR:-}"; do
    [ -n "$folder" ] || continue
    mkdir -p "$folder"
    find "$folder" ! -user node -exec chown -h node:node {} +
  done
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups --inh-caps=-all --bounding-set=-all --no-new-privs "$@"
fi
exec "$@"
