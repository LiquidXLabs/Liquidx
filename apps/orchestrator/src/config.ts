export interface AppConfig {
  port: number;
  databaseUrl: string;

  stellarRpcUrl: string;
  stellarNetworkPassphrase: string;
  vaultContractId: string;
  operatorSecret: string;

  solanaRpcUrl: string;
  allocationProgramId: string;
  solanaOperatorKeypair: string;
  solanaUsdcMint: string;
  solanaNoncePoolSize: number;

  /** Must match the allocation program's `expiry_margin`. Checked against chain at boot. */
  expiryMarginSec: number;
  /** How long after `expiry` the sweeper waits before releasing an unallocated reservation. */
  releaseGraceSec: number;
  /** Minimum time left before expiry for a new intent to be accepted. */
  minIntentLeadSec: number;

  executorIntervalMs: number;
  sweeperIntervalMs: number;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`missing required env var ${name}`);
  return v;
}

function int(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const expiryMarginSec = int(env, 'EXPIRY_MARGIN_SEC', 60);
  return {
    port: int(env, 'PORT', 3000),
    databaseUrl: required(env, 'DATABASE_URL'),
    stellarRpcUrl: required(env, 'STELLAR_RPC_URL'),
    stellarNetworkPassphrase: required(env, 'STELLAR_NETWORK_PASSPHRASE'),
    vaultContractId: required(env, 'VAULT_CONTRACT_ID'),
    operatorSecret: required(env, 'OPERATOR_SECRET'),
    solanaRpcUrl: required(env, 'SOLANA_RPC_URL'),
    allocationProgramId: required(env, 'ALLOCATION_PROGRAM_ID'),
    solanaOperatorKeypair: required(env, 'SOLANA_OPERATOR_KEYPAIR'),
    solanaUsdcMint: required(env, 'SOLANA_USDC_MINT'),
    solanaNoncePoolSize: int(env, 'SOLANA_NONCE_POOL_SIZE', 2),
    expiryMarginSec,
    releaseGraceSec: int(env, 'RELEASE_GRACE_SEC', 30),
    minIntentLeadSec: int(env, 'MIN_INTENT_LEAD_SEC', expiryMarginSec + 60),
    executorIntervalMs: int(env, 'EXECUTOR_INTERVAL_MS', 1000),
    sweeperIntervalMs: int(env, 'SWEEPER_INTERVAL_MS', 10_000),
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
