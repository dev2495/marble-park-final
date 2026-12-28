# deps: what the live app needs, kept in its own layer so a change to the code alone does not install again.
FROM node:26-bookworm-slim AS deps

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/pricing-contract/package.json ./packages/pricing-contract/package.json
RUN --mount=type=cache,target=/root/.npm npm ci --workspace=apps/api --include-workspace-root --omit=dev --no-audit --no-fund

# build: adds the compiler and test tools. It starts from deps, so the two installs never run at the same time.
FROM deps AS build
RUN --mount=type=cache,target=/root/.npm npm ci --workspace=apps/api --include-workspace-root --no-audit --no-fund
COPY apps/api ./apps/api
COPY packages/pricing-contract ./packages/pricing-contract
RUN npm run db:generate --workspace=apps/api && npm run build:api

FROM deps AS run
COPY packages/pricing-contract ./packages/pricing-contract
COPY apps/api/prisma ./apps/api/prisma
COPY apps/api/prisma.config.ts apps/api/tsconfig.json ./apps/api/
# The first-run seed is TypeScript and shares the database connection code.
COPY apps/api/src/modules/prisma ./apps/api/src/modules/prisma
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY apps/api/docker-entrypoint.sh /usr/local/bin/docker-entrypoint-api.sh

ENV NODE_ENV=production
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/readyz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
# Starts as root only to hand the upload folder to "node", then runs everything as "node".
ENTRYPOINT ["sh", "/usr/local/bin/docker-entrypoint-api.sh"]
CMD ["sh", "-c", "npm run db:migrate:deploy --workspace=apps/api && npm run start --workspace=apps/api"]
