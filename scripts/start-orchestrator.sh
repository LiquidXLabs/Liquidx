#!/usr/bin/env bash
# Starts the orchestrator against the deployments in deployments/*.json, reading the operator
# secret from the Stellar CLI keystore. No env file needed for the default local setup.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
json() { node -e "console.log(require('$ROOT/deployments/$1.json').$2)"; }

export PORT="${PORT:-3000}"
export DATABASE_URL="${DATABASE_URL:-postgresql:///liquidx?host=/tmp}"
export STELLAR_RPC_URL="$(json testnet stellar.rpcUrl)"
export STELLAR_NETWORK_PASSPHRASE="$(json testnet stellar.networkPassphrase)"
export VAULT_CONTRACT_ID="$(json testnet stellar.vaultContractId)"
export OPERATOR_SECRET="$(stellar keys secret "${OPERATOR_IDENTITY:-liquidx-operator}")"
export SOLANA_RPC_URL="$(json devnet solana.rpcUrl)"
export ALLOCATION_PROGRAM_ID="$(json devnet solana.programId)"
export SOLANA_OPERATOR_KEYPAIR="$(json devnet solana.operatorKeypairPath)"
export SOLANA_USDC_MINT="$(json devnet solana.usdcMint)"
export EXPIRY_MARGIN_SEC="$(json devnet solana.expiryMargin)"

# Test USDC faucet for one-click onboarding, enabled when the faucet identity exists.
FAUCET_IDENTITY="${FAUCET_IDENTITY:-liquidx-faucet}"
if stellar keys address "$FAUCET_IDENTITY" >/dev/null 2>&1; then
  export FAUCET_SECRET="$(stellar keys secret "$FAUCET_IDENTITY")"
  export USDC_ISSUER="$(json testnet stellar.usdcIssuer)"
fi

pnpm --filter @liquidx/sdk build >/dev/null
pnpm --filter @liquidx/orchestrator build >/dev/null
cd "$ROOT/apps/orchestrator"
exec node dist/main.js
