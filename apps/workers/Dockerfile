FROM node:20-slim AS base

RUN npm install -g pnpm@9.0.0 turbo

FROM base AS pruner

WORKDIR /app
COPY . .
RUN turbo prune workers --docker

FROM base AS installer

WORKDIR /app
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile

FROM installer AS builder

WORKDIR /app
COPY --from=pruner /app/out/full/ .
RUN turbo run build --filter=workers

FROM node:20-slim AS runner

RUN apt-get update && apt-get upgrade -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
RUN rm -rf /usr/local/lib/node_modules/npm && rm -f /usr/local/bin/npm && rm -f /usr/local/bin/npx

WORKDIR /app
COPY --chown=node:node --from=builder /app/node_modules ./node_modules
COPY --chown=node:node --from=builder /app/packages ./packages
COPY --chown=node:node --from=builder /app/apps/workers/node_modules ./apps/workers/node_modules
COPY --chown=node:node --from=builder /app/apps/workers/dist ./apps/workers/dist
COPY --chown=node:node --from=builder /app/apps/workers/package.json ./apps/workers/package.json

ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=1024"

USER node
CMD ["node", "apps/workers/dist/index.js"]