FROM node:20-slim AS base

RUN npm install -g pnpm@9.0.0 turbo

FROM base AS pruner

WORKDIR /app
COPY . .
RUN turbo prune api --docker

FROM base AS installer

RUN apt-get update && apt-get install -y python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile

FROM installer AS builder

WORKDIR /app
COPY --from=pruner /app/out/full/ .
RUN turbo run build --filter=api

FROM node:20-slim AS runner

RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
RUN rm -rf /usr/local/lib/node_modules/npm && rm -f /usr/local/bin/npm && rm -f /usr/local/bin/npx

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json

ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=768"
EXPOSE 3001

USER node
CMD ["node", "apps/api/dist/index.js"]