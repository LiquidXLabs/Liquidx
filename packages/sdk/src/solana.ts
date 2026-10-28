import { PublicKey } from '@solana/web3.js';

export const CONFIG_SEED = Buffer.from('config');
export const AUTHORITY_SEED = Buffer.from('authority');
export const INTENT_SEED = Buffer.from('intent');

/** PDA that the allocation program creates exactly once per intent. Its existence means "paid". */
export function allocationPda(programId: PublicKey, intentHash: Uint8Array): PublicKey {
  if (intentHash.length !== 32) throw new Error('intent hash must be 32 bytes');
  return PublicKey.findProgramAddressSync([INTENT_SEED, Buffer.from(intentHash)], programId)[0];
}

export function configPda(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([CONFIG_SEED], programId)[0];
}

export function vaultAuthorityPda(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([AUTHORITY_SEED], programId)[0];
}

/** An intent's `dest_wallet` is the raw 32-byte Solana owner pubkey. */
export function destWalletFromBase58(owner: string): Uint8Array {
  return new PublicKey(owner).toBytes();
}

export function destWalletToBase58(destWallet: Uint8Array): string {
  return new PublicKey(destWallet).toBase58();
}
