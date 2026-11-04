# Deploying to Railway

The hosted demo runs as three Railway services in one project:

| Service | Source | Notes |
| --- | --- | --- |
| `Postgres` | Railway PostgreSQL template | Holds the `intents` table. Migrations run when the orchestrator boots. |
| `orchestrator` | This repo, `apps/orchestrator/Dockerfile` | NestJS API plus executor and sweeper. **Run exactly one replica.** |
| `web` | This repo, `apps/web/Dockerfile` | Static build served by Caddy. Serves `/app` (client dashboard) and `/` (under the hood). |

Both app services build from the **repo root**: the Dockerfiles need the pnpm workspace and the SDK.
Contracts are already deployed (see `deployments.md`), so nothing on-chain is created here.

## 1. Create the project

1. Push the repo to GitHub.
2. In Railway, create a new project and add **PostgreSQL**.

## 2. Orchestrator service

1. Add a service from the GitHub repo and name it `orchestrator`.
2. Under **Settings**:
   - **Root directory**: leave empty (repo root).
   - **Config file path**: `apps/orchestrator/railway.json`. This sets the Dockerfile, the `/health`
     healthcheck, one replica and restart on failure.
3. Under **Variables**:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
   | `STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` |
   | `STELLAR_NETWORK_PASSPHRASE` | `Test SDF Network ; September 2015` |
   | `VAULT_CONTRACT_ID` | `CCUV52TPD2EM4X5ELA3LDFD5S22H7EXAY3Q2G3SHJXX3PVHIGRBUO6RK` |
   | `OPERATOR_SECRET` | Output of `stellar keys secret liquidx-operator` |
   | `SOLANA_RPC_URL` | `https://api.devnet.solana.com`, or a dedicated devnet RPC |
   | `ALLOCATION_PROGRAM_ID` | `JAjkNqPZL7zdgYAz4yejiopPXZuuxehn9nEhbzHg4ai5` |
   | `SOLANA_OPERATOR_KEYPAIR` | Contents of the operator keypair file: the whole `[12,34,...]` array |
   | `SOLANA_USDC_MINT` | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |
   | `EXPIRY_MARGIN_SEC` | `60` |
   | `CORS_ORIGINS` | The web service URL, set in step 3 |

   `PORT` is injected by Railway. All other settings have defaults (see `apps/orchestrator/.env.example`).
4. Under **Networking**, generate a public domain.
5. Deploy. The log should end with `orchestrator listening on :<port>`, and `https://<orchestrator-domain>/health`
   should return `{"ok":true}`.

At boot the orchestrator checks that `OPERATOR_SECRET` is the vault's operator and that `EXPIRY_MARGIN_SEC`
matches the program. A wrong key fails the deploy instead of failing intents later.

## 3. Web service

1. Add a second service from the same repo and name it `web`.
2. Under **Settings**, leave the root directory empty and set **Config file path** to `apps/web/railway.json`.
3. Under **Variables**, set `VITE_ORCHESTRATOR_URL=https://<orchestrator-domain>` with no trailing slash.
   Railway passes it to the Dockerfile as a build argument. It is baked into the bundle, so redeploy
   `web` whenever it changes.
4. Generate a public domain and deploy.
5. Go back to `orchestrator`, set `CORS_ORIGINS=https://<web-domain>`, and redeploy it.

## 4. Check

- `https://<web-domain>/app` shows the client dashboard, with the network badge showing "Testnet" and not "Service offline".
- Connect Freighter on Testnet and top up a partner. The three explorer links appear.

## Notes

- **One orchestrator replica.** Intent processing is safe under concurrency (`FOR UPDATE SKIP LOCKED`, on-chain
  checks), but the durable-nonce pool is per process, and one replica keeps Solana retries simple.
- **Secrets.** `OPERATOR_SECRET` and `SOLANA_OPERATOR_KEYPAIR` are testnet and devnet keys. Store them only
  as Railway variables, never in the repo.
- **Inventory.** Payouts draw from the devnet inventory ATA `2ytGDMEGjvs85ppQVsb6to47KmDZjXbHV84mKTNifTvh`
  and spend the operator's SOL for fees. Keep both funded.
- **Developer shortcuts** (`?demo`, "Use demo client") exist only on the local Vite dev server. The hosted
  app uses Freighter.
- **Local runs** still use `./scripts/start-orchestrator.sh`. It only builds the same environment from
  `deployments/*.json` and the Stellar CLI, then starts the same NestJS server (`node dist/main.js`).
