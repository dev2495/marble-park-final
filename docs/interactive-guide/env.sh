# Settings of the sample shop. Source this file: . ./env.sh
# The database name must hold "guide": shop.mjs refuses any other, so it can never touch real data.
export GUIDE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
export GUIDE_REPO="$(cd "$GUIDE_ROOT/../.." && pwd)"
export DATABASE_URL="${GUIDE_DATABASE_URL:-postgresql://mp:mp@localhost:5432/mp_guide?schema=public}"
export GUIDE_API="http://localhost:4000/graphql" GUIDE_WEB="http://localhost:3000"
export NEXT_PUBLIC_API_URL="$GUIDE_API" CORS_ORIGIN="$GUIDE_WEB"
export CATALOGUE_IMAGE_STORAGE_DIR="$GUIDE_ROOT/out/photos"
export JWT_SECRET="sample-shop-only-not-a-real-secret-000" NODE_ENV=development
