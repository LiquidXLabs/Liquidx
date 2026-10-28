#!/usr/bin/env bash
# Builds, deploys and initializes the allocation program on Solana Devnet.
#
# Uses the Solana CLI default keypair as deployer/admin and creates a separate operator keypair
# outside the repo. Inventory is funded by hand afterwards (see README).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RPC="${SOLANA_RPC_URL:-https://api.devnet.solana.com}"
ADMIN_KEYPAIR="${ADMIN_KEYPAIR:-$HOME/.config/solana/id.json}"
OPERATOR_KEYPAIR="${OPERATOR_KEYPAIR:-$HOME/.config/liquidx/solana-operator.json}"
PROVIDER_KEYPAIR="${PROVIDER_KEYPAIR:-$HOME/.config/liquidx/solana-provider.json}"
# Circle devnet USDC (6 decimals, classic SPL Token). Verified with getAccountInfo.
USDC_MINT="${USDC_MINT:-4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU}"
EXPIRY_MARGIN="${EXPIRY_MARGIN:-60}"
PROGRAM_DIR="$ROOT/programs/allocation"

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

step "Keypairs"
mkdir -p "$(dirname "$OPERATOR_KEYPAIR")"
[ -f "$OPERATOR_KEYPAIR" ] || solana-keygen new --no-bip39-passphrase -s -o "$OPERATOR_KEYPAIR" >/dev/null
[ -f "$PROVIDER_KEYPAIR" ] || solana-keygen new --no-bip39-passphrase -s -o "$PROVIDER_KEYPAIR" >/dev/null
OPERATOR="$(solana address -k "$OPERATOR_KEYPAIR")"
PROVIDER="$(solana address -k "$PROVIDER_KEYPAIR")"
echo "  admin    $(solana address -k "$ADMIN_KEYPAIR")"
echo "  operator $OPERATOR"
echo "  provider $PROVIDER"

step "Fund operator (fees + allocation PDA rent)"
BAL="$(solana balance -u "$RPC" "$OPERATOR" | awk '{print $1}')"
if awk "BEGIN{exit !($BAL < 0.5)}"; then
  solana transfer -u "$RPC" -k "$ADMIN_KEYPAIR" --allow-unfunded-recipient "$OPERATOR" 1 >/dev/null
fi
solana balance -u "$RPC" "$OPERATOR"

step "Build"
(cd "$PROGRAM_DIR" && anchor build >/dev/null)
PROGRAM_ID="$(solana address -k "$PROGRAM_DIR/target/deploy/allocation-keypair.json")"

step "Deploy $PROGRAM_ID"
solana program deploy -u "$RPC" -k "$ADMIN_KEYPAIR" \
  --program-id "$PROGRAM_DIR/target/deploy/allocation-keypair.json" \
  "$PROGRAM_DIR/target/deploy/allocation.so"
echo "  https://explorer.solana.com/address/$PROGRAM_ID?cluster=devnet"

step "Initialize"
(cd "$ROOT/scripts" && pnpm exec tsx init-allocation.ts \
  --rpc "$RPC" --program "$PROGRAM_ID" --mint "$USDC_MINT" \
  --admin "$ADMIN_KEYPAIR" --operator "$OPERATOR_KEYPAIR" \
  --expiry-margin "$EXPIRY_MARGIN" --provider "$PROVIDER")
