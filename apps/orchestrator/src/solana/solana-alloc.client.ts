import { allocationPda, buildAllocateInstructions, configPda, decodeConfig, vaultAuthorityPda } from '@liquidx/sdk';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from '@solana/web3.js';
import bs58 from 'bs58';

import type { AllocationChain, AllocationRequest } from '../chains';
import { NoncePool } from './nonce-pool';

const COMPUTE_UNIT_LIMIT = 80_000;
const MIN_PRIORITY_MICROLAMPORTS = 1_000;
const MAX_PRIORITY_MICROLAMPORTS = 2_000_000;

export interface SolanaAllocOptions {
  confirmTimeoutMs?: number;
  resendIntervalMs?: number;
}

export class SolanaAllocClient implements AllocationChain {
  private constructor(
    private readonly connection: Connection,
    private readonly programId: PublicKey,
    private readonly mint: PublicKey,
    private readonly operator: Keypair,
    private readonly nonces: NoncePool,
    readonly expiryMarginSec: number,
    private readonly opts: SolanaAllocOptions,
  ) {}

  /** Reads the on-chain config and refuses to start if it disagrees with ours. */
  static async create(p: {
    connection: Connection;
    programId: PublicKey;
    mint: PublicKey;
    operator: Keypair;
    noncePoolSize: number;
    expectedExpiryMarginSec: number;
    opts?: SolanaAllocOptions;
  }): Promise<SolanaAllocClient> {
    const info = await p.connection.getAccountInfo(configPda(p.programId), 'confirmed');
    if (!info) throw new Error('allocation program is not initialized');
    const config = decodeConfig(info.data);
    if (!config.operator.equals(p.operator.publicKey)) {
      throw new Error(`operator mismatch: program expects ${config.operator.toBase58()}`);
    }
    if (!config.mint.equals(p.mint)) throw new Error(`mint mismatch: program uses ${config.mint.toBase58()}`);
    if (Number(config.expiryMargin) !== p.expectedExpiryMarginSec) {
      throw new Error(
        `EXPIRY_MARGIN_SEC=${p.expectedExpiryMarginSec} but program expiry_margin=${config.expiryMargin}`,
      );
    }
    const nonces = new NoncePool(p.connection, p.operator, p.noncePoolSize);
    await nonces.init();
    return new SolanaAllocClient(
      p.connection,
      p.programId,
      p.mint,
      p.operator,
      nonces,
      Number(config.expiryMargin),
      p.opts ?? {},
    );
  }

  async getAllocation(
    intentHash: Buffer,
    commitment: 'confirmed' | 'finalized' = 'confirmed',
  ): Promise<{ signature?: string } | undefined> {
    const pda = allocationPda(this.programId, intentHash);
    const acc = await this.connection.getAccountInfo(pda, commitment);
    if (!acc) return undefined;
    // The PDA is only ever written by the allocate that created it.
    const sigs = await this.connection.getSignaturesForAddress(pda, { limit: 20 }, commitment);
    const created = sigs.filter((s) => !s.err).at(-1);
    return { signature: created?.signature };
  }

  async allocate(req: AllocationRequest): Promise<string> {
    const nonce = await this.nonces.acquire();
    try {
      const microLamports = await this.priorityFee();
      const advance = SystemProgram.nonceAdvance({
        noncePubkey: nonce.account,
        authorizedPubkey: this.operator.publicKey,
      });
      const tx = new Transaction({
        feePayer: this.operator.publicKey,
        nonceInfo: { nonce: nonce.value, nonceInstruction: advance },
      }).add(
        ComputeBudgetProgram.setComputeUnitLimit({ units: COMPUTE_UNIT_LIMIT }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports }),
        ...buildAllocateInstructions({
          programId: this.programId,
          operator: this.operator.publicKey,
          mint: this.mint,
          recipient: new PublicKey(req.recipient),
          intentHash: req.intentHash,
          amount: req.amount,
          expiry: req.expiry,
        }),
      );
      tx.sign(this.operator);
      const raw = tx.serialize();
      const signature = bs58.encode(tx.signature!);

      // Preflight once to surface program errors (e.g. IntentExpired) immediately.
      await this.connection.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 0 });
      return await this.confirm(signature, raw, nonce.account, nonce.value);
    } finally {
      this.nonces.release(nonce.account);
    }
  }

  /**
   * Waits for `confirmed`, resending the identical bytes periodically. Stops early if the nonce
   * moved without our signature landing, which means this transaction can never execute.
   */
  private async confirm(signature: string, raw: Buffer, nonceAccount: PublicKey, nonceValue: string): Promise<string> {
    const deadline = Date.now() + (this.opts.confirmTimeoutMs ?? 60_000);
    const resendEvery = this.opts.resendIntervalMs ?? 4_000;
    let lastSend = Date.now();
    while (Date.now() < deadline) {
      await sleep(1_000);
      const { value } = await this.connection.getSignatureStatuses([signature]);
      const status = value[0];
      if (status?.err) throw new Error(`allocate ${signature} failed: ${JSON.stringify(status.err)}`);
      if (status && (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized')) {
        return signature;
      }
      if ((await this.nonces.currentValue(nonceAccount)) !== nonceValue) {
        const again = await this.connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
        if (again.value[0] && !again.value[0].err) return signature;
        throw new Error(`nonce advanced without ${signature}; transaction dropped`);
      }
      if (Date.now() - lastSend >= resendEvery) {
        await this.connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
        lastSend = Date.now();
      }
    }
    throw new Error(`timed out confirming ${signature}`);
  }

  /** 75th percentile of recent fees on the inventory account, clamped. */
  private async priorityFee(): Promise<number> {
    try {
      const inventory = getAssociatedTokenAddressSync(
        this.mint,
        vaultAuthorityPda(this.programId),
        true,
      );
      const fees = (await this.connection.getRecentPrioritizationFees({ lockedWritableAccounts: [inventory] }))
        .map((f) => f.prioritizationFee)
        .sort((a, b) => a - b);
      const p75 = fees.length ? fees[Math.floor(fees.length * 0.75)] : 0;
      return Math.min(Math.max(p75, MIN_PRIORITY_MICROLAMPORTS), MAX_PRIORITY_MICROLAMPORTS);
    } catch {
      return MIN_PRIORITY_MICROLAMPORTS;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
