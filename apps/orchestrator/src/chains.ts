import type { Intent, Reservation } from '@liquidx/sdk';

/** The orchestrator's view of the Stellar vault. Implemented by `StellarVaultClient`. */
export interface VaultChain {
  getSigner(client: string): Promise<Buffer | undefined>;
  getReservation(intentHash: Buffer): Promise<Reservation | undefined>;
  /** Returns the transaction hash. Throws `VaultContractError` on contract rejection. */
  reserve(intent: Intent, signature: Buffer): Promise<string>;
  settle(intentHash: Buffer): Promise<string>;
  release(intentHash: Buffer): Promise<string>;
}

export interface AllocationRequest {
  intentHash: Buffer;
  /** 6-decimal Solana units. */
  amount: bigint;
  expiry: bigint;
  recipient: string;
}

/** The orchestrator's view of the Solana allocation program. Implemented by `SolanaAllocClient`. */
export interface AllocationChain {
  /** The program's `expiry_margin` in seconds. */
  readonly expiryMarginSec: number;
  /**
   * Whether the allocation PDA for this intent exists, i.e. whether it has been paid.
   * Returns the signature that created it when it can be found.
   */
  getAllocation(intentHash: Buffer, commitment?: 'confirmed' | 'finalized'): Promise<{ signature?: string } | undefined>;
  /** Submits and confirms `allocate`. Returns the transaction signature. */
  allocate(req: AllocationRequest): Promise<string>;
}

export const VAULT_CHAIN = Symbol('VAULT_CHAIN');
export const ALLOCATION_CHAIN = Symbol('ALLOCATION_CHAIN');
