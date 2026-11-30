# FinSight API (NestJS). Build from the repository root:
#   docker build -f infrastructure/docker/api.Dockerfile -t finsight-api .
# On start it applies pending Prisma migrations, then serves on API_PORT (4000).

FROM node:20.19-bookworm-slim AS base
# OpenSSL for the Prisma query engine; tini as PID 1 for clean signal handling.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates tini \
  && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @finsight/api...
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @finsight/shared build \
  && pnpm --filter @finsight/api exec prisma generate \
  && pnpm --filter @finsight/api build

FROM base AS runtime
ENV NODE_ENV=production
# The Prisma CLI (a dev dependency) is kept so the container can run `migrate deploy`.
COPY --from=build /repo /repo
WORKDIR /repo/apps/api
RUN mkdir -p storage && chown -R node:node storage
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=5 \
  CMD node -e "fetch('http://localhost:'+(process.env.API_PORT||4000)+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && node dist/main.js"]
