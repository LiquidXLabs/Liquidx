import { Address, hash, Keypair, nativeToScVal, StrKey, xdr } from '@stellar/stellar-sdk';

import { assertConvertibleAmount } from './decimals';

/** Mirrors `contracts/vault/src/intent.rs`. Amounts are in 7-decimal Stellar units. */
export interface Intent {
  vault: string;
  client: string;
  amount: bigint;
  fee: bigint;
  expiry: bigint;
  destChain: string;
  destWallet: Uint8Array;
  nonce: bigint;
}

/** JSON-safe form used by the HTTP API and scripts. Integers are decimal strings, bytes are hex. */
export interface IntentJson {
  vault: string;
  client: string;
  amount: string;
  fee: string;
  expiry: string;
  dest_chain: string;
  dest_wallet: string;
  nonce: string;
}

export interface SignedIntent {
  intent: IntentJson;
  /** Hex-encoded 64-byte ed25519 signature over the intent hash. */
  signature: string;
  /** Hex-encoded sha256 of the intent XDR. Informational; receivers must recompute it. */
  intent_hash: string;
}

export const DEST_CHAIN_SOLANA = 'solana';

const U64_MAX = 2n ** 64n - 1n;
const I128_MAX = 2n ** 127n - 1n;

export function validateIntent(intent: Intent): void {
  if (!StrKey.isValidContract(intent.vault)) throw new Error('vault must be a C... contract id');
  if (!StrKey.isValidEd25519PublicKey(intent.client) && !StrKey.isValidContract(intent.client)) {
    throw new Error('client must be a G... or C... address');
  }
  assertConvertibleAmount(intent.amount);
  if (intent.amount > I128_MAX) throw new Error('amount overflows i128');
  if (intent.fee < 0n || intent.fee > I128_MAX) throw new Error('fee out of range');
  if (intent.expiry < 0n || intent.expiry > U64_MAX) throw new Error('expiry out of u64 range');
  if (intent.nonce < 0n || intent.nonce > U64_MAX) throw new Error('nonce out of u64 range');
  if (intent.destWallet.length !== 32) throw new Error('dest_wallet must be 32 bytes');
}

/**
 * Encodes the intent exactly as soroban-sdk encodes a `#[contracttype]` struct:
 * an ScMap keyed by field-name symbols, sorted by key.
 */
export function intentToScVal(intent: Intent): xdr.ScVal {
  const fields: [string, xdr.ScVal][] = [
    ['amount', nativeToScVal(intent.amount, { type: 'i128' })],
    ['client', new Address(intent.client).toScVal()],
    ['dest_chain', xdr.ScVal.scvSymbol(intent.destChain)],
    ['dest_wallet', xdr.ScVal.scvBytes(Buffer.from(intent.destWallet))],
    ['expiry', nativeToScVal(intent.expiry, { type: 'u64' })],
    ['fee', nativeToScVal(intent.fee, { type: 'i128' })],
    ['nonce', nativeToScVal(intent.nonce, { type: 'u64' })],
    ['vault', new Address(intent.vault).toScVal()],
  ];
  // Field names are ASCII, so code-unit order matches the host's byte-wise symbol order.
  fields.sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return xdr.ScVal.scvMap(
    fields.map(([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })),
  );
}

/** `sha256(intent.to_xdr())`, identical to `Intent::hash` in the vault. */
export function intentHash(intent: Intent): Buffer {
  return Buffer.from(hash(Buffer.from(intentToScVal(intent).toXDR())));
}

export function signIntentHash(intentHashBytes: Uint8Array, signer: Keypair): Buffer {
  return Buffer.from(signer.sign(Buffer.from(intentHashBytes)));
}

export function verifyIntentSignature(
  intentHashBytes: Uint8Array,
  signature: Uint8Array,
  signerPubkey: Uint8Array,
): boolean {
  if (signature.length !== 64 || signerPubkey.length !== 32) return false;
  const kp = Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(Buffer.from(signerPubkey)));
  return kp.verify(Buffer.from(intentHashBytes), Buffer.from(signature));
}

export function signIntent(intent: Intent, signer: Keypair): SignedIntent {
  validateIntent(intent);
  const h = intentHash(intent);
  return {
    intent: intentToJson(intent),
    signature: signIntentHash(h, signer).toString('hex'),
    intent_hash: h.toString('hex'),
  };
}

export function intentToJson(intent: Intent): IntentJson {
  return {
    vault: intent.vault,
    client: intent.client,
    amount: intent.amount.toString(),
    fee: intent.fee.toString(),
    expiry: intent.expiry.toString(),
    dest_chain: intent.destChain,
    dest_wallet: Buffer.from(intent.destWallet).toString('hex'),
    nonce: intent.nonce.toString(),
  };
}

export function intentFromJson(json: IntentJson): Intent {
  const destWallet = Buffer.from(json.dest_wallet, 'hex');
  if (destWallet.length !== 32 || destWallet.toString('hex') !== json.dest_wallet.toLowerCase()) {
    throw new Error('dest_wallet must be 32 bytes of hex');
  }
  const int = (v: string, name: string): bigint => {
    if (!/^\d+$/.test(v)) throw new Error(`${name} must be a non-negative integer string`);
    return BigInt(v);
  };
  return {
    vault: json.vault,
    client: json.client,
    amount: int(json.amount, 'amount'),
    fee: int(json.fee, 'fee'),
    expiry: int(json.expiry, 'expiry'),
    destChain: json.dest_chain,
    destWallet,
    nonce: int(json.nonce, 'nonce'),
  };
}
