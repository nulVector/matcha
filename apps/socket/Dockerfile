FROM node:20-slim AS base

RUN npm install -g pnpm@9.0.0 turbo

FROM base AS pruner

WORKDIR /app
COPY . .
RUN turbo prune socket --docker

FROM base AS installer

WORKDIR /app
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile

FROM installer AS builder

WORKDIR /app
COPY --from=pruner /app/out/full/ .
RUN turbo run build --filter=socket

FROM node:20-slim AS runner

RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
RUN rm -rf /usr/local/lib/node_modules/npm && rm -f /usr/local/bin/npm && rm -f /usr/local/bin/npx

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/socket/node_modules ./apps/socket/node_modules
COPY --from=builder /app/apps/socket/dist ./apps/socket/dist
COPY --from=builder /app/apps/socket/package.json ./apps/socket/package.json

ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=768"
EXPOSE 8080

USER node
CMD ["node", "apps/socket/dist/index.js"]