# Liquidx

Cross-chain liquidity orchestration for neobanks and payment platforms. A client keeps **one** USDC
balance on Stellar. When a payment provider on another chain needs funding, Liquidx advances the funds
from its own inventory on that chain within seconds and then debits the client's Stellar balance.

This repository is **SOW 1** (Stellar Instaward): Stellar Testnet → Solana Devnet, USDC only.

- **Demo video** (narrated, full loop): [watch on Google Drive](https://drive.google.com/file/d/1gi5AclaD2aVkh_cSt81nthOkcI1iPFS3/view?usp=sharing)
- **Reviewing without code?** Start with the [reviewer guide](docs/liquidx-reviewer-guide.md)
- How it works and why it is safe: [docs/architecture.md](docs/architecture.md)
- Hosting the orchestrator and web app: [docs/deploy-railway.md](docs/deploy-railway.md)
- Deployed contract and program ids, plus evidence transactions: [deployments.md](deployments.md)

| Path | What |
| --- | --- |
| `contracts/vault` | `LiquidityVault` Soroban contract |
| `programs/allocation` | Anchor allocation program + LiteSVM tests |
| `apps/orchestrator` | NestJS + Postgres orchestrator |
| `apps/web` | React app: connect Freighter, deposit, pay out on Solana, withdraw, live flow map |
| `packages/sdk` | Intent hashing/signing, decimals, chain clients |
| `scripts` | Deploy scripts, `sign-intent.ts`, `demo.sh` |

## What the demo shows

1. The client deposits USDC once into the vault on Stellar Testnet.
2. The client signs an intent.
3. The orchestrator **locks** the amount on Stellar (`reserve`), funds the provider wallet on Solana
   Devnet from Liquidx inventory (`allocate`), then **settles** amount + fee to the treasury.
4. Sending the same intent to the Solana program again **fails on-chain** (the allocation PDA already
   exists).
5. A reserve above the available balance is **rejected on-chain** (`InsufficientAvailable`).
6. `withdraw` straight after `request_withdraw` is **rejected on-chain** (`WithdrawLocked`).
7. A short-lived intent is reserved, never allocated, and released after expiry.

Each step prints a Stellar Expert or Solana Explorer link.

## Prerequisites

| Tool | Version used |
| --- | --- |
| Node.js | ≥ 22 |
| pnpm | 10 |
| Rust | 1.95 (pinned by `rust-toolchain.toml`) + `wasm32v1-none` target |
| Stellar CLI | 28.x |
| Solana CLI | 2.x or newer (Agave) |
| Anchor CLI | 0.31.1 (only to rebuild the program and IDL) |
| PostgreSQL | 14+ |

## Run the tests

```bash
pnpm install
(cd contracts/vault && cargo test)                   # vault: 36 tests
(cd programs/allocation && anchor build && cargo test -p allocation-tests)   # program: 12 tests
pnpm --filter @liquidx/sdk build
createdb liquidx_test                                # orchestrator DB tests
TEST_DATABASE_URL=postgresql://localhost/liquidx_test pnpm -r test
```

CI (`.github/workflows/ci.yml`) runs all three suites.

## Quickstart: reproduce the full loop

The demo needs operator keys for both chains, so reviewers run it against **their own deployment**
of the same code. That takes about 15 minutes, mostly waiting for faucets.

### 1. Deploy the vault (Stellar Testnet)

```bash
./scripts/deploy-vault.sh
```

This creates the `liquidx-admin`, `liquidx-operator`, `liquidx-treasury` and `liquidx-client`
Stellar CLI identities, funds them with Friendbot, adds USDC trustlines, deploys the vault and writes
`deployments/testnet.json`.

Get test USDC for the client at <https://faucet.circle.com> (network **Stellar Testnet**, address from
`stellar keys address liquidx-client`). The demo needs about 3 USDC.

### 2. Deploy the allocation program (Solana Devnet)

```bash
solana config set --url devnet
solana airdrop 5              # the deployer needs ~2.5 SOL
# Generate a new program id for your deployment:
solana-keygen new -o programs/allocation/target/deploy/allocation-keypair.json --force --no-bip39-passphrase
(cd programs/allocation && anchor keys sync && anchor build)
cp programs/allocation/target/idl/allocation.json packages/sdk/src/idl/
./scripts/deploy-allocation.sh
```

This deploys and initializes the program, creates operator and provider keypairs under
`~/.config/liquidx/`, and writes `deployments/devnet.json`, including the **inventory ATA**.

Fund the inventory with devnet USDC. Request it from <https://faucet.circle.com> (network **Solana
Devnet**) to your deployer address (`solana address`), then:

```bash
spl-token transfer 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU 5 <inventory ATA> --url devnet
```

### 3. Start the orchestrator

```bash
createdb liquidx
cp apps/orchestrator/.env.example apps/orchestrator/.env
# Fill in VAULT_CONTRACT_ID, ALLOCATION_PROGRAM_ID (from deployments/*.json),
# OPERATOR_SECRET (`stellar keys secret liquidx-operator`),
# SOLANA_OPERATOR_KEYPAIR=~/.config/liquidx/solana-operator.json, DATABASE_URL.
pnpm --filter @liquidx/sdk build
pnpm --filter @liquidx/orchestrator build
(cd apps/orchestrator && pnpm start)
```

At boot the orchestrator checks that its keys are the on-chain operators, and that
`EXPIRY_MARGIN_SEC` matches the program's config.

### 4. Run the demo

```bash
./scripts/demo.sh
```

The demo prints a numbered step with explorer links for every transaction. It saves the hashes to
`deployments/testnet.json` and regenerates `deployments.md`.

### Or use the web console

```bash
./scripts/start-orchestrator.sh          # terminal 1 (reads deployments/*.json + Stellar CLI keys)
pnpm --filter @liquidx/web dev           # terminal 2
```

Two views share the same wallet session:

- **http://localhost:5173/app**: the client dashboard a payment platform would use. One balance card,
  payout partners on Solana with live balances, a top-up flow that shows delivery time, and activity
  with explorer receipts.
- **http://localhost:5173/**: under the hood. The two-chain flow map, the raw intent lifecycle and the
  safety guarantees.

On the dev server, appending `?demo` (e.g. `/app?demo`) signs in as the `liquidx-client` Stellar CLI
identity without a browser wallet.

The app shows live balances on both chains (client wallet, vault available/reserved, treasury,
Solana inventory, recipient wallet) and covers the whole client journey:

1. **Connect** [Freighter](https://www.freighter.app/) set to Testnet. A checklist walks a fresh account
   through Friendbot, the USDC trustline and the [Circle faucet](https://faucet.circle.com/).
2. **Deposit** USDC into the vault.
3. **Pay cross-chain**: choose a Solana recipient (paste an address, use Phantom/Solflare, or the demo
   provider), sign the intent in the browser and follow reserve → allocate → settle with explorer links.
4. **Withdraw**: request, wait out the 15-minute delay (countdown shown), then withdraw.

Wallets only sign prefixed messages (SEP-53), while the vault verifies a raw ed25519 signature over
the intent hash. The app therefore derives a separate *intent key* from a one-time Freighter message
signature (deterministic, so the same wallet always recovers the same key) and registers it with the
vault at the first deposit, through `deposit`'s `signer_pubkey` argument. Freighter still signs every
transaction that moves funds.

Under *Developer options* the app can instead use the `liquidx-client` key from the local Stellar CLI or
a pasted testnet secret.

### Sign an intent by hand

```bash
cd scripts
pnpm exec tsx sign-intent.ts --identity liquidx-client --amount 1 --fee 0.01 \
  --dest <provider base58> > /tmp/intent.json
curl -s -XPOST localhost:3000/intents -H 'content-type: application/json' \
  -d "$(jq '{intent, signature}' /tmp/intent.json)"
curl -s localhost:3000/intents/$(jq -r .intent_hash /tmp/intent.json)
```

## HTTP API

| Method | Path | Result |
| --- | --- | --- |
| `POST` | `/intents` | Body `{ intent, signature }`. Returns `202` with `intent_hash` and `status`. Returns `400` on validation failure and `409` if the client already has an intent in flight (or the intent was already submitted). |
| `GET` | `/intents?limit=20` | Most recent intents. |
| `GET` | `/intents/:hash` | Status and every transaction hash: `reserve_tx`, `solana_sig`, `settle_tx`, `release_tx`. |

Validation runs before the insert. It recomputes the hash, verifies the signature against the
on-chain signer key, and checks the vault id, `dest_chain`, that `amount` is a multiple of 10, and
that expiry falls within `[min lead, max_intent_lifetime]`.

## Vault interface

| Function | Caller | |
| --- | --- | --- |
| `__constructor(config)` | deployer | One-time config; `withdraw_delay > max_intent_lifetime` |
| `deposit(client, signer_pubkey, amount)` | client | The first deposit registers the signer key |
| `reserve(intent, signature) -> intent_hash` | operator | Locks `amount + fee` |
| `settle(intent_hash)` | operator | Moves the reservation to the treasury |
| `release(caller, intent_hash)` | operator from `expiry`; anyone from `expiry + release_grace` | Returns the reservation to available |
| `request_withdraw(client, amount)` / `withdraw(client)` | client | Delayed by `withdraw_delay` |
| `get_balance`, `get_reservation`, `get_signer`, `get_pending_withdraw`, `get_config`, `intent_hash` | anyone | Views |
| `set_paused`, `set_operator` | admin | |

Error codes are fixed. See `contracts/vault/src/errors.rs` and `packages/sdk/src/vault.ts`.
