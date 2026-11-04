# Orchestrator image. Build from the repo root: docker build -f apps/orchestrator/Dockerfile .
FROM node:22-slim
WORKDIR /repo
RUN npm install -g pnpm@12.15.0

# Install dependencies first so they are cached across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/sdk/package.json packages/sdk/
COPY apps/orchestrator/package.json apps/orchestrator/
COPY apps/web/package.json apps/web/
COPY scripts/package.json scripts/
RUN pnpm install --frozen-lockfile --filter "@liquidx/orchestrator..."

COPY tsconfig.base.json ./
COPY packages/sdk packages/sdk
COPY apps/orchestrator apps/orchestrator
RUN pnpm --filter @liquidx/sdk build && pnpm --filter @liquidx/orchestrator build

ENV NODE_ENV=production
WORKDIR /repo/apps/orchestrator
CMD ["node", "dist/main.js"]
