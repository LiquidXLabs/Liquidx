# Web app image. Build from the repo root:
#   docker build -f apps/web/Dockerfile --build-arg VITE_ORCHESTRATOR_URL=https://api.example.com .
FROM node:22-slim AS build
WORKDIR /repo
RUN npm install -g pnpm@12.15.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/sdk/package.json packages/sdk/
COPY apps/orchestrator/package.json apps/orchestrator/
COPY apps/web/package.json apps/web/
COPY scripts/package.json scripts/
# The web app imports SDK sources directly, so the SDK's dependencies are needed too.
RUN pnpm install --frozen-lockfile --filter "@liquidx/web..." --filter @liquidx/sdk

COPY tsconfig.base.json ./
COPY packages/sdk packages/sdk
COPY deployments deployments
COPY apps/web apps/web
ARG VITE_ORCHESTRATOR_URL
ENV VITE_ORCHESTRATOR_URL=$VITE_ORCHESTRATOR_URL
RUN test -n "$VITE_ORCHESTRATOR_URL" || (echo "VITE_ORCHESTRATOR_URL build arg is required" && exit 1)
RUN pnpm --filter @liquidx/web build

FROM caddy:2-alpine
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
