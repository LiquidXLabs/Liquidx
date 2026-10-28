import { intentFromJson, toSolanaAmount, VaultContractError, type VaultErrorName } from '@liquidx/sdk';

import type { AllocationChain, VaultChain } from '../chains';
import type { IntentRow, IntentUpdate } from '../db/intents.repository';

/** Vault errors on `reserve` that mean nothing was locked and retrying cannot help. */
const TERMINAL_RESERVE_ERRORS: VaultErrorName[] = [
  'Paused',
  'InvalidSignature',
  'Expired',
  'ExpiryTooFar',
  'InsufficientAvailable',
  'InvalidAmount',
  'WrongVault',
];

export interface ProcessorOptions {
  /** Do not start an allocation with less than this many seconds before the program's cutoff. */
  allocateSafetySec: number;
  /** Delay before retrying after a transient error. */
  retryDelaySec: number;
  now?: () => number;
}

/**
 * Advances one intent by one step. Every step asks the chain for the current state before
 * submitting anything, so re-running a step after a crash never double-submits.
 */
export class IntentProcessor {
  private readonly now: () => number;

  constructor(
    private readonly vault: VaultChain,
    private readonly allocation: AllocationChain,
    private readonly opts: ProcessorOptions,
  ) {
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  }

  /** Seconds before expiry after which the executor no longer starts an allocation. */
  allocateLeadSec(): number {
    return this.allocation.expiryMarginSec + this.opts.allocateSafetySec;
  }

  /** Last moment (unix seconds, exclusive) at which the executor will start an allocation. */
  allocateCutoff(expiry: number): number {
    return expiry - this.allocateLeadSec();
  }

  async step(row: IntentRow): Promise<IntentUpdate> {
    try {
      switch (row.status) {
        case 'RECEIVED':
          return await this.reserve(row);
        case 'RESERVED':
          return await this.allocate(row);
        case 'ALLOCATED':
          return await this.settle(row);
        default:
          return {};
      }
    } catch (e) {
      return { error: describe(e), retryInSec: this.opts.retryDelaySec };
    }
  }

  private async reserve(row: IntentRow): Promise<IntentUpdate> {
    const hash = Buffer.from(row.intent_hash, 'hex');
    if (await this.vault.getReservation(hash)) {
      return { status: 'RESERVED', error: null };
    }
    if (this.now() >= Number(row.expiry)) {
      return { status: 'FAILED', error: 'expired before reserve' };
    }

    try {
      const tx = await this.vault.reserve(intentFromJson(row.intent_json), Buffer.from(row.signature, 'hex'));
      return { status: 'RESERVED', reserve_tx: tx, error: null };
    } catch (e) {
      if (e instanceof VaultContractError) {
        if (e.errorName === 'ReservationExists') return { status: 'RESERVED', error: null };
        if (TERMINAL_RESERVE_ERRORS.includes(e.errorName)) {
          return { status: 'FAILED', error: `reserve rejected: ${e.errorName}`, reserve_tx: e.txHash ?? null };
        }
      }
      throw e;
    }
  }

  private async allocate(row: IntentRow): Promise<IntentUpdate> {
    const hash = Buffer.from(row.intent_hash, 'hex');
    const existing = await this.allocation.getAllocation(hash);
    if (existing) {
      return { status: 'ALLOCATED', solana_sig: existing.signature ?? row.solana_sig, error: null };
    }

    // Past the cutoff the program would refuse anyway; leave the row to the sweeper.
    if (this.now() >= this.allocateCutoff(Number(row.expiry))) {
      return { error: 'allocation window closed; awaiting release' };
    }

    const sig = await this.allocation.allocate({
      intentHash: hash,
      amount: toSolanaAmount(BigInt(row.amount)),
      expiry: BigInt(row.expiry),
      recipient: row.dest_wallet,
    });
    return { status: 'ALLOCATED', solana_sig: sig, error: null };
  }

  private async settle(row: IntentRow): Promise<IntentUpdate> {
    const hash = Buffer.from(row.intent_hash, 'hex');
    const reservation = await this.vault.getReservation(hash);
    if (!reservation) {
      return { error: 'reservation not found on-chain; cannot settle', retryInSec: this.opts.retryDelaySec };
    }
    if (reservation.status === 'Settled') return { status: 'SETTLED', error: null };
    if (reservation.status === 'Released') {
      // Paid on Solana but returned to the client on Stellar. Must never happen; needs a human.
      return { status: 'FAILED', error: 'CRITICAL: reservation released after allocation' };
    }

    try {
      const tx = await this.vault.settle(hash);
      return { status: 'SETTLED', settle_tx: tx, error: null };
    } catch (e) {
      if (e instanceof VaultContractError && e.errorName === 'InvalidStatus') {
        // Raced with another settle/release; the next step re-reads the chain.
        return { error: 'settle raced; re-checking', retryInSec: 0 };
      }
      throw e;
    }
  }

  /**
   * Sweeper step for a RESERVED intent past `expiry + grace`. Releases the reservation only when
   * no allocation exists, checked at `finalized` commitment.
   */
  async sweep(row: IntentRow): Promise<IntentUpdate> {
    const hash = Buffer.from(row.intent_hash, 'hex');
    try {
      const paid = await this.allocation.getAllocation(hash, 'finalized');
      if (paid) {
        return { status: 'ALLOCATED', solana_sig: paid.signature ?? row.solana_sig, error: null };
      }

      const reservation = await this.vault.getReservation(hash);
      if (!reservation) return { status: 'FAILED', error: 'reservation missing at sweep' };
      if (reservation.status === 'Released') return { status: 'RELEASED', error: null };
      if (reservation.status === 'Settled') return { status: 'SETTLED', error: null };

      const tx = await this.vault.release(hash);
      return { status: 'RELEASED', release_tx: tx, error: null };
    } catch (e) {
      return { error: describe(e), retryInSec: this.opts.retryDelaySec };
    }
  }
}

function describe(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
