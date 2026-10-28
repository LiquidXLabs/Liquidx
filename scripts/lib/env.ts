import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { Keypair as SolanaKeypair } from '@solana/web3.js';
import { Keypair } from '@stellar/stellar-sdk';

export const ROOT = resolve(__dirname, '../..');
export const DEPLOYMENTS = join(ROOT, 'deployments');

export interface StellarDeployment {
  network: string;
  rpcUrl: string;
  networkPassphrase: string;
  vaultContractId: string;
  usdcSac: string;
  usdcIssuer: string;
  admin: string;
  operator: string;
  treasury: string;
  client: string;
  withdrawDelay: number;
  releaseGrace: number;
  maxIntentLifetime: number;
}

export interface SolanaDeployment {
  cluster: string;
  rpcUrl: string;
  programId: string;
  usdcMint: string;
  admin: string;
  operator: string;
  operatorKeypairPath: string;
  vaultAuthority: string;
  inventory: string;
  expiryMargin: number;
  /** Demo provider wallet that receives allocations. */
  providerWallet: string;
}

export function readDeployment<K extends 'stellar' | 'solana'>(
  network: 'testnet' | 'devnet',
  key: K,
): K extends 'stellar' ? StellarDeployment : SolanaDeployment {
  const file = join(DEPLOYMENTS, `${network}.json`);
  if (!existsSync(file)) throw new Error(`missing ${file}; run the deploy scripts first`);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  if (!data[key]) throw new Error(`${file} has no "${key}" section`);
  return data[key];
}

export function writeDeployment(network: 'testnet' | 'devnet', key: string, value: unknown): void {
  const file = join(DEPLOYMENTS, `${network}.json`);
  const data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  data[key] = value;
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

/** Loads a secret from the Stellar CLI keystore (`stellar keys generate <name>`). */
export function stellarIdentity(name: string): Keypair {
  const secret = execFileSync('stellar', ['keys', 'secret', name], { encoding: 'utf8' }).trim();
  return Keypair.fromSecret(secret);
}

export function expandHome(path: string): string {
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}

export function loadSolanaKeypair(path: string): SolanaKeypair {
  const bytes = JSON.parse(readFileSync(expandHome(path), 'utf8')) as number[];
  return SolanaKeypair.fromSecretKey(Uint8Array.from(bytes));
}

export function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] !== undefined) return process.argv[i + 1];
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${name}`);
}
