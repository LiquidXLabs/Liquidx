# Deploying to Railway

The hosted demo runs as three Railway services in one project:

| Service | Source | Variables |
| --- | --- | --- |
| `Postgres` | Railway PostgreSQL template | None. Railway creates `DATABASE_URL`. Migrations run when the orchestrator boots. |
| `orchestrator` | This repo, `apps/orchestrator/Dockerfile` | [`apps/orchestrator/railway.env.example`](../apps/orchestrator/railway.env.example) |
| `web` | This repo, `apps/web/Dockerfile` | [`apps/web/railway.env.example`](../apps/web/railway.env.example) |

The orchestrator is the NestJS API plus the executor and sweeper. **Run exactly one replica.** The web service is a
static build served by Caddy. It serves `/app` (client dashboard) and `/` (under the hood).

Both app services build from the **repo root**, because the Dockerfiles need the pnpm workspace and the SDK.
Contracts are already deployed (see `deployments.md`), so nothing on-chain is created here.

**Keep the service names exactly** `Postgres`, `orchestrator` and `web`. The variable files use Railway reference
variables such as `${{Postgres.DATABASE_URL}}` and `${{web.RAILWAY_PUBLIC_DOMAIN}}`, which resolve by service name.

**Settings live in the dashboard.** Railway deprecated Config as Code, and services created after 2026-08-28
cannot opt in, so `apps/*/railway.json` is not applied to new services. The steps below set the same values
in the dashboard. The `railway.json` files remain as a reference for services that still use them.

## 1. Create the project

1. Push the repo to GitHub. If the repo is private, give Railway access to the `LiquidXLabs` organization.
2. In Railway, create a new project and add **PostgreSQL**. Keep the name `Postgres`.
3. Add two services from the GitHub repo, named `orchestrator` and `web`.
4. For **both** services, open **Settings > Networking** and generate a public domain **before** the first deploy.
   Until a service has a domain, `RAILWAY_PUBLIC_DOMAIN` resolves to an empty string.

## 2. Orchestrator service

1. Under **Settings**:
   - **Root directory**: leave empty (repo root).
   - **Custom Build Command**: empty. The Dockerfile is selected by `RAILWAY_DOCKERFILE_PATH` (step 2).
   - **Custom Start Command**: `node /repo/apps/orchestrator/dist/main.js`
   - **Healthcheck Path**: `/health`, timeout `120`. **Replicas**: `1`. **Restart policy**: on failure.
2. Under **Variables > Raw Editor**, paste [`apps/orchestrator/railway.env.example`](../apps/orchestrator/railway.env.example).
   Then fill in the two secrets from your machine:

   | Variable | How to get it |
   | --- | --- |
   | `OPERATOR_SECRET` | `stellar keys secret liquidx-operator` |
   | `SOLANA_OPERATOR_KEYPAIR` | `tr -d ' \n' < ~/.config/liquidx/solana-operator.json \| pbcopy` copies the keypair as one line (`[12,34,...]`) without printing it |

   `PORT` is injected by Railway. The optional settings at the end of the file have defaults.

   **Test USDC faucet (optional, recommended).** With `FAUCET_SECRET` set, the web app's **Activate account**
   button also sends each new account `FAUCET_AMOUNT` test USDC, so users skip Circle's faucet. Without it, the
   app falls back to a link to Circle. Set up a dedicated faucet account once:

   ```bash
   stellar keys generate liquidx-faucet --network testnet --fund
   stellar tx new change-trust --source-account liquidx-faucet --network testnet \
     --line USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
   stellar keys address liquidx-faucet   # fund this address at https://faucet.circle.com (Stellar Testnet)
   ```

   Then set `FAUCET_SECRET` to the output of `stellar keys secret liquidx-faucet`. Each address is paid once,
   and at most `FAUCET_DAILY_LIMIT` addresses per day. Keep the account topped up.
3. Deploy. The log should end with `orchestrator listening on :<port>`, and `https://<orchestrator-domain>/health`
   should return `{"ok":true}`.

At boot the orchestrator checks that `OPERATOR_SECRET` is the vault's operator and that `EXPIRY_MARGIN_SEC`
matches the program. A wrong key fails the deploy instead of failing intents later.

## 3. Web service

1. Under **Settings**:
   - **Root directory** and **Custom Build Command**: empty.
   - **Custom Start Command**: `caddy run --config /etc/caddy/Caddyfile --adapter caddyfile`. The runtime image is
     Caddy and has no `pnpm`, so the start command Railpack detects fails there.
   - **Healthcheck Path**: `/`.
2. Under **Variables > Raw Editor**, paste [`apps/web/railway.env.example`](../apps/web/railway.env.example).
   It selects the Dockerfile, sets `PORT=8080` and points `VITE_ORCHESTRATOR_URL` at the orchestrator.
3. Under **Networking**, point the public domain at port `8080`.
4. Deploy. The deploy log shows Caddy's `serving initial configuration`.

`VITE_ORCHESTRATOR_URL` is passed to the Dockerfile as a build argument and baked into the bundle. Redeploy `web`
whenever the orchestrator domain changes. Likewise, `CORS_ORIGINS` on the orchestrator follows the web domain, so
redeploy `orchestrator` if the web domain changes.

## 4. Check

- `https://<orchestrator-domain>/health` returns `{"ok":true}`.
- `https://<web-domain>/app` shows the client dashboard, with the network badge showing "Testnet" and not "Service offline".
  "Service offline" usually means a CORS mismatch or a wrong `VITE_ORCHESTRATOR_URL`.
- Connect Freighter on Testnet and top up a partner. The three explorer links appear.

## Troubleshooting

- **Build log shows `/app/...` and `Cannot find module '@liquidx/sdk'`.** Railway ignored the Dockerfile and used its
  default builder. Set `RAILWAY_DOCKERFILE_PATH` from the variable files and clear any **Custom Build Command**.
  The Dockerfile build log runs in `/repo`.
- **Web deploy log shows `$ vite` and the domain says "Application failed to respond".** The same cause: the Vite
  dev server is running, bound to localhost. Services auto-created from the monorepo (named like `@liquidx/web`)
  come with a **Root Directory** and custom commands. Clear the root directory and the build command, set the start
  command from step 3, and redeploy. Then point the public domain at port `8080`.
- **`The executable pnpm could not be found` at container start.** The build used the Dockerfile, but the start
  command is still a `pnpm` command, which the Caddy image cannot run. Set the **Custom Start Command** from step 3.

## Notes

- **One orchestrator replica.** Intent processing is safe under concurrency (`FOR UPDATE SKIP LOCKED`, on-chain
  checks), but the durable-nonce pool is per process, and one replica keeps Solana retries simple.
- **Secrets.** `OPERATOR_SECRET` and `SOLANA_OPERATOR_KEYPAIR` are testnet and devnet keys. Store them only
  as Railway variables, never in the repo.
- **Inventory.** Payouts draw from the devnet inventory ATA `2ytGDMEGjvs85ppQVsb6to47KmDZjXbHV84mKTNifTvh`
  and spend the operator's SOL for fees. Keep both funded.
- **Developer shortcuts** (`?demo`, "Use demo client") exist only on the local Vite dev server. The hosted
  app uses Freighter.
- **Local runs** use `apps/orchestrator/.env.example` and `apps/web/.env.example`, or
  `./scripts/start-orchestrator.sh`. The script only builds the same environment from `deployments/*.json` and the
  Stellar CLI, then starts the same NestJS server (`node dist/main.js`).
