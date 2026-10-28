import { BN, BorshCoder } from '@coral-xyz/anchor';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

import idl from './idl/allocation.json';
import { allocationPda, configPda, vaultAuthorityPda } from './solana';

const coder = new BorshCoder(idl as never);

export interface AllocateParams {
  programId: PublicKey;
  operator: PublicKey;
  mint: PublicKey;
  recipient: PublicKey;
  intentHash: Uint8Array;
  /** 6-decimal Solana units. */
  amount: bigint;
  expiry: bigint;
  tokenProgram?: PublicKey;
}

/**
 * `create_associated_token_account_idempotent` for the recipient followed by `allocate`.
 * Both go in the same transaction so a first-time recipient needs no separate setup.
 */
export function buildAllocateInstructions(p: AllocateParams): TransactionInstruction[] {
  const tokenProgram = p.tokenProgram ?? TOKEN_PROGRAM_ID;
  const authority = vaultAuthorityPda(p.programId);
  const inventory = getAssociatedTokenAddressSync(p.mint, authority, true, tokenProgram);
  const recipientAta = getAssociatedTokenAddressSync(p.mint, p.recipient, true, tokenProgram);

  const createAta = createAssociatedTokenAccountIdempotentInstruction(
    p.operator,
    recipientAta,
    p.recipient,
    p.mint,
    tokenProgram,
  );

  const data = coder.instruction.encode('allocate', {
    intent_hash: Array.from(p.intentHash),
    amount: new BN(p.amount.toString()),
    expiry: new BN(p.expiry.toString()),
  });

  const allocate = new TransactionInstruction({
    programId: p.programId,
    data,
    keys: [
      { pubkey: p.operator, isSigner: true, isWritable: true },
      { pubkey: configPda(p.programId), isSigner: false, isWritable: false },
      { pubkey: authority, isSigner: false, isWritable: false },
      { pubkey: p.mint, isSigner: false, isWritable: false },
      { pubkey: inventory, isSigner: false, isWritable: true },
      { pubkey: p.recipient, isSigner: false, isWritable: false },
      { pubkey: recipientAta, isSigner: false, isWritable: true },
      { pubkey: allocationPda(p.programId, p.intentHash), isSigner: false, isWritable: true },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
  });

  return [createAta, allocate];
}

export function buildInitializeInstruction(p: {
  programId: PublicKey;
  admin: PublicKey;
  operator: PublicKey;
  mint: PublicKey;
  expiryMargin: bigint;
  tokenProgram?: PublicKey;
}): TransactionInstruction {
  const tokenProgram = p.tokenProgram ?? TOKEN_PROGRAM_ID;
  const authority = vaultAuthorityPda(p.programId);
  return new TransactionInstruction({
    programId: p.programId,
    data: coder.instruction.encode('initialize', {
      operator: p.operator,
      expiry_margin: new BN(p.expiryMargin.toString()),
    }),
    keys: [
      { pubkey: p.admin, isSigner: true, isWritable: true },
      { pubkey: configPda(p.programId), isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: false, isWritable: false },
      { pubkey: p.mint, isSigner: false, isWritable: false },
      {
        pubkey: getAssociatedTokenAddressSync(p.mint, authority, true, tokenProgram),
        isSigner: false,
        isWritable: true,
      },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
      {
        pubkey: new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
        isSigner: false,
        isWritable: false,
      },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
  });
}

export interface AllocationConfig {
  admin: PublicKey;
  operator: PublicKey;
  mint: PublicKey;
  expiryMargin: bigint;
}

export function decodeConfig(data: Buffer): AllocationConfig {
  const c = coder.accounts.decode('Config', data);
  return {
    admin: c.admin,
    operator: c.operator,
    mint: c.mint,
    expiryMargin: BigInt(c.expiry_margin.toString()),
  };
}

export interface AllocationRecord {
  intentHash: Buffer;
  recipient: PublicKey;
  amount: bigint;
  expiry: bigint;
  slot: bigint;
}

export function decodeAllocation(data: Buffer): AllocationRecord {
  const a = coder.accounts.decode('Allocation', data);
  return {
    intentHash: Buffer.from(a.intent_hash),
    recipient: a.recipient,
    amount: BigInt(a.amount.toString()),
    expiry: BigInt(a.expiry.toString()),
    slot: BigInt(a.slot.toString()),
  };
}
