import { Connection, PublicKey } from '@solana/web3.js';

import { VaultClient } from '@sdk/vault-client';

import { HORIZON_URL, solana, stellar } from './config';

const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');

export const vault = new VaultClient({
  rpcUrl: stellar.rpcUrl,
  networkPassphrase: stellar.networkPassphrase,
  contractId: stellar.vaultContractId,
});

export const connection = new Connection(solana.rpcUrl, 'confirmed');

export function associatedTokenAddress(owner: string, mint: string): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), new PublicKey(mint).toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  )[0];
}

/** USDC held by a Stellar account (classic trustline), in 7-decimal units. */
export async function stellarUsdc(account: string): Promise<bigint | undefined> {
  const res = await fetch(`${HORIZON_URL}/accounts/${account}`);
  if (!res.ok) return undefined;
  const body = (await res.json()) as {
    balances: { asset_code?: string; asset_issuer?: string; balance: string }[];
  };
  const line = body.balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === stellar.usdcIssuer);
  if (!line) return undefined;
  const [whole, frac = ''] = line.balance.split('.');
  return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, '0'));
}

/** SPL token balance in 6-decimal units; 0 when the account does not exist yet. */
export async function solanaTokenBalance(tokenAccount: PublicKey): Promise<bigint> {
  try {
    return BigInt((await connection.getTokenAccountBalance(tokenAccount)).value.amount);
  } catch {
    return 0n;
  }
}

export interface Balances {
  clientWallet?: bigint;
  vaultAvailable?: bigint;
  vaultReserved?: bigint;
  treasury?: bigint;
  inventory?: bigint;
  provider?: bigint;
}

export async function loadBalances(client: string | undefined, provider: string): Promise<Balances> {
  const providerAta = associatedTokenAddress(provider, solana.usdcMint);
  const [clientWallet, vaultBal, treasury, inventory, providerBal] = await Promise.all([
    client ? stellarUsdc(client) : Promise.resolve(undefined),
    client ? vault.getBalance(client).catch(() => undefined) : Promise.resolve(undefined),
    stellarUsdc(stellar.treasury),
    solanaTokenBalance(new PublicKey(solana.inventory)),
    solanaTokenBalance(providerAta),
  ]);
  return {
    clientWallet,
    vaultAvailable: vaultBal?.available,
    vaultReserved: vaultBal?.reserved,
    treasury,
    inventory,
    provider: providerBal,
  };
}

export interface VaultAccount {
  available: bigint;
  reserved: bigint;
  /** ed25519 key registered for intents; undefined before the first deposit. */
  signer?: Buffer;
  pending?: { amount: bigint; unlockAt: bigint };
}

export async function loadVaultAccount(client: string): Promise<VaultAccount> {
  const [bal, signer, pending] = await Promise.all([
    vault.getBalance(client),
    vault.getSigner(client),
    vault.getPendingWithdraw(client),
  ]);
  return { ...bal, signer, pending };
}
