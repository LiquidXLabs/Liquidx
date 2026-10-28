#!/usr/bin/env bash
# Runs the full SOW 1 demo (see scripts/demo.ts). Start the orchestrator first:
#   pnpm --filter @liquidx/orchestrator build && pnpm --filter @liquidx/orchestrator start
set -euo pipefail
cd "$(dirname "$0")"
pnpm --filter @liquidx/sdk build >/dev/null
exec pnpm exec tsx demo.ts "$@"
