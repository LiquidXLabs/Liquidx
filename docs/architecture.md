# Liquidx architecture (SOW 1)

Liquidx lets a payment platform keep **one** USDC balance on Stellar and fund provider wallets on
other chains in seconds. Liquidx advances the funds from its own inventory on the destination chain
and then debits the client's Stellar balance. The client's money never leaves Stellar, and no bridge
sits on the critical path.

SOW 1 implements the narrowest complete loop: Stellar Testnet -> Solana Devnet, USDC only.

## Components

```
 Client (signs intent with its Stellar ed25519 key)
   │ POST /intents
   ▼
 Orchestrator (NestJS + Postgres)
   │ 1. INSERT intent as RECEIVED (before any chain call)
   │ 2. reserve ───────────────► LiquidityVault (Soroban, Stellar Testnet)
   │ 3. allocate ──────────────► Allocation program (Anchor, Solana Devnet)
   │                               inventory ──USDC──► provider wallet
   │ 4. settle ────────────────► LiquidityVault: reserved ──► treasury
   ▼
 status: SETTLED
```

| Component | Path | Role |
| --- | --- | --- |
| LiquidityVault | `contracts/vault` | Holds client USDC. Locks funds against a signed intent (`reserve`), then moves them to the treasury (`settle`) or back (`release`). Delayed withdrawals. |
| Allocation program | `programs/allocation` | Pays a provider wallet from Liquidx inventory, at most once per intent. |
| Orchestrator | `apps/orchestrator` | Accepts intents, drives the state machine, releases expired reservations. |
| SDK | `packages/sdk` | Intent XDR + hash + signature, decimals, vault client, Solana instruction builders. |

## The intent

```rust
pub struct Intent {
    pub vault: Address,          // binds the signature to one vault
    pub client: Address,
    pub amount: i128,            // Stellar USDC units (7 decimals), multiple of 10
    pub fee: i128,
    pub expiry: u64,             // unix seconds
    pub dest_chain: Symbol,      // "solana"
    pub dest_wallet: BytesN<32>, // provider owner pubkey on Solana
    pub nonce: u64,
}
// intent_hash = sha256(intent.to_xdr())    sig = ed25519(client_signer, intent_hash)
```

The vault always recomputes `intent_hash` from the struct; it never accepts a hash from the caller.
The TypeScript SDK produces the same XDR. A shared vector file
(`packages/sdk/test-vectors/intent-hash.json`) is checked by both `cargo test` and `vitest`.

`intent_hash` is also the seed of the Solana allocation PDA, so the same 32 bytes identify the intent on
both chains.

**Decimals.** Stellar USDC has 7 decimals and Solana USDC has 6. Intents are always in Stellar units,
`amount % 10 == 0` is enforced by the SDK, the orchestrator and the vault, and
`solana_amount = amount / 10` (`toSolanaAmount` in the SDK).

## Safety rules

1. **Lock first, advance second.** `allocate` is only sent after `reserve` is confirmed on Stellar.
   The executor reaches the allocate step only from status `RESERVED`, which is written after the
   reserve transaction succeeds or after the reservation is read back from chain.
2. **Write to the DB before sending anything.** `POST /intents` inserts the intent as `RECEIVED`;
   the executor picks it up from the table.
3. **Ask the chain before resending.** Every step reads on-chain state first (`get_reservation`, the
   allocation PDA) and only submits if the effect is missing. A crash between "transaction landed"
   and "DB updated" therefore never causes a second submission. This is covered by crash tests in
   `apps/orchestrator/test`.
4. **Exactly-once on Solana is structural.** `allocate` `init`s the PDA `[b"intent", intent_hash]`.
   A second `allocate` for the same intent fails in the runtime with "account already in use",
   whoever sends it.
5. **One in-flight request per client**, enforced by a partial unique index in Postgres
   (`one_inflight_per_client`), not by application code.
6. **The signature covers every field.** Changing any field changes the hash, and the vault verifies
   the signature against the key registered on the client's first deposit.
7. **No advance after expiry.** The program rejects `allocate` once
   `now >= expiry - expiry_margin`. So once `expiry` has passed, the absence of the PDA is final and
   `release` is safe. The sweeper waits a further `RELEASE_GRACE_SEC` and checks the PDA at
   `finalized` commitment before releasing.

### Vault-specific guarantees

- **Reservation TTL > expiry.** Reservations are `temporary` entries. Their TTL is set to cover
  `expiry + release_grace + 1h`, converting seconds to ledgers at 1 s per ledger (faster than any
  real network), so the entry is always there when `release` is needed. Replay is blocked for the
  whole validity window: while `now < expiry` the entry exists (`ReservationExists`), and after it
  `reserve` fails with `Expired`.
- **Bounded intent lifetime.** `reserve` rejects `expiry - now > max_intent_lifetime`, so a TTL can
  always cover the intent. `withdraw_delay` must be strictly greater than `max_intent_lifetime`
  (enforced in the constructor).
- **Withdrawals cannot race reservations.** `request_withdraw` removes the amount from `available`
  immediately, so it can no longer back a reservation, and vice versa.
- **Release permissions.** The operator may `release` from `expiry`; anyone may release from
  `expiry + release_grace`, so client funds cannot be stuck if the operator disappears.
- **Settle after expiry is allowed**, because the advance may already have gone out on Solana.
- **Initialization cannot be front-run.** Config is set in `__constructor` at deploy time.

## Orchestrator state machine

```
             reserve ok /                allocate ok /                settle ok /
             reservation exists          PDA exists                   reservation Settled
 RECEIVED ───────────────────► RESERVED ───────────────► ALLOCATED ───────────────────► SETTLED
    │                              │
    │ reserve rejected             │ past expiry + grace, no PDA (sweeper)
    │ (expired, insufficient,      ▼
    │  bad signature, ...)      RELEASED
    ▼
  FAILED
```

- **Executor** takes one runnable row at a time with `SELECT … FOR UPDATE SKIP LOCKED`, advances it
  one step and commits. Transient errors leave the status unchanged and set `next_attempt_at`.
  `RESERVED` rows stop being runnable once the allocation cutoff (`expiry - margin - 10s`) passes;
  from then on they belong to the sweeper.
- **Sweeper** locks `RESERVED` rows past `expiry + RELEASE_GRACE_SEC`. If the PDA exists it sends the
  row back to `ALLOCATED` (to settle). Otherwise it releases the reservation.
- **Restart.** There is no separate recovery mode. On boot the executor simply continues every
  non-terminal row from its stored status, applying rule 3.
- A reservation found `Released` while the row is `ALLOCATED` (paid on Solana, refunded on Stellar)
  is marked `FAILED` with a `CRITICAL` error. The rules above make this unreachable.

### Solana submission

`allocate` is sent as one transaction:
`nonceAdvance`, compute-unit limit and price (p75 of `getRecentPrioritizationFees` on the inventory
account), `create_associated_token_account_idempotent(recipient)`, `allocate`.

It uses a **durable nonce** from a small pool of operator-owned nonce accounts (derived with
`createAccountWithSeed`, so no extra keys). The signed bytes stay valid until the nonce advances, so the
client resends the identical transaction instead of rebuilding it when a blockhash would expire. It
gives up only when the nonce has moved without its signature, which proves the transaction can no
longer land. Commitment is `confirmed` on the critical path and `finalized` in the sweeper.

## Trust model and limits (SOW 1)

- The Solana program trusts the operator to call `allocate` only for reserved intents. It does not
  verify Stellar state.
- Inventory on devnet is funded by hand. There is no rebalancing (SOW 3).
- One operator key per chain, read from local files or env. No production key management.
- No double-entry ledger, reconciliation, exposure caps or kill switch beyond `set_paused` (SOW 2).
