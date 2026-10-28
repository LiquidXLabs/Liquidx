#!/usr/bin/env bash
# Builds and deploys LiquidityVault to Stellar Testnet.
#
# Creates (or reuses) four Stellar CLI identities, funds them with Friendbot, adds USDC
# trustlines where needed, and writes the resulting ids to deployments/testnet.json.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NETWORK="${STELLAR_NETWORK:-testnet}"
# Circle testnet USDC. Verified with `stellar contract id asset` and Horizon /assets.
USDC_ISSUER="${USDC_ISSUER:-GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5}"
USDC_ASSET="USDC:${USDC_ISSUER}"

WITHDRAW_DELAY="${WITHDRAW_DELAY:-900}"
RELEASE_GRACE="${RELEASE_GRACE:-120}"
MAX_INTENT_LIFETIME="${MAX_INTENT_LIFETIME:-600}"

ADMIN="${ADMIN_IDENTITY:-liquidx-admin}"
OPERATOR="${OPERATOR_IDENTITY:-liquidx-operator}"
TREASURY="${TREASURY_IDENTITY:-liquidx-treasury}"
CLIENT="${CLIENT_IDENTITY:-liquidx-client}"

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

ensure_identity() {
  local name="$1"
  if ! stellar keys address "$name" >/dev/null 2>&1; then
    stellar keys generate "$name" --network "$NETWORK" --fund >/dev/null
  else
    stellar keys fund "$name" --network "$NETWORK" >/dev/null 2>&1 || true
  fi
  stellar keys address "$name"
}

ensure_trustline() {
  local name="$1"
  local addr
  addr="$(stellar keys address "$name")"
  if curl -sf "https://horizon-testnet.stellar.org/accounts/${addr}" |
    grep -q "\"asset_issuer\": \"${USDC_ISSUER}\""; then
    return
  fi
  stellar tx new change-trust --source "$name" --network "$NETWORK" --line "$USDC_ASSET" >/dev/null
}

step "Identities"
ADMIN_ADDR="$(ensure_identity "$ADMIN")"
OPERATOR_ADDR="$(ensure_identity "$OPERATOR")"
TREASURY_ADDR="$(ensure_identity "$TREASURY")"
CLIENT_ADDR="$(ensure_identity "$CLIENT")"
printf '  admin    %s\n  operator %s\n  treasury %s\n  client   %s\n' \
  "$ADMIN_ADDR" "$OPERATOR_ADDR" "$TREASURY_ADDR" "$CLIENT_ADDR"

step "USDC trustlines (treasury, client)"
ensure_trustline "$TREASURY"
ensure_trustline "$CLIENT"

step "USDC Stellar Asset Contract"
USDC_SAC="$(stellar contract id asset --asset "$USDC_ASSET" --network "$NETWORK")"
echo "  $USDC_SAC"

step "Build"
(cd "$ROOT/contracts/vault" && stellar contract build >/dev/null)
WASM="$ROOT/contracts/vault/target/wasm32v1-none/release/liquidity_vault.wasm"

step "Deploy"
CONFIG=$(printf '{"admin":"%s","operator":"%s","token":"%s","treasury":"%s","withdraw_delay":%s,"release_grace":%s,"max_intent_lifetime":%s,"paused":false}' \
  "$ADMIN_ADDR" "$OPERATOR_ADDR" "$USDC_SAC" "$TREASURY_ADDR" "$WITHDRAW_DELAY" "$RELEASE_GRACE" "$MAX_INTENT_LIFETIME")
VAULT_ID="$(stellar contract deploy --wasm "$WASM" --source "$ADMIN" --network "$NETWORK" -- --config "$CONFIG")"
echo "  $VAULT_ID"
echo "  https://stellar.expert/explorer/testnet/contract/$VAULT_ID"

mkdir -p "$ROOT/deployments"
OUT="$ROOT/deployments/testnet.json"
node -e '
const fs = require("fs");
const [out, vault, sac, issuer, admin, operator, treasury, client, delay, grace, life] = process.argv.slice(1);
const prev = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : {};
prev.stellar = {
  network: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
  vaultContractId: vault, usdcSac: sac, usdcIssuer: issuer,
  admin, operator, treasury, client,
  withdrawDelay: Number(delay), releaseGrace: Number(grace), maxIntentLifetime: Number(life),
  deployedAt: new Date().toISOString(),
};
fs.writeFileSync(out, JSON.stringify(prev, null, 2) + "\n");
' "$OUT" "$VAULT_ID" "$USDC_SAC" "$USDC_ISSUER" "$ADMIN_ADDR" "$OPERATOR_ADDR" "$TREASURY_ADDR" "$CLIENT_ADDR" \
  "$WITHDRAW_DELAY" "$RELEASE_GRACE" "$MAX_INTENT_LIFETIME"
echo "  wrote $OUT"
