# deps: what the live app needs, kept in its own layer so a change to the code alone does not install again.
FROM node:26-bookworm-slim AS deps

WORKDIR /app

COPY package*.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/pricing-contract/package.json ./packages/pricing-contract/package.json
RUN --mount=type=cache,target=/root/.npm npm ci --workspace=apps/web --include-workspace-root --omit=dev --no-audit --no-fund

# build: adds the compiler and style tools. It starts from deps, so the two installs never run at the same time.
FROM deps AS build
RUN --mount=type=cache,target=/root/.npm npm ci --workspace=apps/web --include-workspace-root --no-audit --no-fund
COPY apps/web ./apps/web
COPY packages/pricing-contract ./packages/pricing-contract
COPY scripts ./scripts
ARG NEXT_PUBLIC_API_URL=https://api-production-bc49.up.railway.app/graphql
ARG NEXT_PUBLIC_CATALOGUE_IMAGE_ORIGIN
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
ENV NEXT_PUBLIC_CATALOGUE_IMAGE_ORIGIN=${NEXT_PUBLIC_CATALOGUE_IMAGE_ORIGIN}
RUN npm run build:web && rm -rf apps/web/.next/cache

FROM deps AS run
ARG NEXT_PUBLIC_API_URL=https://api-production-bc49.up.railway.app/graphql
ARG NEXT_PUBLIC_CATALOGUE_IMAGE_ORIGIN
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
ENV NEXT_PUBLIC_CATALOGUE_IMAGE_ORIGIN=${NEXT_PUBLIC_CATALOGUE_IMAGE_ORIGIN}
COPY packages/pricing-contract ./packages/pricing-contract
COPY scripts ./scripts
COPY apps/web/next.config.js ./apps/web/next.config.js
COPY apps/web/scripts ./apps/web/scripts
COPY apps/web/public ./apps/web/public
# Next.js keeps resized pictures in .next/cache, so that folder belongs to the user the app runs as.
COPY --from=build --chown=node:node /app/apps/web/.next ./apps/web/.next

ENV NODE_ENV=production
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["sh", "-c", "npm run start --workspace=apps/web -- -p ${PORT:-3000}"]
