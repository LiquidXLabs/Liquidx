import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

import { Keypair } from '@solana/web3.js';

export interface AppConfig {
  port: number;
  databaseUrl: string;

  stellarRpcUrl: string;
  stellarNetworkPassphrase: string;
  vaultContractId: string;
  operatorSecret: string;

  solanaRpcUrl: string;
  allocationProgramId: string;
  /** Path to a keypair JSON file, or the JSON byte array itself (for hosts without files). */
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

  /** Browser origins allowed to call the API (e.g. the hosted web app). Empty disables CORS. */
  corsOrigins: string[];

  /** Testnet faucet for onboarding. Disabled unless `FAUCET_SECRET` is set. */
  faucet?: {
    secret: string;
    usdcIssuer: string;
    /** USDC per address, as a decimal string. */
    amount: string;
    dailyLimit: number;
    horizonUrl: string;
  };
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
    corsOrigins: (env.CORS_ORIGINS ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    faucet: env.FAUCET_SECRET
      ? {
          secret: env.FAUCET_SECRET,
          usdcIssuer: required(env, 'USDC_ISSUER'),
          amount: usdcAmount(env, 'FAUCET_AMOUNT', '2'),
          dailyLimit: int(env, 'FAUCET_DAILY_LIMIT', 50),
          horizonUrl: env.HORIZON_URL || 'https://horizon-testnet.stellar.org',
        }
      : undefined,
  };
}

function usdcAmount(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const v = env[name] || fallback;
  if (!/^\d+(\.\d{1,7})?$/.test(v) || Number(v) <= 0) throw new Error(`${name} must be a positive USDC amount`);
  return v;
}

/** Reads `SOLANA_OPERATOR_KEYPAIR`: an inline JSON byte array, or a path to a file holding one. */
export function loadSolanaKeypair(value: string): Keypair {
  const json = value.trim().startsWith('[') ? value : readFileSync(value.replace(/^~(?=\/)/, homedir()), 'utf8');
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(json) as number[]));
}

export const APP_CONFIG = Symbol('APP_CONFIG');
